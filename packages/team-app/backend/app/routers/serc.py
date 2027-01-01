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

"""SERC (Simulated Emergency Response Competition) API endpoints.

Teams are pulled from relay entries for the SERC event (swimstyle 530).
"""
from __future__ import annotations

import hmac
import json
import os
import secrets
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from ..database import get_db
from ..models_serc import SercConfig, SercDrawOrder, SercScore, SercDisqualification
from ..models_team import Relay, RelayPos, Member, TeamClub
from ..models import BsGlobal, SwimStyle
from .api import _resolve_role, require_organizer_or_admin

router = APIRouter(prefix="/api/serc")

# SERC swimstyle ID (configured in template_pool.lxf)
SERC_STYLE_ID = 530
_SERC_JUDGE_TOKEN_KEY = "serc_judge_token"


def _get_or_create_judge_token(db: Session) -> str:
    """Return the persistent per-installation SERC judge QR token, creating one if absent."""
    row = db.get(BsGlobal, _SERC_JUDGE_TOKEN_KEY)
    if row and row.data:
        return row.data
    token = secrets.token_urlsafe(24)
    if row:
        row.data = token
    else:
        db.add(BsGlobal(name=_SERC_JUDGE_TOKEN_KEY, data=token))
    db.commit()
    return token


def require_serc_judge_or_organizer(request: Request, db: Session = Depends(get_db)):
    """Allow organizers (via X-Club-Pin), admins (via session cookie), or pool-deck judges (via QR token)."""
    from ..auth import resolve_request_role
    role, _ = resolve_request_role(request, db)
    if role in ("admin", "organizer"):
        return
    token = request.headers.get("X-Serc-Token") or request.query_params.get("token") or ""
    if token:
        row = db.get(BsGlobal, _SERC_JUDGE_TOKEN_KEY)
        if row and row.data and hmac.compare_digest(token, row.data):
            return
    raise HTTPException(401, "SERC authentication required")

_DSQ_CODES_ENV = "DSQ_CODES_PATH"
_DSQ_CODES_FILENAME = "dsq-codes.json"


def _team_display_name(team_name: str | None, team_number: int | None, members: list[str]) -> str:
    if team_name and team_name.strip():
        return team_name.strip()
    surnames = [member.split(",", 1)[0].strip() for member in members if member]
    return "/".join(surnames) if surnames else f"Team {team_number or 1}"


def _dsq_codes_path() -> Path:
    override = os.environ.get(_DSQ_CODES_ENV)
    if override:
        return Path(override)
    # Docker image: COPY config/dsq-codes.json . lands it next to the `app`
    # package directory (see backend/Dockerfile), i.e. two levels above this
    # file (routers -> app -> /app). Mirrors age_group_rules.py's pattern.
    docker_path = Path(__file__).resolve().parent.parent.parent / _DSQ_CODES_FILENAME
    if docker_path.exists():
        return docker_path
    # Local/dev fallback: actual monorepo layout.
    return Path(__file__).resolve().parent.parent.parent.parent.parent.parent / "config" / _DSQ_CODES_FILENAME


@lru_cache(maxsize=1)
def _load_serc_dsq_codes() -> list[dict]:
    with open(_dsq_codes_path(), "r", encoding="utf-8") as f:
        data = json.load(f)
    return data.get("serc", [])


# ── Config & Judge Token ──────────────────────────────────────────────────────

@router.get("/judge-token", dependencies=[Depends(require_organizer_or_admin)])
def get_judge_token(db: Session = Depends(get_db)):
    """Return the judge QR token (organizer/admin only)."""
    return {"token": _get_or_create_judge_token(db)}


@router.get("/config", dependencies=[Depends(require_serc_judge_or_organizer)])
def get_config(db: Session = Depends(get_db)):
    """Get the current SERC configuration."""
    config = db.query(SercConfig).order_by(SercConfig.id.desc()).first()
    if not config:
        return None
    return _config_to_dict(config)


@router.post("/config", dependencies=[Depends(require_organizer_or_admin)])
def upsert_config(data: dict = Body(default={}), db: Session = Depends(get_db)):
    """Create or update SERC configuration."""
    config = db.query(SercConfig).order_by(SercConfig.id.desc()).first()
    if not config:
        config = SercConfig(created_at=datetime.utcnow().isoformat())
        db.add(config)
        db.flush()

    if "num_victims" in data:
        config.num_victims = max(1, min(16, int(data["num_victims"])))
    if "num_draws" in data:
        config.num_draws = max(1, min(6, int(data["num_draws"])))
    if "has_bystander" in data:
        config.has_bystander = 1 if data["has_bystander"] else 0
    if "overall_factors" in data:
        config.overall_factors_json = json.dumps(data["overall_factors"])
    if "bystander_factors" in data:
        config.bystander_factors_json = json.dumps(data["bystander_factors"])
    if "victim_factors" in data:
        config.victim_factors_json = json.dumps(data["victim_factors"])

    db.commit()
    return _config_to_dict(config)


# ── Teams (from relay entries) ────────────────────────────────────────────────

@router.get("/teams", dependencies=[Depends(require_serc_judge_or_organizer)])
def list_teams(db: Session = Depends(get_db)):
    """List SERC relay teams (from relays table with SERC swimstyle)."""
    # Find relay teams for the SERC swimstyle
    relays = db.query(Relay).filter(Relay.stylesid == SERC_STYLE_ID).order_by(Relay.teamnumb).all()

    teams = []
    for relay in relays:
        # Get team members
        positions = db.query(RelayPos).filter(RelayPos.relaysid == relay.relaysid).order_by(RelayPos.numb).all()
        members = []
        for pos in positions:
            if pos.membersid:
                member = db.get(Member, pos.membersid)
                if member:
                    members.append(f"{member.lastname}, {member.firstname}")
                else:
                    members.append("")
            else:
                members.append("")

        # Get club name
        club_name = ""
        if relay.clubsid:
            club = db.get(TeamClub, relay.clubsid)
            if club:
                club_name = club.name or club.code or ""

        team_name = _team_display_name(relay.name, relay.teamnumb, members)

        teams.append({
            "relay_team_id": relay.relaysid,
            "team_number": chr(64 + (relay.teamnumb or 1)),  # A, B, C...
            "name": team_name,
            "club": club_name,
            "members": members,
        })

    return teams


# ── Draw Order ────────────────────────────────────────────────────────────────

@router.get("/draw-order/{draw_number}", dependencies=[Depends(require_serc_judge_or_organizer)])
def get_draw_order(draw_number: int, db: Session = Depends(get_db)):
    """Get team order for a specific draw."""
    config = _get_config(db)
    if not config:
        return []
    orders = (
        db.query(SercDrawOrder)
        .filter(SercDrawOrder.config_id == config.id, SercDrawOrder.draw_number == draw_number)
        .order_by(SercDrawOrder.position)
        .all()
    )
    return [{"position": o.position, "relay_team_id": o.relay_team_id} for o in orders]


@router.put("/draw-order/{draw_number}", dependencies=[Depends(require_organizer_or_admin)])
def set_draw_order(draw_number: int, data: dict = Body(default={}), db: Session = Depends(get_db)):
    """Set draw order. Accepts {team_ids: [relay_team_id1, ...]}."""
    config = _get_or_create_config(db)
    team_ids = data.get("team_ids", [])

    db.query(SercDrawOrder).filter(
        SercDrawOrder.config_id == config.id,
        SercDrawOrder.draw_number == draw_number,
    ).delete()

    for pos, tid in enumerate(team_ids, start=1):
        db.add(SercDrawOrder(config_id=config.id, draw_number=draw_number, position=pos, relay_team_id=tid))
    db.commit()
    return {"ok": True, "count": len(team_ids)}


def _clear_draw_results(db: Session, config_id: int, draw_number: int) -> tuple[int, int]:
    scores_removed = db.query(SercScore).filter(
        SercScore.config_id == config_id,
        SercScore.draw_number == draw_number,
    ).delete(synchronize_session=False)
    disqualifications_removed = db.query(SercDisqualification).filter(
        SercDisqualification.config_id == config_id,
        SercDisqualification.draw_number == draw_number,
    ).delete(synchronize_session=False)
    return scores_removed, disqualifications_removed


@router.post("/draw-order/{draw_number}/randomize", dependencies=[Depends(require_organizer_or_admin)])
def randomize_draw_order(draw_number: int, db: Session = Depends(get_db)):
    """Randomize the draw order and clear results for that draw."""
    import random
    config = _get_or_create_config(db)

    relays = db.query(Relay).filter(Relay.stylesid == SERC_STYLE_ID).all()
    team_ids = [r.relaysid for r in relays]
    random.shuffle(team_ids)

    db.query(SercDrawOrder).filter(
        SercDrawOrder.config_id == config.id,
        SercDrawOrder.draw_number == draw_number,
    ).delete()

    scores_removed, disqualifications_removed = _clear_draw_results(db, config.id, draw_number)

    for pos, tid in enumerate(team_ids, start=1):
        db.add(SercDrawOrder(config_id=config.id, draw_number=draw_number, position=pos, relay_team_id=tid))
    db.commit()
    return {
        "ok": True,
        "order": team_ids,
        "scores_removed": scores_removed,
        "disqualifications_removed": disqualifications_removed,
    }


# ── Scores ────────────────────────────────────────────────────────────────────

@router.put("/score", dependencies=[Depends(require_serc_judge_or_organizer)])
def set_score(data: dict = Body(default={}), db: Session = Depends(get_db)):
    """Set a single score. Accepts {draw, relay_team_id, section, field, value}."""
    config = _get_or_create_config(db)
    draw = int(data["draw"])
    relay_team_id = int(data["relay_team_id"])
    section = data["section"]
    field = data["field"]
    value = data.get("value")

    if value is not None and value != "":
        value = float(value)
    else:
        value = None

    # Rough handling can only be 0 or -10; other fields are 0-10 in 0.5 steps
    # (mirrors SCORE_VALUES in frontend/src/pages/SercJudge.jsx, enforced there
    # client-side only until now).
    if field == "rough":
        if value is not None and value not in (0, -10, 0.0, -10.0):
            raise HTTPException(status_code=422, detail="Rough handling must be 0 or -10")
    elif value is not None:
        if value < 0 or value > 10 or abs(value * 2 - round(value * 2)) > 1e-9:
            raise HTTPException(status_code=422, detail="Score must be 0-10 in 0.5 increments")

    existing = db.query(SercScore).filter(
        SercScore.config_id == config.id,
        SercScore.draw_number == draw,
        SercScore.relay_team_id == relay_team_id,
        SercScore.section == section,
        SercScore.field == field,
    ).first()

    if value is None:
        if existing:
            db.delete(existing)
    elif existing:
        existing.value = value
    else:
        db.add(SercScore(
            config_id=config.id,
            draw_number=draw,
            relay_team_id=relay_team_id,
            section=section,
            field=field,
            value=value,
        ))
    db.commit()
    return {"ok": True}


@router.get("/scores/{draw_number}", dependencies=[Depends(require_serc_judge_or_organizer)])
def get_scores_for_draw(draw_number: int, db: Session = Depends(get_db)):
    """Get all scores for a draw, grouped by relay_team_id."""
    config = _get_config(db)
    if not config:
        return {}
    scores = db.query(SercScore).filter(
        SercScore.config_id == config.id,
        SercScore.draw_number == draw_number,
    ).all()

    result: dict = {}
    for s in scores:
        tid = str(s.relay_team_id)
        if tid not in result:
            result[tid] = {}
        if s.section not in result[tid]:
            result[tid][s.section] = {}
        result[tid][s.section][s.field] = s.value
    return result


# ── Disqualifications ────────────────────────────────────────────────────────

@router.get("/dsq-codes")
def get_dsq_codes(lang: str = Query("fr")):
    """SERC disqualification reason codes (Règlements Québec, Annexe 3 / §5.14.5)."""
    codes = _load_serc_dsq_codes()
    name_key = "name_en" if lang == "en" else "name_fr"
    return [{"code": c["code"], "name": c.get(name_key, c.get("name_fr", ""))} for c in codes]


@router.get("/disqualifications", dependencies=[Depends(require_serc_judge_or_organizer)])
def get_disqualifications(db: Session = Depends(get_db)):
    """List all recorded disqualifications for the current config."""
    config = _get_config(db)
    if not config:
        return []
    dqs = db.query(SercDisqualification).filter(SercDisqualification.config_id == config.id).all()
    return [
        {"draw": d.draw_number, "relay_team_id": d.relay_team_id, "code": d.code, "note": d.note}
        for d in dqs
    ]


@router.put("/disqualification", dependencies=[Depends(require_organizer_or_admin)])
def set_disqualification(data: dict = Body(default={}), db: Session = Depends(get_db)):
    """Disqualify (or clear the disqualification of) a team for a specific draw.

    Accepts {draw, relay_team_id, code, note}. A falsy `code` clears any
    existing disqualification for that (draw, team) instead of setting one.
    """
    config = _get_or_create_config(db)
    draw = int(data["draw"])
    relay_team_id = int(data["relay_team_id"])
    code = data.get("code")
    note = data.get("note")

    valid_codes = {c["code"] for c in _load_serc_dsq_codes()}
    if code and str(code) not in valid_codes:
        raise HTTPException(status_code=422, detail=f"Unknown SERC DSQ code: {code}")

    existing = db.query(SercDisqualification).filter(
        SercDisqualification.config_id == config.id,
        SercDisqualification.draw_number == draw,
        SercDisqualification.relay_team_id == relay_team_id,
    ).first()

    if not code:
        if existing:
            db.delete(existing)
    elif existing:
        existing.code = str(code)
        existing.note = note
    else:
        db.add(SercDisqualification(
            config_id=config.id,
            draw_number=draw,
            relay_team_id=relay_team_id,
            code=str(code),
            note=note,
            created_at=datetime.utcnow().isoformat(),
        ))
    db.commit()
    return {"ok": True}


# ── Results ───────────────────────────────────────────────────────────────────

@router.get("/results")
def get_results(db: Session = Depends(get_db)):
    """Compute ranked results for all draws + overall."""
    config = _get_config(db)
    if not config:
        return {"draws": [], "overall": []}

    # Get teams
    relays = db.query(Relay).filter(Relay.stylesid == SERC_STYLE_ID).all()
    all_scores = db.query(SercScore).filter(SercScore.config_id == config.id).all()
    dq_map = {
        (d.draw_number, d.relay_team_id): d.code
        for d in db.query(SercDisqualification).filter(SercDisqualification.config_id == config.id).all()
    }

    # Parse factors
    overall_factors = json.loads(config.overall_factors_json) if config.overall_factors_json else {}
    bystander_factors = json.loads(config.bystander_factors_json) if config.bystander_factors_json else {}
    victim_factors = json.loads(config.victim_factors_json) if config.victim_factors_json else []

    # Index scores
    score_map: dict[tuple, float] = {}
    for s in all_scores:
        score_map[(s.draw_number, s.relay_team_id, s.section, s.field)] = s.value

    # Team info
    team_info: dict[int, dict] = {}
    for relay in relays:
        club = db.get(TeamClub, relay.clubsid) if relay.clubsid else None
        positions = db.query(RelayPos).filter(RelayPos.relaysid == relay.relaysid).order_by(RelayPos.numb).all()
        members = []
        for pos in positions:
            if pos.membersid:
                m = db.get(Member, pos.membersid)
                if m:
                    members.append(f"{m.lastname}, {m.firstname}")
        team_info[relay.relaysid] = {
            "name": _team_display_name(relay.name, relay.teamnumb, members),
            "club": club.name if club else "",
        }

    def calc_team_draw(team_id: int, draw: int) -> float:
        # A disqualified team contributes nothing for that draw — §2.4: "les
        # résultats de l'épreuve ne comprendront pas de rang ou de temps".
        if (draw, team_id) in dq_map:
            return 0.0

        def section_scores(section: str, fields: tuple[str, ...]) -> dict[str, float]:
            return {f: score_map.get((draw, team_id, section, f), 0) or 0 for f in (*fields, "rough")}

        scores = {"overall": section_scores("overall", ("assessment", "control", "communication", "search", "teamwork"))}
        if config.has_bystander:
            scores["bystander"] = section_scores("bystander", ("approach", "info", "directions", "monitoring", "encouragement"))
        for vi in range(config.num_victims):
            scores[f"victim_{vi}"] = section_scores(f"victim_{vi}", ("approach", "rescue", "control", "landing", "care"))

        return compute_serc_total(scores, overall_factors, bystander_factors, victim_factors, config.has_bystander, config.num_victims)

    # Per-draw results. Disqualified teams are shown (so officials can see
    # them) but excluded from ranking entirely — no rank, not just last —
    # per §2.4.
    draw_results = []
    for d in range(1, config.num_draws + 1):
        entries = []
        for relay in relays:
            disqualified = (d, relay.relaysid) in dq_map
            total = calc_team_draw(relay.relaysid, d)
            info = team_info.get(relay.relaysid, {})
            entries.append({
                "relay_team_id": relay.relaysid,
                "name": info.get("name", ""),
                "club": info.get("club", ""),
                "total": total,
                "disqualified": disqualified,
                "dsq_code": dq_map.get((d, relay.relaysid)),
            })
        ranked = sorted((e for e in entries if not e["disqualified"]), key=lambda x: x["total"], reverse=True)
        for i, e in enumerate(ranked):
            e["rank"] = i + 1
        disqualified_entries = [e for e in entries if e["disqualified"]]
        for e in disqualified_entries:
            e["rank"] = None
        draw_results.append({"draw": d, "results": ranked + disqualified_entries})

    # Overall — sums each team's per-draw totals, which already zero out any
    # disqualified draw. A team disqualified in any draw is excluded from the
    # overall ranking too (no rank, sorted last) — the single-scoring-grid UI
    # (Serc.jsx) treats "overall" as *the* results table, so it gets the same
    # no-rank treatment as a per-draw result (§2.4).
    overall = []
    for relay in relays:
        total = sum(calc_team_draw(relay.relaysid, d) for d in range(1, config.num_draws + 1))
        info = team_info.get(relay.relaysid, {})
        dq_draws = [d for d in range(1, config.num_draws + 1) if (d, relay.relaysid) in dq_map]
        overall.append({
            "relay_team_id": relay.relaysid,
            "name": info.get("name", ""),
            "club": info.get("club", ""),
            "total": round(total, 2),
            "disqualified": bool(dq_draws),
            "disqualified_draws": dq_draws,
            "dsq_code": dq_map.get((dq_draws[0], relay.relaysid)) if dq_draws else None,
        })
    ranked_overall = sorted((e for e in overall if not e["disqualified"]), key=lambda x: x["total"], reverse=True)
    for i, e in enumerate(ranked_overall):
        e["rank"] = i + 1
    disqualified_overall = [e for e in overall if e["disqualified"]]
    for e in disqualified_overall:
        e["rank"] = None
    overall = ranked_overall + disqualified_overall

    return {"draws": draw_results, "overall": overall}


# ── Helpers ───────────────────────────────────────────────────────────────────

def compute_serc_total(
    scores: dict[str, dict[str, float]],
    overall_factors: dict[str, float],
    bystander_factors: dict[str, float],
    victim_factors: list[dict[str, float]],
    has_bystander: bool,
    num_victims: int,
) -> float:
    """Weighted-total formula for one team's SERC scores: sum of raw_score *
    factor across overall/bystander/victim sections, plus a flat "rough
    handling" add per section, rounded to 2 decimals.

    `scores` is `{section: {field: value}}` — the same shape the frontend
    keeps per team (see calcTotal() in frontend/src/pages/Serc.jsx, which
    can't share this module across the Python/JS boundary but implements the
    identical formula; kept in sync via the fixture in
    tests/fixtures/serc_scoring.json, see sercScoring.test.js and
    test_serc_scoring_fixture.py).
    """
    total = 0.0
    overall = scores.get("overall", {})
    for field in ("assessment", "control", "communication", "search", "teamwork"):
        total += (overall.get(field) or 0) * overall_factors.get(field, 1)
    total += overall.get("rough") or 0

    if has_bystander:
        bystander = scores.get("bystander", {})
        for field in ("approach", "info", "directions", "monitoring", "encouragement"):
            total += (bystander.get(field) or 0) * bystander_factors.get(field, 1)
        total += bystander.get("rough") or 0

    for vi in range(num_victims):
        vf = victim_factors[vi] if vi < len(victim_factors) else {}
        victim = scores.get(f"victim_{vi}", {})
        for field in ("approach", "rescue", "control", "landing", "care"):
            total += (victim.get(field) or 0) * vf.get(field, 1)
        total += victim.get("rough") or 0

    return round(total, 2)


def _get_config(db: Session) -> SercConfig | None:
    return db.query(SercConfig).order_by(SercConfig.id.desc()).first()


def _get_or_create_config(db: Session) -> SercConfig:
    config = _get_config(db)
    if not config:
        config = SercConfig(
            num_victims=9,
            num_draws=4,
            has_bystander=1,
            overall_factors_json=json.dumps({"assessment": 1, "control": 1, "communication": 1.25, "search": 1.5, "teamwork": 1}),
            bystander_factors_json=json.dumps({"approach": 1, "info": 1, "directions": 1, "monitoring": 1, "encouragement": 1}),
            victim_factors_json=json.dumps([
                {"type": "Non Swimmer", "approach": 1.25, "rescue": 1.5, "control": 1, "landing": 1.25, "care": 1.25},
                {"type": "Non Swimmer", "approach": 1.25, "rescue": 1.25, "control": 1, "landing": 1.25, "care": 1.25},
                {"type": "Weak Swimmer", "approach": 1.25, "rescue": 1.25, "control": 1.25, "landing": 1.5, "care": 1},
                {"type": "Weak Swimmer", "approach": 1, "rescue": 1.5, "control": 1.25, "landing": 1.5, "care": 1},
                {"type": "Injured Swimmer", "approach": 1, "rescue": 1.25, "control": 1, "landing": 1.25, "care": 1.25},
                {"type": "Injured Swimmer", "approach": 1, "rescue": 1.5, "control": 1.5, "landing": 1.25, "care": 1.25},
                {"type": "Injured Swimmer", "approach": 1.5, "rescue": 1, "control": 1, "landing": 1.25, "care": 1.25},
                {"type": "Injured Swimmer", "approach": 1.25, "rescue": 1, "control": 1, "landing": 1.25, "care": 1.25},
                {"type": "Unconscious Non-Breathing", "approach": 1.5, "rescue": 1, "control": 1, "landing": 1, "care": 1.5},
            ]),
            created_at=datetime.utcnow().isoformat(),
        )
        db.add(config)
        db.commit()
    return config


def _config_to_dict(config: SercConfig) -> dict:
    return {
        "id": config.id,
        "num_victims": config.num_victims,
        "num_draws": config.num_draws,
        "has_bystander": bool(config.has_bystander),
        "overall_factors": json.loads(config.overall_factors_json) if config.overall_factors_json else {},
        "bystander_factors": json.loads(config.bystander_factors_json) if config.bystander_factors_json else {},
        "victim_factors": json.loads(config.victim_factors_json) if config.victim_factors_json else [],
    }