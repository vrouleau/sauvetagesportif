# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
"""packages/meet-app/scripts/generate_results.py against a minimal meet-app-shaped DB."""
from __future__ import annotations

import sqlite3
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[4] / "packages" / "meet-app" / "scripts" / "generate_results.py"

DDL = """
CREATE TABLE bsglobal (name TEXT, data TEXT);
CREATE TABLE swimstyle (swimstyleid INTEGER PRIMARY KEY, distance INTEGER, relaycount INTEGER, name TEXT);
CREATE TABLE swimevent (swimeventid INTEGER PRIMARY KEY, swimstyleid INTEGER, internalevent TEXT,
  eventnumber INTEGER, roundname TEXT, maxentries INTEGER);
CREATE TABLE athlete (athleteid INTEGER PRIMARY KEY, clubid INTEGER, firstname TEXT, lastname TEXT);
CREATE TABLE club (clubid INTEGER PRIMARY KEY, code TEXT, name TEXT);
CREATE TABLE heat (heatid INTEGER PRIMARY KEY, racestatus INTEGER, heatnumber INTEGER, name TEXT);
CREATE TABLE dsqitem (dsqitemid INTEGER PRIMARY KEY, code TEXT, appliesto TEXT);
CREATE TABLE swimresult (swimresultid INTEGER PRIMARY KEY, swimeventid INTEGER, heatid INTEGER,
  entrytime INTEGER, swimtime INTEGER, resultstatus INTEGER, dsqitemid INTEGER, reactiontime INTEGER,
  athleteid INTEGER, lane INTEGER);
CREATE TABLE relay (relayid INTEGER PRIMARY KEY, swimeventid INTEGER, heatid INTEGER,
  entrytime INTEGER, swimtime INTEGER, resultstatus INTEGER, dsqitemid INTEGER, lane INTEGER, name TEXT, clubid INTEGER);
CREATE TABLE split (swimresultid INTEGER, distance INTEGER, swimtime INTEGER);
CREATE TABLE relaysplit (relayid INTEGER, distance INTEGER, swimtime INTEGER);
"""


def _db(tmp_path, meet_type="POOL", maxentries=None):
    path = tmp_path / "meet.db"
    con = sqlite3.connect(path)
    con.executescript(DDL)
    con.execute("INSERT INTO bsglobal VALUES ('MEET_TYPE', ?)", (meet_type,))
    con.executemany("INSERT INTO swimstyle VALUES (?,?,?,?)", [(1, 200, 1, "200m Obstacles"), (2, 50, 4, "4x50m Relais")])
    con.executemany("INSERT INTO swimevent VALUES (?,?,'F',?,NULL,?)", [(10, 1, 1, maxentries), (20, 2, 2, None)])
    con.executemany("INSERT INTO heat VALUES (?,?,?,NULL)", [(100, 2, 1), (200, 2, 1), (300, 5, 2)])
    con.execute("INSERT INTO dsqitem VALUES (1,'7','I'), (2,'9','R')")
    rows = [(i, 10, 100, 120000, None, None) for i in range(1, 41)]
    rows += [(41, 10, 100, 120000, 0, 4),      # exhibition: keeps status 4
             (42, 10, 100, 120000, 0, 3),      # already DNS: untouched
             (43, 10, 300, 120000, 0, None)]   # validated heat: untouched
    con.executemany("INSERT INTO swimresult (swimresultid, swimeventid, heatid, entrytime, swimtime, resultstatus, "
                    "lane, athleteid) VALUES (?,?,?,?,?,?,?,?)", [r + (i + 1, 1) for i, r in enumerate(rows)])
    con.execute("INSERT INTO club VALUES (1, 'CNQ', 'Club Un')")
    con.execute("INSERT INTO athlete VALUES (1, 1, 'Alice', 'Test')")
    con.executemany("INSERT INTO relay (relayid, swimeventid, heatid, entrytime, lane, clubid) VALUES (?,20,200,90000,?,1)",
                    [(i, i) for i in range(1, 6)])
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


def _beach_positions(db):
    return [t for (t,) in _q(db, "SELECT swimtime FROM swimresult WHERE heatid=100 AND swimeventid=10 "
                                 "AND resultstatus IN (0,4) AND swimtime > 0 ORDER BY swimtime")]


def test_beach_trims_to_maxentries_with_positions_one_to_maxentries(tmp_path):
    db = _db(tmp_path, "BEACH", maxentries=8)
    out = _run(db, "--dsq-pct", "0", "--dns-pct", "0", "--dnf-pct", "0", "--noshow-pct", "0").stdout
    # 40 plain entries + 1 exhibition (keeps its status, takes a place) for 8 places: 8 ranked, the rest DNS
    assert _beach_positions(db) == [i * 1000 for i in range(1, 9)]
    assert _q(db, "SELECT COUNT(*) FROM swimresult WHERE heatid=100 AND resultstatus=3")[0][0] == 41 - 8 + 1  # + the earlier DNS (42)
    assert "more DNS trimmed" in out


def test_beach_noshows_are_made_dns_before_the_trim(tmp_path):
    db = _db(tmp_path, "BEACH", maxentries=None)   # distance 200 -> no trim, so only the no-shows are out
    _run(db, "--dsq-pct", "0", "--dns-pct", "0", "--dnf-pct", "0", "--noshow-pct", "100")
    assert _beach_positions(db) == []
    assert _q(db, "SELECT COUNT(*) FROM swimresult WHERE heatid=100 AND resultstatus=3")[0][0] == 42

    other = tmp_path / "second"
    other.mkdir()
    db2 = _db(other, "BEACH")
    _run(db2, "--dsq-pct", "0", "--dns-pct", "0", "--dnf-pct", "0", "--noshow-pct", "25")
    ranked = _beach_positions(db2)
    dns = _q(db2, "SELECT COUNT(*) FROM swimresult WHERE heatid=100 AND resultstatus=3 AND swimeventid=10")[0][0]
    assert 1 <= dns - 1 < 40 and ranked == [i * 1000 for i in range(1, len(ranked) + 1)]


def test_beach_maxentries_zero_means_no_trim(tmp_path):
    db = _db(tmp_path, "BEACH", maxentries=0)
    _run(db, "--dsq-pct", "0", "--dns-pct", "0", "--dnf-pct", "0", "--noshow-pct", "0")
    assert len(_beach_positions(db)) == 41


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_sheets_pdf_leaves_the_db_untouched_and_lists_the_expected_values(tmp_path):
    db = _db(tmp_path)
    before = _q(db, "SELECT * FROM swimresult ORDER BY 1") + _q(db, "SELECT * FROM relay ORDER BY 1")
    pdf = tmp_path / "sheets.pdf"
    res = subprocess.run([sys.executable, str(SCRIPT), str(db), "--seed", "3", "--sheets-pdf", str(pdf), "--max-pages", "0",
                          "--dsq-pct", "30", "--dns-pct", "10", "--dnf-pct", "10"],
                         capture_output=True, text=True)
    if "No Edge/Chrome" in res.stderr:
        pytest.skip("no headless browser")
    assert res.returncode == 0, res.stderr
    assert pdf.read_bytes()[:4] == b"%PDF"
    assert _q(db, "SELECT * FROM swimresult ORDER BY 1") + _q(db, "SELECT * FROM relay ORDER BY 1") == before
    truth = json.loads((tmp_path / "sheets.truth.json").read_text(encoding="utf-8"))
    assert len(truth) == 41 + 5  # every unresulted seeded lane (not the DNS row, not the validated heat)
    assert {t["status"] for t in truth} >= {"OK", "DNS", "DNF", "DSQ"}
    assert all(t["dsqCode"] in ("7", "9") for t in truth if t["status"] == "DSQ")
    assert all("chrono1" not in t for t in truth if t["status"] in ("DNS", "DNF"))


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_sheets_pdf_draws_a_random_sample_of_at_most_max_pages(tmp_path):
    db = _db(tmp_path)

    def run(seed, *extra):
        pdf = tmp_path / f"s{seed}.pdf"
        res = subprocess.run([sys.executable, str(SCRIPT), str(db), "--seed", str(seed), "--sheets-pdf", str(pdf), *extra],
                             capture_output=True, text=True)
        if "No Edge/Chrome" in res.stderr:
            pytest.skip("no headless browser")
        assert res.returncode == 0, res.stderr
        truth = json.loads((tmp_path / f"s{seed}.truth.json").read_text(encoding="utf-8"))
        return {(t["event"], t["heat"], t["lane"]) for t in truth}

    a, b = run(1, "--max-pages", "2"), run(2, "--max-pages", "2")
    assert len(a) == len(b) == 6 and a != b, "6 lanes, a different draw per seed"
    assert run(1, "--max-pages", "2") == a, "same seed, same draw"
    assert len(run(3)) == 15, "default is 5 pages"
    assert len(run(4, "--max-pages", "0")) == 46, "0 = every seeded lane"


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_sheets_pdf_prints_a_share_as_fiches_vierges(tmp_path):
    db = _db(tmp_path)
    pdf = tmp_path / "s.pdf"
    res = subprocess.run([sys.executable, str(SCRIPT), str(db), "--seed", "5", "--sheets-pdf", str(pdf),
                          "--max-pages", "0", "--blank-pct", "10"], capture_output=True, text=True)
    if "No Edge/Chrome" in res.stderr:
        pytest.skip("no headless browser")
    assert res.returncode == 0, res.stderr
    truth = json.loads((tmp_path / "s.truth.json").read_text(encoding="utf-8"))
    assert sum(1 for t in truth if t.get("blank")) == round(len(truth) * 0.10)
    off = subprocess.run([sys.executable, str(SCRIPT), str(db), "--seed", "5", "--sheets-pdf", str(pdf),
                          "--max-pages", "0", "--blank-pct", "0"], capture_output=True, text=True)
    assert off.returncode == 0, off.stderr
    assert not any(t.get("blank") for t in json.loads((tmp_path / "s.truth.json").read_text(encoding="utf-8")))
