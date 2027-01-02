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

import { assignLateBeachNumber } from './beachNumber'
import { RS_DSQ, RS_EXH, RS_DNS, RS_WDR, decodeResultStatus, encodeResultStatus } from './resultStatus'
import { planQualification, FINAL_LETTERS } from './finalQualification'
import { ROUND, phaseOfRound, roundFromPhase, roundFromRequest } from './rounds'
import { COURSE, courseFromRequest, courseToName } from './courses'
import { resolveMatchingAge, getSeasonYear } from './ageGroupRules'
import { getBrokenRecordsForEvents, type BrokenRecordBadge } from './records'
import {
  ageGroupCodeFor, allowedAgeCodes, upCategoryFor, naturalAgeCode, isUpCategoryAllowed,
} from '@shared/logic/ageGroupCode'
import type { OffCategoryEntry } from '@shared/data/api'
import {
  regenerateCombinedEvents, resolveToFinal, loadCombinedEventsConfig,
  queryRelayEventsWithAgeGroups, queryShortDistanceIndividualEventsWithAgeGroups, findMatchingEvents,
  matchesNationRegionFilter,
} from './combinedEvents'
import { regeneratePointScores, loadPointScoresConfig } from './pointScores'
import { getDb as getActiveDb, isPgConnected, closeDb as closeActiveDb } from './connectionManager'
import type { DbBackend } from './dbBackend'
import { livePush, type LiveResultPayload } from './livePush'
import { msToDisplay, displayToMs } from '@shared/logic/timeFormat'

// ── Database access (delegates to connectionManager) ──────────────────────────

/**
 * Build an IN clause that works on both SQLite and PG.
 * For PG, we inline the integer IDs directly (safe — they come from our own queries).
 * For SQLite, we use ? placeholders as before.
 * Returns { clause, params } where clause is the SQL fragment and params are the bind values.
 */
export function inClause(ids: number[]): { clause: string; params: number[] } {
  const safeIds = ids.map(Number).filter(Number.isSafeInteger)
  if (safeIds.length === 0) {
    // Valid SQL IN-list matching no rows (avoids invalid `IN ()` syntax on empty input)
    return { clause: 'NULL', params: [] }
  }
  if (isPgConnected()) {
    // Inline validated safe integers for PG to avoid "could not determine data type" errors
    return { clause: safeIds.join(','), params: [] }
  }
  return { clause: safeIds.map(() => '?').join(','), params: safeIds }
}


/**
 * Get the active database.
 * In SQLite mode: returns the better-sqlite3 Database instance (legacy behavior).
 * In PG mode: returns the PgBackend which has the same .prepare()/.exec() API.
 *
 * The return type is `any` to avoid rewriting all type annotations in this file.
 * Both backends implement: prepare(sql).get/all/run(...params), exec(sql), transaction(fn)
 */
export function getLocalDb(): any {
  return getActiveDb()
}

export function closeLocalDb(): void {
  closeActiveDb()
}

// ── Time helpers ──────────────────────────────────────────────────────────────
// DB stores times as integer milliseconds.  Display format: "M:SS.cc" or "SS.cc"
// msToDisplay/displayToMs now live in shared-ui/src/logic/timeFormat.ts (imported above).

// ── Decode helpers ─────────────────────────────────────────────────────────────

function decodeGender(g: number | null): 'M' | 'F' | 'X' | 'ALL' {
  if (g === 0) return 'ALL'
  if (g === 1) return 'M'
  if (g === 2) return 'F'
  return 'X'
}

/**
 * heat.racestatus — Splash's own encoding: 2 = seeded (not yet official), 5 = validated.
 * Splash reads our rows as-is on a shared Postgres database, and its Results module crashes
 * on a heat status it doesn't use (4 did), so we store exactly what Splash stores.
 */
export const HEAT_SEEDED = 2

function decodeHeatStatus(s: number | null): 'empty' | 'assigned' | 'completed' | 'validated' {
  if (s != null && s >= 8) return 'completed'
  if (s != null && s === 5) return 'validated'
  if (s != null && s >= HEAT_SEEDED) return 'assigned'
  return 'empty'
}

/**
 * Give every heat of an event an age group, like Splash does: its Results module dereferences
 * heat.agegroupid unconditionally and crashes on NULL. Heats pooling several age groups
 * (COMBINEAGEGROUPS, beach) take their members' lowest one, an empty heat the event's first.
 * meet-app itself never reads heat.agegroupid — heat membership lives on swimresult/relay.
 */
export function fillHeatAgeGroups(db: { prepare(sql: string): { run(...a: unknown[]): unknown } }, eventId: number): void {
  db.prepare(
    `UPDATE heat SET agegroupid = COALESCE(
       (SELECT MIN(r.agegroupid) FROM swimresult r WHERE r.heatid = heat.heatid),
       (SELECT MIN(rl.agegroupid) FROM relay rl WHERE rl.heatid = heat.heatid),
       (SELECT ag.agegroupid FROM agegroup ag WHERE ag.swimeventid = heat.swimeventid ORDER BY ag.sortcode, ag.agegroupid LIMIT 1))
     WHERE swimeventid = ? AND agegroupid IS NULL`
  ).run(eventId)
}

/** agegroup.agemin/agemax "no limit" (Open): Splash stores -1 (never NULL), so do we. */
export const NO_AGE_LIMIT = -1

/** swimevent.preveventid "no linked prelim": Splash stores -1 (never NULL), so do we. */
export const NO_PREV_EVENT = -1

/** The prelim a final is linked to, or null — accepts Splash's -1 and a NULL alike. */
export function linkedPrelim(preveventid: number | null | undefined): number | null {
  return preveventid != null && preveventid > 0 ? preveventid : null
}

function decodePhase(round: number | null): 'Finale' | 'Eliminatoire' | 'Finale directe' {
  return phaseOfRound(round)
}


/**
 * Format a stored event/session daytime or duration as a time of day: "H:MM"
 * for display, or LENEX's "HH:MM" with `pad`. Handles the SQLite
 * "2000-01-01 HH:MM:00" sentinel (and ISO strings) and OLE-double
 * fractional-day values (SMB import), numeric or stringified. Returns
 * undefined when there's no time.
 */
export function formatDaytime(d: string | number | null, opts: { pad?: boolean } = {}): string | undefined {
  if (d == null) return undefined
  const hh = (h: number) => opts.pad ? String(h).padStart(2, '0') : String(h)
  const fromFrac = (n: number): string | undefined => {
    const frac = Math.abs(n) % 1
    if (frac === 0) return undefined
    const totalMinutes = Math.round(frac * 24 * 60)
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return `${hh(hours)}:${String(minutes).padStart(2, '0')}`
  }
  if (typeof d === 'number') return fromFrac(d)
  const str = String(d)
  const match = str.match(/(\d{2}):(\d{2})/)
  if (match) return `${hh(parseInt(match[1]))}:${match[2]}`
  // Could be a stringified OLE double (e.g. "-36522.3125")
  const num = parseFloat(str)
  if (!isNaN(num)) return fromFrac(num)
  return undefined
}

const STROKE_EN: Record<number, string> = {
  1: 'Freestyle', 2: 'Backstroke', 3: 'Breaststroke',
  4: 'Butterfly', 5: 'Individual Medley', 6: 'Freestyle Relay', 7: 'Medley Relay',
}

function eventName(styleName: string | null, stroke: number | null): string {
  if (styleName) return styleName
  return (stroke && STROKE_EN[stroke]) ? STROKE_EN[stroke] : ''
}

/** OLE Automation epoch: 1899-12-30 in milliseconds since Unix epoch */
const OLE_EPOCH_MS = Date.UTC(1899, 11, 30) // month is 0-indexed

/**
 * Parse an OLE Automation date (or ISO date string) into a YYYY-MM-DD string.
 * Returns undefined if the value is null, zero, or the null sentinel.
 */
export function parseOleDate(d: string | number | Date | null): string | undefined {
  if (d == null) return undefined

  // A JS Date can reach here if a PG driver returns a DATE/TIMESTAMP column as a
  // Date object (e.g. no raw-string type parser registered). Format from LOCAL
  // components — using toISOString() here would shift the day in non-UTC zones.
  if (d instanceof Date) {
    if (isNaN(d.getTime())) return undefined
    const y = d.getFullYear()
    if (y < 1900 || y > 2100) return undefined
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  if (typeof d === 'number') {
    if (d <= 0 || d === -36522) return undefined // null sentinel or invalid
    const ms = OLE_EPOCH_MS + d * 86400000
    const dt = new Date(ms)
    const y = dt.getUTCFullYear()
    if (y < 1900 || y > 2100) return undefined
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
    const day = String(dt.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  const str = String(d).trim()
  // Already an ISO date
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10)
  // Stringified OLE double
  const num = parseFloat(str)
  if (!isNaN(num) && num > 0 && num < 200000) {
    const ms = OLE_EPOCH_MS + num * 86400000
    const dt = new Date(ms)
    const y = dt.getUTCFullYear()
    if (y < 1900 || y > 2100) return undefined
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
    const day = String(dt.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
  return undefined
}

/**
 * Convert an ISO date string (YYYY-MM-DD...) to Splash's OLE Automation serial
 * date string (days since 1899-12-30, e.g. "46068.0"). If the value is already
 * a positive numeric OLE serial string, it is preserved as-is.
 */
export function toOleDate(d: string | null | undefined): string | null {
  if (d == null) return null
  const str = String(d).trim()
  if (!str) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2]) - 1
    const day = Number(m[3])
    const ms = Date.UTC(y, mo, day)
    const days = (ms - OLE_EPOCH_MS) / 86400000
    return days.toFixed(1)
  }
  const num = parseFloat(str)
  if (!isNaN(num) && num > 0 && num < 200000) return str
  return null
}

/**
 * Convert a time-of-day to Splash's OLE Automation sentinel-date float string
 * (2000-01-01 = 36526 + fraction of day, e.g. 08:00:00 -> "36526.333333333336").
 */
export function toOleTime(hours: number, minutes: number, seconds = 0): string {
  const sentinelDay = 36526 // Date.UTC(2000, 0, 1) - Date.UTC(1899, 11, 30) in days
  const frac = (hours * 3600 + minutes * 60 + seconds) / 86400
  return String(sentinelDay + frac)
}

/**
 * Extract birth year from a birthdate value that may be:
 * - An ISO date string like "1978-08-23" or "1978-08-23 00:00:00" (from Lenex import)
 * - A numeric string representing an OLE Automation date (days since 1899-12-30) from SMB restore
 * Returns the 4-digit year, or 2000 as fallback.
 */
function parseBirthYear(birthdate: string | number | null): number {
  if (birthdate == null) return 2000

  // If it's already a number (SQLite may return OLE double as number)
  if (typeof birthdate === 'number') {
    if (birthdate > 0 && birthdate < 200000) {
      const ms = OLE_EPOCH_MS + birthdate * 86400000
      const d = new Date(ms)
      const y = d.getUTCFullYear()
      if (y > 1900 && y < 2100) return y
    }
    return 2000
  }

  const s = String(birthdate).trim()
  // If it looks like an ISO date (starts with 4-digit year followed by '-')
  if (/^\d{4}-/.test(s)) {
    const y = parseInt(s.slice(0, 4), 10)
    if (y > 1900 && y < 2100) return y
  }
  // Otherwise try to interpret as OLE Automation double
  const dbl = parseFloat(s)
  if (!isNaN(dbl) && dbl > 0 && dbl < 200000) {
    const ms = OLE_EPOCH_MS + dbl * 86400000
    const d = new Date(ms)
    const y = d.getUTCFullYear()
    if (y > 1900 && y < 2100) return y
  }
  return 2000
}

/**
 * Parse a birthdate value into an ISO date string (YYYY-MM-DD).
 * Handles both ISO strings and OLE Automation doubles.
 */
function parseBirthDate(birthdate: string | number | null): string {
  if (birthdate == null) return '2000-01-01'

  // If it's already a number (SQLite may return OLE double as number)
  if (typeof birthdate === 'number') {
    if (birthdate > 0 && birthdate < 200000) {
      const ms = OLE_EPOCH_MS + birthdate * 86400000
      const d = new Date(ms)
      const y = d.getUTCFullYear()
      const m = String(d.getUTCMonth() + 1).padStart(2, '0')
      const day = String(d.getUTCDate()).padStart(2, '0')
      return `${y}-${m}-${day}`
    }
    return '2000-01-01'
  }

  const s = String(birthdate).trim()
  // If it looks like an ISO date already
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return s.slice(0, 10)
  }
  // Otherwise try to interpret as OLE Automation double
  const dbl = parseFloat(s)
  if (!isNaN(dbl) && dbl > 0 && dbl < 200000) {
    const ms = OLE_EPOCH_MS + dbl * 86400000
    const d = new Date(ms)
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
  return '2000-01-01'
}

// ── Shared frontend-compatible return types ────────────────────────────────────

export interface LaneEntryRow {
  swimresultId: number
  relayId?: number
  lane: number
  athleteId: number
  lastName: string
  firstName: string
  birthYear: number
  nation: string
  clubCode: string
  clubName: string
  category: string
  entryTime: string
  finalTime?: string
  splitTimes?: Record<number, string>
  /** Manual/backup timer times (Splash "Tps doublage" 1-3: 1-judge scan sheets, Quantum) */
  backupTimes?: Array<string | undefined>
  /** Touchpad time (Splash "Temps de plaque") */
  padTime?: string
  /** Reaction time in ms (negative = false start); 0/NULL = none, as for Splash times */
  reactionTime?: number
  status?: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null
  handicapex?: string
  dsqItemId?: number
  beachNumber?: string
  relayMembers?: Array<{
    position: number
    athleteId?: number
    firstName?: string
    lastName: string
    birthYear?: number
    gender?: 'M' | 'F'
    nation?: string
    beachNumber?: string
  }>
  relayTeamName?: string
}

export interface HeatRow {
  id: number
  eventId: number
  number: number
  /** Final heats only: 'A', 'B'… (Splash labels them "Finale A, 15-18") */
  finalCode?: string
  ageGroupName?: string
  status: 'empty' | 'assigned' | 'completed' | 'validated'
  entries: LaneEntryRow[]
}

export interface HeatListEventRow {
  id: number
  number: number
  nameFr: string
  nameEn: string
  gender: 'ALL' | 'M' | 'F' | 'X'
  distance: number
  maxEntries?: number | null
  /** Beach only: highest finishing position that can be entered (maxentries, else distance, else 16); absent = no limit */
  positionLimit?: number
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  isAdmin?: boolean
  scheduledTime?: string
  effectiveTime?: string
  officialAt?: string
  relaycount?: number
  swimstyleId?: number | null
  /** Short code of the matching custom swim style in Quantum (config/swimstyle-names.json `quantum_code`) */
  quantumCode?: string
  heats: HeatRow[]
  /** Final events: qualified reserves not seeded in a lane (lane 0; `category` = age group name) */
  reserves?: LaneEntryRow[]
}

export interface HeatListSessionRow {
  id: number
  number: number
  name: string
  time?: string
  laneMin: number
  laneMax: number
  events: HeatListEventRow[]
}

export interface AgeGroupRow {
  id: number
  number: number
  name: string
  minAge: number
  maxAge: number | null
  gender: string
  numHeats: number
  ranking: string
  countForMedalStats: boolean
  usedForCombined: boolean
  alwaysSwimPrelims: boolean
  advanceByTime: boolean
  laneOrderInFinals: string
  finalSeedType: number | null
}

export interface CompetitionEventRow {
  id: number
  sessionId: number
  number: number
  nameFr: string
  nameEn: string
  gender: 'ALL' | 'M' | 'F' | 'X'
  distance: number
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  isAdmin?: boolean
  scheduledTime?: string
  duration?: string
  swimstyleId?: number | null
  prevEventId?: number | null
  finalOrder?: number | null
  maxEntries?: number | null
  masters?: boolean
  fee?: number | null
  ageGroups: AgeGroupRow[]
}

export interface SessionRow {
  id: number
  number: number
  name: string
  date?: string
  time?: string
  endTime?: string
  poolSize: number
  /** LENEX course name — stored as Splash's code (courses.ts) */
  course?: 'LCM' | 'SCM' | 'SCY'
  laneMin?: number
  laneMax?: number
  warmupFrom?: string
  warmupUntil?: string
  officialMeeting?: string
  remarks?: string
  remarksJury?: string
  maxEntriesAthlete?: number
  maxEntriesRelay?: number
  feeAthlete?: number
  timing?: number
  touchpadMode?: number
  roundToTenths?: boolean
  events: CompetitionEventRow[]
}

export interface AthleteRow {
  id: number
  lastName: string
  firstName: string
  birthDate: string
  gender: 'M' | 'F'
  nation: string
  clubId: number | null
  clubCode: string
  clubName: string
  licence?: string
  birthPlace?: string
  handicapex?: string
  beachNumber?: string
  /** Set when the stored birthdate is team-app's shifted one for an up-categorized athlete (#150). */
  realBirthDate?: string
  entries: Array<{ eventId: number; eventName: string; category: string; agegroupId: number | null; entryTime?: string; resultstatus?: number | null }>
}

// ── Query: all sessions + events + heats + entries for HeatsPage ──────────────

export async function getHeatListSessions(injectedDb?: ReturnType<typeof getLocalDb>): Promise<HeatListSessionRow[]> {
  const db = injectedDb ?? getLocalDb()

  const sessions = db.prepare(
    `SELECT swimsessionid, sessionnumber, name, daytime, lanemin, lanemax FROM swimsession ORDER BY sessionnumber`
  ).all() as Array<{ swimsessionid: number; sessionnumber: number | null; name: string | null; daytime: string | number | null; lanemin: number | null; lanemax: number | null }>

  if (sessions.length === 0) return []
  const sessionIds = sessions.map(r => r.swimsessionid)
  const { clause: ph, params: phParams } = inClause(sessionIds)

  const events = db.prepare(`
    SELECT e.swimeventid, e.swimsessionid, e.eventnumber, e.gender, e.round, e.sortcode, e.daytime, e.starttimeeff, e.officialat, e.internalevent,
           e.roundname, e.comment, e.swimstyleid, e.maxentries,
           ss.distance, ss.stroke, ss.name AS stylename, ss.relaycount
    FROM swimevent e
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE e.swimsessionid IN (${ph})
    ORDER BY e.swimsessionid, e.sortcode, e.swimeventid
  `).all(...phParams) as Array<{
    swimeventid: number; swimsessionid: number; eventnumber: number | null; gender: number | null
    round: number | null; sortcode: number | null; daytime: string | number | null
    starttimeeff: string | number | null; officialat: string | number | null
    internalevent: string | null; distance: number | null; stroke: number | null
    stylename: string | null; roundname: string | null; comment: string | null; swimstyleid: number | null
    relaycount: number | null; maxentries: number | null
  }>

  if (events.length === 0) return sessions.map(s => ({
    id: s.swimsessionid, number: s.sessionnumber ?? 0, name: s.name ?? '',
    time: formatDaytime(s.daytime), laneMin: s.lanemin ?? 1, laneMax: s.lanemax ?? 8, events: [],
  }))

  const eventIds = events.map(r => r.swimeventid)
  const { clause: eph, params: ephParams } = inClause(eventIds)

  const heats = db.prepare(`
    SELECT h.heatid, h.heatnumber, h.name, h.racestatus, h.sortcode, h.swimeventid, h.finalcode,
           COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END) AS agname
    FROM heat h LEFT JOIN agegroup ag ON h.agegroupid = ag.agegroupid
    WHERE h.swimeventid IN (${eph})
    ORDER BY h.swimeventid, h.sortcode, h.heatnumber
  `).all(...ephParams) as Array<{
    heatid: number; heatnumber: number | null; name: string | null
    racestatus: number | null; sortcode: number | null; swimeventid: number
    finalcode: string | null; agname: string | null
  }>

  const allHeatIds = heats.map(r => r.heatid)

  let entries: Array<{
    swimresultid: number; heatid: number; lane: number | null
    entrytime: number | null; swimtime: number | null
    reactiontime: number | null; resultstatus: number | null; agegroupid: number | null
    dsqitemid: number | null
    padtime: number | null; backuptime1: number | null; backuptime2: number | null; backuptime3: number | null
    athleteid: number; firstname: string | null; lastname: string | null
    birthdate: string | number | null; nation: string | null; handicapex: string | null
    beachnumber: string | null
    clubcode: string | null; clubname: string | null; agegroupname: string | null
  }> = []

  if (allHeatIds.length > 0) {
    const { clause: hph, params: hphParams } = inClause(allHeatIds)
    entries = db.prepare(`
      SELECT r.swimresultid, r.heatid, r.lane,
             r.entrytime, r.swimtime, r.reactiontime, r.resultstatus, r.agegroupid, r.dsqitemid,
             r.padtime, r.backuptime1, r.backuptime2, r.backuptime3,
             a.athleteid, a.firstname, a.lastname, a.birthdate, a.nation, a.handicapex,
             a.nameprefix AS beachnumber,
             c.code AS clubcode, c.name AS clubname,
             COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname
      FROM swimresult r
      JOIN athlete a ON r.athleteid = a.athleteid
      LEFT JOIN club c ON a.clubid = c.clubid
      LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
      WHERE r.heatid IN (${hph}) AND r.lane IS NOT NULL
      ORDER BY r.heatid, r.lane
    `).all(...hphParams) as typeof entries
  }

  const resultIds = entries.map(r => r.swimresultid)
  let splits: Array<{ swimresultid: number; distance: number; swimtime: number | null }> = []
  if (resultIds.length > 0) {
    const { clause: rph, params: rphParams } = inClause(resultIds)
    splits = db.prepare(
      `SELECT swimresultid, distance, swimtime FROM split WHERE swimresultid IN (${rph})`
    ).all(...rphParams) as typeof splits
  }

  const timingExtras = (r: { padtime: number | null; backuptime1: number | null; backuptime2: number | null; backuptime3: number | null; reactiontime: number | null }):
    { backupTimes?: Array<string | undefined>; padTime?: string; reactionTime?: number } => {
    const backupTimes = [r.backuptime1, r.backuptime2, r.backuptime3].map(t => msToDisplay(t))
    return {
      backupTimes: backupTimes.some(Boolean) ? backupTimes : undefined,
      padTime: msToDisplay(r.padtime),
      reactionTime: r.reactiontime || undefined,
    }
  }

  // Build split map
  const splitMap = new Map<number, Record<number, string>>()
  for (const s of splits) {
    if (!splitMap.has(s.swimresultid)) splitMap.set(s.swimresultid, {})
    const t = msToDisplay(s.swimtime)
    if (t) splitMap.get(s.swimresultid)![s.distance] = t
  }

  // Build entry map keyed by heatId
  const meetTypeRow2 = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const isBeachMeet = (meetTypeRow2?.data || 'POOL').toUpperCase() === 'BEACH'

  const entryMap = new Map<number, LaneEntryRow[]>()
  for (const r of entries) {
    if (!entryMap.has(r.heatid)) entryMap.set(r.heatid, [])
    const status = decodeResultStatus(r.resultstatus)
    const birthYear = parseBirthYear(r.birthdate)
    // For beach meets, display position as plain integer instead of time format
    // EXH (exhibition/hors concours) keeps its recorded time/position — only points/standings/
    // qualification are suppressed. DSQ also keeps the stored time (the UI shows the status, and
    // clearing a mistaken DSQ restores it); every ranking/seeding query excludes resultstatus > 0.
    // DNS/DNF still clear it.
    const finalTimeDisplay = (status === 'DNS' || status === 'DNF' || status === 'WDR') ? undefined : (
      isBeachMeet && r.swimtime != null
        ? String(Math.round(r.swimtime / 1000))
        : msToDisplay(r.swimtime)
    )
    entryMap.get(r.heatid)!.push({
      swimresultId: r.swimresultid,
      lane: r.lane ?? 0,
      athleteId: r.athleteid,
      lastName: r.lastname ?? '',
      firstName: r.firstname ?? '',
      birthYear,
      nation: r.nation ?? '',
      clubCode: r.clubcode ?? '',
      clubName: r.clubname ?? '',
      category: r.agegroupname ?? '',
      entryTime: isBeachMeet ? '' : (msToDisplay(r.entrytime) ?? 'NT'),
      finalTime: finalTimeDisplay,
      splitTimes: splitMap.get(r.swimresultid),
      ...timingExtras(r),
      status,
      handicapex: r.handicapex ?? undefined,
      dsqItemId: r.dsqitemid ?? undefined,
      beachNumber: r.beachnumber || undefined,
    })
  }

  // ── Relay entries: build first-class LaneEntryRow objects from the `relay` table ──
  // (relay teams never get a swimresult row — heatid/lane/times live on `relay` itself)
  const relayEventIds = events.filter(e => (e.relaycount ?? 1) > 1).map(e => e.swimeventid)
  if (relayEventIds.length > 0) {
    const { clause: rEvPh, params: rEvParams } = inClause(relayEventIds)
    const relayRows = db.prepare(`
      SELECT r.relayid, r.heatid, r.lane, r.swimeventid, r.clubid, r.name AS teamname,
             r.entrytime, r.swimtime, r.reactiontime, r.resultstatus, r.dsqitemid, r.agegroupid,
             r.padtime, r.backuptime1, r.backuptime2, r.backuptime3,
             c.code AS clubcode, c.name AS clubname,
             COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname
      FROM relay r
      LEFT JOIN club c ON r.clubid = c.clubid
      LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
      WHERE r.swimeventid IN (${rEvPh}) AND r.heatid IS NOT NULL AND r.lane IS NOT NULL
      ORDER BY r.heatid, r.lane
    `).all(...rEvParams) as Array<{
      relayid: number; heatid: number; lane: number | null; swimeventid: number; clubid: number | null; teamname: string | null
      entrytime: number | null; swimtime: number | null; reactiontime: number | null; resultstatus: number | null
      dsqitemid: number | null; agegroupid: number | null
      padtime: number | null; backuptime1: number | null; backuptime2: number | null; backuptime3: number | null
      clubcode: string | null; clubname: string | null; agegroupname: string | null
    }>

    const relayIds = relayRows.map(r => r.relayid)
    const relaySplitMap = new Map<number, Record<number, string>>()
    if (relayIds.length > 0) {
      const { clause: rsPh, params: rsParams } = inClause(relayIds)
      const rs = db.prepare(`SELECT relayid, distance, swimtime FROM relaysplit WHERE relayid IN (${rsPh})`)
        .all(...rsParams) as Array<{ relayid: number; distance: number; swimtime: number | null }>
      for (const s of rs) {
        const t = msToDisplay(s.swimtime)
        if (!t) continue
        if (!relaySplitMap.has(s.relayid)) relaySplitMap.set(s.relayid, {})
        relaySplitMap.get(s.relayid)![s.distance] = t
      }
    }
    let relayMemberRows: Array<{
      relayid: number
      relaynumber: number
      athleteid: number | null
      firstname: string | null
      lastname: string | null
      birthdate: string | number | null
      gender: number | null
      nation: string | null
      beachnumber: string | null
    }> = []
    if (relayIds.length > 0) {
      const { clause: rIdPh, params: rIdParams } = inClause(relayIds)
      relayMemberRows = db.prepare(`
        SELECT rp.relayid, rp.relaynumber, a.athleteid, a.firstname, a.lastname,
               a.birthdate, a.gender, a.nation, a.nameprefix AS beachnumber
        FROM relayposition rp
        LEFT JOIN athlete a ON rp.athleteid = a.athleteid
        WHERE rp.relayid IN (${rIdPh})
        ORDER BY rp.relayid, rp.relaynumber
      `).all(...rIdParams) as typeof relayMemberRows
    }

    const membersByRelay = new Map<number, LaneEntryRow['relayMembers']>()
    for (const m of relayMemberRows) {
      if (!membersByRelay.has(m.relayid)) membersByRelay.set(m.relayid, [])
      membersByRelay.get(m.relayid)!.push({
        position: m.relaynumber,
        athleteId: m.athleteid ?? undefined,
        firstName: m.firstname ?? '',
        lastName: m.lastname ?? '',
        birthYear: m.birthdate != null ? parseBirthYear(m.birthdate) : undefined,
        gender: m.gender === 1 ? 'M' : m.gender === 2 ? 'F' : undefined,
        nation: m.nation ?? '',
        beachNumber: m.beachnumber || undefined,
      })
    }

    for (const r of relayRows) {
      if (!entryMap.has(r.heatid)) entryMap.set(r.heatid, [])
      const status = decodeResultStatus(r.resultstatus)
      // EXH (exhibition/hors concours) keeps its recorded time/position — only points/standings/
    // qualification are suppressed. DSQ also keeps the stored time (the UI shows the status, and
    // clearing a mistaken DSQ restores it); every ranking/seeding query excludes resultstatus > 0.
    // DNS/DNF still clear it.
    const finalTimeDisplay = (status === 'DNS' || status === 'DNF' || status === 'WDR') ? undefined : (
        isBeachMeet && r.swimtime != null
          ? String(Math.round(r.swimtime / 1000))
          : msToDisplay(r.swimtime)
      )
      entryMap.get(r.heatid)!.push({
        relayId: r.relayid,
        swimresultId: 0,
        lane: r.lane ?? 0,
        athleteId: 0,
        lastName: r.teamname ?? '',
        firstName: '',
        birthYear: 0,
        nation: '',
        clubCode: r.clubcode ?? '',
        clubName: r.clubname ?? '',
        category: r.agegroupname ?? '',
        entryTime: isBeachMeet ? '' : (msToDisplay(r.entrytime) ?? 'NT'),
        finalTime: finalTimeDisplay,
        splitTimes: relaySplitMap.get(r.relayid),
        ...timingExtras(r),
        status,
        dsqItemId: r.dsqitemid ?? undefined,
        relayMembers: membersByRelay.get(r.relayid),
        relayTeamName: r.teamname ?? undefined,
      })
    }
  }

  // ── Reserves of final events (qualcode 'R', not seeded in any lane) — Splash lists them
  // after each age group's finals ("Réserves, 15 - 18 ans"), ranked by their prelim time.
  const reserveMap = new Map<number, LaneEntryRow[]>()
  const pushReserve = (eventId: number, row: LaneEntryRow): void => {
    if (!reserveMap.has(eventId)) reserveMap.set(eventId, [])
    reserveMap.get(eventId)!.push(row)
  }
  const agNameSql = `COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???')`
  const individualEventIds = events.filter(e => (e.relaycount ?? 1) <= 1).map(e => e.swimeventid)
  if (individualEventIds.length > 0) {
    const { clause: iph, params: iphParams } = inClause(individualEventIds)
    const reserveRows = db.prepare(`
      SELECT r.swimresultid, r.swimeventid, r.entrytime,
             a.athleteid, a.firstname, a.lastname, a.birthdate, a.nation, a.handicapex,
             c.code AS clubcode, c.name AS clubname, ${agNameSql} AS agegroupname
      FROM swimresult r
      JOIN athlete a ON r.athleteid = a.athleteid
      LEFT JOIN club c ON a.clubid = c.clubid
      LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
      WHERE r.swimeventid IN (${iph}) AND r.qualcode = 'R' AND (r.heatid IS NULL OR r.lane IS NULL)
      ORDER BY r.swimeventid, ag.agemin, r.entrytime
    `).all(...iphParams) as Array<{
      swimresultid: number; swimeventid: number; entrytime: number | null
      athleteid: number; firstname: string | null; lastname: string | null
      birthdate: string | number | null; nation: string | null; handicapex: string | null
      clubcode: string | null; clubname: string | null; agegroupname: string | null
    }>
    for (const r of reserveRows) {
      pushReserve(r.swimeventid, {
        swimresultId: r.swimresultid, lane: 0, athleteId: r.athleteid,
        lastName: r.lastname ?? '', firstName: r.firstname ?? '',
        birthYear: parseBirthYear(r.birthdate), nation: r.nation ?? '',
        clubCode: r.clubcode ?? '', clubName: r.clubname ?? '',
        category: r.agegroupname ?? '', entryTime: msToDisplay(r.entrytime) ?? 'NT',
        handicapex: r.handicapex ?? undefined,
      })
    }
  }
  if (relayEventIds.length > 0) {
    const { clause: rph2, params: rphParams2 } = inClause(relayEventIds)
    const reserveRelays = db.prepare(`
      SELECT r.relayid, r.swimeventid, r.name AS teamname, r.entrytime,
             c.code AS clubcode, c.name AS clubname, ${agNameSql} AS agegroupname
      FROM relay r
      LEFT JOIN club c ON r.clubid = c.clubid
      LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
      WHERE r.swimeventid IN (${rph2}) AND r.qualcode = 'R' AND (r.heatid IS NULL OR r.lane IS NULL)
      ORDER BY r.swimeventid, ag.agemin, r.entrytime
    `).all(...rphParams2) as Array<{
      relayid: number; swimeventid: number; teamname: string | null; entrytime: number | null
      clubcode: string | null; clubname: string | null; agegroupname: string | null
    }>
    for (const r of reserveRelays) {
      pushReserve(r.swimeventid, {
        relayId: r.relayid, swimresultId: 0, lane: 0, athleteId: 0,
        lastName: r.teamname ?? '', firstName: '', birthYear: 0, nation: '',
        clubCode: r.clubcode ?? '', clubName: r.clubname ?? '',
        category: r.agegroupname ?? '', entryTime: msToDisplay(r.entrytime) ?? 'NT',
        relayTeamName: r.teamname ?? undefined,
      })
    }
  }

  // Build heat map keyed by eventId
  const heatMap = new Map<number, HeatRow[]>()
  for (const h of heats) {
    if (!heatMap.has(h.swimeventid)) heatMap.set(h.swimeventid, [])
    heatMap.get(h.swimeventid)!.push({
      id: h.heatid,
      eventId: h.swimeventid,
      number: h.heatnumber ?? 0,
      finalCode: h.finalcode || undefined,
      ageGroupName: h.agname || undefined,
      status: decodeHeatStatus(h.racestatus),
      entries: entryMap.get(h.heatid) ?? [],
    })
  }

  // Build event map keyed by sessionId
  const evMap = new Map<number, HeatListEventRow[]>()
  for (const e of events) {
    if (!evMap.has(e.swimsessionid)) evMap.set(e.swimsessionid, [])
    const isAdm = e.internalevent === 'T' || e.swimstyleid == null
    const name = isAdm ? (e.comment || 'Pause') : eventName(e.stylename, e.stroke)
    evMap.get(e.swimsessionid)!.push({
      id: e.swimeventid,
      number: e.eventnumber ?? 0,
      nameFr: name,
      nameEn: isAdm ? name : swimstyleNameEn(e.swimstyleid, name),
      gender: decodeGender(e.gender),
      distance: e.distance ?? 0,
      maxEntries: e.maxentries ?? null,
      positionLimit: isBeachMeet && !isAdm ? (beachHeatCap(e.maxentries, e.distance) || undefined) : undefined,
      phase: decodePhase(e.round),
      isAdmin: isAdm,
      scheduledTime: formatDaytime(e.daytime),
      effectiveTime: formatDaytime(e.starttimeeff),
      officialAt: formatDaytime(e.officialat),
      relaycount: e.relaycount ?? 1,
      swimstyleId: e.swimstyleid ?? null,
      quantumCode: isAdm ? undefined : swimstyleQuantumCode(e.swimstyleid),
      heats: heatMap.get(e.swimeventid) ?? [],
      reserves: reserveMap.get(e.swimeventid),
    })
  }

  return sessions.map(s => ({
    id: s.swimsessionid,
    number: s.sessionnumber ?? 0,
    name: s.name ?? '',
    time: formatDaytime(s.daytime),
    laneMin: s.lanemin ?? 1,
    laneMax: s.lanemax ?? 8,
    events: evMap.get(s.swimsessionid) ?? [],
  }))
}

// ── Query: sessions + events + age groups for EventsPage ─────────────────────

export async function getSessions(injectedDb?: ReturnType<typeof getLocalDb>): Promise<SessionRow[]> {
  const db = injectedDb ?? getLocalDb()

  const sessions = db.prepare(`
    SELECT swimsessionid, sessionnumber, name, daytime, startdate, endtime, course,
           lanemin, lanemax, warmupfrom, warmupuntil, officialmeeting,
           remarks, remarksjury, maxentriesathlete, maxentriesrelay,
           feeathlete, timing, touchpadmode, roundtotenths
    FROM swimsession ORDER BY sessionnumber
  `).all() as Array<{
    swimsessionid: number; sessionnumber: number | null; name: string | null
    daytime: string | number | null; startdate: string | number | null
    endtime: string | number | null; course: number | null
    lanemin: number | null; lanemax: number | null
    warmupfrom: string | number | null; warmupuntil: string | number | null
    officialmeeting: string | number | null
    remarks: string | null; remarksjury: string | null
    maxentriesathlete: number | null; maxentriesrelay: number | null
    feeathlete: number | null; timing: number | null; touchpadmode: number | null
    roundtotenths: string | null
  }>

  if (sessions.length === 0) return []
  const sessionIds = sessions.map(r => r.swimsessionid)
  const { clause: ph, params: phParams } = inClause(sessionIds)

  const events = db.prepare(`
    SELECT e.swimeventid, e.swimsessionid, e.eventnumber, e.gender, e.round,
           e.internalevent, e.daytime, e.duration, e.roundname AS eventname, e.comment, e.swimstyleid,
           e.finalorder, e.maxentries, e.masters, e.fee, e.preveventid,
           ss.distance, ss.stroke, ss.name AS stylename
    FROM swimevent e
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE e.swimsessionid IN (${ph})
    ORDER BY e.swimsessionid, e.sortcode
  `).all(...phParams) as Array<{
    swimeventid: number; swimsessionid: number; eventnumber: number | null
    gender: number | null; round: number | null; distance: number | null
    stroke: number | null; stylename: string | null; swimstyleid: number | null
    internalevent: string | null; daytime: string | number | null; duration: string | number | null
    eventname: string | null; comment: string | null; finalorder: number | null; maxentries: number | null
    masters: string | null; fee: number | null; preveventid: number | null
  }>

  const eventIds = events.map(r => r.swimeventid)
  let ageGroups: Array<{
    agegroupid: number; swimeventid: number; name: string | null
    agemin: number | null; agemax: number | null; gender: number | null
    heatcount: number | null; useformedals: string | null; sortcode: number | null
    finalseedtype: number | null
  }> = []
  if (eventIds.length > 0) {
    const { clause: eph, params: ephParams } = inClause(eventIds)
    ageGroups = db.prepare(`
      SELECT agegroupid, swimeventid, name, agemin, agemax, gender, heatcount, useformedals, sortcode, finalseedtype
      FROM agegroup WHERE swimeventid IN (${eph})
      ORDER BY swimeventid, sortcode
    `).all(...ephParams) as typeof ageGroups
  }

  const agMap = new Map<number, AgeGroupRow[]>()
  let agSeq = 0
  for (const ag of ageGroups) {
    if (!agMap.has(ag.swimeventid)) { agMap.set(ag.swimeventid, []); agSeq = 0 }
    agSeq++
    // agemax uses -1 or >=99 as a Splash "Open" (no upper limit) sentinel — normalize to null
    const normalizedMaxAge = (ag.agemax == null || ag.agemax < 0 || ag.agemax >= 99) ? null : ag.agemax
    agMap.get(ag.swimeventid)!.push({
      id: ag.agegroupid, number: agSeq, name: ag.name || (ag.agemin != null ? `${ag.agemin}-${ag.agemax}` : '???'),
      minAge: ag.agemin ?? 0, maxAge: normalizedMaxAge,
      gender: decodeGender(ag.gender),
      numHeats: ag.heatcount ?? 1, ranking: 'Selon temps nagé',
      countForMedalStats: ag.useformedals === 'T', usedForCombined: false,
      alwaysSwimPrelims: true, advanceByTime: false, laneOrderInFinals: 'Selon temps nagé',
      finalSeedType: ag.finalseedtype ?? null,
    })
  }

  const evMap = new Map<number, CompetitionEventRow[]>()
  for (const e of events) {
    if (!evMap.has(e.swimsessionid)) evMap.set(e.swimsessionid, [])
    const isAdm = e.internalevent === 'T' || e.swimstyleid == null
    const name = isAdm ? (e.comment || 'Pause') : eventName(e.stylename, e.stroke)
    evMap.get(e.swimsessionid)!.push({
      id: e.swimeventid, sessionId: e.swimsessionid, number: e.eventnumber ?? 0,
      nameFr: name, nameEn: isAdm ? name : swimstyleNameEn(e.swimstyleid, name),
      gender: decodeGender(e.gender), distance: e.distance ?? 0,
      phase: decodePhase(e.round),
      isAdmin: isAdm,
      scheduledTime: formatDaytime(e.daytime),
      duration: formatDaytime(e.duration),
      swimstyleId: e.swimstyleid ?? null,
      prevEventId: linkedPrelim(e.preveventid),
      finalOrder: e.finalorder,
      maxEntries: e.maxentries ?? null,
      masters: e.masters === 'T',
      fee: e.fee ?? null,
      ageGroups: agMap.get(e.swimeventid) ?? [],
    })
  }

  return sessions.map(s => ({
    id: s.swimsessionid, number: s.sessionnumber ?? 0, name: s.name ?? '',
    date: parseOleDate(s.startdate),
    time: formatDaytime(s.daytime),
    endTime: formatDaytime(s.endtime),
    poolSize: s.course === 3 ? 25 : s.course === 2 ? 25 : 50,
    course: courseToName(s.course),
    laneMin: s.lanemin ?? undefined,
    laneMax: s.lanemax ?? undefined,
    warmupFrom: formatDaytime(s.warmupfrom),
    warmupUntil: formatDaytime(s.warmupuntil),
    officialMeeting: formatDaytime(s.officialmeeting),
    remarks: s.remarks ?? undefined,
    remarksJury: s.remarksjury ?? undefined,
    maxEntriesAthlete: s.maxentriesathlete ?? undefined,
    maxEntriesRelay: s.maxentriesrelay ?? undefined,
    feeAthlete: s.feeathlete ?? undefined,
    timing: s.timing ?? undefined,
    touchpadMode: s.touchpadmode ?? undefined,
    roundToTenths: s.roundtotenths === 'T',
    events: evMap.get(s.swimsessionid) ?? [],
  }))
}

// ── Query: athletes ───────────────────────────────────────────────────────────

export async function getAthletes(): Promise<AthleteRow[]> {
  const db = getLocalDb()

  const athletes = db.prepare(`
    SELECT a.athleteid, a.firstname, a.lastname, a.birthdate, a.gender, a.nation, a.license, a.domicile,
           a.handicapex, a.nameprefix, a.clubid, a.externalid, c.code AS clubcode, c.name AS clubname
    FROM athlete a
    LEFT JOIN club c ON a.clubid = c.clubid
    ORDER BY a.lastname, a.firstname
  `).all() as Array<{
    athleteid: number; firstname: string | null; lastname: string | null
    birthdate: string | number | null; gender: number | null; nation: string | null
    license: string | null; domicile: string | null; handicapex: string | null
    nameprefix: string | null; clubid: number | null; externalid: string | number | null
    clubcode: string | null; clubname: string | null
  }>

  if (athletes.length === 0) return []
  const shiftedBirthdates = readShiftedBirthdates(db)
  const athleteIds = athletes.map(r => r.athleteid)
  const { clause: aph, params: aphParams } = inClause(athleteIds)

  const entries = db.prepare(`
    SELECT r.athleteid, r.swimeventid, r.entrytime, r.agegroupid, r.resultstatus,
           COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname,
           e.eventnumber,
           ss.distance, ss.stroke, ss.name AS stylename
    FROM swimresult r
    JOIN swimevent e ON r.swimeventid = e.swimeventid
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
    WHERE r.athleteid IN (${aph})
    ORDER BY r.athleteid, e.eventnumber
  `).all(...aphParams) as Array<{
    athleteid: number; swimeventid: number; entrytime: number | null; agegroupid: number | null
    resultstatus: number | null
    agegroupname: string | null; eventnumber: number | null
    distance: number | null; stroke: number | null; stylename: string | null
  }>

  const entMap = new Map<number, AthleteRow['entries']>()
  const meetTypeRow3 = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const isBeachMeet3 = (meetTypeRow3?.data || 'POOL').toUpperCase() === 'BEACH'
  for (const e of entries) {
    if (!entMap.has(e.athleteid)) entMap.set(e.athleteid, [])
    entMap.get(e.athleteid)!.push({
      eventId: e.swimeventid,
      eventName: isBeachMeet3
        ? (e.stylename || eventName(e.stylename, e.stroke))
        : `${e.distance ?? '?'}m ${eventName(e.stylename, e.stroke)}`.trim(),
      category: e.agegroupname ?? '',
      agegroupId: e.agegroupid,
      entryTime: msToDisplay(e.entrytime),
      resultstatus: e.resultstatus,
    })
  }

  return athletes.map(a => ({
    id: a.athleteid,
    lastName: a.lastname ?? '',
    firstName: a.firstname ?? '',
    birthDate: parseBirthDate(a.birthdate),
    gender: (a.gender === 2 ? 'F' : 'M') as 'M' | 'F',
    nation: a.nation ?? '',
    clubId: a.clubid,
    clubCode: a.clubcode ?? '',
    clubName: a.clubname ?? '',
    licence: a.license ?? undefined,
    birthPlace: a.domicile ?? undefined,
    handicapex: a.handicapex ?? undefined,
    beachNumber: a.nameprefix || undefined,
    realBirthDate: realBirthdateOf(shiftedBirthdates, a.externalid, a.birthdate) ?? undefined,
    entries: entMap.get(a.athleteid) ?? [],
  }))
}

// ── Write: save result ────────────────────────────────────────────────────────

/** Check that the heat containing a swimresult is not validated; throws if it is */
function assertHeatNotValidated(db: ReturnType<typeof getLocalDb>, swimresultId: number): void {
  const row = db.prepare(
    `SELECT h.racestatus FROM swimresult r JOIN heat h ON r.heatid = h.heatid WHERE r.swimresultid=?`
  ).get(swimresultId) as { racestatus: number | null } | undefined
  if (row && row.racestatus === 5) {
    throw new Error('Heat is validated — modifications are not allowed.')
  }
}

/** Check that a specific heat is not validated */
function assertHeatIdNotValidated(db: ReturnType<typeof getLocalDb>, heatId: number): void {
  const row = db.prepare(`SELECT racestatus FROM heat WHERE heatid=?`).get(heatId) as { racestatus: number | null } | undefined
  if (row && row.racestatus === 5) {
    throw new Error('Heat is validated — modifications are not allowed.')
  }
}

/** True when this database holds a beach meet (MEET_TYPE = BEACH). */
function isBeachDb(db: ReturnType<typeof getLocalDb>): boolean {
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  return (row?.data || 'POOL').toUpperCase() === 'BEACH'
}

/** Highest finishing position an event accepts (maxentries, else distance, else 16); 0 = no limit. */
function beachPositionLimit(db: ReturnType<typeof getLocalDb>, eventId: number): number {
  const row = db.prepare(`
    SELECT e.maxentries, ss.distance FROM swimevent e
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE e.swimeventid = ?
  `).get(eventId) as { maxentries: number | null; distance: number | null } | undefined
  return beachHeatCap(row?.maxentries, row?.distance)
}

/**
 * Beach results are finishing positions (stored x1000 ms): refuse one above the event's limit —
 * a final physically holds at most `maxentries` places. DNS/DNF/WDR carry no position and DSQ
 * keeps a position that was valid when entered, so only a plain or EXH result is checked.
 */
function assertBeachPositionAllowed(
  db: ReturnType<typeof getLocalDb>, table: 'swimresult' | 'relay', id: number,
  swimtime: number | null, resultstatus: number | null,
): void {
  if (!swimtime || swimtime <= 0) return
  if (resultstatus != null && resultstatus !== RS_EXH) return
  if (!isBeachDb(db)) return
  const idCol = table === 'relay' ? 'relayid' : 'swimresultid'
  const ev = db.prepare(`SELECT swimeventid FROM ${table} WHERE ${idCol} = ?`).get(id) as { swimeventid: number | null } | undefined
  if (!ev || ev.swimeventid == null) return
  const limit = beachPositionLimit(db, ev.swimeventid)
  const pos = Math.round(swimtime / 1000)
  if (limit > 0 && pos > limit) {
    throw new Error(`Position ${pos} > ${limit} (maximum de l'épreuve / event maximum).`)
  }
}

/** Entries of a beach event that are in a heat and still in the running (not DNS/WDR): individuals + relay teams. */
function beachInRunningCount(
  db: ReturnType<typeof getLocalDb>, eventId: number, except?: { table: 'swimresult' | 'relay'; id: number },
): number {
  const count = (table: 'swimresult' | 'relay', idCol: string): number => {
    const skip = except && except.table === table ? ` AND ${idCol} <> ${Number(except.id)}` : ''
    const row = db.prepare(
      `SELECT COUNT(*) AS c FROM ${table} WHERE swimeventid = ? AND heatid IS NOT NULL AND lane IS NOT NULL AND (resultstatus IS NULL OR resultstatus NOT IN (${RS_DNS}, ${RS_WDR}))${skip}`
    ).get(eventId) as { c: number | string }
    return Number(row.c)
  }
  return count('swimresult', 'swimresultid') + count('relay', 'relayid')
}

/**
 * A beach heat holds at most `limit` entries in the running (not DNS/WDR). Un-marking a DNS (back
 * into the running) when the heat already has all its places is refused: remove or mark somebody
 * else first. Other edits are never blocked (an over-full heat stays editable).
 */
function assertBeachRoomToReturn(
  db: ReturnType<typeof getLocalDb>, table: 'swimresult' | 'relay', id: number, newStatus: number | null,
): void {
  if (newStatus === RS_DNS || newStatus === RS_WDR) return
  if (!isBeachDb(db)) return
  const idCol = table === 'relay' ? 'relayid' : 'swimresultid'
  const row = db.prepare(`SELECT swimeventid, resultstatus FROM ${table} WHERE ${idCol} = ?`).get(id) as
    { swimeventid: number | null; resultstatus: number | null } | undefined
  if (!row || row.swimeventid == null) return
  if (row.resultstatus !== RS_DNS && row.resultstatus !== RS_WDR) return // not coming back
  const limit = beachPositionLimit(db, row.swimeventid)
  if (limit > 0 && beachInRunningCount(db, row.swimeventid, { table, id }) >= limit) {
    throw new Error(`Épreuve complète (${limit} places) : marquez d'abord un autre inscrit absent. / Event full (${limit} places): mark someone else absent first.`)
  }
}

export async function saveResult(
  swimresultId: number,
  finalTime: string | undefined,
  reactionTimeSecs: number | null,
  status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null,
  splits: Record<number, string> | undefined,
  dsqItemId?: number | null,
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  assertHeatNotValidated(db, swimresultId)
  const swimtime = finalTime ? displayToMs(finalTime) : null
  const resultstatus = encodeResultStatus(status)
  assertBeachPositionAllowed(db, 'swimresult', swimresultId, swimtime, resultstatus)
  assertBeachRoomToReturn(db, 'swimresult', swimresultId, resultstatus)
  const reactiontime = reactionTimeSecs != null ? Math.round(reactionTimeSecs * 1000) : null

  db.prepare(
    `UPDATE swimresult SET swimtime=?, reactiontime=?, resultstatus=?, dsqitemid=?, usetimetype=0 WHERE swimresultid=?`
  ).run(swimtime, reactiontime, resultstatus, dsqItemId ?? null, swimresultId)

  if (swimtime != null || resultstatus != null) {
    const evRow = db.prepare(`SELECT swimeventid FROM swimresult WHERE swimresultid = ?`).get(swimresultId) as { swimeventid: number } | undefined
    if (evRow) ensureEventStartTimeEff(db, evRow.swimeventid)
  }

  db.prepare(`DELETE FROM split WHERE swimresultid=?`).run(swimresultId)
  if (splits) {
    const ins = db.prepare(`INSERT INTO split (swimresultid, distance, swimtime) VALUES (?, ?, ?)`)
    for (const [dist, t] of Object.entries(splits)) {
      const ms = displayToMs(t)
      if (ms != null) ins.run(swimresultId, Number(dist), ms)
    }
  }
}

// ── Live push (validated heats only, #149) ────────────────────────────────────

function _dsqReason(db: DbBackend, resultstatus: number | null, dsqitemid: number | null): string | undefined {
  if (resultstatus !== RS_DSQ || !dsqitemid) return undefined
  try {
    const d = db.prepare(`SELECT name, code FROM dsqitem WHERE dsqitemid = ?`).get(dsqitemid) as
      { name: string; code: string } | undefined
    if (d) return d.code ? `${d.code} — ${d.name}` : d.name
  } catch { /* dsqitem table may not exist yet */ }
  return undefined
}

/**
 * Push the results of just-validated heats (individual + relay), then mark each
 * heat official. Nothing is pushed while a heat is still being entered.
 */
function _pushValidatedHeats(db: DbBackend, heatIds: number[]): void {
  for (const heatId of heatIds) {
    try {
      const heat = db.prepare(`SELECT swimeventid, heatnumber FROM heat WHERE heatid = ?`).get(heatId) as
        { swimeventid: number; heatnumber: number } | undefined
      if (!heat || !heat.heatnumber) continue

      const results: LiveResultPayload[] = []
      const individuals = db.prepare(`
        SELECT sr.swimresultid, sr.lane, sr.athleteid, sr.swimtime, sr.reactiontime, sr.resultstatus, sr.dsqitemid,
               a.lastname, a.firstname, c.name AS clubname
        FROM swimresult sr
        LEFT JOIN athlete a ON sr.athleteid = a.athleteid
        LEFT JOIN club c ON a.clubid = c.clubid
        WHERE sr.heatid = ? AND sr.lane IS NOT NULL
      `).all(heatId) as Array<{
        swimresultid: number; lane: number; athleteid: number | null; swimtime: number | null
        reactiontime: number | null; resultstatus: number | null; dsqitemid: number | null
        lastname: string; firstname: string; clubname: string
      }>
      for (const r of individuals) {
        if (!r.swimtime && !r.resultstatus) continue
        const splits = (db.prepare(`SELECT distance, swimtime FROM split WHERE swimresultid = ? ORDER BY distance`)
          .all(r.swimresultid) as Array<{ distance: number; swimtime: number }>)
          .filter(s => s.swimtime > 0).map(s => ({ distance: s.distance, swimtime_ms: s.swimtime }))
        results.push({
          event_id: heat.swimeventid, heat_number: heat.heatnumber, lane: r.lane,
          athlete_id: r.athleteid,
          athlete_name: `${r.lastname || ''}, ${r.firstname || ''}`.replace(/^, |, $/g, ''),
          club_name: r.clubname || '',
          swimtime_ms: r.resultstatus === RS_DSQ ? null : (r.swimtime || null),
          reaction_time_ms: r.reactiontime || null,
          status: decodeResultStatus(r.resultstatus) ?? '',
          dsq_reason: _dsqReason(db, r.resultstatus, r.dsqitemid),
          splits: splits.length ? splits : undefined,
          is_official: true,
        })
      }

      const relays = db.prepare(`
        SELECT r.relayid, r.lane, r.name, r.swimtime, r.reactiontime, r.resultstatus, r.dsqitemid, c.name AS clubname
        FROM relay r LEFT JOIN club c ON r.clubid = c.clubid
        WHERE r.heatid = ? AND r.lane IS NOT NULL
      `).all(heatId) as Array<{
        relayid: number; lane: number; name: string | null; swimtime: number | null
        reactiontime: number | null; resultstatus: number | null; dsqitemid: number | null; clubname: string | null
      }>
      for (const r of relays) {
        if (!r.swimtime && !r.resultstatus) continue
        const splits = (db.prepare(`SELECT distance, swimtime FROM relaysplit WHERE relayid = ? ORDER BY distance`)
          .all(r.relayid) as Array<{ distance: number; swimtime: number }>)
          .filter(s => s.swimtime > 0).map(s => ({ distance: s.distance, swimtime_ms: s.swimtime }))
        results.push({
          event_id: heat.swimeventid, heat_number: heat.heatnumber, lane: r.lane,
          athlete_id: null,
          athlete_name: r.name || r.clubname || '',
          club_name: r.clubname || '',
          swimtime_ms: r.resultstatus === RS_DSQ ? null : (r.swimtime || null),
          reaction_time_ms: r.reactiontime || null,
          status: decodeResultStatus(r.resultstatus) ?? '',
          dsq_reason: _dsqReason(db, r.resultstatus, r.dsqitemid),
          splits: splits.length ? splits : undefined,
          is_official: true,
        })
      }

      if (results.length) livePush.notifyResultsBatch(results)
      livePush.notifyHeatStatus({ event_id: heat.swimeventid, heat_number: heat.heatnumber, official: true })
    } catch (e) {
      console.error('[LivePush] Error pushing validated heat:', e)
    }
  }
}

/** Mark heats no longer official on the live page (results stay until re-validated). */
function _pushInvalidatedHeats(db: DbBackend, heatIds: number[]): void {
  for (const heatId of heatIds) {
    try {
      const heat = db.prepare(`SELECT swimeventid, heatnumber FROM heat WHERE heatid = ?`).get(heatId) as
        { swimeventid: number; heatnumber: number } | undefined
      if (heat?.heatnumber) {
        livePush.notifyHeatStatus({ event_id: heat.swimeventid, heat_number: heat.heatnumber, official: false })
      }
    } catch (e) {
      console.error('[LivePush] Error pushing invalidated heat:', e)
    }
  }
}

// ── Write: heat lane management ───────────────────────────────────────────────

/**
 * Get athletes available for late entry in a specific event (not already seeded in any heat).
 * Only athletes who may enter it: the same age-category rule `addLateEntry` applies (their own
 * group, else the one category up when the meet allows it), so a wrong-category athlete is
 * never offered.
 */
export async function getAvailableAthletesForEvent(eventId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<Array<{
  id: number; lastName: string; firstName: string; clubCode: string; clubName: string; nation: string; entryTime: string | undefined
  /** Beach number (bib), when assigned */
  beachNumber?: string
}>> {
  const db = injectedDb ?? getLocalDb()
  // Athletes who have an entry for this event but are NOT assigned to a heat,
  // OR athletes who have no entry at all for this event (truly late arrivals)
  const rows = db.prepare(`
    SELECT a.athleteid, a.firstname, a.lastname, a.nation, a.nameprefix AS beachnumber, a.birthdate,
           c.code AS clubcode, c.name AS clubname,
           r.entrytime
    FROM athlete a
    LEFT JOIN club c ON a.clubid = c.clubid
    LEFT JOIN swimresult r ON r.athleteid = a.athleteid AND r.swimeventid = ?
    WHERE a.athleteid NOT IN (
      SELECT sr.athleteid FROM swimresult sr
      WHERE sr.swimeventid = ? AND sr.heatid IS NOT NULL
    )
    ORDER BY a.lastname, a.firstname
  `).all(eventId, eventId) as Array<{
    athleteid: number; firstname: string | null; lastname: string | null
    nation: string | null; clubcode: string | null; clubname: string | null
    entrytime: number | null; beachnumber: string | null; birthdate: string | number | null
  }>

  const ageGroups = db.prepare(
    `SELECT agegroupid, agemin, agemax FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`
  ).all(eventId) as Array<{ agegroupid: number; agemin: number | null; agemax: number | null }>
  const allowUp = upCategoryAllowed(db)
  const eligible = ageGroups.length === 0
    ? rows
    : rows.filter(r => pickAgeGroupForAthlete(ageGroups, athleteMatchingAge(db, r.birthdate), allowUp) !== null)

  return eligible.map(r => ({
    id: r.athleteid,
    beachNumber: r.beachnumber || undefined,
    lastName: r.lastname ?? '',
    firstName: r.firstname ?? '',
    clubCode: r.clubcode ?? '',
    clubName: r.clubname ?? '',
    nation: r.nation ?? '',
    entryTime: msToDisplay(r.entrytime),
  }))
}

/** Get relay teams available for late entry in a specific event (created but not yet assigned to a heat) */
export async function getAvailableRelayTeamsForEvent(eventId: number): Promise<Array<{
  id: number; teamName: string; clubCode: string; clubName: string; category: string; entryTime: string | undefined
  members: Array<{ position: number; lastName: string; beachNumber?: string }>
}>> {
  const db = getLocalDb()
  const rows = db.prepare(`
    SELECT r.relayid, r.name AS teamname, r.entrytime,
           c.code AS clubcode, c.name AS clubname,
           COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname
    FROM relay r
    LEFT JOIN club c ON r.clubid = c.clubid
    LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
    WHERE r.swimeventid = ? AND r.heatid IS NULL
    ORDER BY r.relayid
  `).all(eventId) as Array<{
    relayid: number; teamname: string | null; entrytime: number | null
    clubcode: string | null; clubname: string | null; agegroupname: string | null
  }>

  if (rows.length === 0) return []

  const relayIds = rows.map(r => r.relayid)
  const { clause, params } = inClause(relayIds)
  const memberRows = db.prepare(`
    SELECT rp.relayid, rp.relaynumber, a.lastname, a.nameprefix AS beachnumber
    FROM relayposition rp
    LEFT JOIN athlete a ON rp.athleteid = a.athleteid
    WHERE rp.relayid IN (${clause})
    ORDER BY rp.relayid, rp.relaynumber
  `).all(...params) as Array<{ relayid: number; relaynumber: number; lastname: string | null; beachnumber: string | null }>

  const membersByRelay = new Map<number, Array<{ position: number; lastName: string; beachNumber?: string }>>()
  for (const m of memberRows) {
    if (!membersByRelay.has(m.relayid)) membersByRelay.set(m.relayid, [])
    membersByRelay.get(m.relayid)!.push({
      position: m.relaynumber,
      lastName: m.lastname ?? '',
      beachNumber: m.beachnumber || undefined,
    })
  }

  return rows.map(r => {
    const members = membersByRelay.get(r.relayid) ?? []
    const occupied = members.filter(m => m.lastName)
    return {
      id: r.relayid,
      teamName: r.teamname || occupied.map(m => m.lastName).join('/') || `Team ${r.relayid}`,
      clubCode: r.clubcode ?? '',
      clubName: r.clubname ?? '',
      category: r.agegroupname ?? '',
      entryTime: msToDisplay(r.entrytime),
      members,
    }
  })
}

/** Remove an entry from its heat/lane (unseed it, don't delete the entry) */
export async function removeFromHeat(swimresultId: number): Promise<void> {
  const db = getLocalDb()
  assertHeatNotValidated(db, swimresultId)
  db.prepare(`UPDATE swimresult SET heatid=NULL, lane=NULL WHERE swimresultid=?`).run(swimresultId)
}

/** Assign an entry to a specific heat and lane */
export async function assignToHeatLane(swimresultId: number, heatId: number, lane: number): Promise<void> {
  const db = getLocalDb()
  assertHeatIdNotValidated(db, heatId)
  db.prepare(`UPDATE swimresult SET heatid=?, lane=? WHERE swimresultid=?`).run(heatId, lane, swimresultId)
}

/** Swap two entries' lanes (can be in same or different heats) */
export async function swapLanes(
  resultIdA: number, heatIdA: number, laneA: number,
  resultIdB: number, heatIdB: number, laneB: number,
): Promise<void> {
  const db = getLocalDb()
  assertHeatIdNotValidated(db, heatIdA)
  assertHeatIdNotValidated(db, heatIdB)
  const swap = db.transaction(() => {
    db.prepare(`UPDATE swimresult SET heatid=?, lane=? WHERE swimresultid=?`).run(heatIdB, laneB, resultIdA)
    db.prepare(`UPDATE swimresult SET heatid=?, lane=? WHERE swimresultid=?`).run(heatIdA, laneA, resultIdB)
  })
  swap()
}

// ── Up-categorized athletes with a shifted birth year (#150) ────────────────────

/** bsglobal key (meet-app's own, not Splash's): team-app's `.upcategory` list, as JSON
 *  {externalid: {birthdate: real, shifted: written}}. Set by importLenex. */
export const UPCATEGORY_BIRTHDATES_KEY = 'UPCATEGORY_BIRTHDATES'

type ShiftedBirthdates = Map<string, { birthdate: string; shifted: string }>

export function readShiftedBirthdates(db: { prepare(sql: string): any }): ShiftedBirthdates {
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = ?`).get(UPCATEGORY_BIRTHDATES_KEY) as { data: string | null } | undefined
  const out: ShiftedBirthdates = new Map()
  if (!row?.data) return out
  try {
    const parsed = JSON.parse(row.data) as Record<string, { birthdate?: string; shifted?: string }>
    for (const [id, v] of Object.entries(parsed ?? {})) {
      if (v?.birthdate && v?.shifted) out.set(String(id), { birthdate: v.birthdate, shifted: v.shifted })
    }
  } catch { /* unreadable: nothing is flagged */ }
  return out
}

/** The athlete's real birthdate when their stored one is still team-app's shifted date. */
export function realBirthdateOf(
  shifted: ShiftedBirthdates, externalid: string | number | null | undefined, birthdate: string | number | null | undefined,
): string | null {
  if (externalid == null || externalid === '' || birthdate == null || birthdate === '') return null
  const entry = shifted.get(String(externalid))
  if (!entry) return null
  return parseBirthDate(birthdate).slice(0, 10) === entry.shifted ? entry.birthdate : null
}

// ── Registration category rule (rulebook Octobre 2026 §1.4, issue #152) ─────────

type AgeGroupChoice = { agegroupid: number; name?: string | null; agemin: number | null; agemax: number | null }

/** Age on the meet's age date (§1.1), or null when the athlete has no birthdate. */
export function athleteMatchingAge(db: ReturnType<typeof getLocalDb>, birthdate: string | number | null | undefined): number | null {
  if (birthdate == null || birthdate === '') return null
  const d = new Date(parseBirthDate(birthdate))
  if (isNaN(d.getTime())) return null
  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const meetType = (meetTypeRow?.data || 'POOL').toUpperCase() as 'POOL' | 'BEACH'
  return resolveMatchingAge(d, meetType, getSeasonYear(db))
}

/** The meet's "allow up-categorization" toggle (MEETVALUES ALLOWUPCATEGORY; absent = allowed). */
export function upCategoryAllowed(db: ReturnType<typeof getLocalDb>): boolean {
  return isUpCategoryAllowed(readMeetValues(db))
}

/**
 * The event age group an athlete's entry goes in, or null when the rule allows none:
 * the requested category if the athlete may enter it, else the group their age falls in,
 * else the one category up when the meet allows up-categorization. With no birthdate
 * there's nothing to judge: the requested group, else the event's first group (as before).
 */
export function pickAgeGroupForAthlete<T extends AgeGroupChoice>(
  ageGroups: T[], age: number | null, allowUp: boolean, requestedCode?: string | null,
): T | null {
  const codeOf = (ag: T) => ageGroupCodeFor(ag.name ?? null, ag.agemin, ag.agemax)
  const requested = requestedCode ? ageGroups.find(ag => codeOf(ag) === requestedCode) : undefined
  const allowed = allowedAgeCodes(age, allowUp)
  if (!allowed) return requested ?? ageGroups[0] ?? null
  if (requested && allowed.includes(requestedCode!)) return requested
  const natural = ageGroups.find(ag => {
    const min = ag.agemin ?? 0
    const max = ag.agemax == null || ag.agemax < 0 ? 999 : ag.agemax
    return age! >= min && age! <= max
  })
  if (natural) return natural
  const up = allowUp ? upCategoryFor(age) : null
  return (up && ageGroups.find(ag => codeOf(ag) === up)) || null
}

/**
 * Individual entries whose category isn't the athlete's own (up-categorized, or breaking
 * §1.4): listed before the organizer turns up-categorization off. Masters entries of
 * Senior athletes are not "off category".
 */
export function listOffCategoryEntries(injectedDb?: ReturnType<typeof getLocalDb>): OffCategoryEntry[] {
  const db = injectedDb ?? getLocalDb()
  const rows = db.prepare(`
    SELECT a.lastname, a.firstname, a.birthdate,
           COALESCE(c.code, c.name, '') AS club,
           e.eventnumber, COALESCE(ss.name, '') AS stylename,
           ag.name AS agname, ag.agemin, ag.agemax
    FROM swimresult r
    JOIN athlete a ON r.athleteid = a.athleteid
    JOIN swimevent e ON r.swimeventid = e.swimeventid
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    LEFT JOIN club c ON a.clubid = c.clubid
    JOIN agegroup ag ON r.agegroupid = ag.agegroupid
    WHERE COALESCE(ss.relaycount, 1) <= 1
    ORDER BY LOWER(a.lastname), LOWER(a.firstname), e.eventnumber
  `).all() as Array<{ lastname: string | null; firstname: string | null; birthdate: string | number | null; club: string;
    eventnumber: number | null; stylename: string; agname: string | null; agemin: number | null; agemax: number | null }>
  const out: OffCategoryEntry[] = []
  for (const r of rows) {
    const own = naturalAgeCode(athleteMatchingAge(db, r.birthdate))
    if (!own) continue
    const category = ageGroupCodeFor(r.agname, r.agemin, r.agemax)
    if (category === own || (own === 'Open' && category === 'Masters')) continue
    out.push({
      athlete: `${(r.lastname ?? '').toUpperCase()}, ${r.firstname ?? ''}`.trim(),
      club: r.club,
      event: `${r.eventnumber ?? ''}. ${r.stylename}`.trim(),
      category, own,
    })
  }
  return out
}

/** Add a late entry: create a swimresult row and assign to heat/lane */
export async function addLateEntry(
  athleteId: number, eventId: number, heatId: number, lane: number, entryTime: number | null,
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<number> {
  const db = injectedDb ?? getLocalDb()
  assertHeatIdNotValidated(db, heatId)

  // The athlete already has an entry in this event that is not in a heat (registered, then taken
  // out with "Retirer de la série"): seat that entry again instead of creating a duplicate.
  const existing = db.prepare(
    `SELECT swimresultid FROM swimresult WHERE athleteid = ? AND swimeventid = ? AND heatid IS NULL ORDER BY swimresultid LIMIT 1`
  ).get(athleteId, eventId) as { swimresultid: number } | undefined
  if (existing) {
    db.prepare(`UPDATE swimresult SET heatid = ?, lane = ? WHERE swimresultid = ?`).run(heatId, lane, existing.swimresultid)
    return existing.swimresultid
  }

  // Resolve the athlete's age-group bracket for this event by birthdate — mirrors the
  // fallback matching in the 'db:register' IPC handler (index.ts). Late entries skip the
  // normal registration flow entirely, so nothing else ever computes this for them; leaving
  // it NULL silently drops the athlete from their own category's point standings (the
  // scoring query requires an exact agegroupid match) even though they have a real result.
  const athlete = db.prepare(`SELECT birthdate FROM athlete WHERE athleteid = ?`).get(athleteId) as
    { birthdate: string | number | null } | undefined
  const ageGroups = db.prepare(
    `SELECT agegroupid, agemin, agemax FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`
  ).all(eventId) as Array<{ agegroupid: number; agemin: number | null; agemax: number | null }>

  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const meetType = (meetTypeRow?.data || 'POOL').toUpperCase() as 'POOL' | 'BEACH'

  // Same rule as registration (#152): the athlete's own group, else the one category up
  // when the meet allows it. No such group: refuse rather than place them in a category
  // the rulebook forbids.
  let agegroupId: number | null = null
  if (ageGroups.length > 0) {
    const picked = pickAgeGroupForAthlete(ageGroups, athleteMatchingAge(db, athlete?.birthdate), upCategoryAllowed(db))
    if (!picked) {
      throw new Error("Aucune catégorie d'âge admissible pour cet athlète dans cette épreuve. / No age category this athlete may enter in this event.")
    }
    agegroupId = picked.agegroupid
  }

  const id = nextId('swimresult', 'swimresultid', db)
  db.prepare(
    `INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, lane, entrytime, lateentry, usetimetype)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'T', 0)`
  ).run(id, athleteId, eventId, agegroupId, heatId, lane, entryTime)

  // Assign beach number if beach meet
  if (meetType === 'BEACH') {
    assignLateBeachNumber(db, athleteId)
  }

  return id
}

// ── Write: relay heat lane management ─────────────────────────────────────────

/** Check that the heat containing a relay team is not validated; throws if it is */
function assertRelayNotValidated(db: ReturnType<typeof getLocalDb>, relayId: number): void {
  const row = db.prepare(
    `SELECT h.racestatus FROM relay r JOIN heat h ON r.heatid = h.heatid WHERE r.relayid=?`
  ).get(relayId) as { racestatus: number | null } | undefined
  if (row && row.racestatus === 5) {
    throw new Error('Heat is validated — modifications are not allowed.')
  }
}

/**
 * Backup timer times ("Tps doublage" 1-3) from the timing system (Quantum's
 * backup buttons). Display strings ("31.25"); missing/empty → NULL. Leaves the
 * official time alone, unlike the scan path which also writes the average.
 */
export async function saveBackupTimes(
  kind: 'swimresult' | 'relay',
  id: number,
  times: Array<string | null | undefined>,
  injectedDb?: ReturnType<typeof getLocalDb>,
  padTime?: string | null,
): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  if (kind === 'relay') assertRelayNotValidated(db, id)
  else assertHeatNotValidated(db, id)
  const ms = [0, 1, 2].map((i) => displayToMs(times[i] ?? null) || null)
  const table = kind === 'relay' ? 'relay' : 'swimresult'
  if (padTime !== undefined) {
    const padMs = displayToMs(padTime ?? null) || null
    db.prepare(
      `UPDATE ${table} SET backuptime1=?, backuptime2=?, backuptime3=?, padtime=? WHERE ${table}id=?`
    ).run(ms[0], ms[1], ms[2], padMs, id)
  } else {
    db.prepare(
      `UPDATE ${table} SET backuptime1=?, backuptime2=?, backuptime3=? WHERE ${table}id=?`
    ).run(ms[0], ms[1], ms[2], id)
  }
}

export async function saveRelayResult(
  relayId: number,
  finalTime: string | undefined,
  reactionTimeSecs: number | null,
  status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null,
  splits: Record<number, string> | undefined,
  dsqItemId?: number | null,
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  assertRelayNotValidated(db, relayId)
  const swimtime = finalTime ? displayToMs(finalTime) : null
  const resultstatus = encodeResultStatus(status)
  assertBeachPositionAllowed(db, 'relay', relayId, swimtime, resultstatus)
  assertBeachRoomToReturn(db, 'relay', relayId, resultstatus)
  const reactiontime = reactionTimeSecs != null ? Math.round(reactionTimeSecs * 1000) : null

  db.prepare(
    `UPDATE relay SET swimtime=?, reactiontime=?, resultstatus=?, dsqitemid=? WHERE relayid=?`
  ).run(swimtime, reactiontime, resultstatus, dsqItemId ?? null, relayId)

  if (swimtime != null || resultstatus != null) {
    const evRow = db.prepare(`SELECT swimeventid FROM relay WHERE relayid = ?`).get(relayId) as { swimeventid: number } | undefined
    if (evRow) ensureEventStartTimeEff(db, evRow.swimeventid)
  }

  db.prepare(`DELETE FROM relaysplit WHERE relayid=?`).run(relayId)
  if (splits) {
    const ins = db.prepare(`INSERT INTO relaysplit (relayid, distance, swimtime) VALUES (?, ?, ?)`)
    for (const [dist, t] of Object.entries(splits)) {
      const ms = displayToMs(t)
      if (ms != null) ins.run(relayId, Number(dist), ms)
    }
  }
}

export interface TimingResultEntry {
  lane: number
  swimtime: string
  reactiontime: number | null
  backuptimes?: string[]
  status: string
  splits: Array<{ distance: number; swimtime: string }>
}

export interface ApplyTimingResultsOutcome {
  applied: boolean
  changed: boolean
  savedCount: number
  reason?: 'no-heat' | 'validated'
}

/**
 * Persist incoming Quantum / Daktronics timing results straight into the DB
 * from the main process so results are never lost when the user switches tabs.
 */
export async function applyTimingResultsToDb(
  heatId: number,
  results: TimingResultEntry[],
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<ApplyTimingResultsOutcome> {
  if (!heatId) return { applied: false, changed: false, savedCount: 0, reason: 'no-heat' }
  const db = injectedDb ?? getLocalDb()
  const heatRow = db.prepare(`SELECT racestatus FROM heat WHERE heatid=?`).get(heatId) as
    { racestatus: number | null } | undefined
  if (heatRow && heatRow.racestatus === 5) {
    return { applied: false, changed: false, savedCount: 0, reason: 'validated' }
  }

  const fmt = (t: string) => msToDisplay(displayToMs(t) ?? 0)
  const validStatus = (s: string): 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null =>
    (s === 'DNS' || s === 'DNF' || s === 'WDR' || s === 'DSQ' || s === 'EXH') ? s : null

  const loadSplits = (table: 'split' | 'relaysplit', idCol: 'swimresultid' | 'relayid', id: number): Record<number, string> => {
    const rows = db.prepare(`SELECT distance, swimtime FROM ${table} WHERE ${idCol}=? ORDER BY distance`).all(id) as
      Array<{ distance: number; swimtime: number }>
    const out: Record<number, string> = {}
    for (const s of rows) {
      const v = msToDisplay(s.swimtime)
      if (v) out[s.distance] = v
    }
    return out
  }

  const individuals = db.prepare(`
    SELECT swimresultid, lane, swimtime, padtime, backuptime1, backuptime2, backuptime3, reactiontime, resultstatus
    FROM swimresult
    WHERE heatid=? AND lane IS NOT NULL
  `).all(heatId) as Array<{
    swimresultid: number; lane: number; swimtime: number | null; padtime: number | null
    backuptime1: number | null; backuptime2: number | null; backuptime3: number | null
    reactiontime: number | null; resultstatus: number | null
  }>

  const relays = db.prepare(`
    SELECT relayid, lane, swimtime, padtime, backuptime1, backuptime2, backuptime3, reactiontime, resultstatus
    FROM relay
    WHERE heatid=? AND lane IS NOT NULL
  `).all(heatId) as Array<{
    relayid: number; lane: number; swimtime: number | null; padtime: number | null
    backuptime1: number | null; backuptime2: number | null; backuptime3: number | null
    reactiontime: number | null; resultstatus: number | null
  }>

  let changed = false
  let savedCount = 0

  for (const row of individuals) {
    const r = results.find((x) => x.lane === row.lane)
    if (!r) continue
    const padTime = fmt(r.swimtime) || undefined
    const status = validStatus(r.status)
    const splitTimes: Record<number, string> = {}
    r.splits.forEach((s) => { const v = fmt(s.swimtime); if (v) splitTimes[s.distance] = v })
    const backupTimes = (r.backuptimes ?? ['', '', '']).map((t) => (t ? fmt(t) : undefined))
    const newRtMs = r.reactiontime != null ? Math.round(r.reactiontime * 1000) : undefined

    const prevFinal = msToDisplay(row.swimtime)
    const prevPad = msToDisplay(row.padtime)
    const prevStatus = decodeResultStatus(row.resultstatus) ?? null
    const prevRtMs = row.reactiontime != null ? row.reactiontime : undefined
    const prevSplits = loadSplits('split', 'swimresultid', row.swimresultid)
    const prevBackups = [row.backuptime1, row.backuptime2, row.backuptime3].map((t) => msToDisplay(t))
    const normBackups = backupTimes.some(Boolean) ? backupTimes : undefined
    const normPrevBackups = prevBackups.some(Boolean) ? prevBackups : undefined

    if (
      padTime !== prevFinal ||
      padTime !== prevPad ||
      status !== prevStatus ||
      newRtMs !== prevRtMs ||
      JSON.stringify(splitTimes) !== JSON.stringify(prevSplits) ||
      JSON.stringify(normBackups) !== JSON.stringify(normPrevBackups)
    ) {
      changed = true
    }

    await saveResult(row.swimresultid, padTime, r.reactiontime, status, splitTimes, undefined, db)
    await saveBackupTimes('swimresult', row.swimresultid, backupTimes, db, padTime ?? null)
    savedCount++
  }

  for (const row of relays) {
    const r = results.find((x) => x.lane === row.lane)
    if (!r) continue
    const padTime = fmt(r.swimtime) || undefined
    const status = validStatus(r.status)
    const splitTimes: Record<number, string> = {}
    r.splits.forEach((s) => { const v = fmt(s.swimtime); if (v) splitTimes[s.distance] = v })
    const backupTimes = (r.backuptimes ?? ['', '', '']).map((t) => (t ? fmt(t) : undefined))
    const newRtMs = r.reactiontime != null ? Math.round(r.reactiontime * 1000) : undefined

    const prevFinal = msToDisplay(row.swimtime)
    const prevPad = msToDisplay(row.padtime)
    const prevStatus = decodeResultStatus(row.resultstatus) ?? null
    const prevRtMs = row.reactiontime != null ? row.reactiontime : undefined
    const prevSplits = loadSplits('relaysplit', 'relayid', row.relayid)
    const prevBackups = [row.backuptime1, row.backuptime2, row.backuptime3].map((t) => msToDisplay(t))
    const normBackups = backupTimes.some(Boolean) ? backupTimes : undefined
    const normPrevBackups = prevBackups.some(Boolean) ? prevBackups : undefined

    if (
      padTime !== prevFinal ||
      padTime !== prevPad ||
      status !== prevStatus ||
      newRtMs !== prevRtMs ||
      JSON.stringify(splitTimes) !== JSON.stringify(prevSplits) ||
      JSON.stringify(normBackups) !== JSON.stringify(normPrevBackups)
    ) {
      changed = true
    }

    await saveRelayResult(row.relayid, padTime, r.reactiontime, status, splitTimes, undefined, db)
    await saveBackupTimes('relay', row.relayid, backupTimes, db, padTime ?? null)
    savedCount++
  }

  return { applied: true, changed, savedCount }
}

/** Remove a relay team from its heat/lane (unseed it, don't delete the team) */
export async function removeRelayFromHeat(relayId: number): Promise<void> {
  const db = getLocalDb()
  assertRelayNotValidated(db, relayId)
  db.prepare(`UPDATE relay SET heatid=NULL, lane=NULL WHERE relayid=?`).run(relayId)
}

/** Assign a relay team to a specific heat and lane */
export async function assignRelayToHeatLane(
  relayId: number, heatId: number, lane: number, injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  assertHeatIdNotValidated(db, heatId)
  db.prepare(`UPDATE relay SET heatid=?, lane=? WHERE relayid=?`).run(heatId, lane, relayId)
}

/** Swap two relay teams' lanes (can be in same or different heats) */
export async function swapRelayLanes(
  relayIdA: number, heatIdA: number, laneA: number,
  relayIdB: number, heatIdB: number, laneB: number,
): Promise<void> {
  const db = getLocalDb()
  assertHeatIdNotValidated(db, heatIdA)
  assertHeatIdNotValidated(db, heatIdB)
  const swap = db.transaction(() => {
    db.prepare(`UPDATE relay SET heatid=?, lane=? WHERE relayid=?`).run(heatIdB, laneB, relayIdA)
    db.prepare(`UPDATE relay SET heatid=?, lane=? WHERE relayid=?`).run(heatIdA, laneA, relayIdB)
  })
  swap()
}

// ── Write: session CRUD ───────────────────────────────────────────────────────

// Every table whose rows get an id from nextId() below — kept in sync with the actual
// nextId(table, pkCol) call sites in this file. Used only by the SQLite branch to compute a
// single id shared across all of them (see comment below); the PG branch draws straight from
// Splash's own sequence and doesn't need this list.
const NEXT_ID_TABLES: Array<{ table: string; pkCol: string }> = [
  { table: 'swimstyle', pkCol: 'swimstyleid' },
  { table: 'swimsession', pkCol: 'swimsessionid' },
  { table: 'club', pkCol: 'clubid' },
  { table: 'athlete', pkCol: 'athleteid' },
  { table: 'swimevent', pkCol: 'swimeventid' },
  { table: 'agegroup', pkCol: 'agegroupid' },
  { table: 'heat', pkCol: 'heatid' },
  { table: 'swimresult', pkCol: 'swimresultid' },
  { table: 'dsqitem', pkCol: 'dsqitemid' },
  { table: 'relay', pkCol: 'relayid' },
]

export function nextId(table: string, pkCol: string, injectedDb?: ReturnType<typeof getLocalDb>): number {
  const db = injectedDb ?? getLocalDb()
  // In PG mode, use Splash's global UID sequence to avoid ID conflicts
  if (isPgConnected()) {
    const row = db.prepare(`SELECT nextval('gen_bs_global_uid') AS next`).get() as { next: number | bigint }
    return Number(row.next)
  }
  // SQLite has no external sequence to piggyback on, unlike PG mode above — but real Splash's
  // own id space is a single counter shared across every table regardless of backend (its own
  // MDB schema has a literal BSUIDTABLE row {NAME:'BS_GLOBAL_UID', LASTUID:<n>}, confirmed by
  // directly querying a real Splash .mdb). Our previous per-table `MAX(pkCol)+1` let two
  // different tables produce the same literal id (e.g. swimeventid=1 and agegroupid=1
  // coexisting) — real Splash's own object-identity/notification system assumes ids are
  // globally unique and throws "Invalid class typecast", retrieving the wrong cached object
  // type, the moment it hits a collision. Confirmed live (2026-08-14) against real Splash: both
  // converting an imported Timed Final into a Prelim/Final split, and deleting an already-split
  // Final, crashed with exactly that error and stopped once ids were forced non-colliding.
  // Single Electron process, single writer in SQLite mode — no locking needed here, same as the
  // per-table MAX+1 pattern this replaces.
  const unioned = NEXT_ID_TABLES.map(t => `SELECT COALESCE(MAX(${t.pkCol}), 0) AS m FROM ${t.table}`).join(' UNION ALL ')
  const row = db.prepare(`SELECT COALESCE(MAX(m), 0) + 1 AS next FROM (${unioned})`).get() as { next: number }
  return row.next
}

export async function createSession(name: string, sessionNumber: number): Promise<number> {
  const db = getLocalDb()
  const id = nextId('swimsession', 'swimsessionid')
  // A new session takes the meet's pool length (MeetCourse, else MEETVALUES COURSE, else 50 m)
  // and first/last lane # (PoolLaneMin/PoolLaneMax, else MEETVALUES LANEMIN/LANEMAX, else 1..8 for pool meets).
  const mv = readMeetValues(db)
  const gCourse = db.prepare(`SELECT data FROM bsglobal WHERE name='MeetCourse'`).get() as { data: string | null } | undefined
  const meetCourse = parseInt(gCourse?.data || mv['COURSE'] || '1', 10)
  const course = ([COURSE.LCM, COURSE.SCM, COURSE.SCY] as number[]).includes(meetCourse) ? meetCourse : COURSE.LCM
  const gLaneMin = db.prepare(`SELECT data FROM bsglobal WHERE name='PoolLaneMin'`).get() as { data: string | null } | undefined
  const gLaneMax = db.prepare(`SELECT data FROM bsglobal WHERE name='PoolLaneMax'`).get() as { data: string | null } | undefined
  const isBeach = (mv['MEET_TYPE'] || '').toUpperCase() === 'BEACH'
  const laneMinRaw = parseInt(gLaneMin?.data || mv['LANEMIN'] || (isBeach ? '' : '1'), 10)
  const laneMaxRaw = parseInt(gLaneMax?.data || mv['LANEMAX'] || (isBeach ? '' : '8'), 10)
  const laneMin = Number.isFinite(laneMinRaw) ? laneMinRaw : null
  const laneMax = Number.isFinite(laneMaxRaw) ? laneMaxRaw : null
  db.prepare(
    `INSERT INTO swimsession (swimsessionid, sessionnumber, name, course, following, poolglobal, roundtotenths, lanemin, lanemax)
     VALUES (?, ?, ?, ?, 'F', 'F', 'F', ?, ?)`
  ).run(id, sessionNumber, name, course, laneMin, laneMax)
  return id
}

export interface SessionUpdate {
  name?: string
  sessionnumber?: number
  startdate?: string | null
  daytime?: string | null
  endtime?: string | null
  /** LENEX name from the shared editor (or a Splash code) — stored as Splash code */
  course?: number | string
  lanemin?: number | null
  lanemax?: number | null
  warmupfrom?: string | null
  warmupuntil?: string | null
  officialmeeting?: string | null
  remarks?: string | null
  remarksjury?: string | null
  maxentriesathlete?: number | null
  maxentriesrelay?: number | null
  feeathlete?: number | null
  timing?: number | null
  touchpadmode?: number | null
  roundtotenths?: boolean
}

export async function updateSession(sessionId: number, data: SessionUpdate): Promise<void> {
  const db = getLocalDb()
  const sets: string[] = []
  const vals: unknown[] = []

  function timeToTimestamp(t: string | null | undefined): string | null {
    if (!t) return null
    if (t.includes('-') || t.includes('T')) return t
    return `2000-01-01 ${t}:00`
  }

  if (data.name !== undefined) { sets.push('name=?'); vals.push(data.name) }
  if (data.sessionnumber !== undefined) { sets.push('sessionnumber=?'); vals.push(data.sessionnumber) }
  if (data.startdate !== undefined) { sets.push('startdate=?'); vals.push(data.startdate) }
  if (data.daytime !== undefined) { sets.push('daytime=?'); vals.push(timeToTimestamp(data.daytime)) }
  if (data.endtime !== undefined) { sets.push('endtime=?'); vals.push(timeToTimestamp(data.endtime)) }
  if (data.course !== undefined) { sets.push('course=?'); vals.push(courseFromRequest(data.course)) }  // name from the editor → Splash code
  if (data.lanemin !== undefined) { sets.push('lanemin=?'); vals.push(data.lanemin) }
  if (data.lanemax !== undefined) { sets.push('lanemax=?'); vals.push(data.lanemax) }
  if (data.warmupfrom !== undefined) { sets.push('warmupfrom=?'); vals.push(timeToTimestamp(data.warmupfrom)) }
  if (data.warmupuntil !== undefined) { sets.push('warmupuntil=?'); vals.push(timeToTimestamp(data.warmupuntil)) }
  if (data.officialmeeting !== undefined) { sets.push('officialmeeting=?'); vals.push(timeToTimestamp(data.officialmeeting)) }
  if (data.remarks !== undefined) { sets.push('remarks=?'); vals.push(data.remarks) }
  if (data.remarksjury !== undefined) { sets.push('remarksjury=?'); vals.push(data.remarksjury) }
  if (data.maxentriesathlete !== undefined) { sets.push('maxentriesathlete=?'); vals.push(data.maxentriesathlete) }
  if (data.maxentriesrelay !== undefined) { sets.push('maxentriesrelay=?'); vals.push(data.maxentriesrelay) }
  if (data.feeathlete !== undefined) { sets.push('feeathlete=?'); vals.push(data.feeathlete) }
  if (data.timing !== undefined) { sets.push('timing=?'); vals.push(data.timing) }
  if (data.touchpadmode !== undefined) { sets.push('touchpadmode=?'); vals.push(data.touchpadmode) }
  if (data.roundtotenths !== undefined) { sets.push('roundtotenths=?'); vals.push(data.roundtotenths ? 'T' : 'F') }

  if (sets.length === 0) return
  vals.push(sessionId)
  db.prepare(`UPDATE swimsession SET ${sets.join(', ')} WHERE swimsessionid=?`).run(...vals)
  // AGEDATE's year follows the competition's year (#157)
  if (data.startdate !== undefined) followCompetitionYear(db)
}

export async function deleteSession(sessionId: number): Promise<void> {
  const db = getLocalDb()
  db.prepare(`DELETE FROM swimsession WHERE swimsessionid=?`).run(sessionId)
  followCompetitionYear(db)
}

export async function createBreak(
  sessionId: number,
  eventnumber: number,
  name: string,
): Promise<number> {
  const db = getLocalDb()
  const id = nextId('swimevent', 'swimeventid')
  const row = db.prepare(
    `SELECT MAX(sortcode) AS maxsort FROM swimevent WHERE swimsessionid=?`
  ).get(sessionId) as { maxsort: number | null }
  const sortcode = (row.maxsort ?? 0) + 1

  db.prepare(
    `INSERT INTO swimevent
       (swimeventid, swimsessionid, eventnumber, gender, round, sortcode,
        splashmecanedit, masters, pfineignore, seedbonuslast,
        seedexhlast, seedlateentrylast, seedingglobal, twoperlane, combineagegroups, comment, preveventid)
     VALUES (?, ?, ?, NULL, ${ROUND.BREAK}, ?,
             'F','F','F','F','F','F','F','F','F', ?, ${NO_PREV_EVENT})`
  ).run(id, sessionId, eventnumber, sortcode, name)
  return id
}

export async function createEvent(
  sessionId: number,
  eventnumber: number,
  gender: 'M' | 'F' | 'X' | 'ALL',
  distance: number,
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe',
  styleName: string,
): Promise<number> {
  const db = getLocalDb()
  const id = nextId('swimevent', 'swimeventid')
  const gNum = gender === 'ALL' ? 0 : gender === 'M' ? 1 : gender === 'F' ? 2 : 3
  const round = roundFromPhase(phase)

  const styleRow = distance > 0
    ? db.prepare(
        `SELECT swimstyleid FROM swimstyle WHERE distance=? AND relaycount=1 ORDER BY swimstyleid LIMIT 1`
      ).get(distance) as { swimstyleid: number } | undefined
    : null

  let swimstyleid: number
  if (styleRow) {
    swimstyleid = styleRow.swimstyleid
  } else {
    // Pick the first style not already in use, or first available
    const usedStyles = db.prepare(
      `SELECT DISTINCT swimstyleid FROM swimevent WHERE swimstyleid IS NOT NULL`
    ).all() as Array<{ swimstyleid: number }>
    const usedSet = new Set(usedStyles.map(r => r.swimstyleid))

    const available = db.prepare(
      `SELECT swimstyleid FROM swimstyle WHERE relaycount=1 ORDER BY sortcode, swimstyleid`
    ).all() as Array<{ swimstyleid: number }>

    const unused = available.find(s => !usedSet.has(s.swimstyleid))
    if (unused) {
      swimstyleid = unused.swimstyleid
    } else if (available.length > 0) {
      // All used — cycle: pick the next style after the last event in this session
      const lastEvent = db.prepare(
        `SELECT swimstyleid FROM swimevent WHERE swimsessionid=? AND swimstyleid IS NOT NULL ORDER BY sortcode DESC LIMIT 1`
      ).get(sessionId) as { swimstyleid: number } | undefined
      const styleIds = available.map(s => s.swimstyleid)
      if (lastEvent && styleIds.includes(lastEvent.swimstyleid)) {
        const idx = styleIds.indexOf(lastEvent.swimstyleid)
        swimstyleid = styleIds[(idx + 1) % styleIds.length]
      } else {
        swimstyleid = styleIds[0]
      }
    } else {
      // No styles at all — create one
      swimstyleid = nextId('swimstyle', 'swimstyleid')
      db.prepare(
        `INSERT INTO swimstyle (swimstyleid, distance, relaycount, name, stroke) VALUES (?, ?, 1, ?, 1)`
      ).run(swimstyleid, distance || 100, styleName || 'New Event')
    }
  }

  const sortRow = db.prepare(
    `SELECT MAX(sortcode) AS maxsort FROM swimevent WHERE swimsessionid=?`
  ).get(sessionId) as { maxsort: number | null }
  const sortcode = (sortRow.maxsort ?? 0) + 1

  db.prepare(
    `INSERT INTO swimevent
       (swimeventid, swimsessionid, eventnumber, gender, round, swimstyleid, sortcode,
        internalevent, splashmecanedit, masters, pfineignore, seedbonuslast,
        seedexhlast, seedlateentrylast, seedingglobal, twoperlane, combineagegroups, preveventid)
     VALUES (?, ?, ?, ?, ?, ?, ?,
             'F','F','F','F','F','F','F','F','F','F', ${NO_PREV_EVENT})`
  ).run(id, sessionId, eventnumber, gNum, round, swimstyleid, sortcode)
  regenerateCombinedEvents(db)
  regeneratePointScores(db)
  return id
}

export async function deleteEvent(eventId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  // Cascade: deleting a prelim also deletes any paired final(s) so none are left orphaned
  db.prepare(`DELETE FROM swimevent WHERE preveventid=?`).run(eventId)
  db.prepare(`DELETE FROM swimevent WHERE swimeventid=?`).run(eventId)
  regenerateCombinedEvents(db)
  regeneratePointScores(db)
}

/**
 * Non-blocking post-import check (used by LENEX import and SMB restore) to surface
 * Splash numbering / pairing anomalies without rejecting real Splash files.
 */
export function validateImportedEventNumbers(injectedDb?: ReturnType<typeof getLocalDb>): string[] {
  const db = injectedDb ?? getLocalDb()
  const rows = db.prepare(
    `SELECT swimeventid, eventnumber, preveventid, internalevent FROM swimevent ORDER BY sortcode, swimeventid`
  ).all() as Array<{ swimeventid: number; eventnumber: number | null; preveventid: number | null; internalevent: string | null }>

  const nonAdmin = rows.filter(r => r.internalevent !== 'T')
  const byId = new Map(nonAdmin.map(r => [r.swimeventid, r]))
  const warnings: string[] = []

  // 1. Dangling preveventid links (different eventnumber between prelim and final is valid,
  // e.g. when finals are moved to a separate session and re-numbered sequentially)
  for (const ev of nonAdmin) {
    const prevId = linkedPrelim(ev.preveventid)
    if (prevId === null) continue
    const prelim = byId.get(prevId)
    if (!prelim) {
      warnings.push(`Event #${ev.eventnumber ?? ev.swimeventid} (id=${ev.swimeventid}) links to missing prelim id=${prevId}`)
    }
  }

  // 2. Duplicate eventnumber across unrelated non-admin events
  const byNumber = new Map<number, typeof nonAdmin>()
  for (const ev of nonAdmin) {
    if (ev.eventnumber == null) continue
    const list = byNumber.get(ev.eventnumber) ?? []
    list.push(ev)
    byNumber.set(ev.eventnumber, list)
  }
  for (const [num, group] of byNumber) {
    if (group.length < 2) continue
    const ids = new Set(group.map(e => e.swimeventid))
    const allPaired = group.every(e => {
      const prevId = linkedPrelim(e.preveventid)
      const hasLinkedFinal = group.some(other => linkedPrelim(other.preveventid) === e.swimeventid)
      return (prevId !== null && ids.has(prevId)) || hasLinkedFinal
    })
    if (!allPaired) {
      warnings.push(`Duplicate event number #${num} shared by ${group.length} unrelated events`)
    }
  }

  return warnings
}

export async function duplicateEvent(sourceEventId: number, targetSessionId: number): Promise<number> {
  const db = getLocalDb()

  // Read the source event
  const src = db.prepare(`SELECT * FROM swimevent WHERE swimeventid = ?`).get(sourceEventId) as Record<string, unknown> | undefined
  if (!src) throw new Error(`Event ${sourceEventId} not found`)

  // Assign new ID, number, and sortcode
  const newId = nextId('swimevent', 'swimeventid')
  const allNums = (db.prepare(`SELECT eventnumber FROM swimevent`).all() as Array<{ eventnumber: number }>)
    .map(r => r.eventnumber ?? 0)
  const newNum = Math.max(...allNums, 0) + 1
  const sortRow = db.prepare(
    `SELECT MAX(sortcode) AS maxsort FROM swimevent WHERE swimsessionid=?`
  ).get(targetSessionId) as { maxsort: number | null }
  const sortcode = (sortRow.maxsort ?? 0) + 1

  // Insert the duplicated event
  db.prepare(
    `INSERT INTO swimevent
       (swimeventid, swimsessionid, eventnumber, gender, round, swimstyleid, sortcode,
        internalevent, splashmecanedit, masters, pfineignore, seedbonuslast,
        seedexhlast, seedlateentrylast, seedingglobal, twoperlane, combineagegroups,
        comment, daytime, duration, entrytimeconversion, entrytimepercent,
        externalid, fee, finalorder, lanemax, maxentries, singleheats, sponsor, preveventid)
     VALUES (?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, ?, ?, ${NO_PREV_EVENT})`
  ).run(
    newId, targetSessionId, newNum, src.gender, src.round, src.swimstyleid, sortcode,
    src.internalevent ?? 'F', src.splashmecanedit ?? 'F', src.masters ?? 'F',
    src.pfineignore ?? 'F', src.seedbonuslast ?? 'F',
    src.seedexhlast ?? 'F', src.seedlateentrylast ?? 'F', src.seedingglobal ?? 'F',
    src.twoperlane ?? 'F', src.combineagegroups ?? 'F',
    src.comment, src.daytime, src.duration, src.entrytimeconversion, src.entrytimepercent,
    src.externalid, src.fee, src.finalorder, src.lanemax, src.maxentries, src.singleheats, src.sponsor,
  )

  // Duplicate age groups
  const ageGroups = db.prepare(`SELECT * FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`).all(sourceEventId) as Array<Record<string, unknown>>
  for (const ag of ageGroups) {
    const newAgId = nextId('agegroup', 'agegroupid')
    db.prepare(
      `INSERT INTO agegroup
         (agegroupid, swimeventid, name, code, agemin, agemax, agemin2, agemax2,
          agebytotal, gender, heatcount, fastheatcount, resultcount, sortcode,
          externalid, useformedals, useforscoring, allofficial, forceprelim,
          seedwithtsonly, athletestatuses, clubids, handicaps, heatqualipriority,
          levelmax, levelmin, nationality, nationregions, scoretype, swimlevels,
          winnertitle, foreigncount, finalseedtype)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?,
               ?, ?, ?)`
    ).run(
      newAgId, newId, ag.name, ag.code, ag.agemin, ag.agemax, ag.agemin2, ag.agemax2,
      ag.agebytotal ?? 'F', ag.gender, ag.heatcount, ag.fastheatcount, ag.resultcount, ag.sortcode,
      ag.externalid, ag.useformedals ?? 'T', ag.useforscoring ?? 'T', ag.allofficial ?? 'T',
      ag.forceprelim ?? 'F', ag.seedwithtsonly ?? 'F', ag.athletestatuses, ag.clubids,
      ag.handicaps, ag.heatqualipriority, ag.levelmax, ag.levelmin, ag.nationality,
      ag.nationregions, ag.scoretype, ag.swimlevels, ag.winnertitle, ag.foreigncount, ag.finalseedtype,
    )
  }

  regenerateCombinedEvents(db)
  regeneratePointScores(db)
  return newId
}

/** An age group's bounds as a comparable key: Open (-1, 99+ or NULL max) is one range. */
export function ageRangeKey(agemin: number | null, agemax: number | null): string {
  const norm = (v: number | null) => (v == null || v < 0 || v >= 99 ? -1 : v)
  return `${norm(agemin)}:${norm(agemax)}`
}

/** Refuses a second age group with the same ages on one event: Splash places swims
 *  by age, not by agegroup id, so it would list every athlete in both. */
function assertNoTwinAgeGroup(
  db: ReturnType<typeof getLocalDb>, eventId: number,
  agemin: number | null, agemax: number | null, excludeId?: number,
): void {
  const key = ageRangeKey(agemin, agemax)
  const others = db.prepare(`SELECT agegroupid, agemin, agemax FROM agegroup WHERE swimeventid=?`).all(eventId) as
    { agegroupid: number; agemin: number | null; agemax: number | null }[]
  if (others.some(o => o.agegroupid !== excludeId && ageRangeKey(o.agemin, o.agemax) === key)) {
    throw new Error('Cette épreuve a déjà une catégorie avec ces âges')
  }
}

export async function createAgeGroup(
  eventId: number,
  name: string,
  minAge: number,
  maxAge: number | null,
  gender: 'M' | 'F' | 'X' | 'ALL',
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<number> {
  const db = injectedDb ?? getLocalDb()
  assertNoTwinAgeGroup(db, eventId, minAge ?? NO_AGE_LIMIT, maxAge ?? NO_AGE_LIMIT)
  const id = nextId('agegroup', 'agegroupid', db)
  const gNum = gender === 'ALL' ? 0 : gender === 'M' ? 1 : gender === 'F' ? 2 : 3
  const sortRow = db.prepare(
    `SELECT MAX(sortcode) AS maxsort FROM agegroup WHERE swimeventid=?`
  ).get(eventId) as { maxsort: number | null }
  const sortcode = (sortRow.maxsort ?? 0) + 1
  // Default heatcount: 2 for finals (A+B), 1 otherwise
  const evRound = db.prepare(`SELECT round FROM swimevent WHERE swimeventid=?`).get(eventId) as { round: number | null } | undefined
  const heatcount = evRound?.round === ROUND.FIN ? 2 : 1
  db.prepare(
    `INSERT INTO agegroup
       (agegroupid, swimeventid, name, agemin, agemax, gender, heatcount, sortcode,
        useformedals, useforscoring, allofficial, agebytotal, forceprelim, seedwithtsonly)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'T','T','T','F','F','F')`
  ).run(id, eventId, name, minAge ?? NO_AGE_LIMIT, maxAge ?? NO_AGE_LIMIT, gNum, heatcount, sortcode)
  regenerateCombinedEvents(db)
  regeneratePointScores(db)
  return id
}

export async function deleteAgeGroup(agegroupId: number): Promise<void> {
  const db = getLocalDb()
  db.prepare(`DELETE FROM agegroup WHERE agegroupid=?`).run(agegroupId)
  regenerateCombinedEvents(db)
  regeneratePointScores(db)
}

/**
 * Move an age group (and every entry registered under it) from its current
 * event to a different event of the same swim style. Used to split an event
 * that hosts multiple age brackets (e.g. move "19 ans et plus" out of an
 * event it shares with "15-18 ans" into its own event) without losing
 * entries — recreating the age group elsewhere would orphan its swimresult
 * rows since they're keyed by (swimeventid, agegroupid).
 *
 * Entries seeded into heats are unseeded as part of the move (heats are
 * per-event; moving them across events risks heat-number collisions), so
 * both the source and target events need "Générer séries" re-run afterward.
 */
export async function moveAgeGroup(agegroupId: number, targetEventId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  const db = injectedDb ?? getLocalDb()

  const ag = db.prepare(`SELECT agegroupid, swimeventid FROM agegroup WHERE agegroupid=?`).get(agegroupId) as
    { agegroupid: number; swimeventid: number } | undefined
  if (!ag) throw new Error('Age group not found')

  const sourceEventId = ag.swimeventid
  if (sourceEventId === targetEventId) return

  const sourceEvent = db.prepare(
    `SELECT ss.swimstyleid, ss.relaycount FROM swimevent e JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid WHERE e.swimeventid=?`
  ).get(sourceEventId) as { swimstyleid: number; relaycount: number } | undefined
  const targetEvent = db.prepare(
    `SELECT ss.swimstyleid, ss.relaycount FROM swimevent e JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid WHERE e.swimeventid=?`
  ).get(targetEventId) as { swimstyleid: number; relaycount: number } | undefined

  if (!targetEvent) throw new Error('Target event not found')
  if (!sourceEvent || sourceEvent.swimstyleid !== targetEvent.swimstyleid) {
    throw new Error('Target event must be the same swim style as the age group\'s current event')
  }
  if (sourceEvent.relaycount > 1 || targetEvent.relaycount > 1) {
    throw new Error('Moving age groups is only supported for individual events, not relays')
  }

  const validated = db.prepare(`
    SELECT 1 FROM swimresult r JOIN heat h ON r.heatid = h.heatid
    WHERE r.swimeventid=? AND r.agegroupid=? AND h.racestatus = 5
    LIMIT 1
  `).get(sourceEventId, agegroupId)
  if (validated) {
    throw new Error('Cannot move: some heats for this age group are already validated. Invalidate them first.')
  }

  // Same bracket already in the target (e.g. a women's event's 15-18 moved into
  // the "All" event that already has its own 15-18)? Merge into it instead of
  // leaving two identical age groups side by side.
  const moving = db.prepare(`SELECT agemin, agemax FROM agegroup WHERE agegroupid=?`).get(agegroupId) as
    { agemin: number | null; agemax: number | null }
  const twin = (db.prepare(`SELECT agegroupid, agemin, agemax FROM agegroup WHERE swimeventid=? ORDER BY sortcode, agegroupid`).all(targetEventId) as
    { agegroupid: number; agemin: number | null; agemax: number | null }[])
    .find(t => ageRangeKey(t.agemin, t.agemax) === ageRangeKey(moving.agemin, moving.agemax))

  const move = db.transaction(() => {
    if (twin) {
      // Entries join the existing age group; the emptied one is dropped.
      db.prepare(`
        UPDATE swimresult SET heatid=NULL, lane=NULL, swimeventid=?, agegroupid=?
        WHERE swimeventid=? AND agegroupid=?
      `).run(targetEventId, twin.agegroupid, sourceEventId, agegroupId)
      db.prepare(`DELETE FROM agegroup WHERE agegroupid=?`).run(agegroupId)
      return
    }
    // Unseed affected entries — heats are per-event, so existing heat/lane
    // assignments in the source event don't carry over to the target event.
    db.prepare(`
      UPDATE swimresult SET heatid=NULL, lane=NULL, swimeventid=?
      WHERE swimeventid=? AND agegroupid=?
    `).run(targetEventId, sourceEventId, agegroupId)

    const sortRow = db.prepare(`SELECT MAX(sortcode) AS maxsort FROM agegroup WHERE swimeventid=?`).get(targetEventId) as { maxsort: number | null }
    const sortcode = (sortRow.maxsort ?? 0) + 1

    db.prepare(`UPDATE agegroup SET swimeventid=?, sortcode=? WHERE agegroupid=?`).run(targetEventId, sortcode, agegroupId)
  })
  move()

  regenerateCombinedEvents(db)
  regeneratePointScores(db)
}

// ── Write: athlete ────────────────────────────────────────────────────────────

export async function saveAthlete(a: {
  id: number; lastName: string; firstName: string; birthDate: string
  gender: 'M' | 'F'; nation: string; clubCode: string; clubName: string
  licence?: string; birthPlace?: string; handicapex?: string
}, injectedDb?: ReturnType<typeof getLocalDb>): Promise<{ id: number }> {
  const db = injectedDb ?? getLocalDb()
  const gNum = a.gender === 'F' ? 2 : 1

  let clubId: number | null = null
  if (a.clubCode) {
    const clubRow = db.prepare(`SELECT clubid FROM club WHERE code=?`).get(a.clubCode) as { clubid: number } | undefined
    if (clubRow) {
      clubId = clubRow.clubid
      db.prepare(`UPDATE club SET name=? WHERE clubid=?`).run(a.clubName, clubId)
    } else {
      clubId = nextId('club', 'clubid', db)
      db.prepare(`INSERT INTO club (clubid, code, name) VALUES (?, ?, ?)`).run(clubId, a.clubCode, a.clubName)
    }
  }

  if (!a.id) {
    const newId = nextId('athlete', 'athleteid', db)
    db.prepare(
      `INSERT INTO athlete (athleteid, firstname, lastname, birthdate, gender, nation, license, domicile, clubid, handicapex)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(newId, a.firstName, a.lastName, a.birthDate || null, gNum, a.nation,
          a.licence || null, a.birthPlace || null, clubId, a.handicapex || null)
    return { id: newId }
  }

  db.prepare(
    `UPDATE athlete
     SET firstname=?, lastname=?, birthdate=?, gender=?, nation=?,
         license=?, domicile=?, clubid=?, handicapex=?
     WHERE athleteid=?`
  ).run(a.firstName, a.lastName, a.birthDate || null, gNum, a.nation,
        a.licence || null, a.birthPlace || null, clubId, a.handicapex || null, a.id)
  return { id: a.id }
}

/**
 * Reassign an athlete to a different (existing) club, without deleting and
 * recreating the athlete. Blocked while the athlete is on a relay team, since
 * relay eligibility/composition rules are computed from club membership and
 * would silently go stale otherwise.
 */
export function setAthleteClub(athleteId: number, clubId: number, injectedDb?: ReturnType<typeof getLocalDb>): void {
  const db = injectedDb ?? getLocalDb()
  const club = db.prepare(`SELECT clubid FROM club WHERE clubid=?`).get(clubId) as { clubid: number } | undefined
  if (!club) throw new Error('Club not found')
  const onRelay = db.prepare(`SELECT 1 FROM relayposition WHERE athleteid=?`).get(athleteId)
  if (onRelay) throw new Error('Cannot change club while athlete is on a relay team — remove them from all relay teams first')
  db.prepare(`UPDATE athlete SET clubid=? WHERE athleteid=?`).run(clubId, athleteId)
}

/**
 * Delete an athlete entirely: their individual entries, relay memberships, then the
 * athlete record itself (no FK cascade defined on athleteid in schema.ts, so each is
 * removed explicitly). Blocked if the athlete has an entry in a validated heat, same as
 * other heat-modification guards (assertHeatNotValidated/assertHeatIdNotValidated above).
 */
export function deleteAthlete(athleteId: number, injectedDb?: ReturnType<typeof getLocalDb>): void {
  const db = injectedDb ?? getLocalDb()

  const validated = db.prepare(`
    SELECT 1 FROM swimresult r JOIN heat h ON r.heatid = h.heatid
    WHERE r.athleteid = ? AND h.racestatus = 5
    UNION
    SELECT 1 FROM relayposition rp JOIN relay rl ON rp.relayid = rl.relayid JOIN heat h ON rl.heatid = h.heatid
    WHERE rp.athleteid = ? AND h.racestatus = 5
  `).get(athleteId, athleteId)
  if (validated) {
    throw new Error('Cannot delete: athlete has results in a validated heat')
  }

  db.prepare(`DELETE FROM swimresult WHERE athleteid = ?`).run(athleteId)
  db.prepare(`DELETE FROM relayposition WHERE athleteid = ?`).run(athleteId)
  db.prepare(`DELETE FROM athlete WHERE athleteid = ?`).run(athleteId)
}

// ── Local SQLite schema — imported from schema.ts to avoid circular dependency ──

import { runSchemaInit } from './schema'
import { swimstyleNameEn, swimstyleQuantumCode } from './swimstyleNames'

export { runSchemaInit }

// ── Heat generation ───────────────────────────────────────────────────────────

export interface GenerateHeatsResult {
  heatsCreated: number
  entriesAssigned: number
}

/**
 * Generate heats for a given event (or all events in a session).
 *
 * Implements FINA/World Aquatics SW 3.1 seeding rules:
 * - Circle seeding (prelims): distribute swimmers evenly across heats
 * - Pyramid seeding (finals): fastest swimmers in last heat
 * - Straight seeding: fastest in heat 1, sequential fill
 * - "Last N heats" rule (fastheatcount): only circle-seed the last N heats
 * - Qualification period filtering (QUALIFROM/QUALITO)
 * - Seed bonus/exhibition/late entries last
 * - Combine age groups option
 * - Minimum swimmers per heat enforcement
 * - Center-out lane assignment (or custom via lanesbyplace)
 */
export async function generateHeats(eventId?: number, sessionId?: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<GenerateHeatsResult> {
  const db = injectedDb ?? getLocalDb()
  let totalHeats = 0
  let totalAssigned = 0

  // ── Load meet-level seeding config from MEETVALUES ──
  const meetCfg = readMeetValues(db)
  const globalSeedMethod = parseInt(meetCfg.SEEDMETHOD ?? '1', 10) // 0=circle, 1=pyramid (default, Québec §4.3.2), 2=straight
  const globalFastHeatCount = parseInt(meetCfg.FASTHEATCOUNT ?? '0', 10) // FINA last-N-heats rule
  const globalSeedBonusLast = meetCfg.SEEDBONUSLAST === 'T'
  const globalSeedExhLast = meetCfg.SEEDEXHLAST === 'T'
  const globalSeedLateLast = meetCfg.SEEDLATELAST === 'T'
  const globalCombineAgeGroups = meetCfg.COMBINEAGEGROUPS === 'T'
  // Minimum swimmers per heat: MEETVALUES.MINPERHEAT (Splash hardcodes 3; new meets get 3, 0 = off)
  const globalMinPerHeat = Math.max(0, parseInt(meetCfg.MINPERHEAT ?? '3', 10) || 0)
  const qualiFrom = meetCfg.QUALIFROM || null // date string e.g. "2024-01-01"
  const qualiTo = meetCfg.QUALITO || null
  const qualiCourse = parseInt(meetCfg.QUALICOURSE ?? '0', 10) // 0=all, 1=same course only

  // Determine which events to process
  let eventIds: number[]
  if (eventId) {
    eventIds = [eventId]
  } else if (sessionId) {
    eventIds = (db.prepare(
      `SELECT swimeventid FROM swimevent WHERE swimsessionid=? AND internalevent='F' ORDER BY sortcode`
    ).all(sessionId) as Array<{ swimeventid: number }>).map(r => r.swimeventid)
  } else {
    eventIds = (db.prepare(
      `SELECT swimeventid FROM swimevent WHERE internalevent='F' ORDER BY sortcode`
    ).all() as Array<{ swimeventid: number }>).map(r => r.swimeventid)
  }

  if (eventIds.length === 0) return { heatsCreated: 0, entriesAssigned: 0 }

  // ── Check if this is a beach meet ──
  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const isBeachMeet = (meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH'

  if (isBeachMeet) {
    // Beach mode: random heat assignment, no lanes, max participants from swimstyle.distance
    return generateHeatsBeach(db, eventIds)
  }

  // Get session lane config (use first session's config as default)
  const sessionRow = db.prepare(`
    SELECT lanemin, lanemax, lanesbyplace, course FROM swimsession ORDER BY sessionnumber LIMIT 1
  `).get() as { lanemin: number | null; lanemax: number | null; lanesbyplace: string | null; course: number | null } | undefined

  const defaultLaneMin = sessionRow?.lanemin ?? 1
  const defaultLaneMax = sessionRow?.lanemax ?? 8
  const meetCourse = sessionRow?.course ?? 1

  for (const evId of eventIds) {
    // Get event-specific config
    const evRow = db.prepare(`
      SELECT e.seedbonuslast, e.seedexhlast, e.seedlateentrylast, e.combineagegroups,
             s.lanemin, s.lanemax, s.lanesbyplace, s.course
      FROM swimevent e
      JOIN swimsession s ON e.swimsessionid = s.swimsessionid
      WHERE e.swimeventid=?
    `).get(evId) as {
      seedbonuslast: string | null; seedexhlast: string | null; seedlateentrylast: string | null
      combineagegroups: string | null
      lanemin: number | null; lanemax: number | null; lanesbyplace: string | null; course: number | null
    } | undefined

    const laneMin = evRow?.lanemin ?? defaultLaneMin
    const laneMax = evRow?.lanemax ?? defaultLaneMax
    const laneCount = laneMax - laneMin + 1
    if (laneCount < 1) {
      throw new Error(`Invalid lane configuration for event ${evId}: laneMin=${laneMin}, laneMax=${laneMax}`)
    }
    const eventCourse = evRow?.course ?? meetCourse

    const isRelayEvent = ((db.prepare(
      `SELECT ss.relaycount FROM swimevent e JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid WHERE e.swimeventid=?`
    ).get(evId) as { relaycount: number | null } | undefined)?.relaycount ?? 1) > 1

    // Event-level overrides (fall back to global config)
    const seedBonusLast = evRow?.seedbonuslast === 'T' || globalSeedBonusLast
    const seedExhLast = evRow?.seedexhlast === 'T' || globalSeedExhLast
    const seedLateLast = evRow?.seedlateentrylast === 'T' || globalSeedLateLast
    const combineAgeGroups = evRow?.combineagegroups === 'T' || globalCombineAgeGroups

    // Parse custom lane order from session
    const customLaneOrder = parseLanesbyplace(evRow?.lanesbyplace ?? sessionRow?.lanesbyplace)

    // Get age groups for this event
    const ageGroups = db.prepare(`
      SELECT agegroupid, fastheatcount FROM agegroup WHERE swimeventid=? ORDER BY sortcode
    `).all(evId) as Array<{ agegroupid: number; fastheatcount: number | null }>

    // Heat distribution is meet-level only (MEETVALUES.SEEDMETHOD). agegroup.finalseedtype is
    // Splash's "sort order lanes in finals" (1 = by swum time, 3 = paranatation points), NOT a
    // seeding method, and agegroup.heatcount is the number of finals (A, B, C...) on a FIN event,
    // not a minimum number of heats — neither is read here.
    const seedType = globalSeedMethod
    const minHeats = 1

    // Skip events that have any validated heats (racestatus = 5)
    const validatedCount = (db.prepare(
      `SELECT COUNT(*) AS c FROM heat WHERE swimeventid = ? AND racestatus = 5`
    ).get(evId) as { c: number }).c
    if (validatedCount > 0) continue

    // Delete existing heats for this event
    db.prepare(`DELETE FROM heat WHERE swimeventid=?`).run(evId)
    // Reset heat assignments for all results/teams in this event
    if (isRelayEvent) {
      db.prepare(`UPDATE relay SET heatid=NULL, lane=NULL WHERE swimeventid=?`).run(evId)
    } else {
      db.prepare(`UPDATE swimresult SET heatid=NULL, lane=NULL WHERE swimeventid=?`).run(evId)
    }

    // Determine groups to process
    if (combineAgeGroups || ageGroups.length === 0) {
      // Combine all entries into one pool
      const fastCount = ageGroups.length > 0 ? (ageGroups[0].fastheatcount ?? globalFastHeatCount) : globalFastHeatCount

      const entries = loadEntries(db, evId, null, seedBonusLast, seedExhLast, seedLateLast, qualiFrom, qualiTo, qualiCourse, eventCourse, isRelayEvent)
      if (entries.length > 0) {
        const result = seedAndAssignHeats(db, evId, null, entries, laneCount, laneMin, laneMax, minHeats, seedType, fastCount, globalMinPerHeat, customLaneOrder, isRelayEvent)
        totalHeats += result.heats
        totalAssigned += result.assigned
      }
    } else {
      // Check if entries actually have agegroupid assigned
      const hasAgAssigned = (db.prepare(
        isRelayEvent
          ? `SELECT COUNT(*) as c FROM relay WHERE swimeventid=? AND agegroupid IS NOT NULL`
          : `SELECT COUNT(*) as c FROM swimresult WHERE swimeventid=? AND agegroupid IS NOT NULL`
      ).get(evId) as { c: number }).c > 0

      if (!hasAgAssigned) {
        // Entries don't have agegroupid set — treat as combined (use first age group's config)
        const fastCount = ageGroups[0].fastheatcount ?? globalFastHeatCount

        const entries = loadEntries(db, evId, null, seedBonusLast, seedExhLast, seedLateLast, qualiFrom, qualiTo, qualiCourse, eventCourse, isRelayEvent)
        if (entries.length > 0) {
          const result = seedAndAssignHeats(db, evId, null, entries, laneCount, laneMin, laneMax, minHeats, seedType, fastCount, globalMinPerHeat, customLaneOrder, isRelayEvent)
          totalHeats += result.heats
          totalAssigned += result.assigned
        }
      } else {
        // Process each age group separately
        for (const ag of ageGroups) {
          const fastCount = ag.fastheatcount ?? globalFastHeatCount

          const entries = loadEntries(db, evId, ag.agegroupid, seedBonusLast, seedExhLast, seedLateLast, qualiFrom, qualiTo, qualiCourse, eventCourse, isRelayEvent)
          if (entries.length > 0) {
            const result = seedAndAssignHeats(db, evId, ag.agegroupid, entries, laneCount, laneMin, laneMax, minHeats, seedType, fastCount, globalMinPerHeat, customLaneOrder, isRelayEvent)
            totalHeats += result.heats
            totalAssigned += result.assigned
          }
        }
      }
    }
    fillHeatAgeGroups(db, evId)
  }

  return { heatsCreated: totalHeats, entriesAssigned: totalAssigned }
}

// ── Beach heat generation ─────────────────────────────────────────────────────

/**
 * Beach mode heat generation. Beach prelims are run on the beach, outside the app: the app only
 * handles the final, so every event gets exactly ONE heat holding all its entries (no splitting).
 * - Entry order is random (no seeding by time, no lanes: sequential placeholder numbers)
 * - The event's position limit (swimevent.maxentries, else swimstyle.distance, else 16; 0 = none) is
 *   NOT a heat size and nothing is trimmed here: the heat holds everybody registered. The marshal
 *   then removes from the heat whoever did not check in ("Retirer de la série"), adds latecomers
 *   ("Ajouter") and marks DNS those who checked in but did not show; position entry (capped) and
 *   heat validation (blocked while more are in the heat and in the running than places) keep it
 *   within the limit.
 */
function generateHeatsBeach(
  db: ReturnType<typeof getLocalDb>,
  eventIds: number[],
): GenerateHeatsResult {
  let totalHeats = 0
  let totalAssigned = 0

  // Assign beach numbers to any athletes with entries but no beach number yet — individual
  // (swimresult) or relay-only (relayposition/relay) entries alike
  const eventPlaceholders = eventIds.map(() => '?').join(',')
  const athletesMissingNumber = db.prepare(`
    SELECT DISTINCT athleteid FROM (
      SELECT a.athleteid AS athleteid
      FROM athlete a
      JOIN swimresult r ON r.athleteid = a.athleteid
      WHERE r.swimeventid IN (${eventPlaceholders})
        AND (a.nameprefix IS NULL OR a.nameprefix = '')
      UNION ALL
      SELECT a.athleteid AS athleteid
      FROM athlete a
      JOIN relayposition rp ON rp.athleteid = a.athleteid
      JOIN relay rl ON rl.relayid = rp.relayid
      WHERE rl.swimeventid IN (${eventPlaceholders})
        AND (a.nameprefix IS NULL OR a.nameprefix = '')
    )
  `).all(...eventIds, ...eventIds) as Array<{ athleteid: number }>

  for (const row of athletesMissingNumber) {
    assignLateBeachNumber(db, row.athleteid)
  }

  for (const evId of eventIds) {
    // Skip events that have any validated heats
    const validatedCount = (db.prepare(
      `SELECT COUNT(*) AS c FROM heat WHERE swimeventid = ? AND racestatus = 5`
    ).get(evId) as { c: number }).c
    if (validatedCount > 0) continue

    // Get max participants from swimevent.maxentries (override) or swimstyle.distance (default)
    const styleRow = db.prepare(`
      SELECT e.maxentries, ss.distance, ss.relaycount FROM swimevent e
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE e.swimeventid = ?
    `).get(evId) as { maxentries: number | null; distance: number | null; relaycount: number | null } | undefined
    const isRelayEvent = (styleRow?.relaycount ?? 1) > 1

    // Delete existing heats for this event
    db.prepare(`DELETE FROM heat WHERE swimeventid=?`).run(evId)

    let entries: Array<{ id: number; status: number | null }>
    if (isRelayEvent) {
      db.prepare(`UPDATE relay SET heatid=NULL, lane=NULL WHERE swimeventid=?`).run(evId)
      entries = db.prepare(
        `SELECT relayid AS id, resultstatus AS status FROM relay WHERE swimeventid=? ORDER BY relayid`
      ).all(evId) as Array<{ id: number; status: number | null }>
    } else {
      db.prepare(`UPDATE swimresult SET heatid=NULL, lane=NULL WHERE swimeventid=?`).run(evId)
      entries = db.prepare(
        `SELECT swimresultid AS id, resultstatus AS status FROM swimresult WHERE swimeventid=? ORDER BY swimresultid`
      ).all(evId) as Array<{ id: number; status: number | null }>
    }
    const entryIds = entries.map(e => e.id)

    // Position limit: swimevent.maxentries overrides swimstyle.distance; 0 = no limit.
    // Always ONE heat, even for an event with no entries (so it shows on the schedule).
    const limit = beachHeatCap(styleRow?.maxentries, styleRow?.distance)

    // Shuffle entries randomly (Fisher-Yates)
    const shuffled = [...entryIds]
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }

    const heatId = nextId('heat', 'heatid', db)
    db.prepare(
      `INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode)
       VALUES (?, ?, 1, ${HEAT_SEEDED}, 100)`
    ).run(heatId, evId)
    totalHeats++

    const updateEntry = db.prepare(
      isRelayEvent
        ? `UPDATE relay SET heatid=?, lane=? WHERE relayid=?`
        : `UPDATE swimresult SET heatid=?, lane=? WHERE swimresultid=?`
    )
    shuffled.forEach((entryId, i) => {
      // No lane assignment for beach — use sequential number as placeholder
      updateEntry.run(heatId, i + 1, entryId)
      totalAssigned++
    })
  }
  for (const evId of eventIds) fillHeatAgeGroups(db, evId)

  return { heatsCreated: totalHeats, entriesAssigned: totalAssigned }
}

/** Beach heat cap: maxentries (event) over distance (style); 0 = no limit; unset = 16. */
function beachHeatCap(maxentries: number | null | undefined, distance: number | null | undefined): number {
  const v = maxentries ?? distance
  if (v == null) return 16
  return v <= 0 ? 0 : v
}

// ── Entry loading with priority ordering ──────────────────────────────────────

interface EntryRow {
  id: number
  entrytime: number | null
  bonusentry: string | null
  lateentry: string | null
  infocode: string | null
  qtdate: string | number | null
  entrycourse: number | null
  resultstatus: number | null
}

function loadEntries(
  db: ReturnType<typeof getLocalDb>,
  eventId: number,
  agegroupId: number | null,
  seedBonusLast: boolean,
  seedExhLast: boolean,
  seedLateLast: boolean,
  qualiFrom: string | null,
  qualiTo: string | null,
  qualiCourse: number,
  eventCourse: number,
  isRelay = false,
): EntryRow[] {
  // `relay` has no bonusentry/lateentry/infocode/qtdate/entrycourse columns — a relay
  // entry is regular timed / NT, or exhibition when the team is HC (resultstatus=4).
  const sql = isRelay
    ? `SELECT relayid AS id, entrytime, NULL AS bonusentry, NULL AS lateentry, NULL AS infocode, NULL AS qtdate, NULL AS entrycourse, resultstatus
       FROM relay
       WHERE swimeventid=?${agegroupId != null ? ' AND agegroupid=?' : ''}
       ORDER BY relayid`
    : `SELECT swimresultid AS id, entrytime, bonusentry, lateentry, infocode, qtdate, entrycourse, resultstatus
       FROM swimresult
       WHERE swimeventid=?${agegroupId != null ? ' AND agegroupid=?' : ''}
       ORDER BY swimresultid`
  const entries: EntryRow[] = agegroupId != null
    ? db.prepare(sql).all(eventId, agegroupId) as EntryRow[]
    : db.prepare(sql).all(eventId) as EntryRow[]

  // 0 means "no time" (same as NULL): rows written by Splash or an LXF 00:00:00.00 must seed last
  for (const e of entries) if (e.entrytime === 0) e.entrytime = null

  // Apply qualification period filter: entries outside the period lose their time
  if (qualiFrom || qualiTo) {
    for (const e of entries) {
      if (e.entrytime != null && e.qtdate) {
        const qtd = parseOleDate(e.qtdate) // handles both OLE doubles and ISO strings
        if (!qtd) continue
        if (qualiFrom && qtd < qualiFrom) e.entrytime = null
        if (qualiTo && qtd > qualiTo) e.entrytime = null
      }
      // Course filter: if qualiCourse=1 (same course only), reject times from different course
      if (qualiCourse === 1 && e.entrytime != null && e.entrycourse != null && e.entrycourse !== eventCourse) {
        e.entrytime = null
      }
    }
  }

  // Sort entries by priority groups, then by time within each group
  // Priority: 1=regular timed, 2=late (if seedLateLast), 3=bonus (if seedBonusLast),
  //           4=exhibition (if seedExhLast), 5=NTs
  entries.sort((a, b) => {
    const pa = entryPriority(a, seedBonusLast, seedExhLast, seedLateLast)
    const pb = entryPriority(b, seedBonusLast, seedExhLast, seedLateLast)
    if (pa !== pb) return pa - pb
    // Within same priority, sort by time (NTs last)
    if (a.entrytime == null && b.entrytime == null) return 0
    if (a.entrytime == null) return 1
    if (b.entrytime == null) return -1
    return a.entrytime - b.entrytime
  })

  return entries
}

function entryPriority(e: EntryRow, seedBonusLast: boolean, seedExhLast: boolean, seedLateLast: boolean): number {
  // Exhibition entries: HC (resultstatus=4, how the app and team-app mark hors concours)
  // or Splash's infocode containing 'EXH'
  if (seedExhLast && (e.resultstatus === 4 || (e.infocode && e.infocode.toUpperCase().includes('EXH')))) return 4
  // Bonus entries
  if (seedBonusLast && e.bonusentry === 'T') return 3
  // Late entries
  if (seedLateLast && e.lateentry === 'T') return 2
  // NT entries always last within their priority group
  if (e.entrytime == null) return 5
  // Regular timed entries
  return 1
}

// ── Core seeding and lane assignment ──────────────────────────────────────────

function seedAndAssignHeats(
  db: ReturnType<typeof getLocalDb>,
  eventId: number,
  agegroupId: number | null,
  entries: EntryRow[],
  laneCount: number,
  laneMin: number,
  laneMax: number,
  minHeats: number,
  seedType: number,
  fastHeatCount: number,
  minPerHeat: number,
  customLaneOrder: number[] | null,
  isRelay = false,
): { heats: number; assigned: number } {
  let totalHeats = 0
  let totalAssigned = 0

  const requiredHeats = Math.max(minHeats, Math.ceil(entries.length / laneCount))
  const laneOrder = customLaneOrder ?? generateLaneOrder(laneMin, laneMax)

  // Distribute entries into heats based on seeding method
  const heats: EntryRow[][] = []
  for (let i = 0; i < requiredHeats; i++) heats.push([])

  if (seedType === 1) {
    // ── Pyramid seeding: fastest in last heat ──
    // Fill from last heat backward
    let heatIdx = requiredHeats - 1
    let count = 0
    for (const entry of entries) {
      heats[heatIdx].push(entry)
      count++
      if (count >= laneCount) {
        count = 0
        heatIdx--
        if (heatIdx < 0) heatIdx = 0
      }
    }
  } else if (seedType === 2) {
    // ── Straight seeding: fastest in heat 1, fill sequentially ──
    let heatIdx = 0
    let count = 0
    for (const entry of entries) {
      heats[heatIdx].push(entry)
      count++
      if (count >= laneCount) {
        count = 0
        heatIdx++
        if (heatIdx >= requiredHeats) heatIdx = requiredHeats - 1
      }
    }
  } else {
    // ── Circle seeding (default, FINA SW 3.1) ──
    // If fastHeatCount > 0: only circle-seed the last N heats, fill earlier heats sequentially
    const effectiveFastCount = fastHeatCount > 0 ? Math.min(fastHeatCount, requiredHeats) : requiredHeats

    if (effectiveFastCount >= requiredHeats) {
      // Circle-seed all heats
      for (let i = 0; i < entries.length; i++) {
        const heatIdx = i % requiredHeats
        heats[heatIdx].push(entries[i])
      }
    } else {
      // FINA "last N heats" rule:
      // - The fastest (effectiveFastCount × laneCount) swimmers are circle-seeded across the last N heats
      // - Remaining swimmers fill earlier heats sequentially (slowest first → heat 1)
      const fastSlots = effectiveFastCount * laneCount
      const fastEntries = entries.slice(0, Math.min(fastSlots, entries.length))
      const slowEntries = entries.slice(fastEntries.length)

      // Fill earlier heats sequentially with slow entries (slowest in heat 1)
      // slowEntries are already sorted fastest-first, so reverse for sequential fill
      const earlyHeatCount = requiredHeats - effectiveFastCount
      let heatIdx = 0
      let count = 0
      // Distribute slow entries across early heats
      for (let i = slowEntries.length - 1; i >= 0; i--) {
        heats[heatIdx].push(slowEntries[i])
        count++
        if (count >= laneCount) {
          count = 0
          heatIdx++
          if (heatIdx >= earlyHeatCount) heatIdx = earlyHeatCount - 1
        }
      }

      // Circle-seed fast entries across the last N heats
      const fastStartHeat = earlyHeatCount
      for (let i = 0; i < fastEntries.length; i++) {
        const targetHeat = fastStartHeat + (i % effectiveFastCount)
        heats[targetHeat].push(fastEntries[i])
      }
    }
  }

  // ── Enforce minimum swimmers per heat (FINA SW 3.1.4; Splash hardcodes 3, ours is MEETVALUES.MINPERHEAT) ──
  // A heat left with fewer than minPerHeat swimmers takes one swimmer at a time
  // from the nearest other heats (round-robin) that can spare one without dropping
  // below the minimum themselves — e.g. 37 entries on 4 lanes: 1+9×4 → 3+3+3+7×4.
  // The donor's slowest swimmer is taken (closest in rank to the short heat).
  if (minPerHeat > 0 && heats.length > 1) {
    for (let h = 0; h < heats.length; h++) {
      if (heats[h].length === 0) continue
      const donors = heats.map((_, i) => i).filter(i => i !== h).sort((a, b) => Math.abs(a - h) - Math.abs(b - h) || a - b)
      let moved = true
      while (heats[h].length < minPerHeat && moved) {
        moved = false
        for (const d of donors) {
          if (heats[h].length >= minPerHeat) break
          if (heats[d].length > minPerHeat) {
            heats[h].push(heats[d].pop()!)
            moved = true
          }
        }
      }
    }
  }

  // ── Create heat rows and assign lanes ──
  const insertHeat = db.prepare(
    `INSERT INTO heat (heatid, swimeventid, agegroupid, heatnumber, racestatus, sortcode)
     VALUES (?, ?, ?, ?, ${HEAT_SEEDED}, ?)`
  )
  const updateResult = db.prepare(
    isRelay
      ? `UPDATE relay SET heatid=?, lane=? WHERE relayid=?`
      : `UPDATE swimresult SET heatid=?, lane=? WHERE swimresultid=?`
  )

  // Get current max heat number for this event (so multiple age groups get sequential numbers)
  const maxHeatRow = db.prepare(
    `SELECT COALESCE(MAX(heatnumber), 0) AS maxn FROM heat WHERE swimeventid=?`
  ).get(eventId) as { maxn: number }
  const heatNumberOffset = maxHeatRow.maxn

  for (let h = 0; h < heats.length; h++) {
    if (heats[h].length === 0) continue
    const heatId = nextId('heat', 'heatid', db)
    const heatNumber = heatNumberOffset + h + 1
    insertHeat.run(heatId, eventId, agegroupId, heatNumber, heatNumber)
    totalHeats++

    // Sort entries within this heat by entrytime for lane assignment (fastest gets center lane)
    const sorted = [...heats[h]].sort((a, b) => {
      if (a.entrytime == null && b.entrytime == null) return 0
      if (a.entrytime == null) return 1
      if (b.entrytime == null) return -1
      return a.entrytime - b.entrytime
    })

    for (let i = 0; i < sorted.length; i++) {
      const lane = laneOrder[i] ?? (laneMin + i)
      updateResult.run(heatId, lane, sorted[i].id)
      totalAssigned++
    }
  }

  return { heats: totalHeats, assigned: totalAssigned }
}

// ── Lane order helpers ────────────────────────────────────────────────────────

/**
 * Generate preferred lane order (center-out) for a given lane range.
 * E.g. for lanes 1-8: [4, 5, 3, 6, 2, 7, 1, 8]
 * E.g. for lanes 1-6: [3, 4, 2, 5, 1, 6]
 */
function generateLaneOrder(laneMin: number, laneMax: number): number[] {
  const count = laneMax - laneMin + 1
  const center = Math.floor(count / 2) // 0-indexed center
  const order: number[] = []
  // Start from center, alternate left and right
  order.push(laneMin + center)
  for (let offset = 1; order.length < count; offset++) {
    const right = laneMin + center + offset
    const left = laneMin + center - offset
    if (right <= laneMax) order.push(right)
    if (left >= laneMin) order.push(left)
  }
  return order
}

/**
 * Parse the lanesbyplace field (comma-separated lane numbers) into an array.
 * Returns null if empty/invalid (use default center-out order).
 */
function parseLanesbyplace(s: string | null | undefined): number[] | null {
  if (!s || !s.trim()) return null
  const parts = s.split(',').map(p => parseInt(p.trim(), 10)).filter(n => !isNaN(n))
  return parts.length > 0 ? parts : null
}

// ── Flush: delete all meet data ───────────────────────────────────────────────

/**
 * bsglobal keys that belong to the database/application, not to the meet — kept when a meet is
 * reset or replaced. On a Postgres database shared with real Splash, wiping them (BSAPPLICATION,
 * the DDL versions…) makes Splash refuse the database: "File/Database contains wrong data".
 */
const BSGLOBAL_KEEP_EXACT = [
  'GEMINI_KEY_FREE', 'GEMINI_KEY_PAID',
  'BSAPPLICATION', 'REPORTDEFINITION', 'GeneralSettings', 'GUISettings',
  'AgegroupHeatCountSet', 'BsSwHandicapMedleyStylesOk',
]

/** Delete every meet-level bsglobal key, keeping Splash's database keys and the Gemini keys. */
export function clearMeetBsglobal(db: { prepare(sql: string): { run(...a: unknown[]): unknown } }): void {
  db.prepare(
    `DELETE FROM bsglobal
      WHERE name NOT IN (${BSGLOBAL_KEEP_EXACT.map(() => '?').join(', ')})
        AND name NOT LIKE '%DDL_VERSION%'
        AND name NOT LIKE 'SETTINGS\\_%' ESCAPE '\\'`
  ).run(...BSGLOBAL_KEEP_EXACT)
}

export async function flushMeet(): Promise<void> {
  const db = getLocalDb()
  db.exec(`DELETE FROM recordposition`)
  db.exec(`DELETE FROM record`)
  db.exec(`DELETE FROM recordlistagegroup`)
  db.exec(`DELETE FROM recordlist`)
  db.exec(`DELETE FROM recordagegroup`)
  db.exec(`DELETE FROM split`)
  db.exec(`DELETE FROM swimresult`)
  db.exec(`DELETE FROM heat`)
  db.exec(`DELETE FROM agegroup`)
  db.exec(`DELETE FROM swimevent`)
  db.exec(`DELETE FROM swimsession`)
  db.exec(`DELETE FROM athlete`)
  db.exec(`DELETE FROM club`)
  // Clear the meet's bsglobal keys (Gemini keys and Splash's own database keys are kept)
  clearMeetBsglobal(db)
  // Set default age_base_date
  const upsert = db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  )
  // No session left, so this is this year; it follows the first session's
  // date once one is set (followCompetitionYear, #157).
  const ageDate = `D;${competitionYear(db)}1231000000000`
  upsert.run('AGEDATE', ageDate)
  // Also into MEETVALUES — bsglobal was fully cleared above, so this is a
  // fresh blob with just this one line. Without it, getMeetValues() (what
  // the shared UI's "Date pour calcul de l'âge" field reads) has nothing to
  // show even though the standalone AGEDATE row above is set correctly and
  // getSeasonYear() reads it fine — same disconnect importLenex had.
  upsert.run('MEETVALUES', `AGEDATE=${ageDate}`)
}


// ── bsglobal: meet-level key-value store ──────────────────────────────────────

export function getMeetInfo(): { name: string; city: string; nation: string } {
  const db = getLocalDb()
  // Canonical source: individual bsglobal keys
  const rows = db.prepare(
    `SELECT name, data FROM bsglobal WHERE name IN ('MeetName','MeetCity','MeetNation')`
  ).all() as Array<{ name: string; data: string | null }>
  const m: Record<string, string> = {}
  for (const r of rows) m[r.name] = r.data ?? ''

  if (m['MeetName']) {
    return { name: m['MeetName'], city: m['MeetCity'] ?? '', nation: m['MeetNation'] ?? '' }
  }

  // Backward-compat fallback: MEETVALUES blob (legacy databases without individual keys)
  const mv = readMeetValues(db)
  return {
    name: mv['NAME'] ?? '',
    city: mv['CITY'] ?? '',
    nation: mv['NATION'] ?? '',
  }
}

// ── MEETVALUES parser/writer (Splash format: KEY=TYPE;VALUE\r\n) ──────────────

export interface MeetValues {
  [key: string]: string
}

/** Anything with a better-sqlite3-style prepare() (local db, test db, DbBackend). */
type MeetValuesDb = { prepare(sql: string): any }

/**
 * Parse a MEETVALUES blob into KEY → value. Values have their `TYPE;` prefix
 * (I;, S;, B;, D;, F;) stripped unless `keepType` is set, in which case they
 * are returned raw (`TYPE;VALUE`) — the form to edit and serialize back.
 */
export function parseMeetValues(data: string | null | undefined, opts: { keepType?: boolean } = {}): MeetValues {
  const result: MeetValues = {}
  if (!data) return result
  for (const line of data.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq)
    const rest = line.slice(eq + 1)
    if (opts.keepType) {
      result[key] = rest
    } else {
      const semi = rest.indexOf(';')
      result[key] = semi >= 0 ? rest.slice(semi + 1) : rest
    }
  }
  return result
}

/** Serialize raw (`TYPE;VALUE`) MEETVALUES entries back into the blob format. */
export function serializeMeetValues(values: MeetValues): string {
  return Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\r\n')
}

function readMeetValuesBlob(db: MeetValuesDb): string | null | undefined {
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name='MEETVALUES'`).get() as { data: string | null } | undefined
  return row?.data
}

/** MEETVALUES of `db`, type prefixes stripped. */
export function readMeetValues(db: MeetValuesDb): MeetValues {
  return parseMeetValues(readMeetValuesBlob(db))
}

/** MEETVALUES of `db`, values kept raw (`TYPE;VALUE`). */
/**
 * A beach meet has no pool length: Splash stores MEETVALUES COURSE (and MeetCourse) = 7 for it
 * (courses.ts). Called once a meet is a beach meet (LXF import / new beach meet).
 */
export function setBeachCourse(db: MeetValuesDb & { prepare(sql: string): { run(...a: unknown[]): unknown } }): void {
  const mv = readMeetValuesRaw(db)
  mv['COURSE'] = `I;${COURSE.BEACH}`
  writeMeetValuesRaw(db, mv)
  db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES ('MeetCourse', ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  ).run(String(COURSE.BEACH))
}

export function readMeetValuesRaw(db: MeetValuesDb): MeetValues {
  return parseMeetValues(readMeetValuesBlob(db), { keepType: true })
}

/** Replace the MEETVALUES blob of `db` with raw (`TYPE;VALUE`) entries. */
export function writeMeetValuesRaw(db: MeetValuesDb, values: MeetValues): void {
  db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES ('MEETVALUES', ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  ).run(serializeMeetValues(values))
}

// ── AGEDATE: Dec 31 of the competition's year ──────────────────────────────────
// Rulebook §1.1 (Octobre 2026): an athlete's age is the one they have on Dec 31
// of the year the competition is held in. A meet's default AGEDATE is Dec 31 of
// its first session's year, not of the year the meet was created (#157): a meet
// set up in December for a January competition would otherwise put every
// athlete one category too young. Same rule as team-app's competition_year.

/** Year of the meet's first dated session, else this year. */
export function competitionYear(db: MeetValuesDb): number {
  const rows = db.prepare(`SELECT startdate FROM swimsession WHERE startdate IS NOT NULL`).all() as
    Array<{ startdate: string | number | Date | null }>
  const dates = rows.map(r => parseOleDate(r.startdate)).filter((d): d is string => !!d).sort()
  return dates.length ? parseInt(dates[0].slice(0, 4), 10) : new Date().getFullYear()
}

/** AGEDATE = `year` + `mmdd` (default Dec 31): the bsglobal row getSeasonYear reads, and MEETVALUES (the meet editor's field). */
export function setDefaultAgeDate(db: MeetValuesDb, year: number, mmdd = '1231'): void {
  const ageDate = `D;${year}${mmdd}000000000`
  db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES ('AGEDATE', ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  ).run(ageDate)
  const mv = readMeetValuesRaw(db)
  mv['AGEDATE'] = ageDate
  writeMeetValuesRaw(db, mv)
}

/**
 * Only AGEDATE's month-day is the organizer's choice (default Dec 31); its
 * year is always the competition year, so a meet created before any session
 * exists still gets the right year once one is dated. Called after any session
 * date change or removal.
 */
export function followCompetitionYear(db: MeetValuesDb): void {
  const year = competitionYear(db)
  const current = (readMeetValues(db)['AGEDATE'] ?? '').replace(/^D;/, '')
  const mmdd = /^\d{8}/.test(current) ? current.slice(4, 8) : '1231'
  if (current.slice(0, 4) !== String(year) || current.length < 8) setDefaultAgeDate(db, year, mmdd)
}

export function getMeetValues(): MeetValues {
  return readMeetValues(getLocalDb())
}

export function setMeetValues(
  updates: Record<string, { type: string; value: string }>,
  injectedDb?: ReturnType<typeof getLocalDb>,
): void {
  const db = injectedDb ?? getLocalDb()
  const existing = readMeetValuesRaw(db)
  for (const [key, { type, value }] of Object.entries(updates)) {
    existing[key] = `${type};${value}`
  }
  writeMeetValuesRaw(db, existing)

  // Sync individual bsglobal keys (canonical source for first-class LENEX attributes)
  const syncStmt = db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  )
  if (updates.NAME) syncStmt.run('MeetName', updates.NAME.value)
  if (updates.CITY) syncStmt.run('MeetCity', updates.CITY.value)
  if (updates.NATION) syncStmt.run('MeetNation', updates.NATION.value)
  // The organizer's age date is the one categories use (getSeasonYear) and the
  // LXF exports write — not only the editor's MEETVALUES copy.
  if (updates.AGEDATE) syncStmt.run('AGEDATE', `D;${updates.AGEDATE.value}`)
  if (updates.COURSE) {
    // The shared editor sends a LENEX name ('LCM'/'SCM'/'SCY'); stored as Splash's code (courses.ts)
    const course = courseFromRequest(updates.COURSE.value)
    if (course != null) {
      existing['COURSE'] = `I;${course}`
      writeMeetValuesRaw(db, existing)
      syncStmt.run('MeetCourse', String(course))
      // The pool length is one setting: the meet's sessions take it, so fixing it
      // late doesn't mean rebuilding sessions (same as team-app's set_meet_config).
      if (([COURSE.LCM, COURSE.SCM, COURSE.SCY] as number[]).includes(course)) db.prepare(`UPDATE swimsession SET course=?`).run(course)
    }
  }
}

// ── Query: all swimstyles (for event style dropdown) ──────────────────────────

export interface SwimStyleRow {
  id: number
  distance: number
  stroke: number
  name: string
  nameEn: string
  relaycount: number
}

export function getSwimStyles(): SwimStyleRow[] {
  const db = getLocalDb()
  return (db.prepare(
    `SELECT swimstyleid, distance, stroke, name, relaycount FROM swimstyle ORDER BY distance, stroke`
  ).all() as Array<{ swimstyleid: number; distance: number | null; stroke: number | null; name: string | null; relaycount: number | null }>)
    .map(r => {
      const name = r.name ?? ''
      return {
        id: r.swimstyleid,
        distance: r.distance ?? 0,
        stroke: r.stroke ?? 1,
        name,
        nameEn: swimstyleNameEn(r.swimstyleid, name),
        relaycount: r.relaycount ?? 1,
      }
    })
}

// ── Write: reorder events within/between sessions ────────────────────────────

export async function reorderEvents(updates: Array<{ eventId: number; sessionId: number; sortcode: number }>): Promise<void> {
  const db = getLocalDb()
  const stmt = db.prepare(`UPDATE swimevent SET swimsessionid=?, sortcode=? WHERE swimeventid=?`)
  const tx = db.transaction((items: typeof updates) => {
    for (const u of items) stmt.run(u.sessionId, u.sortcode, u.eventId)
  })
  tx(updates)
}

export async function renumberEvents(
  updates: Array<{ eventId: number; eventnumber: number }>,
  injectedDb?: ReturnType<typeof getLocalDb>,
): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  const stmt = db.prepare(`UPDATE swimevent SET eventnumber=? WHERE swimeventid=?`)
  const tx = db.transaction((items: typeof updates) => {
    for (const u of items) stmt.run(u.eventnumber, u.eventId)
  })
  tx(updates)
}

export interface EventUpdate {
  eventnumber?: number
  gender?: number
  /** Splash code, or a LENEX name ('PRE', 'TIM', 'FIN'…) — what the shared EventsPage sends */
  round?: number | string
  swimstyleid?: number | null
  daytime?: string | null
  duration?: string | null
  masters?: boolean
  roundname?: string | null
  comment?: string | null
  finalorder?: number | null
  maxentries?: number | null
  preveventid?: number | null
  fee?: number | null
}

export async function updateEvent(eventId: number, data: EventUpdate, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  const sets: string[] = []
  const vals: unknown[] = []

  if (data.eventnumber !== undefined) {
    const target = db.prepare(
      `SELECT swimeventid, preveventid, internalevent, swimstyleid FROM swimevent WHERE swimeventid=?`
    ).get(eventId) as { swimeventid: number; preveventid: number | null; internalevent: string | null; swimstyleid: number | null } | undefined
    if (target && target.internalevent !== 'T' && target.swimstyleid !== null) {
      const pairedIds = new Set<number>([eventId])
      const prelimId = linkedPrelim(target.preveventid)
      if (prelimId !== null) pairedIds.add(prelimId)
      const finals = db.prepare(
        `SELECT swimeventid FROM swimevent WHERE preveventid=?`
      ).all(eventId) as Array<{ swimeventid: number }>
      for (const f of finals) pairedIds.add(f.swimeventid)

      const placeholders = Array.from(pairedIds).map(() => '?').join(', ')
      const conflict = db.prepare(
        `SELECT swimeventid FROM swimevent WHERE (internalevent IS NULL OR internalevent!='T') AND swimstyleid IS NOT NULL AND eventnumber=? AND swimeventid NOT IN (${placeholders}) LIMIT 1`
      ).get(data.eventnumber, ...pairedIds) as { swimeventid: number } | undefined
      if (conflict) {
        throw new Error(`Event number ${data.eventnumber} already exists`)
      }
    }
    sets.push('eventnumber=?'); vals.push(data.eventnumber)
  }
  if (data.gender !== undefined) { sets.push('gender=?'); vals.push(data.gender) }
  const round = data.round !== undefined ? roundFromRequest(data.round) : undefined
  if (round !== undefined) { sets.push('round=?'); vals.push(round) }
  if (data.swimstyleid !== undefined) { sets.push('swimstyleid=?'); vals.push(data.swimstyleid) }
  if (data.daytime !== undefined) {
    const t = data.daytime
    const ts = t ? (t.includes('-') || t.includes('T') ? t : `2000-01-01 ${t}:00`) : null
    sets.push('daytime=?'); vals.push(ts)
  }
  if (data.duration !== undefined) {
    const d = data.duration
    const ds = d ? (d.includes('-') || d.includes('T') ? d : `2000-01-01 ${d}:00`) : null
    sets.push('duration=?'); vals.push(ds)
  }
  if (data.masters !== undefined) { sets.push('masters=?'); vals.push(data.masters ? 'T' : 'F') }
  if (data.roundname !== undefined) { sets.push('roundname=?'); vals.push(data.roundname) }
  if (data.comment !== undefined) { sets.push('comment=?'); vals.push(data.comment) }
  if (data.finalorder !== undefined) { sets.push('finalorder=?'); vals.push(data.finalorder) }
  if (data.maxentries !== undefined) { sets.push('maxentries=?'); vals.push(data.maxentries) }
  if (data.preveventid !== undefined) { sets.push('preveventid=?'); vals.push(data.preveventid) }
  if (data.fee !== undefined) { sets.push('fee=?'); vals.push(data.fee) }

  if (sets.length === 0) return
  vals.push(eventId)
  db.prepare(`UPDATE swimevent SET ${sets.join(', ')} WHERE swimeventid=?`).run(...vals)

  // An age group's gender is no longer independently editable in the UI — it always
  // mirrors its parent event's, so changing the event's gender must trickle down to
  // every age group under it (they're never allowed to drift apart).
  if (data.gender !== undefined) {
    db.prepare(`UPDATE agegroup SET gender=? WHERE swimeventid=?`).run(data.gender, eventId)
  }

  // Real Splash's own "Convert to Final" stops counting the prelim's age group(s) for
  // medals/scoring once a final exists for it — the final's placement is what counts,
  // not the prelim's. Confirmed against a real Splash-native .mdb: a freshly-split
  // PRE/FIN pair has UseForMedals/UseForScoring 'F' on the PRE's age group, 'T' on the
  // FIN's (our own event/agegroup creation always defaults both to 'T', so this needs
  // to be applied explicitly wherever a final gets linked to its prelim).
  if (data.preveventid !== undefined && data.preveventid != null && data.preveventid > 0) {
    db.prepare(`UPDATE agegroup SET useformedals='F', useforscoring='F' WHERE swimeventid=?`).run(data.preveventid)
  }
  // Deleting a Final reverts its prelim's round back to TIM (see EventsPage.tsx's
  // delete handler) — undo the flip above so the now-unsplit event counts again.
  if (round === ROUND.TIM) {
    db.prepare(`UPDATE agegroup SET useformedals='T', useforscoring='T' WHERE swimeventid=?`).run(eventId)
  }
  // heatcount is "number of finals" (A, B, C...) and only means something on a FIN event
  // (Splash hides it everywhere else). Reset it when an event stops being one — e.g. a
  // direct final that becomes a prelim — so no stale value lingers on a hidden field.
  if (round !== undefined && round !== null && round !== ROUND.FIN) {
    db.prepare(`UPDATE agegroup SET heatcount=1 WHERE swimeventid=?`).run(eventId)
  }

  // Regenerate combined events when relevant fields change
  if (data.gender !== undefined || data.swimstyleid !== undefined) {
    regenerateCombinedEvents(db)
    regeneratePointScores(db)
  }
}

// ── Write: update age group ───────────────────────────────────────────────────

export interface AgeGroupUpdate {
  name?: string
  agemin?: number
  agemax?: number | null
  gender?: number
  finalseedtype?: number | null
  heatcount?: number
}

export async function updateAgeGroup(agegroupId: number, data: AgeGroupUpdate, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  const db = injectedDb ?? getLocalDb()
  if (data.agemin !== undefined || data.agemax !== undefined) {
    const cur = db.prepare(`SELECT swimeventid, agemin, agemax FROM agegroup WHERE agegroupid=?`).get(agegroupId) as
      { swimeventid: number; agemin: number | null; agemax: number | null } | undefined
    if (cur) {
      const newMin = data.agemin !== undefined ? data.agemin ?? NO_AGE_LIMIT : cur.agemin
      const newMax = data.agemax !== undefined ? data.agemax ?? NO_AGE_LIMIT : cur.agemax
      // Only a range change can create a twin; an existing pair stays editable.
      if (ageRangeKey(newMin, newMax) !== ageRangeKey(cur.agemin, cur.agemax)) {
        assertNoTwinAgeGroup(db, cur.swimeventid, newMin, newMax, agegroupId)
      }
    }
  }
  const sets: string[] = []
  const vals: unknown[] = []

  if (data.name !== undefined) { sets.push('name=?'); vals.push(data.name) }
  if (data.agemin !== undefined) { sets.push('agemin=?'); vals.push(data.agemin ?? NO_AGE_LIMIT) }
  if (data.agemax !== undefined) { sets.push('agemax=?'); vals.push(data.agemax ?? NO_AGE_LIMIT) }
  if (data.gender !== undefined) { sets.push('gender=?'); vals.push(data.gender) }
  if (data.finalseedtype !== undefined) { sets.push('finalseedtype=?'); vals.push(data.finalseedtype) }
  if (data.heatcount !== undefined) { sets.push('heatcount=?'); vals.push(data.heatcount) }

  if (sets.length === 0) return
  vals.push(agegroupId)
  db.prepare(`UPDATE agegroup SET ${sets.join(', ')} WHERE agegroupid=?`).run(...vals)

  // Regenerate combined events when relevant fields change
  if (data.agemin !== undefined || data.agemax !== undefined || data.gender !== undefined) {
    regenerateCombinedEvents(db)
    regeneratePointScores(db)
  }
}

// ── Validation: lock/unlock heats via racestatus ──────────────────────────────

const _SESSION_HEATS = `swimeventid IN (SELECT swimeventid FROM swimevent WHERE swimsessionid = ? AND internalevent = 'F')`

/**
 * Beach: a heat can only be validated when no more entries than the event's position limit are
 * still in the running (not DNS/WDR) — the marshal marks the absentees DNS first.
 */
function assertBeachHeatsWithinLimit(db: DbBackend, heatIds: number[]): void {
  if (heatIds.length === 0 || !isBeachDb(db as ReturnType<typeof getLocalDb>)) return
  for (const heatId of heatIds) {
    const heat = db.prepare(`SELECT swimeventid FROM heat WHERE heatid = ?`).get(heatId) as { swimeventid: number } | undefined
    if (!heat) continue
    const limit = beachPositionLimit(db as ReturnType<typeof getLocalDb>, heat.swimeventid)
    if (limit <= 0) continue
    const inRunning = (db.prepare(`
      SELECT (SELECT COUNT(*) FROM swimresult WHERE heatid = ? AND lane IS NOT NULL AND (resultstatus IS NULL OR resultstatus NOT IN (${RS_DNS}, ${RS_WDR})))
           + (SELECT COUNT(*) FROM relay WHERE heatid = ? AND lane IS NOT NULL AND (resultstatus IS NULL OR resultstatus NOT IN (${RS_DNS}, ${RS_WDR}))) AS c
    `).get(heatId, heatId) as { c: number | string }).c
    const n = Number(inRunning)
    if (n > limit) {
      const ev = db.prepare(`SELECT eventnumber FROM swimevent WHERE swimeventid = ?`).get(heat.swimeventid) as { eventnumber: number | null } | undefined
      throw new Error(
        `Épr. ${ev?.eventnumber ?? heat.swimeventid} : ${n} inscrits pour ${limit} places — marquez les absents DNS. / ` +
        `Event ${ev?.eventnumber ?? heat.swimeventid}: ${n} entries for ${limit} places — mark the absentees DNS.`,
      )
    }
  }
}

function nowTimeTimestamp(): string {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `2000-01-01 ${hh}:${mm}:${ss}`
}

/** Set swimevent.starttimeeff when the first result is entered for an event (no-op if already set). */
export function ensureEventStartTimeEff(db: DbBackend, swimeventId: number): void {
  db.prepare(
    `UPDATE swimevent SET starttimeeff = ? WHERE swimeventid = ? AND starttimeeff IS NULL`
  ).run(nowTimeTimestamp(), swimeventId)
}

/** Manually set or clear swimevent.starttimeeff (HH:MM string or null to clear). */
export function setEventStartTimeEff(swimeventId: number, hhmm: string | null): void {
  const db = getLocalDb()
  const row = db.prepare(`SELECT officialat FROM swimevent WHERE swimeventid = ?`).get(swimeventId) as { officialat: string | number | null } | undefined
  if (row?.officialat) {
    throw new Error('Cannot modify or clear effective time once the event is official')
  }
  if (!hhmm || !hhmm.trim()) {
    db.prepare(`UPDATE swimevent SET starttimeeff = NULL WHERE swimeventid = ?`).run(swimeventId)
    return
  }
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) throw new Error(`Invalid time format: ${hhmm}`)
  const hh = m[1].padStart(2, '0')
  const mm = m[2]
  const ss = m[3] ? m[3].padStart(2, '0') : '00'
  db.prepare(`UPDATE swimevent SET starttimeeff = ? WHERE swimeventid = ?`).run(`2000-01-01 ${hh}:${mm}:${ss}`, swimeventId)
}

function _validate(db: DbBackend, where: string, arg: number): void {
  const ids = (db.prepare(`SELECT heatid FROM heat WHERE ${where} AND racestatus != 5`).all(arg) as Array<{ heatid: number }>)
    .map(r => r.heatid)
  assertBeachHeatsWithinLimit(db, ids)
  db.prepare(`UPDATE heat SET racestatus = 5 WHERE ${where} AND racestatus != 5`).run(arg)
  const eventIds = (db.prepare(
    `SELECT DISTINCT swimeventid FROM heat WHERE ${where}`
  ).all(arg) as Array<{ swimeventid: number }>).map(r => r.swimeventid)
  if (eventIds.length > 0) {
    const now = nowTimeTimestamp()
    for (const evId of eventIds) {
      const unvalidated = db.prepare(
        `SELECT COUNT(*) AS c FROM heat WHERE swimeventid = ? AND COALESCE(racestatus, 0) != 5`
      ).get(evId) as { c: number | string }
      if (Number(unvalidated.c) === 0) {
        db.prepare(`UPDATE swimevent SET officialat = ? WHERE swimeventid = ?`).run(now, evId)
      }
    }
  }
  _pushValidatedHeats(db, ids)
}

function _invalidate(db: DbBackend, where: string, arg: number): void {
  const ids = (db.prepare(`SELECT heatid FROM heat WHERE ${where} AND racestatus = 5`).all(arg) as Array<{ heatid: number }>)
    .map(r => r.heatid)
  db.prepare(`UPDATE heat SET racestatus = ${HEAT_SEEDED} WHERE ${where} AND racestatus = 5`).run(arg)
  if (ids.length > 0) {
    const eventIds = (db.prepare(
      `SELECT DISTINCT swimeventid FROM heat WHERE ${where}`
    ).all(arg) as Array<{ swimeventid: number }>).map(r => r.swimeventid)
    for (const evId of eventIds) {
      db.prepare(`UPDATE swimevent SET officialat = NULL WHERE swimeventid = ?`).run(evId)
    }
  }
  _pushInvalidatedHeats(db, ids)
}

/** Validate a single heat (racestatus → 5) and push its results to team-app */
export async function validateHeat(heatId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  _validate(injectedDb ?? getLocalDb(), 'heatid = ?', heatId)
}

/** Invalidate a single heat (racestatus 5 → 4) */
export async function invalidateHeat(heatId: number): Promise<void> {
  _invalidate(getLocalDb(), 'heatid = ?', heatId)
}

/** Validate all heats in an event (racestatus → 5) */
export async function validateEvent(eventId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  _validate(injectedDb ?? getLocalDb(), 'swimeventid = ?', eventId)
}

/** Invalidate all validated heats in an event (racestatus 5 → 4) */
export async function invalidateEvent(eventId: number): Promise<void> {
  _invalidate(getLocalDb(), 'swimeventid = ?', eventId)
}

/** Validate all heats in all events of a session */
export async function validateSession(sessionId: number, injectedDb?: ReturnType<typeof getLocalDb>): Promise<void> {
  _validate(injectedDb ?? getLocalDb(), _SESSION_HEATS, sessionId)
}

/** Invalidate all validated heats in all events of a session */
export async function invalidateSession(sessionId: number): Promise<void> {
  _invalidate(getLocalDb(), _SESSION_HEATS, sessionId)
}

// ── Finals Page ───────────────────────────────────────────────────────────────

/** True if the event's swim style is a relay (relaycount > 1) — relay results live in
 *  `relay`/`relayposition`, not `swimresult`/`athlete`. */
function eventIsRelay(db: ReturnType<typeof getLocalDb>, eventId: number): boolean {
  return ((db.prepare(
    `SELECT ss.relaycount FROM swimevent e JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid WHERE e.swimeventid = ?`
  ).get(eventId) as { relaycount: number | null } | undefined)?.relaycount ?? 1) > 1
}

export interface FinalEventRow {
  eventId: number
  eventNumber: number
  eventName: string
  gender: 'ALL' | 'M' | 'F' | 'X'
  sessionId: number
  sessionNumber: number
  sessionName: string
  prelimEventId: number
  laneCount: number
  heatCount: number          // highest agegroup.heatcount among the final's age groups (number of finals: A, B, C...)
  finalOrder: number         // 0=fast-to-slow (A=fastest, swum last), 1=slow-to-fast (A=slowest, swum first)
  qualByPlace: number | null
  /** Summary counts of current qualification state */
  counts: Record<string, number>  // e.g. { A: 8, B: 8, R: 2 } (all age groups together)
  /** True when some age group has more swimmers in one final than it holds (lanes / beach capacity) */
  hasOverflow: boolean
}

export interface FinalCandidateRow {
  swimresultId: number   // prelim result row
  athleteId: number
  lastName: string
  firstName: string
  clubCode: string
  ageGroupName: string
  prelimTime: string | null   // formatted display time
  prelimTimeMs: number | null // raw ms for sorting
  prelimRank: number
  resultStatus: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null
  qualCode: string | null     // 'A' | 'B' | 'R' | null
  noAdvance: boolean
  finalFix: boolean
  /** The swimmer's age group on the PRELIM — qualification is computed per age group */
  ageGroupId: number | null
  /** Number of finals (A, B, C…) of this swimmer's age group — that age group's heatcount on the Final */
  finalHeatCount: number
  /** Time shared across a final boundary (e.g. two swimmers for the last A place): needs a manual decision */
  tied: boolean
}

/** Get all final events (round = ROUND.FIN) with their linked prelim event info */
export function getFinalEvents(injectedDb?: ReturnType<typeof getLocalDb>): FinalEventRow[] {
  const db = injectedDb ?? getLocalDb()

  const rows = db.prepare(`
    SELECT e.swimeventid, e.eventnumber, e.gender, e.preveventid, e.finalorder,
           e.swimsessionid, e.qualbyplace,
           s.sessionnumber, s.name AS sessionname, s.lanemin, s.lanemax,
           ss.distance, ss.stroke, ss.name AS stylename, ss.relaycount
    FROM swimevent e
    JOIN swimsession s ON e.swimsessionid = s.swimsessionid
    LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE e.round = ${ROUND.FIN} AND e.internalevent = 'F'
    ORDER BY s.sessionnumber, e.sortcode
  `).all() as Array<{
    swimeventid: number; eventnumber: number | null; gender: number | null
    preveventid: number | null; finalorder: number | null
    swimsessionid: number; qualbyplace: number | null
    sessionnumber: number | null; sessionname: string | null
    lanemin: number | null; lanemax: number | null
    distance: number | null; stroke: number | null; stylename: string | null
    relaycount: number | null
  }>

  // Highest heatcount among the final's age groups (each age group has its own number of finals)
  const heatCountStmt = db.prepare(`
    SELECT MAX(heatcount) AS heatcount FROM agegroup WHERE swimeventid = ?
  `)

  // Get qualification counts for each final event (grouped by qualcode letter)
  const countStmt = db.prepare(`
    SELECT qualcode, COUNT(*) AS cnt
    FROM swimresult WHERE swimeventid = ? AND qualcode IS NOT NULL
    GROUP BY qualcode
  `)
  const countStmtRelay = db.prepare(`
    SELECT qualcode, COUNT(*) AS cnt
    FROM relay WHERE swimeventid = ? AND qualcode IS NOT NULL AND qualcode <> ''
    GROUP BY qualcode
  `)

  return rows.map(r => {
    const hcRow = heatCountStmt.get(r.swimeventid) as { heatcount: number | null } | undefined
    const heatCount = hcRow?.heatcount ?? 1

    const isRelay = (r.relaycount ?? 1) > 1
    const countRows = (isRelay ? countStmtRelay : countStmt).all(r.swimeventid) as Array<{ qualcode: string; cnt: number }>
    const counts: Record<string, number> = {}
    for (const cr of countRows) {
      counts[cr.qualcode] = cr.cnt
    }

    const laneCount = (r.lanemax ?? 8) - (r.lanemin ?? 1) + 1
    // Overflow is per (age group, final): two age groups each holding a full A are fine
    const slots = finalSlotsPerHeat(db, r.swimeventid)
    const perGroup = db.prepare(
      isRelay
        ? `SELECT agegroupid, qualcode, COUNT(*) AS cnt FROM relay WHERE swimeventid = ? AND qualcode IS NOT NULL AND qualcode <> '' GROUP BY agegroupid, qualcode`
        : `SELECT agegroupid, qualcode, COUNT(*) AS cnt FROM swimresult WHERE swimeventid = ? AND qualcode IS NOT NULL GROUP BY agegroupid, qualcode`
    ).all(r.swimeventid) as Array<{ agegroupid: number | null; qualcode: string; cnt: number }>
    const hasOverflow = perGroup.some(g => g.qualcode !== 'R' && g.qualcode !== 'W' && Number(g.cnt) > slots)
    const meetTypeRowF = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    const isBeachF = (meetTypeRowF?.data || 'POOL').toUpperCase() === 'BEACH'
    return {
      eventId: r.swimeventid,
      eventNumber: r.eventnumber ?? 0,
      eventName: isBeachF
        ? (r.stylename || eventName(r.stylename, r.stroke))
        : `${r.distance ?? '?'}m ${eventName(r.stylename, r.stroke)}`.trim(),
      gender: decodeGender(r.gender),
      sessionId: r.swimsessionid,
      sessionNumber: r.sessionnumber ?? 0,
      sessionName: r.sessionname ?? '',
      prelimEventId: linkedPrelim(r.preveventid) ?? 0,
      laneCount,
      heatCount,
      finalOrder: r.finalorder ?? 0,
      qualByPlace: r.qualbyplace,
      counts,
      hasOverflow,
    }
  })
}

/** Swimmers/teams one final (A, B, C…) holds: session lanes for pool, event capacity for beach. */
function finalSlotsPerHeat(db: ReturnType<typeof getLocalDb>, finalEventId: number): number {
  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') {
    const styleRow = db.prepare(`
      SELECT e.maxentries, ss.distance FROM swimevent e
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE e.swimeventid = ?
    `).get(finalEventId) as { maxentries: number | null; distance: number | null } | undefined
    return beachHeatCap(styleRow?.maxentries, styleRow?.distance) || 16
  }
  const evInfo = db.prepare(`
    SELECT s.lanemin, s.lanemax FROM swimevent e
    JOIN swimsession s ON e.swimsessionid = s.swimsessionid
    WHERE e.swimeventid = ?
  `).get(finalEventId) as { lanemin: number | null; lanemax: number | null } | undefined
  return (evInfo?.lanemax ?? 8) - (evInfo?.lanemin ?? 1) + 1
}

/** The Final's own age group matching a prelim age group (same agemin/agemax; agegroup rows
 *  are duplicated per event), falling back to the Final's first age group. No row is created. */
function lookupFinalAgeGroup(
  db: ReturnType<typeof getLocalDb>,
  finalEventId: number,
  prelimAgegroupId: number | null,
): { agegroupid: number; heatcount: number | null } | undefined {
  if (prelimAgegroupId != null) {
    const prelimAg = db.prepare(`SELECT agemin, agemax FROM agegroup WHERE agegroupid = ?`).get(prelimAgegroupId) as
      { agemin: number | null; agemax: number | null } | undefined
    if (prelimAg) {
      const matched = db.prepare(
        `SELECT agegroupid, heatcount FROM agegroup WHERE swimeventid = ? AND agemin IS ? AND agemax IS ? ORDER BY sortcode LIMIT 1`
      ).get(finalEventId, prelimAg.agemin, prelimAg.agemax) as { agegroupid: number; heatcount: number | null } | undefined
      if (matched) return matched
    }
  }
  return db.prepare(
    `SELECT agegroupid, heatcount FROM agegroup WHERE swimeventid = ? ORDER BY sortcode LIMIT 1`
  ).get(finalEventId) as { agegroupid: number; heatcount: number | null } | undefined
}

/** Fills prelimRank / finalHeatCount / tied on candidates already ordered by age group then time.
 *  Qualification is per age group: each ranks on its own and has its own number of finals. */
function applyAgeGroupRanking(
  db: ReturnType<typeof getLocalDb>,
  finalEventId: number,
  rows: FinalCandidateRow[],
): FinalCandidateRow[] {
  const slots = finalSlotsPerHeat(db, finalEventId)
  const groups = new Map<number | null, FinalCandidateRow[]>()
  for (const r of rows) {
    if (!groups.has(r.ageGroupId)) groups.set(r.ageGroupId, [])
    groups.get(r.ageGroupId)!.push(r)
  }
  for (const [agId, members] of groups) {
    const heatCount = lookupFinalAgeGroup(db, finalEventId, agId)?.heatcount ?? 1
    const eligible = members.filter(m => !m.resultStatus && m.prelimTimeMs != null)
    const plan = planQualification(eligible.map(m => m.prelimTimeMs), slots, heatCount)
    members.forEach(m => { m.finalHeatCount = heatCount })
    eligible.forEach((m, i) => { m.prelimRank = i + 1; m.tied = plan[i].tied })
  }
  return rows
}

/** Get all candidates for a final event (prelim finishers ranked by time within their age group) */
export function getFinalCandidates(finalEventId: number, injectedDb?: ReturnType<typeof getLocalDb>): FinalCandidateRow[] {
  const db = injectedDb ?? getLocalDb()
  const meetTypeRow3 = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const isBeachMeet3 = (meetTypeRow3?.data || 'POOL').toUpperCase() === 'BEACH'

  // Get the prelim event linked to this final
  const finalEvent = db.prepare(
    `SELECT preveventid FROM swimevent WHERE swimeventid = ?`
  ).get(finalEventId) as { preveventid: number | null } | undefined

  const prelimEventId = linkedPrelim(finalEvent?.preveventid)
  if (prelimEventId == null) return []

  if (eventIsRelay(db, finalEventId)) {
    return getFinalCandidatesRelay(db, finalEventId, prelimEventId, isBeachMeet3)
  }

  // Get all prelim results with athlete info
  const prelimResults = db.prepare(`
    SELECT r.swimresultid, r.athleteid, r.swimtime, r.resultstatus, r.agegroupid,
           a.lastname, a.firstname, a.birthdate,
           c.code AS clubcode,
           COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname
    FROM swimresult r
    JOIN athlete a ON r.athleteid = a.athleteid
    LEFT JOIN club c ON a.clubid = c.clubid
    LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
    WHERE r.swimeventid = ?
    ORDER BY
      COALESCE(ag.sortcode, 0),
      CASE WHEN r.resultstatus IS NOT NULL AND r.resultstatus > 0 THEN 1 ELSE 0 END,
      CASE WHEN r.swimtime IS NULL THEN 1 ELSE 0 END,
      r.swimtime ASC
  `).all(prelimEventId) as Array<{
    swimresultid: number; athleteid: number; swimtime: number | null
    resultstatus: number | null; agegroupid: number | null
    lastname: string | null; firstname: string | null; birthdate: string | null
    clubcode: string | null; agegroupname: string | null
  }>

  // Get qualification state from the FINAL event's swimresult rows
  const finalResults = db.prepare(`
    SELECT athleteid, qualcode, noadvance, finalfix
    FROM swimresult WHERE swimeventid = ?
  `).all(finalEventId) as Array<{
    athleteid: number; qualcode: string | null; noadvance: string | null; finalfix: string | null
  }>

  const qualMap = new Map<number, { qualCode: string | null; noAdvance: boolean; finalFix: boolean }>()
  for (const fr of finalResults) {
    qualMap.set(fr.athleteid, {
      qualCode: fr.qualcode || null,
      noAdvance: fr.noadvance === 'T',
      finalFix: fr.finalfix === 'T',
    })
  }

  // Build the list (ranked per age group afterwards)
  const individualRows: FinalCandidateRow[] = prelimResults.map(r => {
    const status = decodeResultStatus(r.resultstatus)
    const qual = qualMap.get(r.athleteid)
    return {
      swimresultId: r.swimresultid,
      athleteId: r.athleteid,
      lastName: r.lastname ?? '',
      firstName: r.firstname ?? '',
      clubCode: r.clubcode ?? '',
      ageGroupName: r.agegroupname ?? '',
      prelimTime: isBeachMeet3 && r.swimtime != null ? String(Math.round(r.swimtime / 1000)) : (msToDisplay(r.swimtime) ?? null),
      prelimTimeMs: r.swimtime,
      prelimRank: 0,
      resultStatus: status,
      qualCode: qual?.qualCode ?? null,
      noAdvance: qual?.noAdvance ?? false,
      finalFix: qual?.finalFix ?? false,
      ageGroupId: r.agegroupid,
      finalHeatCount: 1,
      tied: false,
    }
  })
  return applyAgeGroupRanking(db, finalEventId, individualRows)
}

/** getFinalCandidates() relay branch — relay teams live in `relay`/`relayposition`,
 *  not `swimresult`/`athlete`. A prelim team is identified by (clubid, teamnumber);
 *  that same pair identifies the corresponding team on the final event once it
 *  qualifies (Splash's own relay finals use the identical scheme). */
function getFinalCandidatesRelay(
  db: ReturnType<typeof getLocalDb>,
  finalEventId: number,
  prelimEventId: number,
  isBeachMeet: boolean,
): FinalCandidateRow[] {
  const prelimTeams = db.prepare(`
    SELECT r.relayid, r.clubid, r.teamnumber, r.name AS teamname, r.swimtime, r.resultstatus, r.agegroupid,
           c.code AS clubcode,
           COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END, '???') AS agegroupname
    FROM relay r
    LEFT JOIN club c ON r.clubid = c.clubid
    LEFT JOIN agegroup ag ON r.agegroupid = ag.agegroupid
    WHERE r.swimeventid = ?
    ORDER BY
      COALESCE(ag.sortcode, 0),
      CASE WHEN r.resultstatus IS NOT NULL AND r.resultstatus > 0 THEN 1 ELSE 0 END,
      CASE WHEN r.swimtime IS NULL THEN 1 ELSE 0 END,
      r.swimtime ASC
  `).all(prelimEventId) as Array<{
    relayid: number; clubid: number | null; teamnumber: number | null; teamname: string | null
    swimtime: number | null; resultstatus: number | null; agegroupid: number | null
    clubcode: string | null; agegroupname: string | null
  }>

  const relayIds = prelimTeams.map(t => t.relayid)
  const membersByRelay = new Map<number, string[]>()
  if (relayIds.length > 0) {
    const { clause, params } = inClause(relayIds)
    const memberRows = db.prepare(`
      SELECT rp.relayid, a.lastname
      FROM relayposition rp
      LEFT JOIN athlete a ON rp.athleteid = a.athleteid
      WHERE rp.relayid IN (${clause})
      ORDER BY rp.relayid, rp.relaynumber
    `).all(...params) as Array<{ relayid: number; lastname: string | null }>
    for (const m of memberRows) {
      if (!membersByRelay.has(m.relayid)) membersByRelay.set(m.relayid, [])
      if (m.lastname) membersByRelay.get(m.relayid)!.push(m.lastname)
    }
  }

  // Qualification state from the FINAL event's own relay rows, keyed by (clubid, teamnumber)
  const finalTeams = db.prepare(`
    SELECT clubid, teamnumber, qualcode, noadvance, finalfix
    FROM relay WHERE swimeventid = ?
  `).all(finalEventId) as Array<{
    clubid: number | null; teamnumber: number | null
    qualcode: string | null; noadvance: string | null; finalfix: string | null
  }>
  const qualMap = new Map<string, { qualCode: string | null; noAdvance: boolean; finalFix: boolean }>()
  for (const ft of finalTeams) {
    qualMap.set(`${ft.clubid}:${ft.teamnumber}`, {
      qualCode: ft.qualcode || null,
      noAdvance: ft.noadvance === 'T',
      finalFix: ft.finalfix === 'T',
    })
  }

  const relayRows: FinalCandidateRow[] = prelimTeams.map(t => {
    const status = decodeResultStatus(t.resultstatus)
    const qual = qualMap.get(`${t.clubid}:${t.teamnumber}`)
    const teamName = t.teamname || membersByRelay.get(t.relayid)?.join('/') || ''
    return {
      swimresultId: t.relayid,
      athleteId: t.relayid,   // opaque identity token — passed back to setQualification as the prelim relayid
      lastName: teamName,
      firstName: '',
      clubCode: t.clubcode ?? '',
      ageGroupName: t.agegroupname ?? '',
      prelimTime: isBeachMeet && t.swimtime != null ? String(Math.round(t.swimtime / 1000)) : (msToDisplay(t.swimtime) ?? null),
      prelimTimeMs: t.swimtime,
      prelimRank: 0,
      resultStatus: status,
      qualCode: qual?.qualCode ?? null,
      noAdvance: qual?.noAdvance ?? false,
      finalFix: qual?.finalFix ?? false,
      ageGroupId: t.agegroupid,
      finalHeatCount: 1,
      tied: false,
    }
  })
  return applyAgeGroupRanking(db, finalEventId, relayRows)
}

/** Resolve the final event's own agegroup matching the prelim's category (agegroup
 *  rows are duplicated per event, so a raw agegroupid from the prelim doesn't apply
 *  to the final's swimeventid). If the final event has no agegroup rows at all yet
 *  (not set up in EventsPage), one is created by copying the prelim's category —
 *  otherwise qualified athletes/teams would end up with a NULL agegroupid and show
 *  "???" wherever the category is displayed. */
function resolveFinalAgeGroupId(
  db: ReturnType<typeof getLocalDb>,
  finalEventId: number,
  prelimAgegroupId: number | null,
): number | null {
  const prelimAg = prelimAgegroupId
    ? db.prepare(`SELECT agemin, agemax, name, gender FROM agegroup WHERE agegroupid = ?`).get(prelimAgegroupId) as
        { agemin: number | null; agemax: number | null; name: string | null; gender: number | null } | undefined
    : undefined

  if (prelimAg) {
    const matched = db.prepare(
      `SELECT agegroupid FROM agegroup WHERE swimeventid = ? AND agemin IS ? AND agemax IS ? ORDER BY sortcode LIMIT 1`
    ).get(finalEventId, prelimAg.agemin, prelimAg.agemax) as { agegroupid: number } | undefined
    if (matched) return matched.agegroupid
  }

  const anyFinalAg = db.prepare(
    `SELECT agegroupid FROM agegroup WHERE swimeventid = ? ORDER BY sortcode LIMIT 1`
  ).get(finalEventId) as { agegroupid: number } | undefined
  if (anyFinalAg) return anyFinalAg.agegroupid

  if (!prelimAg) return null

  // Final event has no agegroup rows at all — create one from the prelim's category
  const newId = nextId('agegroup', 'agegroupid', db)
  db.prepare(
    `INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, heatcount, sortcode,
       useformedals, useforscoring, allofficial, agebytotal, forceprelim, seedwithtsonly)
     VALUES (?, ?, ?, ?, ?, ?, 2, 0, 'T','T','T','F','F','F')`
  ).run(newId, finalEventId, prelimAg.name ?? '', prelimAg.agemin, prelimAg.agemax, prelimAg.gender)
  return newId
}

/** Set qualification status for an athlete (or relay team) in a final event */
export function setQualification(
  finalEventId: number,
  athleteId: number,
  qualCode: string | null,
  noAdvance: boolean = false,
  injectedDb?: ReturnType<typeof getLocalDb>,
): void {
  const db = injectedDb ?? getLocalDb()

  if (eventIsRelay(db, finalEventId)) {
    setQualificationRelay(db, finalEventId, athleteId, qualCode, noAdvance)
    return
  }

  // Check if a swimresult row exists for this athlete on the final event
  const existing = db.prepare(
    `SELECT swimresultid FROM swimresult WHERE swimeventid = ? AND athleteid = ?`
  ).get(finalEventId, athleteId) as { swimresultid: number } | undefined

  if (existing) {
    // Also ensure agegroupid is set if missing
    const currentRow = db.prepare(
      `SELECT agegroupid FROM swimresult WHERE swimresultid = ?`
    ).get(existing.swimresultid) as { agegroupid: number | null } | undefined

    if (!currentRow?.agegroupid) {
      const evRow = db.prepare(
        `SELECT preveventid FROM swimevent WHERE swimeventid = ?`
      ).get(finalEventId) as { preveventid: number | null } | undefined

      let prelimAgId: number | null = null
      const prelimId = linkedPrelim(evRow?.preveventid)
      if (prelimId != null) {
        const pRes = db.prepare(
          `SELECT agegroupid FROM swimresult WHERE swimeventid = ? AND athleteid = ?`
        ).get(prelimId, athleteId) as { agegroupid: number | null } | undefined
        prelimAgId = pRes?.agegroupid ?? null
      }
      const agId = resolveFinalAgeGroupId(db, finalEventId, prelimAgId)

      db.prepare(
        `UPDATE swimresult SET qualcode = ?, noadvance = ?, agegroupid = ? WHERE swimresultid = ?`
      ).run(qualCode || null, noAdvance ? 'T' : 'F', agId, existing.swimresultid)
    } else {
      db.prepare(
        `UPDATE swimresult SET qualcode = ?, noadvance = ? WHERE swimresultid = ?`
      ).run(qualCode || null, noAdvance ? 'T' : 'F', existing.swimresultid)
    }
  } else {
    // Create a new swimresult row on the final event
    // Copy entry time and agegroupid from the prelim result
    const finalEvent = db.prepare(
      `SELECT preveventid FROM swimevent WHERE swimeventid = ?`
    ).get(finalEventId) as { preveventid: number | null } | undefined

    let entryTime: number | null = null
    let prelimAgId: number | null = null
    const prelimId = linkedPrelim(finalEvent?.preveventid)
    if (prelimId != null) {
      const prelimResult = db.prepare(
        `SELECT swimtime, resultstatus, agegroupid FROM swimresult WHERE swimeventid = ? AND athleteid = ?`
      ).get(prelimId, athleteId) as { swimtime: number | null; resultstatus: number | null; agegroupid: number | null } | undefined
      // A DSQ'd (or DNS/DNF) prelim time is not a valid seed time. EXH (4) keeps its time.
      entryTime = prelimResult && (!prelimResult.resultstatus || prelimResult.resultstatus === 4) ? prelimResult.swimtime ?? null : null
      prelimAgId = prelimResult?.agegroupid ?? null
    }

    const agegroupId = resolveFinalAgeGroupId(db, finalEventId, prelimAgId)

    const id = nextId('swimresult', 'swimresultid', db)
    db.prepare(
      `INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime, qualcode, noadvance, agegroupid, usetimetype)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(id, athleteId, finalEventId, entryTime, qualCode || null, noAdvance ? 'T' : 'F', agegroupId)
  }
}

/** setQualification() relay branch. `prelimRelayId` is the relay row on the PRELIM
 *  event (as returned by getFinalCandidatesRelay). The corresponding final-round
 *  team is identified by (clubid, teamnumber) — matching Splash's own scheme — and
 *  created (with its roster copied from relayposition) the first time it qualifies. */
function setQualificationRelay(
  db: ReturnType<typeof getLocalDb>,
  finalEventId: number,
  prelimRelayId: number,
  qualCode: string | null,
  noAdvance: boolean,
): void {
  const prelim = db.prepare(
    `SELECT clubid, teamnumber, name, swimtime, resultstatus, agegroupid FROM relay WHERE relayid = ?`
  ).get(prelimRelayId) as { clubid: number | null; teamnumber: number | null; name: string | null; swimtime: number | null; resultstatus: number | null; agegroupid: number | null } | undefined
  if (!prelim) return
  // A DSQ'd (or DNS/DNF) prelim time is not a valid seed time. EXH (4) keeps its time.
  if (prelim.resultstatus && prelim.resultstatus !== 4) prelim.swimtime = null

  const existing = db.prepare(
    `SELECT relayid FROM relay WHERE swimeventid = ? AND clubid IS ? AND teamnumber IS ?`
  ).get(finalEventId, prelim.clubid, prelim.teamnumber) as { relayid: number } | undefined

  if (existing) {
    db.prepare(
      `UPDATE relay SET qualcode = ?, noadvance = ? WHERE relayid = ?`
    ).run(qualCode || null, noAdvance ? 'T' : 'F', existing.relayid)
    return
  }

  const agegroupId = resolveFinalAgeGroupId(db, finalEventId, prelim.agegroupid)

  const relayId = nextId('relay', 'relayid', db)
  db.prepare(
    `INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber, name, entrytime, qualcode, noadvance, usetimetype)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(relayId, prelim.clubid, finalEventId, agegroupId, prelim.teamnumber, prelim.name, prelim.swimtime, qualCode || null, noAdvance ? 'T' : 'F')

  // Copy the roster so the final-round team has its members from the start
  const members = db.prepare(
    `SELECT relaynumber, athleteid FROM relayposition WHERE relayid = ?`
  ).all(prelimRelayId) as Array<{ relaynumber: number; athleteid: number | null }>
  const insertMember = db.prepare(
    `INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (?, ?, ?)`
  )
  for (const m of members) {
    insertMember.run(relayId, m.relaynumber, m.athleteid)
  }
}

/**
 * Auto-qualify, **per age group** (as Splash does): each age group's swimmers are ranked on their
 * own, the fastest `lanes` go to A, the next `lanes` to B, … up to that age group's own
 * `heatcount` finals, then 2 reserves. A time shared across a boundary (e.g. two swimmers tied
 * for the last A place) is left unqualified and counted in `ties` for the organizer to decide.
 */
export function autoQualify(
  finalEventId: number,
  injectedDb?: ReturnType<typeof getLocalDb>,
  /** Only this age group (its id on the PRELIM, as in FinalCandidateRow.ageGroupId); omitted = all */
  prelimAgeGroupId?: number | null,
): { counts: Record<string, number>; ties: number } {
  const db = injectedDb ?? getLocalDb()

  const slotsPerHeat = finalSlotsPerHeat(db, finalEventId)
  const reserveCount = 2

  // Candidates come ordered by age group then time; only ranked finishers qualify
  const candidates = getFinalCandidates(finalEventId, db)
  const groups = new Map<number | null, FinalCandidateRow[]>()
  for (const c of candidates) {
    if (c.resultStatus || c.prelimTimeMs == null) continue
    if (prelimAgeGroupId !== undefined && c.ageGroupId !== prelimAgeGroupId) continue
    if (!groups.has(c.ageGroupId)) groups.set(c.ageGroupId, [])
    groups.get(c.ageGroupId)!.push(c)
  }

  const counts: Record<string, number> = {}
  let ties = 0

  const run = db.transaction(() => {
    for (const members of groups.values()) {
      const heatCount = members[0].finalHeatCount
      const plan = planQualification(members.map(m => m.prelimTimeMs), slotsPerHeat, heatCount, reserveCount)
      members.forEach((m, i) => {
        const { code, tied } = plan[i]
        if (tied) ties++
        if (code) {
          counts[code] = (counts[code] ?? 0) + 1
          setQualification(finalEventId, m.athleteId, code, false, db)
        } else if (m.qualCode) {
          // A tie, or no longer within the finals (e.g. heatcount lowered): clear the stale code
          setQualification(finalEventId, m.athleteId, null, m.noAdvance, db)
        }
      })
    }
  })
  run()
  return { counts, ties }
}

/** Clear final heats (delete heats, reset lane assignments) but keep qualcode */
export function clearFinalSeeding(
  finalEventId: number,
  injectedDb?: ReturnType<typeof getLocalDb>,
  /** Only this age group (its id on the PRELIM); omitted = the whole event */
  prelimAgeGroupId?: number | null,
): void {
  const db = injectedDb ?? getLocalDb()
  if (prelimAgeGroupId !== undefined) {
    const finalAgId = lookupFinalAgeGroup(db, finalEventId, prelimAgeGroupId)?.agegroupid ?? null
    const table = eventIsRelay(db, finalEventId) ? 'relay' : 'swimresult'
    const idCol = table === 'relay' ? 'relayid' : 'swimresultid'
    const rows = db.prepare(
      `SELECT ${idCol} AS id, heatid FROM ${table} WHERE swimeventid = ? AND heatid IS NOT NULL AND agegroupid IS ?`
    ).all(finalEventId, finalAgId) as Array<{ id: number; heatid: number }>
    const touched = new Set(rows.map(r => r.heatid))
    const upd = db.prepare(`UPDATE ${table} SET heatid = NULL, lane = NULL WHERE ${idCol} = ?`)
    for (const r of rows) upd.run(r.id)
    // Drop the heats this age group emptied; other age groups' heats stay as they are
    for (const heatId of touched) {
      const left = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE heatid = ?`).get(heatId) as { c: number | string }
      if (Number(left.c) === 0) db.prepare(`DELETE FROM heat WHERE heatid = ?`).run(heatId)
    }
    return
  }
  db.prepare(`DELETE FROM heat WHERE swimeventid = ?`).run(finalEventId)
  if (eventIsRelay(db, finalEventId)) {
    db.prepare(`UPDATE relay SET heatid = NULL, lane = NULL WHERE swimeventid = ?`).run(finalEventId)
  } else {
    db.prepare(`UPDATE swimresult SET heatid = NULL, lane = NULL WHERE swimeventid = ?`).run(finalEventId)
  }
}

/** Seed finals: create heats from qualified athletes using pyramid seeding (center-out) */
export function seedFinals(
  finalEventId: number,
  injectedDb?: ReturnType<typeof getLocalDb>,
  /** Only this age group (its id on the PRELIM); the others' heats are left untouched. Omitted = all */
  prelimAgeGroupId?: number | null,
): { ok: boolean; heatsCreated: number; assigned: number; overflow: number } {
  const db = injectedDb ?? getLocalDb()

  // Check if beach meet
  const meetTypeRow5 = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const isBeachMeet5 = (meetTypeRow5?.data || 'POOL').toUpperCase() === 'BEACH'

  // Get session lane config and final order
  const evInfo = db.prepare(`
    SELECT s.lanemin, s.lanemax, s.lanesbyplace, e.finalorder
    FROM swimevent e
    JOIN swimsession s ON e.swimsessionid = s.swimsessionid
    WHERE e.swimeventid = ?
  `).get(finalEventId) as { lanemin: number | null; lanemax: number | null; lanesbyplace: string | null; finalorder: number | null } | undefined

  const laneMin = evInfo?.lanemin ?? 1
  const laneMax = evInfo?.lanemax ?? 8
  const laneCount = laneMax - laneMin + 1
  const customLaneOrder = parseLanesbyplace(evInfo?.lanesbyplace)
  const finalOrder = evInfo?.finalorder ?? 2 // 1=fast-first (A swum first), 2=slow-first (A swum last, standard)

  // For beach: capacity per heat comes from swimevent.maxentries or swimstyle.distance
  let capacity: number
  if (isBeachMeet5) {
    const styleRow = db.prepare(`
      SELECT e.maxentries, ss.distance FROM swimevent e
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE e.swimeventid = ?
    `).get(finalEventId) as { maxentries: number | null; distance: number | null } | undefined
    capacity = beachHeatCap(styleRow?.maxentries, styleRow?.distance) || 16
  } else {
    capacity = laneCount
  }

  const isRelay = eventIsRelay(db, finalEventId)

  // Clear existing heats (just the chosen age group's when one is given)
  clearFinalSeeding(finalEventId, db, prelimAgeGroupId)

  let heatsCreated = 0
  let assigned = 0
  let overflow = 0
  let heatNumber = (db.prepare(`SELECT COALESCE(MAX(heatnumber), 0) AS m FROM heat WHERE swimeventid = ?`)
    .get(finalEventId) as { m: number | string }).m as number
  heatNumber = Number(heatNumber)

  // One set of finals (A, B, C…) per age group, each with its own heatcount, so one age group's
  // A final is never mixed into another's. Rows with no / unknown age group go with the first.
  const finalAgeGroups = db.prepare(
    `SELECT agegroupid, heatcount FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`
  ).all(finalEventId) as Array<{ agegroupid: number | null; heatcount: number | null }>
  const groups = finalAgeGroups.length > 0 ? finalAgeGroups : [{ agegroupid: null, heatcount: 1 }]
  const knownIds = new Set(finalAgeGroups.map(g => g.agegroupid))
  const onlyAgId = prelimAgeGroupId !== undefined
    ? (lookupFinalAgeGroup(db, finalEventId, prelimAgeGroupId)?.agegroupid ?? null)
    : undefined

  const updateEntry = db.prepare(
    isRelay
      ? `UPDATE relay SET heatid = ?, lane = ? WHERE relayid = ?`
      : `UPDATE swimresult SET heatid = ?, lane = ? WHERE swimresultid = ?`
  )
  const qualifiedStmt = db.prepare(
    isRelay
      ? `SELECT relayid AS swimresultid, entrytime, agegroupid FROM relay
         WHERE swimeventid = ? AND qualcode = ?
         ORDER BY CASE WHEN entrytime IS NULL OR entrytime = 0 THEN 1 ELSE 0 END, entrytime ASC`
      : `SELECT swimresultid, entrytime, agegroupid FROM swimresult
         WHERE swimeventid = ? AND qualcode = ?
         ORDER BY CASE WHEN entrytime IS NULL OR entrytime = 0 THEN 1 ELSE 0 END, entrytime ASC`
  )

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi]
    if (onlyAgId !== undefined && g.agegroupid !== onlyAgId) continue
    const letters = FINAL_LETTERS.slice(0, g.heatcount ?? 1).split('')
    // finalOrder=2 (slow-first): slowest final swum first, A (fastest) swum LAST → standard championship
    // finalOrder=1 (fast-first): A (fastest) swum FIRST, slowest final swum last
    const swimOrder = finalOrder === 1 ? letters : [...letters].reverse()

    for (const letter of swimOrder) {
      const qualified = (qualifiedStmt.all(finalEventId, letter) as Array<{ swimresultid: number; entrytime: number | null; agegroupid: number | null }>)
        .filter(q => q.agegroupid === g.agegroupid || (gi === 0 && (q.agegroupid == null || !knownIds.has(q.agegroupid))))

      if (qualified.length === 0) continue

      heatNumber++
      const heatId = nextId('heat', 'heatid', db)
      heatsCreated++

      db.prepare(
        `INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode, finalcode)
         VALUES (?, ?, ?, ${HEAT_SEEDED}, ?, ?)`
      ).run(heatId, finalEventId, heatNumber, (gi * 100 + swimOrder.indexOf(letter) + 1) * 100, letter)

      // Lane assignment: center-out for pool, sequential for beach
      const maxAssign = Math.min(qualified.length, capacity)
      if (qualified.length > capacity) {
        overflow += qualified.length - capacity
      }

      if (isBeachMeet5) {
        // Beach: sequential numbering (no lanes)
        for (let i = 0; i < maxAssign; i++) {
          updateEntry.run(heatId, i + 1, qualified[i].swimresultid)
          assigned++
        }
      } else {
        const laneOrder = customLaneOrder ?? buildCenterOutLanes(laneMin, laneMax)
        for (let i = 0; i < maxAssign; i++) {
          updateEntry.run(heatId, laneOrder[i], qualified[i].swimresultid)
          assigned++
        }
      }
    }
  }

  fillHeatAgeGroups(db, finalEventId)

  // Seeding one age group at a time: keep heat numbers 1..n in age-group order (sortcode)
  if (onlyAgId !== undefined) {
    const all = db.prepare(`SELECT heatid FROM heat WHERE swimeventid = ? ORDER BY sortcode, heatnumber`)
      .all(finalEventId) as Array<{ heatid: number }>
    const renum = db.prepare(`UPDATE heat SET heatnumber = ? WHERE heatid = ?`)
    all.forEach((h, i) => renum.run(i + 1, h.heatid))
  }
  return { ok: overflow === 0, heatsCreated, assigned, overflow }
}

// ── Combined Results Report ───────────────────────────────────────────────────

export interface CombinedResultCategory {
  name: string           // e.g. "Cumulatif 11-12 ans - filles"
  subtitle: string       // e.g. "Filles, 11 - 12 ans"
  athletes: CombinedResultAthlete[]
}

export interface CombinedResultAthlete {
  athleteId: number
  lastName: string
  firstName: string
  age: number
  birthYear: number
  clubName: string
  totalPoints: number
  eventCount: number
}

/**
 * Parse the COMBINEDEVENTS XML from bsglobal and compute cumulative point
 * standings for each category based on selected event IDs.
 *
 * Algorithm:
 * - Parse COMBINEDEVENTS XML to get category definitions (name, pointsforplaces, event list)
 * - For each category, for each event in the category that is also in selectedEventIds:
 *   - Rank athletes by swimtime (only valid results: no DNS/DNF/DSQ)
 *   - Award points based on place using the pointsforplaces scale
 * - Sum points per athlete, count events completed
 * - Sort by total points descending
 */
export function getCombinedResults(selectedEventIds: number[], injectedDb?: ReturnType<typeof getLocalDb>): CombinedResultCategory[] {
  const db = injectedDb ?? getLocalDb()
  const meetYear = new Date().getFullYear()

  // Ensure combined event definitions are up-to-date before querying
  regenerateCombinedEvents(db)
  const ceFilter = loadCombinedEventsConfig().filter

  // Read COMBINEDEVENTS XML from bsglobal
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'COMBINEDEVENTS'`).get() as { data: string } | undefined
  if (!row || !row.data) return []

  const xml = row.data

  // Parse the XML to extract combined event definitions
  // Each COMBINEDEVENT has: name, pointsforplaces, sortbyresfirst, finalusetype, and child EVENT elements
  const categories: CombinedResultCategory[] = []

  // Simple regex-based XML parsing (no external dep needed)
  const ceRegex = /<COMBINEDEVENT\s([^>]*?)(?:\/>|>([\s\S]*?)<\/COMBINEDEVENT>)/g
  let ceMatch: RegExpExecArray | null

  while ((ceMatch = ceRegex.exec(xml)) !== null) {
    const attrs = ceMatch[1]
    const body = ceMatch[2] ?? ''

    const nameMatch = attrs.match(/name="([^"]*)"/)
    const pointsMatch = attrs.match(/pointsforplaces="([^"]*)"/)
    const sortbyresfirstMatch = attrs.match(/sortbyresfirst="([^"]*)"/)

    if (!nameMatch || !pointsMatch) continue

    const categoryName = nameMatch[1]
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    const pointsScale = pointsMatch[1].split(',').map(Number)
    const sortByResFirst = sortbyresfirstMatch?.[1] === 'T'

    // Extract (eventid, agegroupid) pairs from child EVENT elements
    const events: Array<{ eventId: number; agegroupId: number }> = []
    const evRegex = /eventid="(\d+)"\s+agegroupid="(\d+)"/g
    let evMatch: RegExpExecArray | null
    while ((evMatch = evRegex.exec(body)) !== null) {
      events.push({ eventId: Number(evMatch[1]), agegroupId: Number(evMatch[2]) })
    }

    // Filter to only selected events
    const filteredEvents = events.filter(ev => selectedEventIds.includes(ev.eventId))

    // If no events match (either no events defined or none selected), still show the category header
    // but with empty athletes (config's isSpecialNoEvents categories, if any are ever added, always
    // have zero events by design)
    if (filteredEvents.length === 0 && events.length === 0) {
      // Special category with no events — just show the title
      categories.push({ name: categoryName, subtitle: '', athletes: [] })
      continue
    }

    if (filteredEvents.length === 0) {
      // Category has events but none are selected — skip
      continue
    }

    // Build subtitle from the age group of the first event
    const agRow = db.prepare(
      `SELECT agemin, agemax, gender FROM agegroup WHERE agegroupid = ?`
    ).get(filteredEvents[0].agegroupId) as { agemin: number; agemax: number; gender: number } | undefined

    let subtitle = ''
    if (agRow) {
      const genderPrefix = agRow.gender === 2
        ? (agRow.agemin >= 15 ? 'Dames' : 'Filles')
        : agRow.gender === 1
          ? (agRow.agemin >= 15 ? 'Messieurs' : 'Garçons')
          : (agRow.agemin >= 15 ? 'Mixte' : 'Tous')
      const ageRange = (agRow.agemax === -1 || agRow.agemax === 99)
        ? `${agRow.agemin} ans et plus`
        : `${agRow.agemin} - ${agRow.agemax} ans`
      subtitle = `${genderPrefix}, ${ageRange}`
    }

    // For each event, compute places and award points
    const athletePoints = new Map<number, { totalPoints: number; eventCount: number }>()
    const athleteInfo = new Map<number, { lastName: string; firstName: string; birthdate: string | number | null; clubName: string }>()

    for (const { eventId: prelimEventId, agegroupId: prelimAgegroupId } of filteredEvents) {
      // If this event has been split into a Prelim + Final pair, score off the FINAL's
      // results, not the prelim's heat times (see resolveToFinal doc comment).
      const { eventId, agegroupId } = resolveToFinal(db, prelimEventId, prelimAgegroupId)

      // Get all valid results for this event's specific age group, ordered by
      // qualification code first (Finale A before Finale B before Finale C...,
      // per §4.4.2.1 — a B-finalist can post a faster raw time than an
      // A-finalist and must still rank behind them for points/medals), then by
      // time within that group. Meets that never split into A/B finals leave
      // qualcode NULL on every row, so this is a no-op tiebreaker there — pure
      // time ordering, unchanged. An event can host multiple age groups under
      // the same swimeventid, so results must be scoped to the age group
      // matching this category, not the whole event.
      const rawResults = db.prepare(`
        SELECT r.athleteid, r.swimtime, r.resultstatus, r.qualcode,
               a.lastname, a.firstname, a.birthdate,
               COALESCE(c.shortname, c.code, c.name, '') AS clubname,
               c.nation AS clubnation, c.region AS clubregion
        FROM swimresult r
        JOIN athlete a ON r.athleteid = a.athleteid
        JOIN heat h ON r.heatid = h.heatid
        LEFT JOIN club c ON a.clubid = c.clubid
        WHERE r.swimeventid = ?
          AND r.agegroupid = ?
          AND r.swimtime IS NOT NULL
          AND r.swimtime > 0
          AND (r.resultstatus IS NULL OR r.resultstatus = 0)
          AND h.racestatus = 5
        ORDER BY CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC, r.swimtime ASC
      `).all(eventId, agegroupId) as Array<{
        athleteid: number; swimtime: number; resultstatus: number | null; qualcode: string | null
        lastname: string; firstname: string; birthdate: string | number | null
        clubname: string; clubnation: string | null; clubregion: string | null
      }>
      const results = rawResults.filter(r => matchesNationRegionFilter(r.clubnation, r.clubregion, ceFilter))

      const awardAthleteGroup = (groupResults: typeof results, placeOffset = 0): void => {
        let place = placeOffset
        let lastTime: number | null = null

        for (let i = 0; i < groupResults.length; i++) {
          const r = groupResults[i]

          if (r.swimtime !== lastTime) {
            place = placeOffset + i + 1
            lastTime = r.swimtime
          }

          // Points for this place (0-indexed in the scale)
          const pts = (place - 1 < pointsScale.length) ? pointsScale[place - 1] : 0

          if (pts > 0) {
            const existing = athletePoints.get(r.athleteid) ?? { totalPoints: 0, eventCount: 0 }
            existing.totalPoints += pts
            existing.eventCount += 1
            athletePoints.set(r.athleteid, existing)
          } else {
            // Still count the event even if 0 points
            const existing = athletePoints.get(r.athleteid) ?? { totalPoints: 0, eventCount: 0 }
            existing.eventCount += 1
            athletePoints.set(r.athleteid, existing)
          }

          // Store athlete info
          if (!athleteInfo.has(r.athleteid)) {
            athleteInfo.set(r.athleteid, {
              lastName: r.lastname ?? '',
              firstName: r.firstname ?? '',
              birthdate: r.birthdate,
              clubName: r.clubname ?? '',
            })
          }
        }
      }

      const qualCodes = [...new Set(rawResults.map(r => r.qualcode).filter((q): q is string => q != null))].sort()
      if (qualCodes.length > 1) {
        const seededRows = db.prepare(
          `SELECT qualcode, COUNT(*) AS c
           FROM swimresult
           WHERE swimeventid = ? AND agegroupid = ? AND heatid IS NOT NULL AND qualcode IS NOT NULL
           GROUP BY qualcode`
        ).all(eventId, agegroupId) as Array<{ qualcode: string; c: number | string }>
        const seededByQual = new Map(seededRows.map(s => [s.qualcode, Number(s.c)]))
        let offset = 0
        for (const q of qualCodes) {
          const groupResults = results.filter(r => r.qualcode === q)
          awardAthleteGroup(groupResults, offset)
          offset += seededByQual.get(q) ?? groupResults.length
        }
        const ungrouped = results.filter(r => r.qualcode == null)
        if (ungrouped.length > 0) {
          awardAthleteGroup(ungrouped, offset)
        }
      } else {
        awardAthleteGroup(results, 0)
      }
    }

    // Build sorted athlete list (exclude athletes with 0 points)
    const athletes: CombinedResultAthlete[] = []
    for (const [athleteId, pts] of athletePoints) {
      if (pts.totalPoints <= 0) continue
      const info = athleteInfo.get(athleteId)!
      const birthYear = parseBirthYear(info.birthdate)
      const age = meetYear - birthYear
      athletes.push({
        athleteId,
        lastName: info.lastName,
        firstName: info.firstName,
        age,
        birthYear,
        clubName: info.clubName,
        totalPoints: pts.totalPoints,
        eventCount: pts.eventCount,
      })
    }

    // Sort: by total points descending, then by name for ties
    if (sortByResFirst) {
      // sortbyresfirst = T means sort by results first (used for special categories)
      athletes.sort((a, b) => b.totalPoints - a.totalPoints || a.lastName.localeCompare(b.lastName))
    } else {
      athletes.sort((a, b) => b.totalPoints - a.totalPoints || a.lastName.localeCompare(b.lastName))
    }

    categories.push({ name: categoryName, subtitle, athletes })
  }

  return categories
}

/** Build center-out lane order for a given lane range */
function buildCenterOutLanes(laneMin: number, laneMax: number): number[] {
  const laneCount = laneMax - laneMin + 1
  const center = Math.floor((laneMin + laneMax) / 2)
  const lanes: number[] = [center]
  let left = center - 1
  let right = center + 1

  // If even number of lanes, start with right of center
  if (laneCount % 2 === 0) {
    lanes.push(center + 1)
    right = center + 2
  }

  while (lanes.length < laneCount) {
    if (left >= laneMin) lanes.push(left--)
    if (right <= laneMax && lanes.length < laneCount) lanes.push(right++)
  }

  return lanes
}

// ── Query: beach number report ────────────────────────────────────────────────

export function getBeachNumberReport(): Array<{
  clubName: string; beachNumber: string; lastName: string; firstName: string
}> {
  const db = getLocalDb()
  return db.prepare(`
    SELECT c.name AS "clubName", a.nameprefix AS "beachNumber",
           a.lastname AS "lastName", a.firstname AS "firstName"
    FROM athlete a
    JOIN club c ON a.clubid = c.clubid
    WHERE a.nameprefix IS NOT NULL AND a.nameprefix != ''
    ORDER BY c.name, a.nameprefix
  `).all() as Array<{ clubName: string; beachNumber: string; lastName: string; firstName: string }>
}

// ── Query: entries by event report ────────────────────────────────────────────

export interface EntryByEventRow {
  eventId: number
  eventNumber: number
  eventName: string
  eventNameEn?: string
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  gender: number
  ageMin: number
  ageMax: number
  lastName: string
  firstName: string
  birthdate: string | number | null
  clubName: string
  clubCode: string
  entryTime: number | null
  beachNumber: string | null
  ageGroupName: string
  isRelay: boolean
  /** Entered in an age group older than the athlete's own (swim-up): Splash refuses these on a direct LXF import. */
  upCategorized?: boolean
}

export function getEntriesByEvent(selectedEventIds: number[]): EntryByEventRow[] {
  if (selectedEventIds.length === 0) return []
  const db = getLocalDb()

  const relayEventIds = selectedEventIds.filter(id => eventIsRelay(db, id))
  const individualEventIds = selectedEventIds.filter(id => !relayEventIds.includes(id))

  const rows: Array<Omit<EntryByEventRow, 'phase'> & { round: number | null }> = []

  if (individualEventIds.length > 0) {
    const { clause, params } = inClause(individualEventIds)
    const individualRows = db.prepare(`
      SELECT e.swimeventid AS "eventId",
             e.eventnumber AS "eventNumber",
             ss.name AS "eventName",
             e.swimstyleid AS "swimstyleId",
             e.round,
             e.gender,
             ag.agemin AS "ageMin",
             ag.agemax AS "ageMax",
             a.lastname AS "lastName",
             a.firstname AS "firstName",
             a.birthdate,
             a.externalid,
             COALESCE(c.name, c.code, '') AS "clubName",
             COALESCE(c.code, '') AS "clubCode",
             r.entrytime AS "entryTime",
             a.nameprefix AS "beachNumber",
             COALESCE(NULLIF(ag2.name, ''), CASE WHEN ag2.agemin IS NOT NULL THEN CASE WHEN ag2.agemin < 0 AND ag2.agemax IS NOT NULL AND ag2.agemax >= 0 AND ag2.agemax < 99 THEN CAST(ag2.agemax AS TEXT) || '-' WHEN ag2.agemax IS NULL OR ag2.agemax < 0 OR ag2.agemax >= 99 THEN CAST(ag2.agemin AS TEXT) || '+' ELSE CAST(ag2.agemin AS TEXT) || '-' || CAST(ag2.agemax AS TEXT) END END, '') AS "ageGroupName",
             ag2.agemin AS "entryAgeMin",
             0 AS "isRelay"
      FROM swimresult r
      JOIN athlete a ON r.athleteid = a.athleteid
      JOIN swimevent e ON r.swimeventid = e.swimeventid
      LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      LEFT JOIN club c ON a.clubid = c.clubid
      LEFT JOIN agegroup ag ON ag.swimeventid = e.swimeventid AND ag.agegroupid = (
        SELECT MIN(ag3.agegroupid) FROM agegroup ag3 WHERE ag3.swimeventid = e.swimeventid
      )
      LEFT JOIN agegroup ag2 ON r.agegroupid = ag2.agegroupid
      WHERE r.swimeventid IN (${clause})
      ORDER BY LOWER(a.lastname), LOWER(a.firstname)
    `).all(...params) as Array<Omit<EntryByEventRow, 'phase' | 'isRelay'> & { round: number | null; isRelay: number; swimstyleId: number | null; entryAgeMin: number | null; externalid: string | number | null }>
    const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    const meetType = (meetTypeRow?.data || 'POOL').toUpperCase() as 'POOL' | 'BEACH'
    const seasonYear = getSeasonYear(db)
    const shiftedBirthdates = readShiftedBirthdates(db)
    rows.push(...individualRows.map(({ swimstyleId, entryAgeMin, externalid, ...r }) => {
      // Up-categorized: the athlete's matching age is below the entry group's minimum, or
      // their birth year was shifted by team-app for that very reason (#150) — the real
      // birthdate then decides.
      let upCategorized = false
      const realBd = realBirthdateOf(shiftedBirthdates, externalid, r.birthdate)
      const bd = realBd ?? parseBirthDate(r.birthdate)
      if (bd && entryAgeMin != null && entryAgeMin > 0) {
        const d = new Date(bd)
        if (!isNaN(d.getTime())) upCategorized = resolveMatchingAge(d, meetType, seasonYear) < entryAgeMin
      }
      return { ...r, eventNameEn: swimstyleNameEn(swimstyleId, r.eventName), isRelay: !!r.isRelay, upCategorized }
    }))
  }

  if (relayEventIds.length > 0) {
    const { clause, params } = inClause(relayEventIds)
    const relayRows = db.prepare(`
      SELECT r.relayid AS "relayId",
             e.swimeventid AS "eventId",
             e.eventnumber AS "eventNumber",
             ss.name AS "eventName",
             e.swimstyleid AS "swimstyleId",
             e.round,
             e.gender,
             ag.agemin AS "ageMin",
             ag.agemax AS "ageMax",
             r.name AS "teamName",
             COALESCE(c.name, c.code, '') AS "clubName",
             COALESCE(c.code, '') AS "clubCode",
             r.entrytime AS "entryTime",
             COALESCE(NULLIF(ag2.name, ''), CASE WHEN ag2.agemin IS NOT NULL THEN CASE WHEN ag2.agemin < 0 AND ag2.agemax IS NOT NULL AND ag2.agemax >= 0 AND ag2.agemax < 99 THEN CAST(ag2.agemax AS TEXT) || '-' WHEN ag2.agemax IS NULL OR ag2.agemax < 0 OR ag2.agemax >= 99 THEN CAST(ag2.agemin AS TEXT) || '+' ELSE CAST(ag2.agemin AS TEXT) || '-' || CAST(ag2.agemax AS TEXT) END END, '') AS "ageGroupName"
      FROM relay r
      JOIN swimevent e ON r.swimeventid = e.swimeventid
      LEFT JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      LEFT JOIN club c ON r.clubid = c.clubid
      LEFT JOIN agegroup ag ON ag.swimeventid = e.swimeventid AND ag.agegroupid = (
        SELECT MIN(ag3.agegroupid) FROM agegroup ag3 WHERE ag3.swimeventid = e.swimeventid
      )
      LEFT JOIN agegroup ag2 ON r.agegroupid = ag2.agegroupid
      WHERE r.swimeventid IN (${clause})
      ORDER BY COALESCE(c.name, c.code, ''), r.relayid
    `).all(...params) as Array<{
      relayId: number; eventId: number; eventNumber: number; eventName: string; swimstyleId: number | null; round: number | null
      gender: number; ageMin: number; ageMax: number; teamName: string | null
      clubName: string; clubCode: string; entryTime: number | null; ageGroupName: string
    }>

    const relayIds = relayRows.map(r => r.relayId)
    const membersByRelay = new Map<number, string[]>()
    if (relayIds.length > 0) {
      const { clause: mClause, params: mParams } = inClause(relayIds)
      const memberRows = db.prepare(`
        SELECT rp.relayid, a.lastname
        FROM relayposition rp
        LEFT JOIN athlete a ON rp.athleteid = a.athleteid
        WHERE rp.relayid IN (${mClause})
        ORDER BY rp.relayid, rp.relaynumber
      `).all(...mParams) as Array<{ relayid: number; lastname: string | null }>
      for (const m of memberRows) {
        if (!membersByRelay.has(m.relayid)) membersByRelay.set(m.relayid, [])
        if (m.lastname) membersByRelay.get(m.relayid)!.push(m.lastname)
      }
    }

    for (const r of relayRows) {
      const teamName = r.teamName || membersByRelay.get(r.relayId)?.join('/') || `Team ${r.relayId}`
      rows.push({
        eventId: r.eventId, eventNumber: r.eventNumber, eventName: r.eventName,
        eventNameEn: swimstyleNameEn(r.swimstyleId, r.eventName), round: r.round,
        gender: r.gender, ageMin: r.ageMin, ageMax: r.ageMax,
        lastName: teamName, firstName: '', birthdate: null,
        clubName: r.clubName, clubCode: r.clubCode, entryTime: r.entryTime,
        beachNumber: null, ageGroupName: r.ageGroupName, isRelay: true,
      })
    }
  }

  rows.sort((a, b) => a.eventNumber - b.eventNumber || (a.round ?? 0) - (b.round ?? 0))

  return rows.map(({ round, ...row }) => ({ ...row, phase: decodePhase(round) }))
}

// ── Query: results list report ────────────────────────────────────────────────

export interface ResultsListRelayLeg {
  position: number
  lastName: string
  firstName: string
  birthYear: number
  legTime?: number // ms
}

export interface ResultsListAthlete {
  athleteId: number
  lastName: string
  firstName: string
  birthYear: number
  clubName: string
  swimtime: number // ms; for beach meets this is position * 1000
  status?: 'DSQ' | 'EXH' // listed after the ranked results (EXH, then DSQ), unranked, with its time
  /** 'A' | 'B' … for a Final split into several heats (qualcode), else undefined. The report heads each letter separately. */
  qualCode?: string
  /** DSQ reason (dsqitem): printed under the swimmer like Splash — "5 - Les activités qui…" */
  dsqCode?: string
  dsqName?: string
  dsqNameEn?: string
  /** Relay team members with individual leg times (populated only when at least one leg time is available). */
  relayLegs?: ResultsListRelayLeg[]
  /** Individual event split lap times (delta ms per distance), sorted by distance ascending. */
  splits?: Array<{ distance: number; lapTime: number }>
  /** Records broken by this result (only the fastest beating result in the event). */
  brokenRecords?: BrokenRecordBadge[]
}

export interface ResultsListAgeGroup {
  agegroupId: number
  ageMin: number
  ageMax: number | null
  athletes: ResultsListAthlete[]
}

export interface ResultsListEvent {
  eventId: number
  ageGroups: ResultsListAgeGroup[]
  /** Exhibition then disqualified results of every age group, listed after all age groups (like Splash). */
  unranked: ResultsListAthlete[]
}

/**
 * Per-event final results, split by age group. An event can host multiple age
 * groups under the same swimeventid (e.g. 11-12 and 19+ swimming together), so
 * results must be grouped by agegroupid, not lumped into one list — same
 * scoping issue as the combined-events report.
 *
 * Rank order (array index within each age group) is qualcode first, time
 * second — see the ORDER BY comment in getCombinedResults for why: a Finale B
 * time never outranks a Finale A one, §4.4.2.1. This is the report medals are
 * read off of, so it's the most direct place that rule has to hold.
 */
export function getResultsList(selectedEventIds: number[], injectedDb?: ReturnType<typeof getLocalDb>): ResultsListEvent[] {
  if (selectedEventIds.length === 0) return []
  const db = injectedDb ?? getLocalDb()
  const brokenMap = getBrokenRecordsForEvents(selectedEventIds, db)

  const relayEventIds = selectedEventIds.filter(id => eventIsRelay(db, id))
  const individualEventIds = selectedEventIds.filter(id => !relayEventIds.includes(id))

  const events = new Map<number, Map<number, ResultsListAgeGroup>>()
  const unrankedByEvent = new Map<number, ResultsListAthlete[]>()

  function addRow(r: {
    eventId: number; agegroupId: number | null; ageMin: number | null; ageMax: number | null
    athleteId: number; lastName: string; firstName: string; birthYear: number
    clubName: string; swimtime: number; status?: 'DSQ' | 'EXH'; qualCode?: string | null
    dsqCode?: string | null; dsqName?: string | null; dsqNameEn?: string | null
    relayLegs?: ResultsListRelayLeg[]
    splits?: Array<{ distance: number; lapTime: number }>
    brokenRecords?: BrokenRecordBadge[]
  }): void {
    if (r.agegroupId == null) return
    const athlete: ResultsListAthlete = {
      ...(r.status === 'DSQ' && (r.dsqCode || r.dsqName) ? {
        dsqCode: r.dsqCode ?? undefined, dsqName: r.dsqName ?? undefined, dsqNameEn: r.dsqNameEn ?? undefined,
      } : {}),
      ...(r.qualCode && /^[A-Z]$/.test(r.qualCode) ? { qualCode: r.qualCode } : {}),
      ...(r.relayLegs ? { relayLegs: r.relayLegs } : {}),
      ...(r.splits ? { splits: r.splits } : {}),
      ...(r.brokenRecords && r.brokenRecords.length > 0 ? { brokenRecords: r.brokenRecords } : {}),
      athleteId: r.athleteId,
      lastName: r.lastName,
      firstName: r.firstName,
      birthYear: r.birthYear,
      clubName: r.clubName,
      swimtime: r.swimtime,
      ...(r.status ? { status: r.status } : {}),
    }
    // A DSQ in a Final (A/B) stays at the end of its own final, like Splash; every other
    // DSQ/EXH goes after all age groups.
    if (r.status && !(r.status === 'DSQ' && athlete.qualCode)) {
      const list = unrankedByEvent.get(r.eventId) ?? []
      list.push(athlete)
      unrankedByEvent.set(r.eventId, list)
      return
    }
    let ageGroups = events.get(r.eventId)
    if (!ageGroups) { ageGroups = new Map(); events.set(r.eventId, ageGroups) }
    let ag = ageGroups.get(r.agegroupId)
    if (!ag) {
      ag = { agegroupId: r.agegroupId, ageMin: r.ageMin ?? 0, ageMax: r.ageMax ?? null, athletes: [] }
      ageGroups.set(r.agegroupId, ag)
    }
    ag.athletes.push(athlete)
  }

  if (individualEventIds.length > 0) {
    const { clause, params } = inClause(individualEventIds)
    const rows = db.prepare(`
      SELECT r.swimresultid AS "resultId", r.swimeventid AS "eventId", r.agegroupid AS "agegroupId",
             ag.agemin AS "ageMin", ag.agemax AS "ageMax", ag.sortcode AS sortcode,
             a.athleteid AS "athleteId", a.lastname AS "lastName", a.firstname AS "firstName", a.birthdate,
             COALESCE(c.shortname, c.code, c.name, '') AS "clubName",
             r.swimtime, r.resultstatus AS resultstatus,
             COALESCE(
               r.qualcode,
               (SELECT fr.qualcode FROM swimresult fr
                JOIN swimevent fe ON fe.swimeventid = fr.swimeventid
                WHERE fe.preveventid = r.swimeventid AND fr.athleteid = r.athleteid AND fr.qualcode IS NOT NULL
                LIMIT 1)
             ) AS qualcode,
             d.code AS "dsqCode", d.name AS "dsqName", d.name_en AS "dsqNameEn"
      FROM swimresult r
      JOIN athlete a ON r.athleteid = a.athleteid
      JOIN heat h ON r.heatid = h.heatid
      LEFT JOIN club c ON a.clubid = c.clubid
      LEFT JOIN agegroup ag ON ag.agegroupid = r.agegroupid
      LEFT JOIN dsqitem d ON d.dsqitemid = r.dsqitemid
      WHERE r.swimeventid IN (${clause})
        AND r.swimtime IS NOT NULL AND r.swimtime > 0
        AND (r.resultstatus IS NULL OR r.resultstatus IN (0, ${RS_EXH}, ${RS_DSQ}))
        AND h.racestatus = 5
      ORDER BY r.swimeventid, ag.sortcode,
        CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC,
        CASE r.resultstatus WHEN ${RS_DSQ} THEN 2 WHEN ${RS_EXH} THEN 1 ELSE 0 END,
        r.swimtime ASC
    `).all(...params) as Array<{
      resultId: number; eventId: number; agegroupId: number | null; ageMin: number | null; ageMax: number | null; sortcode: number | null
      athleteId: number; lastName: string | null; firstName: string | null; birthdate: string | number | null
      clubName: string; swimtime: number; resultstatus: number | null; qualcode: string | null
      dsqCode: string | null; dsqName: string | null; dsqNameEn: string | null
    }>

    const splitsByResult = new Map<number, Array<{ distance: number; lapTime: number }>>()
    const resultIds = rows.map(r => r.resultId)
    if (resultIds.length > 0) {
      const { clause: sClause, params: sParams } = inClause(resultIds)
      const splitRows = db.prepare(`
        SELECT swimresultid AS "resultId", distance, swimtime
        FROM split
        WHERE swimresultid IN (${sClause}) AND swimtime IS NOT NULL AND swimtime > 0
        ORDER BY swimresultid, distance
      `).all(...sParams) as Array<{ resultId: number; distance: number; swimtime: number }>
      const prevByResult = new Map<number, number>()
      for (const sr of splitRows) {
        const prev = prevByResult.get(sr.resultId) ?? 0
        const lapTime = sr.swimtime - prev
        prevByResult.set(sr.resultId, sr.swimtime)
        if (lapTime <= 0) continue
        const list = splitsByResult.get(sr.resultId) ?? []
        list.push({ distance: sr.distance, lapTime })
        splitsByResult.set(sr.resultId, list)
      }
    }

    for (const r of rows) {
      const splits = splitsByResult.get(r.resultId)
      const brokenRecords = brokenMap.get(r.resultId)
      addRow({
        qualCode: r.qualcode, dsqCode: r.dsqCode, dsqName: r.dsqName, dsqNameEn: r.dsqNameEn,
        eventId: r.eventId, agegroupId: r.agegroupId, ageMin: r.ageMin, ageMax: r.ageMax,
        athleteId: r.athleteId, lastName: r.lastName ?? '', firstName: r.firstName ?? '',
        birthYear: parseBirthYear(r.birthdate), clubName: r.clubName ?? '', swimtime: r.swimtime,
        status: r.resultstatus === RS_DSQ ? 'DSQ' : r.resultstatus === RS_EXH ? 'EXH' : undefined,
        ...(splits && splits.length > 0 ? { splits } : {}),
        ...(brokenRecords && brokenRecords.length > 0 ? { brokenRecords } : {}),
      })
    }
  }

  if (relayEventIds.length > 0) {
    const { clause, params } = inClause(relayEventIds)
    const rows = db.prepare(`
      SELECT r.relayid AS "relayId", r.swimeventid AS "eventId", r.agegroupid AS "agegroupId",
             ag.agemin AS "ageMin", ag.agemax AS "ageMax", ag.sortcode AS sortcode,
             r.name AS "teamName",
             COALESCE(c.shortname, c.code, c.name, '') AS "clubName",
             r.swimtime, r.resultstatus AS resultstatus, r.qualcode AS qualcode,
             d.code AS "dsqCode", d.name AS "dsqName", d.name_en AS "dsqNameEn",
             ss.distance AS "legDistance", ss.relaycount AS "relayCount"
      FROM relay r
      JOIN heat h ON r.heatid = h.heatid
      JOIN swimevent e ON e.swimeventid = r.swimeventid
      LEFT JOIN swimstyle ss ON ss.swimstyleid = e.swimstyleid
      LEFT JOIN club c ON r.clubid = c.clubid
      LEFT JOIN agegroup ag ON ag.agegroupid = r.agegroupid
      LEFT JOIN dsqitem d ON d.dsqitemid = r.dsqitemid
      WHERE r.swimeventid IN (${clause})
        AND r.swimtime IS NOT NULL AND r.swimtime > 0
        AND (r.resultstatus IS NULL OR r.resultstatus IN (0, ${RS_EXH}, ${RS_DSQ}))
        AND h.racestatus = 5
      ORDER BY r.swimeventid, ag.sortcode,
        CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC,
        CASE r.resultstatus WHEN ${RS_DSQ} THEN 2 WHEN ${RS_EXH} THEN 1 ELSE 0 END,
        r.swimtime ASC
    `).all(...params) as Array<{
      relayId: number; eventId: number; agegroupId: number | null; ageMin: number | null; ageMax: number | null; sortcode: number | null
      teamName: string | null; clubName: string; swimtime: number; resultstatus: number | null; qualcode: string | null
      dsqCode: string | null; dsqName: string | null; dsqNameEn: string | null
      legDistance: number | null; relayCount: number | null
    }>

    const relayIds = rows.map(r => r.relayId)
    const membersByRelay = new Map<number, Array<{
      position: number; lastName: string; firstName: string; birthYear: number
    }>>()
    const splitsByRelay = new Map<number, Map<number, number>>()
    if (relayIds.length > 0) {
      const { clause: mClause, params: mParams } = inClause(relayIds)
      const memberRows = db.prepare(`
        SELECT rp.relayid, rp.relaynumber, a.lastname, a.firstname, a.birthdate
        FROM relayposition rp
        LEFT JOIN athlete a ON rp.athleteid = a.athleteid
        WHERE rp.relayid IN (${mClause})
        ORDER BY rp.relayid, rp.relaynumber
      `).all(...mParams) as Array<{
        relayid: number; relaynumber: number | null; lastname: string | null
        firstname: string | null; birthdate: string | number | null
      }>
      for (const m of memberRows) {
        if (!membersByRelay.has(m.relayid)) membersByRelay.set(m.relayid, [])
        membersByRelay.get(m.relayid)!.push({
          position: m.relaynumber ?? membersByRelay.get(m.relayid)!.length + 1,
          lastName: m.lastname ?? '',
          firstName: m.firstname ?? '',
          birthYear: parseBirthYear(m.birthdate),
        })
      }

      const splitRows = db.prepare(`
        SELECT relayid, distance, swimtime
        FROM relaysplit
        WHERE relayid IN (${mClause}) AND swimtime IS NOT NULL AND swimtime > 0
        ORDER BY relayid, distance
      `).all(...mParams) as Array<{ relayid: number; distance: number; swimtime: number }>
      for (const s of splitRows) {
        if (!splitsByRelay.has(s.relayid)) splitsByRelay.set(s.relayid, new Map())
        splitsByRelay.get(s.relayid)!.set(s.distance, s.swimtime)
      }
    }

    for (const r of rows) {
      const members = membersByRelay.get(r.relayId) ?? []
      const teamName = r.teamName || members.map(m => m.lastName).filter(Boolean).join('/') || ''
      const splits = splitsByRelay.get(r.relayId)
      const legDistance = r.legDistance ?? 0
      const legsCount = r.relayCount && r.relayCount > 1 ? r.relayCount : 4

      let relayLegs: ResultsListRelayLeg[] | undefined
      if (splits && splits.size > 0 && legDistance > 0) {
        const memberByPos = new Map(members.map(m => [m.position, m]))
        const legs: ResultsListRelayLeg[] = []
        for (let pos = 1; pos <= legsCount; pos++) {
          const cumDist = pos * legDistance
          const prevDist = (pos - 1) * legDistance
          const cumTime = splits.get(cumDist) ?? (pos === legsCount && r.swimtime > 0 ? r.swimtime : undefined)
          const prevTime = pos === 1 ? 0 : splits.get(prevDist)
          const legTime = (cumTime != null && cumTime > 0 && prevTime != null && (pos === 1 || prevTime > 0) && cumTime > prevTime)
            ? cumTime - prevTime
            : undefined
          const m = memberByPos.get(pos)
          legs.push({
            position: pos,
            lastName: m?.lastName ?? '',
            firstName: m?.firstName ?? '',
            birthYear: m?.birthYear ?? 0,
            ...(legTime != null ? { legTime } : {}),
          })
        }
        if (legs.some(l => l.legTime != null)) {
          relayLegs = legs
        }
      }

      addRow({
        qualCode: r.qualcode, dsqCode: r.dsqCode, dsqName: r.dsqName, dsqNameEn: r.dsqNameEn,
        eventId: r.eventId, agegroupId: r.agegroupId, ageMin: r.ageMin, ageMax: r.ageMax,
        athleteId: r.relayId, lastName: teamName, firstName: '',
        birthYear: 0, clubName: r.clubName ?? '', swimtime: r.swimtime,
        status: r.resultstatus === RS_DSQ ? 'DSQ' : r.resultstatus === RS_EXH ? 'EXH' : undefined,
        relayLegs,
        brokenRecords: brokenMap.get(r.relayId),
      })
    }
  }

  const eventIds = new Set([...events.keys(), ...unrankedByEvent.keys()])
  return [...eventIds].map(eventId => ({
    eventId,
    ageGroups: [...(events.get(eventId)?.values() ?? [])],
    // EXH before DSQ (stable: age group, then time, as queried)
    unranked: [...(unrankedByEvent.get(eventId) ?? [])].sort((a, b) => (a.status === 'EXH' ? 0 : 1) - (b.status === 'EXH' ? 0 : 1)),
  }))
}

// ── Query: point standings report ─────────────────────────────────────────────

export interface PointStandingsClub {
  clubName: string
  clubCode: string
  totalPoints: number
  categories: Array<{
    categoryName: string
    points: number
  }>
}

export interface PointStandingsGroup {
  label: string
  clubs: Array<{
    clubName: string
    clubCode: string
    points: number
  }>
}

type ClubPointsMap = Map<string, { clubName: string; clubCode: string; totalPoints: number; catPoints: Map<string, number> }>

/**
 * Rank one event/age group's results (already sorted best first; equal times
 * share a place) and add each place's points from `pointsScale` to its club,
 * in total and under `category`. Clubs are keyed by code, else name.
 */
function awardPlacePoints(
  results: Array<{ swimtime: number; clubname: string; clubcode: string }>,
  pointsScale: number[],
  category: string,
  clubPoints: ClubPointsMap,
  placeOffset = 0,
): void {
  let place = placeOffset
  let lastTime: number | null = null

  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.swimtime !== lastTime) {
      place = placeOffset + i + 1
      lastTime = r.swimtime
    }

    const pts = (place - 1 < pointsScale.length) ? pointsScale[place - 1] : 0
    if (pts <= 0) continue

    const key = r.clubcode || r.clubname
    if (!clubPoints.has(key)) {
      clubPoints.set(key, { clubName: r.clubname, clubCode: r.clubcode, totalPoints: 0, catPoints: new Map() })
    }
    const club = clubPoints.get(key)!
    club.totalPoints += pts
    club.catPoints.set(category, (club.catPoints.get(category) ?? 0) + pts)
  }
}

export function getPointStandings(selectedEventIds: number[], injectedDb?: ReturnType<typeof getLocalDb>): {
  clubs: PointStandingsClub[]
  categories: string[]
  groups: PointStandingsGroup[]
} {
  if (selectedEventIds.length === 0) return { clubs: [], categories: [], groups: [] }
  const db = injectedDb ?? getLocalDb()

  // Ensure combined event definitions are up-to-date before querying
  regenerateCombinedEvents(db)
  regeneratePointScores(db)
  const psConfig = loadPointScoresConfig()
  const psFilter = psConfig.splashPointScore?.filter
  const placePoints = psConfig.splashPointScore?.placePoints ?? []
  const ceConfig = loadCombinedEventsConfig()
  const relayPointsScale = placePoints.length > 0
    ? [...placePoints].sort((a, b) => a.position - b.position).map(pp => pp.relay ?? pp.individual)
    : (ceConfig.categories[0]?.pointsForPlaces.split(',').map(Number) ?? [])
  const categoryAgeRange = new Map<string, { ageMin: number; ageMax: number }>(
    ceConfig.categories.map(c => [c.name, { ageMin: c.ageMin, ageMax: c.ageMax }])
  )

  // Use the same combined events logic to compute points per club
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'COMBINEDEVENTS'`).get() as { data: string } | undefined
  if (!row || !row.data) return { clubs: [], categories: [], groups: [] }

  const xml = row.data
  const categoryNames: string[] = []
  const clubPoints: ClubPointsMap = new Map()

  const ceRegex = /<COMBINEDEVENT\s([^>]*?)(?:\/>|>([\s\S]*?)<\/COMBINEDEVENT>)/g
  let ceMatch: RegExpExecArray | null

  while ((ceMatch = ceRegex.exec(xml)) !== null) {
    const attrs = ceMatch[1]
    const body = ceMatch[2] ?? ''

    const nameMatch = attrs.match(/name="([^"]*)"/)
    const pointsMatch = attrs.match(/pointsforplaces="([^"]*)"/)

    if (!nameMatch || !pointsMatch) continue

    const categoryName = nameMatch[1]
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    const pointsScale = pointsMatch[1].split(',').map(Number)

    // Extract (eventid, agegroupid) pairs from child EVENT elements
    const events: Array<{ eventId: number; agegroupId: number }> = []
    const evRegex = /eventid="(\d+)"\s+agegroupid="(\d+)"/g
    let evMatch: RegExpExecArray | null
    while ((evMatch = evRegex.exec(body)) !== null) {
      events.push({ eventId: Number(evMatch[1]), agegroupId: Number(evMatch[2]) })
    }

    const filteredEvents = events.filter(ev => selectedEventIds.includes(ev.eventId))
    if (filteredEvents.length === 0) continue

    categoryNames.push(categoryName)

    // For each event's specific age group, compute places and award points to clubs.
    // An event can host multiple age groups under the same swimeventid, so results
    // must be scoped to the age group matching this category, not the whole event.
    for (const { eventId: prelimEventId, agegroupId: prelimAgegroupId } of filteredEvents) {
      // If this event has been split into a Prelim + Final pair, score off the FINAL's
      // results, not the prelim's heat times (see resolveToFinal doc comment).
      // Combined-event categories are individual-only (queryEventsWithAgeGroups filters
      // out relay events), so these are always swimresult rows, never relay ones.
      const { eventId, agegroupId } = resolveToFinal(db, prelimEventId, prelimAgegroupId)

      const rawResults = db.prepare(
        `SELECT r.swimtime, r.resultstatus, r.qualcode,
                COALESCE(c.name, c.code, '') AS clubname,
                COALESCE(c.code, '') AS clubcode,
                c.nation AS clubnation, c.region AS clubregion
         FROM swimresult r
         JOIN athlete a ON r.athleteid = a.athleteid
         JOIN heat h ON r.heatid = h.heatid
         LEFT JOIN club c ON a.clubid = c.clubid
         WHERE r.swimeventid = ?
           AND r.agegroupid = ?
           AND r.swimtime IS NOT NULL
           AND r.swimtime > 0
           AND (r.resultstatus IS NULL OR r.resultstatus = 0)
           AND h.racestatus = 5
         ORDER BY CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC, r.swimtime ASC`
      ).all(eventId, agegroupId) as Array<{
        swimtime: number; resultstatus: number | null; qualcode: string | null
        clubname: string; clubcode: string
        clubnation: string | null; clubregion: string | null
      }>
      const results = rawResults.filter(r => matchesNationRegionFilter(r.clubnation, r.clubregion, psFilter))

      const qualCodes = [...new Set(rawResults.map(r => r.qualcode).filter((q): q is string => q != null))].sort()
      if (qualCodes.length > 1) {
        const seededRows = db.prepare(
          `SELECT qualcode, COUNT(*) AS c
           FROM swimresult
           WHERE swimeventid = ? AND agegroupid = ? AND heatid IS NOT NULL AND qualcode IS NOT NULL
           GROUP BY qualcode`
        ).all(eventId, agegroupId) as Array<{ qualcode: string; c: number | string }>
        const seededByQual = new Map(seededRows.map(s => [s.qualcode, Number(s.c)]))
        let offset = 0
        for (const q of qualCodes) {
          const groupResults = results.filter(r => r.qualcode === q)
          awardPlacePoints(groupResults, pointsScale, categoryName, clubPoints, offset)
          offset += seededByQual.get(q) ?? groupResults.length
        }
        const ungrouped = results.filter(r => r.qualcode == null)
        if (ungrouped.length > 0) {
          awardPlacePoints(ungrouped, pointsScale, categoryName, clubPoints, offset)
        }
      } else {
        awardPlacePoints(results, pointsScale, categoryName, clubPoints)
      }
    }
  }

  // Club standings also include relay results — confirmed against a real Splash "Classement
  // aux points" report (2026-08, CQS Plage 2026): unlike getCombinedResults' per-athlete
  // "Résultat combiné" (individual-only by design), club-level totals sum both individual
  // and relay placements within the same age bracket. Matched directly from
  // queryRelayEventsWithAgeGroups (not restricted to combined-events-config's 5 narrow
  // individual brackets) so broader relay age groups like 0-14, 11-14, or Open (-1..-1)
  // are scored too, using splashPointScore.placePoints's relay scale.
  const relayEventsWithAgeGroups = queryRelayEventsWithAgeGroups(db)
  for (const ev of relayEventsWithAgeGroups) {
    if (!selectedEventIds.includes(ev.swimeventid)) continue

    const normMin = ev.agemin == null || ev.agemin < 0 ? -1 : ev.agemin
    const normMax = ev.agemax == null || ev.agemax < 0 || ev.agemax >= 99 ? -1 : ev.agemax

    const matchingCat = ceConfig.categories.find(c =>
      !c.isSpecialNoEvents &&
      c.ageMin === normMin &&
      c.ageMax === normMax
    )
    const catName = matchingCat
      ? matchingCat.name
      : `Relais ${normMin === -1 ? 0 : normMin}-${normMax === -1 ? '+' : normMax}`
    if (!categoryAgeRange.has(catName)) {
      categoryAgeRange.set(catName, { ageMin: normMin, ageMax: normMax })
    }
    if (!categoryNames.includes(catName)) categoryNames.push(catName)

    const { eventId, agegroupId } = resolveToFinal(db, ev.swimeventid, ev.agegroupid)

    const rawResults = db.prepare(
      `SELECT r.swimtime, r.resultstatus,
              COALESCE(c.name, c.code, '') AS clubname,
              COALESCE(c.code, '') AS clubcode,
              c.nation AS clubnation, c.region AS clubregion
       FROM relay r
       JOIN heat h ON r.heatid = h.heatid
       LEFT JOIN club c ON r.clubid = c.clubid
       WHERE r.swimeventid = ?
         AND r.agegroupid = ?
         AND r.swimtime IS NOT NULL
         AND r.swimtime > 0
         AND (r.resultstatus IS NULL OR r.resultstatus = 0)
         AND h.racestatus = 5
       ORDER BY CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC, r.swimtime ASC`
    ).all(eventId, agegroupId) as Array<{
      swimtime: number; resultstatus: number | null
      clubname: string; clubcode: string
      clubnation: string | null; clubregion: string | null
    }>
    const results = rawResults.filter(r => matchesNationRegionFilter(r.clubnation, r.clubregion, psFilter))

    awardPlacePoints(results, relayPointsScale, catName, clubPoints)
  }

  // Club standings also include short-distance individual events (e.g. "Lancer de
  // précision", accuracy throw) that queryEventsWithAgeGroups excludes for the
  // individual-only "Résultat combiné" report — see queryShortDistanceIndividualEventsWithAgeGroups'
  // doc comment. Reuses findMatchingEvents (age + gender aware, unlike the relay loop
  // above, since these events are genuinely gendered) and the same swimresult-based
  // results query as the main individual loop, just sourced from this separate,
  // non-distance-filtered event list.
  const shortDistanceEventsWithAgeGroups = queryShortDistanceIndividualEventsWithAgeGroups(db)
  for (const category of loadCombinedEventsConfig().categories) {
    if (category.isSpecialNoEvents) continue

    const matchingEvents = findMatchingEvents(shortDistanceEventsWithAgeGroups, category)
      .filter(ev => selectedEventIds.includes(ev.eventId))
    if (matchingEvents.length === 0) continue

    if (!categoryNames.includes(category.name)) categoryNames.push(category.name)
    const pointsScale = category.pointsForPlaces.split(',').map(Number)

    for (const { eventId: prelimEventId, agegroupId: prelimAgegroupId } of matchingEvents) {
      const { eventId, agegroupId } = resolveToFinal(db, prelimEventId, prelimAgegroupId)

      const rawResults = db.prepare(
        `SELECT r.swimtime, r.resultstatus,
                COALESCE(c.name, c.code, '') AS clubname,
                COALESCE(c.code, '') AS clubcode,
                c.nation AS clubnation, c.region AS clubregion
         FROM swimresult r
         JOIN athlete a ON r.athleteid = a.athleteid
         JOIN heat h ON r.heatid = h.heatid
         LEFT JOIN club c ON a.clubid = c.clubid
         WHERE r.swimeventid = ?
           AND r.agegroupid = ?
           AND r.swimtime IS NOT NULL
           AND r.swimtime > 0
           AND (r.resultstatus IS NULL OR r.resultstatus = 0)
           AND h.racestatus = 5
         ORDER BY CASE WHEN r.qualcode IS NULL THEN 1 ELSE 0 END, r.qualcode ASC, r.swimtime ASC`
      ).all(eventId, agegroupId) as Array<{
        swimtime: number; resultstatus: number | null
        clubname: string; clubcode: string
        clubnation: string | null; clubregion: string | null
      }>
      const results = rawResults.filter(r => matchesNationRegionFilter(r.clubnation, r.clubregion, psFilter))

      awardPlacePoints(results, pointsScale, category.name, clubPoints)
    }
  }

  // Build sorted result
  const clubs: PointStandingsClub[] = []
  for (const [, data] of clubPoints) {
    clubs.push({
      clubName: data.clubName,
      clubCode: data.clubCode,
      totalPoints: data.totalPoints,
      categories: categoryNames.map(cat => ({
        categoryName: cat,
        points: data.catPoints.get(cat) ?? 0,
      })),
    })
  }

  clubs.sort((a, b) => b.totalPoints - a.totalPoints || a.clubName.localeCompare(b.clubName))

  // Split the flat club/category table into age-bracket sections (mirrors Splash's own
  // "Classement aux points" report: one ranked club list per age bracket, plus an overall
  // "Cat. générale" section). Bracket boundaries come from the same ageGroups config used
  // to build Splash's native POINTSCORE XML, so both reports agree on the same brackets.
  const ageGroupBuckets = psConfig.splashPointScore.ageGroups

  const groups: PointStandingsGroup[] = ageGroupBuckets.map(bucket => {
    const isOverall = bucket.from === -1 && bucket.to === -1
    const label = isOverall
      ? 'Cat. générale'
      : bucket.from === -1
        ? `${bucket.to} ans et moins`
        : bucket.to === -1
          ? `${bucket.from} ans et plus`
          : `${bucket.from} - ${bucket.to} ans`

    const bucketLow = bucket.from === -1 ? -Infinity : bucket.from
    const bucketHigh = bucket.to === -1 ? Infinity : bucket.to
    const bucketCategories = categoryNames.filter(name => {
      const range = categoryAgeRange.get(name)
      if (!range) return false
      const catLow = range.ageMin === -1 ? -Infinity : range.ageMin
      const catHigh = range.ageMax === -1 ? Infinity : range.ageMax
      return catLow >= bucketLow && catHigh <= bucketHigh
    })

    const groupClubs = clubs.map(c => ({
      clubName: c.clubName,
      clubCode: c.clubCode,
      points: c.categories
        .filter(cc => bucketCategories.includes(cc.categoryName))
        .reduce((sum, cc) => sum + cc.points, 0),
    }))
    groupClubs.sort((a, b) => b.points - a.points || a.clubName.localeCompare(b.clubName))

    return { label, clubs: groupClubs }
  }).filter(g => g.clubs.some(c => c.points > 0))

  return { clubs, categories: categoryNames, groups }
}
