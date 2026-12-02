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

"""best_times.get_public_best_times (powers GET /api/results/best-times)
must read from the live `results` table, not from the dead bsglobal
`bt_*` rows nothing in the codebase writes anymore.
"""
from __future__ import annotations

import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import Base, SwimStyle, MeetConfig
from app.models_team import Meet, Result, TeamClub, Member
from app.best_times import get_public_best_times, get_best_times_for_member


# Best times expire after 18 months: date results relative to today, not a fixed day.
RECENT = datetime.combine(date.today() - timedelta(days=60), datetime.min.time())

def _create_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)(), engine


def test_aggregates_across_clubs_from_results_table():
    db, engine = _create_session()
    try:
        db.add_all([
            TeamClub(clubsid=1, name="Alpha Club", code="ALP"),
            TeamClub(clubsid=2, name="Beta Club", code="BET"),
        ])
        db.add(SwimStyle(swimstyleid=101, code="S101", name="100 Free", distance=100, stroke=1))
        db.flush()

        db.add_all([
            Member(membersid=1, firstname="Ann", lastname="Alpha", clubsid=1, gender=2),
            Member(membersid=2, firstname="Bob", lastname="Beta", clubsid=2, gender=1),
        ])
        db.add(Meet(meetsid=1, name="Old Meet", meetstate=3, course=1))
        db.flush()

        db.add_all([
            Result(resultsid=1, membersid=1, meetsid=1, stylesid=101, course=1,
                   totaltime=60000, resulttyp=0, eventdate=RECENT),
            Result(resultsid=2, membersid=2, meetsid=1, stylesid=101, course=1,
                   totaltime=65000, resulttyp=0, eventdate=RECENT),
        ])
        db.commit()

        data = get_public_best_times(db)

        assert data["styles"] == [{"uid": 101, "name": "100 Free", "course_free": False}]
        assert [c["name"] for c in data["clubs"]] == ["Alpha Club", "Beta Club"]

        alpha = data["clubs"][0]["athletes"]
        assert alpha == [{"name": "Alpha, Ann", "times": {"101_LCM": 60000}}]

        beta = data["clubs"][1]["athletes"]
        assert beta == [{"name": "Beta, Bob", "times": {"101_LCM": 65000}}]
    finally:
        db.close()
        engine.dispose()


def test_excludes_unofficial_results_and_athletes_without_a_club():
    db, engine = _create_session()
    try:
        db.add(TeamClub(clubsid=1, name="Alpha Club", code="ALP"))
        db.add(SwimStyle(swimstyleid=101, code="S101", name="100 Free", distance=100, stroke=1))
        db.flush()

        # Member 1: unofficial result only (resulttyp != 0) — must not appear
        # Member 2: no club — must not appear even though the result is valid
        db.add_all([
            Member(membersid=1, firstname="Unofficial", lastname="Only", clubsid=1, gender=2),
            Member(membersid=2, firstname="No", lastname="Club", clubsid=None, gender=1),
        ])
        db.add(Meet(meetsid=1, name="Meet", meetstate=3, course=1))
        db.flush()

        db.add_all([
            Result(resultsid=1, membersid=1, meetsid=1, stylesid=101, course=1,
                   totaltime=60000, resulttyp=3, eventdate=RECENT),
            Result(resultsid=2, membersid=2, meetsid=1, stylesid=101, course=1,
                   totaltime=60000, resulttyp=0, eventdate=RECENT),
        ])
        db.commit()

        data = get_public_best_times(db)

        assert data["clubs"] == []
    finally:
        db.close()
        engine.dispose()


def test_excludes_hc_exhibition_results():
    """HC (hors concours/exhibition) results keep their time but must not become
    a member's best time — resultstatus=4, same encoding as meet-app's
    swimresult.resultstatus. See docs/HORS_CONCOURS_DESIGN.md."""
    db, engine = _create_session()
    try:
        db.add(TeamClub(clubsid=1, name="Alpha Club", code="ALP"))
        db.add(SwimStyle(swimstyleid=101, code="S101", name="100 Free", distance=100, stroke=1))
        db.flush()

        db.add(Member(membersid=1, firstname="Ann", lastname="Alpha", clubsid=1, gender=2))
        db.add(Meet(meetsid=1, name="Meet", meetstate=3, course=1))
        db.flush()

        # Only result is HC — a faster time, but must not count as a best time.
        db.add(Result(resultsid=1, membersid=1, meetsid=1, stylesid=101, course=1,
                      totaltime=50000, resulttyp=0, resultstatus=4, eventdate=RECENT))
        db.commit()

        data = get_public_best_times(db)
        assert data["clubs"] == []

        member_bt = get_best_times_for_member(db, member_id=1)
        assert member_bt == {}

        # A later, slower, non-HC swim should become the best time — the HC
        # result must not shadow it via a lower totaltime.
        db.add(Result(resultsid=2, membersid=1, meetsid=1, stylesid=101, course=1,
                      totaltime=62000, resulttyp=0, resultstatus=None, eventdate=RECENT + timedelta(days=1)))
        db.commit()

        member_bt = get_best_times_for_member(db, member_id=1)
        assert member_bt["101"]["LCM"]["time_ms"] == 62000
    finally:
        db.close()
        engine.dispose()


def test_returns_configured_meet_course():
    db, engine = _create_session()
    try:
        # meet_course lives in meet_config (meetsid-scoped), not bsglobal —
        # see docs/CONCURRENT_MEETS_PLAN.md. get_active_meetsid resolves via
        # the one meet with registration_open=True.
        db.add(Meet(meetsid=1, name="Current Meet", registration_open=True))
        db.add(MeetConfig(meetsid=1, name="meet_course", data="SCM"))
        db.commit()

        data = get_public_best_times(db)

        assert data["course"] == "SCM"
        assert data["clubs"] == []
        assert data["styles"] == []
    finally:
        db.close()
        engine.dispose()
