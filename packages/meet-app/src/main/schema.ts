// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif.
//
// Sauvetage Sportif is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Sauvetage Sportif is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with Sauvetage Sportif. If not, see <https://www.gnu.org/licenses/>.

/**
 * Schema DDL — extracted to avoid circular dependency between db.ts and connectionManager.ts.
 *
 * This file has NO imports from db.ts or connectionManager.ts.
 */

import type { DbBackend } from './dbBackend'
import { RS_DNS, RS_DNF, RS_DSQ } from './resultStatus'

export const SCHEMA_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS bsglobal (
    name TEXT NOT NULL DEFAULT '' PRIMARY KEY,
    data TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS swimstyle (
    swimstyleid INTEGER PRIMARY KEY,
    code TEXT, distance INTEGER, name TEXT, relaycount INTEGER,
    stroke INTEGER, sortcode INTEGER, technique INTEGER, uniqueid INTEGER,
    swimstyleguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS club (
    clubid INTEGER PRIMARY KEY,
    bonuspoints INTEGER, clubtype INTEGER, code TEXT, contactname TEXT,
    contactinternet TEXT, contactcity TEXT, contactcountry TEXT, contactemail TEXT,
    contactfax TEXT, contactphone TEXT, contactstate TEXT, contactstreet TEXT,
    contactstreet2 TEXT, contactzip TEXT, externalid TEXT, longcode TEXT,
    entryclubid INTEGER, entryemails TEXT, name TEXT, nameen TEXT, nation TEXT,
    region TEXT, shortname TEXT, shortnameen TEXT, swrid INTEGER, teamnumber INTEGER,
    clubguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS swimsession (
    swimsessionid INTEGER PRIMARY KEY,
    course INTEGER, daytime TEXT, endtime TEXT, feeathlete REAL,
    following TEXT DEFAULT 'F', lanemin INTEGER, lanemax INTEGER,
    lanesbyplace TEXT, maxentriesathlete INTEGER, maxentriesrelay INTEGER,
    name TEXT, officialmeeting TEXT, poolglobal TEXT DEFAULT 'F',
    pooltype INTEGER, remarks TEXT, remarksjury TEXT,
    roundtotenths TEXT DEFAULT 'F', sessionnumber INTEGER, startdate TEXT,
    timing INTEGER, tlmeeting TEXT, touchpadmode INTEGER,
    warmupfrom TEXT, warmupuntil TEXT,
    swimsessionguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS athlete (
    athleteid INTEGER PRIMARY KEY,
    clubid INTEGER REFERENCES club(clubid),
    firstname TEXT, firstname_upper TEXT, gender INTEGER, lastname TEXT,
    lastname_upper TEXT, nameprefix TEXT, birthdate TEXT, domicile TEXT,
    externalid TEXT, firstnameen TEXT, handicapex TEXT, handicaps INTEGER,
    handicapsb INTEGER, handicapsm INTEGER, lastnameen TEXT, license TEXT,
    nation TEXT, sdmsid INTEGER, status INTEGER, swimlevel TEXT,
    swrid INTEGER, swrhashkey INTEGER, clubcode2 TEXT, coachname TEXT,
    schoolyear TEXT, middlename TEXT, middlenameen TEXT,
    athleteguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS swimevent (
    swimeventid INTEGER PRIMARY KEY,
    comment TEXT, daytime TEXT, duration TEXT,
    entrytimeconversion INTEGER, entrytimepercent INTEGER,
    eventnumber INTEGER, externalid TEXT, fee REAL, finalorder INTEGER,
    gender INTEGER, lanemax INTEGER,
    lytentrylist INTEGER, lytstartlist INTEGER,
    lytresult2column INTEGER, lytresult2split INTEGER,
    lytresult4split INTEGER, lytresultnosplit INTEGER, lytresulthtml INTEGER,
    masters TEXT DEFAULT 'F', maxentries INTEGER,
    pfineignore TEXT DEFAULT 'F', preveventid INTEGER,
    qualbyplace INTEGER, round INTEGER,
    seedbonuslast TEXT DEFAULT 'F', seedexhlast TEXT DEFAULT 'F',
    seedlateentrylast TEXT DEFAULT 'F', seedingglobal TEXT DEFAULT 'F',
    singleheats INTEGER, sortcode INTEGER,
    splashmecanedit TEXT DEFAULT 'F', sponsor TEXT,
    swimsessionid INTEGER REFERENCES swimsession(swimsessionid),
    swimstyleid INTEGER REFERENCES swimstyle(swimstyleid),
    twoperlane TEXT DEFAULT 'F',
    roundname TEXT, combineagegroups TEXT DEFAULT 'F',
    roundone TEXT, internalevent TEXT DEFAULT 'F',
    swimeventguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER,
    starttimeeff TEXT, officialat TEXT, revised TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS agegroup (
    agegroupid INTEGER PRIMARY KEY,
    agebytotal TEXT DEFAULT 'F', agemax INTEGER, agemax2 INTEGER,
    agemin INTEGER, agemin2 INTEGER, allofficial TEXT DEFAULT 'F',
    athletestatuses INTEGER, clubids TEXT, code TEXT, externalid TEXT,
    fastheatcount INTEGER, forceprelim TEXT DEFAULT 'F', gender INTEGER,
    handicaps TEXT, heatcount INTEGER, heatqualipriority TEXT,
    levelmax TEXT, levelmin TEXT, name TEXT, nationality TEXT,
    nationregions TEXT, resultcount INTEGER, scoretype INTEGER,
    seedwithtsonly TEXT DEFAULT 'F', sortcode INTEGER,
    swimeventid INTEGER REFERENCES swimevent(swimeventid) ON DELETE CASCADE,
    swimlevels TEXT, useformedals TEXT DEFAULT 'F',
    useforscoring TEXT DEFAULT 'F', winnertitle TEXT,
    foreigncount INTEGER, finalseedtype INTEGER,
    afinal8lanes TEXT DEFAULT 'F',
    agegroupguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS heat (
    heatid INTEGER PRIMARY KEY,
    agegroupid INTEGER, agegrouporder INTEGER, daytime TEXT,
    finalcode TEXT, heatnumber INTEGER, racestatus INTEGER,
    remarks TEXT, sortcode INTEGER,
    swimeventid INTEGER REFERENCES swimevent(swimeventid) ON DELETE CASCADE,
    name TEXT, seedeventid INTEGER, code TEXT,
    reservecount INTEGER, foreigncount INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS swimresult (
    swimresultid INTEGER PRIMARY KEY,
    athleteid INTEGER REFERENCES athlete(athleteid),
    swrabestid INTEGER, swrabesttime INTEGER, swrsbestid INTEGER, swrsbesttime INTEGER,
    agegroupid INTEGER, backuptime1 INTEGER, backuptime2 INTEGER, backuptime3 INTEGER,
    bonusentry TEXT DEFAULT 'F', comment TEXT, dsqitemid INTEGER,
    dsqdaytime TEXT, dsqnotified TEXT DEFAULT 'F', dsqnumber INTEGER,
    entrycourse INTEGER, entrytime INTEGER, finalfix TEXT DEFAULT 'F',
    finishjudge INTEGER, heatid INTEGER,
    infocode TEXT, lane INTEGER, lateentry TEXT DEFAULT 'F',
    mpoints INTEGER, padtime INTEGER,
    qtcity TEXT, qtcourse INTEGER, qtdate TEXT, qtname TEXT,
    qtnation TEXT, qttime INTEGER, qualcode TEXT,
    reactiontime INTEGER, resultstatus INTEGER,
    swimeventid INTEGER REFERENCES swimevent(swimeventid) ON DELETE CASCADE,
    swimtime INTEGER, usetimetype INTEGER DEFAULT 0,
    dsqofficialid INTEGER, reservecode TEXT, noadvance TEXT DEFAULT 'F',
    officialsplits TEXT, qttiming INTEGER,
    swimresultguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS split (
    swimresultid INTEGER NOT NULL REFERENCES swimresult(swimresultid) ON DELETE CASCADE,
    distance INTEGER NOT NULL,
    swimtime INTEGER,
    PRIMARY KEY (swimresultid, distance)
  )`,
  `CREATE TABLE IF NOT EXISTS dsqitem (
    dsqitemid INTEGER PRIMARY KEY,
    code TEXT,
    lenexcode TEXT,
    name TEXT,
    name_en TEXT,
    options TEXT,
    sortcode INTEGER,
    appliesto TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS relay (
    relayid INTEGER PRIMARY KEY,
    clubid INTEGER REFERENCES club(clubid),
    swimeventid INTEGER REFERENCES swimevent(swimeventid) ON DELETE CASCADE,
    agegroupid INTEGER,
    heatid INTEGER,
    lane INTEGER,
    name TEXT,
    gender INTEGER,
    athletes INTEGER,
    relaycode INTEGER,
    teamnumber INTEGER,
    agemin INTEGER,
    agemax INTEGER,
    agetotal INTEGER,
    entrytime INTEGER,
    entrycourse INTEGER,
    swimtime INTEGER,
    reactiontime INTEGER,
    resultstatus INTEGER,
    dsqitemid INTEGER,
    dsqdaytime TEXT,
    dsqnotified TEXT DEFAULT 'F',
    dsqnumber INTEGER,
    dsqofficialid INTEGER,
    padtime INTEGER,
    backuptime1 INTEGER,
    backuptime2 INTEGER,
    backuptime3 INTEGER,
    usetimetype INTEGER,
    qualcode TEXT,
    infocode TEXT,
    reservecode TEXT,
    comment TEXT,
    mpoints INTEGER,
    finalfix TEXT DEFAULT 'F',
    lateentry TEXT DEFAULT 'F',
    bonusentry TEXT DEFAULT 'F',
    noadvance TEXT DEFAULT 'F',
    finishjudge INTEGER,
    officialsplits TEXT,
    qttiming INTEGER,
    qttime INTEGER,
    qtdate TEXT,
    qtcity TEXT,
    qtname TEXT,
    qtnation TEXT,
    qtcourse INTEGER,
    relayguid TEXT, isdirty TEXT DEFAULT 'F', syncmodified INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS relayposition (
    relayid INTEGER REFERENCES relay(relayid) ON DELETE CASCADE,
    relaynumber INTEGER,
    athleteid INTEGER REFERENCES athlete(athleteid),
    reactiontime INTEGER,
    resultstatus INTEGER,
    qttiming INTEGER,
    qttime INTEGER,
    qtdate TEXT,
    qtcity TEXT,
    qtname TEXT,
    qtnation TEXT,
    qtcourse INTEGER,
    qtislap TEXT DEFAULT 'F'
  )`,
  `CREATE TABLE IF NOT EXISTS relaysplit (
    relayid INTEGER NOT NULL REFERENCES relay(relayid) ON DELETE CASCADE,
    distance INTEGER NOT NULL,
    swimtime INTEGER,
    PRIMARY KEY (relayid, distance)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_relay_club ON relay (clubid)`,
  `CREATE INDEX IF NOT EXISTS ix_relay_swimevent ON relay (swimeventid)`,
  `CREATE INDEX IF NOT EXISTS ix_relayposition_athlete ON relayposition (athleteid)`,
  `CREATE INDEX IF NOT EXISTS ix_relayposition_relay ON relayposition (relayid)`,
  `CREATE TABLE IF NOT EXISTS recordlist (
    recordlistid INTEGER PRIMARY KEY,
    agegroups TEXT,
    code TEXT,
    lenexcode TEXT,
    name TEXT,
    nationregion TEXT,
    shortname TEXT,
    sortcode INTEGER,
    splashmecode TEXT,
    updatemode INTEGER,
    agecacltype INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS recordagegroup (
    recordagegroupid INTEGER PRIMARY KEY,
    agemax INTEGER,
    agemin INTEGER,
    agetype INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS recordlistagegroup (
    recordlistid INTEGER REFERENCES recordlist(recordlistid) ON DELETE CASCADE,
    recordagegroupid INTEGER REFERENCES recordagegroup(recordagegroupid) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS record (
    recordid INTEGER PRIMARY KEY,
    recordlistid INTEGER REFERENCES recordlist(recordlistid) ON DELETE CASCADE,
    recordagegroupid INTEGER REFERENCES recordagegroup(recordagegroupid) ON DELETE CASCADE,
    agegroup INTEGER,
    birthdate TEXT,
    clubcode TEXT,
    clubname TEXT,
    clubnation TEXT,
    course INTEGER,
    firstname TEXT,
    gender INTEGER,
    handicap INTEGER,
    lastname TEXT,
    meetcity TEXT,
    meetdate TEXT,
    meetname TEXT,
    meetnation TEXT,
    nameprefix TEXT,
    resultid INTEGER,
    swimeventid INTEGER,
    swimstyleid INTEGER,
    swimtime INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS recordposition (
    birthdate TEXT,
    firstname TEXT,
    gender INTEGER,
    lastname TEXT,
    nameprefix TEXT,
    recordid INTEGER REFERENCES record(recordid) ON DELETE CASCADE,
    relaynumber INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS ix_record_recordlist_swimstyle ON record (recordlistid, swimstyleid, course)`,
]

/**
 * Columns added to SCHEMA_DDL after databases already existed. `CREATE TABLE IF NOT EXISTS` is a
 * no-op once the table exists, so it never backfills a newly added column onto an existing
 * database (SQLite dev databases, or a Postgres database meet-app itself created before the
 * column was added — not one a real Splash instance created, since Splash's own native schema
 * already has these columns). Bit us once already with dsqitem.name_en (backfilled only for
 * Postgres, in connectionManager.ts's connectToPg) and again with agegroup.afinal8lanes (not
 * backfilled anywhere, causing "no such column: afinal8lanes" on `.smb` export against an
 * existing meet-app database). ADD COLUMN has no portable IF NOT EXISTS across SQLite versions,
 * so each is wrapped to ignore a "column already exists" failure rather than relying on that.
 */
const COLUMN_BACKFILLS: Array<{ table: string; ddl: string }> = [
  { table: 'agegroup', ddl: `ALTER TABLE agegroup ADD COLUMN afinal8lanes TEXT DEFAULT 'F'` },
  // Our own DSQ columns, not in Splash's dsqitem: bilingual names, applies-to tag (dsqCodes.ts)
  { table: 'dsqitem', ddl: `ALTER TABLE dsqitem ADD COLUMN name_en TEXT` },
  { table: 'dsqitem', ddl: `ALTER TABLE dsqitem ADD COLUMN appliesto TEXT` },
  // Splash 11.85709 (2026-11) sync columns: <table>guid (uuid on Splash's Postgres), isdirty,
  // syncmodified; plus swimevent's starttimeeff/officialat/revised. Splash-created databases
  // already have them (these then no-op); meet-app's own SQLite/Postgres databases get them here.
  { table: 'swimstyle', ddl: `ALTER TABLE swimstyle ADD COLUMN swimstyleguid TEXT` },
  { table: 'swimstyle', ddl: `ALTER TABLE swimstyle ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'swimstyle', ddl: `ALTER TABLE swimstyle ADD COLUMN syncmodified INTEGER` },
  { table: 'club', ddl: `ALTER TABLE club ADD COLUMN clubguid TEXT` },
  { table: 'club', ddl: `ALTER TABLE club ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'club', ddl: `ALTER TABLE club ADD COLUMN syncmodified INTEGER` },
  { table: 'swimsession', ddl: `ALTER TABLE swimsession ADD COLUMN swimsessionguid TEXT` },
  { table: 'swimsession', ddl: `ALTER TABLE swimsession ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'swimsession', ddl: `ALTER TABLE swimsession ADD COLUMN syncmodified INTEGER` },
  { table: 'athlete', ddl: `ALTER TABLE athlete ADD COLUMN athleteguid TEXT` },
  { table: 'athlete', ddl: `ALTER TABLE athlete ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'athlete', ddl: `ALTER TABLE athlete ADD COLUMN syncmodified INTEGER` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN swimeventguid TEXT` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN syncmodified INTEGER` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN starttimeeff TEXT` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN officialat TEXT` },
  { table: 'swimevent', ddl: `ALTER TABLE swimevent ADD COLUMN revised TEXT` },
  { table: 'agegroup', ddl: `ALTER TABLE agegroup ADD COLUMN agegroupguid TEXT` },
  { table: 'agegroup', ddl: `ALTER TABLE agegroup ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'agegroup', ddl: `ALTER TABLE agegroup ADD COLUMN syncmodified INTEGER` },
  { table: 'swimresult', ddl: `ALTER TABLE swimresult ADD COLUMN swimresultguid TEXT` },
  { table: 'swimresult', ddl: `ALTER TABLE swimresult ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'swimresult', ddl: `ALTER TABLE swimresult ADD COLUMN syncmodified INTEGER` },
  { table: 'relay', ddl: `ALTER TABLE relay ADD COLUMN relayguid TEXT` },
  { table: 'relay', ddl: `ALTER TABLE relay ADD COLUMN isdirty TEXT DEFAULT 'F'` },
  { table: 'relay', ddl: `ALTER TABLE relay ADD COLUMN syncmodified INTEGER` },
]

/** Backfill columns added to SCHEMA_DDL after databases already existed (see COLUMN_BACKFILLS). */
export function runColumnBackfills(backend: DbBackend): void {
  // Look the columns up first and only ALTER what's missing: a fresh database (and every
  // Splash-created one) already has them all, and on Postgres each failing ALTER is a costly
  // round trip — 29 of them per new database timed the PG test suites out.
  const existing = new Map<string, Set<string>>()
  const columnsOf = (table: string): Set<string> => {
    let cols = existing.get(table)
    if (!cols) {
      const rows = backend.type === 'pg'
        ? backend.prepare(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?`).all(table)
        : backend.prepare(`PRAGMA table_info(${table})`).all()
      cols = new Set((rows as Array<{ name: string }>).map(r => String(r.name).toLowerCase()))
      existing.set(table, cols)
    }
    return cols
  }
  for (const { table, ddl } of COLUMN_BACKFILLS) {
    const column = ddl.match(/ADD COLUMN (\w+)/i)?.[1]?.toLowerCase()
    try {
      if (column && columnsOf(table).has(column)) continue
    } catch { /* lookup failed — fall through to the ALTER */ }
    try { backend.exec(ddl) } catch { /* column already exists */ }
  }
}

/**
 * One-time conversion of a local SQLite database from meet-app's old private result-status
 * numbering (1=DNS, 2=DNF, 3=DSQ) to Splash's own (see resultStatus.ts). Tracked with
 * PRAGMA user_version so it runs once; a brand-new or just-restored database has no old codes
 * and is simply stamped. Postgres is shared with Splash, which always used its own codes.
 */
function migrateResultStatusCodes(backend: DbBackend): void {
  if (backend.type !== 'sqlite') return
  const row = backend.prepare(`PRAGMA user_version`).get() as { user_version: number } | undefined
  if ((row?.user_version ?? 0) >= 1) return
  for (const table of ['swimresult', 'relay']) {
    backend.exec(`UPDATE ${table} SET resultstatus = CASE resultstatus WHEN 1 THEN ${RS_DNS} WHEN 2 THEN ${RS_DNF} WHEN 3 THEN ${RS_DSQ} END WHERE resultstatus IN (1, 2, 3)`)
  }
  backend.exec(`PRAGMA user_version = 1`)
}

/** Run schema DDL on a backend (SQLite or PG). */
export function runSchemaInit(backend: DbBackend): void {
  for (const ddl of SCHEMA_DDL) {
    backend.exec(ddl)
  }
  runColumnBackfills(backend)
  migrateResultStatusCodes(backend)

  // Real Splash creates a sequence named exactly this the moment it first connects to a
  // Postgres database — nextId() (db.ts) draws every new row's id from it in PG mode, matching
  // Splash's own single-shared-id-space convention (its MDB schema has the equivalent
  // BSUIDTABLE row {NAME:'BS_GLOBAL_UID', LASTUID:<n>}). The documented normal workflow has
  // Splash connect to a shared database first (which creates this for us), but IF NOT EXISTS
  // means our own app doesn't depend on that ordering — it creates the sequence itself if it's
  // the first to connect, and harmlessly no-ops (reusing Splash's own sequence) otherwise.
  if (backend.type === 'pg') {
    try { backend.exec(`CREATE SEQUENCE IF NOT EXISTS gen_bs_global_uid`) } catch { /* created concurrently by another station */ }
  }
}