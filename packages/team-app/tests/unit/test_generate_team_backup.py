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

"""scripts/generate_team_backup.py: the synthetic team-app backup — up-categorization
on/off, SERC data, heat-based Prelim/Final, determinism. No Docker."""
from __future__ import annotations

import math
import sqlite3
import sys
from datetime import date
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO / "scripts"))
sys.path.insert(0, str(REPO / "packages" / "team-app" / "backend"))

import generate_team_backup as gtb  # noqa: E402
from app.age_group_rules import allowed_age_codes, natural_age_code, resolve_matching_age  # noqa: E402
from app.meet_config import parse_meetvalues  # noqa: E402
from app.models import ROUND_FIN, ROUND_PRE, ROUND_TIM  # noqa: E402

YEAR = 2026
SERC = 530


def _build(tmp_path, name, **kw):
    out = tmp_path / name
    kw.setdefault("seed", 11)
    kw.setdefault("season_year", YEAR)
    stats = gtb.generate(kw.pop("clubs", 6), kw.pop("athletes", 300), kw.pop("meet_type", "pool"), out, **kw)
    return out, stats


def _rows(path, sql, *args):
    con = sqlite3.connect(path)
    try:
        return con.execute(sql, args).fetchall()
    finally:
        con.close()


def _meetvalues(path):
    (blob,) = _rows(path, "SELECT data FROM meet_config WHERE name='MEETVALUES'")[0]
    return parse_meetvalues(blob)


def _off_category(path):
    """(athleteid, age_code) of every entry outside the athlete's own category."""
    out = []
    for athleteid, birthdate, code in _rows(
            path, "SELECT m.membersid, m.birthdate, r.age_code FROM swimresult r "
                  "JOIN members m ON m.membersid = r.athleteid"):
        bd = date.fromisoformat(birthdate[:10])
        if code != natural_age_code(bd, "POOL", YEAR):
            out.append((athleteid, code))
    return out


def test_up_categorization_off_keeps_everyone_in_their_own_category(tmp_path):
    db, stats = _build(tmp_path, "off.db", allow_up=False)
    assert _meetvalues(db)["ALLOWUPCATEGORY"] == "F"
    assert _off_category(db) == []
    assert stats["up_categorized_entries"] == 0


def test_up_categorization_on_enters_some_athletes_one_category_up(tmp_path):
    db, stats = _build(tmp_path, "on.db", allow_up=True)
    assert _meetvalues(db)["ALLOWUPCATEGORY"] == "T"
    off = _off_category(db)
    assert off, "with 300 athletes some must be up-categorized"
    assert stats["up_categorized_entries"] == len(off)
    # Every entry is something the app would accept, one category per athlete (generate() also
    # raises on a violation; re-checked here against the written rows).
    codes: dict[int, set[str]] = {}
    for athleteid, birthdate, code in _rows(
            db, "SELECT m.membersid, m.birthdate, r.age_code FROM swimresult r "
                "JOIN members m ON m.membersid = r.athleteid"):
        age = resolve_matching_age(date.fromisoformat(birthdate[:10]), "POOL", YEAR)
        assert code in allowed_age_codes(age, True)
        codes.setdefault(athleteid, set()).add(code)
    assert all(len(c) == 1 for c in codes.values())


def test_same_seed_gives_the_same_base_data_with_the_option_on_or_off(tmp_path):
    on, _ = _build(tmp_path, "on.db", allow_up=True)
    off, _ = _build(tmp_path, "off.db", allow_up=False)
    members = "SELECT membersid, firstname, lastname, birthdate, clubsid FROM members ORDER BY membersid"
    assert _rows(on, members) == _rows(off, members)
    again, _ = _build(tmp_path, "again.db", allow_up=True)
    entries = "SELECT athleteid, swimeventid, age_code, entrytime FROM swimresult ORDER BY 1, 2"
    assert _rows(on, entries) == _rows(again, entries)


def test_up_categorized_athletes_swim_up_on_relays_of_their_entered_category(tmp_path):
    from app.age_codes import age_code_to_range
    db, _ = _build(tmp_path, "on.db", allow_up=True)
    up = {a: code for a, code in _off_category(db)}
    seen = 0
    for relay_id, minage, maxage, athleteid, birthdate in _rows(
            db, "SELECT r.relaysid, r.minage, r.maxage, p.membersid, m.birthdate FROM relays r "
                "JOIN relayspos p ON p.relaysid = r.relaysid JOIN members m ON m.membersid = p.membersid "
                "WHERE r.stylesid <> ?", SERC):
        if athleteid not in up:
            continue
        seen += 1
        # the relay is the category the athlete is entered in, never their own lower one
        assert (minage, maxage) == tuple(x or 0 for x in age_code_to_range(up[athleteid]))
        assert natural_age_code(date.fromisoformat(birthdate[:10]), "POOL", YEAR) != up[athleteid]
    assert seen, "some up-categorized athletes should be on relay teams"


def test_no_up_categorized_athletes_when_up_categorization_is_off(tmp_path):
    db, _ = _build(tmp_path, "off.db", allow_up=False)
    assert _rows(db, "SELECT COUNT(*) FROM relayspos")[0][0] > 0
    assert _off_category(db) == []


def test_serc_none_has_no_serc_teams_or_config(tmp_path):
    db, _ = _build(tmp_path, "none.db", serc="none")
    assert _rows(db, "SELECT COUNT(*) FROM relays WHERE stylesid=?", SERC)[0][0] == 0
    assert _rows(db, "SELECT COUNT(*) FROM serc_config")[0][0] == 0
    # the SERC event itself is part of the pool structure, like the template
    assert _rows(db, "SELECT COUNT(*) FROM swimevent WHERE swimstyleid=?", SERC)[0][0] == 1


def test_serc_scored_fills_every_team_draw_and_field(tmp_path):
    from app.routers.serc import _load_serc_dsq_codes, compute_serc_total
    db, stats = _build(tmp_path, "serc.db", serc="scored")
    teams = [r[0] for r in _rows(db, "SELECT relaysid FROM relays WHERE stylesid=?", SERC)]
    assert teams and stats["serc_teams"] == len(teams)
    ((num_victims, num_draws, has_bystander),) = _rows(
        db, "SELECT num_victims, num_draws, has_bystander FROM serc_config")
    assert _rows(db, "SELECT COUNT(DISTINCT draw_number) FROM serc_draw_order")[0][0] == num_draws
    per_team_draw = 5 + 1 + (5 + 1 if has_bystander else 0) + num_victims * (5 + 1)
    assert _rows(db, "SELECT COUNT(*) FROM serc_score")[0][0] == len(teams) * num_draws * per_team_draw
    scores: dict[str, dict[str, float]] = {}
    for section, fld, value in _rows(
            db, "SELECT section, field, value FROM serc_score WHERE draw_number=1 AND relay_team_id=?", teams[0]):
        scores.setdefault(section, {})[fld] = value
    assert math.isfinite(compute_serc_total(scores, {}, {}, [], bool(has_bystander), num_victims))
    valid = {c["code"] for c in _load_serc_dsq_codes()}
    for (code,) in _rows(db, "SELECT code FROM serc_disqualification"):
        assert code in valid


def test_serc_is_pool_only(tmp_path):
    with pytest.raises(SystemExit):
        _build(tmp_path, "beach.db", meet_type="beach", serc="setup")


def test_beach_backup_is_built(tmp_path):
    db, stats = _build(tmp_path, "beach.db", meet_type="beach", clubs=4, athletes=80, allow_up=True)
    assert _rows(db, "SELECT COUNT(*) FROM swimresult")[0][0] == stats["entries"] > 0
    assert _meetvalues(db)["ALLOWUPCATEGORY"] == "T"


@pytest.mark.parametrize("meet_type", ["pool", "beach"])
def test_junior_age_brackets_never_share_an_event(tmp_path, meet_type):
    """10-, 11-12 and 13-14 are always disjoint: no event mixes two of them, or a Junior bracket
    with Senior (15-18 / 19+, which do share). Only SERC (530, unrestricted) is exempt."""
    db, _ = _build(tmp_path, f"disjoint_{meet_type}.db", meet_type=meet_type, clubs=6, athletes=200)
    by_event: dict[int, list[tuple[int, int]]] = {}
    for eventid, amin, amax in _rows(db, "SELECT g.swimeventid, g.agemin, g.agemax FROM agegroup g "
                                        "JOIN swimevent e ON e.swimeventid = g.swimeventid WHERE e.swimstyleid <> ?", SERC):
        by_event.setdefault(eventid, []).append((amin, amax))
    assert by_event
    for eventid, groups in by_event.items():
        juniors = [g for g in groups if g[1] is not None and 0 <= g[1] <= 14]
        seniors = [g for g in groups if g not in juniors]
        assert len(juniors) <= 1, f"event {eventid} mixes Junior brackets: {groups}"
        assert not (juniors and seniors), f"event {eventid} mixes Junior and Senior: {groups}"
        assert {g[0] for g in seniors} <= {15, 19}, f"event {eventid}: {groups}"


def test_beach_event_catalog_matches_the_shipped_template():
    """The generators' beach catalog is a copy of config/template_beach.lxf: it must not drift
    again (601/602 went 16 -> 0 -> 16 by hand)."""
    import re
    import zipfile
    import generate_entries_lxf as gel
    with zipfile.ZipFile(REPO / "config" / "template_beach.lxf") as z:
        xml = z.read(z.namelist()[0]).decode("utf-8")
    template = {int(sid): (int(d), int(rc)) for d, rc, sid in re.findall(
        r'<SWIMSTYLE distance="(\d+)" relaycount="(\d+)" swimstyleid="(\d+)"', xml)}
    for _eid, _no, _order, sid, _name, distance, relaycount in gel.BEACH_EVENTS:
        assert template[sid] == (distance, relaycount), f"swimstyle {sid}"
    assert template[601][0] == 16 and template[602][0] == 16


def test_beach_events_are_never_split_into_prelim_and_final(tmp_path):
    # 500 athletes -> the busiest beach event is far above 6 heats of 8; a pool meet this size splits
    db, stats = _build(tmp_path, "beach_big.db", meet_type="beach", clubs=8, athletes=500, lanes=8)
    assert all(r[0] != ROUND_PRE and r[0] != ROUND_FIN for r in _rows(db, "SELECT round FROM swimevent"))
    entries = dict(_rows(db, "SELECT swimeventid, COUNT(*) FROM swimresult GROUP BY swimeventid"))
    assert max(entries.values()) > 6 * 8, "the meet is big enough that a pool event would have split"


def test_successive_beach_meets_reuse_roster(tmp_path):
    first = tmp_path / "b1.db"
    gtb.generate(3, 60, "beach", first, seed=7, season_year=YEAR)
    roster = gtb.load_roster(first)
    second = tmp_path / "b2.db"
    stats = gtb.generate(0, 0, "beach", second, seed=8, season_year=YEAR + 1, roster=roster, turnover=0.2)
    ids1 = {r[0] for r in _rows(first, "select membersid from members")}
    ids2 = {r[0] for r in _rows(second, "select membersid from members")}
    assert len(ids2) == stats["athletes"] and 0 < len(ids1 - ids2) < len(ids1)
    assert _rows(first, "select clubsid, pin from clubs order by 1") == _rows(second, "select clubsid, pin from clubs order by 1")
    assert _rows(second, "SELECT COUNT(*) FROM swimresult")[0][0] > 0
    assert _meetvalues(second)["AGEDATE"].startswith(f"{YEAR + 1}1231")  # season moved on a year


def test_refuses_to_overwrite_without_force(tmp_path):
    out, _ = _build(tmp_path, "x.db", clubs=2, athletes=20)
    with pytest.raises(SystemExit):
        gtb.generate(2, 20, "pool", out, seed=1, season_year=YEAR)
    gtb.generate(2, 20, "pool", out, seed=1, season_year=YEAR, force=True)


def test_prelim_final_follows_the_heat_count(tmp_path):
    lanes = 8
    big, _ = _build(tmp_path, "big.db", clubs=8, athletes=500, lanes=lanes)
    small, _ = _build(tmp_path, "small.db", clubs=4, athletes=60, lanes=lanes)
    assert all(r[0] != ROUND_PRE for r in _rows(small, "SELECT round FROM swimevent")), "tiny meet: no split"

    events = _rows(big, "SELECT swimeventid, eventnumber, round, swimstyleid FROM swimevent "
                        "ORDER BY eventnumber, round")
    entries = dict(_rows(big, "SELECT swimeventid, COUNT(*) FROM swimresult GROUP BY swimeventid"))
    relay_styles = {r[0] for r in _rows(big, "SELECT swimstyleid FROM swimstyle WHERE relaycount > 1")}
    saw_split = saw_direct = False
    finals_by_number = {n: e for e, n, rnd, _ in events if rnd == ROUND_FIN}
    for eventid, number, rnd, style in events:
        if style in relay_styles:
            assert rnd == ROUND_TIM, "relays are never split"
            continue
        if rnd == ROUND_FIN:
            continue
        heats = math.ceil(entries.get(eventid, 0) / lanes)
        if heats > 6:
            assert rnd == ROUND_PRE and number in finals_by_number, f"event {number}: {heats} heats"
            saw_split = True
        else:
            assert rnd == ROUND_TIM and number not in finals_by_number, f"event {number}: {heats} heats"
            saw_direct = True
    assert saw_split and saw_direct


def test_senior_only_events_have_no_junior_entries(tmp_path):
    # 100m Portage mannequin plein + palmes (509) and 200m Sauveteur d'acier (515): 15-18 / Open only.
    for allow_up in (True, False):
        db, _ = _build(tmp_path, f"senior_{allow_up}.db", allow_up=allow_up, athletes=400)
        rows = _rows(db, "SELECT DISTINCT r.age_code FROM swimresult r JOIN swimevent e "
                         "ON e.swimeventid = r.swimeventid WHERE e.swimstyleid IN (509, 515)")
        assert rows and {c for (c,) in rows} <= {"15-18", "Open"}
        groups = _rows(db, "SELECT DISTINCT g.agemin FROM agegroup g JOIN swimevent e "
                           "ON e.swimeventid = g.swimeventid WHERE e.swimstyleid IN (509, 515)")
        assert all(a >= 15 for (a,) in groups)


def test_successive_meets_reuse_roster(tmp_path):
    """--from-backup / --meets: same clubs, PINs and athlete ids, categories recomputed per
    season, turnover replaces athletes with new ids."""
    first = tmp_path / "m1.db"
    gtb.generate(3, 40, "pool", first, seed=7, season_year=YEAR, serc="none")
    roster = gtb.load_roster(first)
    second = tmp_path / "m2.db"
    stats = gtb.generate(0, 0, "pool", second, seed=8, season_year=YEAR + 1, roster=roster, turnover=0.25)

    def rows(path, sql):
        con = sqlite3.connect(path)
        try:
            return con.execute(sql).fetchall()
        finally:
            con.close()

    assert rows(first, "select clubsid, pin from clubs order by 1") == rows(second, "select clubsid, pin from clubs order by 1")
    ids1 = {r[0] for r in rows(first, "select membersid from members")}
    ids2 = {r[0] for r in rows(second, "select membersid from members")}
    assert len(ids2) == stats["athletes"] and 0 < len(ids1 - ids2) < len(ids1)
    assert min(ids2 - ids1) > max(ids1)          # replacements get fresh ids
    # kept athletes keep their birthdate (so their category moves with the season)
    bd = lambda p: dict(rows(p, "select membersid, birthdate from members"))
    assert all(bd(first)[i] == bd(second)[i] for i in ids1 & ids2)


# ── Masters (--masters PCT) ──────────────────────────────────────────────────

def _meet_config(path, key):
    rows = _rows(path, "SELECT data FROM meet_config WHERE name=?", key)
    return rows[0][0] if rows else None


def test_no_masters_by_default(tmp_path):
    db, stats = _build(tmp_path, "nomasters.db", athletes=120)
    assert stats["masters_events"] == 0 and stats["masters_athletes"] == 0
    assert _rows(db, "SELECT count(*) FROM swimevent WHERE masters='T'") == [(0,)]
    assert _rows(db, "SELECT count(*) FROM members WHERE handicapex IS NOT NULL") == [(0,)]
    assert _meet_config(db, "meet_masters") == "F"


@pytest.mark.parametrize("meet_type", ["pool", "beach"])
def test_masters_athletes_events_and_registrations(tmp_path, meet_type):
    db, stats = _build(tmp_path, f"masters-{meet_type}.db", athletes=200, meet_type=meet_type, masters=0.5)
    assert _meet_config(db, "meet_masters") == "T"
    assert stats["masters_athletes"] > 5 and stats["masters_events"] > 0

    # Masters events: Finale directe, M and F, never linked to a prelim, 5-year groups 25-29 .. 95-99.
    events = _rows(db, "SELECT swimeventid, round, gender, preveventid FROM swimevent WHERE masters='T'")
    assert len(events) == stats["masters_events"]
    assert {r for _, r, _, _ in events} == {ROUND_TIM}
    assert {g for _, _, g, _ in events} == {1, 2}
    assert all(p in (None, -1, 0) for _, _, _, p in events)
    for (eid, *_rest) in events:
        groups = _rows(db, "SELECT agemin, agemax FROM agegroup WHERE swimeventid=? ORDER BY agemin", eid)
        assert groups == [(lo, lo + 4) for lo in range(25, 100, 5)]

    # Every X athlete is 25-75 on Dec 31, Open, has >= 1 Masters registration in their 5-year group,
    # and still swims Open events; nobody else is X or has a Masters registration.
    flagged = {mid: bd for mid, bd in _rows(db, "SELECT membersid, birthdate FROM members WHERE handicapex='X'")}
    assert len(flagged) == stats["masters_athletes"]
    for mid, bd in flagged.items():
        age = resolve_matching_age(date.fromisoformat(bd[:10]), meet_type.upper(), YEAR)
        assert 25 <= age <= 75
        regs = _rows(db, "SELECT r.age_code, e.masters, a.agemin, a.agemax FROM swimresult r "
                         "JOIN swimevent e ON e.swimeventid = r.swimeventid "
                         "JOIN agegroup a ON a.agegroupid = r.agegroupid WHERE r.athleteid=?", mid)
        masters_regs = [r for r in regs if r[0] == "Masters"]
        assert masters_regs and all(m == "T" and lo <= age <= hi for _, m, lo, hi in masters_regs)
        assert all(code == "Open" and m != "T" for code, m, _, _ in regs if code != "Masters")
    others = _rows(db, "SELECT DISTINCT athleteid FROM swimresult WHERE age_code='Masters'")
    assert {a for (a,) in others} == set(flagged)


def test_masters_option_leaves_the_other_athletes_unchanged(tmp_path):
    off, _ = _build(tmp_path, "m-off.db", athletes=150)
    on, _ = _build(tmp_path, "m-on.db", athletes=150, masters=0.5)
    q = "SELECT membersid, lastname, firstname, birthdate, gender FROM members WHERE handicapex IS NULL"
    on_rows = _rows(on, q)
    assert set(on_rows) <= set(_rows(off, "SELECT membersid, lastname, firstname, birthdate, gender FROM members"))
    assert len(on_rows) < len(_rows(off, q))


def test_masters_carry_over_with_the_roster(tmp_path):
    first, s1 = _build(tmp_path, "m1.db", athletes=150, masters=0.5)
    roster = gtb.load_roster(first)
    assert sum(a.masters for c in roster for a in c.athletes) == s1["masters_athletes"]
    _, s2 = _build(tmp_path, "m2.db", roster=roster, season_year=YEAR + 1)
    assert s2["masters_athletes"] == s1["masters_athletes"]   # nobody ages out of 25+
    assert s2["masters_events"] > 0


def test_entries_lxf_carries_masters(tmp_path):
    import random
    import zipfile
    import xml.etree.ElementTree as ET
    import generate_entries_lxf as gel

    gen = gel.EntriesGenerator("POOL", 4, 120, YEAR, random.Random(2), masters_share=0.5)
    out = tmp_path / "e.lxf"
    gel.write_lxf(gel.build_lxf(gen, "t"), out)
    root = ET.fromstring(zipfile.ZipFile(out).read("entries.lef"))
    assert root.find(".//MEET").get("masters") == "T"
    masters_ids = {e.get("eventid") for e in root.iter("EVENT") if e.get("type") == "MASTERS"}
    assert masters_ids
    for ath in root.iter("ATHLETE"):
        x = ath.find("HANDICAP") is not None
        in_masters = any(en.get("eventid") in masters_ids for en in ath.iter("ENTRY"))
        assert x == in_masters


def test_entries_export_of_a_masters_backup_keeps_masters_events_and_flags(tmp_path):
    """Organizer -> Télécharger LXF: Masters events keep type="MASTERS" (meet-app import) and
    every Masters entry goes to one, from an X athlete."""
    import io
    import zipfile
    import xml.etree.ElementTree as ET
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.export import generate_lxf
    from app.models_team import Meet

    db_path, stats = _build(tmp_path, "export.db", athletes=150, masters=0.5)
    engine = create_engine(f"sqlite:///{db_path}")
    db = sessionmaker(bind=engine)()
    try:
        data = generate_lxf(db, db.query(Meet).first().meetsid)
    finally:
        db.close()
        engine.dispose()
    root = ET.fromstring(zipfile.ZipFile(io.BytesIO(data)).read("meet.lef"))
    masters_ids = {e.get("eventid") for e in root.iter("EVENT") if e.get("type") == "MASTERS"}
    assert len(masters_ids) == stats["masters_events"]
    flagged = [a for a in root.iter("ATHLETE") if a.find("HANDICAP") is not None]
    assert len(flagged) == stats["masters_athletes"]
    for ath in root.iter("ATHLETE"):
        in_masters = any(en.get("eventid") in masters_ids for en in ath.iter("ENTRY"))
        assert in_masters == (ath.find("HANDICAP") is not None)
