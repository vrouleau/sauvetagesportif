# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""Regression test: billing-enabled GEMINI_KEY_PAID is omitted from organizer .lxf exports."""
from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.auth import set_admin_password  # noqa: E402
from app.database import get_db  # noqa: E402
from app.models import Base, BsGlobal  # noqa: E402
from app.models_team import Meet, TeamClub  # noqa: E402
from app.routers import admin_auth, api  # noqa: E402

ADMIN_PASSWORD = "correct-horse-battery-staple"
ORG_PIN = "222222"


@pytest.fixture()
def client():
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

    db = SessionLocal()
    set_admin_password(db, ADMIN_PASSWORD)
    db.add(BsGlobal(name="current_meetsid", data="1"))
    db.add(Meet(meetsid=1, name="Test Meet", registration_open=True))
    db.add(TeamClub(clubsid=2, name="Org Club", code="ORG", pin=ORG_PIN))
    db.flush()
    api._set_organizer_club_id(db, "2", meetsid=1)
    db.commit()
    db.close()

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
        yield tc
    engine.dispose()


def test_paid_gemini_key_omitted_for_organizer_included_for_admin(client):
    login_r = client.post("/api/admin/auth/login", json={"password": ADMIN_PASSWORD})
    assert login_r.status_code == 200

    r = client.post(
        "/api/admin/gemini-keys",
        json={"freeKey": "free-abc", "paidKey": "paid-xyz"},
    )
    assert r.status_code == 200

    # Organizer export (club PIN, separate client without admin cookie) must NOT contain gemini_paid
    client.cookies.clear()
    org_r = client.get("/api/export/registrations-lxf", headers={"X-Club-Pin": ORG_PIN})
    assert org_r.status_code == 200
    with zipfile.ZipFile(io.BytesIO(org_r.content)) as z:
        org_keys = json.loads(z.read(".keys").decode("utf-8"))
    assert org_keys.get("gemini_free") == "free-abc"
    assert "gemini_paid" not in org_keys

    # Admin export (cookie session) may include gemini_paid
    assert client.post("/api/admin/auth/login", json={"password": ADMIN_PASSWORD}).status_code == 200
    adm_r = client.get("/api/export/registrations-lxf")
    assert adm_r.status_code == 200
    with zipfile.ZipFile(io.BytesIO(adm_r.content)) as z:
        adm_keys = json.loads(z.read(".keys").decode("utf-8"))
    assert adm_keys.get("gemini_free") == "free-abc"
    assert adm_keys.get("gemini_paid") == "paid-xyz"
