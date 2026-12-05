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

"""Add region column to clubs (and members if missing on older backups).

Matches Splash's `club.region` VARCHAR(10) column so club nation/region
can be configured in Admin and round-tripped via LENEX <CLUB region="...">.
Defaults unset club nation/region to 'CAN' / 'QC'.
"""
from __future__ import annotations

from sqlalchemy import inspect, text

NAME = "0009_club_region"


def upgrade(engine) -> None:
    insp = inspect(engine)
    tables = set(insp.get_table_names())

    with engine.begin() as conn:
        if "clubs" in tables:
            club_cols = {c["name"] for c in insp.get_columns("clubs")}
            if "region" not in club_cols:
                conn.execute(text("ALTER TABLE clubs ADD COLUMN region VARCHAR(10)"))
            conn.execute(text("UPDATE clubs SET nation = 'CAN' WHERE nation IS NULL OR nation = ''"))
            conn.execute(text("UPDATE clubs SET region = 'QC' WHERE region IS NULL OR region = ''"))

        if "members" in tables:
            member_cols = {c["name"] for c in insp.get_columns("members")}
            if "region" not in member_cols:
                conn.execute(text("ALTER TABLE members ADD COLUMN region VARCHAR(10)"))
