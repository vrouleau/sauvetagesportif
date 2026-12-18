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
generate_results.py — Fill realistic random results into an existing
SauvetageMeet SQLite database, for individual AND relay entries, respecting
meet type (pool times vs. beach sequential positions) and a configurable DSQ
rate. Handles individual entries, relays, beach positions, and DSQ reason
codes. (Replaced the older pool-times-only simulate_results.py, removed
2026-11 — this script is a strict superset.)

Scope: this script does NOT
generate heats or seed finals from qualifiers (that logic -- generateHeats,
autoQualify, seedFinals -- lives only in meet-app's TypeScript, no CLI). It
only fills swimtime/resultstatus/dsqitemid on swimresult/relay rows that
already have a heat assigned and no result yet. Intended workflow:

    1. python scripts/generate_entries_lxf.py ... --output entries.lxf
    2. In meet-app: File -> Importer LENEX (import entries.lxf)
    3. In meet-app: "Générer séries" (generate heats) for prelims/timed finals
    4. Exit meet-app, run this script -> fills every heat that now exists
    5. In meet-app: qualify + generate heats for any Finals
    6. Exit meet-app, re-run this script -> fills the new Final heats too
       (idempotent: only touches rows with no swimtime/position yet)

For each swimresult/relay row with a real heatid and no result yet:
  - Pool: swimtime = entrytime +/- 5% (random 30-180s if NT).
  - Beach: positions sequential and gap-free within each heat (1, 2, 3, ...),
    stored as position*1000 ms (see top-level CLAUDE.md, "Beach Meets").
    DSQ'd athletes/teams are excluded from the sequence (no position).
    A beach event is ONE heat holding at most `maxentries` places (event maxentries, else
    swimstyle.distance, else 16; 0 = no limit): --noshow-pct (default 10) of the athletes
    still in the running are first made DNS (they never came to the marshal), then, if more
    than `maxentries` remain, random extra ones are made DNS too, so positions only ever go
    from 1 to `maxentries`.
  - --dsq-pct chance (default 5) of DSQ (resultstatus=2, the time is kept, as in
    Splash and meet-app), with a dsqitemid drawn from the meet's own seeded
    dsqitem table (config/dsq-codes.json), filtered to reason codes valid for
    individual vs. relay results.
  - --dns-pct (default 2) / --dnf-pct (default 1): DNS (3) / DNF (5), no time.
  - Pool individual swims of 100m+ and relay teams also get splits (every 50m /
    every leg); pool swims get a reaction time (individuals only).
  - Rows already carrying a status (DNS/DNF/WDR/DSQ) are left alone; exhibition
    (HC, status 4) rows keep that status and just get a time/position.
  - Every heat that received results is marked validated (racestatus=5); validated heats are skipped on a re-run.

Hand-filled sheets instead of DB results (--sheets-pdf FILE.pdf, pool only): the database is
left untouched; a random sample of the lanes already seeded (--max-pages, default 5 pages of 3)
is printed as timing-sheet strips (the app's own
layout, rendered by scripts/render-timing-sheets.mjs through a headless Edge/Chrome) with
simulated hand-written chrono times, initials, ticked DNS/DNF boxes and DSQ codes, for testing
the scan -> OCR -> validate flow. FILE.truth.json lists what was "written" on each strip.

Usage (from the repo root; or `npm run gen:results -w @meetmgr/meet-app -- ...`):
    npm run gen:results -- [path_to_meet.db] [--dsq-pct 5] [--dns-pct 2] [--dnf-pct 1] [--seed 42]
    python packages/meet-app/scripts/generate_results.py [same arguments]
Default DB path: auto-detects between the packaged app's data dir
(%APPDATA%/SauvetageMeet/meet.db) and the `npm run dev` data dir
(%APPDATA%/SauvetageMeet-Dev/meet.db). If both exist it refuses to guess and
asks for an explicit path -- running against the wrong one looks identical to
a real "0 results, nothing to fill" run.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sqlite3
import subprocess
import sys
import tempfile
from collections import defaultdict


# resultstatus / racestatus encodings -- src/main/resultStatus.ts, db.ts (HEAT_*)
RS_DSQ, RS_DNS, RS_EXH, RS_DNF = 2, 3, 4, 5
HEAT_VALIDATED = 5


def _draw_status(rng: random.Random, dsq_pct: float, dns_pct: float, dnf_pct: float) -> int:
    """0 = finished, else the resultstatus to write."""
    roll = rng.random() * 100
    if roll < dns_pct:
        return RS_DNS
    if roll < dns_pct + dnf_pct:
        return RS_DNF
    if roll < dns_pct + dnf_pct + dsq_pct:
        return RS_DSQ
    return 0


def _splits(total_ms: int, count: int, rng: random.Random) -> list[int]:
    """Cumulative split times, slightly positive-split, ending exactly at total_ms."""
    weights = [1.0 + 0.04 * (count - 1 - i) / max(count - 1, 1) + rng.uniform(-0.02, 0.02) for i in range(count)]
    scale = total_ms / sum(weights)
    out, acc = [], 0.0
    for w in weights[:-1]:
        acc += w * scale
        out.append(int(round(acc / 10)) * 10)  # whole centiseconds, like real timing
    out.append(total_ms)
    return out


def _fmt_time(ms: int) -> str:
    """ms -> 'M:SS.HH' as written on a sheet."""
    cs = round(ms / 10)
    return f"{cs // 6000}:{cs // 100 % 60:02d}.{cs % 100:02d}"


_SHEET_SQL = """
    SELECT {id} AS rowid_, '{kind}' AS kind, t.heatid, t.lane, t.entrytime, e.eventnumber, e.swimeventid,
           COALESCE(NULLIF(e.roundname, ''), st.name) AS eventname, h.heatnumber, h.name AS heatname,
           {who}
    FROM {table} t
    JOIN swimevent e ON e.swimeventid = t.swimeventid
    JOIN heat h ON h.heatid = t.heatid
    LEFT JOIN swimstyle st ON st.swimstyleid = e.swimstyleid
    {joins}
    WHERE t.heatid IS NOT NULL AND t.heatid != 0 AND t.lane IS NOT NULL
      AND (t.swimtime IS NULL OR t.swimtime = 0)
      AND (t.resultstatus IS NULL OR t.resultstatus IN (0, 4))
      AND e.internalevent = 'F'
      AND COALESCE(h.racestatus, 0) != 5
"""


def _sheet_rows(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    ind = _SHEET_SQL.format(
        id="t.swimresultid", kind="I", table="swimresult", who="a.lastname || ', ' || a.firstname AS who, c.code AS clubcode",
        joins="LEFT JOIN athlete a ON a.athleteid = t.athleteid LEFT JOIN club c ON c.clubid = a.clubid")
    rel = _SHEET_SQL.format(
        id="t.relayid", kind="R", table="relay", who="COALESCE(NULLIF(t.name, ''), c.name) AS who, c.code AS clubcode",
        joins="LEFT JOIN club c ON c.clubid = t.clubid")
    rows = conn.execute(f"{ind} UNION ALL {rel}").fetchall()
    return sorted(rows, key=lambda r: (r["eventnumber"], r["heatnumber"], r["lane"]))


def _dsq_codes(conn: sqlite3.Connection, want: str) -> list[str]:
    return [str(int(c)) for c, applies in conn.execute("SELECT code, appliesto FROM dsqitem")
            if c and str(c).isdigit() and applies and want in applies]


STRIPS_PER_PAGE = 3


def _make_sheets(conn: sqlite3.Connection, out_pdf: str, pcts, rng: random.Random, max_pages: int,
                 blank_pct: float) -> None:
    """Write the strips (with simulated handwriting) to a PDF; the DB is not modified.
    At most `max_pages` pages (0 = all): the lanes are drawn at random, then put back in order."""
    codes = {"I": _dsq_codes(conn, "I"), "R": _dsq_codes(conn, "R")}
    rows = _sheet_rows(conn)
    if not rows:
        print("No seeded lane without a result: generate heats in meet-app first.")
        sys.exit(1)
    total = len(rows)
    if max_pages > 0 and total > max_pages * STRIPS_PER_PAGE:
        rows = sorted(rng.sample(rows, max_pages * STRIPS_PER_PAGE),
                      key=lambda r: (r["eventnumber"], r["heatnumber"], r["lane"]))
    print(f"  {len(rows)} of {total} seeded lanes drawn at random" if len(rows) < total else f"  all {total} seeded lanes")
    # A share of the strips are "Fiche vierge" (no printed identity: event/heat/lane written by hand).
    n_blank = min(len(rows), max(1, round(len(rows) * blank_pct / 100))) if blank_pct > 0 else 0
    blank_idx = set(rng.sample(range(len(rows)), n_blank))
    strips, truth = [], []
    for n, row in enumerate(rows):
        kind = row["kind"]
        status = _draw_status(rng, *pcts)
        hw: dict = {"seed": n + 1}
        entry = {"event": row["eventnumber"], "heat": row["heatnumber"], "lane": row["lane"],
                 "swimeventid": row["swimeventid"], "athlete": row["who"], "status": "OK"}
        if status in (RS_DNS, RS_DNF):
            hw["flag"] = entry["status"] = "DNS" if status == RS_DNS else "DNF"
        else:
            t1 = _pool_time_ms(row["entrytime"], rng)
            t2 = max(t1 + rng.randint(-5, 5) * 10, 1000)  # chronos differ by up to 50 ms
            hw.update(chrono1=_fmt_time(t1), chrono2=_fmt_time(t2),
                      initials=["".join(rng.choices("ABCDEFGHJKLMNPRST", k=2)) for _ in range(2)])
            entry.update(chrono1=hw["chrono1"], chrono2=hw["chrono2"])
            if status == RS_DSQ and codes[kind]:
                hw["flag"] = entry["status"] = "DSQ"
                hw["dsqCode"] = entry["dsqCode"] = rng.choice(codes[kind])
        blank = n in blank_idx
        if blank:
            hw["identity"] = {"eventNumber": row["eventnumber"], "heatNumber": row["heatnumber"],
                              "lane": row["lane"],
                              "name": f"{row['who'] or ''} ({row['clubcode']})" if row["clubcode"] else row["who"] or ""}
            entry["blank"] = True
        strips.append({"blank": blank, "eventNumber": row["eventnumber"], "swimEventId": row["swimeventid"],
                       "eventName": row["eventname"] or "", "heatNumber": row["heatnumber"],
                       "lane": row["lane"], "athleteName": row["who"], "clubCode": row["clubcode"],
                       "heatLabel": row["heatname"] or None, "handwriting": hw})
        truth.append(entry)

    renderer = os.path.join(os.path.dirname(os.path.abspath(__file__)), "render-timing-sheets.mjs")
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "strips.json")
        with open(src, "w", encoding="utf-8") as f:
            json.dump({"strips": strips}, f)
        run = subprocess.run(["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", renderer, src, os.path.abspath(out_pdf)])
    if run.returncode != 0:
        sys.exit(run.returncode)
    truth_path = os.path.splitext(out_pdf)[0] + ".truth.json"
    with open(truth_path, "w", encoding="utf-8") as f:
        json.dump(truth, f, ensure_ascii=False, indent=1)
    counts = {k: sum(e["status"] == k for e in truth) for k in ("OK", "DNS", "DNF", "DSQ")}
    print(f"  {len(strips)} strips ({len(blank_idx)} fiches vierges; {counts['OK']} timed, {counts['DSQ']} DSQ, {counts['DNS']} DNS, "
          f"{counts['DNF']} DNF); expected values: {truth_path}")


def _default_db_path() -> str:
    appdata = os.environ.get("APPDATA", "")
    prod = os.path.join(appdata, "SauvetageMeet", "meet.db")
    dev = os.path.join(appdata, "SauvetageMeet-Dev", "meet.db")
    prod_exists = os.path.exists(prod)
    dev_exists = os.path.exists(dev)

    if prod_exists and dev_exists:
        print("ERROR: Both a packaged-app database and a `npm run dev` database exist:")
        print(f"  {prod}")
        print(f"  {dev}")
        print("Pass the path explicitly: npm run gen:results -- <path_to_meet.db>")
        sys.exit(1)
    if dev_exists:
        return dev
    return prod


def _get_meet_type(conn: sqlite3.Connection) -> str:
    row = conn.execute("SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'").fetchone()
    return (row[0] if row and row[0] else "POOL").upper()


def _load_dsq_pool(conn: sqlite3.Connection, want: str) -> list[int]:
    """want: 'I' (individual) or 'R' (relay) -- matches dsqitem.appliesto
    ('I'/'R'/'IR'), see src/main/dsqCodes.ts."""
    rows = conn.execute("SELECT dsqitemid, appliesto FROM dsqitem").fetchall()
    return [dsqitemid for dsqitemid, options in rows if options and want in options]


def _pool_time_ms(entrytime: int | None, rng: random.Random) -> int:
    if entrytime and 0 < entrytime < 2147483647:
        variation = entrytime * 0.05
        swim_time = int(entrytime + (rng.random() * 2 - 1) * variation)
        return max(round(swim_time / 10) * 10, 1000)  # whole centiseconds, like real timing
    return round((30000 + rng.random() * 150000) / 10) * 10


def _fill_pool_rows(conn, rows, pcts, dsq_pool, rng, table, id_col, split_table):
    """Pool: time = entry +/- 5%. DNS/DNF get no time; a DSQ keeps its time (as in Splash)."""
    total = dsq_total = 0
    for row in rows:
        status = _draw_status(rng, *pcts)
        if status in (RS_DNS, RS_DNF):
            conn.execute(f"UPDATE {table} SET swimtime=0, resultstatus=?, dsqitemid=NULL WHERE {id_col}=?",
                         (status, row[id_col]))
            total += 1
            continue
        swim_time = _pool_time_ms(row["entrytime"], rng)
        # Exhibition (HC) keeps its status 4; everyone else is finished (0) or DSQ (2).
        resultstatus = RS_EXH if row["resultstatus"] == RS_EXH and status == 0 else status
        dsqitemid = rng.choice(dsq_pool) if (status == RS_DSQ and dsq_pool) else None
        reaction = None
        if table == "swimresult":
            reaction = rng.randint(550, 900)
            conn.execute("UPDATE swimresult SET reactiontime=? WHERE swimresultid=?", (reaction, row[id_col]))
        conn.execute(
            f"UPDATE {table} SET swimtime=?, resultstatus=?, dsqitemid=? WHERE {id_col}=?",
            (swim_time, resultstatus, dsqitemid, row[id_col]),
        )
        _write_splits(conn, row, swim_time, rng, table, id_col, split_table)
        total += 1
        if status == RS_DSQ:
            dsq_total += 1
    return total, dsq_total


def _write_splits(conn, row, swim_time, rng, table, id_col, split_table):
    """Individual 100m+: a split every 50m. Relay: one per leg (distance = cumulative)."""
    dist, legs = row["distance"], row["relaycount"] or 1
    if not dist:
        return
    if table == "relay":
        marks = [dist * (k + 1) for k in range(legs)] if legs > 1 else []
    else:
        marks = list(range(50, dist + 1, 50)) if dist >= 100 else []
    if len(marks) < 2:
        return
    conn.execute(f"DELETE FROM {split_table} WHERE {id_col}=?", (row[id_col],))
    for mark, t in zip(marks, _splits(swim_time, len(marks), rng)):
        conn.execute(f"INSERT INTO {split_table} ({id_col}, distance, swimtime) VALUES (?, ?, ?)",
                     (row[id_col], mark, t))


def _beach_limit(maxentries, distance) -> int:
    """Highest position of a beach event: maxentries, else swimstyle.distance, else 16; 0 = no limit."""
    v = maxentries if maxentries is not None else distance
    if v is None:
        return 16
    return max(int(v), 0)


def _fixed_present(conn: sqlite3.Connection, table: str, id_col: str, heat_ids) -> dict[int, int]:
    """Entries already in the running (DSQ/DNF: not DNS/WDR) that this run will not touch, per heat."""
    out: dict[int, int] = {}
    for heat_id in heat_ids:
        out[heat_id] = conn.execute(
            f"SELECT COUNT(*) FROM {table} WHERE heatid=? AND resultstatus IS NOT NULL "
            f"AND resultstatus NOT IN (0, 3, 4, 6)", (heat_id,)).fetchone()[0]
    return out


def _fill_beach_rows(conn, rows, pcts, dsq_pool, rng, table, id_col, split_table, noshow_pct=10.0):
    """Beach: sequential gap-free positions (stored as position*1000) per heat, 1..maxentries.
    A share (noshow_pct) of the athletes still in the running never showed up (DNS), anything
    beyond maxentries is trimmed to DNS too (random), then DNS/DNF/DSQ draws as usual; DNS/DNF/DSQ
    are unranked (swimtime 0)."""
    by_heat: dict[int, list] = defaultdict(list)
    for row in rows:
        by_heat[row["heatid"]].append(row)
    fixed = _fixed_present(conn, table, id_col, by_heat.keys())

    total = dsq_total = noshow_total = trimmed_total = 0
    for heat_id, heat_rows in by_heat.items():
        shuffled = list(heat_rows)
        rng.shuffle(shuffled)
        limit = _beach_limit(shuffled[0]["maxentries"], shuffled[0]["distance"])

        # 1. who is out: no-shows first, then the usual DNS/DNF/DSQ draw
        status_of: dict[int, int] = {}
        for row in shuffled:
            if rng.random() * 100 < noshow_pct:
                status_of[row[id_col]] = RS_DNS
                noshow_total += 1
            else:
                status_of[row[id_col]] = _draw_status(rng, *pcts)

        # 2. still too many in the running for the places? trim random ones to DNS
        running = [r for r in shuffled if status_of[r[id_col]] in (0, RS_EXH)]
        in_running = fixed[heat_id] + sum(1 for r in shuffled if status_of[r[id_col]] in (0, RS_EXH, RS_DNF, RS_DSQ))
        if limit > 0 and in_running > limit:
            excess = in_running - limit
            for row in running[:excess]:
                status_of[row[id_col]] = RS_DNS
                trimmed_total += 1

        # 3. positions for the ones left
        position = 0
        for row in shuffled:
            status = status_of[row[id_col]]
            if status:
                dsqitemid = rng.choice(dsq_pool) if (status == RS_DSQ and dsq_pool) else None
                conn.execute(f"UPDATE {table} SET swimtime=0, resultstatus=?, dsqitemid=? WHERE {id_col}=?",
                             (status, dsqitemid, row[id_col]))
                dsq_total += status == RS_DSQ
            else:
                position += 1
                resultstatus = RS_EXH if row["resultstatus"] == RS_EXH else 0
                conn.execute(f"UPDATE {table} SET swimtime=?, resultstatus=?, dsqitemid=NULL WHERE {id_col}=?",
                             (position * 1000, resultstatus, row[id_col]))
            total += 1
    print(f"  {table}: {noshow_total} no-show DNS, {trimmed_total} more DNS trimmed to maxentries")
    return total, dsq_total


def _parse_hhmm(val: object) -> int | None:
    if val is None:
        return None
    s = str(val)
    import re
    m = re.search(r"(\d{1,2}):(\d{2})", s)
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def _fmt_ts(minutes: int, sec: int) -> str:
    m = max(0, min(minutes, 23 * 60 + 59))
    return f"2000-01-01 {m // 60:02d}:{m % 60:02d}:{sec:02d}"


def _stamp_event_times(conn: sqlite3.Connection, event_ids: set[int], rng: random.Random) -> None:
    """Randomize swimevent.starttimeeff (if unset) and officialat (when all heats are validated)."""
    if not event_ids:
        return
    ev_cols = {r[1] for r in conn.execute("PRAGMA table_info(swimevent)").fetchall()}
    if not {"starttimeeff", "officialat"}.issubset(ev_cols):
        return
    heat_cols = {r[1] for r in conn.execute("PRAGMA table_info(heat)").fetchall()}
    daytime_col = "daytime" if "daytime" in ev_cols else "NULL AS daytime"
    order_col = "sortcode, swimeventid" if "sortcode" in ev_cols else "swimeventid"
    placeholders = ",".join("?" * len(event_ids))
    ev_rows = conn.execute(
        f"""SELECT swimeventid, {daytime_col}, starttimeeff
            FROM swimevent
            WHERE swimeventid IN ({placeholders})
            ORDER BY {order_col}""",
        list(event_ids),
    ).fetchall()
    for idx, ev in enumerate(ev_rows):
        ev_id = ev["swimeventid"]
        base_min = _parse_hhmm(ev["daytime"])
        if base_min is None:
            base_min = 8 * 60 + idx * 10
        eff_min = _parse_hhmm(ev["starttimeeff"])
        if eff_min is None:
            eff_min = max(0, min(23 * 60 + 50, base_min + rng.randint(-2, 15)))
            conn.execute(
                "UPDATE swimevent SET starttimeeff = ? WHERE swimeventid = ? AND starttimeeff IS NULL",
                (_fmt_ts(eff_min, rng.randint(0, 59)), ev_id),
            )
        if "swimeventid" in heat_cols:
            unvalidated = conn.execute(
                "SELECT COUNT(*) FROM heat WHERE swimeventid = ? AND COALESCE(racestatus, 0) != ?",
                (ev_id, HEAT_VALIDATED),
            ).fetchone()[0]
        else:
            unvalidated = 0
        if unvalidated == 0:
            off_min = max(0, min(23 * 60 + 59, eff_min + rng.randint(5, 25)))
            conn.execute(
                "UPDATE swimevent SET officialat = ? WHERE swimeventid = ?",
                (_fmt_ts(off_min, rng.randint(0, 59)), ev_id),
            )


def main() -> None:
    parser = argparse.ArgumentParser(description="Fill realistic results into a SauvetageMeet SQLite database.")
    parser.add_argument("db_path", nargs="?", default=None, help="Path to meet.db (auto-detected if omitted)")
    parser.add_argument("--dsq-pct", type=float, default=5.0, help="Percent chance of DSQ per result (default 5)")
    parser.add_argument("--dns-pct", type=float, default=2.0, help="Percent chance of DNS per result (default 2)")
    parser.add_argument("--dnf-pct", type=float, default=1.0, help="Percent chance of DNF per result (default 1)")
    parser.add_argument("--noshow-pct", type=float, default=10.0,
                        help="Beach only: percent of athletes still in the running made DNS before the "
                             "maxentries trim (they never came to the marshal; default 10)")
    parser.add_argument("--sheets-pdf", metavar="FILE", default=None,
                        help="Instead of filling the DB, write hand-filled timing sheets (pool only) to FILE.pdf")
    parser.add_argument("--max-pages", type=int, default=5,
                        help="With --sheets-pdf: at most this many pages (3 lanes each), lanes drawn at random "
                             "(default 5; 0 = every seeded lane)")
    parser.add_argument("--blank-pct", type=float, default=10.0,
                        help="With --sheets-pdf: share of the sheets printed as hand-identified 'Fiche vierge' (default 10)")
    parser.add_argument("--seed", type=int, default=None, help="Random seed (reproducible output)")
    args = parser.parse_args()

    for name in ("dsq_pct", "dns_pct", "dnf_pct"):
        if not (0 <= getattr(args, name) <= 100):
            parser.error(f"--{name.replace('_', '-')} must be between 0 and 100")
    if args.dsq_pct + args.dns_pct + args.dnf_pct > 100:
        parser.error("--dsq-pct + --dns-pct + --dnf-pct must not exceed 100")
    if not (0 <= args.noshow_pct <= 100):
        parser.error("--noshow-pct must be between 0 and 100")
    if not (0 <= args.blank_pct <= 100):
        parser.error("--blank-pct must be between 0 and 100")
    if args.max_pages < 0:
        parser.error("--max-pages must be 0 or more")
    pcts = (args.dsq_pct, args.dns_pct, args.dnf_pct)

    db_path = args.db_path or _default_db_path()
    if not os.path.exists(db_path):
        print(f"ERROR: Database not found: {db_path}")
        sys.exit(1)

    print(f"Database: {db_path}")
    rng = random.Random(args.seed)

    if args.sheets_pdf:
        conn = sqlite3.connect(f"file:{os.path.abspath(db_path)}?mode=ro", uri=True)  # never written
        conn.row_factory = sqlite3.Row
        if _get_meet_type(conn) == "BEACH":
            print("ERROR: --sheets-pdf is pool only (beach meets use position sheets).")
            sys.exit(1)
        _make_sheets(conn, args.sheets_pdf, pcts, rng, args.max_pages, args.blank_pct)
        conn.close()
        return

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row

    meet_type = _get_meet_type(conn)
    print(f"Meet type: {meet_type}")

    dsq_pool_individual = _load_dsq_pool(conn, "I")
    dsq_pool_relay = _load_dsq_pool(conn, "R")
    if not dsq_pool_individual and not dsq_pool_relay:
        print("WARNING: no dsqitem rows found -- DSQ results will have resultstatus=3 but no dsqitemid.")

    # Rows with a real heat, no time/position yet, and no status of their own: finished-to-be
    # (NULL/0) or exhibition (4). DNS/DNF/WDR/DSQ rows are final -- never touched, so a re-run
    # (and the beach DSQ, whose swimtime stays 0) is idempotent. Validated heats are skipped.
    individual_rows = conn.execute("""
        SELECT sr.swimresultid, sr.swimeventid, sr.entrytime, sr.heatid, sr.resultstatus, st.distance, st.relaycount, e.maxentries
        FROM swimresult sr
        JOIN swimevent e ON e.swimeventid = sr.swimeventid
        JOIN heat h ON h.heatid = sr.heatid
        LEFT JOIN swimstyle st ON st.swimstyleid = e.swimstyleid
        WHERE (sr.swimtime IS NULL OR sr.swimtime = 0)
          AND (sr.resultstatus IS NULL OR sr.resultstatus IN (0, 4))
          AND sr.heatid IS NOT NULL AND sr.heatid != 0
          AND e.internalevent = 'F'
          AND COALESCE(h.racestatus, 0) != 5
    """).fetchall()

    relay_rows = conn.execute("""
        SELECT r.relayid, r.swimeventid, r.entrytime, r.heatid, r.resultstatus, st.distance, st.relaycount, e.maxentries
        FROM relay r
        JOIN swimevent e ON e.swimeventid = r.swimeventid
        JOIN heat h ON h.heatid = r.heatid
        LEFT JOIN swimstyle st ON st.swimstyleid = e.swimstyleid
        WHERE (r.swimtime IS NULL OR r.swimtime = 0)
          AND (r.resultstatus IS NULL OR r.resultstatus IN (0, 4))
          AND r.heatid IS NOT NULL AND r.heatid != 0
          AND e.internalevent = 'F'
          AND COALESCE(h.racestatus, 0) != 5
    """).fetchall()

    if meet_type == "BEACH":
        def fill(*a):
            return _fill_beach_rows(*a, noshow_pct=args.noshow_pct)
    else:
        fill = _fill_pool_rows
    ind_total, ind_dsq = fill(conn, individual_rows, pcts, dsq_pool_individual, rng,
                              "swimresult", "swimresultid", "split")
    relay_total, relay_dsq = fill(conn, relay_rows, pcts, dsq_pool_relay, rng,
                                  "relay", "relayid", "relaysplit")

    heat_ids = {row["heatid"] for row in individual_rows} | {row["heatid"] for row in relay_rows}
    event_ids = {row["swimeventid"] for row in individual_rows} | {row["swimeventid"] for row in relay_rows}
    if heat_ids:
        placeholders = ",".join("?" * len(heat_ids))
        conn.execute(f"UPDATE heat SET racestatus={HEAT_VALIDATED} WHERE heatid IN ({placeholders})", list(heat_ids))
        _stamp_event_times(conn, event_ids, rng)

    conn.commit()
    conn.close()

    print(f"  {ind_total} individual results simulated ({ind_dsq} DSQ)")
    print(f"  {relay_total} relay results simulated ({relay_dsq} DSQ)")
    print(f"  {len(heat_ids)} heats marked as validated")
    print("Done.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
