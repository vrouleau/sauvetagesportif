# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
"""packages/meet-app/scripts/generate_results.py against a minimal meet-app-shaped DB."""
from __future__ import annotations

import sqlite3
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[4] / "packages" / "meet-app" / "scripts" / "generate_results.py"

DDL = """
CREATE TABLE bsglobal (name TEXT, data TEXT);
CREATE TABLE swimstyle (swimstyleid INTEGER PRIMARY KEY, distance INTEGER, relaycount INTEGER);
CREATE TABLE swimevent (swimeventid INTEGER PRIMARY KEY, swimstyleid INTEGER, internalevent TEXT);
CREATE TABLE heat (heatid INTEGER PRIMARY KEY, racestatus INTEGER);
CREATE TABLE dsqitem (dsqitemid INTEGER PRIMARY KEY, appliesto TEXT);
CREATE TABLE swimresult (swimresultid INTEGER PRIMARY KEY, swimeventid INTEGER, heatid INTEGER,
  entrytime INTEGER, swimtime INTEGER, resultstatus INTEGER, dsqitemid INTEGER, reactiontime INTEGER);
CREATE TABLE relay (relayid INTEGER PRIMARY KEY, swimeventid INTEGER, heatid INTEGER,
  entrytime INTEGER, swimtime INTEGER, resultstatus INTEGER, dsqitemid INTEGER);
CREATE TABLE split (swimresultid INTEGER, distance INTEGER, swimtime INTEGER);
CREATE TABLE relaysplit (relayid INTEGER, distance INTEGER, swimtime INTEGER);
"""


def _db(tmp_path, meet_type="POOL"):
    path = tmp_path / "meet.db"
    con = sqlite3.connect(path)
    con.executescript(DDL)
    con.execute("INSERT INTO bsglobal VALUES ('MEET_TYPE', ?)", (meet_type,))
    con.executemany("INSERT INTO swimstyle VALUES (?,?,?)", [(1, 200, 1), (2, 50, 4)])
    con.executemany("INSERT INTO swimevent VALUES (?,?,'F')", [(10, 1), (20, 2)])
    con.executemany("INSERT INTO heat VALUES (?,?)", [(100, 2), (200, 2), (300, 5)])
    con.execute("INSERT INTO dsqitem VALUES (1,'I'), (2,'R')")
    rows = [(i, 10, 100, 120000, None, None) for i in range(1, 41)]
    rows += [(41, 10, 100, 120000, 0, 4),      # exhibition: keeps status 4
             (42, 10, 100, 120000, 0, 3),      # already DNS: untouched
             (43, 10, 300, 120000, 0, None)]   # validated heat: untouched
    con.executemany("INSERT INTO swimresult (swimresultid, swimeventid, heatid, entrytime, swimtime, resultstatus) "
                    "VALUES (?,?,?,?,?,?)", rows)
    con.executemany("INSERT INTO relay (relayid, swimeventid, heatid, entrytime) VALUES (?,20,200,90000)",
                    [(i,) for i in range(1, 6)])
    con.commit()
    con.close()
    return path


def _run(path, *args):
    return subprocess.run([sys.executable, str(SCRIPT), str(path), "--seed", "3", *args],
                          capture_output=True, text=True, check=True)


def _q(path, sql):
    con = sqlite3.connect(path)
    try:
        return con.execute(sql).fetchall()
    finally:
        con.close()


def test_pool_statuses_splits_and_untouched_rows(tmp_path):
    db = _db(tmp_path)
    _run(db, "--dsq-pct", "30", "--dns-pct", "10", "--dnf-pct", "10")
    assert _q(db, "SELECT resultstatus FROM swimresult WHERE swimresultid=41") == [(4,)]
    assert _q(db, "SELECT swimtime FROM swimresult WHERE swimresultid=41")[0][0] > 0
    assert _q(db, "SELECT resultstatus, swimtime FROM swimresult WHERE swimresultid=42") == [(3, 0)]
    assert _q(db, "SELECT swimtime, resultstatus FROM swimresult WHERE swimresultid=43") == [(0, None)]
    statuses = {r[0] for r in _q(db, "SELECT resultstatus FROM swimresult WHERE swimresultid<=40")}
    assert statuses <= {0, 2, 3, 5} and 2 in statuses
    # DSQ keeps its time and a reason code; DNS/DNF have none
    assert all(t > 0 and d for t, d in _q(db, "SELECT swimtime, dsqitemid FROM swimresult WHERE resultstatus=2"))
    assert all(t == 0 for (t,) in _q(db, "SELECT swimtime FROM swimresult WHERE resultstatus IN (3,5) AND swimresultid<=40"))
    # 200m swim: splits every 50m, last one = final time
    sid = _q(db, "SELECT swimresultid FROM swimresult WHERE resultstatus=0 AND swimresultid<=40 LIMIT 1")[0][0]
    splits = _q(db, f"SELECT distance, swimtime FROM split WHERE swimresultid={sid} ORDER BY distance")
    assert [d for d, _ in splits] == [50, 100, 150, 200]
    assert splits[-1][1] == _q(db, f"SELECT swimtime FROM swimresult WHERE swimresultid={sid}")[0][0]
    # relays: a split per leg
    rid = _q(db, "SELECT relayid FROM relay WHERE swimtime > 0 AND resultstatus=0 LIMIT 1")
    if rid:
        assert len(_q(db, f"SELECT 1 FROM relaysplit WHERE relayid={rid[0][0]}")) == 4
    assert _q(db, "SELECT racestatus FROM heat ORDER BY heatid") == [(5,), (5,), (5,)]


def test_rerun_is_idempotent_for_beach(tmp_path):
    db = _db(tmp_path, "BEACH")
    _run(db, "--dsq-pct", "20")
    first = _q(db, "SELECT * FROM swimresult ORDER BY swimresultid")
    out = _run(db, "--dsq-pct", "20").stdout
    assert _q(db, "SELECT * FROM swimresult ORDER BY swimresultid") == first
    assert "0 individual results" in out
    heat = [t for (t,) in _q(db, "SELECT swimtime FROM swimresult WHERE heatid=100 AND resultstatus IN (0,4) "
                                 "ORDER BY swimtime")]
    assert heat == [i * 1000 for i in range(1, len(heat) + 1)], "positions sequential and gap-free"
