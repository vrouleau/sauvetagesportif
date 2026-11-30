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


"""Default AGEDATE = Dec 31 of the competition's year (rulebook §1.1, #157).

A meet created in December 2026 for a January 2027 competition must get
2027-12-31, not 2026-12-31. AGEDATE follows the first session's date while it
the year always; only the organizer's month-day (default Dec 31) is kept.
In-memory SQLite, no Docker required.
"""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import Base, BsGlobal, SwimSession  # noqa: E402
from app.models_team import Meet as TeamMeet  # noqa: E402
from app.meet_config import (  # noqa: E402
    competition_year, read_meetvalues, set_default_age_date, _update_meetvalue,
)
from app.routers.api import update_session, delete_session  # noqa: E402

THIS_YEAR = date.today().year


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    session.add(TeamMeet(meetsid=1, registration_open=True, meetstate=0))
    session.add(SwimSession(swimsessionid=1, meetsid=1, sessionnumber=1, name="S1"))
    session.add(SwimSession(swimsessionid=2, meetsid=1, sessionnumber=2, name="S2"))
    session.commit()
    yield session
    session.close()
    engine.dispose()


def _agedate(db) -> str:
    return read_meetvalues(db, 1).get("AGEDATE", "")


def _age_base(db) -> str | None:
    cfg = db.get(BsGlobal, "age_base_date")
    return cfg.data if cfg else None


def test_no_session_date_falls_back_to_this_year(db):
    assert competition_year(db, 1) == THIS_YEAR


def test_first_session_date_wins(db):
    db.get(SwimSession, 1).startdate = date(2027, 1, 23)
    db.get(SwimSession, 2).startdate = date(2026, 12, 30)
    db.flush()
    assert competition_year(db, 1) == 2026


def test_agedate_follows_session_date(db):
    set_default_age_date(db, 1, THIS_YEAR)
    db.commit()
    update_session(1, {"startdate": f"{THIS_YEAR + 1}-01-23"}, db)
    assert _agedate(db) == f"{THIS_YEAR + 1}1231000000000"
    assert _age_base(db) == f"{THIS_YEAR + 1}-12-31"
    # …and back when the date is cleared
    update_session(1, {"startdate": ""}, db)
    assert _agedate(db) == f"{THIS_YEAR}1231000000000"


def test_empty_agedate_takes_competition_year(db):
    update_session(1, {"startdate": f"{THIS_YEAR + 1}-01-23"}, db)
    assert _agedate(db) == f"{THIS_YEAR + 1}1231000000000"


def test_organizer_month_day_kept_year_follows_session(db):
    _update_meetvalue(db, "AGEDATE", f"D;{THIS_YEAR}0901000000000", meetsid=1)
    db.commit()
    update_session(1, {"startdate": f"{THIS_YEAR + 1}-01-23"}, db)
    assert _agedate(db) == f"{THIS_YEAR + 1}0901000000000"


def test_other_fields_leave_agedate_alone(db):
    _update_meetvalue(db, "AGEDATE", f"D;{THIS_YEAR - 3}1231000000000", meetsid=1)
    db.commit()
    update_session(1, {"name": "Renamed"}, db)
    assert _agedate(db) == f"{THIS_YEAR - 3}1231000000000"


def test_deleting_the_dated_session_falls_back(db):
    update_session(1, {"startdate": f"{THIS_YEAR + 1}-01-23"}, db)
    delete_session(1, db)
    assert _agedate(db) == f"{THIS_YEAR}1231000000000"
