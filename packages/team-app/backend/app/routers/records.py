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

"""Admin CRUD and LENEX import for pool event record lists."""
from __future__ import annotations

import io
import json
import zipfile
import xml.etree.ElementTree as ET
from defusedxml.ElementTree import fromstring as _safe_fromstring
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import (
    COURSE_LCM,
    COURSE_SCM,
    LENEX_GENDER,
    Record,
    RecordList,
    SwimStyle,
)
from .api import require_admin

router = APIRouter(prefix="/api/records", tags=["records"])


def _parse_lenex_time_ms(s: str | None) -> int:
    """Parse LENEX swimtime 'HH:MM:SS.cc' into milliseconds."""
    if not s:
        return 0
    s = s.strip()
    if s in ("NT", "00:00:00.00", "0"):
        return 0
    try:
        parts = s.split(":")
        if len(parts) == 3:
            h, m = int(parts[0]), int(parts[1])
            sec_parts = parts[2].split(".")
            sec = int(sec_parts[0])
            cs = int((sec_parts[1] + "00")[:2]) if len(sec_parts) > 1 else 0
            return ((h * 3600) + (m * 60) + sec) * 1000 + cs * 10
        if len(parts) == 2:
            m = int(parts[0])
            sec_parts = parts[1].split(".")
            sec = int(sec_parts[0])
            cs = int((sec_parts[1] + "00")[:2]) if len(sec_parts) > 1 else 0
            return (m * 60 + sec) * 1000 + cs * 10
    except (ValueError, IndexError):
        return 0
    return 0


class RecordListIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    shortname: Optional[str] = Field(None, max_length=40)
    code: str = Field(..., min_length=1, max_length=20)
    lenexcode: str = Field("CR", max_length=20)
    nationregion: Optional[str] = Field(None, max_length=20)
    course: int = Field(COURSE_LCM)  # 1=LCM(50m), 3=SCM(25m)
    updatemode: int = Field(1, ge=0, le=3)  # 0=None, 1=All, 2=Master Only, 3=Regular Only
    sortcode: int = Field(0)


class RelayPositionIn(BaseModel):
    firstname: str = ""
    lastname: str = ""
    birthdate: Optional[str] = None
    gender: int = 1


class RecordIn(BaseModel):
    swimstyleid: int
    gender: int = Field(1, ge=1, le=3)
    agemin: Optional[int] = None
    agemax: Optional[int] = None
    agegroup_name: Optional[str] = Field(None, max_length=50)
    swimtime: int = Field(..., gt=0)
    firstname: Optional[str] = Field(None, max_length=30)
    lastname: Optional[str] = Field(None, max_length=50)
    birthdate: Optional[str] = Field(None, max_length=10)
    clubcode: Optional[str] = Field(None, max_length=10)
    clubname: Optional[str] = Field(None, max_length=80)
    clubnation: Optional[str] = Field(None, max_length=3)
    meetname: Optional[str] = Field(None, max_length=100)
    meetcity: Optional[str] = Field(None, max_length=30)
    meetdate: Optional[str] = Field(None, max_length=10)
    relay_positions: Optional[list[RelayPositionIn]] = None


def _serialize_list(rl: RecordList, count: int = 0) -> dict:
    return {
        "recordlistid": rl.recordlistid,
        "name": rl.name,
        "shortname": rl.shortname,
        "code": rl.code,
        "lenexcode": rl.lenexcode or "CR",
        "nationregion": rl.nationregion,
        "course": rl.course,
        "updatemode": rl.updatemode,
        "sortcode": rl.sortcode or 0,
        "record_count": count,
    }


def _serialize_record(r: Record, style: SwimStyle | None = None) -> dict:
    positions = None
    if r.relay_positions_json:
        try:
            positions = json.loads(r.relay_positions_json)
        except ValueError:
            positions = None
    return {
        "recordid": r.recordid,
        "recordlistid": r.recordlistid,
        "swimstyleid": r.swimstyleid,
        "swimstyle_name": style.name if style else None,
        "relaycount": style.relaycount if style else 1,
        "gender": r.gender,
        "agemin": r.agemin,
        "agemax": r.agemax,
        "agegroup_name": r.agegroup_name,
        "swimtime": r.swimtime,
        "firstname": r.firstname,
        "lastname": r.lastname,
        "birthdate": r.birthdate,
        "clubcode": r.clubcode,
        "clubname": r.clubname,
        "clubnation": r.clubnation,
        "meetname": r.meetname,
        "meetcity": r.meetcity,
        "meetdate": r.meetdate,
        "relay_positions": positions,
    }


@router.get("/swimstyles", dependencies=[Depends(require_admin)])
def list_pool_swimstyles(db: Session = Depends(get_db)):
    """Return pool swimstyles (5xx series or non-beach styles) for the record editor."""
    styles = (
        db.query(SwimStyle)
        .filter(SwimStyle.swimstyleid < 600)
        .order_by(SwimStyle.sortcode, SwimStyle.swimstyleid)
        .all()
    )
    return [
        {
            "swimstyleid": s.swimstyleid,
            "code": s.code,
            "name": s.name,
            "distance": s.distance,
            "relaycount": s.relaycount or 1,
            "stroke": s.stroke,
        }
        for s in styles
    ]


@router.get("/lists", dependencies=[Depends(require_admin)])
def get_record_lists(db: Session = Depends(get_db)):
    counts = dict(
        db.query(Record.recordlistid, func.count(Record.recordid))
        .group_by(Record.recordlistid)
        .all()
    )
    lists = db.query(RecordList).order_by(RecordList.sortcode, RecordList.recordlistid).all()
    return [_serialize_list(rl, counts.get(rl.recordlistid, 0)) for rl in lists]


@router.post("/lists", dependencies=[Depends(require_admin)])
def create_record_list(body: RecordListIn, db: Session = Depends(get_db)):
    if body.course not in (COURSE_LCM, COURSE_SCM):
        raise HTTPException(400, "course must be 1 (LCM/50m) or 3 (SCM/25m)")
    rl = RecordList(
        name=body.name.strip(),
        shortname=(body.shortname or "").strip() or None,
        code=body.code.strip(),
        lenexcode=(body.lenexcode or "CR").strip(),
        nationregion=(body.nationregion or "").strip() or None,
        course=body.course,
        updatemode=body.updatemode,
        sortcode=body.sortcode,
    )
    db.add(rl)
    db.commit()
    db.refresh(rl)
    return _serialize_list(rl, 0)


@router.put("/lists/{recordlistid}", dependencies=[Depends(require_admin)])
def update_record_list(recordlistid: int, body: RecordListIn, db: Session = Depends(get_db)):
    rl = db.get(RecordList, recordlistid)
    if not rl:
        raise HTTPException(404, "RecordList not found")
    if body.course not in (COURSE_LCM, COURSE_SCM):
        raise HTTPException(400, "course must be 1 (LCM/50m) or 3 (SCM/25m)")
    rl.name = body.name.strip()
    rl.shortname = (body.shortname or "").strip() or None
    rl.code = body.code.strip()
    rl.lenexcode = (body.lenexcode or "CR").strip()
    rl.nationregion = (body.nationregion or "").strip() or None
    rl.course = body.course
    rl.updatemode = body.updatemode
    rl.sortcode = body.sortcode
    db.commit()
    count = db.query(func.count(Record.recordid)).filter(Record.recordlistid == recordlistid).scalar() or 0
    return _serialize_list(rl, count)


@router.delete("/lists/{recordlistid}", dependencies=[Depends(require_admin)])
def delete_record_list(recordlistid: int, db: Session = Depends(get_db)):
    rl = db.get(RecordList, recordlistid)
    if not rl:
        raise HTTPException(404, "RecordList not found")
    db.delete(rl)
    db.commit()
    return {"ok": True}


@router.get("/lists/{recordlistid}/records", dependencies=[Depends(require_admin)])
def get_records_in_list(recordlistid: int, db: Session = Depends(get_db)):
    rl = db.get(RecordList, recordlistid)
    if not rl:
        raise HTTPException(404, "RecordList not found")
    rows = (
        db.query(Record, SwimStyle)
        .outerjoin(SwimStyle, SwimStyle.swimstyleid == Record.swimstyleid)
        .filter(Record.recordlistid == recordlistid)
        .order_by(SwimStyle.sortcode, Record.swimstyleid, Record.gender, Record.agemin)
        .all()
    )
    return [_serialize_record(r, style) for r, style in rows]


@router.post("/lists/{recordlistid}/records", dependencies=[Depends(require_admin)])
def create_record(recordlistid: int, body: RecordIn, db: Session = Depends(get_db)):
    if not db.get(RecordList, recordlistid):
        raise HTTPException(404, "RecordList not found")
    style = db.get(SwimStyle, body.swimstyleid)
    if not style or style.swimstyleid >= 600:
        raise HTTPException(400, "Invalid pool swimstyleid")
    r = Record(
        recordlistid=recordlistid,
        swimstyleid=body.swimstyleid,
        gender=body.gender,
        agemin=body.agemin,
        agemax=body.agemax,
        agegroup_name=(body.agegroup_name or "").strip() or None,
        swimtime=body.swimtime,
        firstname=(body.firstname or "").strip() or None,
        lastname=(body.lastname or "").strip() or None,
        birthdate=(body.birthdate or "").strip() or None,
        clubcode=(body.clubcode or "").strip() or None,
        clubname=(body.clubname or "").strip() or None,
        clubnation=(body.clubnation or "").strip() or None,
        meetname=(body.meetname or "").strip() or None,
        meetcity=(body.meetcity or "").strip() or None,
        meetdate=(body.meetdate or "").strip() or None,
        relay_positions_json=(
            json.dumps([p.model_dump() for p in body.relay_positions])
            if body.relay_positions
            else None
        ),
    )
    db.add(r)
    db.commit()
    db.refresh(r)
    return _serialize_record(r, style)


@router.put("/{recordid}", dependencies=[Depends(require_admin)])
def update_record(recordid: int, body: RecordIn, db: Session = Depends(get_db)):
    r = db.get(Record, recordid)
    if not r:
        raise HTTPException(404, "Record not found")
    style = db.get(SwimStyle, body.swimstyleid)
    if not style or style.swimstyleid >= 600:
        raise HTTPException(400, "Invalid pool swimstyleid")
    r.swimstyleid = body.swimstyleid
    r.gender = body.gender
    r.agemin = body.agemin
    r.agemax = body.agemax
    r.agegroup_name = (body.agegroup_name or "").strip() or None
    r.swimtime = body.swimtime
    r.firstname = (body.firstname or "").strip() or None
    r.lastname = (body.lastname or "").strip() or None
    r.birthdate = (body.birthdate or "").strip() or None
    r.clubcode = (body.clubcode or "").strip() or None
    r.clubname = (body.clubname or "").strip() or None
    r.clubnation = (body.clubnation or "").strip() or None
    r.meetname = (body.meetname or "").strip() or None
    r.meetcity = (body.meetcity or "").strip() or None
    r.meetdate = (body.meetdate or "").strip() or None
    r.relay_positions_json = (
        json.dumps([p.model_dump() for p in body.relay_positions])
        if body.relay_positions
        else None
    )
    db.commit()
    return _serialize_record(r, style)


@router.delete("/{recordid}", dependencies=[Depends(require_admin)])
def delete_record(recordid: int, db: Session = Depends(get_db)):
    r = db.get(Record, recordid)
    if not r:
        raise HTTPException(404, "Record not found")
    db.delete(r)
    db.commit()
    return {"ok": True}


@router.post("/import-lxf", dependencies=[Depends(require_admin)])
async def import_records_lxf(file: UploadFile = File(...), db: Session = Depends(get_db)):
    """Import <RECORDLISTS> from an uploaded .lxf or .lef XML file."""
    raw = await file.read()
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(413, "File too large (max 25MB)")
    xml_bytes: bytes | None = None
    if raw[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                for info in zf.infolist():
                    name = info.filename
                    if name.lower().endswith(".lef") or name.lower().endswith(".xml"):
                        if info.file_size > 50 * 1024 * 1024:
                            raise HTTPException(413, "Uncompressed XML too large (max 50MB)")
                        xml_bytes = zf.read(name)
                        break
        except zipfile.BadZipFile as exc:
            raise HTTPException(400, f"Invalid ZIP archive: {exc}")
    else:
        xml_bytes = raw
    if not xml_bytes:
        raise HTTPException(400, "No LENEX XML found in uploaded file")

    try:
        root = _safe_fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise HTTPException(400, f"Invalid XML: {exc}")
    except Exception as exc:
        raise HTTPException(400, f"Unsafe or invalid XML: {exc}")

    rls_elem = root.find("RECORDLISTS")
    if rls_elem is None:
        return {"lists_created": 0, "records_created": 0}

    def _safe_int(val: str | None, default: int | None = None) -> int | None:
        if val in (None, "", "-1"):
            return default
        try:
            return int(val)
        except ValueError:
            return default

    styles_by_id = {s.swimstyleid: s for s in db.query(SwimStyle).all()}
    styles_by_key = {
        (s.distance, s.relaycount or 1, s.stroke): s
        for s in styles_by_id.values()
        if s.swimstyleid < 600
    }
    stroke_map = {"FREE": 1, "BACK": 2, "BREAST": 3, "FLY": 4, "MEDLEY": 5}

    lists_by_key: dict[tuple[str, int], RecordList] = {
        (rl.name, rl.course): rl for rl in db.query(RecordList).all()
    }
    lists_created = 0
    records_created = 0

    for rl_el in rls_elem.findall("RECORDLIST"):
        course_str = (rl_el.get("course") or "LCM").upper()
        course = COURSE_SCM if course_str == "SCM" else COURSE_LCM
        rl_name = (rl_el.get("name") or rl_el.get("code") or "Records").strip()
        rl_code = (rl_el.get("code") or rl_name[:8]).strip()
        rl_type = (rl_el.get("type") or "CR").strip()
        rl_gender = LENEX_GENDER.get((rl_el.get("gender") or "M").upper(), 1)
        updatemode = _safe_int(rl_el.get("updatemode"), 1) or 1

        ag_el = rl_el.find("AGEGROUP")
        agemin = _safe_int(ag_el.get("agemin")) if ag_el is not None else None
        agemax = _safe_int(ag_el.get("agemax")) if ag_el is not None else None
        ag_name = ag_el.get("name") if ag_el is not None else None

        key = (rl_name, course)
        rl = lists_by_key.get(key)
        if not rl:
            rl = RecordList(
                name=rl_name,
                shortname=rl_el.get("shortname"),
                code=rl_code,
                lenexcode=rl_type,
                nationregion=rl_el.get("nation"),
                course=course,
                updatemode=updatemode,
            )
            db.add(rl)
            db.flush()
            lists_by_key[key] = rl
            lists_created += 1

        recs_el = rl_el.find("RECORDS")
        if recs_el is None:
            continue
        for rec_el in recs_el.findall("RECORD"):
            swimtime = _parse_lenex_time_ms(rec_el.get("swimtime"))
            if swimtime <= 0:
                continue
            ss_el = rec_el.find("SWIMSTYLE")
            if ss_el is None:
                continue
            style = None
            if ss_el.get("swimstyleid") and ss_el.get("swimstyleid").isdigit():
                cand = styles_by_id.get(int(ss_el.get("swimstyleid")))
                if cand and cand.swimstyleid < 600:
                    style = cand
            if not style:
                dist = _safe_int(ss_el.get("distance"), 0) or 0
                rc = _safe_int(ss_el.get("relaycount"), 1) or 1
                st = stroke_map.get((ss_el.get("stroke") or "FREE").upper(), 1)
                style = styles_by_key.get((dist, rc, st))
            if not style:
                continue

            ath_el = rec_el.find("ATHLETE")
            rel_el = rec_el.find("RELAY")
            club_el = (ath_el.find("CLUB") if ath_el is not None else None) or (
                rel_el.find("CLUB") if rel_el is not None else None
            )
            mi_el = rec_el.find("MEETINFO")

            positions = None
            if rel_el is not None:
                rps = rel_el.find("RELAYPOSITIONS")
                if rps is not None:
                    positions = [
                        {
                            "firstname": p.get("firstname") or "",
                            "lastname": p.get("lastname") or "",
                            "birthdate": p.get("birthdate"),
                            "gender": LENEX_GENDER.get((p.get("gender") or "M").upper(), 1),
                        }
                        for p in rps.findall("RELAYPOSITION")
                    ]

            rec = Record(
                recordlistid=rl.recordlistid,
                swimstyleid=style.swimstyleid,
                gender=rl_gender,
                agemin=agemin,
                agemax=agemax,
                agegroup_name=ag_name,
                swimtime=swimtime,
                firstname=ath_el.get("firstname") if ath_el is not None else None,
                lastname=ath_el.get("lastname") if ath_el is not None else (rel_el.get("name") if rel_el is not None else None),
                birthdate=ath_el.get("birthdate") if ath_el is not None else None,
                clubcode=club_el.get("code") if club_el is not None else None,
                clubname=club_el.get("name") if club_el is not None else None,
                clubnation=club_el.get("nation") if club_el is not None else None,
                meetname=mi_el.get("name") if mi_el is not None else None,
                meetcity=mi_el.get("city") if mi_el is not None else None,
                meetdate=mi_el.get("date") if mi_el is not None else None,
                relay_positions_json=json.dumps(positions) if positions else None,
            )
            db.add(rec)
            records_created += 1

    db.commit()
    return {"lists_created": lists_created, "records_created": records_created}
