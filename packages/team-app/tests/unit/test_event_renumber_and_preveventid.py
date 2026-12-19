# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""Unit tests for team-app event renumbering and prelim-final preveventid persistence."""
from __future__ import annotations

import sys
import zipfile
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import Base, SwimSession, SwimEvent, SwimStyle, BsGlobal
from app.models_team import Meet, TeamClub, Event as TeamEvent, Relay
from app.events import _load_from_parsed
from app.export import generate_meet_lxf_from_db, _meet_struct_from_db
from app.meet_parser import ParsedMeet, MeetSession, MeetEvent
from app.routers import api


@pytest.fixture()
def db_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    TestSession = sessionmaker(bind=engine)
    session = TestSession()
    yield session
    session.close()
    engine.dispose()


def _req(meet_id: int = 1):
    return SimpleNamespace(headers={"X-Meet-Id": str(meet_id)})


def _event_attrs(lxf_bytes: bytes) -> dict[str, dict]:
    with zipfile.ZipFile(BytesIO(lxf_bytes)) as z:
        xml_bytes = z.read("meet.lef")
    root = ET.fromstring(xml_bytes)
    return {el.attrib["eventid"]: el.attrib for el in root.iter("EVENT")}


def test_load_and_export_preserve_cross_session_preveventid_and_sortcode(db_session):
    """Importing a meet with cross-session prelim/final links (distinct event numbers)
    must persist preveventid on SwimEvent, keep 1-based sortcode, and round-trip
    preveventid through both LXF exporters."""
    db_session.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    parsed = ParsedMeet(
        meet_name="Prelim Final Test",
        course="LCM",
        sessions=[
            MeetSession(
                number=1,
                name="Prelims",
                events=[
                    MeetEvent(
                        eventid=101, number=100, gender="F", round="TIM",
                        event_type="", swimstyleid=511, distance=100, relaycount=1,
                        style_name="100m Mannequin", preveventid=-1,
                    ),
                    MeetEvent(
                        eventid=2083, number=1, gender="F", round="PRE",
                        event_type="", swimstyleid=511, distance=100, relaycount=1,
                        style_name="100m Mannequin", preveventid=-1,
                    ),
                ],
            ),
            MeetSession(
                number=2,
                name="Finals",
                events=[
                    MeetEvent(
                        eventid=2102, number=3, gender="F", round="FIN",
                        event_type="", swimstyleid=511, distance=100, relaycount=1,
                        style_name="100m Mannequin", preveventid=2083,
                    ),
                ],
            ),
        ],
    )

    _load_from_parsed(db_session, parsed)

    # First event must have sortcode=1 (not 0) so list_sessions preserves order
    sessions = api.list_sessions(_req(1), db=db_session)
    assert [e["id"] for e in sessions[0]["events"]] == [101, 2083]
    assert sessions[0]["events"][0]["prevEventId"] is None
    assert sessions[1]["events"][0]["id"] == 2102
    assert sessions[1]["events"][0]["prevEventId"] == 2083

    # Structure export preserves stored cross-session preveventid
    lxf_bytes = generate_meet_lxf_from_db(db_session, meetsid=1)
    attrs = _event_attrs(lxf_bytes)
    assert attrs["2102"]["preveventid"] == "2083"
    assert attrs["2083"]["preveventid"] == "-1"

    # Entries export's meet structure builder also preserves stored preveventid
    struct = _meet_struct_from_db(db_session, meetsid=1)
    by_id = {ev.eventid: ev for s in struct.sessions for ev in s.events}
    assert by_id[2102].preveventid == 2083


def test_atomic_renumber_events_handles_swaps_finals_and_remaps_relays(db_session):
    """PUT /events/renumber must atomically renumber events (including linked finals
    and swapped numbers) and remap Relay.eventnumb + TeamEvent.numb without clobbering."""
    db_session.add(Meet(meetsid=1, name="Meet", registration_open=True))
    db_session.add(TeamClub(clubsid=1, name="Club A", code="CLA"))
    db_session.add(SwimSession(swimsessionid=1, meetsid=1, name="S1", sessionnumber=1))
    db_session.add(SwimSession(swimsessionid=2, meetsid=1, name="S2", sessionnumber=2))
    db_session.add(SwimStyle(swimstyleid=511, distance=100, name="Indiv", relaycount=1, stroke=1))
    db_session.add(SwimStyle(swimstyleid=527, distance=200, name="Relay", relaycount=4, stroke=1))

    # Session 1: event #100 (id=1), prelim #1 (id=2), relay #36 (id=3)
    # Session 2: linked final #3 (id=4, preveventid=2), relay #37 (id=5)
    db_session.add_all([
        SwimEvent(swimeventid=1, meetsid=1, swimsessionid=1, swimstyleid=511,
                  eventnumber=100, gender=2, round=5, sortcode=1, internalevent="F", preveventid=-1),
        SwimEvent(swimeventid=2, meetsid=1, swimsessionid=1, swimstyleid=511,
                  eventnumber=1, gender=2, round=1, sortcode=2, internalevent="F", preveventid=-1),
        SwimEvent(swimeventid=3, meetsid=1, swimsessionid=1, swimstyleid=527,
                  eventnumber=36, gender=1, round=5, sortcode=3, internalevent="F", preveventid=-1),
        SwimEvent(swimeventid=4, meetsid=1, swimsessionid=2, swimstyleid=511,
                  eventnumber=3, gender=2, round=4, sortcode=1, internalevent="F", preveventid=2),
        SwimEvent(swimeventid=5, meetsid=1, swimsessionid=2, swimstyleid=527,
                  eventnumber=37, gender=2, round=5, sortcode=2, internalevent="F", preveventid=-1),
        # Style-less admin break should not interfere
        SwimEvent(swimeventid=6, meetsid=1, swimsessionid=1, swimstyleid=None,
                  eventnumber=4, gender=0, round=5, sortcode=4, internalevent="F", preveventid=-1),
    ])
    db_session.add_all([
        TeamEvent(eventsid=10, meetsid=1, sessionnumb=1, numb=36, stylesid=527, gender=1, sortcode=3),
        TeamEvent(eventsid=11, meetsid=1, sessionnumb=2, numb=37, stylesid=527, gender=2, sortcode=2),
        Relay(relaysid=1, meetsid=1, clubsid=1, stylesid=527, gender=1, eventnumb=36),
        Relay(relaysid=2, meetsid=1, clubsid=1, stylesid=527, gender=2, eventnumb=37),
    ])
    db_session.commit()

    api.renumber_events(
        _req(1),
        data={"updates": [
            {"eventId": 1, "eventnumber": 1},
            {"eventId": 2, "eventnumber": 2},
            {"eventId": 3, "eventnumber": 3},
            {"eventId": 4, "eventnumber": 4},
            {"eventId": 5, "eventnumber": 5},
        ]},
        db=db_session,
    )

    assert [db_session.get(SwimEvent, (1, i)).eventnumber for i in (1, 2, 3, 4, 5)] == [1, 2, 3, 4, 5]
    # Prelim-final link preserved
    assert db_session.get(SwimEvent, (1, 4)).preveventid == 2
    # Relays and TeamEvents remapped cleanly
    assert db_session.get(Relay, 1).eventnumb == 3
    assert db_session.get(Relay, 2).eventnumb == 5
    assert db_session.get(TeamEvent, 10).numb == 3
    assert db_session.get(TeamEvent, 11).numb == 5

    # Swapping two relay events (3 <-> 5) must not clobber each other
    api.renumber_events(
        _req(1),
        data={"updates": [
            {"eventId": 3, "eventnumber": 5},
            {"eventId": 5, "eventnumber": 3},
        ]},
        db=db_session,
    )
    assert db_session.get(Relay, 1).eventnumb == 5
    assert db_session.get(Relay, 2).eventnumb == 3
    assert db_session.get(TeamEvent, 10).numb == 5
    assert db_session.get(TeamEvent, 11).numb == 3


def test_update_event_ignores_styleless_admin_conflict_and_updates_relay_eventnumb(db_session):
    """Single-event update_event must ignore style-less admin breaks in duplicate
    checks and keep Relay.eventnumb synced."""
    db_session.add(Meet(meetsid=1, name="Meet", registration_open=True))
    db_session.add(TeamClub(clubsid=1, name="Club A", code="CLA"))
    db_session.add(SwimSession(swimsessionid=1, meetsid=1, name="S1", sessionnumber=1))
    db_session.add(SwimStyle(swimstyleid=527, distance=200, name="Relay", relaycount=4, stroke=1))
    db_session.add_all([
        SwimEvent(swimeventid=1, meetsid=1, swimsessionid=1, swimstyleid=527,
                  eventnumber=10, gender=1, round=5, sortcode=1, internalevent="F"),
        SwimEvent(swimeventid=2, meetsid=1, swimsessionid=1, swimstyleid=None,
                  eventnumber=20, gender=0, round=5, sortcode=2, internalevent="F"),
        Relay(relaysid=1, meetsid=1, clubsid=1, stylesid=527, gender=1, eventnumb=10),
    ])
    db_session.commit()

    # Should NOT raise 409 against style-less break #20
    api.update_event(1, _req(1), data={"eventnumber": 20}, db=db_session)
    assert db_session.get(SwimEvent, (1, 1)).eventnumber == 20
    assert db_session.get(Relay, 1).eventnumb == 20
