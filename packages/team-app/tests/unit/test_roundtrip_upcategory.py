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

"""Up-categorized athlete, team-app -> meet-app -> team-app (#150), across both apps.

The two apps are tested in their own languages, so they hand each other committed
files in tests/fixtures/roundtrip_upcategory/:

1. here: this meet's entries export must equal `entries.lxf`;
2. meet-app (tests/roundtrip-upcategory.test.ts): imports `entries.lxf`, records
   times, and its results export must equal `results.lxf`;
3. here: importing `results.lxf` gives the real member the results, keeps the
   real birthdate and creates nobody.

A format change on either side fails its own comparison. After an intended
change, regenerate: UPDATE_GOLDEN=1 python -m pytest tests/unit/test_roundtrip_upcategory.py,
then UPDATE_GOLDEN=1 npx vitest run tests/roundtrip-upcategory.test.ts in
packages/meet-app, then run both again without it. In-memory SQLite, no Docker."""
from __future__ import annotations

import io
import os
import sys
import zipfile
from datetime import date, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import Base, SwimEvent, SwimSession, SwimStyle, SwimResult, AgeGroup, BsGlobal, MeetConfig, GENDER_F  # noqa: E402
from app.models_team import TeamClub, Member, Meet, Result  # noqa: E402
from app.meet_config import write_meetvalues  # noqa: E402
from app.export import generate_lxf  # noqa: E402
from app.lxf_to_team import import_lxf_as_meet  # noqa: E402

GOLDEN = Path(__file__).parent.parent / "fixtures" / "roundtrip_upcategory"
UPDATE = os.environ.get("UPDATE_GOLDEN") == "1"


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()
    engine.dispose()


def _seed(db):
    """One F 200 m event with 13-14 and 15-18. Dufort (14, born 2012-01-11) is
    entered one category up in 15-18; David (16) in her own 15-18."""
    db.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    db.add(Meet(meetsid=1, name="Roundtrip Upcategory", registration_open=True))
    db.add(MeetConfig(meetsid=1, name="meet_name", data="Roundtrip Upcategory"))
    write_meetvalues(db, 1, {"ALLOWUPCATEGORY": "B;T", "CITY": "S;Laval", "COURSE": "I;1"})
    db.add(TeamClub(clubsid=1, name="Test Club", code="TST", nation="CAN", pin="111111"))
    db.add(SwimStyle(swimstyleid=503, distance=200, stroke=0, relaycount=1, name="200 m Nage avec obstacles", code="ID503"))
    db.add(SwimSession(swimsessionid=1, meetsid=1, name="Samedi", sessionnumber=1, course=1,
                       startdate=datetime(2026, 11, 28)))
    db.add(SwimEvent(swimeventid=2, meetsid=1, swimsessionid=1, swimstyleid=503, gender=GENDER_F, round=5, eventnumber=2))
    db.add(AgeGroup(agegroupid=1, meetsid=1, swimeventid=2, agemin=13, agemax=14, gender=GENDER_F, sortcode=1))
    db.add(AgeGroup(agegroupid=2, meetsid=1, swimeventid=2, agemin=15, agemax=18, gender=GENDER_F, sortcode=2))
    db.add(Member(membersid=1, firstname="Alice", lastname="Dufort", gender=GENDER_F,
                  birthdate=datetime(2012, 1, 11), clubsid=1, license=""))
    db.add(Member(membersid=2, firstname="Lena", lastname="David", gender=GENDER_F,
                  birthdate=datetime(2010, 5, 5), clubsid=1, license=""))
    db.add(SwimResult(meetsid=1, athleteid=1, swimeventid=2, age_code="15-18"))
    db.add(SwimResult(meetsid=1, athleteid=2, swimeventid=2, age_code="15-18", entrytime=206150))
    db.commit()


def _contents(lxf: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(lxf)) as z:
        return {n: z.read(n) for n in sorted(z.namelist())}


def test_1_entries_export_matches_the_golden_file(db):
    _seed(db)
    lxf = generate_lxf(db, meetsid=1)
    golden = GOLDEN / "entries.lxf"
    if UPDATE:
        GOLDEN.mkdir(parents=True, exist_ok=True)
        golden.write_bytes(lxf)
    assert _contents(lxf) == _contents(golden.read_bytes()), (
        "team-app's entries export changed: if intended, regenerate the round-trip "
        "golden files (see this module's docstring)")
    # What meet-app gets: Dufort shifted to 15 for 15-18, David unchanged
    bds = {a.get("lastname"): a.get("birthdate") for a in ET.fromstring(_contents(lxf)["meet.lef"]).iter("ATHLETE")}
    assert bds == {"Dufort": "2011-01-11", "David": "2010-05-05"}


def test_3_results_import_gives_the_real_member_her_result(db):
    """`results.lxf` is meet-app's results export of `entries.lxf` (step 2)."""
    _seed(db)
    summary = import_lxf_as_meet(db, (GOLDEN / "results.lxf").read_bytes(), force=True)
    assert summary.get("athletes_matched_shifted_birthdate") == 1
    dufort = db.query(Member).filter(Member.lastname == "Dufort").all()
    assert len(dufort) == 1                                     # no duplicate
    assert dufort[0].birthdate.date() == date(2012, 1, 11)      # real birthdate kept
    assert db.query(Member).count() == 2
    times = {db.get(Member, r.membersid).lastname: (r.totaltime, r.entrytime)
             for r in db.query(Result).filter(Result.membersid.in_([1, 2])).all()}
    assert times == {"Dufort": (166680, None), "David": (161230, 206150)}  # entry time travels back too
