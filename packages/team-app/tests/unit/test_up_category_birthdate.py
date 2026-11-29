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

"""Up-categorized athletes in the entries LXF (#150): the export gives them a
birth year that makes them the minimum age of the chosen category (so meet-app
and Splash keep them there), and the results import matches that birthdate
back to the real member. In-memory SQLite, no Docker."""
from __future__ import annotations

import io
import sys
import zipfile
from datetime import date, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.age_group_rules import (  # noqa: E402
    shift_birth_year, up_category_year_shift, is_shifted_birthdate,
)
from app.models import Base, SwimEvent, SwimSession, SwimStyle, SwimResult, AgeGroup, BsGlobal, GENDER_F  # noqa: E402
from app.models_team import TeamClub, Member, Meet  # noqa: E402
from app.meet_config import write_meetvalues  # noqa: E402
from app.export import generate_lxf  # noqa: E402
from app.lxf_to_team import import_lxf_as_meet  # noqa: E402


# ── Pure helpers ──────────────────────────────────────────────────────────────

def test_shift_birth_year_keeps_month_and_day():
    assert shift_birth_year(date(2012, 1, 11), -1) == date(2011, 1, 11)
    assert shift_birth_year(date(2012, 2, 29), -1) == date(2011, 2, 28)  # no Feb 29 in 2011
    assert shift_birth_year(date(2012, 2, 29), -4) == date(2008, 2, 29)


def test_year_shift_is_the_gap_to_the_chosen_category_minimum():
    assert up_category_year_shift(14, {"15-18"}) == 1   # 14 → 15-18 (min 15)
    assert up_category_year_shift(18, {"Open"}) == 1    # 18 → Senior (min 19)
    assert up_category_year_shift(12, {"13-14"}) == 1
    assert up_category_year_shift(11, {"13-14"}) == 2   # one Junior category = 2 years
    assert up_category_year_shift(8, {"11-12"}) == 3


def test_no_shift_when_not_up_categorized_or_ambiguous():
    assert up_category_year_shift(16, {"15-18"}) == 0           # own category
    assert up_category_year_shift(13, {"15-18"}) == 0           # not allowed (§1.4): not shifted
    assert up_category_year_shift(14, {"13-14", "15-18"}) == 0  # mixed categories
    assert up_category_year_shift(None, {"15-18"}) == 0         # no birthdate
    assert up_category_year_shift(35, {"Open", "Masters"}) == 0  # Masters ignored


def test_is_shifted_birthdate():
    assert is_shifted_birthdate(date(2011, 1, 11), date(2012, 1, 11))
    assert is_shifted_birthdate(date(2009, 1, 11), date(2012, 1, 11))
    assert not is_shifted_birthdate(date(2012, 1, 11), date(2012, 1, 11))  # same date: exact match path
    assert not is_shifted_birthdate(date(2011, 1, 12), date(2012, 1, 11))  # other day
    assert not is_shifted_birthdate(date(2013, 1, 11), date(2012, 1, 11))  # later, never written


# ── Export ────────────────────────────────────────────────────────────────────

@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()
    engine.dispose()


def _seed_meet(db, *, allow_up: bool | None = None):
    """One F event with 13-14 and 15-18. Members: 1 = 14 (born 2012-01-11),
    2 = 16 (born 2010-05-05). Age date 2026-12-31."""
    db.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    db.add(Meet(meetsid=1, name="Test Meet", registration_open=True))
    db.add(TeamClub(clubsid=1, name="Test Club", code="TST", nation="CAN", pin="111111"))
    db.add(SwimStyle(swimstyleid=503, distance=200, stroke=1, relaycount=1, name="200 m Obstacles", code="200OB"))
    db.add(SwimSession(swimsessionid=1, meetsid=1, name="Session 1", sessionnumber=1))
    db.add(SwimEvent(swimeventid=10, meetsid=1, swimsessionid=1, swimstyleid=503, gender=GENDER_F, round=5, eventnumber=2))
    db.add(AgeGroup(agegroupid=1, meetsid=1, swimeventid=10, agemin=13, agemax=14, gender=GENDER_F))
    db.add(AgeGroup(agegroupid=2, meetsid=1, swimeventid=10, agemin=15, agemax=18, gender=GENDER_F))
    db.add(Member(membersid=1, firstname="Alice", lastname="Dufort", gender=GENDER_F,
                  birthdate=datetime(2012, 1, 11), clubsid=1))
    db.add(Member(membersid=2, firstname="Lena", lastname="David", gender=GENDER_F,
                  birthdate=datetime(2010, 5, 5), clubsid=1))
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=10, age_code="15-18"))  # up-categorized
    db.add(SwimResult(meetsid=1, athleteid=2, swimeventid=10, age_code="15-18"))  # own category
    if allow_up is not None:
        write_meetvalues(db, 1, {"ALLOWUPCATEGORY": "B;T" if allow_up else "B;F"})
    db.commit()


def _exported_birthdates(lxf: bytes) -> dict[str, str]:
    with zipfile.ZipFile(io.BytesIO(lxf)) as z:
        root = ET.fromstring(z.read("meet.lef"))
    return {a.get("lastname"): a.get("birthdate") for a in root.iter("ATHLETE")}


def test_export_shifts_only_the_up_categorized_athlete(db):
    _seed_meet(db)
    bds = _exported_birthdates(generate_lxf(db, meetsid=1))
    assert bds["Dufort"] == "2011-01-11"   # 15 on 2026-12-31: a regular 15-18 for Splash
    assert bds["David"] == "2010-05-05"
    # The member's real birthdate is untouched
    assert db.get(Member, 1).birthdate.date() == date(2012, 1, 11)


def test_export_lists_shifted_athletes_in_the_upcategory_entry(db):
    """meet-app reads it to flag the shifted date (read-only, ↑ in the entries report)."""
    import json
    _seed_meet(db)
    with zipfile.ZipFile(io.BytesIO(generate_lxf(db, meetsid=1))) as z:
        listed = json.loads(z.read(".upcategory"))
    assert listed == {"1": {"birthdate": "2012-01-11", "shifted": "2011-01-11"}}


def test_export_does_not_shift_when_up_categorization_is_off(db):
    _seed_meet(db, allow_up=False)
    assert _exported_birthdates(generate_lxf(db, meetsid=1))["Dufort"] == "2012-01-11"


# ── Results import ────────────────────────────────────────────────────────────

def _results_lxf(*, birthdate: str, club_code: str = "TST", club_name: str = "Test Club") -> bytes:
    lef = f"""<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0"><MEETS><MEET name="Invitation Laval" city="Laval" course="LCM">
<SESSIONS><SESSION number="1" date="2026-11-28" name="Samedi"><EVENTS>
  <EVENT eventid="1" number="2" gender="F"><SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" name="S" /></EVENT>
</EVENTS></SESSION></SESSIONS>
<CLUBS><CLUB name="{club_name}" code="{club_code}"><ATHLETES>
  <ATHLETE athleteid="1" firstname="Alice" lastname="Dufort" birthdate="{birthdate}" gender="F">
    <RESULTS><RESULT resultid="1" eventid="1" swimtime="00:02:46.68" /></RESULTS></ATHLETE>
</ATHLETES></CLUB></CLUBS>
</MEET></MEETS></LENEX>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("meet.lef", lef.encode("utf-8"))
    return buf.getvalue()


def _seed_member(db, club_code="TST"):
    db.add(TeamClub(clubsid=1, name="Test Club", code="TST", nation="CAN", pin="111111"))
    db.add(TeamClub(clubsid=2, name="Other Club", code="OTH", nation="CAN", pin="222222"))
    db.add(Member(membersid=1, firstname="Alice", lastname="Dufort", gender=GENDER_F,
                  birthdate=datetime(2012, 1, 11), clubsid=1 if club_code == "TST" else 2))
    db.commit()


def test_import_matches_the_shifted_birthdate_to_the_real_member(db):
    _seed_member(db)
    summary = import_lxf_as_meet(db, _results_lxf(birthdate="2011-01-11"), force=True)
    members = db.query(Member).filter(Member.lastname == "Dufort").all()
    assert len(members) == 1                                     # no duplicate
    assert members[0].birthdate.date() == date(2012, 1, 11)      # real birthdate kept
    assert summary.get("athletes_matched_shifted_birthdate") == 1


def test_import_does_not_match_a_shifted_birthdate_in_another_club(db):
    _seed_member(db, club_code="OTH")
    import_lxf_as_meet(db, _results_lxf(birthdate="2011-01-11"), force=True)
    assert db.query(Member).filter(Member.lastname == "Dufort").count() == 2


# ── Relays (the shifted birthdate is the only one meet-app and Splash see) ───

def _add_relay(db, *, agemin: int, agemax: int, member_ids: list[int]):
    """A F 4x50 relay event in the given category, one team of `member_ids`."""
    from app.models_team import Relay, RelayPos
    db.add(SwimStyle(swimstyleid=528, distance=50, stroke=1, relaycount=4, name="4x50 Obstacles", code="4X50OB"))
    db.add(SwimEvent(swimeventid=20, meetsid=1, swimsessionid=1, swimstyleid=528, gender=GENDER_F, round=5, eventnumber=20))
    db.add(AgeGroup(agegroupid=20, meetsid=1, swimeventid=20, agemin=agemin, agemax=agemax, gender=GENDER_F))
    for i in range(3, 6):  # teammates in the relay's own category
        db.add(Member(membersid=i, firstname=f"Mate{i}", lastname=f"Mate{i}", gender=GENDER_F,
                      birthdate=datetime(2026 - agemin, 3, i), clubsid=1))
    db.add(Relay(relaysid=1, meetsid=1, clubsid=1, teamnumb=1, stylesid=528, eventnumb=20,
                 gender=GENDER_F, minage=agemin, maxage=agemax))
    for numb, mid in enumerate(member_ids + [3, 4, 5][: 4 - len(member_ids)], start=1):
        db.add(RelayPos(relaysid=1, numb=numb, membersid=mid))
    db.commit()


class _Req:
    """A coach of club 1 (pin 111111), current meet resolved from the open one."""
    headers = {"X-Club-Pin": "111111"}


def _register(db, athlete_id: int, age_code: str):
    from app.routers import api
    return api.create_registration(
        api.RegistrationCreate(athlete_id=athlete_id, event_id=10, age_code=age_code), _Req(), db=db)


def _assign(db, athlete_id: int, position: int):
    from app.routers import api
    return api.set_relay_team_member(1, position, api.RelayMemberUpdate(athleteId=athlete_id), _Req(), db=db)


def _seed_relay_meet(db, *, relay_agemin: int, relay_agemax: int):
    """_seed_meet without Dufort's 15-18 entry, plus an empty relay team."""
    _seed_meet(db)
    db.query(SwimResult).filter(SwimResult.athleteid == 1).delete()
    db.commit()
    _add_relay(db, agemin=relay_agemin, agemax=relay_agemax, member_ids=[])
    from app.models_team import RelayPos
    db.query(RelayPos).delete()
    db.commit()


def test_moving_up_individually_is_refused_while_on_an_own_category_relay(db):
    """Dufort (14) is on her club's 13-14 relay, then the coach enters her in 15-18.
    Up-categorized, she counts as 15-18 on relays too (§1.4, #150) — and the entries
    LXF would make her 15, too old for that team in meet-app and Splash."""
    from fastapi import HTTPException
    _seed_relay_meet(db, relay_agemin=13, relay_agemax=14)
    _assign(db, 1, 1)
    with pytest.raises(HTTPException) as e:
        _register(db, 1, "15-18")
    assert e.value.status_code == 409
    assert e.value.detail["code"] == "relay_category_conflict"
    assert e.value.detail["relayAgeCode"] == "13-14"
    assert db.query(SwimResult).filter(SwimResult.athleteid == 1).count() == 0
    _register(db, 1, "13-14")  # her own category is fine


def test_an_up_categorized_athlete_is_refused_on_an_own_category_relay(db):
    """The other order: entered in 15-18 first, she can't join the 13-14 team."""
    from fastapi import HTTPException
    _seed_relay_meet(db, relay_agemin=13, relay_agemax=14)
    _register(db, 1, "15-18")
    with pytest.raises(HTTPException) as e:
        _assign(db, 1, 1)
    assert e.value.status_code == 400


def test_an_up_categorized_athlete_does_not_count_as_15_18_on_a_15_18_relay(db):
    """A quad needs 2 REAL members of its category (#159): up-categorized, Dufort
    may swim on the 15-18 team but counts as her real 13-14 there. With David
    (a real 16) and two 13-14s the team has only 1 real 15-18; a second real
    15-18 makes it valid (2 real + 1 up-categorized + 1 swim-up)."""
    from fastapi import HTTPException
    from app.models_team import Member as M
    _seed_relay_meet(db, relay_agemin=15, relay_agemax=18)
    for i in (6, 7):  # real 13-14 teammates (swim-up)
        db.add(M(membersid=i, firstname=f"Jr{i}", lastname=f"Jr{i}", gender=GENDER_F,
                 birthdate=datetime(2012, 6, i), clubsid=1))
        db.add(SwimResult(meetsid=1, athleteid=i, swimeventid=10, age_code="13-14"))
    db.add(M(membersid=9, firstname="Sr", lastname="Sr", gender=GENDER_F,
             birthdate=datetime(2010, 6, 9), clubsid=1))  # a real 16
    db.add(SwimResult(meetsid=1, athleteid=9, swimeventid=10, age_code="15-18"))
    db.commit()
    _register(db, 1, "15-18")
    _assign(db, 1, 1)   # Dufort: up-categorized, counts as 13-14
    _assign(db, 6, 2)   # 13-14
    with pytest.raises(HTTPException) as e:
        _assign(db, 7, 3)  # a third from below: 2 real 15-18 no longer possible
    assert e.value.status_code == 400
    _assign(db, 2, 3)   # David, a real 16
    with pytest.raises(HTTPException) as e:
        _assign(db, 7, 4)  # 1 real 15-18 + up-categorized + 2 swim-up
    assert e.value.status_code == 400
    _assign(db, 9, 4)   # a second real 15-18: valid


def test_an_athlete_two_categories_below_is_refused_even_up_categorized(db):
    """A real 12 entered in 13-14 (up-categorized) is still two categories below a
    15-18 relay by her real category (#159)."""
    from fastapi import HTTPException
    from app.models_team import Member as M
    _seed_relay_meet(db, relay_agemin=15, relay_agemax=18)
    db.add(M(membersid=10, firstname="Mini", lastname="Mini", gender=GENDER_F,
             birthdate=datetime(2014, 6, 10), clubsid=1))
    db.add(SwimResult(meetsid=1, athleteid=10, swimeventid=10, age_code="13-14"))
    db.commit()
    with pytest.raises(HTTPException) as e:
        _assign(db, 10, 1)
    assert e.value.status_code == 400


def test_hc_relay_team_does_not_block_moving_up(db):
    """HC (exhibition) teams have no age rule."""
    from app.models_team import Relay
    _seed_relay_meet(db, relay_agemin=13, relay_agemax=14)
    _assign(db, 1, 1)
    db.get(Relay, 1).resultstatus = 4
    db.commit()
    _register(db, 1, "15-18")

def test_shift_still_applies_with_a_relay_in_the_up_category(db):
    """Same athlete on a 15-18 relay: the shift agrees with the relay (a 14-year-old
    is a swim-up there anyway), so the individual entries are still shifted."""
    _seed_meet(db)
    _add_relay(db, agemin=15, agemax=18, member_ids=[1])
    assert _exported_birthdates(generate_lxf(db, meetsid=1))["Dufort"] == "2011-01-11"


# ── One category per athlete per meet (#152) ─────────────────────────────────

def _seed_two_events(db):
    """_seed_meet without Dufort's entry, plus a second F event (100 m, id 11)
    with the same 13-14 and 15-18 groups. Dufort is 14: own 13-14, may move up to 15-18."""
    _seed_meet(db)
    db.query(SwimResult).filter(SwimResult.athleteid == 1).delete()
    db.add(SwimStyle(swimstyleid=504, distance=100, stroke=1, relaycount=1, name="100 m Mannequin", code="100MA"))
    db.add(SwimEvent(swimeventid=11, meetsid=1, swimsessionid=1, swimstyleid=504, gender=GENDER_F, round=5, eventnumber=3))
    db.add(AgeGroup(agegroupid=3, meetsid=1, swimeventid=11, agemin=13, agemax=14, gender=GENDER_F))
    db.add(AgeGroup(agegroupid=4, meetsid=1, swimeventid=11, agemin=15, agemax=18, gender=GENDER_F))
    db.commit()


def _register_in(db, athlete_id: int, event_id: int, age_code: str, entry_time_ms: int | None = None):
    from app.routers import api
    return api.create_registration(
        api.RegistrationCreate(athlete_id=athlete_id, event_id=event_id, age_code=age_code,
                               entry_time_ms=entry_time_ms), _Req(), db=db)


def test_a_second_category_in_the_same_meet_is_refused(db):
    """Dufort in 13-14 on the 200 m can't be entered in 15-18 on the 100 m: the
    entries LXF has one birthdate for her, which can't fit both categories (#150)."""
    from fastapi import HTTPException
    _seed_two_events(db)
    _register_in(db, 1, 10, "13-14")
    with pytest.raises(HTTPException) as e:
        _register_in(db, 1, 11, "15-18")
    assert e.value.status_code == 409
    assert e.value.detail["code"] == "mixed_age_codes"
    assert e.value.detail["registeredAgeCodes"] == ["13-14"]
    assert db.query(SwimResult).filter(SwimResult.athleteid == 1).count() == 1
    _register_in(db, 1, 11, "13-14")  # same category is fine


def test_moving_every_event_up_works_when_the_old_ones_go_first(db):
    """What the shared category dropdown does: remove every 13-14 registration,
    then add the 15-18 ones."""
    from app.routers import api
    _seed_two_events(db)
    ids = [_register_in(db, 1, ev, "13-14")["id"] for ev in (10, 11)]
    for reg_id in ids:
        api.delete_registration(reg_id, _Req(), db=db)
    for ev in (10, 11):
        _register_in(db, 1, ev, "15-18")
    codes = {r.age_code for r in db.query(SwimResult).filter(SwimResult.athleteid == 1)}
    assert codes == {"15-18"}


def test_an_older_mixed_registration_can_still_have_its_entry_time_edited(db):
    """Mixed registrations saved before the rule stay editable; the organizer fixes them."""
    _seed_two_events(db)
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=10, age_code="13-14"))
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=11, age_code="15-18"))
    db.commit()
    assert _register_in(db, 1, 11, "15-18", entry_time_ms=95000)["updated"] is True


def test_off_category_entries_flag_mixed_athletes(db):
    """Dufort mixed (13-14 + 15-18) is flagged; David, plainly 15-18 (own), isn't listed."""
    from app.routers import api
    _seed_two_events(db)
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=10, age_code="13-14"))
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=11, age_code="15-18"))
    db.commit()
    entries = api.list_off_category_entries(_Req(), db=db)
    assert [(e["athlete"], e["category"], e["mixed"]) for e in entries] == [("DUFORT, Alice", "15-18", True)]


def test_off_category_entries_do_not_flag_a_plain_up_categorization(db):
    _seed_two_events(db)
    _register_in(db, 1, 10, "15-18")
    _register_in(db, 1, 11, "15-18")
    from app.routers import api
    entries = api.list_off_category_entries(_Req(), db=db)
    assert len(entries) == 2 and not any(e["mixed"] for e in entries)
