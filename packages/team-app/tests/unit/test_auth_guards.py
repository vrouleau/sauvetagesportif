# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""Regression tests for authentication guards on athletes, registrations, relays, and SERC."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.database import get_db  # noqa: E402
from app.models import Base, BsGlobal, SwimEvent, SwimResult, SwimSession, SwimStyle, AgeGroup  # noqa: E402
from app.models_team import Meet, Member, Relay, RelayPos, TeamClub  # noqa: E402
from app.routers import api, serc, serc_print  # noqa: E402


ADMIN_PIN = "999999"
ORG_PIN = "222222"
COACH1_PIN = "111111"
COACH2_PIN = "333333"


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
    db.add(BsGlobal(name="admin_pin", data=ADMIN_PIN))
    db.add(BsGlobal(name="current_meetsid", data="1"))
    db.add(Meet(meetsid=1, name="Test Meet", registration_open=True))
    db.flush()
    api._set_organizer_club_id(db, "2", meetsid=1)
    db.add(TeamClub(clubsid=1, name="Club A", code="CLA", pin=COACH1_PIN))
    db.add(TeamClub(clubsid=2, name="Org Club", code="ORG", pin=ORG_PIN))
    db.add(TeamClub(clubsid=3, name="Club B", code="CLB", pin=COACH2_PIN))
    db.flush()
    db.add(Member(membersid=10, firstname="Alice", lastname="A", gender=2, clubsid=1))
    db.add(Member(membersid=20, firstname="Bob", lastname="B", gender=1, clubsid=3))
    db.add(SwimStyle(swimstyleid=500, distance=100, relaycount=1, name="100m Obs"))
    db.add(SwimStyle(swimstyleid=520, distance=50, relaycount=4, name="4x50m Obs"))
    db.add(SwimSession(meetsid=1, swimsessionid=1, name="S1"))
    db.add(SwimEvent(meetsid=1, swimeventid=1, swimsessionid=1, swimstyleid=500, eventnumber=1, gender=0, round=1))
    db.add(SwimEvent(meetsid=1, swimeventid=2, swimsessionid=1, swimstyleid=520, eventnumber=2, gender=0, round=1))
    db.add(AgeGroup(meetsid=1, agegroupid=1, swimeventid=1, agemin=0, agemax=99, gender=0))
    db.add(AgeGroup(meetsid=1, agegroupid=2, swimeventid=2, agemin=0, agemax=99, gender=0))
    db.add(SwimResult(swimresultid=100, meetsid=1, athleteid=10, swimeventid=1, age_code="Open"))
    db.add(Relay(relaysid=50, meetsid=1, clubsid=1, stylesid=520, teamnumb=1, gender=0, minage=0, maxage=99))
    db.flush()
    db.add(RelayPos(relaysid=50, numb=1, membersid=None))
    db.commit()
    db.close()

    app = FastAPI()
    app.include_router(api.router)
    app.include_router(serc.router)
    app.include_router(serc_print.router)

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


class TestUnauthenticatedRejected:
    """Missing or invalid X-Club-Pin must return 401 on all athlete, registration, and relay endpoints."""

    @pytest.mark.parametrize("headers", [{}, {"X-Club-Pin": ""}, {"X-Club-Pin": "000000"}])
    def test_athlete_and_registration_endpoints_require_auth(self, client, headers):
        assert client.post("/api/athletes", json={
            "first_name": "Evil", "last_name": "User", "club_id": 1, "gender": "M",
        }, headers=headers).status_code == 401
        assert client.put("/api/athletes/10", json={"first_name": "Hacked"}, headers=headers).status_code == 401
        assert client.delete("/api/athletes/10", headers=headers).status_code == 401
        assert client.get("/api/athletes/10/registration", headers=headers).status_code == 401
        assert client.get("/api/athletes/10/history", headers=headers).status_code == 401
        assert client.post("/api/registrations", json={
            "athlete_id": 10, "event_id": 1, "age_code": "Open",
        }, headers=headers).status_code == 401
        assert client.delete("/api/registrations/100", headers=headers).status_code == 401

    @pytest.mark.parametrize("headers", [{}, {"X-Club-Pin": ""}, {"X-Club-Pin": "000000"}])
    def test_relay_endpoints_require_auth(self, client, headers):
        assert client.get("/api/relay-teams", headers=headers).status_code == 401
        assert client.post("/api/relay-teams", json={
            "event_id": 2, "age_code": "Open", "club_id": 1,
        }, headers=headers).status_code == 401
        assert client.delete("/api/relay-teams/50", headers=headers).status_code == 401
        assert client.put("/api/relay-teams/50/members/1", json={"athleteId": 10}, headers=headers).status_code == 401
        assert client.put("/api/relay-teams/50/name", json={"name": "Pwned"}, headers=headers).status_code == 401
        assert client.put("/api/relay-teams/50/entry-time", json={"entryTimeMs": 60000}, headers=headers).status_code == 401
        assert client.put("/api/relay-teams/50/hc", json={"isHC": True}, headers=headers).status_code == 401


class TestCoachClubIsolation:
    """A coach cannot read or modify another club's athletes, registrations, or history."""

    def test_coach_cannot_access_other_club_athlete_details(self, client):
        h = {"X-Club-Pin": COACH2_PIN}
        assert client.get("/api/athletes/10/registration", headers=h).status_code == 403
        assert client.get("/api/athletes/10/history", headers=h).status_code == 403
        assert client.put("/api/athletes/10", json={"first_name": "X"}, headers=h).status_code == 403
        assert client.delete("/api/athletes/10", headers=h).status_code == 403
        assert client.delete("/api/registrations/100", headers=h).status_code == 403

    def test_coach_can_access_own_club_athlete(self, client):
        h = {"X-Club-Pin": COACH1_PIN}
        assert client.get("/api/athletes/10/registration", headers=h).status_code == 200
        assert client.get("/api/athletes/10/history", headers=h).status_code == 200


class TestSercAuth:
    """SERC endpoints require organizer/admin PIN, or judge QR token for judge-facing routes."""

    def test_unauthenticated_and_coach_rejected(self, client):
        for headers in ({}, {"X-Club-Pin": COACH1_PIN}, {"X-Serc-Token": "wrong"}):
            assert client.get("/api/serc/judge-token", headers=headers).status_code == 403
            assert client.post("/api/serc/config", json={"num_victims": 2}, headers=headers).status_code == 403
            assert client.put("/api/serc/draw-order/1", json={"team_ids": []}, headers=headers).status_code == 403
            assert client.post("/api/serc/draw-order/1/randomize", headers=headers).status_code == 403
            assert client.put("/api/serc/disqualification", json={
                "draw": 1, "relay_team_id": 50, "code": "1",
            }, headers=headers).status_code == 403

            assert client.get("/api/serc/config", headers=headers).status_code == 401
            assert client.get("/api/serc/teams", headers=headers).status_code == 401
            assert client.get("/api/serc/draw-order/1", headers=headers).status_code == 401
            assert client.get("/api/serc/scores/1", headers=headers).status_code == 401
            assert client.get("/api/serc/disqualifications", headers=headers).status_code == 401
            assert client.put("/api/serc/score", json={
                "draw": 1, "relay_team_id": 50, "section": "overall", "field": "assessment", "value": 8,
            }, headers=headers).status_code == 401
            assert client.get("/api/serc/print/sheets?lang=fr", headers=headers).status_code == 401

    def test_organizer_and_judge_token_flow(self, client):
        org_h = {"X-Club-Pin": ORG_PIN}
        assert client.post("/api/serc/config", json={"num_victims": 2}, headers=org_h).status_code == 200
        tok_r = client.get("/api/serc/judge-token", headers=org_h)
        assert tok_r.status_code == 200
        token = tok_r.json()["token"]
        assert len(token) >= 16

        # Judge token works for scoring and reading, but NOT for config/randomize/DSQ
        judge_h = {"X-Serc-Token": token}
        assert client.get("/api/serc/config", headers=judge_h).status_code == 200
        assert client.get("/api/serc/teams", headers=judge_h).status_code == 200
        assert client.put("/api/serc/score", json={
            "draw": 1, "relay_team_id": 50, "section": "overall", "field": "assessment", "value": 7.5,
        }, headers=judge_h).status_code == 200
        assert client.get(f"/api/serc/print/sheets?lang=fr&token={token}").status_code == 200

        # Judge cannot mutate admin/organizer SERC settings
        assert client.post("/api/serc/config", json={"num_victims": 5}, headers=judge_h).status_code == 403
        assert client.post("/api/serc/draw-order/1/randomize", headers=judge_h).status_code == 403
        assert client.put("/api/serc/disqualification", json={
            "draw": 1, "relay_team_id": 50, "code": "1",
        }, headers=judge_h).status_code == 403

        # Public SERC results and DSQ codes remain readable
        assert client.get("/api/serc/results").status_code == 200
        assert client.get("/api/serc/dsq-codes?lang=fr").status_code == 200
