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

"""best_times.get_new_best_times_last_meet (GET /api/results/new-best-times):
results of the latest archived meet that beat the athlete's best time as it
stood before that meet.
"""
from __future__ import annotations

import sys
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.models import Base, SwimStyle
from app.models_team import Meet, Result, TeamClub, Member, AthleteBestTime
from app.best_times import get_new_best_times_last_meet

TODAY = date.today()
LAST = datetime.combine(TODAY - timedelta(days=2), datetime.min.time())
EARLIER = datetime.combine(TODAY - timedelta(days=200), datetime.min.time())
EXPIRED = datetime.combine(TODAY - timedelta(days=700), datetime.min.time())


def _session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    db.add(TeamClub(clubsid=1, name="Alpha Club", code="ALP"))
    db.add_all([
        SwimStyle(swimstyleid=504, code="504", name="50 Carry", distance=50, relaycount=1),
        SwimStyle(swimstyleid=503, code="503", name="200 Obstacle", distance=200, relaycount=1),
        SwimStyle(swimstyleid=520, code="520", name="4x50 Relay", distance=50, relaycount=4),
    ])
    for i, name in enumerate(["Ann", "Bob", "Cat", "Dan", "Eve"], start=1):
        db.add(Member(membersid=i, firstname=name, lastname="Test", clubsid=1, gender=2))
    db.add_all([
        Meet(meetsid=1, name="Expired", meetstate=3, course=1, mindate=EXPIRED, maxdate=EXPIRED),
        Meet(meetsid=2, name="Earlier", meetstate=3, course=1, mindate=EARLIER, maxdate=EARLIER),
        Meet(meetsid=3, name="Last", meetstate=3, course=1, mindate=LAST, maxdate=LAST),
        Meet(meetsid=4, name="Open", meetstate=0, course=1),
    ])
    db.flush()
    return db


_rid = iter(range(1, 1000))


def _res(db, member, meet, style, ms, course=1, when=None, status=None):
    db.add(Result(resultsid=next(_rid), membersid=member, meetsid=meet, stylesid=style,
                  course=course, totaltime=ms, resulttyp=0, resultstatus=status,
                  eventdate=when))


def test_lists_only_beaten_previous_best_times():
    db = _session()
    # Ann: 52.00 earlier → 49.50 last meet: beaten
    _res(db, 1, 2, 504, 52000, when=EARLIER)
    _res(db, 1, 3, 504, 49500, when=LAST)
    # Bob: 45.00 earlier → 46.00 last meet: not beaten
    _res(db, 2, 2, 504, 45000, when=EARLIER)
    _res(db, 2, 3, 504, 46000, when=LAST)
    # Cat: first time in the event: not listed
    _res(db, 3, 3, 504, 50000, when=LAST)
    # Dan: only previous time is expired as of the meet: first time, not listed
    _res(db, 4, 1, 503, 200000, when=EXPIRED)
    _res(db, 4, 3, 503, 190000, when=LAST)
    # Eve: previous best is SCM, meet is LCM: not comparable, not listed;
    # relay time never counts
    _res(db, 5, 2, 504, 50000, course=3, when=EARLIER)
    _res(db, 5, 3, 504, 48000, when=LAST)
    _res(db, 5, 2, 520, 150000, when=EARLIER)
    _res(db, 5, 3, 520, 140000, when=LAST)
    db.commit()

    data = get_new_best_times_last_meet(db)

    assert data["meet"] == {"id": 3, "name": "Last", "date": LAST.date().isoformat(), "course": "LCM"}
    assert data["rows"] == [{
        "style_id": 504, "style_name": "50 Carry", "athlete": "Test, Ann", "club": "ALP",
        "previous_ms": 52000, "previous_date": EARLIER.strftime("%Y-%m-%d"),
        "new_ms": 49500, "gain_ms": 2500,
    }]


def test_previous_coach_time_counts_but_not_one_captured_at_the_meet():
    db = _session()
    # Coach entered 51.00 before the meet (beats the 53.00 result) → previous BT
    _res(db, 1, 2, 504, 53000, when=EARLIER)
    db.add(AthleteBestTime(membersid=1, stylesid=504, course=1, time_ms=51000,
                           entered_date=EARLIER + timedelta(days=10)))
    _res(db, 1, 3, 504, 50000, when=LAST)
    # Bob: entry time captured at the meet's close (dated the meet) isn't "previous"
    _res(db, 2, 2, 504, 55000, when=EARLIER)
    db.add(AthleteBestTime(membersid=2, stylesid=504, course=1, time_ms=50000, entered_date=LAST))
    _res(db, 2, 3, 504, 52000, when=LAST)
    # HC result at the meet doesn't count
    _res(db, 3, 2, 504, 55000, when=EARLIER)
    _res(db, 3, 3, 504, 50000, when=LAST, status=4)
    db.commit()

    rows = get_new_best_times_last_meet(db)["rows"]

    assert [(r["athlete"], r["previous_ms"], r["new_ms"]) for r in rows] == [
        ("Test, Ann", 51000, 50000),
        ("Test, Bob", 55000, 52000),
    ]


def test_no_archived_meet_returns_none():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine)()
    assert get_new_best_times_last_meet(db) is None
