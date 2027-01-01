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

"""SQLAlchemy models — Full Splash Meet Manager compatible schema.

All columns match the real Splash PostgreSQL database exactly (types, sizes).
Team-specific extra columns (pin, email, stripe, age_code, created_at) are
appended at the end of each table so Splash ignores them gracefully.
"""
from __future__ import annotations

from datetime import datetime
from sqlalchemy import (
    Column, Integer, SmallInteger, String, Text, Date, DateTime,
    Float, ForeignKey, ForeignKeyConstraint, PrimaryKeyConstraint,
    Boolean, UniqueConstraint, LargeBinary,
)
from sqlalchemy.orm import DeclarativeBase, relationship


class Base(DeclarativeBase):
    pass


# ---------------------------------------------------------------------------
# swimstyle
# ---------------------------------------------------------------------------

class SwimStyle(Base):
    __tablename__ = "swimstyle"
    swimstyleid = Column(Integer, primary_key=True)
    code = Column(String(10))
    distance = Column(SmallInteger)
    name = Column(String(50))
    relaycount = Column(SmallInteger)
    stroke = Column(SmallInteger)  # 1=Free 2=Back 3=Breast 4=Fly 5=IM 6=FreeRelay 7=MedRelay
    sortcode = Column(Integer)
    technique = Column(SmallInteger)
    uniqueid = Column(SmallInteger)


# ---------------------------------------------------------------------------
# swimsession
# ---------------------------------------------------------------------------

class SwimSession(Base):
    __tablename__ = "swimsession"
    swimsessionid = Column(Integer, primary_key=True)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"))
    course = Column(SmallInteger)  # 1=50m(LCM), 2=25yd(SCY), 3=25m(SCM)
    daytime = Column(DateTime)
    endtime = Column(DateTime)
    feeathlete = Column(Float)
    following = Column(String(1), default='F')
    lanemin = Column(SmallInteger)
    lanemax = Column(SmallInteger)
    lanesbyplace = Column(String(100))
    maxentriesathlete = Column(SmallInteger)
    maxentriesrelay = Column(SmallInteger)
    name = Column(String(100))
    officialmeeting = Column(DateTime)
    poolglobal = Column(String(1), default='F')
    pooltype = Column(SmallInteger)
    remarks = Column(Text)
    remarksjury = Column(Text)
    roundtotenths = Column(String(1), default='F')
    sessionnumber = Column(SmallInteger)
    startdate = Column(DateTime)
    timing = Column(SmallInteger)
    tlmeeting = Column(DateTime)
    touchpadmode = Column(SmallInteger)
    warmupfrom = Column(DateTime)
    warmupuntil = Column(DateTime)

    events = relationship("SwimEvent", back_populates="session")


# ---------------------------------------------------------------------------
# swimevent
# ---------------------------------------------------------------------------

class SwimEvent(Base):
    __tablename__ = "swimevent"
    __table_args__ = (
        PrimaryKeyConstraint("meetsid", "swimeventid"),
    )
    swimeventid = Column(Integer)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"), nullable=False)
    comment = Column(Text)
    daytime = Column(DateTime)
    duration = Column(DateTime)
    entrytimeconversion = Column(SmallInteger)
    entrytimepercent = Column(SmallInteger)
    eventnumber = Column(SmallInteger)
    externalid = Column(String(40))
    fee = Column(Float)
    finalorder = Column(SmallInteger)
    gender = Column(SmallInteger)  # 0=All, 1=M, 2=F, 3=Mixed (relay only)
    lanemax = Column(SmallInteger)
    lytentrylist = Column(Integer)
    lytstartlist = Column(Integer)
    lytresult2column = Column(Integer)
    lytresult2split = Column(Integer)
    lytresult4split = Column(Integer)
    lytresultnosplit = Column(Integer)
    lytresulthtml = Column(Integer)
    masters = Column(String(1), default='F')
    maxentries = Column(SmallInteger)
    pfineignore = Column(String(1), default='F')
    preveventid = Column(Integer)
    qualbyplace = Column(SmallInteger)
    round = Column(SmallInteger)  # 1=PRE, 2=SEM, 4=FIN, 5=TIM
    seedbonuslast = Column(String(1), default='F')
    seedexhlast = Column(String(1), default='F')
    seedlateentrylast = Column(String(1), default='F')
    seedingglobal = Column(String(1), default='F')
    singleheats = Column(SmallInteger)
    sortcode = Column(Integer)
    splashmecanedit = Column(String(1), default='F')
    sponsor = Column(String(50))
    swimsessionid = Column(Integer, ForeignKey("swimsession.swimsessionid"))
    swimstyleid = Column(Integer, ForeignKey("swimstyle.swimstyleid"))
    twoperlane = Column(String(1), default='F')
    roundname = Column(String(50))
    combineagegroups = Column(String(1), default='F')
    roundone = Column(String(20))
    internalevent = Column(String(1), default='F')

    session = relationship("SwimSession", back_populates="events")
    swimstyle = relationship("SwimStyle")
    agegroups = relationship(
        "AgeGroup", back_populates="event", cascade="all, delete-orphan",
        primaryjoin="and_(SwimEvent.meetsid == AgeGroup.meetsid, "
                    "SwimEvent.swimeventid == AgeGroup.swimeventid)",
    )
    heats = relationship(
        "Heat", back_populates="event", cascade="all, delete-orphan",
        primaryjoin="and_(SwimEvent.meetsid == Heat.meetsid, "
                    "SwimEvent.swimeventid == Heat.swimeventid)",
    )
    results = relationship(
        "SwimResult", back_populates="event",
        primaryjoin="and_(SwimEvent.meetsid == SwimResult.meetsid, "
                    "SwimEvent.swimeventid == SwimResult.swimeventid)",
    )


# ---------------------------------------------------------------------------
# agegroup
# ---------------------------------------------------------------------------

class AgeGroup(Base):
    __tablename__ = "agegroup"
    __table_args__ = (
        PrimaryKeyConstraint("meetsid", "agegroupid"),
        ForeignKeyConstraint(
            ["meetsid", "swimeventid"],
            ["swimevent.meetsid", "swimevent.swimeventid"],
            ondelete="CASCADE",
        ),
    )
    agegroupid = Column(Integer)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"), nullable=False)
    agebytotal = Column(String(1), default='F')
    agemax = Column(SmallInteger)
    agemax2 = Column(SmallInteger)
    agemin = Column(SmallInteger)
    agemin2 = Column(SmallInteger)
    allofficial = Column(String(1), default='F')
    athletestatuses = Column(Integer)
    clubids = Column(String(1024))
    code = Column(String(10))
    externalid = Column(String(40))
    fastheatcount = Column(SmallInteger)
    forceprelim = Column(String(1), default='F')
    gender = Column(SmallInteger)
    handicaps = Column(String(100))
    heatcount = Column(SmallInteger)
    heatqualipriority = Column(String(50))
    levelmax = Column(String(5))
    levelmin = Column(String(5))
    name = Column(String(50))
    nationality = Column(String(3))
    nationregions = Column(String(1024))
    resultcount = Column(SmallInteger)
    scoretype = Column(SmallInteger)
    seedwithtsonly = Column(String(1), default='F')
    sortcode = Column(Integer)
    swimeventid = Column(Integer)
    swimlevels = Column(String(255))
    useformedals = Column(String(1), default='F')
    useforscoring = Column(String(1), default='F')
    winnertitle = Column(String(100))
    foreigncount = Column(SmallInteger)
    finalseedtype = Column(SmallInteger)

    event = relationship("SwimEvent", back_populates="agegroups")


# ---------------------------------------------------------------------------
# swimresult
# ---------------------------------------------------------------------------

class SwimResult(Base):
    __tablename__ = "swimresult"
    swimresultid = Column(Integer, primary_key=True)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"))
    athleteid = Column(Integer, ForeignKey("members.membersid"))
    swrabestid = Column(Integer)
    swrabesttime = Column(Integer)
    swrsbestid = Column(Integer)
    swrsbesttime = Column(Integer)
    agegroupid = Column(Integer)
    backuptime1 = Column(Integer)
    backuptime2 = Column(Integer)
    backuptime3 = Column(Integer)
    bonusentry = Column(String(1), default='F')
    comment = Column(String(250))
    dsqitemid = Column(Integer)
    dsqdaytime = Column(DateTime)
    dsqnotified = Column(String(1), default='F')
    dsqnumber = Column(SmallInteger)
    entrycourse = Column(SmallInteger)
    entrytime = Column(Integer)  # ms, NULL = NT
    finalfix = Column(String(1), default='F')
    finishjudge = Column(SmallInteger)
    heatid = Column(Integer)
    infocode = Column(String(5))
    lane = Column(SmallInteger)
    lateentry = Column(String(1), default='F')
    mpoints = Column(SmallInteger)
    padtime = Column(Integer)
    qtcity = Column(String(30))
    qtcourse = Column(SmallInteger)
    qtdate = Column(DateTime)  # Splash uses TIMESTAMP
    qtname = Column(String(100))
    qtnation = Column(String(3))
    qttime = Column(Integer)  # ms
    qualcode = Column(String(2))
    reactiontime = Column(SmallInteger)
    resultstatus = Column(SmallInteger)  # NULL/0=normal, 1=DNS, 2=DNF, 3=DSQ
    swimeventid = Column(Integer)
    swimtime = Column(Integer)  # ms, NULL = not swum yet
    usetimetype = Column(SmallInteger, default=0)
    dsqofficialid = Column(Integer)
    reservecode = Column(String(20))
    noadvance = Column(String(1), default='F')
    officialsplits = Column(String(100))
    qttiming = Column(SmallInteger)
    # --- Team-specific extra columns (not in Splash) ---
    age_code = Column(String(10), default="Open")
    created_at = Column(DateTime, default=datetime.utcnow)

    member = relationship("Member", back_populates="swim_results")
    event = relationship(
        "SwimEvent", back_populates="results",
        primaryjoin="and_(SwimResult.meetsid == SwimEvent.meetsid, "
                    "SwimResult.swimeventid == SwimEvent.swimeventid)",
    )
    # viewonly: swimresult.meetsid is shared between this FK and the
    # (meetsid, swimeventid) FK behind SwimResult.event/SwimEvent.results —
    # nothing ever assigns through this relationship (every insert sets
    # meetsid/agegroupid as plain columns), so there's no real ambiguity,
    # just an ORM write-ownership warning to silence.
    agegroup = relationship(
        "AgeGroup", viewonly=True,
        primaryjoin="and_(SwimResult.meetsid == AgeGroup.meetsid, "
                    "SwimResult.agegroupid == AgeGroup.agegroupid)",
    )

    __table_args__ = (
        UniqueConstraint("meetsid", "athleteid", "swimeventid", "age_code",
                         name="uq_swimresult_entry"),
        ForeignKeyConstraint(
            ["meetsid", "swimeventid"],
            ["swimevent.meetsid", "swimevent.swimeventid"],
        ),
        ForeignKeyConstraint(
            ["meetsid", "agegroupid"],
            ["agegroup.meetsid", "agegroup.agegroupid"],
        ),
    )


# ---------------------------------------------------------------------------
# heat
# ---------------------------------------------------------------------------

class Heat(Base):
    __tablename__ = "heat"
    __table_args__ = (
        ForeignKeyConstraint(
            ["meetsid", "swimeventid"],
            ["swimevent.meetsid", "swimevent.swimeventid"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["meetsid", "agegroupid"],
            ["agegroup.meetsid", "agegroup.agegroupid"],
        ),
    )
    heatid = Column(Integer, primary_key=True)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"))
    agegroupid = Column(Integer)
    agegrouporder = Column(Integer)
    daytime = Column(DateTime)
    finalcode = Column(String(2))
    heatnumber = Column(SmallInteger)
    racestatus = Column(SmallInteger)  # 0=empty, 4=seeded, 5=validated, 8+=completed
    remarks = Column(Text)
    sortcode = Column(Integer)
    swimeventid = Column(Integer)
    name = Column(String(50))
    seedeventid = Column(Integer)
    code = Column(String(10))
    reservecount = Column(SmallInteger)
    foreigncount = Column(SmallInteger)

    event = relationship(
        "SwimEvent", back_populates="heats",
        primaryjoin="and_(Heat.meetsid == SwimEvent.meetsid, "
                    "Heat.swimeventid == SwimEvent.swimeventid)",
    )


# ---------------------------------------------------------------------------
# split
# ---------------------------------------------------------------------------

class Split(Base):
    __tablename__ = "split"
    swimresultid = Column(Integer, ForeignKey("swimresult.swimresultid", ondelete="CASCADE"), primary_key=True)
    distance = Column(SmallInteger, primary_key=True)
    swimtime = Column(Integer)


# ---------------------------------------------------------------------------
# bsglobal
# ---------------------------------------------------------------------------

class BsGlobal(Base):
    __tablename__ = "bsglobal"
    name = Column(String(50), primary_key=True, default='')
    data = Column(Text)


# ---------------------------------------------------------------------------
# meet_config (team-specific, not in Splash) — meet-scoped equivalent of
# bsglobal, for the config keys that are per-meet rather than app-level.
# See docs/CONCURRENT_MEETS_PLAN.md.
# ---------------------------------------------------------------------------

class MeetConfig(Base):
    __tablename__ = "meet_config"
    meetsid = Column(Integer, ForeignKey("meets.meetsid", ondelete="CASCADE"), primary_key=True)
    name = Column(String(50), primary_key=True)
    data = Column(Text)


# ---------------------------------------------------------------------------
# secret_links (team-specific, not in Splash)
# ---------------------------------------------------------------------------

class SecretLink(Base):
    __tablename__ = "secret_links"
    id = Column(Integer, primary_key=True)
    token = Column(String(36), unique=True, nullable=False)
    club_id = Column(Integer, ForeignKey("clubs.clubsid"), nullable=False)
    meetsid = Column(Integer, ForeignKey("meets.meetsid"))
    pin_encrypted = Column(String(200), nullable=False)
    expires_at = Column(DateTime, nullable=False)
    viewed = Column(Boolean, default=False)
    lang = Column(String(2), default="fr")
    created_at = Column(DateTime, default=datetime.utcnow)


# ---------------------------------------------------------------------------
# recordlist / record (pool event records, exported in entries LXF)
# ---------------------------------------------------------------------------

class RecordList(Base):
    __tablename__ = "recordlist"
    recordlistid = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False)
    shortname = Column(String(40))
    code = Column(String(20), nullable=False)  # short marker e.g. QC, CAN, WR
    lenexcode = Column(String(20), default="CR")  # WR, ER, NR, CR, etc.
    nationregion = Column(String(20))
    course = Column(SmallInteger, nullable=False, default=1)  # 1=LCM(50m), 3=SCM(25m)
    updatemode = Column(SmallInteger, nullable=False, default=1)  # 0=None, 1=All, 2=Master Only, 3=Regular Only
    sortcode = Column(Integer, default=0)


class Record(Base):
    __tablename__ = "record"
    recordid = Column(Integer, primary_key=True, autoincrement=True)
    recordlistid = Column(Integer, ForeignKey("recordlist.recordlistid", ondelete="CASCADE"), nullable=False)
    swimstyleid = Column(Integer, ForeignKey("swimstyle.swimstyleid"), nullable=False)
    gender = Column(SmallInteger, nullable=False, default=1)  # 1=M, 2=F, 3=Mixed
    agemin = Column(SmallInteger)  # NULL = Open
    agemax = Column(SmallInteger)  # NULL = Open
    agegroup_name = Column(String(50))
    swimtime = Column(Integer, nullable=False)  # ms
    firstname = Column(String(30))
    lastname = Column(String(50))
    birthdate = Column(String(10))  # YYYY-MM-DD
    clubcode = Column(String(10))
    clubname = Column(String(80))
    clubnation = Column(String(3))
    meetname = Column(String(100))
    meetcity = Column(String(30))
    meetdate = Column(String(10))  # YYYY-MM-DD
    relay_positions_json = Column(Text)  # JSON list of {firstname, lastname, birthdate, gender}


# ---------------------------------------------------------------------------
# Admin authentication (sessions, WebAuthn passkeys, recovery codes)
# ---------------------------------------------------------------------------

class AdminSession(Base):
    __tablename__ = "admin_sessions"
    token_hash = Column(String(64), primary_key=True)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    last_seen_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    expires_at = Column(DateTime, nullable=False)
    reauth_until = Column(DateTime, nullable=True)
    ip = Column(String(64), default="")
    user_agent = Column(String(255), default="")


class AdminPasskey(Base):
    __tablename__ = "admin_passkeys"
    id = Column(Integer, primary_key=True, autoincrement=True)
    credential_id = Column(Text, unique=True, nullable=False)
    public_key = Column(LargeBinary, nullable=False)
    sign_count = Column(Integer, nullable=False, default=0)
    name = Column(String(100), nullable=False, default="Passkey")
    transports = Column(Text, default="")
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    last_used_at = Column(DateTime, nullable=True)


class AdminRecoveryCode(Base):
    __tablename__ = "admin_recovery_codes"
    id = Column(Integer, primary_key=True, autoincrement=True)
    code_hash = Column(String(64), unique=True, nullable=False)
    used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)


class AdminWebAuthnChallenge(Base):
    __tablename__ = "admin_webauthn_challenges"
    id = Column(String(64), primary_key=True)
    challenge = Column(Text, nullable=False)
    kind = Column(String(20), nullable=False)  # register | login | reauth
    expires_at = Column(DateTime, nullable=False)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)



# ---------------------------------------------------------------------------
# Helper constants
# ---------------------------------------------------------------------------

GENDER_ALL = 0
GENDER_M = 1
GENDER_F = 2
GENDER_MIXED = 3

# LENEX GENDER attribute -> our encoding. LENEX's enum is ALL|M|F|MIXED; "X" is
# what our own exporter used to write for Mixed, still accepted on import.
# Callers pick their own default for an absent/unknown value (.get(g, default)).
LENEX_GENDER = {"ALL": GENDER_ALL, "M": GENDER_M, "F": GENDER_F, "MIXED": GENDER_MIXED, "X": GENDER_MIXED}

COURSE_LCM = 1
COURSE_SCY = 2
COURSE_SCM = 3

ROUND_PRE = 1
ROUND_SEM = 2
ROUND_FIN = 4
ROUND_TIM = 5


def gender_to_str(g: int) -> str:
    return "M" if g == GENDER_M else "F"


def gender_from_str(s: str) -> int:
    return GENDER_M if s == "M" else GENDER_F


def fee_dollars_to_cents(fee: float | None) -> int:
    if fee is None:
        return 0
    return round(fee * 100)


def fee_cents_to_dollars(cents: int | None) -> float:
    if cents is None:
        return 0.0
    return cents / 100.0