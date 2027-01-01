# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""Unit tests for hardened admin authentication (password, sessions, CSRF, setup, passkey-only, recovery codes)."""
from __future__ import annotations

import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.auth import (  # noqa: E402
    ADMIN_PASSKEY_ONLY_KEY,
    ADMIN_PASSWORD_HASH_KEY,
    ensure_admin_bootstrap,
    hash_password,
    reset_admin_rate_limits,
    verify_password,
)
from app.database import get_db  # noqa: E402
from app.models import AdminPasskey, AdminSession, Base, BsGlobal  # noqa: E402
from app.models_team import Meet, TeamClub  # noqa: E402
from app.routers import admin_auth, api  # noqa: E402

PW = "very-strong-admin-password-123"


@pytest.fixture()
def env():
    reset_admin_rate_limits()
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _enable_fk(dbapi_conn, _record):
        dbapi_conn.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine)

    app = FastAPI()
    app.include_router(admin_auth.router)
    app.include_router(api.router)

    def _override_db():
        s = SessionLocal()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _override_db
    with TestClient(app) as tc:
        yield tc, SessionLocal
    engine.dispose()


def test_scrypt_hash_and_verify():
    h = hash_password(PW)
    assert h.startswith("scrypt$")
    assert PW not in h
    assert verify_password(PW, h) is True
    assert verify_password("wrong-password", h) is False
    assert verify_password("", h) is False


def test_bootstrap_seed_only_then_env_ignored(env, monkeypatch):
    _tc, SessionLocal = env
    db = SessionLocal()
    try:
        monkeypatch.setenv("ADMIN_PASSWORD", PW)
        ensure_admin_bootstrap(db)
        first_hash = db.get(BsGlobal, ADMIN_PASSWORD_HASH_KEY).data
        assert verify_password(PW, first_hash)

        # Changing ADMIN_PASSWORD in env on later boots must NOT overwrite DB hash
        monkeypatch.setenv("ADMIN_PASSWORD", "different-env-password-999")
        ensure_admin_bootstrap(db)
        second_hash = db.get(BsGlobal, ADMIN_PASSWORD_HASH_KEY).data
        assert second_hash == first_hash
        assert verify_password(PW, second_hash)
    finally:
        db.close()


def test_first_boot_setup_token_flow(env, monkeypatch):
    tc, SessionLocal = env
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    db = SessionLocal()
    try:
        token = ensure_admin_bootstrap(db)
        assert token and len(token) >= 20
    finally:
        db.close()

    assert tc.get("/api/admin/auth/status").json()["needs_setup"] is True
    # Short password rejected
    r_short = tc.post("/api/admin/auth/setup", json={"setup_token": token, "password": "short"})
    assert r_short.status_code == 400
    # Valid setup completes and sets cookie
    r_ok = tc.post("/api/admin/auth/setup", json={"setup_token": token, "password": PW})
    assert r_ok.status_code == 200
    assert r_ok.json()["authenticated"] is True
    assert tc.get("/api/admin/auth/me").status_code == 200
    # Cannot re-run setup
    assert tc.post("/api/admin/auth/setup", json={"setup_token": token, "password": PW}).status_code == 409


def test_club_pin_endpoint_never_grants_admin(env):
    tc, SessionLocal = env
    db = SessionLocal()
    try:
        db.add(BsGlobal(name="admin_pin", data="314159"))
        db.add(Meet(meetsid=1, name="M", registration_open=True))
        db.add(TeamClub(clubsid=1, name="Club A", code="CLA", pin="111111"))
        db.commit()
    finally:
        db.close()

    assert tc.post("/api/auth", json={"pin": "314159"}).status_code == 401
    assert tc.get("/api/admin/auth/me", headers={"X-Club-Pin": "314159"}).status_code == 403
    assert tc.post("/api/auth", json={"pin": "111111"}).status_code == 200
    assert tc.get("/api/admin/auth/me", headers={"X-Club-Pin": "111111"}).status_code == 403


def test_reauth_required_for_sensitive_actions(env, monkeypatch):
    tc, SessionLocal = env
    monkeypatch.setenv("ADMIN_PASSWORD", PW)
    db = SessionLocal()
    try:
        ensure_admin_bootstrap(db)
    finally:
        db.close()

    assert tc.post("/api/admin/auth/login", json={"password": PW}).status_code == 200
    # Fresh login allows password change
    assert tc.post("/api/admin/change-password", json={"new_password": "new-strong-password-456"}).status_code == 200

    # Expire reauth_until in DB
    db = SessionLocal()
    try:
        for s in db.query(AdminSession).all():
            s.reauth_until = datetime.utcnow() - timedelta(seconds=1)
        db.commit()
    finally:
        db.close()

    r = tc.post("/api/admin/change-password", json={"new_password": "another-strong-password-789"})
    assert r.status_code == 403
    assert r.json()["detail"] == "reauth_required"

    # Re-auth restores access
    assert tc.post("/api/admin/auth/reauth", json={"password": "new-strong-password-456"}).status_code == 200
    assert tc.post("/api/admin/change-password", json={"new_password": "another-strong-password-789"}).status_code == 200


def test_passkey_only_requires_two_passkeys_and_recovery_codes_work(env, monkeypatch):
    tc, SessionLocal = env
    monkeypatch.setenv("ADMIN_PASSWORD", PW)
    db = SessionLocal()
    try:
        ensure_admin_bootstrap(db)
    finally:
        db.close()

    assert tc.post("/api/admin/auth/login", json={"password": PW}).status_code == 200
    # Cannot enable passkey-only with 0 passkeys
    assert tc.put("/api/admin/passkey-only", json={"enabled": True}).status_code == 400

    # Add 2 fake passkey records
    db = SessionLocal()
    try:
        db.add(AdminPasskey(credential_id="pk1", public_key=b"k1", name="Key 1"))
        db.add(AdminPasskey(credential_id="pk2", public_key=b"k2", name="Key 2"))
        db.commit()
    finally:
        db.close()

    r = tc.put("/api/admin/passkey-only", json={"enabled": True})
    assert r.status_code == 200
    codes = r.json()["recovery_codes"]
    assert len(codes) == 10

    # Password login is now blocked
    tc.post("/api/admin/auth/logout", json={})
    r_pw = tc.post("/api/admin/auth/login", json={"password": PW})
    assert r_pw.status_code == 403
    assert r_pw.json()["detail"] == "passkey_only_enabled"

    # Recovery code logs in ONCE
    r_rec = tc.post("/api/admin/auth/login", json={"recovery_code": codes[0]})
    assert r_rec.status_code == 200
    assert r_rec.json()["method"] == "recovery_code"
    assert r_rec.json()["recovery_codes_remaining"] == 9

    tc.post("/api/admin/auth/logout", json={})
    assert tc.post("/api/admin/auth/login", json={"recovery_code": codes[0]}).status_code == 401


def test_cross_origin_mutating_request_rejected(env, monkeypatch):
    tc, SessionLocal = env
    monkeypatch.setenv("ADMIN_PASSWORD", PW)
    monkeypatch.setenv("WEBAUTHN_ORIGIN", "https://team.example.com")
    db = SessionLocal()
    try:
        ensure_admin_bootstrap(db)
    finally:
        db.close()

    r = tc.post(
        "/api/admin/auth/login",
        json={"password": PW},
        headers={"Origin": "https://evil.example.com"},
    )
    assert r.status_code == 403


def test_empty_webauthn_origin_falls_back_to_app_base_url(env, monkeypatch):
    """docker-compose passes WEBAUTHN_ORIGIN="" when unset; it must fall back to APP_BASE_URL."""
    tc, SessionLocal = env
    monkeypatch.setenv("ADMIN_PASSWORD", PW)
    monkeypatch.setenv("WEBAUTHN_ORIGIN", "")
    monkeypatch.setenv("APP_BASE_URL", "http://localhost:8001")
    db = SessionLocal()
    try:
        ensure_admin_bootstrap(db)
    finally:
        db.close()

    r_ok = tc.post(
        "/api/admin/auth/login",
        json={"password": PW},
        headers={"Origin": "http://localhost:8001"},
    )
    assert r_ok.status_code == 200

    r_bad = tc.post(
        "/api/admin/auth/login",
        json={"password": PW},
        headers={"Origin": "https://evil.example.com"},
    )
    assert r_bad.status_code == 403
