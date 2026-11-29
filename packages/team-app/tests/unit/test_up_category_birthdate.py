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
