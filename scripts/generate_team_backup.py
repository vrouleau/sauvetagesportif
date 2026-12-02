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
generate_team_backup.py -- Generate a synthetic SauvetageTeam (team-app) SQLite
backup: random meet structure, bulk clubs + athletes, individual registrations,
relay teams and (optionally) SERC data. Restore it with Admin -> Restore DB
(POST /api/admin/restore-db); it is the single source of test data -- meet-app gets
its copy through the round trip (Organizer -> Telecharger LXF -> File -> Importer LENEX).

Reuses scripts/generate_entries_lxf.py (structure, athletes, entry and relay drawing,
relay composition per docs/RELAY_TEAM_RULES.md) and the team-app backend itself
(events._load_from_parsed, meet_config, models), so the database has the real shape.

Usage (from the repo root, or via npm):
    npm run gen:team-backup -- --clubs 8 --athletes 150 --type pool --output team.db
    npm run gen:team-backup -- --clubs 8 --athletes 150 --type pool --allow-upcat off --serc scored --output team.db
    python scripts/generate_team_backup.py --clubs 6 --athletes 80 --type beach --seed 42 --output beach.db

Options:
  --allow-upcat on|off   "Permettre le surclassement" (MEETVALUES ALLOWUPCATEGORY, rulebook
                         1.4). on (default): ~20 % of the athletes who may be up-categorized
                         (age rules: age_group_rules.up_category_for) are entered one category
                         up -- all their individual entries, a single category per athlete, as
                         the app enforces. off: every entry is in the athlete's own category.
                         Up-categorized athletes are not drawn into relay teams (the app counts
                         relay members by real category and forbids them on their own
                         lower-category relay); some are swapped in afterwards, as swim-up
                         members of a relay of the category they are entered in.
  --serc none|setup|scored   none (default): no SERC teams. setup: SERC relay teams (pool only),
                         config and draw orders. scored: setup + judges' scores + a few
                         disqualifications.
  --from-backup FILE.db  Take the clubs and athletes (ids, names, birthdates, licenses, club
                         PINs/emails) from an existing team-app backup instead of drawing
                         them; --clubs / --athletes are then not allowed. Athletes age with
                         --season-year (their category is recomputed); skill and the
                         "no entry time" flag stay the same per athlete from one meet to the next.
  --turnover PCT         Share (0-100, default 0) of the athletes who leave a carried-over
                         roster; each is replaced in the same club by a new, mostly young one.
  --meets N              Simulate N successive meets: meet 1 is built from --from-backup (or
                         from scratch), meet k+1 from meet k's clubs and athletes, one season
                         later (--season-year + k), --turnover applied between meets.
                         Writes <output stem>-1.db ... -N.db (restore the last one for the
                         "current" state). Entries, relays and SERC are redrawn for every
                         meet; results / best times are not carried over.
  --lanes N              Lanes per heat; an individual event needing more than 6 heats
                         (ceil(entries / lanes)) is a Prelim -> Final, else a Finale directe.
  --masters PCT          Share (0-100, default 0) of the Open athletes who are Masters swimmers
                         (masters skill): born 25-75 years before Dec 31 of the season, member
                         handicapex 'X'. The meet becomes a Masters meet (meet_masters 'T') with
                         one Masters Finale directe (swimevent.masters 'T', 5-year groups
                         25-29 ... 95-99) per gender and individual Open style. Each Masters
                         athlete keeps their Open entries and gets 1-3 registrations in the
                         Masters category (age group = their 5-year group). With --from-backup /
                         --meets, an athlete flagged X in the backup stays a Masters swimmer.
"""

from __future__ import annotations

import argparse
import random
import shutil
import sqlite3
import sys
import tempfile
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
BACKEND_DIR = REPO_ROOT / "packages" / "team-app" / "backend"
for _p in (str(SCRIPTS_DIR), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from sqlalchemy import create_engine, event, text
    from sqlalchemy.orm import sessionmaker

    import generate_entries_lxf as gel
    from app.models import Base, AgeGroup, SwimEvent, SwimResult, LENEX_GENDER, ROUND_FIN
    from app import models_team, models_live, models_serc  # noqa: F401 -- register every table
    from app.models_team import Member, Meet, Relay, RelayPos, TeamClub
    from app.models_serc import SercDisqualification, SercDrawOrder, SercScore
    from app.age_codes import age_code_to_range, age_group_code
    from app.age_group_rules import (
        allowed_age_codes, natural_age_code, resolve_matching_age, up_category_for,
    )
    from app.events import _load_from_parsed
    from app.meet_parser import parse_meet_lxf
    from app.meet_config import (
        _set_config, _set_meet_config, _set_meet_type, _set_meet_course, _set_closure_date,
        _set_organizer_club_id, _update_meetvalue, set_default_age_date, read_meetvalues,
        ALLOW_UP_CATEGORY_KEY,
    )
    from app.routers import serc as serc_router
except ImportError as exc:  # pragma: no cover - environment hint
    raise SystemExit(
        f"Missing dependency ({exc}). Install the team-app backend requirements:\n"
        f"  pip install -r {BACKEND_DIR / 'requirements.txt'}"
    )

UP_SHARE = 0.20          # share of up-categorizable athletes actually entered one category up
SERC_STYLE_ID = gel.SERC_SWIMSTYLE_ID


# ── Entries ──────────────────────────────────────────────────────────────────

@dataclass
class EntryPlan:
    pairs: list                                   # [(Athlete, BuiltEvent)]
    entry_bracket: dict[int, str]                 # athleteid -> bracket the entries are swum in
    up_athletes: set[int] = field(default_factory=set)
    masters: list = field(default_factory=list)   # [(Athlete, Masters BuiltEvent, 5-year group)]


def plan_entries(gen, allow_up: bool, up_rng: random.Random, up_share: float = UP_SHARE) -> EntryPlan:
    """The generator's individual entries, with some athletes moved one category up
    when up-categorization is allowed. Selection and re-picking use their own RNG so
    the same seed gives the same base data with the option on or off."""
    pairs = gen._generate_individual_entries()
    entry_bracket = {a.athleteid: a.bracket for club in gen.clubs for a in club.athletes}
    up_athletes: set[int] = set()
    if not allow_up:
        return EntryPlan(pairs, entry_bracket, up_athletes)

    individual_events = [e for e in gen.events if e.relaycount == 1]
    new_pairs = []
    for club in gen.clubs:
        for a in club.athletes:
            age = resolve_matching_age(a.birthdate, gen.meet_type, gen.season_year)
            up_code = up_category_for(age)
            if up_code is None or up_rng.random() >= up_share:
                continue
            eligible = [e for e in individual_events
                        if up_code in e.agegroup_ids and (e.gender == "ALL" or e.gender == a.gender)]
            if not eligible:
                continue
            up_athletes.add(a.athleteid)
            entry_bracket[a.athleteid] = up_code
            k = up_rng.randint(min(3, len(eligible)), len(eligible))
            new_pairs.extend((a, e) for e in up_rng.sample(eligible, k))
    kept = [p for p in pairs if p[0].athleteid not in up_athletes]
    return EntryPlan(kept + new_pairs, entry_bracket, up_athletes)


# ── Roster from an existing backup ───────────────────────────────────────────

def load_roster(path: Path) -> list:
    """Clubs + athletes of a team-app backup (read-only) as generate_entries_lxf Club/Athlete
    objects, keeping ids, licenses, club PINs and emails. Only active members of clubs that
    have some are kept; bracket and skill are filled in by the generator for its season."""
    if not path.exists():
        raise SystemExit(f"--from-backup: {path} not found")
    con = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        clubs = {}
        for cid, name, code, pin, email in con.execute(
                "SELECT clubsid, name, code, pin, email FROM clubs ORDER BY clubsid"):
            clubs[cid] = gel.Club(clubid=cid, name=name or f"Club {cid}", code=code or f"C{cid}",
                                  pin=pin, email=email)
        for mid, last, first, bd, gender, lic, cid, active, hcex in con.execute(
                "SELECT membersid, lastname, firstname, birthdate, gender, license, clubsid, active, "
                "handicapex FROM members ORDER BY membersid"):
            if cid not in clubs or active == "F" or not bd or gender not in (1, 2):
                continue
            clubs[cid].athletes.append(gel.Athlete(
                athleteid=mid, clubid=cid, firstname=first or "", lastname=last or "",
                gender="M" if gender == 1 else "F", birthdate=date.fromisoformat(str(bd)[:10]),
                bracket="Open", skill=1.0, license=lic, masters=(hcex == "X")))
    except sqlite3.DatabaseError as exc:
        raise SystemExit(f"--from-backup: {path} is not a team-app backup ({exc})")
    finally:
        con.close()
    roster = [c for c in clubs.values() if c.athletes]
    if not roster:
        raise SystemExit(f"--from-backup: {path} has no club with athletes")
    return roster


# ── Database ─────────────────────────────────────────────────────────────────

def _make_engine(path: Path):
    engine = create_engine(f"sqlite:///{path}")

    @event.listens_for(engine, "connect")
    def _pragma(dbapi_conn, _record):  # same enforcement as the app's engine
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    return engine


def init_meet(db, meet, meetsid: int, meet_type: str, season_year: int, meet_name: str,
              allow_up: bool, organizer_club_id: int) -> None:
    """Meet-scoped config of a fresh meet -- what routers/api.py::_init_meet_from_template
    does, without importing the whole FastAPI app."""
    for key, val in [("meet_filename", "generated.lxf"),
                     ("meet_uploaded_at", datetime.now(timezone.utc).replace(tzinfo=None).isoformat()),
                     ("meet_name", meet_name),
                     ("meet_masters", "T" if meet.masters else "F"),
                     ("meet_currency", "CAD"),
                     ("meet_fees_json", "{}")]:
        _set_meet_config(db, meetsid, key, val)
    _set_meet_type(db, meet_type, meetsid=meetsid)
    set_default_age_date(db, meetsid, season_year)          # age_base_date + MEETVALUES AGEDATE
    for key, val in (meet.meetvalues or {}).items():
        if key != "DEADLINE":
            _update_meetvalue(db, key, val, meetsid=meetsid)
    _update_meetvalue(db, "NAME", f"S;{meet_name}", meetsid=meetsid)
    _set_meet_course(db, meetsid, meet.course)
    _update_meetvalue(db, "COMBINEAGEGROUPS", "B;T", meetsid=meetsid)
    _update_meetvalue(db, "MINPERHEAT", "I;3", meetsid=meetsid)
    _update_meetvalue(db, "SEEDMETHOD", "I;1", meetsid=meetsid)  # Pyramide (rapides en dernière série)
    _set_closure_date(db, "", meetsid=meetsid)
    _update_meetvalue(db, "DEADLINE", "D;", meetsid=meetsid)
    _update_meetvalue(db, ALLOW_UP_CATEGORY_KEY, "B;T" if allow_up else "B;F", meetsid=meetsid)
    _set_organizer_club_id(db, organizer_club_id, meetsid=meetsid)


def add_clubs_and_members(db, gen, rng: random.Random) -> None:
    pins: set[str] = set()
    pins.update(c.pin for c in gen.clubs if c.pin)
    for club in gen.clubs:
        pin = club.pin
        if not pin:
            pin = f"{rng.randint(100000, 999999)}"
            while pin in pins:
                pin = f"{rng.randint(100000, 999999)}"
            pins.add(pin)
        db.add(TeamClub(
            clubsid=club.clubid, name=club.name, shortname=club.code, code=club.code,
            nation="CAN", nameen=club.name, shortnameen=club.code, teamnumb=0,
            pin=pin, email=club.email or f"{club.code.lower()}@example.com",
        ))
    db.flush()
    for club in gen.clubs:
        for a in club.athletes:
            db.add(Member(
                membersid=a.athleteid, lastname=a.lastname, firstname=a.firstname,
                birthdate=datetime(a.birthdate.year, a.birthdate.month, a.birthdate.day),
                gender=1 if a.gender == "M" else 2, nation="CAN",
                license=a.license or f"{club.code}{a.athleteid:05d}", clubsid=club.clubid, active="T",
                handicapex="X" if a.masters else None,   # what _update_exception derives
            ))
    db.flush()


def add_individual_entries(db, gen, meetsid: int, plan: EntryPlan,
                           masters_rng: random.Random | None = None) -> int:
    """Individual registrations; Masters ones draw their entry times from `masters_rng` so the
    rest of the data does not depend on --masters."""
    pool = gen.meet_type == "POOL"
    for athlete, ev in plan.pairs:
        bracket = plan.entry_bracket[athlete.athleteid]
        entrytime = None
        if pool and not athlete.no_entry_time:
            entrytime = gel.estimate_time_ms(ev.distance, athlete.skill, gen.rng)
        db.add(SwimResult(
            meetsid=meetsid, athleteid=athlete.athleteid, swimeventid=ev.eventid,
            agegroupid=ev.agegroup_ids[bracket], age_code=bracket,
            entrytime=entrytime, entrycourse=3 if pool else None,
        ))
    for athlete, ev, group in plan.masters:
        entrytime = None
        if pool and not athlete.no_entry_time:
            entrytime = gel.estimate_time_ms(ev.distance, athlete.skill, masters_rng or gen.rng)
        db.add(SwimResult(
            meetsid=meetsid, athleteid=athlete.athleteid, swimeventid=ev.eventid,
            agegroupid=ev.agegroup_ids[group], age_code="Masters",
            entrytime=entrytime, entrycourse=3 if pool else None,
        ))
    db.flush()
    return len(plan.pairs) + len(plan.masters)


def swap_in_up_categorized(members: list, bracket: str, up_pool: list, entry_bracket: dict[int, str],
                           used: set[int]) -> list:
    """Puts one up-categorized athlete on a relay team of `bracket`, where the rules allow it:
    entered in `bracket` (so the relay's own category) and really one category below
    (adjacent younger, §3.2 swim-up), taking the place of a same-gender member: a swim-up one,
    or a native one as long as >= 2 real `bracket` members remain. The gender split is
    untouched. `used` = up-categorized athletes already on a team of this event. Returns
    the (possibly unchanged) member list."""
    younger = gel.adjacent_younger(bracket)
    if younger is None:
        return members
    native = sum(1 for m in members if m.bracket == bracket)
    for i, m in enumerate(members):
        # a swim-up member, or a native one while the team keeps >= 2 real members of `bracket`
        if m.bracket != younger and not (m.bracket == bracket and native > gel.REQUIRED_NATIVE_COUNT):
            continue
        for cand in up_pool:
            if (cand.athleteid not in used and cand.gender == m.gender and cand.bracket == younger
                    and entry_bracket.get(cand.athleteid) == bracket):
                used.add(cand.athleteid)
                return members[:i] + [cand] + members[i + 1:]
    return members


def add_relays(db, gen, meetsid: int, plan: EntryPlan, with_serc: bool) -> int:
    """Relay + RelayPos rows the way create_relay_team / set_relay_team_member write them.
    Up-categorized athletes are not drawn into teams (the app counts relay members by real
    category and forbids them on their own, lower-category relay); instead a few are swapped
    into a team of the category they are entered in, as a swim-up member."""
    up_athletes = plan.up_athletes
    team_numbers: dict[tuple, int] = {}
    count = 0

    def add(ev, club, members, bracket):
        nonlocal count
        lo, hi = age_code_to_range(bracket)
        minage, maxage = lo or 0, hi or 0
        key = (club.clubid, ev.swimstyleid, minage, maxage)
        team_numbers[key] = team_numbers.get(key, 0) + 1
        relay = Relay(
            meetsid=meetsid, clubsid=club.clubid, stylesid=ev.swimstyleid,
            teamnumb=team_numbers[key], gender=LENEX_GENDER[ev.gender],
            minage=minage, maxage=maxage, eventnumb=ev.number, eventtyp=0, resulttyp=0,
        )
        db.add(relay)
        db.flush()
        for pos, member in enumerate(members, start=1):
            db.add(RelayPos(relaysid=relay.relaysid, numb=pos, membersid=member.athleteid))
        count += 1

    relay4 = [e for e in gen.events if e.relaycount == 4 and (with_serc or e.swimstyleid != SERC_STYLE_ID)]
    relay2 = [e for e in gen.events if e.relaycount == 2]
    for club in gen.clubs:
        eligible_club = gel.Club(clubid=club.clubid, name=club.name, code=club.code,
                                 athletes=[a for a in club.athletes if a.athleteid not in up_athletes])
        up_pool = [a for a in club.athletes if a.athleteid in up_athletes]
        for ev in relay4:
            used_up: set[int] = set()
            for members, bracket in gen._relays_for_event(ev, eligible_club):
                if ev.swimstyleid != SERC_STYLE_ID:  # SERC is unrestricted: no category rules
                    members = swap_in_up_categorized(members, bracket, up_pool, plan.entry_bracket, used_up)
                add(ev, club, members, bracket)
        for ev in relay2:
            for members, bracket in gen._pairs_for_event(ev, eligible_club):
                add(ev, club, members, bracket)
    db.flush()
    return count


def add_serc(db, scored: bool, rng: random.Random) -> dict[str, int]:
    """SERC config (the app's defaults), draw orders and, when `scored`, judges' scores
    plus a few disqualifications. Teams are the SERC (swimstyle 530) relays."""
    cfg = serc_router._get_or_create_config(db)
    team_ids = [r.relaysid for r in db.query(Relay).filter(Relay.stylesid == SERC_STYLE_ID)
                .order_by(Relay.relaysid)]
    stats = {"serc_teams": len(team_ids), "serc_scores": 0, "serc_dsq": 0}
    for draw in range(1, cfg.num_draws + 1):
        order = list(team_ids)
        rng.shuffle(order)
        for pos, tid in enumerate(order, start=1):
            db.add(SercDrawOrder(config_id=cfg.id, draw_number=draw, position=pos, relay_team_id=tid))
    if not scored:
        return stats

    def score() -> float:           # 0-10 in 0.5 steps, judges mostly in the upper range
        return round(rng.triangular(3, 10, 8) * 2) / 2

    sections: dict[str, tuple[str, ...]] = {"overall": ("assessment", "control", "communication", "search", "teamwork")}
    if cfg.has_bystander:
        sections["bystander"] = ("approach", "info", "directions", "monitoring", "encouragement")
    for vi in range(cfg.num_victims):
        sections[f"victim_{vi}"] = ("approach", "rescue", "control", "landing", "care")

    for draw in range(1, cfg.num_draws + 1):
        for tid in team_ids:
            for section, fields in sections.items():
                for fld in fields:
                    db.add(SercScore(config_id=cfg.id, draw_number=draw, relay_team_id=tid,
                                     section=section, field=fld, value=score()))
                    stats["serc_scores"] += 1
                db.add(SercScore(config_id=cfg.id, draw_number=draw, relay_team_id=tid,
                                 section=section, field="rough", value=-10.0 if rng.random() < 0.05 else 0.0))
                stats["serc_scores"] += 1
    codes = [c["code"] for c in serc_router._load_serc_dsq_codes()]
    for tid in rng.sample(team_ids, k=min(len(team_ids), max(1, len(team_ids) // 6))) if team_ids and codes else []:
        db.add(SercDisqualification(
            config_id=cfg.id, draw_number=rng.randint(1, cfg.num_draws), relay_team_id=tid,
            code=rng.choice(codes), note="Généré", created_at=datetime.now(timezone.utc).replace(tzinfo=None).isoformat(),
        ))
        stats["serc_dsq"] += 1
    db.flush()
    return stats


def check_entries(db, meetsid: int, allow_up: bool, meet_type: str, season_year: int) -> dict[str, int]:
    """The app's own registration rules, applied to what was written. Raises on a violation."""
    members = {m.membersid: m for m in db.query(Member)}
    masters_events = {e.swimeventid for e in db.query(SwimEvent).filter(
        SwimEvent.meetsid == meetsid, SwimEvent.masters == "T")}
    codes_by_athlete: dict[int, set[str]] = {}
    masters_athletes: set[int] = set()
    masters_entries = 0
    up = 0
    results = db.query(SwimResult).filter(SwimResult.meetsid == meetsid).all()
    for r in results:
        m = members[r.athleteid]
        bd = m.birthdate.date()
        age = resolve_matching_age(bd, meet_type, season_year)
        allowed = allowed_age_codes(age, allow_up) or []
        if r.age_code not in allowed:
            raise SystemExit(f"Generated entry refused by the app's rules: athlete {r.athleteid} "
                             f"(age {age}) in {r.age_code}, allowed {allowed}")
        ag_row = db.execute(
            text("SELECT agemin, agemax FROM agegroup WHERE meetsid=:m AND agegroupid=:a"),
            {"m": meetsid, "a": r.agegroupid}).first()
        if r.age_code == "Masters":
            # create_registration: Masters only on a Masters event; the 5-year group fits the age.
            if r.swimeventid not in masters_events:
                raise SystemExit(f"Entry {r.swimresultid}: Masters registration on a non-Masters event")
            if ag_row is None or not (ag_row[0] <= age <= ag_row[1]):
                raise SystemExit(f"Entry {r.swimresultid}: agegroup {r.agegroupid} does not fit age {age}")
            masters_athletes.add(r.athleteid)
            masters_entries += 1
            continue
        if r.swimeventid in masters_events:
            raise SystemExit(f"Entry {r.swimresultid}: {r.age_code} registration on a Masters event")
        if ag_row is None or age_group_code(ag_row[0], ag_row[1]) != r.age_code:
            raise SystemExit(f"Entry {r.swimresultid}: agegroup {r.agegroupid} is not category {r.age_code}")
        codes_by_athlete.setdefault(r.athleteid, set()).add(r.age_code)
        if r.age_code != natural_age_code(bd, meet_type, season_year):
            up += 1
    mixed = [a for a, c in codes_by_athlete.items() if len(c) > 1]
    if mixed:
        raise SystemExit(f"Athletes entered in more than one category: {mixed[:5]}")
    if not allow_up and up:
        raise SystemExit(f"{up} up-categorized entries although up-categorization is off")
    # _update_exception: handicapex is 'X' exactly for the athletes with a Masters registration.
    flagged = {mid for mid, m in members.items() if m.handicapex == "X"}
    if flagged != masters_athletes:
        raise SystemExit(f"handicapex 'X' does not match the Masters registrations: "
                         f"{sorted(flagged ^ masters_athletes)[:5]}")
    return {"entries": len(results), "up_categorized_entries": up,
            "masters_athletes": len(masters_athletes), "masters_entries": masters_entries,
            "up_categorized_athletes": sum(
                1 for a, c in codes_by_athlete.items()
                if next(iter(c)) != natural_age_code(members[a].birthdate.date(), meet_type, season_year))}


def generate(clubs: int, athletes: int, meet_type: str, output: Path, *, seed: int | None = None,
             season_year: int | None = None, allow_up: bool = True, serc: str = "none",
             lanes: int = gel.DEFAULT_LANES, force: bool = False,
             roster: list | None = None, turnover: float = 0.0, masters: float = 0.0) -> dict:
    """Build the backup at `output`; returns a stats dict (also used by the unit tests)."""
    meet_type = meet_type.upper()
    season_year = season_year or date.today().year
    if serc != "none" and meet_type != "POOL":
        raise SystemExit("--serc needs --type pool (SERC is not part of the beach template)")
    if output.exists() and not force:
        raise SystemExit(f"{output} already exists (use --force to overwrite)")
    if seed is None:
        seed = random.randrange(1 << 30)

    rng = random.Random(seed)
    gen = gel.EntriesGenerator(meet_type, clubs, athletes, season_year, rng, include_serc_event=True,
                               roster=roster, turnover=turnover, masters_share=masters)
    clubs = len(gen.clubs)
    athletes = sum(len(c.athletes) for c in gen.clubs)
    plan = plan_entries(gen, allow_up, random.Random(f"upcat-{seed}"))
    plan.masters = gen._generate_masters_entries(random.Random(f"masters-{seed}"))

    meet_name = f"Meet de test généré ({clubs} clubs / {athletes} athlètes)"
    stats: dict = {"seed": seed, "clubs": len(gen.clubs),
                   "athletes": sum(len(c.athletes) for c in gen.clubs)}

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        tmp_dir = Path(tmp)
        lxf_path = tmp_dir / "structure.lxf"
        # Structure only; build_lxf also decides Prelim+Final from the entries' heat counts.
        gel.write_lxf(gel.build_lxf(gen, meet_name, lanes=lanes, individual_pairs=plan.pairs,
                                    structure_only=True), lxf_path)
        parsed = parse_meet_lxf(lxf_path)

        db_path = tmp_dir / "team.db"
        engine = _make_engine(db_path)
        Base.metadata.create_all(bind=engine)
        db = sessionmaker(bind=engine)()
        try:
            _load_from_parsed(db, parsed)
            # Finals are always run as Final A + Final B: 2 heats per age group
            # (Events page -> select the Final's age group -> "Nombre de séries").
            final_ids = [e.swimeventid for e in
                         db.query(SwimEvent).filter(SwimEvent.round == ROUND_FIN).all()]
            if final_ids:
                db.query(AgeGroup).filter(AgeGroup.swimeventid.in_(final_ids)).update(
                    {AgeGroup.heatcount: 2}, synchronize_session=False)
            meetsid =db.query(Meet).order_by(Meet.meetsid.desc()).first().meetsid
            init_meet(db, parsed, meetsid, meet_type, season_year, meet_name, allow_up,
                      organizer_club_id=gen.clubs[0].clubid)
            add_clubs_and_members(db, gen, rng)
            add_individual_entries(db, gen, meetsid, plan, random.Random(f"masters-times-{seed}"))
            stats["relay_teams"] = add_relays(db, gen, meetsid, plan, serc != "none")
            if serc != "none":
                stats.update(add_serc(db, scored=(serc == "scored"), rng=random.Random(f"serc-{seed}")))
            db.commit()
            stats.update(check_entries(db, meetsid, allow_up, meet_type, season_year))
            stats["allow_upcategory"] = read_meetvalues(db, meetsid).get(ALLOW_UP_CATEGORY_KEY)
        finally:
            db.close()
            engine.dispose()

        # One clean, self-contained file (the app's own backups use the same online-backup API).
        output.parent.mkdir(parents=True, exist_ok=True)
        if output.exists():
            output.unlink()
        src = sqlite3.connect(str(db_path))
        dst = sqlite3.connect(str(output))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()

    stats["events"] = len(gen.events)
    stats["masters_events"] = sum(1 for e in gen.events if e.masters)
    stats["split_events"] = sum(1 for e in gen.events if e.final_eventid is not None)
    stats["round_summary"] = gel.round_summary(gen)
    return stats


# ── CLI ──────────────────────────────────────────────────────────────────────

def main() -> None:
    p = argparse.ArgumentParser(description="Generate a synthetic SauvetageTeam SQLite backup.")
    p.add_argument("--clubs", type=int, default=None, help="Number of clubs (not with --from-backup)")
    p.add_argument("--athletes", type=int, default=None,
                   help="Total number of athletes (not with --from-backup)")
    p.add_argument("--from-backup", type=Path, default=None, metavar="FILE.db",
                   help="Use the clubs and athletes of this team-app backup instead of random ones")
    p.add_argument("--turnover", type=float, default=0.0, metavar="PCT",
                   help="%% of athletes replaced by new ones when a roster is carried over (default 0)")
    p.add_argument("--meets", type=int, default=1,
                   help="Simulate N successive meets (season year +1 each); writes <stem>-1.db .. -N.db")
    p.add_argument("--type", choices=["pool", "beach"], required=True, help="Meet type")
    p.add_argument("--output", type=Path, required=True, help="Output .db path")
    p.add_argument("--seed", type=int, default=None, help="Random seed (reproducible output)")
    p.add_argument("--season-year", type=int, default=date.today().year,
                   help="Season reference year (AGEDATE=<year>-12-31); default: current year")
    p.add_argument("--allow-upcat", choices=["on", "off"], default="on",
                   help='"Permettre le surclassement" (default on)')
    p.add_argument("--serc", choices=["none", "setup", "scored"], default="none",
                   help="SERC data (pool only): teams + config + draws, plus scores")
    p.add_argument("--lanes", type=int, default=gel.DEFAULT_LANES,
                   help=f"Lanes per heat for the Prelim+Final rule (default {gel.DEFAULT_LANES})")
    p.add_argument("--masters", type=float, default=0.0, metavar="PCT",
                   help="%% of the Open athletes who are Masters swimmers (age 25-75, handicapex X), "
                        "with Masters events and registrations (default 0)")
    p.add_argument("--force", action="store_true", help="Overwrite an existing output file")
    a = p.parse_args()
    if a.from_backup is None:
        if a.clubs is None or a.athletes is None:
            p.error("--clubs and --athletes are required without --from-backup")
        if a.clubs < 1:
            p.error("--clubs must be >= 1")
        if a.athletes < a.clubs:
            p.error("--athletes must be >= --clubs")
    elif a.clubs is not None or a.athletes is not None:
        p.error("--clubs / --athletes cannot be combined with --from-backup")
    if a.lanes < 1:
        p.error("--lanes must be >= 1")
    if a.meets < 1:
        p.error("--meets must be >= 1")
    if not 0 <= a.masters <= 100:
        p.error("--masters must be between 0 and 100")
    if not 0 <= a.turnover <= 100:
        p.error("--turnover must be between 0 and 100")
    if a.turnover and a.from_backup is None and a.meets == 1:
        p.error("--turnover needs --from-backup or --meets > 1")

    roster = load_roster(a.from_backup) if a.from_backup else None
    seed = a.seed if a.seed is not None else random.randrange(1 << 30)
    prev: Path | None = None
    for k in range(a.meets):
        out = a.output if a.meets == 1 else a.output.with_name(f"{a.output.stem}-{k + 1}{a.output.suffix}")
        if k > 0:
            roster = load_roster(prev)   # the previous meet's clubs + athletes, one season later
        # Meet 1 of a plain --from-backup run is only re-aged; turnover applies to every carry-over.
        s = generate(a.clubs or 0, a.athletes or 0, a.type, out, seed=seed + k,
                     season_year=a.season_year + k, allow_up=(a.allow_upcat == "on"), serc=a.serc,
                     lanes=a.lanes, force=a.force, roster=roster,
                     turnover=a.turnover / 100 if roster is not None else 0.0,
                     masters=a.masters / 100)
        prev = out
        if a.meets > 1:
            print(f"Meet {k + 1}/{a.meets} (season {a.season_year + k})")
        print(f"Wrote {out}  (seed {s['seed']})")
        print(f"  {s['clubs']} clubs, {s['athletes']} athletes, {s['entries']} individual entries, "
              f"{s['relay_teams']} relay teams")
        print(f"  Permettre le surclassement: {'oui' if s['allow_upcategory'] == 'T' else 'non'} -- "
              f"{s['up_categorized_athletes']} up-categorized athletes ({s['up_categorized_entries']} entries)")
        if s["masters_events"]:
            print(f"  Masters: {s['masters_athletes']} athletes (X), {s['masters_entries']} Masters "
                  f"registrations, {s['masters_events']} Masters events")
        if a.serc != "none":
            print(f"  SERC ({a.serc}): {s['serc_teams']} teams, {s['serc_scores']} scores, {s['serc_dsq']} DSQ")
            if not s["serc_teams"]:
                print("  warning: no SERC team could be built (needs a club with at least 4 athletes)")
        print(s["round_summary"])


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
