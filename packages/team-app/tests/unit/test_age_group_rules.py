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


# ── Registration category rule (rulebook §1.4, #152) ───────────────────────────
# Mirrors shared-ui src/logic/ageGroupCode.test.ts (upCategoryFor / allowedAgeCodes).

from app.age_group_rules import up_category_for, allowed_age_codes, code_for_age  # noqa: E402


def test_code_for_age():
    assert [code_for_age(a) for a in (8, 10, 11, 14, 18, 19)] == ["10-", "10-", "11-12", "13-14", "15-18", "Open"]


def test_up_category_one_junior_category_up():
    assert up_category_for(7) == "11-12"
    assert up_category_for(10) == "11-12"
    assert up_category_for(11) == "13-14"
    assert up_category_for(12) == "13-14"


def test_up_category_15_18_only_at_14():
    assert up_category_for(13) is None
    assert up_category_for(14) == "15-18"


def test_up_category_senior_only_from_15_18_at_18():
    assert up_category_for(15) is None
    assert up_category_for(17) is None
    assert up_category_for(18) == "Open"
    assert up_category_for(25) is None
    assert up_category_for(None) is None


def test_allowed_age_codes():
    assert allowed_age_codes(14, True) == ["13-14", "15-18"]
    assert allowed_age_codes(14, False) == ["13-14"]
    assert allowed_age_codes(16, True) == ["15-18"]          # never down
    assert allowed_age_codes(35, False) == ["Open", "Masters"]
    assert allowed_age_codes(None, False) is None            # unknown birthdate: no restriction
