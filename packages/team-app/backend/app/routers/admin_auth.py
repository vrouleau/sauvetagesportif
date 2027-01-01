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

"""Admin authentication router: password, WebAuthn passkeys, recovery codes, sessions."""
from __future__ import annotations

import json
import logging
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import (
    ADMIN_PASSKEY_ONLY_KEY,
    admin_auth_status,
    check_admin_rate_limit,
    clear_admin_auth_failures,
    clear_session_cookie,
    client_ip,
    consume_recovery_code,
    consume_webauthn_challenge,
    create_admin_session,
    create_webauthn_challenge,
    delete_current_admin_session,
    generate_recovery_codes,
    get_passkey_count,
    get_valid_admin_session,
    has_admin_password,
    is_passkey_only,
    mark_session_reauth,
    record_admin_auth_failure,
    remaining_recovery_codes,
    require_admin,
    require_admin_reauth,
    revoke_all_admin_sessions,
    set_admin_password,
    set_session_cookie,
    validate_new_password,
    verify_admin_password,
    verify_and_clear_setup_token,
    verify_csrf_origin,
    webauthn_origin,
    webauthn_rp_id,
    webauthn_rp_name,
)
from ..database import get_db
from ..meet_config import _set_config
from ..models import AdminPasskey, AdminSession
from ..models_team import Meet as TeamMeet

router = APIRouter(prefix="/api/admin")
_audit = logging.getLogger("audit")


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------

class AdminSetupRequest(BaseModel):
    setup_token: str = Field(..., min_length=1)
    password: str = Field(..., min_length=1)


class AdminLoginRequest(BaseModel):
    password: str | None = None
    recovery_code: str | None = None


class AdminReauthRequest(BaseModel):
    password: str | None = None
    recovery_code: str | None = None


class ChangePasswordRequest(BaseModel):
    new_password: str = Field(..., min_length=1)


class PasskeyRenameRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)


class PasskeyRegisterOptionsRequest(BaseModel):
    name: str | None = Field(default="Passkey", max_length=100)


class PasskeyVerifyRequest(BaseModel):
    challenge_id: str = Field(..., min_length=1)
    credential: dict
    name: str | None = Field(default="Passkey", max_length=100)


class PasskeyOnlyToggleRequest(BaseModel):
    enabled: bool


class RevokeSessionsRequest(BaseModel):
    include_current: bool = False


def _open_meets_payload(db: Session) -> list[dict]:
    open_meets = (
        db.query(TeamMeet)
        .filter(TeamMeet.registration_open == True)  # noqa: E712
        .order_by(TeamMeet.meetsid)
        .all()
    )
    return [{"meet_id": m.meetsid, "name": m.name, "role": "admin"} for m in open_meets]


def _serialize_passkey(pk: AdminPasskey) -> dict:
    return {
        "id": pk.id,
        "name": pk.name,
        "transports": [t for t in (pk.transports or "").split(",") if t],
        "created_at": pk.created_at.isoformat() + "Z" if pk.created_at else None,
        "last_used_at": pk.last_used_at.isoformat() + "Z" if pk.last_used_at else None,
    }


def _b64url_decode(data: str) -> bytes:
    import base64
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def _b64url_encode(data: bytes) -> str:
    import base64
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _load_webauthn():
    try:
        import webauthn
        from webauthn.helpers import options_to_json
        from webauthn.helpers.structs import (
            AuthenticatorSelectionCriteria,
            AuthenticatorTransport,
            PublicKeyCredentialDescriptor,
            ResidentKeyRequirement,
            UserVerificationRequirement,
        )
        return (
            webauthn,
            options_to_json,
            AuthenticatorSelectionCriteria,
            AuthenticatorTransport,
            PublicKeyCredentialDescriptor,
            ResidentKeyRequirement,
            UserVerificationRequirement,
        )
    except ImportError as exc:
        raise HTTPException(500, "WebAuthn support is not installed on the server") from exc


def _transport_enums(raw: str, AuthenticatorTransport):
    result = []
    for part in (raw or "").split(","):
        p = part.strip()
        if not p:
            continue
        try:
            result.append(AuthenticatorTransport(p))
        except ValueError:
            pass
    return result or None


# ---------------------------------------------------------------------------
# Status & initial setup
# ---------------------------------------------------------------------------

@router.get("/auth/status")
def auth_status(request: Request, db: Session = Depends(get_db)):
    sess = get_valid_admin_session(request, db, touch=False)
    return admin_auth_status(db, sess)


@router.get("/auth/me")
def auth_me(
    sess: AdminSession = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return {
        "role": "admin",
        "club_id": None,
        "club_name": "Admin",
        "meets": _open_meets_payload(db),
        **admin_auth_status(db, sess),
    }


@router.post("/auth/setup")
def auth_setup(
    data: AdminSetupRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    ip = client_ip(request)
    check_admin_rate_limit(ip)
    verify_csrf_origin(request)

    if has_admin_password(db):
        raise HTTPException(409, "Admin account is already configured")

    validate_new_password(data.password)

    if not verify_and_clear_setup_token(db, data.setup_token):
        record_admin_auth_failure(ip)
        _audit.info(f"[admin] SETUP_FAILED  (ip={ip})")
        raise HTTPException(401, "Invalid setup token")

    set_admin_password(db, data.password)
    clear_admin_auth_failures(ip)
    token, sess = create_admin_session(db, request, reauth=True)
    set_session_cookie(response, token)
    _audit.info(f"[admin] SETUP_COMPLETE  (ip={ip})")
    return {
        "role": "admin",
        "club_id": None,
        "club_name": "Admin",
        "meets": _open_meets_payload(db),
        **admin_auth_status(db, sess),
    }


# ---------------------------------------------------------------------------
# Password / recovery-code login, logout & re-auth
# ---------------------------------------------------------------------------

@router.post("/auth/login")
def auth_login(
    data: AdminLoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    ip = client_ip(request)
    check_admin_rate_limit(ip)
    verify_csrf_origin(request)

    if not has_admin_password(db):
        raise HTTPException(409, "admin_setup_required")

    authenticated_via = None
    if data.recovery_code:
        if consume_recovery_code(db, data.recovery_code):
            db.commit()
            authenticated_via = "recovery_code"
    elif data.password:
        if is_passkey_only(db):
            raise HTTPException(403, "passkey_only_enabled")
        if verify_admin_password(db, data.password):
            authenticated_via = "password"
    else:
        raise HTTPException(400, "Password or recovery code required")

    if not authenticated_via:
        record_admin_auth_failure(ip)
        _audit.info(f"[admin] LOGIN_FAILED  (ip={ip})")
        raise HTTPException(401, "Invalid credentials")

    clear_admin_auth_failures(ip)
    token, sess = create_admin_session(db, request, reauth=True)
    set_session_cookie(response, token)
    _audit.info(f"[admin] LOGIN ({authenticated_via})  (ip={ip})")
    return {
        "role": "admin",
        "club_id": None,
        "club_name": "Admin",
        "meets": _open_meets_payload(db),
        "method": authenticated_via,
        **admin_auth_status(db, sess),
    }


@router.post("/auth/logout")
def auth_logout(request: Request, response: Response, db: Session = Depends(get_db)):
    verify_csrf_origin(request)
    ip = client_ip(request)
    delete_current_admin_session(request, db)
    clear_session_cookie(response)
    _audit.info(f"[admin] LOGOUT  (ip={ip})")
    return {"ok": True}


@router.post("/auth/reauth")
def auth_reauth(
    data: AdminReauthRequest,
    request: Request,
    sess: AdminSession = Depends(require_admin),
    db: Session = Depends(get_db),
):
    ip = client_ip(request)
    check_admin_rate_limit(ip)

    ok = False
    method = ""
    if data.recovery_code:
        ok = consume_recovery_code(db, data.recovery_code)
        if ok:
            db.commit()
            method = "recovery_code"
    elif data.password:
        if is_passkey_only(db):
            raise HTTPException(403, "passkey_only_enabled")
        ok = verify_admin_password(db, data.password)
        method = "password"
    else:
        raise HTTPException(400, "Password or recovery code required")

    if not ok:
        record_admin_auth_failure(ip)
        _audit.info(f"[admin] REAUTH_FAILED  (ip={ip})")
        raise HTTPException(401, "Invalid credentials")

    clear_admin_auth_failures(ip)
    mark_session_reauth(db, sess)
    _audit.info(f"[admin] REAUTH ({method})  (ip={ip})")
    return {"ok": True, "reauth_valid": True, "reauth_expires_at": sess.reauth_until.isoformat() + "Z"}


# ---------------------------------------------------------------------------
# Password, passkey-only mode, recovery codes & session management
# ---------------------------------------------------------------------------

@router.post("/change-password")
def change_password(
    data: ChangePasswordRequest,
    request: Request,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    validate_new_password(data.new_password)
    set_admin_password(db, data.new_password)
    revoked = revoke_all_admin_sessions(db, except_token_hash=sess.token_hash)
    mark_session_reauth(db, sess)
    _audit.info(f"[admin] PASSWORD_CHANGED (revoked_other_sessions={revoked})  (ip={client_ip(request)})")
    return {"ok": True, "revoked_sessions": revoked}


@router.post("/sessions/revoke-all")
def revoke_sessions(
    data: RevokeSessionsRequest,
    request: Request,
    response: Response,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    keep = None if data.include_current else sess.token_hash
    revoked = revoke_all_admin_sessions(db, except_token_hash=keep)
    if data.include_current:
        clear_session_cookie(response)
    _audit.info(f"[admin] SESSIONS_REVOKED (count={revoked}, include_current={data.include_current})  (ip={client_ip(request)})")
    return {"ok": True, "revoked": revoked}


@router.put("/passkey-only")
def toggle_passkey_only(
    data: PasskeyOnlyToggleRequest,
    request: Request,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    new_codes: list[str] | None = None
    if data.enabled:
        if get_passkey_count(db) < 2:
            raise HTTPException(
                400,
                "At least 2 passkeys must be registered before disabling password login",
            )
        _set_config(db, ADMIN_PASSKEY_ONLY_KEY, "T")
        if remaining_recovery_codes(db) == 0:
            new_codes = generate_recovery_codes(db)
    else:
        _set_config(db, ADMIN_PASSKEY_ONLY_KEY, "F")
    db.commit()
    _audit.info(f"[admin] PASSKEY_ONLY={'T' if data.enabled else 'F'}  (ip={client_ip(request)})")
    return {
        "ok": True,
        "passkey_only": data.enabled,
        "recovery_codes": new_codes,
        "recovery_codes_remaining": remaining_recovery_codes(db),
    }


@router.post("/recovery-codes/regenerate")
def regenerate_recovery_codes(
    request: Request,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    codes = generate_recovery_codes(db)
    db.commit()
    _audit.info(f"[admin] RECOVERY_CODES_REGENERATED  (ip={client_ip(request)})")
    return {"ok": True, "recovery_codes": codes, "recovery_codes_remaining": len(codes)}


# ---------------------------------------------------------------------------
# WebAuthn passkeys CRUD, login & re-auth
# ---------------------------------------------------------------------------

@router.get("/passkeys", dependencies=[Depends(require_admin)])
def list_passkeys(db: Session = Depends(get_db)):
    rows = db.query(AdminPasskey).order_by(AdminPasskey.created_at.desc()).all()
    return [_serialize_passkey(p) for p in rows]


@router.patch("/passkeys/{passkey_id}", dependencies=[Depends(require_admin)])
def rename_passkey(passkey_id: int, data: PasskeyRenameRequest, db: Session = Depends(get_db)):
    pk = db.get(AdminPasskey, passkey_id)
    if not pk:
        raise HTTPException(404, "Passkey not found")
    pk.name = data.name.strip()
    db.commit()
    return _serialize_passkey(pk)


@router.delete("/passkeys/{passkey_id}")
def delete_passkey(
    passkey_id: int,
    request: Request,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    pk = db.get(AdminPasskey, passkey_id)
    if not pk:
        raise HTTPException(404, "Passkey not found")
    if is_passkey_only(db) and get_passkey_count(db) <= 1:
        raise HTTPException(400, "Cannot delete the last passkey while passkey-only mode is enabled")
    db.delete(pk)
    db.commit()
    _audit.info(f"[admin] PASSKEY_DELETED id={passkey_id} name={pk.name!r}  (ip={client_ip(request)})")
    return {"ok": True}


@router.post("/passkeys/register/options")
def passkey_register_options(
    data: PasskeyRegisterOptionsRequest | None = None,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    (
        webauthn,
        options_to_json,
        AuthenticatorSelectionCriteria,
        AuthenticatorTransport,
        PublicKeyCredentialDescriptor,
        ResidentKeyRequirement,
        UserVerificationRequirement,
    ) = _load_webauthn()

    existing = db.query(AdminPasskey).all()
    exclude = [
        PublicKeyCredentialDescriptor(
            id=_b64url_decode(p.credential_id),
            transports=_transport_enums(p.transports, AuthenticatorTransport),
        )
        for p in existing
    ]

    opts = webauthn.generate_registration_options(
        rp_id=webauthn_rp_id(),
        rp_name=webauthn_rp_name(),
        user_id=b"sauvetageteam-admin",
        user_name="admin",
        user_display_name="SauvetageTeam Admin",
        exclude_credentials=exclude,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
    )
    challenge_b64 = _b64url_encode(opts.challenge)
    challenge_id = create_webauthn_challenge(db, "register", challenge_b64)
    return {
        "challenge_id": challenge_id,
        "options": json.loads(options_to_json(opts)),
    }


@router.post("/passkeys/register/verify")
def passkey_register_verify(
    data: PasskeyVerifyRequest,
    request: Request,
    sess: AdminSession = Depends(require_admin_reauth),
    db: Session = Depends(get_db),
):
    (webauthn, *_) = _load_webauthn()
    challenge_b64 = consume_webauthn_challenge(db, data.challenge_id, "register")
    if not challenge_b64:
        raise HTTPException(400, "Invalid or expired passkey challenge")

    try:
        verified = webauthn.verify_registration_response(
            credential=data.credential,
            expected_challenge=_b64url_decode(challenge_b64),
            expected_origin=webauthn_origin(),
            expected_rp_id=webauthn_rp_id(),
        )
    except Exception as exc:
        _audit.info(f"[admin] PASSKEY_REGISTER_FAILED err={exc}  (ip={client_ip(request)})")
        raise HTTPException(400, f"Passkey verification failed: {exc}")

    cred_id_b64 = _b64url_encode(verified.credential_id)
    if db.query(AdminPasskey).filter(AdminPasskey.credential_id == cred_id_b64).first():
        raise HTTPException(409, "Passkey already registered")

    transports = ""
    raw_resp = data.credential.get("response") or {}
    if isinstance(raw_resp.get("transports"), list):
        transports = ",".join(str(t) for t in raw_resp["transports"])

    pk = AdminPasskey(
        credential_id=cred_id_b64,
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count or 0,
        name=(data.name or "Passkey").strip()[:100] or "Passkey",
        transports=transports,
        created_at=datetime.utcnow(),
    )
    db.add(pk)
    db.commit()
    db.refresh(pk)
    _audit.info(f"[admin] PASSKEY_ADDED id={pk.id} name={pk.name!r}  (ip={client_ip(request)})")
    return _serialize_passkey(pk)


def _authentication_options(db: Session, kind: str) -> dict:
    (
        webauthn,
        options_to_json,
        _sel,
        AuthenticatorTransport,
        PublicKeyCredentialDescriptor,
        _rk,
        UserVerificationRequirement,
    ) = _load_webauthn()

    passkeys = db.query(AdminPasskey).all()
    if not passkeys:
        raise HTTPException(404, "No passkeys registered")

    allow = [
        PublicKeyCredentialDescriptor(
            id=_b64url_decode(p.credential_id),
            transports=_transport_enums(p.transports, AuthenticatorTransport),
        )
        for p in passkeys
    ]
    opts = webauthn.generate_authentication_options(
        rp_id=webauthn_rp_id(),
        allow_credentials=allow,
        user_verification=UserVerificationRequirement.PREFERRED,
    )
    challenge_id = create_webauthn_challenge(db, kind, _b64url_encode(opts.challenge))
    return {
        "challenge_id": challenge_id,
        "options": json.loads(options_to_json(opts)),
    }


def _verify_assertion(db: Session, data: PasskeyVerifyRequest, kind: str) -> AdminPasskey:
    (webauthn, *_) = _load_webauthn()
    challenge_b64 = consume_webauthn_challenge(db, data.challenge_id, kind)
    if not challenge_b64:
        raise HTTPException(400, "Invalid or expired passkey challenge")

    cred_id = data.credential.get("id") or ""
    pk = db.query(AdminPasskey).filter(AdminPasskey.credential_id == cred_id).first()
    if not pk:
        raise HTTPException(401, "Unknown passkey")

    try:
        verified = webauthn.verify_authentication_response(
            credential=data.credential,
            expected_challenge=_b64url_decode(challenge_b64),
            expected_origin=webauthn_origin(),
            expected_rp_id=webauthn_rp_id(),
            credential_public_key=pk.public_key,
            credential_current_sign_count=pk.sign_count,
        )
    except Exception as exc:
        raise HTTPException(401, f"Passkey verification failed: {exc}")

    pk.sign_count = verified.new_sign_count
    pk.last_used_at = datetime.utcnow()
    db.commit()
    return pk


@router.post("/passkeys/login/options")
def passkey_login_options(request: Request, db: Session = Depends(get_db)):
    check_admin_rate_limit(client_ip(request))
    return _authentication_options(db, "login")


@router.post("/passkeys/login/verify")
def passkey_login_verify(
    data: PasskeyVerifyRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    ip = client_ip(request)
    check_admin_rate_limit(ip)
    verify_csrf_origin(request)
    try:
        pk = _verify_assertion(db, data, "login")
    except HTTPException:
        record_admin_auth_failure(ip)
        _audit.info(f"[admin] LOGIN_FAILED (passkey)  (ip={ip})")
        raise

    clear_admin_auth_failures(ip)
    token, sess = create_admin_session(db, request, reauth=True)
    set_session_cookie(response, token)
    _audit.info(f"[admin] LOGIN (passkey/{pk.name})  (ip={ip})")
    return {
        "role": "admin",
        "club_id": None,
        "club_name": "Admin",
        "meets": _open_meets_payload(db),
        "method": "passkey",
        **admin_auth_status(db, sess),
    }


@router.post("/passkeys/reauth/options")
def passkey_reauth_options(
    sess: AdminSession = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _authentication_options(db, "reauth")


@router.post("/passkeys/reauth/verify")
def passkey_reauth_verify(
    data: PasskeyVerifyRequest,
    request: Request,
    sess: AdminSession = Depends(require_admin),
    db: Session = Depends(get_db),
):
    ip = client_ip(request)
    check_admin_rate_limit(ip)
    try:
        pk = _verify_assertion(db, data, "reauth")
    except HTTPException:
        record_admin_auth_failure(ip)
        _audit.info(f"[admin] REAUTH_FAILED (passkey)  (ip={ip})")
        raise

    clear_admin_auth_failures(ip)
    mark_session_reauth(db, sess)
    _audit.info(f"[admin] REAUTH (passkey/{pk.name})  (ip={ip})")
    return {"ok": True, "reauth_valid": True, "reauth_expires_at": sess.reauth_until.isoformat() + "Z"}
