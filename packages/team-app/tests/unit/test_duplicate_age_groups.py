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

"""Two age groups with the same bounds on one event. Splash places swims by age,
not by agegroup id, so it lists every athlete under both and its results report
prints each bracket twice. Seen in the Nov 2026 test meet: an F event merged into
an "All" event by an older age-group move kept the F event's 15-18 / 19+ beside
the All event's own. The exports write each range once; the API refuses a twin.
In-memory SQLite, no Docker."""
from __future__ import annotations

import io
import sys
import zipfile
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.age_codes import age_range_key, distinct_agegroups  # noqa: E402
from app.models import Base, SwimEvent, SwimSession, SwimStyle, SwimResult, AgeGroup, BsGlobal, GENDER_ALL, GENDER_F  # noqa: E402
from app.models_team import TeamClub, Member, Meet  # noqa: E402
from app.export import generate_lxf, generate_meet_lxf_from_db  # noqa: E402
from app.routers import api  # noqa: E402


def test_open_is_one_range_however_it_is_stored():
    assert age_range_key(19, -1) == age_range_key(19, 99) == age_range_key(19, None)
    assert age_range_key(15, 18) != age_range_key(15, 17)


def test_distinct_agegroups_keeps_the_first_by_sortcode():
    ag = lambda i, lo, hi, sort: SimpleNamespace(agegroupid=i, agemin=lo, agemax=hi, sortcode=sort)  # noqa: E731
    kept = distinct_agegroups([ag(1, 15, 18, 3), ag(2, 19, -1, 4), ag(3, 15, 18, 1), ag(4, 19, 99, 2)])
    assert [a.agegroupid for a in kept] == [3, 4]


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    s.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    s.add(Meet(meetsid=1, name="Test Meet", registration_open=True))
    s.add(TeamClub(clubsid=1, name="Test Club", code="TST", nation="CAN", pin="111111"))
    s.add(SwimStyle(swimstyleid=503, distance=200, stroke=1, relaycount=1, name="200 m Obstacles", code="200OB"))
    s.add(SwimSession(swimsessionid=1, meetsid=1, name="Samedi", sessionnumber=1))
    s.add(SwimEvent(swimeventid=2, meetsid=1, swimsessionid=1, swimstyleid=503, gender=GENDER_ALL, round=5, eventnumber=2))
    # The test meet's event 2: the leftover F pair (sortcode 3/4) after the All event's own
    s.add(AgeGroup(agegroupid=1, meetsid=1, swimeventid=2, agemin=15, agemax=18, gender=GENDER_F, sortcode=3))
    s.add(AgeGroup(agegroupid=2, meetsid=1, swimeventid=2, agemin=19, agemax=-1, gender=GENDER_F, sortcode=4))
    s.add(AgeGroup(agegroupid=3, meetsid=1, swimeventid=2, agemin=15, agemax=18, gender=GENDER_ALL, sortcode=1))
    s.add(AgeGroup(agegroupid=4, meetsid=1, swimeventid=2, agemin=19, agemax=-1, gender=GENDER_ALL, sortcode=2))
    s.add(Member(membersid=1, firstname="Jonathan", lastname="Girard-Gauthier", gender=1,
                 birthdate=datetime(2010, 5, 17), clubsid=1))
    s.add(SwimResult(meetsid=1, athleteid=1, swimeventid=2, age_code="15-18"))
    s.commit()
    yield s
    s.close()
    engine.dispose()


def _lef(lxf: bytes) -> ET.Element:
    with zipfile.ZipFile(io.BytesIO(lxf)) as z:
        return ET.fromstring(z.read("meet.lef"))


def _agegroup_ids(root: ET.Element) -> list[str]:
    return [ag.get("agegroupid") for ag in root.iter("AGEGROUP")]


def test_entries_export_writes_each_range_once_and_points_entries_at_it(db):
    root = _lef(generate_lxf(db, meetsid=1))
    assert _agegroup_ids(root) == ["3", "4"]
    assert [e.get("agegroupid") for e in root.iter("ENTRY")] == ["3"]


def test_meet_structure_export_writes_each_range_once(db):
    assert _agegroup_ids(_lef(generate_meet_lxf_from_db(db, meetsid=1))) == ["3", "4"]


class _Req:
    headers: dict = {}


def test_creating_a_twin_age_group_is_refused(db):
    with pytest.raises(HTTPException) as e:
        api.create_age_group(_Req(), data={"eventId": 2, "minAge": 19, "maxAge": 99}, db=db)
    assert e.value.status_code == 409 and e.value.detail["code"] == "duplicate_age_group"
    api.create_age_group(_Req(), data={"eventId": 2, "minAge": 13, "maxAge": 14}, db=db)


def test_editing_into_a_twin_is_refused_but_editing_in_place_is_not(db):
    with pytest.raises(HTTPException) as e:
        api.update_age_group(4, _Req(), data={"agemin": 15, "agemax": 18}, db=db)
    assert e.value.status_code == 409
    api.update_age_group(3, _Req(), data={"agemin": 15, "agemax": 18, "name": "Junior"}, db=db)
    assert db.get(AgeGroup, (1, 3)).name == "Junior"
