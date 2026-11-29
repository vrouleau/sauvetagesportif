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

"""Tests for age_group_rules.resolve_matching_age, per Règlements des
compétitions de sauvetage sportif au Québec (Édition octobre 2026),
§1.1. Mirrors packages/meet-app/tests/age-group-rules.test.ts — same
examples, independent TS/Python
implementations reading the same config/age-group-rules.json (see that
module's docstring for why they can't share code across the language
boundary)."""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "backend"))

from app.age_group_rules import resolve_matching_age  # noqa: E402


def test_13_14():
    assert resolve_matching_age(date(2012, 11, 15), "POOL", 2025) == 13


def test_11_12():
    assert resolve_matching_age(date(2013, 2, 15), "POOL", 2025) == 12


def test_10_and_under_turning_11_before_dec_31_moves_to_11_12():
    # Octobre 2026 rulebook: no more season-start lock for 10 ans et moins.
    assert resolve_matching_age(date(2014, 12, 20), "POOL", 2025) == 11


def test_10_on_dec_31():
    assert resolve_matching_age(date(2015, 1, 1), "POOL", 2025) == 10


def test_15_18():
    assert resolve_matching_age(date(2010, 10, 15), "POOL", 2025) == 15


def test_dec_31_birthday_counts():
    assert resolve_matching_age(date(2012, 12, 31), "POOL", 2025) == 13
    assert resolve_matching_age(date(2013, 12, 31), "POOL", 2025) == 12


def test_pool_and_beach_agree():
    bd = date(2012, 12, 1)
    assert resolve_matching_age(bd, "BEACH", 2025) == resolve_matching_age(bd, "POOL", 2025)
