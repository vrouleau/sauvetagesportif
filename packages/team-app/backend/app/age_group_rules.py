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

"""Age-group reference-date resolution — mirrors meet-app's
src/main/ageGroupRules.ts. Both read config/age-group-rules.json; see that
file for the rule (Règlements des compétitions de sauvetage sportif au
Québec, Édition octobre 2026, §1.1)."""

import json
import os
from datetime import date
from functools import lru_cache
from pathlib import Path

_CONFIG_ENV = "AGE_GROUP_RULES_PATH"
_CONFIG_FILENAME = "age-group-rules.json"


def _config_path() -> Path:
    override = os.environ.get(_CONFIG_ENV)
    if override:
        return Path(override)
    # Docker image: COPY config/age-group-rules.json . lands it next to the
    # `app` package directory (see backend/Dockerfile), i.e. one level above
    # this file.
    docker_path = Path(__file__).resolve().parent.parent / _CONFIG_FILENAME
    if docker_path.exists():
        return docker_path
    # Local/dev fallback: actual monorepo layout (packages/team-app/backend/app -> repo root).
    return Path(__file__).resolve().parent.parent.parent.parent.parent / "config" / _CONFIG_FILENAME


@lru_cache(maxsize=1)
def _load_rules() -> dict:
    with open(_config_path(), "r", encoding="utf-8") as f:
        return json.load(f)


def _age_as_of(birthdate: date, ref_date: date) -> int:
    age = ref_date.year - birthdate.year
    if (ref_date.month, ref_date.day) < (birthdate.month, birthdate.day):
        age -= 1
    return age


def code_for_age(age: int) -> str:
    """Category code for an age on the age date ("10-" ... "15-18"; "Open" from 19)."""
    if age <= 10:
        return "10-"
    if age <= 12:
        return "11-12"
    if age <= 14:
        return "13-14"
    if age <= 18:
        return "15-18"
    return "Open"


def natural_age_code(birthdate: date, meet_type: str, season_year: int) -> str:
    """The athlete's own category code ("10-" ... "15-18"; "Open" from 19) for
    the meet. Used to flag entries swum in an older category (up-categorized)."""
    return code_for_age(resolve_matching_age(birthdate, meet_type, season_year))


def up_category_for(age: int | None) -> str | None:
    """The one category an athlete may be up-categorized into (rulebook
    Octobre 2026 §1.4), or None. One category up, never down: within Junior
    10- → 11-12 → 13-14; into 15-18 only at 14; into Senior (Open) only from
    15-18, at 18. Mirrors shared-ui `upCategoryFor` (logic/ageGroupCode.ts)."""
    if age is None:
        return None
    own = code_for_age(age)
    if own == "10-":
        return "11-12"
    if own == "11-12":
        return "13-14"
    if own == "13-14":
        return "15-18" if age >= 14 else None
    if own == "15-18":
        return "Open" if age >= 18 else None
    return None


def allowed_age_codes(age: int | None, allow_up: bool) -> list[str] | None:
    """Categories an athlete may register in, or None when the age is unknown
    (no restriction). Own category, Masters for Senior athletes (unchanged,
    see #158), plus the one category up when the meet allows it. Mirrors
    shared-ui `allowedAgeCodes`."""
    if age is None:
        return None
    own = code_for_age(age)
    allowed = [own]
    if own == "Open":
        allowed.append("Masters")
    up = up_category_for(age) if allow_up else None
    if up:
        allowed.append(up)
    return allowed


def resolve_matching_age(birthdate: date, meet_type: str, season_year: int) -> int:
    """Age to use when matching an athlete's birthdate against an event's
    agemin/agemax brackets, per Règlements des compétitions de sauvetage
    sportif au Québec (Édition octobre 2026), §1.1: the ILS rule applies to
    every category — age on 31 décembre of the season year. `meet_type` is
    kept for call-site compatibility; pool and beach no longer differ.
    """
    ye = _load_rules()["yearEndDate"]
    return _age_as_of(birthdate, date(season_year, ye["month"], ye["day"]))
