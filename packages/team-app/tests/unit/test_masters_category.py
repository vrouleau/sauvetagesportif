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

"""The Masters category (`masters` skill): which event a Masters registration goes
to, one category per meet, the X following the category, and the entries LXF.

Meet used by most tests (age date 2026-12-31), all F:
  #1  id 10  Prelim, 15-18 + 19+ + 25-29 + 30-34   (shared: Masters swim with Open, then moved to #3)
  #2  id 11  Open Final of #1, 15-18 + 19+
  #3  id 12  Masters Finale directe of #1's style (masters='T'), 25-29 + 30-34
  #4  id 13  Masters-only Finale directe, another style (masters='T'), 25-29 + 30-34
Members: 1 = 32 (Open), 2 = 21 (Open), 3 = 16 (15-18).
"""
from __future__ import annotations

import io
import sys
import zipfile
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import (  # noqa: E402
    Base, SwimEvent, SwimSession, SwimStyle, SwimResult, AgeGroup, BsGlobal, GENDER_F,
    ROUND_PRE, ROUND_FIN, ROUND_TIM,
)
from app.models_team import TeamClub, Member, Meet  # noqa: E402
from app.export import generate_lxf  # noqa: E402
from app.routers import api  # noqa: E402


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()
    engine.dispose()


class _Req:
    headers = {"X-Club-Pin": "111111"}


_AG = 100


def _event(db, eid, number, style, round_, groups, masters="F", prev=-1):
    global _AG
    db.add(SwimEvent(swimeventid=eid, meetsid=1, swimsessionid=1, swimstyleid=style, gender=GENDER_F,
                     round=round_, eventnumber=number, masters=masters, preveventid=prev))
    for lo, hi in groups:
        _AG += 1
        db.add(AgeGroup(agegroupid=_AG, meetsid=1, swimeventid=eid, agemin=lo, agemax=hi, gender=GENDER_F))


def _seed(db, *, prelim_masters_groups=True):
    db.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    db.add(Meet(meetsid=1, name="Test Meet", registration_open=True))
    db.add(TeamClub(clubsid=1, name="Test Club", code="TST", nation="CAN", pin="111111"))
    db.add(SwimStyle(swimstyleid=503, distance=200, stroke=1, relaycount=1, name="200 m Obstacles", code="200OB"))
    db.add(SwimStyle(swimstyleid=526, distance=100, stroke=1, relaycount=1, name="100 m Obstacles", code="100OB"))
    db.add(SwimSession(swimsessionid=1, meetsid=1, name="Session 1", sessionnumber=1))
    masters_groups = [(25, 29), (30, 34)]
    _event(db, 10, 1, 503, ROUND_PRE, [(15, 18), (19, -1)] + (masters_groups if prelim_masters_groups else []))
    _event(db, 11, 2, 503, ROUND_FIN, [(15, 18), (19, -1)], prev=10)
    _event(db, 12, 3, 503, ROUND_TIM, masters_groups, masters="T")
    _event(db, 13, 4, 526, ROUND_TIM, masters_groups, masters="T")
    for mid, first, year in ((1, "Marie", 1994), (2, "Julie", 2005), (3, "Zoe", 2010)):
        db.add(Member(membersid=mid, firstname=first, lastname=f"L{mid}", gender=GENDER_F,
                      birthdate=datetime(year, 6, 1), clubsid=1))
    db.commit()


def _categories(db, athlete_id):
    data = api.get_registration(athlete_id, _Req(), db=db)
    return data, {s["style_uid"]: {c["age_code"]: c["event_id"] for c in s["categories"]}
                  for s in data["individual_events"]}


def _register(db, athlete_id, event_id, code):
    return api.create_registration(
        api.RegistrationCreate(athlete_id=athlete_id, event_id=event_id, age_code=code), _Req(), db=db)


def _lef(lxf: bytes) -> ET.Element:
    with zipfile.ZipFile(io.BytesIO(lxf)) as z:
        name = next(n for n in z.namelist() if n.endswith(".lef"))
        return ET.fromstring(z.read(name))


# ── Which event the Masters category goes to ─────────────────────────────────

def test_shared_prelim_offers_masters_and_its_masters_final_is_not_offered(db):
    _seed(db)
    data, cats = _categories(db, 1)
    assert cats[503] == {"15-18": 10, "Open": 10, "Masters": 10}   # all in the shared prelim
    assert cats[526] == {"Masters": 13}                             # Masters-only event: direct


def test_masters_only_event_is_entered_directly_next_to_an_open_prelim(db):
    """An Open prelim without Masters age groups doesn't take Masters: the Masters
    event of the same style is then entered directly (a Masters-only race)."""
    _seed(db, prelim_masters_groups=False)
    _data, cats = _categories(db, 1)
    assert cats[503] == {"15-18": 10, "Open": 10, "Masters": 12}
    _register(db, 1, 12, "Masters")


def test_masters_into_the_replaced_masters_final_is_refused(db):
    _seed(db)
    with pytest.raises(HTTPException) as exc:
        _register(db, 1, 12, "Masters")
    assert exc.value.status_code == 422


def test_masters_into_a_plain_event_is_refused(db):
    _seed(db)
    db.query(AgeGroup).filter(AgeGroup.swimeventid == 10, AgeGroup.agemin >= 25).delete()
    db.query(SwimEvent).filter(SwimEvent.swimeventid == 12).delete()
    db.commit()
    with pytest.raises(HTTPException) as exc:
        _register(db, 1, 10, "Masters")
    assert exc.value.status_code == 422


# ── One category per meet, Masters included ──────────────────────────────────

def test_open_and_masters_cannot_be_mixed(db):
    _seed(db)
    _register(db, 1, 10, "Masters")
    with pytest.raises(HTTPException) as exc:
        _register(db, 1, 10, "Open")
    assert exc.value.status_code == 409
    assert exc.value.detail["code"] == "mixed_age_codes"


def test_masters_after_open_is_refused_too(db):
    _seed(db)
    _register(db, 1, 10, "Open")
    with pytest.raises(HTTPException) as exc:
        _register(db, 1, 13, "Masters")
    assert exc.value.status_code == 409


# ── The X follows the category and is remembered ─────────────────────────────

def test_x_set_by_masters_cleared_by_open_kept_without_registrations(db):
    _seed(db)
    out = _register(db, 1, 10, "Masters")
    assert db.get(Member, 1).handicapex == "X"
    api.delete_registration(out["id"], _Req(), db=db)          # no registration left
    assert db.get(Member, 1).handicapex == "X"                  # remembered choice
    data, _ = _categories(db, 1)
    assert data["preferred_age_code"] == "Masters"
    _register(db, 1, 10, "Open")                                 # chose Open this time
    assert db.get(Member, 1).handicapex is None


def test_other_exception_codes_are_never_touched(db):
    _seed(db)
    db.get(Member, 1).handicapex = "P"
    db.commit()
    _register(db, 1, 10, "Masters")
    assert db.get(Member, 1).handicapex == "P"


def test_no_preferred_masters_below_open(db):
    _seed(db)
    db.get(Member, 3).handicapex = "X"
    db.commit()
    data, _ = _categories(db, 3)
    assert data["preferred_age_code"] is None


# ── Entries LXF ──────────────────────────────────────────────────────────────

def _agegroup_bounds(root, eventid, agegroupid):
    for ev in root.iter("EVENT"):
        if ev.get("eventid") == str(eventid):
            for ag in ev.iter("AGEGROUP"):
                if ag.get("agegroupid") == agegroupid:
                    return int(ag.get("agemin")), int(ag.get("agemax"))
    return None


def test_export_writes_x_from_the_category_and_the_5_year_group(db):
    _seed(db)
    _register(db, 1, 10, "Masters")
    _register(db, 2, 10, "Open")
    db.get(Member, 2).handicapex = "X"   # stale X, but entered as Open in this meet
    db.commit()
    root = _lef(generate_lxf(db, meetsid=1))
    by_name = {a.get("lastname"): a for a in root.iter("ATHLETE")}
    marie, julie = by_name["L1"], by_name["L2"]
    assert marie.find("HANDICAP").get("exception") == "X"
    assert julie.find("HANDICAP") is None
    entry = marie.find("ENTRIES/ENTRY")
    assert _agegroup_bounds(root, 10, entry.get("agegroupid")) == (30, 34)   # 32 on 2026-12-31


def test_export_masters_event_entry_goes_to_the_athletes_group_not_the_first(db):
    _seed(db)
    _register(db, 1, 13, "Masters")
    root = _lef(generate_lxf(db, meetsid=1))
    entry = next(a for a in root.iter("ATHLETE") if a.get("lastname") == "L1").find("ENTRIES/ENTRY")
    assert _agegroup_bounds(root, 13, entry.get("agegroupid")) == (30, 34)


# ── Entries import ───────────────────────────────────────────────────────────

def test_import_reads_masters_from_the_group_or_the_x(db):
    from app.seed import seed_from_lxf
    _seed(db)
    ag = {(a.swimeventid, a.agemin): a.agegroupid for a in db.query(AgeGroup)}
    lef = f"""<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0"><MEETS><MEET name="M"><CLUBS><CLUB name="Test Club" code="TST" nation="CAN"><ATHLETES>
  <ATHLETE athleteid="1" firstname="Marie" lastname="L1" gender="F" birthdate="1994-06-01">
    <HANDICAP exception="X"/>
    <ENTRIES><ENTRY eventid="10" agegroupid="{ag[(10, 19)]}"/></ENTRIES></ATHLETE>
  <ATHLETE athleteid="4" firstname="Anne" lastname="L4" gender="F" birthdate="1990-06-01">
    <ENTRIES><ENTRY eventid="10" agegroupid="{ag[(10, 30)]}"/></ENTRIES></ATHLETE>
  <ATHLETE athleteid="2" firstname="Julie" lastname="L2" gender="F" birthdate="2005-06-01">
    <ENTRIES><ENTRY eventid="10" agegroupid="{ag[(10, 19)]}"/></ENTRIES></ATHLETE>
</ATHLETES></CLUB></CLUBS></MEET></MEETS></LENEX>"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("e.lef", lef.encode("utf-8"))
    seed_from_lxf(db, buf.getvalue(), meetsid=1)
    db.commit()
    codes = {db.get(Member, r.athleteid).lastname: r.age_code for r in db.query(SwimResult)}
    assert codes == {"L1": "Masters", "L4": "Masters", "L2": "Open"}
