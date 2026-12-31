#!/usr/bin/env python3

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

"""
generate_entries_lxf.py — Generate a synthetic LENEX "entries" file for testing
the meet-app <-> team-app round trip (see top-level CLAUDE.md, "LXF round-trip").

Produces the same shape team-app's `export.py::generate_lxf()` writes for
"Télécharger LXF" (GET /api/export/registrations-lxf): full session/event/
age-group structure (copied verbatim from config/template_pool.lxf or
config/template_beach.lxf, since that's exactly what meet-app's own
"Create Pool"/"Create Beach" seeds into a fresh meet — matching event ids is
what lets meet-app's importer treat this as a normal entries-only import
into an existing meet) + clubs + athletes + individual entries + relay teams.

Import via meet-app: File -> Importer LENEX.

What it generates:
  - N clubs, M athletes distributed across them, birthdates spread across
    the 5 age brackets meet-app actually computes (10-, 11-12, 13-14, 15-18,
    Open — see config/age-group-rules.json / ageGroupRules.ts; "Masters" is
    a display-only bracket with no canonical age threshold in this app's
    rule engine, so it's intentionally not generated here).
  - An individual (relaycount=1) event whose entries need more than 6 heats
    (ceil(entries / --lanes), all age groups together) becomes a Prelim+Final
    pair (round PRE/FIN, linked via preveventid); every other one stays a
    Finale directe (round TIM).
  - Each event only gets AGEGROUP entries (and therefore entries/teams) for
    the brackets the rulebook actually assigns it to -- see
    POOL_EVENT_BRACKETS / BEACH_EVENT_BRACKETS below, sourced from
    docs/Reglements-Competitions-Sauvetage-Sportif-Quebec-Edition-Septembre-
    2025.pdf §5. The three Junior brackets (10-, 11-12, 13-14) are ALWAYS
    disjoint: they never share an event, so a style open to several of them
    gets one event per bracket (BRACKET_GROUPS). Only 15-18 and Open share an
    event (the rulebook treats them as one "15-18 ans, Senior et Maîtres"
    program). SERC is unrestricted: one event for everybody.
  - Individual (relaycount=1) events are gender-split: the "10-" bracket
    stays a single open (gender=ALL) event, every other bracket group the
    style is open to gets separate M and F events instead -- matches
    config/combined-events-config.json's own per-gender "garçons"/"filles"
    categories for 11-12/13-14/15-18/Open (an always-ALL event can never
    feed those, leaving most of Résultat Combiné/Classement au points empty).
  - Every athlete entered in a random subset of the individual events open
    to their bracket (not literally every event -- see docstring below).
  - Relay teams (relaycount=4) built compliant with docs/RELAY_TEAM_RULES.md
    (>=2 native-category members, single adjacent-younger swim-up, exact
    2M+2F for MIXED events, SERC/swimstyleid 530 fully unrestricted).
  - relaycount=2 events (rope-throw pairs, aquaplane-rescue -- not "relay
    teams" in the RelayEntryPage/relay-rules sense, no documented
    composition rule) get simple 2-person teams: same club, same gender,
    same age bracket.

Usage:
    python scripts/generate_entries_lxf.py --clubs 8 --athletes 120 --type pool --output entries.lxf
    python scripts/generate_entries_lxf.py --clubs 6 --athletes 80 --type beach --output entries_beach.lxf --seed 42
"""

from __future__ import annotations

import argparse
import random
import sys
import zipfile
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement, tostring

# ── Age brackets ────────────────────────────────────────────────────────────
# Canonical bracket codes, youngest -> oldest (shared-ui/src/logic/ageGroupCode.ts
# AGE_CODE_ORDER, minus "Masters" -- see module docstring).
AGE_CODE_ORDER = ["10-", "11-12", "13-14", "15-18", "Open"]

# (agemin, agemax) per bracket. agemax=-1 means "no upper limit" (Splash convention,
# see top-level CLAUDE.md "agegroup.agemax -- 99 or -1 both mean Open").
BRACKET_RANGE = {
    "10-": (0, 10),
    "11-12": (11, 12),
    "13-14": (13, 14),
    "15-18": (15, 18),
    "Open": (19, -1),
}

# Masters 5-year age groups (--masters): the Canadian championships 2026 set (25-29 ..
# 70-74, then 75-99). They are added to every individual pool event that has an Open
# group, the shared event where Masters swim with Open (see the `masters` skill). Not in
# AGE_CODE_ORDER: Masters is a registration category, not an age bracket.
MASTERS_BRACKETS = [f"{lo}-{lo + 4}" for lo in range(25, 75, 5)] + ["75-99"]
for _mb in MASTERS_BRACKETS:
    _lo, _hi = _mb.split("-")
    BRACKET_RANGE[_mb] = (int(_lo), int(_hi))
MASTERS_MIN_AGE = 25
# Share of the races with an Open group that get a Masters-only event (entered directly,
# no Masters groups in the Open event) instead of Masters swimming with Open.
MASTERS_ONLY_SHARE = 0.3

REQUIRED_NATIVE_COUNT = 2  # packages/shared-ui/src/logic/relayRules.ts

# An individual event needing more heats than this is run as Prelim -> Final
# instead of a Finale directe (timed final).
MAX_TIMED_FINAL_HEATS = 6
DEFAULT_LANES = 8


def adjacent_younger(bracket: str) -> str | None:
    i = AGE_CODE_ORDER.index(bracket)
    return AGE_CODE_ORDER[i - 1] if i > 0 else None


def age_as_of(birthdate: date, ref: date) -> int:
    age = ref.year - birthdate.year
    if (ref.month, ref.day) < (birthdate.month, birthdate.day):
        age -= 1
    return age


def birthdate_for_bracket(bracket: str, meet_type: str, season_year: int, rng: random.Random) -> date:
    """Mirrors ageGroupRules.ts's resolveMatchingAge: every bracket is decided by
    age on Dec 31 of the season year (Octobre 2026 rulebook §1.1), so any birth
    month/day yields the target age."""
    lo, hi = BRACKET_RANGE[bracket]
    if bracket == "10-":
        target_age = rng.randint(0, hi)
    elif bracket == "Open":
        target_age = rng.randint(19, 40)
    else:
        target_age = rng.randint(lo, hi)
    return date(season_year - target_age, rng.randint(1, 12), rng.randint(1, 28))


# ── Event catalog (copied verbatim from config/template_pool.lxf / template_beach.lxf) ──
# (eventid, number, order, swimstyleid, name, distance, relaycount)

POOL_EVENTS = [
    (1065, 1, 1, 500, "50m Nage avec obstacles", 50, 1),
    (1067, 2, 2, 501, "100m Nage avec obstacles", 100, 1),
    (1069, 3, 3, 503, "200m Nage avec obstacles", 200, 1),
    (1071, 4, 4, 504, "50m Portage du mannequin plein", 50, 1),
    (1073, 5, 5, 505, "100m Portage du mannequin plein", 100, 1),
    (1075, 6, 6, 506, "50m Portage du mannequin ½plein", 50, 1),
    (1077, 7, 7, 508, "50m Portage du mannequin ½ plein + palmes", 50, 1),
    (1079, 8, 8, 509, "100m Portage du mannequin plein + palmes", 100, 1),
    (1081, 9, 9, 510, "100m Remorquage mannequin ½ plein + palmes", 100, 1),
    (1083, 10, 10, 511, "100m Remorquage du mannequin palmes", 100, 1),
    (1085, 11, 11, 513, "50m Remorquage mannequin ½ plein +palmes", 50, 1),
    (1087, 12, 12, 514, "100m Sauveteur d'acier", 100, 1),
    (1089, 13, 13, 515, "200m Sauveteur d'acier", 200, 1),
    (1091, 14, 14, 521, "4m Lancer de précision", 4, 1),
    (1093, 15, 15, 522, "7m Lancer de précision", 7, 1),
    (1095, 16, 16, 523, "10m Lancer de la corde", 10, 2),
    (1097, 17, 17, 524, "12.5m Lancer de la corde", 12, 2),
    (1099, 18, 18, 526, "100m Sauvetage Combiné", 100, 1),
    (1101, 19, 19, 527, "4x50m Relais Sauvetage Combiné", 50, 4),
    (1103, 20, 20, 528, "4x50m Relais obstacles", 50, 4),
    (1107, 22, 22, 531, "4x25m Relais portage du mannequin", 25, 4),
]

# The template's SERC event (swimstyleid 530, distance omitted). Not part of the LXF this
# script writes by default (meet-app has no notion of SERC); generate_team_backup.py asks
# for it with include_serc_event=True. Goes right before the 531 relay, as in the template.
SERC_EVENT = (1105, 21, 21, 530, "SERC", 0, 4)

BEACH_EVENTS = [
    (6001, 1, 1, 601, "Drapeau Sur Plage", 16, 1),
    (6003, 2, 2, 602, "Sprint Sur Plage 90m", 16, 1),
    (6005, 3, 3, 603, "Surf Ski 800m", 16, 1),
    (6007, 4, 4, 604, "Relais Sprint  Sur Plage 4x90m", 10, 4),
    (6009, 5, 5, 605, "Aquaplane 200m", 16, 1),
    (6011, 6, 6, 606, "Aquaplane 400m", 16, 1),
    (6013, 7, 7, 607, "Aquaplane 600m", 16, 1),
    (6015, 8, 8, 608, "Course sur plage 500m", 40, 1),
    (6017, 9, 9, 609, "Course sur plage 1000m", 40, 1),
    (6019, 10, 10, 610, "Course sur plage 1500m", 40, 1),
    (6021, 11, 11, 611, "Course sur plage 2000m", 40, 1),
    (6023, 12, 12, 612, "Course 100m-nage 100m-course 100m", 32, 1),
    (6025, 13, 13, 613, "Course 100m-nage 300m-course 100m", 32, 1),
    (6027, 14, 14, 614, "Nage dans les brisants 100m", 32, 1),
    (6029, 15, 15, 615, "Nage dans les brisants 200m", 32, 1),
    (6031, 16, 16, 616, "Nage dans les brisants 400m", 32, 1),
    (6033, 17, 17, 617, "Sauveteur océanique N100m, C500m, A200m, S50m", 16, 1),
    (6035, 18, 18, 618, "Sauveteur océanique N200m, C1000m, A400m, S50m", 16, 1),
    (6037, 19, 19, 619, "Sauveteur océanique N400m, SK700m, A600m, S50m", 16, 1),
    (6039, 20, 20, 621, "Relais océanique N200m, C1000m, A400m, S50", 16, 4),
    (6041, 21, 21, 622, "Relais océanique N400m, SK700m, A600m, S50m", 16, 4),
    (6043, 22, 22, 623, "Sauvetage avec aquaplane", 9, 2),
    (6045, 23, 23, 624, "Sauvetage avec bouée tube", 9, 4),
]

# Fixed gender assignment for relaycount=4 events (RELAY_TEAM_RULES.md: the beach
# 4x90m Sprint relay is always MIXED; SERC is unrestricted so its nominal gender
# doesn't matter -- MIXED keeps it consistent). The rest alternate M/F for variety.
RELAY_GENDER = {
    527: "M", 528: "F", 530: "MIXED", 531: "MIXED",  # pool
    604: "MIXED", 621: "M", 622: "F", 624: "MIXED",  # beach
}

SERC_SWIMSTYLE_ID = 530

# ── Event -> eligible age brackets ──────────────────────────────────────────
# Each swimstyleid is a distinct distance/technique variant tied to specific age
# brackets by the rulebook (docs/Reglements-Competitions-Sauvetage-Sportif-Quebec-
# Edition-Septembre-2025.pdf): pool §5.2/5.4-5.14, beach §5.15-5.27. A style lists the
# brackets that may ENTER it; whether they share one event is decided by BRACKET_GROUPS
# (below): the three Junior brackets (10-, 11-12, 13-14) are always disjoint -- each
# gets its own event even when the style is open to several of them (500: 10- and
# 11-12 swim the same exercise in two events, 601/602: three Junior events plus
# one Senior event). 15-18 and Open (Senior) always share their events -- §5.1/5.15
# present them as a single "15-18 ans, Senior et Maîtres" program, distinct from the
# Junior program. SERC (530) is unrestricted
# (docs/RELAY_TEAM_RULES.md). Some exercises (Sauveteur d'acier, Sauvetage combiné,
# the pool team relays, Surf Ski, Sauveteur océanique for 10-, Sauvetage avec
# aquaplane/bouée tube) simply have no Junior/10- entry at all per the rulebook.
# Age brackets that may share ONE event: 10-, 11-12 and 13-14 are always disjoint (an event
# never mixes them, nor mixes a Junior bracket with Senior); only 15-18 and Open share.
BRACKET_GROUPS: list[list[str]] = [["10-"], ["11-12"], ["13-14"], ["15-18", "Open"]]


def disjoint_bracket_groups(brackets: list[str]) -> list[list[str]]:
    """Splits the brackets a style is open to into the groups that each get their own event."""
    return [[b for b in group if b in brackets] for group in BRACKET_GROUPS if any(b in brackets for b in group)]


POOL_EVENT_BRACKETS: dict[int, list[str]] = {
    500: ["10-", "11-12"],                    # Nage avec obstacles 50m -- §5.4.1
    501: ["13-14"],                           # Nage avec obstacles 100m -- §5.4.2
    503: ["15-18", "Open"],                   # Nage avec obstacles 200m -- §5.1
    504: ["13-14"],                           # Portage mannequin plein 50m -- §5.5.2
    505: ["15-18", "Open"],                   # Portage mannequin plein 100m -- §5.1
    506: ["10-", "11-12"],                    # Portage mannequin ½plein 50m -- §5.5.1
    508: ["10-"],                             # Portage ½plein+palmes 50m -- §5.6.1
    509: ["15-18", "Open"],                   # Portage plein+palmes 100m -- §5.1 (Junior-excluded)
    510: ["13-14"],                           # Remorquage ½plein+palmes 100m -- §5.7.2
    511: ["15-18", "Open"],                   # Remorquage mannequin+palmes 100m -- §5.1
    513: ["10-", "11-12"],                    # Remorquage ½plein+palmes 50m -- §5.7.1
    514: ["11-12"],                           # Sauveteur d'acier 100m -- §5.8.1 (no 10-)
    515: ["15-18", "Open"],                   # Sauveteur d'acier 200m -- §5.1 (Junior-excluded)
    521: ["10-"],                             # Lancer de précision 4m -- §5.9.1.1
    522: ["11-12"],                           # Lancer de précision 7m -- §5.9.1.1
    523: ["13-14"],                           # Lancer de la corde 10m -- §5.9.2.1
    524: ["15-18", "Open"],                   # Lancer de la corde 12.5m -- §5.9.3
    526: ["15-18", "Open"],                   # Sauvetage combiné -- §5.10 (Junior-excluded)
    527: ["15-18", "Open"],                   # Relais sauvetage combiné -- §5.13
    528: ["15-18", "Open"],                   # Relais obstacles -- §5.11
    530: list(AGE_CODE_ORDER),                # SERC -- unrestricted
    531: ["15-18", "Open"],                   # Relais portage mannequin -- §5.12
}

BEACH_EVENT_BRACKETS: dict[int, list[str]] = {
    601: list(AGE_CODE_ORDER),        # Drapeau sur plage -- shared, §5.16
    602: list(AGE_CODE_ORDER),        # Sprint sur plage -- shared, §5.16
    603: ["15-18", "Open"],           # Surf Ski -- §5.15 (Junior-excluded)
    604: ["13-14", "15-18", "Open"],  # Relais sprint sur plage 4x90m -- §5.16 (only 13-14)
    605: ["10-", "11-12"],            # Aquaplane 200m -- §5.16
    606: ["13-14"],                   # Aquaplane 400m -- §5.16
    607: ["15-18", "Open"],           # Aquaplane 600m -- §5.15
    608: ["10-"],                     # Course sur plage 500m -- §5.16
    609: ["11-12"],                   # Course sur plage 1000m -- §5.16
    610: ["13-14"],                   # Course sur plage 1500m -- §5.16
    611: ["15-18", "Open"],           # Course sur plage 2000m -- §5.15
    612: ["10-", "11-12", "13-14"],   # Course-Nage-Course 100/100/100 -- shared, §5.16
    613: ["15-18", "Open"],           # Course-Nage-Course 100/300/100 -- §5.15
    614: ["10-"],                     # Nage dans les brisants 100m -- §5.16
    615: ["11-12", "13-14"],          # Nage dans les brisants 200m -- §5.16
    616: ["15-18", "Open"],           # Nage dans les brisants 400m -- §5.15
    617: ["11-12"],                   # Sauveteur océanique N100/C500/A200/S50 -- §5.16 (no 10-)
    618: ["13-14"],                   # Sauveteur océanique N200/C1000/A400/S50 -- §5.16
    619: ["15-18", "Open"],           # Sauveteur océanique N400/SK700/A600/S50 -- §5.15
    621: ["13-14"],                   # Relais océanique N200/C1000/A400/S50 -- §5.16 (only 13-14)
    622: ["15-18", "Open"],           # Relais océanique N400/SK700/A600/S50 -- §5.15
    623: ["15-18", "Open"],           # Sauvetage avec aquaplane -- §5.15 (Junior-excluded)
    624: ["15-18", "Open"],           # Sauvetage avec bouée tube -- §5.15 (Junior-excluded)
}

EVENT_BRACKETS: dict[str, dict[int, list[str]]] = {"POOL": POOL_EVENT_BRACKETS, "BEACH": BEACH_EVENT_BRACKETS}

MEET_COURSE = {"POOL": "SCM", "BEACH": "OPEN"}

# New eventids/agegroupids for generated Final events and all AGEGROUP elements --
# kept well clear of the template's own id ranges (pool 1065-1107, beach 6001-6045).
FINAL_EVENTID_BASE = {"POOL": 1500, "BEACH": 6500}
AGEGROUP_ID_BASE = {"POOL": 2000, "BEACH": 7000}
# Extra eventids minted when a catalog row's non-"10-" brackets are split into
# separate M/F events (see _build_events) -- kept clear of FINAL_EVENTID_BASE's
# own range (pool 1500+~25, beach 6500+~25).
SPLIT_EVENTID_BASE = {"POOL": 1600, "BEACH": 6600}

# ── Name pools ───────────────────────────────────────────────────────────────

FIRST_NAMES_M = [
    "Olivier", "William", "Nathan", "Thomas", "Samuel", "Xavier", "Alexandre", "Édouard",
    "Gabriel", "Antoine", "Étienne", "Louis", "Charles", "Simon", "Vincent", "Mathis",
    "Zachary", "Félix", "Jacob", "Justin", "Raphael", "Mathieu", "Benjamin", "David",
]
FIRST_NAMES_F = [
    "Emma", "Alice", "Charlotte", "Olivia", "Rosalie", "Florence", "Juliette", "Maëlle",
    "Émilie", "Camille", "Laurence", "Sarah", "Zoé", "Annaëelle", "Valérie", "Justine",
    "Marianne", "Coralie", "Sophie", "Léa", "Chloé", "Rosalie", "Maéva", "Alexia",
]
LAST_NAMES = [
    "Tremblay", "Gagnon", "Roy", "Boucher", "Côté", "Bouchard", "Gauthier", "Morin",
    "Lavoie", "Fortin", "Gagné", "Ouellet", "Pelletier", "Bélanger", "Lévesque", "Bédard",
    "Girard", "Simard", "Bergeron", "Cloutier", "Dubé", "Poirier", "Fournier", "Landry",
    "Gauvreau", "Beaulieu", "Lefebvre", "Michaud", "Roussel", "Caron", "Turcotte", "Martel",
]
CLUB_CITIES = [
    "Gatineau", "Sherbrooke", "Trois-Rivières", "Rimouski", "Saguenay", "Lévis",
    "Longueuil", "Laval", "Drummondville", "Granby", "Victoriaville", "Rouyn-Noranda",
    "Baie-Comeau", "Sept-Îles", "Val-d'Or", "Alma", "Joliette", "Saint-Georges",
    "Magog", "Repentigny", "Terrebonne", "Blainville", "Saint-Hyacinthe", "Salaberry",
    "Vaudreuil", "Sorel-Tracy", "Sainte-Thérèse", "Boucherville", "Chibougamau", "Matane",
]


# ── Data model ───────────────────────────────────────────────────────────────

@dataclass
class Athlete:
    athleteid: int
    clubid: int
    firstname: str
    lastname: str
    gender: str  # "M" | "F"
    birthdate: date
    bracket: str
    skill: float  # 0.85 (fast) .. 1.20 (slow) multiplier on estimated times
    no_entry_time: bool = False  # ~10% of athletes: no seed time on any individual entry (NT)
    license: str | None = None  # kept when the athlete comes from an existing backup (--from-backup)
    masters: bool = False  # entered in the Masters category (--masters, or X kept from --from-backup)


@dataclass
class Club:
    clubid: int
    name: str
    code: str
    athletes: list[Athlete] = field(default_factory=list)
    pin: str | None = None      # kept when the club comes from an existing backup
    email: str | None = None


@dataclass
class BuiltEvent:
    """A generated <EVENT> — either a standalone Finale directe (TIM) or the
    prelim half of a PRE/FIN pair. Individual ENTRY elements always target the
    prelim/TIM event, never the FIN event (finalists get seeded in-app)."""
    eventid: int
    number: int
    order: int
    swimstyleid: int
    name: str
    distance: int
    relaycount: int
    gender: str  # "ALL" | "M" | "F" | "MIXED"
    round: str  # "TIM" | "PRE"
    agegroup_ids: dict[str, int]  # bracket -> agegroupid, for THIS event
    final_eventid: int | None = None
    final_agegroup_ids: dict[str, int] | None = None
    # --masters: the Masters Finale directe (masters='T') a Prelim's Masters are moved to
    # after the prelims (Splash masters_transfer.vbs); numbered after every other event.
    masters_final_eventid: int | None = None
    masters_final_agegroup_ids: dict[str, int] | None = None
    masters_final_number: int | None = None
    masters: bool = False  # a Masters-only event (masters='T'), entered directly


def masters_bracket_for_age(age: int) -> str | None:
    """The Masters 5-year bracket of an athlete aged `age` (None under 25)."""
    for b in MASTERS_BRACKETS:
        lo, hi = BRACKET_RANGE[b]
        if lo <= age <= hi:
            return b
    return None


# ── Time estimation ──────────────────────────────────────────────────────────

def estimate_time_ms(
    distance: int,
    skill: float,
    rng: random.Random,
    swimstyle_id: int | None = None,
    gender: str | None = None,
    bracket: str | None = None,
) -> int:
    """Estimate a realistic pool entry time (ms) anchored on POOL_RECORD_BASE_MS
    (derived from real Quebec/Canadian meet results). Falls back to a distance-based
    estimate only for unknown swimstyle IDs.
    """
    base_pair = POOL_RECORD_BASE_MS.get(swimstyle_id) if swimstyle_id is not None else None
    if base_pair is not None:
        if gender == "M":
            base_ms = base_pair[0]
        elif gender == "F":
            base_ms = base_pair[1]
        else:
            base_ms = (base_pair[0] + base_pair[1]) // 2
        age_factor = _RECORD_BRACKET_FACTOR.get(bracket or "Open", 1.0)
        # Scale from fast-end record anchor (~p10) to typical meet entry times (~median).
        seconds = (base_ms / 1000.0) * age_factor * 1.22 * skill * rng.uniform(0.95, 1.06)
        return int(max(8.0, seconds) * 1000)

    pace = rng.uniform(0.85, 1.15)
    seconds = max(distance, 5) * pace * skill
    seconds = max(8.0, seconds)
    return int(seconds * 1000)


def ms_to_lenex_time(ms: int | None) -> str | None:
    if not ms or ms <= 0:
        return None
    total_cs = ms // 10
    cc = total_cs % 100
    total_s = total_cs // 100
    ss = total_s % 60
    total_m = total_s // 60
    mm = total_m % 60
    hh = total_m // 60
    return f"{hh:02d}:{mm:02d}:{ss:02d}.{cc:02d}"


# ── Relay team composition (docs/RELAY_TEAM_RULES.md, relayRules.ts) ────────

def pick_team(native_pool: list[Athlete], swimup_pool: list[Athlete], count: int,
              rng: random.Random) -> list[Athlete] | None:
    """Fills `count` slots maximizing native-bracket members first (so 4-0/3-1/2-2
    splits all come out naturally), falling back to the single adjacent-younger
    bracket. Returns None if fewer than REQUIRED_NATIVE_COUNT native members are
    available, or if native+swim-up can't fill `count` slots at all."""
    if len(native_pool) < REQUIRED_NATIVE_COUNT:
        return None
    take_native = min(count, len(native_pool))
    remaining = count - take_native
    if remaining > 0 and len(swimup_pool) < remaining:
        return None
    members = rng.sample(native_pool, take_native)
    if remaining > 0:
        members += rng.sample(swimup_pool, remaining)
    rng.shuffle(members)
    return members


def pick_mixed_team(native_m: list[Athlete], swimup_m: list[Athlete],
                     native_f: list[Athlete], swimup_f: list[Athlete],
                     rng: random.Random) -> list[Athlete] | None:
    """Exactly 2M + 2F, >=2 native total across the whole team (RELAY_TEAM_RULES.md
    "Mixed-gender events")."""
    def pick_side(native: list[Athlete], swimup: list[Athlete]) -> tuple[list[Athlete], int] | None:
        take_native = min(2, len(native))
        remaining = 2 - take_native
        if remaining > 0 and len(swimup) < remaining:
            return None
        chosen = rng.sample(native, take_native)
        if remaining > 0:
            chosen += rng.sample(swimup, remaining)
        return chosen, take_native

    side_m = pick_side(native_m, swimup_m)
    side_f = pick_side(native_f, swimup_f)
    if side_m is None or side_f is None:
        return None
    chosen_m, native_m_count = side_m
    chosen_f, native_f_count = side_f
    if native_m_count + native_f_count < REQUIRED_NATIVE_COUNT:
        return None
    members = chosen_m + chosen_f
    rng.shuffle(members)
    return members


# ── Generator ────────────────────────────────────────────────────────────────

class EntriesGenerator:
    def __init__(self, meet_type: str, num_clubs: int, num_athletes: int,
                 season_year: int, rng: random.Random, include_serc_event: bool = False,
                 roster: list[Club] | None = None, turnover: float = 0.0,
                 masters_share: float = 0.0):
        """`roster` (optional): clubs + athletes to use instead of random ones (num_clubs /
        num_athletes are then ignored). Each athlete's bracket is recomputed for `season_year`
        (they age), and `turnover` (0..1) is the share replaced by new random athletes.
        `masters_share` (0..1): share of the Open athletes entered as Masters; a value > 0
        (or a roster athlete already Masters) also adds the Masters age groups and finals
        (pool only; setup: the `masters` skill). 0 with no Masters keeps the output unchanged."""
        self.meet_type = meet_type
        self.include_serc_event = include_serc_event and meet_type == "POOL"
        self.season_year = season_year
        self.rng = rng
        self.clubs: list[Club] = []
        self._next_athlete_id = 1
        self._next_agegroup_id = AGEGROUP_ID_BASE[meet_type]
        self._next_final_eventid = FINAL_EVENTID_BASE[meet_type]
        self.events: list[BuiltEvent] = []
        self.masters_share = masters_share if meet_type == "POOL" else 0.0
        if roster is not None:
            self._use_roster(roster, turnover)
        else:
            self._build_clubs(num_clubs)
            self._build_athletes(num_athletes)
        self.masters_enabled = meet_type == "POOL" and (
            self.masters_share > 0 or any(a.masters for c in self.clubs for a in c.athletes))
        if self.masters_enabled:
            self._pick_masters()
        else:
            for c in self.clubs:
                for a in c.athletes:
                    a.masters = False
        self._build_events()

    def _pick_masters(self) -> None:
        """Masters athletes: roster athletes already flagged stay (if still 25+), and
        `masters_share` of the other Open athletes join. A newly drawn (not roster)
        Masters gets a birthdate spread over 25-75 so every Masters age group is used.
        Own RNG, so the rest of the draw is the same with or without --masters."""
        rng = random.Random(f"masters-{self.season_year}-{len(self.clubs)}")
        for club in self.clubs:
            for a in club.athletes:
                if a.bracket != "Open":
                    a.masters = False
                    continue
                age = self.season_year - a.birthdate.year
                if a.masters:
                    a.masters = age >= MASTERS_MIN_AGE
                    continue
                if rng.random() >= self.masters_share:
                    continue
                if a.license is None:  # drawn here, not carried over: give a Masters age
                    a.birthdate = date(self.season_year - rng.randint(MASTERS_MIN_AGE, 75),
                                       a.birthdate.month, a.birthdate.day)
                    age = self.season_year - a.birthdate.year
                a.masters = age >= MASTERS_MIN_AGE

    def entry_bracket(self, athlete: Athlete, ev: BuiltEvent, bracket: str | None = None) -> str:
        """Age group an entry is placed in: a Masters athlete's 5-year group when the
        event has them, else `bracket` (default: the athlete's own)."""
        if athlete.masters and ev.relaycount == 1:
            mb = masters_bracket_for_age(self.season_year - athlete.birthdate.year)
            if mb and mb in ev.agegroup_ids:
                return mb
        return bracket or athlete.bracket

    # -- clubs / athletes --------------------------------------------------

    def _build_clubs(self, num_clubs: int) -> None:
        cities = list(CLUB_CITIES)
        self.rng.shuffle(cities)
        if num_clubs > len(cities):
            cities += [f"Ville{i}" for i in range(num_clubs - len(cities))]
        used_codes: set[str] = set()
        for i in range(num_clubs):
            city = cities[i]
            base_code = "".join(ch for ch in city.upper() if ch.isalpha())[:3] or "CLB"
            code = base_code
            n = 1
            while code in used_codes:
                n += 1
                code = f"{base_code[:2]}{n}"
            used_codes.add(code)
            self.clubs.append(Club(clubid=i + 1, name=f"Club de sauvetage de {city}", code=code))

    def _build_athletes(self, num_athletes: int) -> None:
        if not self.clubs:
            return
        per_club = [num_athletes // len(self.clubs)] * len(self.clubs)
        for i in range(num_athletes % len(self.clubs)):
            per_club[i] += 1
        bracket_cycle = 0
        for club, count in zip(self.clubs, per_club):
            for i in range(count):
                bracket = AGE_CODE_ORDER[bracket_cycle % len(AGE_CODE_ORDER)]
                bracket_cycle += 1
                self._new_athlete(club, bracket)

    def _new_athlete(self, club: Club, bracket: str) -> Athlete:
        gender = "M" if (self._next_athlete_id % 2 == 0) else "F"
        names = FIRST_NAMES_M if gender == "M" else FIRST_NAMES_F
        athlete = Athlete(
            athleteid=self._next_athlete_id,
            clubid=club.clubid,
            firstname=self.rng.choice(names),
            lastname=self.rng.choice(LAST_NAMES),
            gender=gender,
            birthdate=birthdate_for_bracket(bracket, self.meet_type, self.season_year, self.rng),
            bracket=bracket,
            skill=self.rng.uniform(0.85, 1.20),
            no_entry_time=self.rng.random() < 0.10,
        )
        self._next_athlete_id += 1
        club.athletes.append(athlete)
        return athlete

    def _use_roster(self, roster: list[Club], turnover: float) -> None:
        """Adopts an existing roster for this season: brackets follow the athletes' age on
        Dec 31 of the season year; skill / no-time flag are derived from the athlete's identity
        so they stay the same from one meet to the next; `turnover` of the athletes leave and
        are replaced, in the same club, by new ones (mostly young -- the usual intake)."""
        from app.age_group_rules import natural_age_code  # backend is on sys.path (see generate_team_backup)
        self._next_athlete_id = 1 + max((a.athleteid for c in roster for a in c.athletes), default=0)
        rng_t = random.Random(f"turnover-{self.season_year}-{self.rng.random()}")
        for club in roster:
            kept: list[Athlete] = []
            leaving = 0
            for a in club.athletes:
                if turnover > 0 and rng_t.random() < turnover:
                    leaving += 1
                    continue
                code = natural_age_code(a.birthdate, self.meet_type, self.season_year)
                a.bracket = code if code in AGE_CODE_ORDER else "Open"
                ident = random.Random(f"athlete-{a.license or a.athleteid}-{a.lastname}-{a.firstname}")
                a.skill = ident.uniform(0.85, 1.20)
                a.no_entry_time = ident.random() < 0.10
                kept.append(a)
            club.athletes = kept
            self.clubs.append(club)
            for _ in range(leaving):
                self._new_athlete(club, rng_t.choice(["10-", "10-", "11-12", "11-12", "13-14", "15-18", "Open"]))

    # -- event structure -----------------------------------------------------

    def _new_agegroup_set(self, brackets: list[str]) -> dict[str, int]:
        ids = {}
        for bracket in brackets:
            ids[bracket] = self._next_agegroup_id
            self._next_agegroup_id += 1
        return ids

    def _build_events(self) -> None:
        catalog = list(POOL_EVENTS if self.meet_type == "POOL" else BEACH_EVENTS)
        if self.include_serc_event:
            catalog.insert(len(catalog) - 1, SERC_EVENT)
        event_brackets = EVENT_BRACKETS[self.meet_type]

        # Expand each catalog row into its sub-events. Age brackets are split into the disjoint
        # groups of BRACKET_GROUPS first (10-, 11-12 and 13-14 never share an event; 15-18 and
        # Open do). Then, for individual (relaycount=1) events, the "10-" group stays a single
        # open (ALL) event -- real competitions run young kids together, and
        # config/combined-events-config.json's own "10 ans et moins" category is gender=0
        # (combined) -- while every other group gets separate M and F events, matching that same
        # config's per-gender categories for 11-12/13-14/15-18/Open (an event that's always
        # gender=ALL can never feed a "garçons"/"filles" combined-results category). Relay and
        # pair events keep their single gender, one event per group. SERC is unrestricted: one
        # event for everybody.
        # (eventid, number, name, swimstyleid, distance, relaycount, gender, brackets)
        expanded: list[tuple[int, int, str, int, int, int, str, list[str]]] = []
        next_split_eventid = SPLIT_EVENTID_BASE[self.meet_type]
        number = 1
        for (eventid, _number, _order, swimstyleid, name, distance, relaycount) in catalog:
            brackets = event_brackets[swimstyleid]
            groups = [list(brackets)] if swimstyleid == SERC_SWIMSTYLE_ID else disjoint_bracket_groups(brackets)

            # The original catalog eventid goes to the first sub-event produced
            # (whichever that is); any further sub-event mints a fresh id.
            reuse_original_id = True

            def next_eventid() -> int:
                nonlocal reuse_original_id, next_split_eventid
                if reuse_original_id:
                    reuse_original_id = False
                    return eventid
                next_split_eventid += 1
                return next_split_eventid - 1

            for group in groups:
                if relaycount != 1:
                    gender = RELAY_GENDER.get(swimstyleid, "MIXED") if relaycount == 4 else "ALL"
                    expanded.append((next_eventid(), number, name, swimstyleid, distance, relaycount, gender, group))
                    number += 1
                elif group == ["10-"]:
                    expanded.append((next_eventid(), number, name, swimstyleid, distance, relaycount, "ALL", group))
                    number += 1
                else:
                    for g in ("M", "F"):
                        expanded.append((next_eventid(), number, name, swimstyleid, distance, relaycount, g, group))
                        number += 1

        # --masters: each individual race with an Open group either takes the Masters in
        # the same event (its Masters age groups; a Prelim then also gets a Masters final)
        # or, for MASTERS_ONLY_SHARE of them (at least one of each kind), gets a separate
        # Masters-only event, entered directly. Own RNG: the rest of the draw is unchanged.
        masters_races = [i for i, row in enumerate(expanded) if row[5] == 1 and "Open" in row[7]]
        masters_only: set[int] = set()
        if self.masters_enabled and masters_races:
            rng_m = random.Random(f"masters-only-{self.season_year}-{len(masters_races)}")
            k = round(len(masters_races) * MASTERS_ONLY_SHARE)
            k = min(max(k, 1), len(masters_races) - 1) if len(masters_races) > 1 else 0
            masters_only = set(rng_m.sample(masters_races, k))

        # Every event starts as a Finale directe (TIM); assign_rounds() turns the big
        # individual ones into Prelim+Final once the entries (and so the heat counts)
        # are known.
        for i, (eventid, ev_number, name, swimstyleid, distance, relaycount, gender, brackets) in enumerate(expanded):
            if self.masters_enabled and i in masters_races and i not in masters_only:
                brackets = list(brackets) + MASTERS_BRACKETS
            self.events.append(BuiltEvent(
                eventid=eventid, number=ev_number, order=ev_number, swimstyleid=swimstyleid,
                name=name, distance=distance, relaycount=relaycount, gender=gender,
                round="TIM", agegroup_ids=self._new_agegroup_set(brackets),
            ))
        # Masters-only events close the program (Masters finals of Prelims come after them).
        number = max((e.number for e in self.events), default=0) + 1
        for i in sorted(masters_only):
            (_eid, _n, name, swimstyleid, distance, relaycount, gender, _b) = expanded[i]
            self.events.append(BuiltEvent(
                eventid=self._next_final_eventid, number=number, order=number, swimstyleid=swimstyleid,
                name=name, distance=distance, relaycount=relaycount, gender=gender,
                round="TIM", agegroup_ids=self._new_agegroup_set(list(MASTERS_BRACKETS)), masters=True,
            ))
            self._next_final_eventid += 1
            number += 1

    def eligible(self, athlete: Athlete, ev: BuiltEvent) -> bool:
        """An individual event the athlete may enter: their bracket's, or for a Masters
        athlete an event with Masters groups (shared or Masters-only), never a plain
        Open one (one category per meet)."""
        if ev.gender not in ("ALL", athlete.gender):
            return False
        if athlete.masters:
            return any(b in ev.agegroup_ids for b in MASTERS_BRACKETS)
        return athlete.bracket in ev.agegroup_ids

    def assign_rounds(self, individual_pairs: list[tuple[Athlete, BuiltEvent]], lanes: int,
                      max_timed_final_heats: int = MAX_TIMED_FINAL_HEATS) -> dict[int, int]:
        """Turns an individual event into a Prelim+Final pair when its entries would
        need more than `max_timed_final_heats` heats (ceil(entries / lanes), all age
        groups together -- both apps default to COMBINEAGEGROUPS=T); otherwise it stays
        a Finale directe (TIM). Relay/pair events never split, and neither does any beach
        event: beach prelims are run on the beach, the app only handles the final (one heat,
        `maxentries` places). Entries target the
        prelim/TIM eventid, so event ids don't change -- only the FIN event and its age
        groups are allocated here. Returns {eventid: heat count} for every individual event."""
        entries_per_event: dict[int, int] = {}
        for _athlete, ev in individual_pairs:
            entries_per_event[ev.eventid] = entries_per_event.get(ev.eventid, 0) + 1
        heats: dict[int, int] = {}
        for ev in self.events:
            if ev.relaycount != 1:
                continue
            heats[ev.eventid] = -(-entries_per_event.get(ev.eventid, 0) // max(lanes, 1))
            if (self.meet_type != "BEACH" and not ev.masters and heats[ev.eventid] > max_timed_final_heats
                    and ev.final_eventid is None):
                ev.round = "PRE"
                ev.final_eventid = self._next_final_eventid
                self._next_final_eventid += 1
                open_brackets = [b for b in ev.agegroup_ids if b not in MASTERS_BRACKETS]
                ev.final_agegroup_ids = self._new_agegroup_set(open_brackets)
                if len(open_brackets) < len(ev.agegroup_ids):
                    # Masters final: a Finale directe flagged Masters, same style + gender.
                    ev.masters_final_eventid = self._next_final_eventid
                    self._next_final_eventid += 1
                    ev.masters_final_agegroup_ids = self._new_agegroup_set(list(MASTERS_BRACKETS))
        next_number = max((e.number for e in self.events), default=0) + 1
        for ev in self.events:
            if ev.masters_final_eventid is not None:
                ev.masters_final_number = next_number
                next_number += 1
        return heats

    # -- individual entries ---------------------------------------------------

    def _generate_individual_entries(self) -> list[tuple[Athlete, BuiltEvent]]:
        """Every athlete enters a random subset of the individual (relaycount=1)
        events open to their bracket -- guaranteed >=1 entry each (see module
        docstring: "for all athletes" means full athlete coverage, not that
        every athlete swims every event)."""
        individual_events = [e for e in self.events if e.relaycount == 1]
        pairs: list[tuple[Athlete, BuiltEvent]] = []
        for club in self.clubs:
            for athlete in club.athletes:
                eligible = [e for e in individual_events if self.eligible(athlete, e)]
                if not eligible:
                    continue
                k = self.rng.randint(min(3, len(eligible)), len(eligible))
                chosen = self.rng.sample(eligible, k)
                for ev in chosen:
                    pairs.append((athlete, ev))
        return pairs

    # -- relay / pair teams ---------------------------------------------------

    def _relays_for_event(self, ev: BuiltEvent, club: Club) -> list[tuple[list[Athlete], str]]:
        """Builds this club's relay teams (relaycount=4) for one event, one team
        per eligible bracket (plus one unrestricted team for SERC)."""
        teams: list[tuple[list[Athlete], str]] = []
        used: set[int] = set()

        if ev.swimstyleid == SERC_SWIMSTYLE_ID:
            pool = [a for a in club.athletes if a.athleteid not in used]
            if len(pool) >= 4:
                team = self.rng.sample(pool, 4)
                self.rng.shuffle(team)
                teams.append((team, "Open"))  # bracket unused (unrestricted), just needs a valid agegroupid
            return teams

        by_bracket_gender: dict[tuple[str, str], list[Athlete]] = {}
        for a in club.athletes:
            by_bracket_gender.setdefault((a.bracket, a.gender), []).append(a)

        for bracket in ev.agegroup_ids:  # only brackets the rulebook opens this event to
            younger = adjacent_younger(bracket)

            def pool_for(gender: str, br: str | None) -> list[Athlete]:
                if br is None:
                    return []
                return [a for a in by_bracket_gender.get((br, gender), []) if a.athleteid not in used]

            if ev.gender == "MIXED":
                team = pick_mixed_team(
                    pool_for("M", bracket), pool_for("M", younger),
                    pool_for("F", bracket), pool_for("F", younger),
                    self.rng,
                )
            else:
                g = ev.gender  # "M" or "F"
                team = pick_team(pool_for(g, bracket), pool_for(g, younger), 4, self.rng)

            if team:
                teams.append((team, bracket))
                used.update(a.athleteid for a in team)

        return teams

    def _pairs_for_event(self, ev: BuiltEvent, club: Club) -> list[tuple[list[Athlete], str]]:
        """relaycount=2 events: simple 2-person teams, same club/gender/bracket
        (no documented compliance rule for these -- see module docstring)."""
        teams: list[tuple[list[Athlete], str]] = []
        by_bracket_gender: dict[tuple[str, str], list[Athlete]] = {}
        for a in club.athletes:
            if a.bracket not in ev.agegroup_ids:  # only brackets the rulebook opens this event to
                continue
            by_bracket_gender.setdefault((a.bracket, a.gender), []).append(a)
        for (bracket, gender), pool in by_bracket_gender.items():
            shuffled = list(pool)
            self.rng.shuffle(shuffled)
            for i in range(0, len(shuffled) - 1, 2):
                teams.append((shuffled[i:i + 2], bracket))
        return teams


# ── XML construction ─────────────────────────────────────────────────────────

def build_lxf(gen: EntriesGenerator, meet_name: str, lanes: int = DEFAULT_LANES,
              individual_pairs: list[tuple[Athlete, BuiltEvent]] | None = None,
              structure_only: bool = False) -> Element:
    """`individual_pairs` lets a caller that already drew the individual entries reuse
    them (generate_team_backup.py); `structure_only` skips clubs/athletes/entries/relays.
    The Prelim/Final split is decided here, from the entries, before any event is written."""
    if individual_pairs is None:
        individual_pairs = gen._generate_individual_entries()
    gen.heats_per_event = gen.assign_rounds(individual_pairs, lanes)

    lenex = Element("LENEX", {"version": "3.0"})

    constructor = SubElement(lenex, "CONSTRUCTOR", {
        "name": "Sauvetage Sportif -- Test Data Generator",
        "registration": "Société de Sauvetage",
        "version": "1.0",
    })
    SubElement(constructor, "CONTACT", {"name": "generate_entries_lxf.py"})

    meets = SubElement(lenex, "MEETS")
    meet = SubElement(meets, "MEET", {
        "name": meet_name,
        "course": MEET_COURSE[gen.meet_type],
        "nation": "CAN",
        "state": "QC",
    })
    SubElement(meet, "AGEDATE", {"value": f"{gen.season_year}-12-31", "type": "DATE"})

    sessions = SubElement(meet, "SESSIONS")
    base_month = "02" if gen.meet_type == "POOL" else "07"
    events_per_session = 10

    def _add_session(s_idx: int) -> tuple[Element, int]:
        day = 15 + (s_idx - 1) // 2
        start_min = 8 * 60 if (s_idx % 2 == 1) else 13 * 60 + 30
        s_el = SubElement(sessions, "SESSION", {
            "number": str(s_idx),
            "name": f"Session {s_idx}",
            "daytime": f"{start_min // 60:02d}:{start_min % 60:02d}",
            "date": f"{gen.season_year}-{base_month}-{day:02d}",
            "course": MEET_COURSE[gen.meet_type],
            "lanemin": "1", "lanemax": str(lanes),  # session lanes (editor: N° de la première/dernière ligne)
        })
        return SubElement(s_el, "EVENTS"), start_min

    def append_event(events_el: Element, eventid: int, number: int, order: int, swimstyleid: int, name: str,
                      distance: int, relaycount: int, gender: str, round_: str,
                      preveventid: int, agegroup_ids: dict[str, int], masters: bool = False,
                      daytime: str | None = None) -> None:
        ev_attrs = {
            "eventid": str(eventid), "number": str(number), "order": str(order),
            "gender": gender, "round": round_, "preveventid": str(preveventid),
        }
        if daytime:
            ev_attrs["daytime"] = daytime
        if masters:
            ev_attrs["type"] = "MASTERS"
        event_el = SubElement(events_el, "EVENT", ev_attrs)
        style_attrs = {"relaycount": str(relaycount), "swimstyleid": str(swimstyleid), "name": name,
                        "stroke": "UNKNOWN"}
        if swimstyleid != SERC_SWIMSTYLE_ID:  # template omits distance only for SERC, writes "0" elsewhere
            style_attrs["distance"] = str(distance)
        SubElement(event_el, "SWIMSTYLE", style_attrs)
        agegroups_el = SubElement(event_el, "AGEGROUPS")
        for bracket, agegroup_id in agegroup_ids.items():
            lo, hi = BRACKET_RANGE[bracket]
            SubElement(agegroups_el, "AGEGROUP", {
                "agegroupid": str(agegroup_id),
                "agemin": str(lo), "agemax": str(hi),
            })

    def _next_daytime(cur: int) -> tuple[str, int]:
        m = min(cur, 23 * 60 + 50)
        return f"{m // 60:02d}:{m % 60:02d}", m + 10

    session_idx = 1
    events_el, cur_min = _add_session(session_idx)
    in_session = 0
    order_counter = 1

    def _maybe_new_session() -> None:
        nonlocal session_idx, events_el, cur_min, in_session
        if in_session >= events_per_session:
            session_idx += 1
            events_el, cur_min = _add_session(session_idx)
            in_session = 0

    for ev in gen.events:
        _maybe_new_session()
        dt, cur_min = _next_daytime(cur_min)
        append_event(events_el, ev.eventid, ev.number, order_counter, ev.swimstyleid, ev.name, ev.distance,
                     ev.relaycount, ev.gender, ev.round, -1, ev.agegroup_ids, masters=ev.masters,
                     daytime=dt)
        order_counter += 1
        in_session += 1
        if ev.final_eventid is not None:
            dt_fin, cur_min = _next_daytime(cur_min)
            append_event(events_el, ev.final_eventid, ev.number, order_counter, ev.swimstyleid,
                         ev.name, ev.distance, ev.relaycount, ev.gender, "FIN",
                         ev.eventid, ev.final_agegroup_ids, daytime=dt_fin)
            order_counter += 1
            in_session += 1
    for ev in gen.events:  # Masters finals close the program (numbers after every event)
        if ev.masters_final_eventid is not None:
            _maybe_new_session()
            dt_m, cur_min = _next_daytime(cur_min)
            append_event(events_el, ev.masters_final_eventid, ev.masters_final_number, order_counter, ev.swimstyleid,
                         ev.name, ev.distance, ev.relaycount, ev.gender, "TIM", -1,
                         ev.masters_final_agegroup_ids, masters=True, daytime=dt_m)
            order_counter += 1
            in_session += 1

    if structure_only:
        return lenex

    # -- clubs / athletes / entries / relays --
    clubs_el = SubElement(meet, "CLUBS")
    entries_by_athlete: dict[int, list[BuiltEvent]] = {}
    for athlete, ev in individual_pairs:
        entries_by_athlete.setdefault(athlete.athleteid, []).append(ev)

    relaycount4_events = [e for e in gen.events if e.relaycount == 4]
    relaycount2_events = [e for e in gen.events if e.relaycount == 2]

    for club in gen.clubs:
        club_el = SubElement(clubs_el, "CLUB", {
            "clubid": str(club.clubid), "name": club.name, "code": club.code, "nation": "CAN",
        })
        athletes_el = SubElement(club_el, "ATHLETES")
        for athlete in club.athletes:
            athlete_el = SubElement(athletes_el, "ATHLETE", {
                "athleteid": str(athlete.athleteid),
                "firstname": athlete.firstname,
                "lastname": athlete.lastname,
                "gender": athlete.gender,
                "birthdate": athlete.birthdate.isoformat(),
            })
            if athlete.masters:
                SubElement(athlete_el, "HANDICAP", {"exception": "X"})
            entries_el = SubElement(athlete_el, "ENTRIES")
            for ev in entries_by_athlete.get(athlete.athleteid, []):
                entry_attrs = {
                    "eventid": str(ev.eventid),
                    "agegroupid": str(ev.agegroup_ids[gen.entry_bracket(athlete, ev)]),
                }
                if gen.meet_type == "POOL":
                    entry_attrs["entrycourse"] = MEET_COURSE["POOL"]
                    if not athlete.no_entry_time:
                        time_ms = estimate_time_ms(
                            ev.distance,
                            athlete.skill,
                            gen.rng,
                            swimstyle_id=ev.swimstyleid,
                            gender=athlete.gender,
                            bracket=gen.entry_bracket(athlete, ev),
                        )
                        lenex_time = ms_to_lenex_time(time_ms)
                        if lenex_time:
                            entry_attrs["entrytime"] = lenex_time
                SubElement(entries_el, "ENTRY", entry_attrs)

        relays_el = SubElement(club_el, "RELAYS")
        relay_number = 1

        for ev in relaycount4_events:
            for members, bracket in gen._relays_for_event(ev, club):
                agegroup_id = ev.agegroup_ids[bracket]
                lo, hi = BRACKET_RANGE[bracket]
                relay_el = SubElement(relays_el, "RELAY", {
                    "number": str(relay_number), "gender": ev.gender,
                    "name": "/".join(m.lastname for m in members),
                    "agemin": str(lo), "agemax": str(hi),
                })
                relay_number += 1
                relay_entries_el = SubElement(relay_el, "ENTRIES")
                relay_entry_attrs = {"eventid": str(ev.eventid), "agegroupid": str(agegroup_id)}
                if gen.meet_type == "POOL":
                    relay_entry_attrs["entrycourse"] = MEET_COURSE["POOL"]
                relay_entry_el = SubElement(relay_entries_el, "ENTRY", relay_entry_attrs)
                positions_el = SubElement(relay_entry_el, "RELAYPOSITIONS")
                for pos, member in enumerate(members, start=1):
                    SubElement(positions_el, "RELAYPOSITION", {
                        "number": str(pos), "athleteid": str(member.athleteid),
                    })

        for ev in relaycount2_events:
            for members, bracket in gen._pairs_for_event(ev, club):
                agegroup_id = ev.agegroup_ids[bracket]
                lo, hi = BRACKET_RANGE[bracket]
                relay_el = SubElement(relays_el, "RELAY", {
                    "number": str(relay_number), "gender": members[0].gender,
                    "name": "/".join(m.lastname for m in members),
                    "agemin": str(lo), "agemax": str(hi),
                })
                relay_number += 1
                relay_entries_el = SubElement(relay_el, "ENTRIES")
                relay_entry_attrs = {"eventid": str(ev.eventid), "agegroupid": str(agegroup_id)}
                if gen.meet_type == "POOL":
                    relay_entry_attrs["entrycourse"] = MEET_COURSE["POOL"]
                relay_entry_el = SubElement(relay_entries_el, "ENTRY", relay_entry_attrs)
                positions_el = SubElement(relay_entry_el, "RELAYPOSITIONS")
                for pos, member in enumerate(members, start=1):
                    SubElement(positions_el, "RELAYPOSITION", {
                        "number": str(pos), "athleteid": str(member.athleteid),
                    })

    if gen.meet_type == "POOL":
        _append_synthetic_recordlists(lenex, gen)

    return lenex


# Realistic Provincial record anchors (ms) per pool swimstyleid: (male_ms, female_ms).
# Derived from the fast end (min / p10, excluding data outliers) of official results in
# team-app backup `auto-2026-12-30-075650.db` (505 has no samples and is extrapolated from 504).
POOL_RECORD_BASE_MS: dict[int, tuple[int, int]] = {
    500: (36_000, 37_000),    # 50m Obstacle Swim (11-12)
    501: (77_000, 80_000),    # 100m Obstacle Swim (13-14)
    503: (127_000, 138_000),  # 200m Obstacle Swim
    504: (34_000, 38_500),    # 50m Manikin Carry
    505: (80_000, 90_000),    # 100m Manikin Carry (extrapolated)
    506: (45_500, 44_500),    # 50m Manikin Carry (half-full)
    508: (41_000, 39_500),    # 50m Manikin Carry w/ fins (half-full)
    509: (53_500, 61_000),    # 100m Manikin Carry w/ fins
    510: (70_000, 70_000),    # 100m Manikin Carry/Tow w/ fins (half-full)
    511: (57_500, 65_500),    # 100m Manikin Tow w/ fins
    513: (40_500, 41_500),    # 50m Manikin Tow w/ fins (half-full)
    514: (96_000, 98_000),    # 100m Super Lifesaver
    515: (145_000, 160_000),  # 200m Super Lifesaver
    521: (17_500, 18_000),    # 4m Precision Throw
    522: (24_000, 23_000),    # 7m Precision Throw
    523: (16_500, 16_000),    # 10m Line Throw (pair)
    524: (12_500, 14_500),    # 12.5m Line Throw (pair)
    526: (69_000, 79_000),    # 100m Rescue Medley
    527: (110_000, 129_000),  # 4x50m Medley Relay
    528: (118_000, 138_000),  # 4x50m Obstacle Relay
    531: (94_000, 112_000),   # 4x25m Manikin Relay
}

_RECORD_BRACKET_FACTOR: dict[str, float] = {
    "Open": 1.00,
    "15-18": 1.04,
    "13-14": 1.08,
    "11-12": 1.12,
    "10-": 1.18,
}


def build_synthetic_record_lists(gen: EntriesGenerator) -> list[dict]:
    """Build deterministic 'Canadien' and 'Provincial' pool record lists.
    Canadian record is always faster than or equal to the Provincial record.
    """
    if gen.meet_type != "POOL":
        return []
    rng = random.Random(f"records-{gen.season_year}-{gen.rng.random()}")
    can_records: list[dict] = []
    prov_records: list[dict] = []
    for _, _, _, style_id, name, distance, relaycount in POOL_EVENTS:
        brackets = POOL_EVENT_BRACKETS.get(style_id, ["Open"])
        for bracket in brackets:
            lo, hi = BRACKET_RANGE[bracket]
            agemin = lo
            agemax = None if bracket == "Open" else hi
            age_factor = _RECORD_BRACKET_FACTOR.get(bracket, 1.0)
            for gender in (1, 2):  # 1=M, 2=F
                base_pair = POOL_RECORD_BASE_MS.get(style_id)
                if base_pair is not None:
                    base_ms = base_pair[0 if gender == 1 else 1]
                    prov_ms = max(6000, int(base_ms * age_factor * rng.uniform(0.98, 1.05)))
                else:
                    prov_ms = max(6000, int(max(distance * (relaycount or 1), 10) * rng.uniform(0.95, 1.15) * 1000))
                can_ms = min(prov_ms, max(5500, int(prov_ms * rng.uniform(0.92, 0.99))))
                fn = rng.choice(FIRST_NAMES_M if gender == 1 else FIRST_NAMES_F)
                ln = rng.choice(LAST_NAMES)
                fn_c = rng.choice(FIRST_NAMES_M if gender == 1 else FIRST_NAMES_F)
                ln_c = rng.choice(LAST_NAMES)
                common = {
                    "swimstyleid": style_id,
                    "distance": distance,
                    "relaycount": relaycount,
                    "gender": gender,
                    "agemin": agemin,
                    "agemax": agemax,
                    "agegroup_name": bracket,
                }
                prov_records.append({
                    **common,
                    "swimtime": prov_ms,
                    "firstname": fn,
                    "lastname": ln,
                    "clubcode": "QC",
                    "meetcity": "Montréal",
                    "meetdate": f"{gen.season_year - 1}-03-15",
                })
                can_records.append({
                    **common,
                    "swimtime": can_ms,
                    "firstname": fn_c,
                    "lastname": ln_c,
                    "clubcode": "CAN",
                    "meetcity": "Toronto",
                    "meetdate": f"{gen.season_year - 1}-05-20",
                })
    return [
        {"name": "Canadien", "code": "CAN", "lenexcode": "NR", "course": 3, "updatemode": 1, "records": can_records},
        {"name": "Provincial", "code": "QC", "lenexcode": "CR", "course": 3, "updatemode": 1, "records": prov_records},
    ]


def _append_synthetic_recordlists(lenex: Element, gen: EntriesGenerator) -> None:
    lists = build_synthetic_record_lists(gen)
    if not lists:
        return
    rls_el = SubElement(lenex, "RECORDLISTS")
    for rl in lists:
        grouped: dict[tuple, list[dict]] = {}
        for r in rl["records"]:
            grouped.setdefault((r["gender"], r["agemin"], r["agemax"], r["agegroup_name"]), []).append(r)
        for (gender, agemin, agemax, ag_name), recs in grouped.items():
            rl_el = SubElement(rls_el, "RECORDLIST", {
                "name": rl["name"],
                "code": rl["code"],
                "type": rl["lenexcode"],
                "course": MEET_COURSE["POOL"],
                "gender": "M" if gender == 1 else "F",
                "updatemode": str(rl["updatemode"]),
            })
            if agemin is not None or agemax is not None:
                ag_attrs = {}
                if agemin is not None:
                    ag_attrs["agemin"] = str(agemin)
                if agemax is not None:
                    ag_attrs["agemax"] = str(agemax)
                if ag_name:
                    ag_attrs["name"] = ag_name
                SubElement(rl_el, "AGEGROUP", ag_attrs)
            recs_el = SubElement(rl_el, "RECORDS")
            for r in recs:
                rec_el = SubElement(recs_el, "RECORD", {
                    "swimtime": ms_to_lenex_time(r["swimtime"]) or "00:01:00.00",
                    "status": "APPROVED",
                })
                SubElement(rec_el, "SWIMSTYLE", {
                    "swimstyleid": str(r["swimstyleid"]),
                    "distance": str(r["distance"]),
                    "relaycount": str(r["relaycount"]),
                    "stroke": "FREE",
                })
                if r["relaycount"] > 1:
                    rel_el = SubElement(rec_el, "RELAY", {"name": r["lastname"]})
                    SubElement(rel_el, "CLUB", {"code": r["clubcode"], "nation": "CAN"})
                else:
                    ath_el = SubElement(rec_el, "ATHLETE", {
                        "firstname": r["firstname"],
                        "lastname": r["lastname"],
                        "gender": "M" if gender == 1 else "F",
                    })
                    SubElement(ath_el, "CLUB", {"code": r["clubcode"], "nation": "CAN"})
                SubElement(rec_el, "MEETINFO", {"city": r["meetcity"], "date": r["meetdate"]})


def round_summary(gen: EntriesGenerator) -> str:
    """One-line-per-split description of the Prelim+Final decision (needs build_lxf to have run)."""
    heats = getattr(gen, "heats_per_event", {})
    total = len(gen.events)
    if gen.meet_type == "BEACH":
        return (f"  {total} beach events (all Finale directe: beach prelims are run on the beach, "
                f"the app only enters the final)")
    split = [e for e in gen.events if e.final_eventid is not None]
    lines = [f"  {total} {gen.meet_type.lower()} events ({len(split)} split into Prelim+Final "
             f"[> {MAX_TIMED_FINAL_HEATS} heats], {total - len(split)} Finale directe)"]
    for e in split:
        extra = f" + Masters final #{e.masters_final_number}" if e.masters_final_eventid is not None else ""
        lines.append(f"    #{e.number} {e.name} ({e.gender}): {heats.get(e.eventid, '?')} heats{extra}")
    masters = sum(1 for c in gen.clubs for a in c.athletes if a.masters)
    if masters:
        only = [e for e in gen.events if e.masters]
        lines.append(f"  {masters} Masters athletes (X): Masters age groups in the shared events, "
                     f"{len(only)} Masters-only events entered directly "
                     f"({', '.join(f'#{e.number}' for e in only)})")
    return "\n".join(lines)


def write_lxf(root: Element, output_path: Path) -> None:
    xml_bytes = b'<?xml version="1.0" encoding="UTF-8"?>\n' + tostring(root, encoding="UTF-8")
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("entries.lef", xml_bytes)


# ── CLI ──────────────────────────────────────────────────────────────────────

def main() -> None:
    parser = argparse.ArgumentParser(description="Generate a synthetic LENEX entries file.")
    parser.add_argument("--clubs", type=int, required=True, help="Number of clubs to generate")
    parser.add_argument("--athletes", type=int, required=True, help="Total number of athletes")
    parser.add_argument("--type", choices=["pool", "beach"], required=True, help="Meet type")
    parser.add_argument("--output", type=Path, required=True, help="Output .lxf path")
    parser.add_argument("--seed", type=int, default=None, help="Random seed (reproducible output)")
    parser.add_argument("--season-year", type=int, default=date.today().year,
                        help="Season reference year (AGEDATE=<year>-12-31); default: current year")
    parser.add_argument("--lanes", type=int, default=DEFAULT_LANES,
                        help=f"Lanes per heat, used to count heats for the Prelim+Final rule "
                             f"(> {MAX_TIMED_FINAL_HEATS} heats); default {DEFAULT_LANES}")
    parser.add_argument("--masters", type=float, default=0.0, metavar="PCT",
                        help="%% of the Open athletes entered as Masters (pool only; adds the "
                             "Masters age groups and finals; default 0 = none)")
    args = parser.parse_args()

    if args.clubs < 1:
        parser.error("--clubs must be >= 1")
    if args.athletes < args.clubs:
        parser.error("--athletes must be >= --clubs")
    if args.lanes < 1:
        parser.error("--lanes must be >= 1")

    rng = random.Random(args.seed)
    meet_type = args.type.upper()

    if not 0 <= args.masters <= 100:
        parser.error("--masters must be between 0 and 100")
    gen = EntriesGenerator(meet_type, args.clubs, args.athletes, args.season_year, rng,
                           masters_share=args.masters / 100)
    meet_name = f"Meet de test généré ({args.clubs} clubs / {args.athletes} athlètes)"
    root = build_lxf(gen, meet_name, lanes=args.lanes)
    write_lxf(root, args.output)

    print(f"Wrote {args.output}")
    print(f"  {len(gen.clubs)} clubs, {sum(len(c.athletes) for c in gen.clubs)} athletes")
    print(round_summary(gen))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
