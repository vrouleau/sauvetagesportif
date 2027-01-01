# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
#
# This file is part of Sauvetage Sportif.
#
# Sauvetage Sportif is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# Sauvetage Sportif is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with Sauvetage Sportif. If not, see <https://www.gnu.org/licenses/>.

"""Centralized authentication helpers for SauvetageTeam.

- Coaches & organizers continue using their 6-digit club PIN (`X-Club-Pin`).
- Admin authenticates ONLY via server-side `HttpOnly` session cookie issued
  after password, WebAuthn passkey, or single-use recovery code verification.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import secrets
import time
from collections import defaultdict
from datetime import datetime, timedelta
from urllib.parse import urlparse

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from .database import get_db
from .meet_config import _get_config, _set_config, _get_organizer_club_id
from .models import (
    AdminPasskey,
    AdminRecoveryCode,
    AdminSession,
    AdminWebAuthnChallenge,
    BsGlobal,
)
from .models_team import TeamClub

_audit = logging.getLogger("audit")
_logger = logging.getLogger("auth")

ADMIN_SESSION_COOKIE = "st_admin_session"
ADMIN_PASSWORD_HASH_KEY = "admin_password_hash"
ADMIN_PASSKEY_ONLY_KEY = "admin_passkey_only"
ADMIN_SETUP_TOKEN_KEY = "admin_setup_token_hash"

ADMIN_MIN_PASSWORD_LEN = 12
ADMIN_REAUTH_WINDOW_SECONDS = 300  # 5 minutes
RECOVERY_CODE_COUNT = 10
_RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I ambiguity
_SCRYPT_N = 2 ** 14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


# ---------------------------------------------------------------------------
# Dynamic configuration (read from env so tests can override cleanly)
# ---------------------------------------------------------------------------

def session_absolute_seconds() -> int:
    hours = float(os.environ.get("ADMIN_SESSION_TTL_HOURS", "12"))
    return max(60, int(hours * 3600))


def session_idle_seconds() -> int:
    hours = float(os.environ.get("ADMIN_SESSION_IDLE_HOURS", "2"))
    return max(60, int(hours * 3600))


def app_base_url() -> str:
    return os.environ.get("APP_BASE_URL", "").strip().rstrip("/") or "http://localhost:8001"


def cookie_secure() -> bool:
    raw = os.environ.get("COOKIE_SECURE", "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return app_base_url().startswith("https://")


def webauthn_origin() -> str:
    return os.environ.get("WEBAUTHN_ORIGIN", "").strip().rstrip("/") or app_base_url()


def webauthn_rp_id() -> str:
    override = os.environ.get("WEBAUTHN_RP_ID", "").strip()
    if override:
        return override
    parsed = urlparse(webauthn_origin())
    return parsed.hostname or "localhost"


def webauthn_rp_name() -> str:
    return os.environ.get("WEBAUTHN_RP_NAME", "SauvetageTeam").strip() or "SauvetageTeam"


def trust_proxy_headers() -> bool:
    return os.environ.get("TRUST_PROXY_HEADERS", "").strip().lower() in ("1", "true", "yes", "on")


def client_ip(request: Request) -> str:
    if trust_proxy_headers():
        xff = request.headers.get("X-Forwarded-For", "")
        if xff:
            return xff.split(",")[0].strip()
    return request.client.host if request.client else "?"


# ---------------------------------------------------------------------------
# Rate limiting with exponential backoff (admin auth endpoints)
# ---------------------------------------------------------------------------

_admin_auth_failures: dict[str, list[float]] = defaultdict(list)
_admin_lockout_until: dict[str, float] = {}
_ADMIN_RATE_WINDOW = 300  # 5 minutes
_ADMIN_FREE_ATTEMPTS = 5
_ADMIN_MAX_BACKOFF = 900  # 15 minutes


def check_admin_rate_limit(ip: str) -> None:
    now = time.time()
    lock_until = _admin_lockout_until.get(ip, 0.0)
    if now < lock_until:
        retry = max(1, int(lock_until - now))
        raise HTTPException(
            429,
            f"Too many attempts. Try again in {retry}s.",
            headers={"Retry-After": str(retry)},
        )


def record_admin_auth_failure(ip: str) -> None:
    now = time.time()
    recent = [t for t in _admin_auth_failures[ip] if now - t < _ADMIN_RATE_WINDOW]
    recent.append(now)
    _admin_auth_failures[ip] = recent
    if len(recent) >= _ADMIN_FREE_ATTEMPTS:
        exponent = min(len(recent) - _ADMIN_FREE_ATTEMPTS, 6)
        delay = min(_ADMIN_MAX_BACKOFF, 15 * (2 ** exponent))
        _admin_lockout_until[ip] = now + delay


def clear_admin_auth_failures(ip: str) -> None:
    _admin_auth_failures.pop(ip, None)
    _admin_lockout_until.pop(ip, None)


def reset_admin_rate_limits() -> None:
    _admin_auth_failures.clear()
    _admin_lockout_until.clear()


# ---------------------------------------------------------------------------
# Password & token hashing
# ---------------------------------------------------------------------------

def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    salt_b64 = base64.urlsafe_b64encode(salt).decode("ascii")
    dig_b64 = base64.urlsafe_b64encode(digest).decode("ascii")
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt_b64}${dig_b64}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not password or not stored_hash:
        return False
    try:
        algo, n_s, r_s, p_s, salt_b64, dig_b64 = stored_hash.split("$", 5)
        if algo != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(salt_b64.encode("ascii"))
        expected = base64.urlsafe_b64decode(dig_b64.encode("ascii"))
        computed = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(computed, expected)
    except Exception:
        return False


def validate_new_password(password: str) -> None:
    if not password or len(password) < ADMIN_MIN_PASSWORD_LEN:
        raise HTTPException(
            400,
            f"Password must be at least {ADMIN_MIN_PASSWORD_LEN} characters long",
        )


def _normalize_recovery_code(code: str) -> str:
    return "".join(ch for ch in (code or "").upper() if ch.isalnum())


def generate_recovery_codes(db: Session, count: int = RECOVERY_CODE_COUNT) -> list[str]:
    """Replace all existing recovery codes with a fresh set; returns plaintext once."""
    db.query(AdminRecoveryCode).delete(synchronize_session=False)
    plaintext: list[str] = []
    now = datetime.utcnow()
    for _ in range(count):
        raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(12))
        formatted = f"{raw[0:4]}-{raw[4:8]}-{raw[8:12]}"
        plaintext.append(formatted)
        db.add(AdminRecoveryCode(code_hash=_sha256_hex(raw), created_at=now))
    db.flush()
    return plaintext


def consume_recovery_code(db: Session, code: str) -> bool:
    norm = _normalize_recovery_code(code)
    if len(norm) < 8:
        return False
    code_hash = _sha256_hex(norm)
    row = (
        db.query(AdminRecoveryCode)
        .filter(AdminRecoveryCode.code_hash == code_hash, AdminRecoveryCode.used_at.is_(None))
        .first()
    )
    if not row:
        return False
    row.used_at = datetime.utcnow()
    db.flush()
    return True


def remaining_recovery_codes(db: Session) -> int:
    return (
        db.query(AdminRecoveryCode)
        .filter(AdminRecoveryCode.used_at.is_(None))
        .count()
    )


# ---------------------------------------------------------------------------
# Bootstrap & recovery state
# ---------------------------------------------------------------------------

def has_admin_password(db: Session) -> bool:
    return bool(_get_config(db, ADMIN_PASSWORD_HASH_KEY))


def is_passkey_only(db: Session) -> bool:
    return _get_config(db, ADMIN_PASSKEY_ONLY_KEY) == "T"


def get_passkey_count(db: Session) -> int:
    return db.query(AdminPasskey).count()


def set_admin_password(db: Session, password: str) -> None:
    _set_config(db, ADMIN_PASSWORD_HASH_KEY, hash_password(password))
    _delete_config(db, ADMIN_SETUP_TOKEN_KEY)
    db.flush()


def verify_admin_password(db: Session, password: str) -> bool:
    return verify_password(password, _get_config(db, ADMIN_PASSWORD_HASH_KEY))


def _delete_config(db: Session, key: str) -> None:
    row = db.get(BsGlobal, key)
    if row:
        db.delete(row)


def issue_setup_token(db: Session) -> str:
    """Create a one-time setup token (hashed in DB) and return plaintext."""
    token = secrets.token_urlsafe(24)
    _set_config(db, ADMIN_SETUP_TOKEN_KEY, _sha256_hex(token))
    db.flush()
    return token


def verify_and_clear_setup_token(db: Session, token: str) -> bool:
    stored = _get_config(db, ADMIN_SETUP_TOKEN_KEY)
    if not stored or not token:
        return False
    if not hmac.compare_digest(_sha256_hex(token.strip()), stored):
        return False
    _delete_config(db, ADMIN_SETUP_TOKEN_KEY)
    db.flush()
    return True


def ensure_admin_bootstrap(db: Session) -> str | None:
    """Seed admin password ONCE from ADMIN_PASSWORD, or emit a setup token.

    Once `admin_password_hash` exists in `bsglobal`, `ADMIN_PASSWORD` is
    always ignored so container restarts never overwrite a password changed
    in the UI or bypass passkey-only mode.
    """
    env_pw = os.environ.get("ADMIN_PASSWORD", "").strip()
    if has_admin_password(db):
        if env_pw:
            _logger.info(
                "ADMIN_PASSWORD is set in environment but ignored because an admin "
                "password is already configured in the database. Remove ADMIN_PASSWORD "
                "from .env."
            )
        return None

    if env_pw:
        if len(env_pw) < ADMIN_MIN_PASSWORD_LEN:
            _logger.warning(
                "ADMIN_PASSWORD is shorter than %d characters; consider changing it "
                "after signing in.",
                ADMIN_MIN_PASSWORD_LEN,
            )
        set_admin_password(db, env_pw)
        db.commit()
        msg = (
            "Admin password seeded from ADMIN_PASSWORD. "
            "You should now remove ADMIN_PASSWORD from .env."
        )
        print(msg)
        _logger.warning(msg)
        return None

    if not _get_config(db, ADMIN_SETUP_TOKEN_KEY):
        token = issue_setup_token(db)
        db.commit()
        banner = (
            "\n"
            "================================================================\n"
            "  INITIAL ADMIN SETUP REQUIRED\n"
            "  Open /admin/login and enter this one-time setup token:\n"
            f"    {token}\n"
            "================================================================\n"
        )
        print(banner, flush=True)
        _logger.warning("Generated initial admin setup token (printed to stdout).")
        return token
    return None


# ---------------------------------------------------------------------------
# CSRF origin check
# ---------------------------------------------------------------------------

def verify_csrf_origin(request: Request) -> None:
    """For cookie-authenticated mutating requests, reject cross-origin Origin headers."""
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return
    origin = request.headers.get("Origin")
    if not origin:
        return
    allowed = webauthn_origin()
    if origin.rstrip("/") != allowed:
        # Also allow 127.0.0.1 vs localhost equivalence during local dev
        p_orig = urlparse(origin)
        p_allow = urlparse(allowed)
        if not (
            p_orig.scheme == p_allow.scheme
            and p_orig.port == p_allow.port
            and p_orig.hostname in ("localhost", "127.0.0.1")
            and p_allow.hostname in ("localhost", "127.0.0.1")
        ):
            raise HTTPException(403, "Cross-origin request rejected")


# ---------------------------------------------------------------------------
# Admin sessions (server-side DB rows + HttpOnly cookie)
# ---------------------------------------------------------------------------

def create_admin_session(
    db: Session,
    request: Request,
    reauth: bool = True,
) -> tuple[str, AdminSession]:
    now = datetime.utcnow()
    token = secrets.token_urlsafe(32)
    token_hash = _sha256_hex(token)
    sess = AdminSession(
        token_hash=token_hash,
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(seconds=session_absolute_seconds()),
        reauth_until=(now + timedelta(seconds=ADMIN_REAUTH_WINDOW_SECONDS)) if reauth else None,
        ip=client_ip(request)[:64],
        user_agent=(request.headers.get("User-Agent", "") or "")[:255],
    )
    db.add(sess)
    # Opportunistic cleanup of expired sessions
    db.query(AdminSession).filter(AdminSession.expires_at < now).delete(synchronize_session=False)
    db.commit()
    return token, sess


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=ADMIN_SESSION_COOKIE,
        value=token,
        max_age=session_absolute_seconds(),
        httponly=True,
        samesite="strict",
        secure=cookie_secure(),
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=ADMIN_SESSION_COOKIE,
        httponly=True,
        samesite="strict",
        secure=cookie_secure(),
        path="/",
    )


def get_valid_admin_session(
    request: Request,
    db: Session,
    touch: bool = True,
) -> AdminSession | None:
    cookies = getattr(request, "cookies", None) or {}
    token = cookies.get(ADMIN_SESSION_COOKIE)
    if not token:
        return None
    token_hash = _sha256_hex(token)
    sess = db.get(AdminSession, token_hash)
    if not sess:
        return None
    now = datetime.utcnow()
    idle_cutoff = now - timedelta(seconds=session_idle_seconds())
    if sess.expires_at < now or sess.last_seen_at < idle_cutoff:
        db.delete(sess)
        db.commit()
        return None
    if touch and (now - sess.last_seen_at).total_seconds() >= 30:
        sess.last_seen_at = now
        db.commit()
    return sess


def is_reauth_fresh(sess: AdminSession | None) -> bool:
    if not sess or not sess.reauth_until:
        return False
    return sess.reauth_until >= datetime.utcnow()


def mark_session_reauth(db: Session, sess: AdminSession) -> None:
    sess.reauth_until = datetime.utcnow() + timedelta(seconds=ADMIN_REAUTH_WINDOW_SECONDS)
    sess.last_seen_at = datetime.utcnow()
    db.commit()


def revoke_all_admin_sessions(db: Session, except_token_hash: str | None = None) -> int:
    q = db.query(AdminSession)
    if except_token_hash:
        q = q.filter(AdminSession.token_hash != except_token_hash)
    deleted = q.delete(synchronize_session=False)
    db.commit()
    return deleted


def delete_current_admin_session(request: Request, db: Session) -> None:
    cookies = getattr(request, "cookies", None) or {}
    token = cookies.get(ADMIN_SESSION_COOKIE)
    if not token:
        return
    sess = db.get(AdminSession, _sha256_hex(token))
    if sess:
        db.delete(sess)
        db.commit()


# ---------------------------------------------------------------------------
# WebAuthn challenges
# ---------------------------------------------------------------------------

def create_webauthn_challenge(db: Session, kind: str, challenge_b64: str) -> str:
    now = datetime.utcnow()
    # Prune expired challenges
    db.query(AdminWebAuthnChallenge).filter(AdminWebAuthnChallenge.expires_at < now).delete(
        synchronize_session=False
    )
    cid = secrets.token_urlsafe(24)
    db.add(AdminWebAuthnChallenge(
        id=cid,
        challenge=challenge_b64,
        kind=kind,
        expires_at=now + timedelta(minutes=5),
        created_at=now,
    ))
    db.commit()
    return cid


def consume_webauthn_challenge(db: Session, challenge_id: str, kind: str) -> str | None:
    if not challenge_id:
        return None
    row = db.get(AdminWebAuthnChallenge, challenge_id)
    if not row or row.kind != kind:
        return None
    now = datetime.utcnow()
    challenge_b64 = row.challenge if row.expires_at >= now else None
    db.delete(row)
    db.commit()
    return challenge_b64


# ---------------------------------------------------------------------------
# Role resolution & FastAPI dependencies (single source of truth)
# ---------------------------------------------------------------------------

def resolve_pin_role(pin: str, db: Session) -> tuple[str, int | None]:
    """Resolve coach/organizer role from a club PIN. Never grants admin."""
    if not pin:
        return "none", None
    club = db.query(TeamClub).filter(TeamClub.pin == pin).first()
    if not club:
        return "none", None
    org_cfg = _get_organizer_club_id(db)
    if org_cfg and org_cfg == str(club.clubsid):
        return "organizer", club.clubsid
    return "coach", club.clubsid


def resolve_request_role(request: Request, db: Session) -> tuple[str, int | None]:
    """Resolve caller role: valid admin session cookie first, else club PIN."""
    if get_valid_admin_session(request, db, touch=True) is not None:
        return "admin", None
    pin = request.headers.get("X-Club-Pin", "")
    return resolve_pin_role(pin, db)


def require_authenticated(
    request: Request,
    db: Session = Depends(get_db),
) -> tuple[str, int | None]:
    role, caller_club = resolve_request_role(request, db)
    if role == "admin":
        verify_csrf_origin(request)
        return role, caller_club
    if role == "none":
        raise HTTPException(401, "Authentication required")
    return role, caller_club


def require_admin(
    request: Request,
    db: Session = Depends(get_db),
) -> AdminSession:
    sess = get_valid_admin_session(request, db, touch=True)
    if sess is None:
        raise HTTPException(403, "Admin access required")
    verify_csrf_origin(request)
    return sess


def require_admin_reauth(
    request: Request,
    db: Session = Depends(get_db),
) -> AdminSession:
    sess = require_admin(request, db)
    if not is_reauth_fresh(sess):
        raise HTTPException(403, "reauth_required")
    return sess


def require_organizer_or_admin(
    request: Request,
    db: Session = Depends(get_db),
) -> tuple[str, int | None]:
    role, caller_club = resolve_request_role(request, db)
    if role == "admin":
        verify_csrf_origin(request)
        return role, caller_club
    if role == "organizer":
        return role, caller_club
    raise HTTPException(403, "Organizer or admin access required")


def admin_auth_status(db: Session, sess: AdminSession | None = None) -> dict:
    passkey_count = get_passkey_count(db)
    return {
        "needs_setup": not has_admin_password(db),
        "has_password": has_admin_password(db),
        "has_passkeys": passkey_count > 0,
        "passkey_count": passkey_count,
        "passkey_only": is_passkey_only(db),
        "recovery_codes_remaining": remaining_recovery_codes(db),
        "authenticated": sess is not None,
        "reauth_valid": is_reauth_fresh(sess),
        "reauth_expires_at": (
            sess.reauth_until.isoformat() + "Z" if sess and sess.reauth_until else None
        ),
        "active_sessions": db.query(AdminSession).filter(
            AdminSession.expires_at >= datetime.utcnow()
        ).count() if sess is not None else 0,
        "rp_id": webauthn_rp_id(),
    }


# ---------------------------------------------------------------------------
# Backup restore preservation (never lock out the admin who just restored)
# ---------------------------------------------------------------------------

def snapshot_admin_auth(db: Session) -> dict:
    return {
        "config": {
            key: _get_config(db, key)
            for key in (ADMIN_PASSWORD_HASH_KEY, ADMIN_PASSKEY_ONLY_KEY, ADMIN_SETUP_TOKEN_KEY)
        },
        "passkeys": [
            {
                "credential_id": p.credential_id,
                "public_key": p.public_key,
                "sign_count": p.sign_count,
                "name": p.name,
                "transports": p.transports,
                "created_at": p.created_at,
                "last_used_at": p.last_used_at,
            }
            for p in db.query(AdminPasskey).all()
        ],
        "recovery_codes": [
            {
                "code_hash": c.code_hash,
                "used_at": c.used_at,
                "created_at": c.created_at,
            }
            for c in db.query(AdminRecoveryCode).all()
        ],
        "sessions": [
            {
                "token_hash": s.token_hash,
                "created_at": s.created_at,
                "last_seen_at": s.last_seen_at,
                "expires_at": s.expires_at,
                "reauth_until": s.reauth_until,
                "ip": s.ip,
                "user_agent": s.user_agent,
            }
            for s in db.query(AdminSession).all()
        ],
    }


def restore_admin_auth(db: Session, snap: dict) -> None:
    for key, value in (snap.get("config") or {}).items():
        if value is not None:
            _set_config(db, key, value)
        else:
            _delete_config(db, key)

    db.query(AdminPasskey).delete(synchronize_session=False)
    for p in snap.get("passkeys") or []:
        db.add(AdminPasskey(**p))

    db.query(AdminRecoveryCode).delete(synchronize_session=False)
    for c in snap.get("recovery_codes") or []:
        db.add(AdminRecoveryCode(**c))

    db.query(AdminSession).delete(synchronize_session=False)
    for s in snap.get("sessions") or []:
        db.add(AdminSession(**s))

    db.commit()
