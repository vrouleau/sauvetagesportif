# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""Unit tests for pool record lists, course-filtered LXF export, and synthetic generators."""
from __future__ import annotations

import io
import random
import sys
import zipfile
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "packages" / "team-app" / "backend"))
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import generate_entries_lxf as gel  # noqa: E402
from app.export import generate_lxf  # noqa: E402
from app.meet_config import write_meetvalues, _set_meet_type, _set_meet_course  # noqa: E402
from app.models import (  # noqa: E402
    AgeGroup,
    Base,
    BsGlobal,
    COURSE_LCM,
    COURSE_SCM,
    MeetConfig,
    Record,
    RecordList,
    SwimEvent,
    SwimSession,
    SwimStyle,
)
from app.models_team import Meet, TeamClub  # noqa: E402


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()
    engine.dispose()


def _seed_pool_meet(db, *, course: int = COURSE_SCM, meet_type: str = "POOL"):
    db.add(BsGlobal(name="age_base_date", data="2026-12-31"))
    db.add(Meet(meetsid=1, name="Records Test Meet", registration_open=True))
    db.add(MeetConfig(meetsid=1, name="meet_name", data="Records Test Meet"))
    _set_meet_type(db, meet_type, meetsid=1)
    _set_meet_course(db, 1, "SCM" if course == COURSE_SCM else "LCM")
    write_meetvalues(db, 1, {"COURSE": f"I;{course}", "CITY": "S;Montreal"})
    db.add(TeamClub(clubsid=1, name="Club A", code="CA", nation="CAN", pin="111111"))
    db.add(SwimStyle(swimstyleid=501, distance=100, stroke=1, relaycount=1, name="100m Nage avec obstacles", code="ID501"))
    db.add(SwimSession(swimsessionid=1, meetsid=1, name="S1", sessionnumber=1, course=course,
                       startdate=datetime(2026, 6, 1)))
    db.add(SwimEvent(swimeventid=10, meetsid=1, swimsessionid=1, eventnumber=1, swimstyleid=501, gender=1, round=5))
    db.add(AgeGroup(agegroupid=100, meetsid=1, swimeventid=10, agemin=15, agemax=18, gender=1))
    db.flush()

    rl_scm = RecordList(name="Provincial 25m", code="QC25", lenexcode="CR", course=COURSE_SCM, updatemode=1)
    rl_lcm = RecordList(name="Provincial 50m", code="QC50", lenexcode="CR", course=COURSE_LCM, updatemode=1)
    db.add_all([rl_scm, rl_lcm])
    db.flush()

    db.add(Record(recordlistid=rl_scm.recordlistid, swimstyleid=501, gender=1, agemin=15, agemax=18,
                  swimtime=62000, firstname="Jean", lastname="Court", clubcode="CA"))
    db.add(Record(recordlistid=rl_lcm.recordlistid, swimstyleid=501, gender=1, agemin=19, agemax=None,
                  swimtime=65000, firstname="Paul", lastname="Long", clubcode="CA"))
    db.commit()


def _parse_lxf(lxf_bytes: bytes) -> ET.Element:
    with zipfile.ZipFile(io.BytesIO(lxf_bytes)) as zf:
        return ET.fromstring(zf.read("meet.lef"))


def test_generate_lxf_exports_only_matching_course_recordlists(db):
    _seed_pool_meet(db, course=COURSE_SCM, meet_type="POOL")
    root = _parse_lxf(generate_lxf(db, meetsid=1))
    rls = root.find("RECORDLISTS")
    assert rls is not None
    lists = rls.findall("RECORDLIST")
    assert len(lists) == 1
    assert lists[0].get("code") == "QC25"
    assert lists[0].get("course") == "SCM"


def test_generate_lxf_omits_recordlists_for_beach_meet(db):
    _seed_pool_meet(db, course=COURSE_SCM, meet_type="BEACH")
    root = _parse_lxf(generate_lxf(db, meetsid=1))
    assert root.find("RECORDLISTS") is None


def test_synthetic_recordlists_have_can_le_qc_and_open_19_plus():
    gen = gel.EntriesGenerator("POOL", 2, 20, season_year=2026, rng=random.Random(42))
    lists = gel.build_synthetic_record_lists(gen)
    assert [l["name"] for l in lists] == ["Canadien", "Provincial"]
    assert [l["code"] for l in lists] == ["CAN", "QC"]

    can_by_key = {
        (r["swimstyleid"], r["gender"], r["agegroup_name"]): r
        for r in lists[0]["records"]
    }
    prov_by_key = {
        (r["swimstyleid"], r["gender"], r["agegroup_name"]): r
        for r in lists[1]["records"]
    }
    assert set(can_by_key) == set(prov_by_key)
    for key, can_rec in can_by_key.items():
        assert can_rec["swimtime"] <= prov_by_key[key]["swimtime"]
        if key[2] == "Open":
            assert can_rec["agemin"] == 19
            assert can_rec["agemax"] is None
