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

"""Which event a "Masters" registration goes to (see the `masters` skill).

Two ways a meet runs Masters:

- **Own events**: a Masters event (`swimevent.masters='T'`) with 5-year age groups.
  Masters register straight into it.
- **Masters swim with Open** (championships, Splash `masters_transfer.vbs`): a shared
  (non-Masters) event with 15-18, Open and the Masters age groups (25-29 …). Masters
  register in it and, when it is a Prelim, are moved to the Masters event of the
  same swimstyle and gender after the prelims. That Masters event is the destination
  of the transfer, so it is not offered for registration.

An athlete in the Masters category gets `<HANDICAP exception="X"/>` in the entries
LXF (export.py), which is how the transfer script finds them.
"""
from __future__ import annotations

MASTERS_MIN_AGE = 25
EXCEPTION_MASTERS = "X"

# Individual Masters age groups are 5-year brackets from 25; relay Masters groups
# by total age start at 100 and are never a registration category.
_RELAY_AGE_TOTAL_MIN = 100


def is_masters_agegroup(agemin, agemax) -> bool:
    """A Masters age group of an individual event: starts at 25 (25-29 … 75-99)."""
    return agemin is not None and MASTERS_MIN_AGE <= agemin < _RELAY_AGE_TOTAL_MIN


def _event_genders(ev, athlete_gender: int | None) -> set[int]:
    """Genders an event stands for: its own, the genders of its age groups (Splash
    prelims can be gender 0 with M- or F-only age groups), and, for an event open to
    all, the athlete's."""
    genders = {ev.gender or 0}
    genders |= {ag.gender for ag in (ev.agegroups or []) if ag.gender}
    if (ev.gender or 0) == 0 and athlete_gender:
        genders.add(athlete_gender)
    return genders


def shared_event_offers_masters(ev) -> bool:
    """A non-Masters event where Masters swim with Open: it has Masters age groups."""
    if ev.masters == "T":
        return False
    return any(is_masters_agegroup(ag.agemin, ag.agemax) for ag in (ev.agegroups or []))


def masters_event_replaced(ev, events, athlete_gender: int | None = None) -> bool:
    """A Masters event that is the destination of a transfer: a shared event of the
    same swimstyle and gender offers Masters, so registrations go there instead."""
    if ev.masters != "T":
        return False
    my_genders = _event_genders(ev, athlete_gender)
    for other in events:
        if other is ev or other.swimstyleid != ev.swimstyleid or other.masters == "T":
            continue
        if not shared_event_offers_masters(other):
            continue
        if my_genders & _event_genders(other, athlete_gender) or 0 in my_genders:
            return True
    return False


def event_accepts_masters(ev, events, athlete_gender: int | None = None) -> bool:
    """Whether a "Masters" registration may go into `ev` (`events`: the meet's events)."""
    if ev.masters == "T":
        return not masters_event_replaced(ev, events, athlete_gender)
    return shared_event_offers_masters(ev)


def masters_agegroup_for_age(age_groups, age: int | None):
    """The Masters age group (25-29 …) an athlete of `age` belongs to, or None."""
    if age is None:
        return None
    for ag in age_groups:
        if not is_masters_agegroup(ag.agemin, ag.agemax):
            continue
        hi = ag.agemax if ag.agemax is not None and ag.agemax >= 0 else 999
        if ag.agemin <= age <= hi:
            return ag
    return None
