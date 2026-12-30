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

"""Generate Lenex .lxf from registrations (swimresult rows with entrytime)."""
from __future__ import annotations

import json
import os
import zipfile
from datetime import date
from io import BytesIO
from xml.etree import ElementTree as ET

from sqlalchemy.orm import Session, joinedload
from .models import (
    SwimEvent, SwimStyle, SwimResult, AgeGroup, BsGlobal,
    SwimSession, RecordList, Record, COURSE_SCM,
    gender_to_str, fee_dollars_to_cents,
)
from .models_team import TeamClub, Member, Relay, RelayPos
from .models_team import gender_to_str as relay_gender_to_str
from .best_times import get_best_time_date
from .meet_config import (
    get_active_meetsid, _get_meet_config, _get_meet_course, _get_meet_type, _get_closure_date,
    COURSE_TO_INT, up_category_allowed,
)
from .age_group_rules import resolve_matching_age, up_category_year_shift, shift_birth_year
from .age_codes import distinct_agegroups
from .masters import EXCEPTION_MASTERS, masters_agegroup_for_age
from .lenex_meet_fields import write_meet_header, parse_typed_meetvalues, dotfile_payload


def _ms_to_lenex(ms: int | None) -> str:
    if not ms:
        return "NT"
    h = ms // 3600000
    m = (ms % 3600000) // 60000
    s = (ms % 60000) // 1000
    cs = (ms % 1000) // 10
    return f"{h:02d}:{m:02d}:{s:02d}.{cs:02d}"


_ROUND_LINK_ORDER = {"PRE": 0, "SEM": 1, "FIN": 2, "TIM": 0}

# SERC (Simulated Emergency Response Competition, swimstyleid 530) is judged and
# scored entirely within team-app (see routers/serc.py) — meet-app has no notion
# of it, so it's stripped from every LENEX export produced here.
SERC_STYLE_ID = 530


def current_meet_swimstyles(db: Session) -> list[SwimStyle]:
    """Every catalog style of the current meet's sport (pool 5xx / beach 6xx).

    The catalog is never pruned across meets, so it's filtered by meet type
    (ids never overlap, config/swimstyle-ranges.json).
    """
    styles = db.query(SwimStyle).order_by(SwimStyle.distance, SwimStyle.stroke).all()
    beach = _get_meet_type(db) == "BEACH"
    return [s for s in styles if s.swimstyleid and (s.swimstyleid >= 600) == beach]


def meetvalues_for_export(db: Session, meetsid: int | None) -> dict[str, str]:
    """The meet editor's MEETVALUES as typed {KEY: "TYPE;value"}, ready to export.

    The canonical keys win over any stale copy in the blob: NAME (meet_name),
    COURSE (meet_course), DEADLINE (closure date), MASTERS (meet_masters).
    AGEDATE travels as the LENEX <AGEDATE> element instead.
    """
    out = parse_typed_meetvalues(_get_meet_config(db, meetsid, "MEETVALUES"))
    out.pop("AGEDATE", None)
    name = _get_meet_config(db, meetsid, "meet_name")
    if name:
        out["NAME"] = f"S;{name}"
    out["COURSE"] = f"I;{COURSE_TO_INT[_get_meet_course(db, meetsid)]}"
    deadline = _get_closure_date(db, meetsid=meetsid) if meetsid else None
    if deadline:
        out["DEADLINE"] = f"D;{deadline.replace('-', '')}000000000"
    else:
        out.pop("DEADLINE", None)
    masters = _get_meet_config(db, meetsid, "meet_masters")
    if masters and "MASTERS" not in out:
        out["MASTERS"] = f"B;{masters}"
    # Legacy keys some older meets still hold (nothing writes them any more)
    for key, legacy in (("CITY", "meet_city"), ("NATION", "meet_nation")):
        if key not in out and _get_meet_config(db, meetsid, legacy):
            out[key] = f"S;{_get_meet_config(db, meetsid, legacy)}"
    return out


def _write_meetvalues_entry(z: zipfile.ZipFile, db: Session, meetsid: int | None) -> None:
    """Hidden ``.meetvalues`` dotfile: the Meet Manager settings LENEX can't
    carry (seeding, heats…, config/lenex-meet-fields.json dotfileKeys)."""
    z.writestr(".meetvalues", dotfile_payload(meetvalues_for_export(db, meetsid)))


def _write_swimstyles_entry(z: zipfile.ZipFile, db: Session) -> None:
    """Hidden ``.swimstyles`` dotfile: the full style catalog, not just the
    styles the meet's events use (LENEX only carries a SWIMSTYLE inside an
    EVENT). meet-app loads it on import so a last-minute event can use any
    style. Splash ignores dotfiles, like ``.keys``.
    """
    import json as _json
    z.writestr(".swimstyles", _json.dumps([{
        "swimstyleid": s.swimstyleid,
        "distance": s.distance or 0,
        "relaycount": s.relaycount or 1,
        "name": s.name or "",
    } for s in current_meet_swimstyles(db)]))


def _compute_preveventids(events: list[tuple]) -> dict:
    """Link prelim/semi/final rounds of the same event within one session.

    Splash has no LENEX-standard way to express this — its own exporter adds
    a proprietary `preveventid` EVENT attribute (round="FIN" -> the eventid of
    that same event's round="PRE"/"SEM" row). Without it, Splash's importer
    leaves finals unlinked (preveventid=-1), which crashes real Splash when
    the final is opened in the UI (it dereferences the link unconditionally).

    events: list of (eventid, number, gender, swimstyleid, round_str).
    Returns {eventid: preveventid}, -1 for the first round of each group.
    """
    groups: dict[tuple, list] = {}
    for eventid, number, gender, swimstyleid, round_str in events:
        groups.setdefault((number, gender, swimstyleid), []).append((eventid, round_str))
    result: dict[int, int] = {}
    for group in groups.values():
        group.sort(key=lambda item: _ROUND_LINK_ORDER.get(item[1], 0))
        prev_id = -1
        for eventid, _round_str in group:
            result[eventid] = prev_id
            prev_id = eventid
    return result


def _find_relay_event(meet_struct, relay: Relay):
    """Resolve the MeetEvent a relay team belongs to.

    relay.eventnumb is the authoritative anchor — it's set from the actual
    event's eventnumber at every relay-creation site, matching "team's
    category = the event it was created under" (docs/RELAY_TEAM_RULES.md).
    Matching by stylesid alone is ambiguous: a style can span several events
    differing only by gender/age (e.g. an Open M and Open F event using the
    same relay style), so that used to silently pick whichever one happened
    to be first in session order for every relay of that style.
    """
    candidates = [
        m_ev
        for ses in meet_struct.sessions
        for m_ev in ses.events
        if m_ev.number == relay.eventnumb
    ]
    if len(candidates) > 1:
        # Disambiguate same-number events (e.g. prelim/final sharing a number)
        by_style = [m_ev for m_ev in candidates if m_ev.swimstyleid == relay.stylesid]
        if by_style:
            candidates = by_style
    return candidates[0] if candidates else None


def _exception_code(member, entries) -> str | None:
    """<HANDICAP exception> of an athlete in the entries LXF. The Masters X comes
    from the category of this meet's registrations (the Splash transfer script finds
    Masters by it); an athlete with no individual entry keeps their remembered X (a
    relay-only Masters). Other codes (Para) are written as stored."""
    if any(e.age_code == "Masters" for e in entries):
        return EXCEPTION_MASTERS
    code = member.handicapex or None
    if code == EXCEPTION_MASTERS and entries:
        return None
    return code


def _agegroup_for_code(age_groups, age_code: str, masters: bool, age: int | None = None):
    """Pick the AgeGroup row matching the registration's age_code. A Masters entry
    goes to the athlete's 5-year Masters group (25-29 …); with no matching group, the
    first group of a Masters event, else the Open group."""
    if age_code == "Masters" or masters:
        ag = masters_agegroup_for_age(age_groups, age)
        if ag:
            return ag
        if masters:
            return age_groups[0] if age_groups else None
        age_code = "Open"
    for ag in age_groups:
        if age_code == "10-" and ag.agemax == 10:
            return ag
        if age_code == "11-12" and ag.agemin == 11 and ag.agemax == 12:
            return ag
        if age_code == "13-14" and ag.agemin == 13 and ag.agemax == 14:
            return ag
        if age_code == "15-18" and ag.agemin == 15 and ag.agemax == 18:
            return ag
        if age_code == "Open" and ag.agemin == 19 and ag.agemax == -1:
            return ag
    return None


def _add_meet_element(parent: ET.Element, db: Session, meetsid: int | None,
                      name: str, age_base_date: str) -> ET.Element:
    """MEET element with every meet editor field LENEX has a place for.

    Shared by the entries export (generate_lxf) and the structure export
    (generate_meet_lxf_from_db). The field map is config/lenex-meet-fields.json
    (MEET attributes, POOL, FACILITY, QUALIFY, CONTACT, FEES), the same one
    meet-app reads and writes, so a meet set up in either app arrives whole.
    """
    mv = meetvalues_for_export(db, meetsid)
    meet = ET.SubElement(parent, "MEET", {"name": name})
    ET.SubElement(meet, "AGEDATE", value=age_base_date, type="DATE")
    currency = _get_meet_config(db, meetsid, "meet_currency") or "CAD"
    write_meet_header(meet, mv, currency=currency)
    if not meet.get("name"):
        meet.set("name", name)
    return meet


def _meet_struct_from_db(db: Session, meetsid: int | None = None):
    """Build ParsedMeet from DB instead of requiring meet.lxf on disk."""
    from .meet_parser import ParsedMeet, MeetSession, MeetEvent, MeetAgeGroup

    meetsid = meetsid if meetsid is not None else get_active_meetsid(db)
    meet_name = _get_meet_config(db, meetsid, "meet_name")
    course = _get_meet_course(db, meetsid)

    gender_map = {0: "ALL", 1: "M", 2: "F", 3: "MIXED"}
    round_map = {1: "PRE", 2: "SEM", 4: "FIN", 5: "TIM"}

    db_sessions = (
        db.query(SwimSession)
        .filter(SwimSession.meetsid == meetsid)
        .order_by(SwimSession.sessionnumber, SwimSession.swimsessionid)
        .all()
    )
    parsed_sessions = []
    all_event_ids = {
        ev.swimeventid
        for ses in db_sessions
        for ev in ses.events
        if ev.swimstyleid != SERC_STYLE_ID
    }
    for ses in db_sessions:
        events = []
        stored_prev: dict[int, int] = {}
        for ev in sorted(ses.events, key=lambda e: e.sortcode if e.sortcode is not None else (e.eventnumber or 0)):
            if ev.swimstyleid == SERC_STYLE_ID:
                continue
            if ev.preveventid is not None and ev.preveventid > 0 and ev.preveventid in all_event_ids:
                stored_prev[ev.swimeventid] = ev.preveventid
            ag_list = [
                MeetAgeGroup(ag.agegroupid, ag.agemin or -1, ag.agemax or -1, ag.heatcount)
                for ag in distinct_agegroups(ev.agegroups)
            ]
            events.append(MeetEvent(
                eventid=ev.swimeventid,
                number=ev.eventnumber or 0,
                gender=gender_map.get(ev.gender, "MIXED"),
                round=round_map.get(ev.round, "TIM"),
                event_type="MASTERS" if ev.masters == 'T' else "",
                swimstyleid=ev.swimstyleid or 0,
                distance=(ev.swimstyle.distance if ev.swimstyle else None) or 0,
                relaycount=(ev.swimstyle.relaycount if ev.swimstyle else None) or 1,
                style_name=ev.swimstyle.name if ev.swimstyle else "",
                agegroups=ag_list,
                roundname=ev.roundname or (ev.comment if ev.swimstyleid is None else "") or "",
                is_internal=(ev.internalevent == 'T' or ev.swimstyleid is None),
                daytime=ev.daytime.strftime("%H:%M") if ev.daytime else "",
                duration=ev.duration.strftime("%H:%M") if ev.duration else "",
            ))
        preveventids = _compute_preveventids(
            [(m.eventid, m.number, m.gender, m.swimstyleid, m.round) for m in events]
        )
        for m in events:
            m.preveventid = stored_prev.get(m.eventid, preveventids[m.eventid])
        parsed_sessions.append(MeetSession(
            number=ses.sessionnumber or ses.swimsessionid,
            name=ses.name or "",
            lanemin=ses.lanemin,
            lanemax=ses.lanemax,
            date=ses.startdate.strftime("%Y-%m-%d") if ses.startdate else "",
            events=events,
        ))

    return ParsedMeet(
        meet_name=meet_name or "Inscription Export",
        course=course,
        sessions=parsed_sessions,
    )


def _write_relay_positions(parent: ET.Element, positions: list) -> None:
    """RELAYPOSITIONS > RELAYPOSITION (number, athleteid, optional entrytime)."""
    positions_xml = ET.SubElement(parent, "RELAYPOSITIONS")
    for pos in positions:
        pos_attrs: dict[str, str] = {
            "number": str(pos.numb),
            "athleteid": str(pos.membersid),
        }
        if pos.entrytime:
            pos_attrs["entrytime"] = _ms_to_lenex(pos.entrytime)
        ET.SubElement(positions_xml, "RELAYPOSITION", pos_attrs)


def _write_relay(relays_xml: ET.Element, relay: Relay, positions: list, custom_name: str | None,
                 meet_struct, db: Session) -> None:
    """One club RELAY element with its ENTRIES > ENTRY.

    RELAYPOSITIONS is written twice on purpose: under RELAY (Lenex 3.0 spec)
    and under its ENTRY, which is where meet-app's importer reads it.
    """
    # Team name: custom name, else the members' last names joined by "/"
    team_name = custom_name
    if not team_name and positions:
        names = []
        for p in positions:
            m = db.get(Member, p.membersid)
            if m:
                names.append(m.lastname or "")
        team_name = "/".join(names) if names else None

    relay_attrs: dict[str, str] = {
        "number": str(relay.teamnumb or 1),
    }
    if team_name:
        relay_attrs["name"] = team_name
    if relay.gender:
        relay_attrs["gender"] = relay_gender_to_str(relay.gender)
    if relay.minage is not None:
        relay_attrs["agemin"] = str(relay.minage)
    if relay.maxage is not None:
        relay_attrs["agemax"] = str(relay.maxage)
    relay_xml = ET.SubElement(relays_xml, "RELAY", relay_attrs)
    if positions:
        _write_relay_positions(relay_xml, positions)
    # ENTRIES — always include eventid so importers know which event the relay belongs to
    relay_entries_xml = ET.SubElement(relay_xml, "ENTRIES")
    relay_entry_attrs: dict[str, str] = {
        "entrycourse": meet_struct.course or "LCM",
    }
    if relay.entrytime:
        relay_entry_attrs["entrytime"] = _ms_to_lenex(relay.entrytime)
    if relay.resultstatus == 4:  # HC — LENEX ENTRY status "EXH" (exhibition)
        relay_entry_attrs["status"] = "EXH"
    m_ev = _find_relay_event(meet_struct, relay)
    if m_ev:
        relay_entry_attrs["eventid"] = str(m_ev.eventid)
    entry_xml = ET.SubElement(relay_entries_xml, "ENTRY", relay_entry_attrs)
    if positions:
        _write_relay_positions(entry_xml, positions)


def generate_lxf(db: Session, meetsid: int | None = None, *, include_paid_gemini: bool = False) -> bytes:
    """Generate a Lenex 3.0 .lxf zip from all registrations."""
    meetsid = meetsid if meetsid is not None else get_active_meetsid(db)
    meet_struct = _meet_struct_from_db(db, meetsid)

    cfg = db.get(BsGlobal, "age_base_date")
    age_base_date = cfg.data if cfg and cfg.data else date(date.today().year, 12, 31).isoformat()

    # Up-categorized athletes (#150): the birth year meet-app and Splash will see
    # makes them the minimum age of the category the coach chose. The member's
    # real birthdate is never changed; the results import recognises this one.
    allow_up = up_category_allowed(db, meetsid)
    season_year = int(age_base_date[:4])
    meet_type = _get_meet_type(db)

    # athleteid -> {"birthdate": real, "shifted": written}: the hidden `.upcategory`
    # entry, so meet-app can flag the shifted date (and keep it read-only).
    shifted_birthdates: dict[str, dict[str, str]] = {}

    def _real_age(member) -> int | None:
        if not member.birthdate:
            return None
        bd = member.birthdate.date() if hasattr(member.birthdate, "date") else member.birthdate
        return resolve_matching_age(bd, meet_type, season_year)

    def _entry_birthdate(member, entries) -> str:
        if not member.birthdate:
            return ""
        bd = member.birthdate.date() if hasattr(member.birthdate, "date") else member.birthdate
        if allow_up:
            age = resolve_matching_age(bd, meet_type, season_year)
            years = up_category_year_shift(age, {e.age_code for e in entries})
            if years:
                shifted = shift_birth_year(bd, -years)
                shifted_birthdates[str(member.membersid)] = {"birthdate": str(bd), "shifted": str(shifted)}
                return str(shifted)
        return str(bd)

    # Get all registrations
    regs = db.query(SwimResult).options(
        joinedload(SwimResult.member).joinedload(Member.club),
        joinedload(SwimResult.event).joinedload(SwimEvent.agegroups),
        joinedload(SwimResult.event).joinedload(SwimEvent.swimstyle),
    ).filter(SwimResult.meetsid == meetsid).all()

    # Group by club -> athlete -> entries
    clubs_map: dict[int, dict] = {}
    for reg in regs:
        member = reg.member
        club = member.club
        clubs_map.setdefault(club.clubsid, {"club": club, "athletes": {}})
        clubs_map[club.clubsid]["athletes"].setdefault(member.membersid, {"athlete": member, "entries": []})
        clubs_map[club.clubsid]["athletes"][member.membersid]["entries"].append(reg)

    # For clubs that already have at least one registration, include their remaining
    # (unregistered) members too, so late arrivals on meet day can be added straight
    # from the roster in meet-app without a re-upload. Clubs with zero registrations
    # are not pulled in — only clubs already participating in the meet.
    if clubs_map:
        participating_clubs = db.query(TeamClub).options(joinedload(TeamClub.members)).filter(
            TeamClub.clubsid.in_(clubs_map.keys())
        ).all()
        for club in participating_clubs:
            club_data = clubs_map[club.clubsid]
            for member in club.members:
                club_data["athletes"].setdefault(member.membersid, {"athlete": member, "entries": []})

    # Build XML
    root = ET.Element("LENEX", version="3.0")
    meets = ET.SubElement(root, "MEETS")
    meet = _add_meet_element(meets, db, meetsid, meet_struct.meet_name or "Inscription Export",
                             age_base_date)

    # Sessions + Events from meet structure
    sessions_xml = ET.SubElement(meet, "SESSIONS")
    for ses in meet_struct.sessions:
        ses_attrs = {
            "number": str(ses.number),
            "name": ses.name or "",
            # The session's own calendar date — NOT age_base_date (the AGEDATE), which
            # is a meet-level age-calculation reference and was being written here by
            # mistake, so imports showed the wrong session date.
            "date": ses.date or "",
            "course": meet_struct.course or "LCM",
        }
        if ses.lanemin is not None:
            ses_attrs["lanemin"] = str(ses.lanemin)
        if ses.lanemax is not None:
            ses_attrs["lanemax"] = str(ses.lanemax)
        ses_xml = ET.SubElement(sessions_xml, "SESSION", ses_attrs)
        evts_xml = ET.SubElement(ses_xml, "EVENTS")
        for idx, m_ev in enumerate(ses.events, start=1):
            ev_attrs: dict[str, str] = {
                "eventid": str(m_ev.eventid),
                "number": str(m_ev.number),
                "order": str(idx),
                "gender": m_ev.gender,
                "round": m_ev.round,
                "preveventid": str(m_ev.preveventid),
            }
            if m_ev.daytime:
                ev_attrs["daytime"] = m_ev.daytime
            if m_ev.duration:
                ev_attrs["duration"] = m_ev.duration
            if m_ev.is_masters:
                ev_attrs["type"] = "MASTERS"
            if m_ev.roundname:
                ev_attrs["name"] = m_ev.roundname
            if m_ev.is_internal:
                ev_attrs["internalevent"] = "T"
            ev_xml = ET.SubElement(evts_xml, "EVENT", ev_attrs)
            style_attrs: dict[str, str] = {
                "stroke": "UNKNOWN",
                "distance": str(m_ev.distance),
                "relaycount": str(m_ev.relaycount),
            }
            if m_ev.swimstyleid:
                style_attrs["swimstyleid"] = str(m_ev.swimstyleid)
            else:
                # Style-less events (pauses/breaks) are flagged code="ID0" so Splash
                # recognizes the SWIMSTYLE as an intentional placeholder, not a missing style.
                style_attrs["code"] = "ID0"
            if m_ev.style_name:
                style_attrs["name"] = m_ev.style_name
            ET.SubElement(ev_xml, "SWIMSTYLE", style_attrs)
            if m_ev.agegroups:
                ags_xml = ET.SubElement(ev_xml, "AGEGROUPS")
                for ag in m_ev.agegroups:
                    ag_attrs = {
                        "agegroupid": str(ag.agegroupid),
                        "agemin": str(ag.agemin),
                        "agemax": str(ag.agemax),
                    }
                    if ag.heatcount:
                        ag_attrs["heatcount"] = str(ag.heatcount)
                    ET.SubElement(ags_xml, "AGEGROUP", ag_attrs)

    clubs_xml = ET.SubElement(meet, "CLUBS")

    for club_data in clubs_map.values():
        club = club_data["club"]
        club_attrs = {
            "name": club.name,
            "code": club.code or "",
            "nation": club.nation or "CAN",
            "clubid": str(club.clubsid),
        }
        if club.region:
            club_attrs["region"] = club.region
        club_xml = ET.SubElement(clubs_xml, "CLUB", club_attrs)
        athletes_xml = ET.SubElement(club_xml, "ATHLETES")

        for ath_data in club_data["athletes"].values():
            ath = ath_data["athlete"]
            ath_xml = ET.SubElement(athletes_xml, "ATHLETE", {
                "athleteid": str(ath.membersid),
                "firstname": ath.firstname,
                "lastname": ath.lastname,
                "gender": gender_to_str(ath.gender),
                "birthdate": _entry_birthdate(ath, ath_data["entries"]),
                "license": ath.license or "",
            })
            exception = _exception_code(ath, ath_data["entries"])
            if exception:
                ET.SubElement(ath_xml, "HANDICAP", {"exception": exception})
            entries_xml = ET.SubElement(ath_xml, "ENTRIES")
            for reg in ath_data["entries"]:
                ev = reg.event
                if not ev:
                    continue
                entry_attrs = {
                    "eventid": str(ev.swimeventid),
                    "entrycourse": meet_struct.course or "LCM",
                }
                ag = _agegroup_for_code(distinct_agegroups(ev.agegroups), reg.age_code, ev.masters == "T",
                                        _real_age(ath))
                if ag:
                    entry_attrs["agegroupid"] = str(ag.agegroupid)
                if reg.entrytime:
                    entry_attrs["entrytime"] = _ms_to_lenex(reg.entrytime)
                if reg.resultstatus == 4:  # HC — LENEX ENTRY status "EXH" (exhibition)
                    entry_attrs["status"] = "EXH"
                entry_xml = ET.SubElement(entries_xml, "ENTRY", entry_attrs)
                if reg.entrytime and ev.swimstyleid:
                    # MEETINFO date = when the entry time was swum: the best time's own
                    # date when the entry time is that best time; none for a time the
                    # coach typed (we don't know when it was swum — a made-up date would
                    # trip a QUALIFY period filter in Splash/meet-app seeding). Expiry
                    # doesn't depend on it: team-app dates a typed time at meet close.
                    bt_date = get_best_time_date(db, ath.membersid, ev.swimstyleid,
                                                 meet_struct.course or "LCM",
                                                 time_ms=reg.entrytime)
                    meetinfo_attrs = {
                        "qualificationtime": _ms_to_lenex(reg.entrytime),
                        "course": meet_struct.course or "LCM",
                    }
                    if bt_date:
                        meetinfo_attrs["date"] = str(bt_date)
                    ET.SubElement(entry_xml, "MEETINFO", meetinfo_attrs)

    # ── Relay teams (RELAY/RELAYPOSITION elements per club) ────────────────
    # Query all relay teams and their positions, grouped by club
    relay_rows = (
        db.query(Relay)
        .filter(
            Relay.clubsid.isnot(None),
            Relay.meetsid == meetsid,
            Relay.stylesid != SERC_STYLE_ID,
        )
        .order_by(Relay.clubsid, Relay.stylesid, Relay.teamnumb)
        .all()
    )
    relay_pos_rows = (
        db.query(RelayPos)
        .join(Relay, RelayPos.relaysid == Relay.relaysid)
        .filter(RelayPos.membersid.isnot(None), Relay.stylesid != SERC_STYLE_ID)
        .order_by(RelayPos.relaysid, RelayPos.numb)
        .all()
    )
    # Build lookup: relaysid → list of positions
    positions_by_relay: dict[int, list[RelayPos]] = {}
    for pos in relay_pos_rows:
        positions_by_relay.setdefault(pos.relaysid, []).append(pos)

    # Group relays by club
    relays_by_club: dict[int, list[Relay]] = {}
    for relay in relay_rows:
        relays_by_club.setdefault(relay.clubsid, []).append(relay)

    # Load custom team names from relay.name column (fallback to bsglobal for backward compat)
    custom_names: dict[int, str] = {}
    for r in relay_rows:
        if r.name:
            custom_names[r.relaysid] = r.name
    missing_name_relays = [r for r in relay_rows if r.relaysid not in custom_names]
    if missing_name_relays:
        relay_name_keys = [f"relay_name_{r.relaysid}" for r in missing_name_relays]
        for cfg in db.query(BsGlobal).filter(BsGlobal.name.in_(relay_name_keys)).all():
            rid = int(cfg.name.replace("relay_name_", ""))
            custom_names[rid] = cfg.data

    # Build member lookup for relay positions (ensure all relay members are exported as athletes)
    all_relay_member_ids = {pos.membersid for pos in relay_pos_rows}
    member_ids_in_export = set()
    for club_data in clubs_map.values():
        for mid in club_data["athletes"]:
            member_ids_in_export.add(mid)
    # Members who are in relays but not in individual entries — need to be added as ATHLETE elements
    missing_member_ids = all_relay_member_ids - member_ids_in_export
    missing_members_by_club: dict[int, list] = {}
    if missing_member_ids:
        for m in db.query(Member).filter(Member.membersid.in_(missing_member_ids)).all():
            missing_members_by_club.setdefault(m.clubsid, []).append(m)

    for club_data in clubs_map.values():
        club = club_data["club"]
        club_relays = relays_by_club.get(club.clubsid)
        if not club_relays:
            continue
        # Find the CLUB xml element (already created above)
        club_xml = None
        for c_xml in clubs_xml:
            if c_xml.get("clubid") == str(club.clubsid):
                club_xml = c_xml
                break
        if club_xml is None:
            continue

        # Add relay-only members as ATHLETE elements (so athleteid refs resolve)
        extra_members = missing_members_by_club.get(club.clubsid, [])
        if extra_members:
            athletes_xml = club_xml.find("ATHLETES")
            if athletes_xml is None:
                athletes_xml = ET.SubElement(club_xml, "ATHLETES")
            for m in extra_members:
                ET.SubElement(athletes_xml, "ATHLETE", {
                    "athleteid": str(m.membersid),
                    "firstname": m.firstname or "",
                    "lastname": m.lastname or "",
                    "gender": gender_to_str(m.gender),
                    "birthdate": str(m.birthdate.date()) if m.birthdate else "",
                    "license": m.license or "",
                })

        relays_xml = ET.SubElement(club_xml, "RELAYS")
        for relay in club_relays:
            _write_relay(relays_xml, relay, positions_by_relay.get(relay.relaysid, []),
                         custom_names.get(relay.relaysid), meet_struct, db)

    # Also handle clubs that have relay data but no individual registrations
    for club_id, club_relays in relays_by_club.items():
        if club_id in clubs_map:
            continue  # Already handled above
        # Query the club
        club = db.get(TeamClub, club_id)
        if not club:
            continue
        club_attrs = {
            "name": club.name or "",
            "code": club.code or "",
            "nation": club.nation or "CAN",
            "clubid": str(club.clubsid),
        }
        if club.region:
            club_attrs["region"] = club.region
        club_xml = ET.SubElement(clubs_xml, "CLUB", club_attrs)
        # Add relay members as ATHLETE elements (so athleteid refs resolve)
        athletes_xml = ET.SubElement(club_xml, "ATHLETES")
        extra_members = missing_members_by_club.get(club_id, [])
        for m in extra_members:
            ET.SubElement(athletes_xml, "ATHLETE", {
                "athleteid": str(m.membersid),
                "firstname": m.firstname or "",
                "lastname": m.lastname or "",
                "gender": gender_to_str(m.gender),
                "birthdate": str(m.birthdate.date()) if m.birthdate else "",
                "license": m.license or "",
            })
        relays_xml = ET.SubElement(club_xml, "RELAYS")
        for relay in club_relays:
            _write_relay(relays_xml, relay, positions_by_relay.get(relay.relaysid, []),
                         custom_names.get(relay.relaysid), meet_struct, db)

    if (meet_type or "POOL").upper() != "BEACH":
        meet_course_int = COURSE_TO_INT.get((meet_struct.course or "LCM").upper(), 1)
        _append_recordlists(root, db, meet_course_int)

    xml_bytes = ET.tostring(root, encoding="unicode", xml_declaration=True).encode("utf-8")

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("meet.lef", xml_bytes)
        # Hidden dotfile carrying Gemini API keys and live-push config to
        # meet-app. Always written: its presence marks a team-app export, so
        # meet-app treats a missing live_push_secret as "live is off" and
        # clears any stale LIVE_* config (lenex.ts importLenex).
        import json as _json
        gemini_free = db.get(BsGlobal, "GEMINI_KEY_FREE")
        gemini_paid = db.get(BsGlobal, "GEMINI_KEY_PAID")
        live_secret = db.get(BsGlobal, "LIVE_PUSH_SECRET")
        live_enabled = db.get(BsGlobal, "LIVE_ENABLED")
        live_url = os.environ.get("APP_BASE_URL", "http://localhost:8001")
        keys = {}
        if gemini_free and gemini_free.data:
            keys["gemini_free"] = gemini_free.data
        # Never embed the billing-enabled paid Gemini key in non-admin organizer exports.
        if include_paid_gemini and gemini_paid and gemini_paid.data:
            keys["gemini_paid"] = gemini_paid.data
        # Only while live mode is on: a disabled secret is useless to meet-app
        # (every push gets 409) and re-enabling mints a new one anyway
        # (routers/live.py enable_live_mode), so re-export after enabling.
        if live_secret and live_secret.data and live_enabled and live_enabled.data == "T":
            keys["live_push_secret"] = live_secret.data
            keys["live_url"] = live_url
        z.writestr(".keys", _json.dumps(keys))
        _write_swimstyles_entry(z, db)
        _write_meetvalues_entry(z, db, meetsid)
        # Hidden `.upcategory` entry (#150): up-categorized athletes whose birth year
        # was shifted, by athleteid. Always written (empty = none), so a re-import
        # into meet-app clears an earlier list. Splash ignores dotfiles.
        z.writestr(".upcategory", json.dumps(shifted_birthdates, sort_keys=True))
    return buf.getvalue()


_STROKE_MAP = {1: "FREE", 2: "BACK", 3: "BREAST", 4: "FLY", 5: "MEDLEY", 6: "FREE", 7: "MEDLEY"}
# LENEX's GENDER enum is ALL|M|F|MIXED — "X" (our own former non-conformant output for
# Mixed) is no longer written, only accepted on import (lxf_to_team.py, historical_import.py).
_GENDER_MAP = {0: "ALL", 1: "M", 2: "F", 3: "MIXED"}
_ROUND_MAP = {1: "PRE", 2: "SEM", 4: "FIN", 5: "TIM"}


def _append_recordlists(root: ET.Element, db: Session, course_int: int) -> None:
    """Append LENEX <RECORDLISTS> for pool record lists matching the meet's course."""
    rls = (
        db.query(RecordList)
        .filter(RecordList.course == course_int)
        .order_by(RecordList.sortcode, RecordList.recordlistid)
        .all()
    )
    if not rls:
        return

    styles_by_id = {s.swimstyleid: s for s in db.query(SwimStyle).all()}
    course_str = "SCM" if course_int == COURSE_SCM else "LCM"
    rls_xml: ET.Element | None = None

    for rl in rls:
        recs = (
            db.query(Record)
            .filter(Record.recordlistid == rl.recordlistid)
            .order_by(Record.gender, Record.agemin, Record.agemax, Record.swimstyleid)
            .all()
        )
        if not recs:
            continue

        grouped: dict[tuple, list[Record]] = {}
        for r in recs:
            key = (r.gender, r.agemin, r.agemax, r.agegroup_name)
            grouped.setdefault(key, []).append(r)

        if rls_xml is None:
            rls_xml = ET.SubElement(root, "RECORDLISTS")

        for (gender, agemin, agemax, ag_name), group_recs in grouped.items():
            rl_attrs = {
                "name": rl.name,
                "code": rl.code,
                "type": rl.lenexcode or "CR",
                "course": course_str,
                "gender": _GENDER_MAP.get(gender, "M"),
                "updatemode": str(rl.updatemode if rl.updatemode is not None else 1),
            }
            if rl.shortname:
                rl_attrs["shortname"] = rl.shortname
            if rl.nationregion:
                rl_attrs["nation"] = rl.nationregion
            rl_xml = ET.SubElement(rls_xml, "RECORDLIST", rl_attrs)

            if agemin is not None or agemax is not None:
                ag_attrs: dict[str, str] = {}
                if agemin is not None:
                    ag_attrs["agemin"] = str(agemin)
                if agemax is not None:
                    ag_attrs["agemax"] = str(agemax)
                if ag_name:
                    ag_attrs["name"] = ag_name
                ET.SubElement(rl_xml, "AGEGROUP", ag_attrs)

            recs_xml = ET.SubElement(rl_xml, "RECORDS")
            for r in group_recs:
                style = styles_by_id.get(r.swimstyleid)
                if not style:
                    continue
                rec_xml = ET.SubElement(recs_xml, "RECORD", {
                    "swimtime": _ms_to_lenex(r.swimtime),
                    "status": "APPROVED",
                })
                ET.SubElement(rec_xml, "SWIMSTYLE", {
                    "swimstyleid": str(style.swimstyleid),
                    "distance": str(style.distance or 0),
                    "relaycount": str(style.relaycount or 1),
                    "stroke": _STROKE_MAP.get(style.stroke or 1, "FREE"),
                    "name": style.name or "",
                    "code": style.code or "",
                })
                if (style.relaycount or 1) > 1:
                    rel_attrs = {"name": r.lastname or r.clubname or ""}
                    rel_xml = ET.SubElement(rec_xml, "RELAY", rel_attrs)
                    if r.clubcode or r.clubname or r.clubnation:
                        club_attrs: dict[str, str] = {}
                        if r.clubname:
                            club_attrs["name"] = r.clubname
                        if r.clubcode:
                            club_attrs["code"] = r.clubcode
                        if r.clubnation:
                            club_attrs["nation"] = r.clubnation
                        ET.SubElement(rel_xml, "CLUB", club_attrs)
                    if r.relay_positions_json:
                        try:
                            positions = json.loads(r.relay_positions_json)
                        except ValueError:
                            positions = []
                        if positions:
                            rps_xml = ET.SubElement(rel_xml, "RELAYPOSITIONS")
                            for idx, pos in enumerate(positions, start=1):
                                p_attrs = {
                                    "number": str(idx),
                                    "firstname": pos.get("firstname") or "",
                                    "lastname": pos.get("lastname") or "",
                                    "gender": _GENDER_MAP.get(pos.get("gender", 1), "M"),
                                }
                                if pos.get("birthdate"):
                                    p_attrs["birthdate"] = pos["birthdate"]
                                ET.SubElement(rps_xml, "RELAYPOSITION", p_attrs)
                else:
                    ath_attrs = {
                        "firstname": r.firstname or "",
                        "lastname": r.lastname or "",
                        "gender": _GENDER_MAP.get(gender, "M"),
                    }
                    if r.birthdate:
                        ath_attrs["birthdate"] = r.birthdate
                    ath_xml = ET.SubElement(rec_xml, "ATHLETE", ath_attrs)
                    if r.clubcode or r.clubname or r.clubnation:
                        club_attrs = {}
                        if r.clubname:
                            club_attrs["name"] = r.clubname
                        if r.clubcode:
                            club_attrs["code"] = r.clubcode
                        if r.clubnation:
                            club_attrs["nation"] = r.clubnation
                        ET.SubElement(ath_xml, "CLUB", club_attrs)
                if r.meetname or r.meetcity or r.meetdate:
                    mi_attrs: dict[str, str] = {}
                    if r.meetname:
                        mi_attrs["name"] = r.meetname
                    if r.meetcity:
                        mi_attrs["city"] = r.meetcity
                    if r.meetdate:
                        mi_attrs["date"] = r.meetdate
                    ET.SubElement(rec_xml, "MEETINFO", mi_attrs)


def generate_meet_lxf_from_db(db: Session, meetsid: int | None = None) -> bytes:
    """Generate a meet-structure .lxf (sessions + events) from DB, no file required."""
    meetsid = meetsid if meetsid is not None else get_active_meetsid(db)
    meet_struct = _meet_struct_from_db(db, meetsid)

    cfg = db.get(BsGlobal, "age_base_date")
    age_base_date = cfg.data if cfg and cfg.data else date(date.today().year, 12, 31).isoformat()

    db_sessions = (
        db.query(SwimSession)
        .filter(SwimSession.meetsid == meetsid)
        .order_by(SwimSession.sessionnumber, SwimSession.swimsessionid)
        .all()
    )

    root = ET.Element("LENEX", version="3.0")
    meets_xml = ET.SubElement(root, "MEETS")
    meet_xml = _add_meet_element(meets_xml, db, meetsid, meet_struct.meet_name or "Meet Export",
                                 age_base_date)

    sessions_xml = ET.SubElement(meet_xml, "SESSIONS")
    for ses in db_sessions:
        # The SESSION calendar date comes from startdate; daytime is the start
        # time-of-day, not a date, so it must not be the source for @date.
        ses_date = ses.startdate.strftime("%Y-%m-%d") if ses.startdate else ""
        ses_attrs = {
            "number": str(ses.sessionnumber or ses.swimsessionid),
            "name": ses.name or "",
            "date": ses_date,
            "course": meet_struct.course or "LCM",
        }
        if ses.lanemin is not None:
            ses_attrs["lanemin"] = str(ses.lanemin)
        if ses.lanemax is not None:
            ses_attrs["lanemax"] = str(ses.lanemax)
        ses_xml = ET.SubElement(sessions_xml, "SESSION", ses_attrs)
        evts_xml = ET.SubElement(ses_xml, "EVENTS")
        all_event_ids = {
            ev.swimeventid
            for s in db_sessions
            for ev in s.events
            if ev.swimstyleid != SERC_STYLE_ID
        }
        sorted_events = [
            ev for ev in sorted(ses.events, key=lambda e: e.sortcode if e.sortcode is not None else (e.eventnumber or 0))
            if ev.swimstyleid != SERC_STYLE_ID
        ]
        preveventids = _compute_preveventids([
            (ev.swimeventid, ev.eventnumber or 0, _GENDER_MAP.get(ev.gender, "MIXED"),
             ev.swimstyleid or 0, _ROUND_MAP.get(ev.round, "TIM"))
            for ev in sorted_events
        ])
        for ev in sorted_events:
            resolved_prev = (
                ev.preveventid
                if (ev.preveventid is not None and ev.preveventid > 0 and ev.preveventid in all_event_ids)
                else preveventids[ev.swimeventid]
            )
            ev_attrs = {
                "eventid": str(ev.swimeventid),
                "number": str(ev.eventnumber or 0),
                "gender": _GENDER_MAP.get(ev.gender, "MIXED"),
                "round": _ROUND_MAP.get(ev.round, "TIM"),
                "preveventid": str(resolved_prev),
            }
            if ev.daytime:
                ev_attrs["daytime"] = ev.daytime.strftime("%H:%M")
            if ev.duration:
                ev_attrs["duration"] = ev.duration.strftime("%H:%M")
            if ev.masters == 'T':
                ev_attrs["type"] = "MASTERS"
            if ev.roundname:
                ev_attrs["name"] = ev.roundname
            elif ev.swimstyleid is None and ev.comment:
                ev_attrs["name"] = ev.comment
            if ev.internalevent == 'T' or ev.swimstyleid is None:
                ev_attrs["internalevent"] = "T"
            ev_xml = ET.SubElement(evts_xml, "EVENT", ev_attrs)
            # A swimstyle with a NULL distance/relaycount (common for lifesaving
            # styles) must not serialize as the literal "None" — str(None) would
            # otherwise land in the attribute and crash int() on re-import. Fall
            # back to 0/1.
            _style_distance = (ev.swimstyle.distance if ev.swimstyle else None) or 0
            _style_relaycount = (ev.swimstyle.relaycount if ev.swimstyle else None) or 1
            style_attrs = {
                "stroke": _STROKE_MAP.get(ev.swimstyle.stroke if ev.swimstyle else 0, "UNKNOWN"),
                "distance": str(_style_distance),
                "relaycount": str(_style_relaycount),
            }
            if ev.swimstyleid:
                style_attrs["swimstyleid"] = str(ev.swimstyleid)
            else:
                # Style-less events (pauses/breaks) are flagged code="ID0" so Splash
                # recognizes the SWIMSTYLE as an intentional placeholder, not a missing style.
                style_attrs["code"] = "ID0"
            if ev.swimstyle and ev.swimstyle.name:
                style_attrs["name"] = ev.swimstyle.name
            ET.SubElement(ev_xml, "SWIMSTYLE", style_attrs)
            if ev.agegroups:
                ags_xml = ET.SubElement(ev_xml, "AGEGROUPS")
                for ag in distinct_agegroups(ev.agegroups):
                    ag_attrs = {
                        "agegroupid": str(ag.agegroupid),
                        "agemin": str(ag.agemin if ag.agemin is not None else -1),
                        "agemax": str(ag.agemax if ag.agemax is not None else -1),
                    }
                    if ag.heatcount:
                        ag_attrs["heatcount"] = str(ag.heatcount)
                    ET.SubElement(ags_xml, "AGEGROUP", ag_attrs)

    xml_bytes = ET.tostring(root, encoding="unicode", xml_declaration=True).encode("utf-8")
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("meet.lef", xml_bytes)
        _write_swimstyles_entry(z, db)
        _write_meetvalues_entry(z, db, meetsid)
    return buf.getvalue()