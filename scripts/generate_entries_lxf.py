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
    Open — see config/age-group-rules.json / ageGroupRules.ts). "Masters" is
    not an age bracket but an adult's choice (masters skill): with
    --masters PCT, that share of the Open athletes become Masters swimmers
    (see "Masters" below).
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
  - Masters (--masters PCT, default 0): PCT % of the Open athletes are Masters
    swimmers -- born 25 to 75 years before Dec 31 of the season (Masters
    category = 25+, age_codes.py), flagged <HANDICAP exception="X"/>. The meet
    is then a Masters meet (MEET masters="T") with one Masters event
    (<EVENT type="MASTERS">, always a Finale directe, M and F) per individual
    style open to Open, age groups 25-29 ... 95-99 as in Splash. Each Masters
    athlete keeps their Open entries (they swim the Open prelim) and is also
    entered in some Masters events, in the 5-year group of their age. No
    Masters relays.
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

# Masters 5-year age groups of a Masters event (Splash: 25-29 ... 95-99). Masters
# category = 25 and older (team-app age_codes.py, ("Masters" -> (25, None))).
MASTERS_MIN_AGE = 25
MASTERS_MAX_GENERATED_AGE = 75
MASTERS_GROUPS: dict[str, tuple[int, int]] = {
    f"{lo}-{lo + 4}": (lo, lo + 4) for lo in range(MASTERS_MIN_AGE, 100, 5)
}


def group_range(label: str) -> tuple[int, int]:
    """(agemin, agemax) of a regular bracket or a Masters 5-year group."""
    return BRACKET_RANGE[label] if label in BRACKET_RANGE else MASTERS_GROUPS[label]


def masters_group_for_age(age: int) -> str | None:
    for label, (lo, hi) in MASTERS_GROUPS.items():
        if lo <= age <= hi:
            return label
    return None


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


def masters_birthdate(season_year: int, rng: random.Random) -> date:
    """A Masters swimmer: 25 to 75 on Dec 31 of the season (age rule above), more of them
    in their late 20s-40s than older, so every 5-year group up to 70-74 gets someone."""
    target_age = min(MASTERS_MAX_GENERATED_AGE,
                     int(rng.triangular(MASTERS_MIN_AGE, MASTERS_MAX_GENERATED_AGE + 1, 32)))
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
# Masters events (one per gender per individual Open style) -- clear of the split range.
MASTERS_EVENTID_BASE = {"POOL": 1800, "BEACH": 6800}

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
    masters: bool = False  # Masters swimmer: <HANDICAP exception="X"/>, team-app handicapex='X'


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
    agegroup_ids: dict[str, int]  # bracket (Masters event: 5-year group "25-29") -> agegroupid
    final_eventid: int | None = None
    final_agegroup_ids: dict[str, int] | None = None
    masters: bool = False  # <EVENT type="MASTERS">, swimevent.masters='T'


# ── Time estimation ──────────────────────────────────────────────────────────

def estimate_time_ms(distance: int, skill: float, rng: random.Random) -> int:
    pace = rng.uniform(1.3, 2.3)  # loose seconds-per-distance-unit approximation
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
                 roster: list[Club] | None = None, turnover: float = 0.0, masters_share: float = 0.0):
        """`roster` (optional): clubs + athletes to use instead of random ones (num_clubs /
        num_athletes are then ignored). Each athlete's bracket is recomputed for `season_year`
        (they age), and `turnover` (0..1) is the share replaced by new random athletes.
        `masters_share` (0..1): share of the Open athletes made Masters swimmers (birthdate
        25-75 years back, flag X); Masters events are added when there is any."""
        self.meet_type = meet_type
        self.masters_share = masters_share
        # Own RNG, seeded from the main one's state without drawing from it: the clubs,
        # athletes and entries are the same with or without --masters.
        self.masters_rng = (random.Random(f"masters-{rng.getstate()[1][:8]}")
                            if masters_share > 0 else None)
        self.include_serc_event = include_serc_event and meet_type == "POOL"
        self.season_year = season_year
        self.rng = rng
        self.clubs: list[Club] = []
        self._next_athlete_id = 1
        self._next_agegroup_id = AGEGROUP_ID_BASE[meet_type]
        self._next_final_eventid = FINAL_EVENTID_BASE[meet_type]
        self.events: list[BuiltEvent] = []
        if roster is not None:
            self._use_roster(roster, turnover)
        else:
            self._build_clubs(num_clubs)
            self._build_athletes(num_athletes)
        self._build_events()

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
        # Masters drawn on their own RNG (after the regular draws) so the rest of the data
        # is the same with or without --masters.
        if bracket == "Open" and self.masters_rng and self.masters_rng.random() < self.masters_share:
            athlete.masters = True
            athlete.birthdate = masters_birthdate(self.season_year, self.masters_rng)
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
                # Masters: kept from the backup (handicapex X), or drawn per athlete identity
                # among those old enough, so the choice is stable from one meet to the next.
                old_enough = (a.bracket == "Open"
                              and age_as_of(a.birthdate, date(self.season_year, 12, 31)) >= MASTERS_MIN_AGE)
                ident_m = random.Random(f"masters-{a.license or a.athleteid}-{a.lastname}-{a.firstname}")
                a.masters = old_enough and (a.masters or ident_m.random() < self.masters_share)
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

        # Every event starts as a Finale directe (TIM); assign_rounds() turns the big
        # individual ones into Prelim+Final once the entries (and so the heat counts)
        # are known.
        for (eventid, ev_number, name, swimstyleid, distance, relaycount, gender, brackets) in expanded:
            self.events.append(BuiltEvent(
                eventid=eventid, number=ev_number, order=ev_number, swimstyleid=swimstyleid,
                name=name, distance=distance, relaycount=relaycount, gender=gender,
                round="TIM", agegroup_ids=self._new_agegroup_set(brackets),
            ))

        # Masters meet: one Masters Timed Final per gender for every individual style open
        # to Open, after the regular events, with Splash's 5-year groups (masters skill:
        # never a Prelim/Final, never linked by preveventid).
        if self.has_masters:
            masters_eventid = MASTERS_EVENTID_BASE[self.meet_type]
            for (_eventid, _number, _order, swimstyleid, name, distance, relaycount) in catalog:
                if relaycount != 1 or "Open" not in event_brackets[swimstyleid]:
                    continue
                for g in ("M", "F"):
                    self.events.append(BuiltEvent(
                        eventid=masters_eventid, number=number, order=number, swimstyleid=swimstyleid,
                        name=name, distance=distance, relaycount=1, gender=g, round="TIM",
                        agegroup_ids=self._new_agegroup_set(list(MASTERS_GROUPS)), masters=True,
                    ))
                    masters_eventid += 1
                    number += 1

    @property
    def has_masters(self) -> bool:
        """A Masters meet: asked for (--masters) or a carried-over roster has Masters swimmers."""
        return self.masters_share > 0 or any(a.masters for c in self.clubs for a in c.athletes)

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
            if ev.relaycount != 1 or ev.masters:  # Masters events: always a Finale directe
                continue
            heats[ev.eventid] = -(-entries_per_event.get(ev.eventid, 0) // max(lanes, 1))
            if self.meet_type != "BEACH" and heats[ev.eventid] > max_timed_final_heats and ev.final_eventid is None:
                ev.round = "PRE"
                ev.final_eventid = self._next_final_eventid
                self._next_final_eventid += 1
                ev.final_agegroup_ids = self._new_agegroup_set(list(ev.agegroup_ids))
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
                eligible = [
                    e for e in individual_events
                    if athlete.bracket in e.agegroup_ids and (e.gender == "ALL" or e.gender == athlete.gender)
                ]
                if not eligible:
                    continue
                k = self.rng.randint(min(3, len(eligible)), len(eligible))
                chosen = self.rng.sample(eligible, k)
                for ev in chosen:
                    pairs.append((athlete, ev))
        return pairs

    def _generate_masters_entries(self, rng: random.Random | None = None) -> list[tuple[Athlete, BuiltEvent, str]]:
        """(athlete, Masters event, 5-year group) for every Masters swimmer: a random subset
        (>= 1) of the Masters events of their gender, in the group of their age on Dec 31.
        Their Open entries (_generate_individual_entries) stay: they also swim the Open
        prelim (masters skill, Splash transfer)."""
        rng = rng or self.rng
        masters_events = [e for e in self.events if e.masters]
        ref = date(self.season_year, 12, 31)
        out: list[tuple[Athlete, BuiltEvent, str]] = []
        for club in self.clubs:
            for athlete in club.athletes:
                if not athlete.masters:
                    continue
                group = masters_group_for_age(age_as_of(athlete.birthdate, ref))
                eligible = [e for e in masters_events if e.gender == athlete.gender]
                if group is None or not eligible:
                    continue
                k = rng.randint(1, min(3, len(eligible)))
                out.extend((athlete, ev, group) for ev in rng.sample(eligible, k))
        return out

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
    meet_attrs = {
        "name": meet_name,
        "course": MEET_COURSE[gen.meet_type],
        "nation": "CAN",
        "state": "QC",
    }
    if gen.has_masters:
        meet_attrs["masters"] = "T"
    meet = SubElement(meets, "MEET", meet_attrs)
    SubElement(meet, "AGEDATE", {"value": f"{gen.season_year}-12-31", "type": "DATE"})

    sessions = SubElement(meet, "SESSIONS")
    session = SubElement(sessions, "SESSION", {
        "number": "1", "name": "Styles", "daytime": "08:00",
        "date": f"{gen.season_year}-{'02' if gen.meet_type == 'POOL' else '07'}-15",
        "course": MEET_COURSE[gen.meet_type],
        "lanemin": "1", "lanemax": str(lanes),  # session lanes (editor: N° de la première/dernière ligne)
    })
    events_el = SubElement(session, "EVENTS")

    def append_event(eventid: int, number: int, order: int, swimstyleid: int, name: str,
                      distance: int, relaycount: int, gender: str, round_: str,
                      preveventid: int, agegroup_ids: dict[str, int], masters: bool = False) -> None:
        event_attrs = {
            "eventid": str(eventid), "number": str(number), "order": str(order),
            "gender": gender, "round": round_, "preveventid": str(preveventid),
        }
        if masters:
            event_attrs["type"] = "MASTERS"
        event_el = SubElement(events_el, "EVENT", event_attrs)
        style_attrs = {"relaycount": str(relaycount), "swimstyleid": str(swimstyleid), "name": name,
                        "stroke": "UNKNOWN"}
        if swimstyleid != SERC_SWIMSTYLE_ID:  # template omits distance only for SERC, writes "0" elsewhere
            style_attrs["distance"] = str(distance)
        SubElement(event_el, "SWIMSTYLE", style_attrs)
        agegroups_el = SubElement(event_el, "AGEGROUPS")
        for bracket, agegroup_id in agegroup_ids.items():
            lo, hi = group_range(bracket)
            SubElement(agegroups_el, "AGEGROUP", {
                "agegroupid": str(agegroup_id),
                "agemin": str(lo), "agemax": str(hi),
            })

    order_counter = 1
    for ev in gen.events:
        append_event(ev.eventid, ev.number, order_counter, ev.swimstyleid, ev.name, ev.distance,
                     ev.relaycount, ev.gender, ev.round, -1, ev.agegroup_ids, ev.masters)
        order_counter += 1
        if ev.final_eventid is not None:
            append_event(ev.final_eventid, ev.number, order_counter, ev.swimstyleid,
                         ev.name, ev.distance, ev.relaycount, ev.gender, "FIN",
                         ev.eventid, ev.final_agegroup_ids)
            order_counter += 1

    if structure_only:
        return lenex

    # -- clubs / athletes / entries / relays --
    clubs_el = SubElement(meet, "CLUBS")
    entries_by_athlete: dict[int, list[tuple[BuiltEvent, str]]] = {}
    for athlete, ev in individual_pairs:
        entries_by_athlete.setdefault(athlete.athleteid, []).append((ev, athlete.bracket))
    for athlete, ev, group in gen._generate_masters_entries():
        entries_by_athlete.setdefault(athlete.athleteid, []).append((ev, group))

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
            if athlete.masters:  # same place as team-app's export.py
                SubElement(athlete_el, "HANDICAP", {"exception": "X"})
            entries_el = SubElement(athlete_el, "ENTRIES")
            for ev, group in entries_by_athlete.get(athlete.athleteid, []):
                entry_attrs = {
                    "eventid": str(ev.eventid),
                    "agegroupid": str(ev.agegroup_ids[group]),
                }
                if gen.meet_type == "POOL":
                    entry_attrs["entrycourse"] = MEET_COURSE["POOL"]
                    if not athlete.no_entry_time:
                        time_ms = estimate_time_ms(ev.distance, athlete.skill, gen.rng)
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

    return lenex


def round_summary(gen: EntriesGenerator) -> str:
    """One-line-per-split description of the Prelim+Final decision (needs build_lxf to have run)."""
    heats = getattr(gen, "heats_per_event", {})
    total = len(gen.events)
    if gen.meet_type == "BEACH":
        n_masters = sum(1 for e in gen.events if e.masters)
        return (f"  {total} beach events{f' ({n_masters} Masters)' if n_masters else ''} (all Finale "
                f"directe: beach prelims are run on the beach, the app only enters the final)")
    split = [e for e in gen.events if e.final_eventid is not None]
    n_masters = sum(1 for e in gen.events if e.masters)
    masters_note = f", {n_masters} of them Masters" if n_masters else ""
    lines = [f"  {total} {gen.meet_type.lower()} events ({len(split)} split into Prelim+Final "
             f"[> {MAX_TIMED_FINAL_HEATS} heats], {total - len(split)} Finale directe{masters_note})"]
    for e in split:
        lines.append(f"    #{e.number} {e.name} ({e.gender}): {heats.get(e.eventid, '?')} heats")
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
                        help="%% of the Open athletes made Masters swimmers (age 25-75, HANDICAP X), "
                             "with Masters events added; default 0")
    args = parser.parse_args()

    if args.clubs < 1:
        parser.error("--clubs must be >= 1")
    if args.athletes < args.clubs:
        parser.error("--athletes must be >= --clubs")
    if args.lanes < 1:
        parser.error("--lanes must be >= 1")
    if not 0 <= args.masters <= 100:
        parser.error("--masters must be between 0 and 100")

    rng = random.Random(args.seed)
    meet_type = args.type.upper()

    gen = EntriesGenerator(meet_type, args.clubs, args.athletes, args.season_year, rng,
                           masters_share=args.masters / 100)
    meet_name = f"Meet de test généré ({args.clubs} clubs / {args.athletes} athlètes)"
    root = build_lxf(gen, meet_name, lanes=args.lanes)
    write_lxf(root, args.output)

    print(f"Wrote {args.output}")
    n_masters = sum(1 for c in gen.clubs for a in c.athletes if a.masters)
    print(f"  {len(gen.clubs)} clubs, {sum(len(c.athletes) for c in gen.clubs)} athletes"
          + (f" ({n_masters} Masters)" if n_masters else ""))
    print(round_summary(gen))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
