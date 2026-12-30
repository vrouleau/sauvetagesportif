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

import { courseFromName, courseToName } from './courses'
import { decodeResultStatus, encodeResultStatus } from './resultStatus'
import { ROUND, roundFromLenex, roundToLenex } from './rounds'
import { readFileSync, writeFileSync } from 'node:fs'
import { inflateRawSync, deflateRawSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { loadGeminiKeys, saveGeminiKeys } from './ocrGemini'
import { setSecret } from './secretStore'
import { generateBeachNumbers } from './beachNumber'
import { parseOleDate, toOleDate, toOleTime, nextId, formatDaytime, parseMeetValues, readMeetValuesRaw, serializeMeetValues, fillHeatAgeGroups, setBeachCourse, UPCATEGORY_BIRTHDATES_KEY } from './db'
import { getSeasonYear, loadAgeGroupRules } from './ageGroupRules'
import { findSwimstyleIssues, type SwimstyleIssues } from './swimstyleRanges'
import { readMeetHeader, readMeetValuesDotfile, meetHeaderXml, meetValuesDotfile } from './lenexMeetFields'

// ── ZIP reader ────────────────────────────────────────────────────────────────

// Reads all local-file entries from a ZIP. Handles store (method 0) and deflate (method 8).
export function readZipEntries(filePath: string): Map<string, Buffer> {
  const buf = readFileSync(filePath)
  if (buf[0] !== 0x50 || buf[1] !== 0x4B || buf[2] !== 0x03 || buf[3] !== 0x04) {
    throw new Error('Not a valid ZIP/LXF file')
  }
  const entries = new Map<string, Buffer>()
  let offset = 0
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break
    const method = buf.readUInt16LE(offset + 8)
    const compressedSize = buf.readUInt32LE(offset + 18)
    const fileNameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + fileNameLen).toString('utf8')
    const dataStart = offset + 30 + fileNameLen + extraLen
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)
    if (method === 0) entries.set(name, Buffer.from(compressed))
    else if (method === 8) entries.set(name, inflateRawSync(compressed))
    offset = dataStart + compressedSize
  }
  return entries
}

// ── Minimal XML tree parser ───────────────────────────────────────────────────

interface XmlElem {
  tag: string
  attrs: Record<string, string>
  children: XmlElem[]
}

function parseXml(xml: string): XmlElem {
  const root: XmlElem = { tag: '__root__', attrs: {}, children: [] }
  const stack: XmlElem[] = [root]

  function decodeXmlEntities(s: string): string {
    return s
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
  }

  function parseAttrs(s: string): Record<string, string> {
    const out: Record<string, string> = {}
    const re = /([\w:.-]+)="([^"]*)"/g
    let m: RegExpExecArray | null
    while ((m = re.exec(s)) !== null) out[m[1]] = decodeXmlEntities(m[2])
    return out
  }

  const tagRe = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>/gs
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(xml)) !== null) {
    const [, closing, tag, attribs, self] = m
    if (tag.startsWith('?') || tag.startsWith('!')) continue
    if (closing) {
      if (stack.length > 1) stack.pop()
    } else {
      const elem: XmlElem = { tag: tag.toUpperCase(), attrs: parseAttrs(attribs), children: [] }
      stack[stack.length - 1].children.push(elem)
      if (!self) stack.push(elem)
    }
  }
  return root.children[0] ?? root
}

function child(elem: XmlElem, tag: string): XmlElem | undefined {
  return elem.children.find(c => c.tag === tag.toUpperCase())
}
function children(elem: XmlElem, tag: string): XmlElem[] {
  return elem.children.filter(c => c.tag === tag.toUpperCase())
}

// ── Encoding helpers ──────────────────────────────────────────────────────────

// LENEX's GENDER enum is ALL|M|F|MIXED. Our own exports historically wrote "X" for
// Mixed (non-conformant — see decodeGender below); "X" is still accepted here so
// files we've already exported keep importing correctly.
function encodeGender(g: string | undefined): number {
  const v = (g ?? '').toUpperCase()
  if (v === 'ALL') return 0
  if (v === 'M') return 1
  if (v === 'F') return 2
  return 3 // MIXED, legacy "X", or unrecognized/blank
}

function encodeStroke(s: string | undefined): number {
  switch ((s ?? '').toUpperCase()) {
    case 'FREE': return 1; case 'BACK': return 2; case 'BREAST': return 3
    case 'FLY': return 4; case 'MEDLEY': return 5; case 'RELAY': return 6
    // Our meet templates (config/template_pool.lxf, template_beach.lxf) never set a <SWIMSTYLE
    // stroke="..."> attribute — every event we ever import is a custom lifesaving discipline, not
    // a FINA-catalog stroke. Real Splash's own LXF importer represents exactly this case with
    // STROKE=0 (never a real stroke code) — confirmed by decoding a genuine Splash-native export
    // of this same LXF. Previously defaulted to 1 (FREE),
    // which falsely claimed every custom style was Freestyle — a (stroke=1, technique=null)
    // combination Splash's own data never produces, and the leading suspect for a Results-module
    // access violation opening any heat in a restored .smb.
    default: return 0
  }
}

// swimevent.round stores Splash's own codes (rounds.ts)
const encodeRound = roundFromLenex

/**
 * ENTRY > MEETINFO — where an entry time was achieved (LENEX: qualificationtime, course,
 * date, city, name, nation). Stored in the qt* columns Splash itself fills from the same
 * element; seeding's qualification-period filter (QUALIFROM/QUALITO) reads qtdate.
 * All null when the ENTRY has no MEETINFO.
 */
function readMeetInfo(entry: XmlElem): (number | string | null)[] {
  const mi = child(entry, 'MEETINFO')?.attrs ?? {}
  const date = /^\d{4}-\d{2}-\d{2}/.test(mi.date ?? '') ? mi.date!.slice(0, 10) : null
  return [
    lenexTimeToMs(mi.qualificationtime),
    mi.course ? encodeCourse(mi.course) : null,
    date,
    mi.city || null,
    mi.name || null,
    mi.nation || null,
  ]
}

// Course codes: Splash's own (courses.ts) — 1 LCM, 2 SCM, 3 SCY
const encodeCourse = (c: string | undefined): number | null => courseFromName(c)

/**
 * Meet editor fields of an imported MEET → MEETVALUES (+ the bsglobal keys
 * meet-app also keeps for some of them).
 *
 * Which LENEX attribute/element carries each field is config/lenex-meet-fields.json
 * (shared with team-app, the places Splash itself uses: MEET attributes, POOL,
 * FACILITY, QUALIFY, CONTACT, FEES); `dotfileMeetValues` is the hidden
 * `.meetvalues` entry with the Meet Manager settings LENEX can't carry
 * (seeding, heats…). Lanes fall back to the first SESSION that has them.
 *
 * A structure import (or a first import into an empty meet) takes every field
 * the file carries. An entries import into an existing meet only fills the
 * fields that are still empty, so a value edited locally after the structure
 * upload is kept — it used to skip them all, so a meet created here with
 * "Create Pool/Beach" (MEETVALUES = AGEDATE only) never got them (#110).
 * AGEDATE is handled by the caller (LENEX <AGEDATE>).
 */
// MEETVALUES keys meet-app also keeps in their own bsglobal key (exports and
// the title bar read those first — see setMeetValues in db.ts)
const MEETVALUE_BSGLOBAL: Record<string, string> = {
  NAME: 'MeetName', CITY: 'MeetCity', NATION: 'MeetNation', COURSE: 'MeetCourse',
  ORGANIZER: 'MeetOrganizer', ORGANIZERURL: 'MeetOrganizerUrl',
  LANEMIN: 'PoolLaneMin', LANEMAX: 'PoolLaneMax',
}

function applyMeetLevelFields(
  db: Database.Database, meet: XmlElem, fillOnlyEmpty: boolean,
  dotfileMeetValues: Record<string, string> = {},
): void {
  const getG = db.prepare(`SELECT data FROM bsglobal WHERE name=?`)
  const setG = db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  )
  const g = (name: string): string => ((getG.get(name) as { data: string | null } | undefined)?.data ?? '').trim()

  // MEETVALUES as raw KEY → "TYPE;value" (order kept)
  const mv = readMeetValuesRaw(db)
  const valueOf = (typed: string | undefined): string => {
    const raw = typed ?? ''
    const semi = raw.indexOf(';')
    return (semi >= 0 ? raw.slice(semi + 1) : raw).trim()
  }

  const incoming: Record<string, string> = { ...dotfileMeetValues, ...readMeetHeader(meet) }
  delete incoming['AGEDATE']
  if (!incoming['LANEMIN'] || !incoming['LANEMAX']) {
    const s = children(child(meet, 'SESSIONS') ?? meet, 'SESSION')
      .find(x => /^\d+$/.test(x.attrs.lanemin ?? '') && /^\d+$/.test(x.attrs.lanemax ?? ''))
    if (s) { incoming['LANEMIN'] = `I;${s.attrs.lanemin}`; incoming['LANEMAX'] = `I;${s.attrs.lanemax}` }
  }

  let mvChanged = false
  for (const [key, typed] of Object.entries(incoming)) {
    const value = valueOf(typed)
    if (!value) continue
    const gKey = MEETVALUE_BSGLOBAL[key]
    // "Empty" = neither the bsglobal key nor the MEETVALUES key holds a value
    // (meet-app's own readers use either, e.g. exports read MeetCourse || COURSE).
    const current = (gKey ? g(gKey) : '') || valueOf(mv[key])
    if (fillOnlyEmpty && current) continue
    if (gKey) setG.run(gKey, value)
    mv[key] = typed
    mvChanged = true
  }
  if (mvChanged) setG.run('MEETVALUES', serializeMeetValues(mv))
}

function encodeHeatStatus(s: string | undefined): number {
  switch ((s ?? '').toUpperCase()) {
    case 'SEEDED': case 'UNOFF': return 2  // Splash's seeded code (HEAT_SEEDED, db.ts)
    case 'OFFICIAL': return 5  // validated: the only status results reports count
    default: return 0
  }
}

// LENEX time format: "HH:MM:SS.cc" → integer milliseconds
function lenexTimeToMs(t: string | undefined): number | null {
  if (!t) return null
  const parts = t.split(':')
  if (parts.length !== 3) return null
  const hh = parseInt(parts[0], 10)
  const mm = parseInt(parts[1], 10)
  const [ssStr, ccStr = '00'] = parts[2].split('.')
  const ss = parseInt(ssStr, 10)
  const cc = parseInt(ccStr.padEnd(2, '0').slice(0, 2), 10)
  if (isNaN(hh) || isNaN(mm) || isNaN(ss)) return null
  const ms = hh * 3600000 + mm * 60000 + ss * 1000 + cc * 10
  return ms === 0 ? null : ms
}

// ── Import summary ────────────────────────────────────────────────────────────

export interface ImportSummary {
  sessions: number
  events: number
  ageGroups: number
  heats: number
  clubs: number
  athletes: number
  results: number
  errors: string[]
  geminiKeysImported?: boolean
  /** AGEGROUPs dropped because their event already had one with the same ages */
  ageGroupsMerged?: number
}

// ── Swimstyle id pre-check ──────────────────────────────────────────────────────

/** Scans an LXF's EVENT/SWIMSTYLE ids against the known 5xx/6xx series
 *  (config/swimstyle-ranges.json) without touching any database. The
 *  file:import-lenex handler runs this BEFORE it wipes the meet, so a refused
 *  file never leaves an empty database behind. Pause/break placeholders
 *  (code="ID0") are skipped, same as importLenex. */
export function checkLenexSwimstylesXml(xml: string): SwimstyleIssues {
  const styles: Array<{ id: number; name: string }> = []
  const walk = (e: XmlElem): void => {
    if (e.tag === 'EVENT') {
      const sa = child(e, 'SWIMSTYLE')?.attrs
      if (sa && sa.code !== 'ID0') {
        styles.push({ id: parseInt(sa.swimstyleid ?? '0', 10) || 0, name: sa.name ?? '' })
      }
    }
    e.children.forEach(walk)
  }
  walk(parseXml(xml))
  return findSwimstyleIssues(styles)
}

export function checkLenexSwimstyles(filePath: string): SwimstyleIssues {
  const entries = readZipEntries(filePath)
  const lefName = [...entries.keys()].find(n => n.endsWith('.lef'))
  if (!lefName) throw new Error('No .lef entry found in LXF file')
  return checkLenexSwimstylesXml(entries.get(lefName)!.toString('utf8'))
}

// ── Main import function (now uses local SQLite) ──────────────────────────────

export function importLenex(filePath: string, db: Database.Database): ImportSummary {
  const summary: ImportSummary = {
    sessions: 0, events: 0, ageGroups: 0,
    heats: 0, clubs: 0, athletes: 0, results: 0, errors: [],
  }

  // Single shared local id counter for every id minted anywhere in this import (session, club,
  // athlete, swimresult, relay). nextId() (db.ts) is a genuinely global counter now — same value
  // regardless of which table/pkCol is passed, since it's a single-table-scanning-all-tables MAX
  // in SQLite mode, or a single Postgres sequence in PG mode — so caching one starting value per
  // import and incrementing it locally (instead of re-querying nextId() for every single row) is
  // safe and avoids one full-table-scan query per row on a large entries import. If nextId()'s
  // semantics ever change back to being scoped per table, this must go back to calling nextId()
  // fresh every time, same as it did before this optimization.
  let localNextId: number | null = null
  function mintId(): number {
    if (localNextId === null) localNextId = nextId('swimevent', 'swimeventid', db)
    return localNextId++
  }

  // An AGEGROUP repeating an earlier one's ages on the same event is not created:
  // Splash places swims by age, so twin brackets list every athlete in both and its
  // reports print them twice. Its id maps to the kept one for ENTRY/RESULT/RELAY.
  const agTwinOf = new Map<number, number>()
  const agRef = (id: number | null): number | null => (id ? agTwinOf.get(id) ?? id : null)

  const entries = readZipEntries(filePath)

  // Find the .lef XML entry (first entry whose name ends with .lef)
  const lefName = [...entries.keys()].find(n => n.endsWith('.lef'))
  if (!lefName) throw new Error('No .lef entry found in LXF file')
  const xml = entries.get(lefName)!.toString('utf8')

  // Extract Gemini keys if embedded by team-app export
  const keysEntry = entries.get('.keys')
  if (keysEntry) {
    try {
      const keys = JSON.parse(keysEntry.toString('utf8')) as Record<string, string>
      const freeKey = keys['gemini_free'] ?? ''
      const paidKey = keys['gemini_paid'] ?? ''
      if (freeKey || paidKey) {
        // Preserve an existing local paid/free key when the imported .keys omits it
        // (e.g. non-admin organizer .lxf exports omit gemini_paid).
        const existing = loadGeminiKeys()
        saveGeminiKeys(freeKey || existing.freeKey, paidKey || existing.paidKey)
        summary.geminiKeysImported = true
      }
      // Live push config. team-app only includes it while live mode is on
      // (export.py), so a .keys without a secret means "live is off": drop any
      // stale config, or LivePush keeps pushing with a dead secret (409/401).
      const liveSecret = keys['live_push_secret'] ?? ''
      const liveUrl = keys['live_url'] ?? ''
      if (liveSecret) {
        setSecret('LIVE_PUSH_SECRET', liveSecret)
        if (liveUrl) {
          db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`).run('LIVE_URL', liveUrl)
        }
      } else {
        setSecret('LIVE_PUSH_SECRET', '')
        db.prepare(`DELETE FROM bsglobal WHERE name IN ('LIVE_PUSH_SECRET', 'LIVE_URL', 'LIVE_ENABLED')`).run()
      }
    } catch {
      summary.errors.push('Warning: .keys entry present but could not be parsed')
    }
  }

  const lenex = parseXml(xml)
  const meet = child(child(lenex, 'MEETS')!, 'MEET')
  if (!meet) throw new Error('No MEET element found in LENEX file')

  // Detect entries-only import (existing meet structure + incoming CLUBS) so we don't
  // clobber meet-level metadata (name/city/etc.) and session names that were customized
  // locally in meet-app after the initial meet-structure upload.
  const existingEventCount = (db.prepare(`SELECT COUNT(*) AS c FROM swimevent`).get() as { c: number }).c
  const clubsElemCheck = child(meet, 'CLUBS')
  const hasClubs = clubsElemCheck ? children(clubsElemCheck, 'CLUB').length > 0 : false
  const skipEventStructure = existingEventCount > 0 && hasClubs

  // Store MEET-level attributes in individual bsglobal keys (canonical source)
  // and in the MEETVALUES blob (what the meet editor reads; Splash SMB round-trip).
  const bsglobalStmt = db.prepare(
    `INSERT INTO bsglobal (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data`
  )
  // `.meetvalues` dotfile: the Meet Manager settings LENEX can't carry (see applyMeetLevelFields)
  let dotfileMeetValues = readMeetValuesDotfile(entries.get('.meetvalues')?.toString('utf8'))
  if (dotfileMeetValues === null) {
    summary.errors.push('Warning: .meetvalues entry present but could not be parsed')
    dotfileMeetValues = {}
  }
  applyMeetLevelFields(db, meet, skipEventStructure, dotfileMeetValues)

  // `.upcategory` dotfile (team-app entries export, #150): up-categorized athletes whose
  // birth year was shifted so Splash keeps them in the chosen category, keyed by the LXF
  // athleteid (= our athlete.externalid). Kept as-is in bsglobal so the athlete panel can
  // flag the shifted date; travels in the .smb with the rest of bsglobal. Absent entry
  // (not a team-app entries export): leave any earlier list alone.
  const upCategoryRaw = entries.get('.upcategory')?.toString('utf8')
  if (upCategoryRaw != null) {
    try {
      const parsed = JSON.parse(upCategoryRaw)
      if (parsed && typeof parsed === 'object') bsglobalStmt.run(UPCATEGORY_BIRTHDATES_KEY, JSON.stringify(parsed))
    } catch {
      summary.errors.push('Warning: .upcategory entry present but could not be parsed')
    }
  }

  // AGEDATE — synced regardless of skipEventStructure: it's a meet-level
  // date, not part of the event/session structure that flag protects, and
  // team-app is the canonical upstream source for it at every LXF stage
  // (meet, entries, and results exports all write it — see team-app's
  // export.py). This was missing entirely: importLenex never read the
  // <AGEDATE> element at all, so an imported team-app meet silently fell
  // back to today's calendar year for season resolution (getSeasonYear)
  // and left the shared UI's "Date pour calcul de l'âge" field blank
  // (getMeetValues() only reads the MEETVALUES blob, which this also
  // populates alongside the standalone bsglobal.AGEDATE row that
  // getSeasonYear actually reads).
  const ageDateElem = child(meet, 'AGEDATE')
  const ageDateValue = ageDateElem?.attrs.value
  if (ageDateValue && /^\d{4}-\d{2}-\d{2}$/.test(ageDateValue)) {
    const digits = ageDateValue.replace(/-/g, '')
    bsglobalStmt.run('AGEDATE', `D;${digits}000000000`)
    const mv = readMeetValuesRaw(db)
    mv['AGEDATE'] = `D;${digits}000000000`
    bsglobalStmt.run('MEETVALUES', serializeMeetValues(mv))
  }

  // Pool info from POOL element (lanemin/lanemax: see applyMeetLevelFields)
  const pool = child(meet, 'POOL')
  if (pool) {
    if (pool.attrs.name) bsglobalStmt.run('PoolName', pool.attrs.name)
    if (pool.attrs.lanes) bsglobalStmt.run('PoolLanes', pool.attrs.lanes)
  }
  // Facility/venue from FACILITY
  const facility = child(meet, 'FACILITY')
  if (facility) {
    if (facility.attrs.name) bsglobalStmt.run('PoolName', facility.attrs.name)
    if (facility.attrs.street) bsglobalStmt.run('PoolStreet', facility.attrs.street)
    if (facility.attrs.city) bsglobalStmt.run('PoolCity', facility.attrs.city)
    if (facility.attrs.state) bsglobalStmt.run('PoolState', facility.attrs.state)
    if (facility.attrs.zip) bsglobalStmt.run('PoolZip', facility.attrs.zip)
  }
  // Contact from CONTACT
  const contact = child(meet, 'CONTACT')
  if (contact) {
    if (contact.attrs.name) bsglobalStmt.run('ContactName', contact.attrs.name)
    if (contact.attrs.street) bsglobalStmt.run('ContactStreet', contact.attrs.street)
    if (contact.attrs.street2) bsglobalStmt.run('ContactStreet2', contact.attrs.street2)
    if (contact.attrs.city) bsglobalStmt.run('ContactCity', contact.attrs.city)
    if (contact.attrs.zip) bsglobalStmt.run('ContactZip', contact.attrs.zip)
    if (contact.attrs.phone) bsglobalStmt.run('ContactPhone', contact.attrs.phone)
    if (contact.attrs.fax) bsglobalStmt.run('ContactFax', contact.attrs.fax)
    if (contact.attrs.email) bsglobalStmt.run('ContactEmail', contact.attrs.email)
    if (contact.attrs.internet) bsglobalStmt.run('ContactInternet', contact.attrs.internet)
  }

  // Prepared statements
  const stmts = {
    findSession: db.prepare(`SELECT swimsessionid FROM swimsession WHERE sessionnumber=?`),
    updateSession: db.prepare(
      `UPDATE swimsession SET name=?,
         startdate=COALESCE(?, startdate), course=?,
         lanemin=COALESCE(?, lanemin), lanemax=COALESCE(?, lanemax)
       WHERE swimsessionid=?`),
    insertSession: db.prepare(
      `INSERT INTO swimsession (swimsessionid, sessionnumber, name, startdate, course, following, poolglobal, roundtotenths, lanemin, lanemax)
       VALUES (?,?,?,?,?,'F','F','F',?,?)`),
    upsertStyle: db.prepare(
      `INSERT INTO swimstyle (swimstyleid, distance, relaycount, stroke, name, technique, code, uniqueid)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(swimstyleid) DO UPDATE SET distance=excluded.distance, relaycount=excluded.relaycount, stroke=excluded.stroke, name=excluded.name, technique=excluded.technique, code=excluded.code, uniqueid=excluded.uniqueid`),
    upsertEvent: db.prepare(
      `INSERT INTO swimevent
         (swimeventid, swimsessionid, eventnumber, gender, round, swimstyleid, sortcode,
          internalevent, splashmecanedit, masters, pfineignore, seedbonuslast,
          seedexhlast, seedlateentrylast, seedingglobal, twoperlane, combineagegroups, roundname, comment, preveventid,
          daytime, duration)
       VALUES (?,?,?,?,?,?,?,?,'F',?,'F','F','F','F','F','F','F',?,?,?,?,?)
       ON CONFLICT(swimeventid) DO UPDATE SET
         swimsessionid=excluded.swimsessionid, eventnumber=excluded.eventnumber,
         gender=excluded.gender, round=excluded.round, swimstyleid=excluded.swimstyleid,
         sortcode=excluded.sortcode, internalevent=excluded.internalevent,
         masters=excluded.masters, preveventid=excluded.preveventid,
         daytime=excluded.daytime, duration=excluded.duration,
         roundname=CASE WHEN excluded.roundname!='' THEN excluded.roundname ELSE swimevent.roundname END,
         comment=CASE WHEN excluded.comment!='' THEN excluded.comment ELSE swimevent.comment END`),
    upsertAgeGroup: db.prepare(
      `INSERT INTO agegroup
         (agegroupid, swimeventid, name, agemin, agemax, gender, heatcount, sortcode,
          useformedals, useforscoring, allofficial, agebytotal, forceprelim, seedwithtsonly)
       VALUES (?,?,?,?,?,?,1,?,'T','T','T','F','F','F')
       ON CONFLICT(agegroupid) DO UPDATE SET
         swimeventid=excluded.swimeventid, agemin=excluded.agemin,
         agemax=excluded.agemax, gender=excluded.gender, sortcode=excluded.sortcode`),
    upsertHeat: db.prepare(
      `INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode)
       VALUES (?,?,?,?,?)
       ON CONFLICT(heatid) DO UPDATE SET
         swimeventid=excluded.swimeventid, heatnumber=excluded.heatnumber,
         racestatus=excluded.racestatus, sortcode=excluded.sortcode`),
    upsertClub: db.prepare(
      `INSERT INTO club (clubid, code, name, nation, region, externalid) VALUES (?,?,?,?,?,?)
       ON CONFLICT(clubid) DO UPDATE SET code=excluded.code, name=excluded.name, nation=excluded.nation, region=excluded.region, externalid=excluded.externalid`),
    upsertAthlete: db.prepare(
      `INSERT INTO athlete (athleteid, firstname, lastname, birthdate, gender, nation, license, clubid, externalid)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(athleteid) DO UPDATE SET
         firstname=excluded.firstname, lastname=excluded.lastname, birthdate=excluded.birthdate,
         gender=excluded.gender, nation=excluded.nation, license=excluded.license, clubid=excluded.clubid,
         externalid=excluded.externalid`),
    upsertResult: db.prepare(
      `INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, lane, entrytime, entrycourse, swimtime, resultstatus, reactiontime, usetimetype)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0)
       ON CONFLICT(swimresultid) DO UPDATE SET
         athleteid=excluded.athleteid, swimeventid=excluded.swimeventid,
         agegroupid=excluded.agegroupid,
         heatid=excluded.heatid, lane=excluded.lane, entrytime=excluded.entrytime,
         entrycourse=excluded.entrycourse, swimtime=excluded.swimtime,
         resultstatus=excluded.resultstatus, reactiontime=excluded.reactiontime`),
    setResultQt: db.prepare(
      `UPDATE swimresult SET qttime=?, qtcourse=?, qtdate=?, qtcity=?, qtname=?, qtnation=? WHERE swimresultid=?`),
    setRelayQt: db.prepare(
      `UPDATE relay SET qttime=?, qtcourse=?, qtdate=?, qtcity=?, qtname=?, qtnation=? WHERE relayid=?`),
    // An athlete belongs to at most one age-bracket division of a given event style
    // at a time. If an earlier ENTRIES import registered them under a different
    // division (e.g. before a late age-category correction in team-app), this clears
    // that now-stale registration so it doesn't linger as an orphan (no heat, no time,
    // no status — never touched) that's invisible everywhere heats/results are shown
    // but still counted as a registration. Never touches a row that has any real
    // heat/lane/time/result-status data (an HC flag, resultstatus=4, comes from the
    // registration itself, not from a result).
    clearStaleCategoryEntries: db.prepare(`
      DELETE FROM swimresult
      WHERE athleteid = ?
        AND swimeventid != ?
        AND heatid IS NULL AND lane IS NULL AND swimtime IS NULL
        AND (resultstatus IS NULL OR resultstatus = 4)
        AND swimeventid IN (
          SELECT swimeventid FROM swimevent
          WHERE swimstyleid = (SELECT swimstyleid FROM swimevent WHERE swimeventid = ?)
        )
    `),
  }

  // ── Full swimstyle catalog (team-app `.swimstyles` dotfile) ──────────────
  // LENEX only carries a SWIMSTYLE inside an EVENT, so styles no event uses would
  // be missing — and a last-minute event couldn't pick them. team-app ships its
  // whole catalog (current meet type only) alongside. Loaded before the events so
  // a style an event carries still has the final word. Custom lifesaving styles:
  // stroke 0, technique 0, code "ID{id}" — same as the event path below.
  const stylesEntry = entries.get('.swimstyles')
  if (stylesEntry) {
    try {
      const styles = JSON.parse(stylesEntry.toString('utf8')) as Array<{
        swimstyleid: number; distance?: number; relaycount?: number; name?: string
      }>
      for (const st of styles) {
        const id = Number(st.swimstyleid)
        if (!Number.isInteger(id) || id <= 0) continue
        stmts.upsertStyle.run(id, st.distance ?? 0, st.relaycount ?? 1, 0, st.name ?? '', 0, `ID${id}`, id)
      }
    } catch (e) {
      summary.errors.push(`Warning: .swimstyles entry could not be loaded: ${e}`)
    }
  }

  // Final A/B heats (<HEAT final="A">): their swims get that letter as qualcode,
  // so a faster Final B time never ranks above a Final A swimmer
  const finalHeats = new Map<number, string>()

  // ── Sessions → swimsession ─────────────────────────────────────────────
  // (skipEventStructure computed above, before the meet-level bsglobal writes)
  const sessionsElem = child(meet, 'SESSIONS')
  for (const sess of children(sessionsElem ?? meet, 'SESSION')) {
    const a = sess.attrs
    const num = parseInt(a.number ?? '0', 10)
    let swimsessionid: number
    try {
      const existing = stmts.findSession.get(num) as { swimsessionid: number } | undefined
      const sessName = (a.name ?? '').slice(0, 100)
      const laneMin = a.lanemin ? parseInt(a.lanemin, 10) : null
      const laneMax = a.lanemax ? parseInt(a.lanemax, 10) : null
      // LENEX SESSION carries the session date in a `date="YYYY-MM-DD"` attribute
      // Keep just the date part so it lands as a clean YYYY-MM-DD in swimsession.startdate
      // (required by Postgres timestamp columns in shared Splash DBs and handled by parseOleDate).
      const startDate = /^\d{4}-\d{2}-\d{2}/.test(a.date ?? '') ? a.date!.slice(0, 10) : null
      // The session's own pool length, else the meet's, else 50 m (it used to
      // always be 50 m, so a 25 m meet's sessions came in as 50 m).
      const sessCourse = encodeCourse(a.course) ?? encodeCourse(meet.attrs.course) ?? 1
      if (existing) {
        swimsessionid = existing.swimsessionid
        if (!skipEventStructure) stmts.updateSession.run(sessName, startDate, sessCourse, laneMin, laneMax, swimsessionid)
      } else {
        if (skipEventStructure) continue  // Don't create new sessions during entries import
        // mintId(), not a table-local MAX+1 — a new session's id must not collide with any
        // other table's id either, same principle as club/athlete/heat/relay/swimresult above.
        swimsessionid = mintId()
        stmts.insertSession.run(swimsessionid, num, sessName, startDate, sessCourse, laneMin, laneMax)
      }
      summary.sessions++
    } catch (e) {
      summary.errors.push(`Session ${num}: ${e}`)
      continue
    }

    // ── Events → swimevent ───────────────────────────────────────────────
    if (skipEventStructure) continue  // Don't overwrite event structure during entries import

    const eventsElem = child(sess, 'EVENTS')
    for (const event of children(eventsElem ?? sess, 'EVENT')) {
      const ea = event.attrs
      const eventId = parseInt(ea.eventid ?? '0', 10)
      if (!eventId) continue

      const style = child(event, 'SWIMSTYLE')
      const sa = style?.attrs ?? {}
      // Splash represents a style-less event (e.g. a pause/break) with SWIMSTYLE
      // code="ID0" and no name/distance — the swimstyleid it assigns is an arbitrary
      // placeholder that may collide with a real style ID, so it must not be persisted.
      const isPlaceholderStyle = sa.code === 'ID0'
      const styleId = isPlaceholderStyle ? 0 : parseInt(sa.swimstyleid ?? '0', 10)
      const distance = parseInt(sa.distance ?? '0', 10)
      const relaycount = parseInt(sa.relaycount ?? '1', 10)
      const strokeCode = encodeStroke(sa.stroke)
      const styleName = sa.name ?? ''
      // strokeCode 0 = not a real FINA-catalog stroke (see encodeStroke) — matches real Splash's
      // own convention for a custom/unrecognized style: TECHNIQUE=0 (not null) and a CODE of
      // "ID{swimstyleid}" (not blank). Both null/blank in our own data is a state Splash's own
      // exports never produce and was the leading suspect for a Results-module crash.
      const techniqueCode = strokeCode === 0 ? 0 : null
      const codeValue = strokeCode === 0 ? `ID${styleId}` : null

      if (styleId) {
        try {
          // Real Splash's own LXF importer treats the incoming swimstyleid as the canonical
          // ID and stores it in its own UNIQUEID column (its internal SWIMSTYLEID PK is a
          // separate auto-increment value) — confirmed against a real Splash-imported .mdb.
          // meet-app doesn't reassign its own PK the way Splash does, so uniqueid=styleId
          // here reproduces the same "canonical ID present" state Splash's own import
          // produces, instead of leaving uniqueid NULL (which .smb export would otherwise
          // carry into Splash verbatim — a state genuine Splash-imported data never has).
          stmts.upsertStyle.run(styleId, distance, relaycount, strokeCode, styleName, techniqueCode, codeValue, styleId)
        } catch (e) {
          summary.errors.push(`Swimstyle ${styleId}: ${e}`)
        }
      }

      const gender = encodeGender(ea.gender)
      const sortcode = parseInt(ea.order ?? ea.number ?? '0', 10)
      const isInternal = (ea.internalevent === 'T' || isPlaceholderStyle) ? 'T' : 'F'
      // A break/pause is Splash round 11 (createBreak does the same)
      const round = isInternal === 'T' ? ROUND.BREAK : encodeRound(ea.round)
      const isMasters = ea.type === 'MASTERS' ? 'T' : 'F'
      const evName = ea.name ?? styleName
      const evComment = isInternal === 'T' ? evName : ''
      // preveventid links a FIN/SEM round back to its PRE round's eventid (Splash's own
      // convention, -1 = no previous round) — without it, real Splash crashes when opening
      // a final whose link never got reconstructed on import.
      const prevEventId = ea.preveventid ? parseInt(ea.preveventid, 10) : -1
      const evDaytime = parseLenexDaytimeToStore(ea.daytime)
      const evDuration = parseLenexDaytimeToStore(ea.duration)
      try {
        stmts.upsertEvent.run(
          eventId, swimsessionid, parseInt(ea.number ?? '0', 10),
          gender, round, styleId || null, sortcode, isInternal, isMasters, evName, evComment, prevEventId,
          evDaytime, evDuration
        )
        summary.events++
      } catch (e) {
        summary.errors.push(`Event ${eventId}: ${e}`)
      }

      // Age groups
      const agElem = child(event, 'AGEGROUPS')
      let agIdx = 0
      const agByRange = new Map<string, number>()
      for (const ag of children(agElem ?? event, 'AGEGROUP')) {
        const aa = ag.attrs
        const agId = parseInt(aa.agegroupid ?? '0', 10)
        if (!agId) continue
        const agemax = parseInt(aa.agemax ?? '-1', 10)
        const range = `${parseInt(aa.agemin ?? '0', 10)}:${agemax < 0 || agemax >= 99 ? -1 : agemax}`
        const kept = agByRange.get(range)
        if (kept !== undefined) {
          agTwinOf.set(agId, kept)
          summary.ageGroupsMerged = (summary.ageGroupsMerged ?? 0) + 1
          continue
        }
        agByRange.set(range, agId)
        const finalSeedType = aa.finalseedtype ? parseInt(aa.finalseedtype, 10) : null
        try {
          stmts.upsertAgeGroup.run(
            agId, eventId, aa.name ?? '', parseInt(aa.agemin ?? '0', 10),
            agemax < 0 ? -1 : agemax, gender, agIdx  // -1 = Open, Splash's own value
          )
          // Store finalseedtype if present in LENEX
          if (finalSeedType != null) {
            db.prepare(`UPDATE agegroup SET finalseedtype=? WHERE agegroupid=?`).run(finalSeedType, agId)
          }
          // Custom attribute (team-app sets Finals to 2 heats = Final A + B); absent -> keep default 1
          const heatCount = aa.heatcount ? parseInt(aa.heatcount, 10) : 0
          if (heatCount > 0) {
            db.prepare(`UPDATE agegroup SET heatcount=? WHERE agegroupid=?`).run(heatCount, agId)
          }
          summary.ageGroups++
          agIdx++
        } catch (e) {
          summary.errors.push(`AgeGroup ${agId}: ${e}`)
        }
      }

      // Heats
      const heatsElem = child(event, 'HEATS')
      for (const heat of children(heatsElem ?? event, 'HEAT')) {
        const ha = heat.attrs
        const heatId = parseInt(ha.heatid ?? '0', 10)
        if (!heatId) continue
        try {
          stmts.upsertHeat.run(
            heatId, eventId,
            parseInt(ha.number ?? '0', 10),
            encodeHeatStatus(ha.status),
            parseInt(ha.order ?? ha.number ?? '0', 10)
          )
          const finalCode = (ha.final ?? '').toUpperCase() || null
          db.prepare(`UPDATE heat SET agegroupid=?, finalcode=? WHERE heatid=?`)
            .run(agRef(parseInt(ha.agegroupid ?? '0', 10) || null), finalCode, heatId)
          if (finalCode) finalHeats.set(heatId, finalCode)
          summary.heats++
        } catch (e) {
          summary.errors.push(`Heat ${heatId}: ${e}`)
        }
      }
    }
  }

  // ── Prelim/Final scoring cascade ───────────────────────────────────────────────
  // Real Splash's own "Convert to Final" (and, confirmed against a real Splash-native
  // .mdb, its own LXF importer too) stops counting the prelim's age group(s) for
  // medals/scoring once a final exists for it — the final's placement is what counts.
  // upsertAgeGroup above always writes 'T'/'T', so an incoming file that already
  // encodes a PRE/FIN split (preveventid set) needs this applied as a post-pass once
  // every event/agegroup in the file has been inserted — mirrors updateEvent's
  // equivalent cascade in db.ts (used by handleConvertToFinal).
  {
    const finalLinks = db.prepare(
      `SELECT preveventid FROM swimevent WHERE preveventid IS NOT NULL AND preveventid > 0`
    ).all() as Array<{ preveventid: number }>
    const flipPrelim = db.prepare(`UPDATE agegroup SET useformedals='F', useforscoring='F' WHERE swimeventid=?`)
    for (const link of finalLinks) flipPrelim.run(link.preveventid)
  }

  // ── RANKINGS → result age group ──────────────────────────────────────────
  // Splash puts no agegroupid on <RESULT>: a result's age group is the AGEGROUP
  // whose RANKINGS list its resultid. Without it no report places the result.
  const rankedAgeGroup = new Map<number, number>()
  for (const sess of children(sessionsElem ?? meet, 'SESSION')) {
    for (const event of children(child(sess, 'EVENTS') ?? sess, 'EVENT')) {
      for (const ag of children(child(event, 'AGEGROUPS') ?? event, 'AGEGROUP')) {
        const agId = agRef(parseInt(ag.attrs.agegroupid ?? '0', 10) || null)
        if (!agId) continue
        for (const ranking of children(child(ag, 'RANKINGS') ?? ag, 'RANKING')) {
          const rankedId = parseInt(ranking.attrs.resultid ?? '0', 10)
          if (rankedId && !rankedAgeGroup.has(rankedId)) rankedAgeGroup.set(rankedId, agId)
        }
      }
    }
  }
  const resultAgeGroup = (attrs: Record<string, string>): number | null =>
    agRef(parseInt(attrs.agegroupid ?? '0', 10) || null)
      ?? rankedAgeGroup.get(parseInt(attrs.resultid ?? '0', 10)) ?? null

  // ── Auto-detect meet type from swim style IDs ─────────────────────────────────
  // If no MEET_TYPE is already set, infer from imported styles: IDs >= 600 are beach events
  {
    const existingType = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    if (!existingType) {
      const beachStyle = db.prepare(`SELECT 1 FROM swimstyle WHERE swimstyleid >= 600 LIMIT 1`).get()
      const detectedType = beachStyle ? 'BEACH' : 'POOL'
      bsglobalStmt.run('MEET_TYPE', detectedType)
    }
  }

  // ── Clubs → club; Athletes → athlete; Entries/Results → swimresult ────────────
  //
  // clubid/athleteid attributes in the incoming LXF are an EXTERNAL system's own primary key
  // (team-app's clubsid/membersid, or occasionally a genuine Splash-native export's own internal
  // id) — never adopted directly as our own primary key. Two independently-numbered systems can
  // produce the same literal value (team-app is never flushed and its counters grow forever;
  // meet-app's own event/agegroup ids are usually already fixed in place before any entries
  // import happens) — real Splash itself never preserves an incoming LENEX id as a literal
  // database key either, confirmed by sampling real, populated Splash .mdb files (CLUB/ATHLETE
  // ids there are simply the next values off Splash's own single global counter, not anything
  // reused from wherever the data originally came from). See this package's CLAUDE.md, "Real
  // Splash crash deleting a Final", for the full investigation this design is based on.
  //
  // Reconciled instead via our own `externalid` column: look up an existing local row by the
  // incoming external id first, reuse its id if found (so a returning athlete/club keeps the
  // same local id across repeated imports within one meet — team-app's own results-import does
  // the equivalent thing matching by license/club code, not by any numeric id), mint a fresh
  // collision-safe id via nextId() only the first time a given external id is seen.
  const clubsElem = child(meet, 'CLUBS')
  const findClubByExternalId = db.prepare(`SELECT clubid FROM club WHERE externalid = ?`)
  const findClubByCode = db.prepare(`SELECT clubid FROM club WHERE code = ?`)
  const findAthleteByExternalId = db.prepare(`SELECT athleteid FROM athlete WHERE externalid = ?`)

  for (const club of children(clubsElem ?? meet, 'CLUB')) {
    const ca = club.attrs
    const incomingClubId = (ca.clubid && ca.clubid !== '0') ? ca.clubid : null
    let clubId: number
    if (incomingClubId) {
      const existing = findClubByExternalId.get(incomingClubId) as { clubid: number } | undefined
      // mintId(), not a locally-incremented "starting value" counter (an earlier version of
      // this fix did that and had a real bug: athlete ids minted later in this same loop, via
      // their own separate counter, could push the true global max past a stale cached club
      // counter, so a second new club could collide with an athlete inserted moments earlier —
      // exactly the cross-table id collision this whole change set exists to prevent). mintId()
      // is safe here because it's the one shared counter every id in this import draws from.
      clubId = existing ? existing.clubid : mintId()
    } else {
      // No external id at all (e.g. real Splash's own Lenex exports don't carry one) — fall
      // back to matching by club code, same as before this fix.
      const existing = findClubByCode.get(ca.code ?? '') as { clubid: number } | undefined
      clubId = existing ? existing.clubid : mintId()
    }
    try {
      stmts.upsertClub.run(clubId, ca.code ?? '', ca.name ?? '', ca.nation || null, ca.region || null, incomingClubId)
      summary.clubs++
    } catch (e) {
      summary.errors.push(`Club ${clubId}: ${e}`)
    }

    const athElem = child(club, 'ATHLETES')
    for (const ath of children(athElem ?? club, 'ATHLETE')) {
      const aa = ath.attrs
      const incomingAthleteId = (aa.athleteid && aa.athleteid !== '0') ? aa.athleteid : null
      let athId: number
      if (incomingAthleteId) {
        const existing = findAthleteByExternalId.get(incomingAthleteId) as { athleteid: number } | undefined
        athId = existing ? existing.athleteid : mintId()
      } else {
        athId = mintId()
      }

      // Read handicap exception
      const handicapEl = child(ath, 'HANDICAP')
      const handicapex = handicapEl?.attrs?.exception ?? ''

      try {
        stmts.upsertAthlete.run(
          athId, aa.firstname ?? '', aa.lastname ?? '',
          aa.birthdate || null, encodeGender(aa.gender),
          aa.nation ?? '', aa.license || null, clubId, incomingAthleteId
        )
        // Update handicapex if present
        if (handicapex) {
          db.prepare(`UPDATE athlete SET handicapex = ? WHERE athleteid = ?`).run(handicapex, athId)
        }
        summary.athletes++
      } catch (e) {
        summary.errors.push(`Athlete ${athId}: ${e}`)
      }

      // ── ENTRIES (Splash registration format) → swimresult ──────────────
      const entriesElem = child(ath, 'ENTRIES')
      for (const entry of children(entriesElem ?? ath, 'ENTRY')) {
        const ea2 = entry.attrs
        const eventId = parseInt(ea2.eventid ?? '0', 10)
        if (!eventId) continue
        const entrytime = lenexTimeToMs(ea2.entrytime)
        const agegroupid = agRef(parseInt(ea2.agegroupid ?? '0', 10) || null)
        const entrycourse = ea2.entrycourse ? encodeCourse(ea2.entrycourse) : null
        // ENTRY status="EXH" = hors concours (team-app HC checkbox) → resultstatus=4, the
        // same Splash encoding HC already uses everywhere else. Other ENTRY statuses
        // (RJC/SICK/WDR) aren't modelled here.
        const entryStatus = (ea2.status ?? '').toUpperCase() === 'EXH' ? 4 : null
        const resId = mintId()
        try {
          stmts.clearStaleCategoryEntries.run(athId, eventId, eventId)
          stmts.upsertResult.run(
            resId, athId, eventId, agegroupid, null, null, entrytime, entrycourse,
            null, entryStatus, null
          )
          stmts.setResultQt.run(...readMeetInfo(entry), resId)
          summary.results++
        } catch (e) {
          summary.errors.push(`Entry athlete=${athId} event=${eventId}: ${e}`)
        }
      }

      // ── RESULTS (standard Lenex format) → swimresult ───────────────────
      const resElem = child(ath, 'RESULTS')
      for (const res of children(resElem ?? ath, 'RESULT')) {
        const ra = res.attrs
        const resId = parseInt(ra.resultid ?? '0', 10)
        if (!resId) continue
        const entrytime = lenexTimeToMs(ra.entrytime)
        const agegroupid = resultAgeGroup(ra)
        const entrycourse = ra.entrycourse ? encodeCourse(ra.entrycourse) : null
        const swimtime = lenexTimeToMs(ra.swimtime)
        const reactiontime = lenexTimeToMs(ra.reactiontime)
        const resultstatus = encodeResultStatus(ra.status)
        try {
          stmts.upsertResult.run(
            resId, athId,
            parseInt(ra.eventid ?? '0', 10),
            agegroupid,
            parseInt(ra.heatid ?? '0', 10) || null,
            parseInt(ra.lane ?? '0', 10) || null,
            entrytime,
            entrycourse,
            swimtime,
            resultstatus,
            reactiontime
          )
          summary.results++
        } catch (e) {
          summary.errors.push(`Result ${resId}: ${e}`)
        }
      }
    }

    // pa.athleteid is the same external id the ATHLETE loop above already resolved to a
    // local athleteid (via externalid) — never the local id itself, so it must go
    // through the same lookup rather than being used directly.
    const importRelayPositions = (relayId: number, positionsElem: XmlElem | undefined | null): void => {
      if (!positionsElem) return
      for (const pos of children(positionsElem, 'RELAYPOSITION')) {
        const pa = pos.attrs
        const posNumber = parseInt(pa.number ?? '0', 10)
        const posAthleteExternalId = pa.athleteid
        if (!posNumber || !posAthleteExternalId) continue
        const posAthleteRow = findAthleteByExternalId.get(posAthleteExternalId) as { athleteid: number } | undefined
        if (!posAthleteRow) {
          summary.errors.push(`RelayPosition relay=${relayId} pos=${posNumber}: no athlete found for external id ${posAthleteExternalId}`)
          continue
        }
        try {
          // Plain INSERT: relayId is freshly minted, so nothing to conflict with.
          db.prepare(
            `INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (?, ?, ?)`
          ).run(relayId, posNumber, posAthleteRow.athleteid)
        } catch (e) {
          summary.errors.push(`RelayPosition relay=${relayId} pos=${posNumber}: ${e}`)
        }
      }
    }

    // ── RELAYS (relay teams for this club) ──────────────────────────────
    const relaysElem = child(club, 'RELAYS')
    for (const relay of children(relaysElem ?? club, 'RELAY')) {
      const ra = relay.attrs
      const teamNumber = parseInt(ra.number ?? '1', 10)
      const teamName = ra.name || null
      const relayGender = encodeGender(ra.gender)

      // Relay positions can be at RELAY level (Lenex spec) or inside ENTRY (team-app export)
      const relayLevelPositions = child(relay, 'RELAYPOSITIONS')

      // ── RELAY RESULTS (standard Lenex / Splash format) → relay ───────
      for (const res of children(child(relay, 'RESULTS') ?? relay, 'RESULT')) {
        const rr = res.attrs
        const eventId = parseInt(rr.eventid ?? '0', 10)
        if (!eventId) continue
        const relayId = mintId()
        try {
          db.prepare(
            `INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber, name, gender, heatid, lane, entrytime, entrycourse, swimtime, resultstatus, reactiontime)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            relayId, clubId, eventId, resultAgeGroup(rr), teamNumber, teamName, relayGender,
            parseInt(rr.heatid ?? '0', 10) || null,
            parseInt(rr.lane ?? '0', 10) || null,
            lenexTimeToMs(rr.entrytime),
            rr.entrycourse ? encodeCourse(rr.entrycourse) : null,
            lenexTimeToMs(rr.swimtime),
            encodeResultStatus(rr.status),
            lenexTimeToMs(rr.reactiontime)
          )
          stmts.setRelayQt.run(...readMeetInfo(res), relayId)
          importRelayPositions(relayId, child(res, 'RELAYPOSITIONS') ?? relayLevelPositions)
          summary.results++
        } catch (e) {
          summary.errors.push(`Relay result club=${clubId} event=${eventId} team=${teamNumber}: ${e}`)
        }
      }

      // Each relay can have entries for multiple events
      const relayEntriesElem = child(relay, 'ENTRIES')
      for (const entry of children(relayEntriesElem ?? relay, 'ENTRY')) {
        const ea3 = entry.attrs
        const eventId = parseInt(ea3.eventid ?? '0', 10)
        if (!eventId) continue
        let agegroupid = agRef(parseInt(ea3.agegroupid ?? '0', 10) || null)
        const entrytime = lenexTimeToMs(ea3.entrytime)
        const entrycourse = ea3.entrycourse ? encodeCourse(ea3.entrycourse) : null
        const relayStatus = (ea3.status ?? '').toUpperCase() === 'EXH' ? 4 : null  // HC team

        // If no agegroupid in ENTRY, infer from the event's age groups
        if (!agegroupid) {
          const ag = db.prepare(
            `SELECT agegroupid FROM agegroup WHERE swimeventid = ? ORDER BY sortcode LIMIT 1`
          ).get(eventId) as { agegroupid: number } | undefined
          if (ag) agegroupid = ag.agegroupid
        }

        // Create relay team record
        const relayId = mintId()
        try {
          db.prepare(
            `INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber, name, gender, entrytime, entrycourse, resultstatus)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(relayId, clubId, eventId, agegroupid, teamNumber, teamName, relayGender, entrytime, entrycourse, relayStatus)
          stmts.setRelayQt.run(...readMeetInfo(entry), relayId)

          // Import relay positions — check ENTRY first, then fall back to RELAY level
          importRelayPositions(relayId, child(entry, 'RELAYPOSITIONS') ?? relayLevelPositions)
        } catch (e) {
          summary.errors.push(`Relay club=${clubId} event=${eventId} team=${teamNumber}: ${e}`)
        }
      }
    }
  }

  for (const [heatId, finalCode] of finalHeats) {
    db.prepare(`UPDATE swimresult SET qualcode=? WHERE heatid=?`).run(finalCode, heatId)
    db.prepare(`UPDATE relay SET qualcode=? WHERE heatid=?`).run(finalCode, heatId)
  }

  // ── Beach number generation (after all clubs/athletes/entries processed) ────
  const meetType = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetType?.data || 'POOL').toUpperCase() === 'BEACH') {
    setBeachCourse(db)
    const bnResult = generateBeachNumbers(db)
    if (bnResult.errors.length > 0) {
      summary.errors.push(...bnResult.errors.map(e => `BeachNumber: ${e}`))
    }
  }

  // ── Heats the file gave no age group get one, like Splash (fillHeatAgeGroups)
  for (const { swimeventid } of db.prepare(`SELECT DISTINCT swimeventid FROM heat`).all() as Array<{ swimeventid: number }>) {
    fillHeatAgeGroups(db, swimeventid)
  }

  // ── Record lists (<RECORDLISTS>) ──────────────────────────────────────────
  const recordListsElem = child(lenex, 'RECORDLISTS')
  if (recordListsElem) {
    importRecordLists(db, recordListsElem)
  }

  return summary
}

function importRecordLists(db: ReturnType<typeof getLocalDb>, recordListsElem: XmlNode): void {
  db.exec(`DELETE FROM recordposition`)
  db.exec(`DELETE FROM record`)
  db.exec(`DELETE FROM recordlistagegroup`)
  db.exec(`DELETE FROM recordlist`)
  db.exec(`DELETE FROM recordagegroup`)

  const styles = db.prepare(`SELECT swimstyleid, distance, relaycount, stroke FROM swimstyle`).all() as Array<{
    swimstyleid: number; distance: number; relaycount: number; stroke: number
  }>
  const styleById = new Set(styles.map(s => s.swimstyleid))
  const styleByKey = new Map<string, number>()
  for (const s of styles) {
    if (s.swimstyleid < 600) {
      styleByKey.set(`${s.distance}:${s.relaycount || 1}:${s.stroke}`, s.swimstyleid)
    }
  }

  const listByKey = new Map<string, number>()
  const ageGroupByKey = new Map<string, number>()
  let nextListId = 1
  let nextAgId = 1
  let nextRecId = 1

  const insList = db.prepare(
    `INSERT INTO recordlist (recordlistid, code, lenexcode, name, nationregion, shortname, sortcode, updatemode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const insAg = db.prepare(
    `INSERT INTO recordagegroup (recordagegroupid, agemin, agemax, agetype) VALUES (?, ?, ?, 0)`
  )
  const insListAg = db.prepare(
    `INSERT INTO recordlistagegroup (recordlistid, recordagegroupid) VALUES (?, ?)`
  )
  const insRec = db.prepare(
    `INSERT INTO record (recordid, recordlistid, recordagegroupid, birthdate, clubcode, clubname, clubnation,
       course, firstname, gender, lastname, meetcity, meetdate, meetname, swimstyleid, swimtime)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const insPos = db.prepare(
    `INSERT INTO recordposition (recordid, relaynumber, firstname, lastname, gender, birthdate)
     VALUES (?, ?, ?, ?, ?, ?)`
  )

  for (const rl of children(recordListsElem, 'RECORDLIST')) {
    const name = rl.attrs.name || rl.attrs.code || 'Records'
    const code = rl.attrs.code || name.slice(0, 8)
    const lenexcode = rl.attrs.type || 'CR'
    const course = encodeCourse(rl.attrs.course || 'LCM')
    const gender = encodeGender(rl.attrs.gender || 'M')
    const updatemode = rl.attrs.updatemode !== undefined ? parseInt(rl.attrs.updatemode, 10) : 1

    const listKey = `${name}|${code}|${lenexcode}`
    let listId = listByKey.get(listKey)
    if (!listId) {
      listId = nextListId++
      listByKey.set(listKey, listId)
      insList.run(
        listId,
        code,
        lenexcode,
        name,
        rl.attrs.nation || null,
        rl.attrs.shortname || null,
        listId,
        Number.isNaN(updatemode) ? 1 : updatemode,
      )
    }

    const agNode = child(rl, 'AGEGROUP')
    let agId: number | null = null
    if (agNode) {
      const agemin = agNode.attrs.agemin !== undefined && agNode.attrs.agemin !== '' ? parseInt(agNode.attrs.agemin, 10) : -1
      const agemax = agNode.attrs.agemax !== undefined && agNode.attrs.agemax !== '' ? parseInt(agNode.attrs.agemax, 10) : -1
      if (agemin >= 0 || agemax >= 0) {
        const agKey = `${agemin}:${agemax}`
        agId = ageGroupByKey.get(agKey) ?? null
        if (!agId) {
          agId = nextAgId++
          ageGroupByKey.set(agKey, agId)
          insAg.run(agId, agemin, agemax)
        }
        const exists = db.prepare(
          `SELECT 1 FROM recordlistagegroup WHERE recordlistid = ? AND recordagegroupid = ?`
        ).get(listId, agId)
        if (!exists) insListAg.run(listId, agId)
      }
    }

    const recsNode = child(rl, 'RECORDS')
    if (!recsNode) continue
    for (const rec of children(recsNode, 'RECORD')) {
      const swimtime = lenexTimeToMs(rec.attrs.swimtime)
      if (!swimtime || swimtime <= 0) continue
      const ss = child(rec, 'SWIMSTYLE')
      if (!ss) continue
      let swimstyleId: number | undefined
      if (ss.attrs.swimstyleid) {
        const parsedId = parseInt(ss.attrs.swimstyleid, 10)
        if (styleById.has(parsedId) && parsedId < 600) swimstyleId = parsedId
      }
      if (!swimstyleId) {
        const dist = parseInt(ss.attrs.distance || '0', 10)
        const rc = parseInt(ss.attrs.relaycount || '1', 10)
        const st = encodeStroke(ss.attrs.stroke, rc)
        swimstyleId = styleByKey.get(`${dist}:${rc}:${st}`)
      }
      if (!swimstyleId) continue

      const ath = child(rec, 'ATHLETE')
      const rel = child(rec, 'RELAY')
      const club = (ath ? child(ath, 'CLUB') : undefined) ?? (rel ? child(rel, 'CLUB') : undefined)
      const mi = child(rec, 'MEETINFO')

      const recId = nextRecId++
      insRec.run(
        recId,
        listId,
        agId,
        ath?.attrs.birthdate || null,
        club?.attrs.code || null,
        club?.attrs.name || null,
        club?.attrs.nation || null,
        course,
        ath?.attrs.firstname || null,
        gender,
        ath?.attrs.lastname || rel?.attrs.name || null,
        mi?.attrs.city || null,
        mi?.attrs.date || null,
        mi?.attrs.name || null,
        swimstyleId,
        swimtime,
      )

      if (rel) {
        const rps = child(rel, 'RELAYPOSITIONS')
        if (rps) {
          let legNum = 1
          for (const rp of children(rps, 'RELAYPOSITION')) {
            insPos.run(
              recId,
              rp.attrs.number ? parseInt(rp.attrs.number, 10) : legNum,
              rp.attrs.firstname || null,
              rp.attrs.lastname || null,
              encodeGender(rp.attrs.gender || 'M'),
              rp.attrs.birthdate || null,
            )
            legNum++
          }
        }
      }
    }
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ── LENEX Results Export ──────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

// ── Decode helpers (reverse of encode*) ───────────────────────────────────────

function decodeGender(g: number | null): string {
  if (g === 0) return 'ALL'
  if (g === 1) return 'M'
  if (g === 2) return 'F'
  return 'MIXED'
}

function decodeStroke(s: number | null): string {
  switch (s) {
    case 1: return 'FREE'
    case 2: return 'BACK'
    case 3: return 'BREAST'
    case 4: return 'FLY'
    case 5: return 'MEDLEY'
    case 6: return 'FREE'   // relay free
    case 7: return 'MEDLEY' // relay medley
    default: return 'FREE'
  }
}

const decodeRound = roundToLenex

const decodeCourse = (c: number | null): string => courseToName(c)

function msToLenexTime(ms: number | null): string | null {
  if (!ms || ms <= 0) return null
  const totalCs = Math.round(ms / 10)
  const cs = totalCs % 100
  const totalSecs = Math.floor(totalCs / 100)
  const ss = totalSecs % 60
  const totalMins = Math.floor(totalSecs / 60)
  const mm = totalMins % 60
  const hh = Math.floor(totalMins / 60)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}


// ── XML escaping ──────────────────────────────────────────────────────────────

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** RESULT entrytime/entrycourse, as Splash writes them; nothing for no entry time (0 or NULL). */
function entryTimeAttrs(r: { entrytime: number | null; entrycourse: number | null }): string {
  if (!r.entrytime) return ''
  return `${attr('entrytime', msToLenexTime(r.entrytime))}${r.entrycourse != null ? attr('entrycourse', courseToName(r.entrycourse)) : ''}`
}

function attr(name: string, value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return ''
  return ` ${name}="${escXml(String(value))}"`
}

/**
 * Convert a LENEX time-of-day string ("HH:MM" or "HH:MM:SS") to the
 * sentinel-date form the swimevent.daytime/duration columns use
 * ("2000-01-01 HH:MM:00"), matching updateEvent() in db.ts and Postgres timestamp columns.
 */
function parseLenexDaytimeToStore(v: string | undefined | null): string | null {
  if (!v) return null
  const m = String(v).match(/(\d{1,2}):(\d{2})/)
  if (!m) return null
  return `2000-01-01 ${m[1].padStart(2, '0')}:${m[2]}:00`
}

// ── ZIP writer (minimal) ──────────────────────────────────────────────────────

export function writeZipSingleEntry(filePath: string, entryName: string, content: string): void {
  writeZipEntries(filePath, [[entryName, content]])
}

export function writeZipEntries(filePath: string, files: Array<[name: string, content: string]>): void {
  const now = new Date()
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF

  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [entryName, content] of files) {
    const data = Buffer.from(content, 'utf8')
    const compressed = deflateRawSync(data)
    const nameBytes = Buffer.from(entryName, 'utf8')
    const crc = crc32(data)

    // Local file header
    const localHeader = Buffer.alloc(30 + nameBytes.length)
    localHeader.writeUInt32LE(0x04034b50, 0)  // signature
    localHeader.writeUInt16LE(20, 4)           // version needed
    localHeader.writeUInt16LE(0, 6)            // flags
    localHeader.writeUInt16LE(8, 8)            // compression: deflate
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBytes.length, 26)
    localHeader.writeUInt16LE(0, 28)           // extra field length
    nameBytes.copy(localHeader, 30)

    // Central directory header
    const centralHeader = Buffer.alloc(46 + nameBytes.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)  // signature
    centralHeader.writeUInt16LE(20, 4)           // version made by
    centralHeader.writeUInt16LE(20, 6)           // version needed
    centralHeader.writeUInt16LE(0, 8)            // flags
    centralHeader.writeUInt16LE(8, 10)           // compression
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(nameBytes.length, 28)
    centralHeader.writeUInt16LE(0, 30)           // extra field length
    centralHeader.writeUInt16LE(0, 32)           // comment length
    centralHeader.writeUInt16LE(0, 34)           // disk number start
    centralHeader.writeUInt16LE(0, 36)           // internal attrs
    centralHeader.writeUInt32LE(0, 38)           // external attrs
    centralHeader.writeUInt32LE(offset, 42)      // local header offset
    nameBytes.copy(centralHeader, 46)

    locals.push(localHeader, compressed)
    centrals.push(centralHeader)
    offset += localHeader.length + compressed.length
  }

  const centralSize = centrals.reduce((n, b) => n + b.length, 0)

  // End of central directory
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)   // disk number
  eocd.writeUInt16LE(0, 6)   // disk with central dir
  eocd.writeUInt16LE(files.length, 8)   // entries on this disk
  eocd.writeUInt16LE(files.length, 10)  // total entries
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)        // central dir offset
  eocd.writeUInt16LE(0, 20)  // comment length

  writeFileSync(filePath, Buffer.concat([...locals, ...centrals, eocd]))
}

// CRC-32 (standard polynomial)
function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0)
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

// ── Export summary ────────────────────────────────────────────────────────────

export interface ExportSummary {
  sessions: number
  events: number
  clubs: number
  athletes: number
  results: number
}

// ── Main export function ──────────────────────────────────────────────────────

/**
 * Age base date (LENEX <AGEDATE>) — the ILS year-end reference date (see
 * config/age-group-rules.json) for this meet's own season year (from this
 * database's local `bsglobal.AGEDATE`, i.e. whatever this computer recorded
 * when the meet was created/reset — see ageGroupRules.ts's getSeasonYear).
 * Deliberately NOT read from the LENEX MEETVALUES blob: that value (when
 * present at all) would reflect whatever a team-app organizer had configured
 * on their end, not this meet's own local season anchor, and Splash/LENEX's
 * <AGEDATE> only supports a single flat reference date anyway — it has no
 * concept of a per-category reference date. (Since the Octobre 2026 rulebook,
 * Québec itself uses the ILS year-end date for every category, §1.1.) This
 * function reads the real season year instead of defaulting to
 * "today's calendar year." Shared by every LENEX export path so they can't
 * drift apart the way exportMeetLenex and exportLenexResults once did — the
 * latter omitted <AGEDATE> entirely, which made Splash fall back to its own
 * internal sentinel reference date (observed: age computed against year
 * 1000) instead of erroring loudly.
 */
function computeAgeDate(db: Database.Database): string {
  const year = getSeasonYear(db)
  const { yearEndDate } = loadAgeGroupRules()
  const mm = String(yearEndDate.month).padStart(2, '0')
  const dd = String(yearEndDate.day).padStart(2, '0')
  return `${year}-${mm}-${dd}`
}

/**
 * The meet editor's MEETVALUES as typed { KEY: 'TYPE;value' } for an export
 * header (meetHeaderXml) — the blob, with the canonical bsglobal values for
 * name/city/nation/course winning over a stale copy in it. AGEDATE is written
 * as its own <AGEDATE> element.
 */
function exportMeetValues(
  g: Record<string, string>, meetName: string, meetCity: string, meetNation: string, meetCourse: string,
): Record<string, string> {
  const mv = parseMeetValues(g['MEETVALUES'], { keepType: true })
  for (const [k, typed] of Object.entries(mv)) {
    const semi = typed.indexOf(';')
    if (semi < 0 || !typed.slice(semi + 1).trim()) delete mv[k]
  }
  delete mv['AGEDATE']
  mv['NAME'] = `S;${meetName}`
  if (meetCity) mv['CITY'] = `S;${meetCity}`
  if (meetNation) mv['NATION'] = `S;${meetNation}`
  mv['COURSE'] = `I;${encodeCourse(meetCourse) ?? 1}`
  return mv
}

export function exportLenexResults(filePath: string, db: Database.Database): ExportSummary {
  const summary: ExportSummary = { sessions: 0, events: 0, clubs: 0, athletes: 0, results: 0 }

  // ── Read meet metadata from bsglobal ────────────────────────────────────────
  const globals = db.prepare(`SELECT name, data FROM bsglobal`).all() as Array<{ name: string; data: string | null }>
  const g: Record<string, string> = {}
  for (const row of globals) g[row.name] = row.data ?? ''

  // Parse MEETVALUES (backward-compat fallback for legacy databases)
  const mv = parseMeetValues(g['MEETVALUES'])

  // Canonical source: individual bsglobal keys; fall back to MEETVALUES
  const meetName = g['MeetName'] || mv['NAME'] || 'Meet'
  const meetCity = g['MeetCity'] || mv['CITY'] || ''
  const meetNation = g['MeetNation'] || mv['NATION'] || ''
  const meetCourse = decodeCourse(parseInt(g['MeetCourse'] || mv['COURSE'] || '1', 10))
  const ageDate = computeAgeDate(db)

  // ── Sessions ────────────────────────────────────────────────────────────────
  const sessions = db.prepare(
    `SELECT swimsessionid, sessionnumber, name, course, startdate FROM swimsession ORDER BY sessionnumber`
  ).all() as Array<{ swimsessionid: number; sessionnumber: number; name: string | null; course: number | null; startdate: string | null }>

  // ── Events (include internal/break events with internalevent attribute) ──────
  const events = db.prepare(
    `SELECT e.swimeventid, e.swimsessionid, e.eventnumber, e.gender, e.round, e.roundname,
            e.internalevent, e.sortcode, e.swimstyleid, e.preveventid,
            e.daytime, e.duration,
            s.distance, s.stroke, s.relaycount, s.name AS stylename
     FROM swimevent e
     LEFT JOIN swimstyle s ON s.swimstyleid = e.swimstyleid
     ORDER BY e.sortcode, e.eventnumber`
  ).all() as Array<{
    swimeventid: number; swimsessionid: number; eventnumber: number
    gender: number; round: number; roundname: string | null; internalevent: string | null
    sortcode: number; swimstyleid: number | null; preveventid: number | null; distance: number | null
    daytime: string | number | null; duration: string | number | null
    stroke: number | null; relaycount: number | null; stylename: string | null
  }>

  // ── Age groups ──────────────────────────────────────────────────────────────
  const ageGroups = db.prepare(
    `SELECT agegroupid, swimeventid, name, agemin, agemax, gender FROM agegroup ORDER BY sortcode`
  ).all() as Array<{
    agegroupid: number; swimeventid: number; name: string | null
    agemin: number | null; agemax: number | null; gender: number | null
  }>
  const agByEvent = new Map<number, typeof ageGroups>()
  for (const ag of ageGroups) {
    const list = agByEvent.get(ag.swimeventid) ?? []
    list.push(ag)
    agByEvent.set(ag.swimeventid, list)
  }

  // ── Heats ───────────────────────────────────────────────────────────────────
  const heats = db.prepare(
    `SELECT heatid, swimeventid, heatnumber, racestatus FROM heat ORDER BY sortcode, heatnumber`
  ).all() as Array<{ heatid: number; swimeventid: number; heatnumber: number; racestatus: number | null }>
  const heatsByEvent = new Map<number, typeof heats>()
  for (const h of heats) {
    const list = heatsByEvent.get(h.swimeventid) ?? []
    list.push(h)
    heatsByEvent.set(h.swimeventid, list)
  }

  // ── Results with athlete + club info (validated heats only) ─────────────────
  const validatedHeatIds = new Set(heats.filter(h => h.racestatus === 5).map(h => h.heatid))
  const results = (db.prepare(
    `SELECT r.swimresultid, r.athleteid, r.swimeventid, r.agegroupid,
            r.heatid, r.lane, r.swimtime, r.reactiontime, r.resultstatus, r.entrytime, r.entrycourse,
            a.firstname, a.lastname, a.birthdate, a.gender AS athgender,
            a.nation AS athnation, a.license, a.clubid
     FROM swimresult r
     JOIN athlete a ON a.athleteid = r.athleteid
     WHERE r.swimtime IS NOT NULL OR r.resultstatus IS NOT NULL
     ORDER BY r.swimeventid, r.heatid, r.lane`
  ).all() as Array<{
    swimresultid: number; athleteid: number; swimeventid: number; agegroupid: number | null
    heatid: number | null; lane: number | null; swimtime: number | null
    reactiontime: number | null; resultstatus: number | null
    entrytime: number | null; entrycourse: number | null
    firstname: string | null; lastname: string | null; birthdate: string | null
    athgender: number | null; athnation: string | null; license: string | null
    clubid: number | null
  }>).filter(r => r.heatid != null && validatedHeatIds.has(r.heatid))

  // ── Relay results (validated heats only) — written as RELAY > RESULTS > RESULT ──
  // team-app archives them (team total + members) as relay history: every member is
  // credited with the team's time, which suggests future relay entry times.
  const relayResults = (db.prepare(
    `SELECT relayid, swimeventid, heatid, lane, swimtime, reactiontime, resultstatus, entrytime, entrycourse
     FROM relay
     WHERE swimtime IS NOT NULL OR resultstatus IS NOT NULL`
  ).all() as Array<{
    relayid: number; swimeventid: number | null; heatid: number | null; lane: number | null
    swimtime: number | null; reactiontime: number | null; resultstatus: number | null
    entrytime: number | null; entrycourse: number | null
  }>).filter(r => r.heatid != null && validatedHeatIds.has(r.heatid))
  const relayResultById = new Map(relayResults.map(r => [r.relayid, r]))

  // ── Splits ──────────────────────────────────────────────────────────────────
  const splits = db.prepare(
    `SELECT swimresultid, distance, swimtime FROM split ORDER BY swimresultid, distance`
  ).all() as Array<{ swimresultid: number; distance: number; swimtime: number | null }>
  const splitsByResult = new Map<number, typeof splits>()
  for (const sp of splits) {
    const list = splitsByResult.get(sp.swimresultid) ?? []
    list.push(sp)
    splitsByResult.set(sp.swimresultid, list)
  }

  // ── Clubs ───────────────────────────────────────────────────────────────────
  const clubs = db.prepare(
    `SELECT clubid, code, name, nation, region FROM club ORDER BY clubid`
  ).all() as Array<{ clubid: number; code: string | null; name: string | null; nation: string | null; region: string | null }>

  // Build club map and determine which clubs have results
  const clubMap = new Map<number, typeof clubs[0]>()
  for (const c of clubs) clubMap.set(c.clubid, c)

  // Group results by club → athlete
  const athleteResults = new Map<number, typeof results>()
  const clubsWithResults = new Set<number>()
  const athletesWithResults = new Set<number>()
  for (const r of results) {
    const list = athleteResults.get(r.athleteid) ?? []
    list.push(r)
    athleteResults.set(r.athleteid, list)
    athletesWithResults.add(r.athleteid)
    if (r.clubid) clubsWithResults.add(r.clubid)
  }

  // Athletes grouped by club
  const athletesByClub = new Map<number, Array<{ athleteid: number; firstname: string; lastname: string; birthdate: string | null; gender: number; nation: string | null; license: string | null }>>()
  for (const r of results) {
    if (!r.clubid) continue
    if (!athletesByClub.has(r.clubid)) athletesByClub.set(r.clubid, [])
    const list = athletesByClub.get(r.clubid)!
    if (!list.find(a => a.athleteid === r.athleteid)) {
      list.push({
        athleteid: r.athleteid,
        firstname: r.firstname ?? '',
        lastname: r.lastname ?? '',
        birthdate: r.birthdate,
        gender: r.athgender ?? 3,
        nation: r.athnation,
        license: r.license,
      })
    }
  }

  // Relay swimmers need an ATHLETE element too (RELAYPOSITION references it by
  // athleteid), even when they have no individual result.
  if (relayResults.length > 0) {
    const rrph = relayResults.map(() => '?').join(',')
    const relaySwimmers = db.prepare(
      `SELECT DISTINCT a.athleteid, a.firstname, a.lastname, a.birthdate, a.gender, a.nation, a.license, a.clubid
       FROM relayposition rp
       JOIN athlete a ON a.athleteid = rp.athleteid
       WHERE rp.relayid IN (${rrph})
       ORDER BY a.athleteid`
    ).all(...relayResults.map(r => r.relayid)) as Array<{
      athleteid: number; firstname: string | null; lastname: string | null; birthdate: string | null
      gender: number | null; nation: string | null; license: string | null; clubid: number | null
    }>
    for (const a of relaySwimmers) {
      if (!a.clubid) continue
      if (!athletesByClub.has(a.clubid)) athletesByClub.set(a.clubid, [])
      const list = athletesByClub.get(a.clubid)!
      if (!list.find(x => x.athleteid === a.athleteid)) {
        list.push({
          athleteid: a.athleteid,
          firstname: a.firstname ?? '',
          lastname: a.lastname ?? '',
          birthdate: a.birthdate,
          gender: a.gender ?? 3,
          nation: a.nation,
          license: a.license,
        })
      }
    }
  }

  // ── Build XML ───────────────────────────────────────────────────────────────
  const lines: string[] = []
  lines.push('<?xml version="1.0" encoding="UTF-8"?>')
  lines.push('<LENEX version="3.0">')
  lines.push('  <MEETS>')
  const meetHeader = meetHeaderXml(exportMeetValues(g, meetName, meetCity, meetNation, meetCourse))
  lines.push(`    <MEET${meetHeader.attrs}>`)
  lines.push(`      <AGEDATE value="${ageDate}" type="DATE" />`)
  for (const c of meetHeader.children) lines.push(`      ${c}`)

  // Sessions + Events + AgeGroups + Heats
  lines.push('      <SESSIONS>')
  for (const sess of sessions) {
    // SESSION@date is required by LENEX and is the only date a results file
    // carries — team-app dates the archived meet and every result from it
    // (best-time expiry). Fallback: export day (results are exported right
    // after the meet), not ageDate (Dec 31 of the season — a future date).
    const sessDate = parseOleDate(sess.startdate) ?? new Date().toISOString().slice(0, 10)
    lines.push(`        <SESSION${attr('number', sess.sessionnumber)}${attr('name', sess.name)}${attr('date', sessDate)}${attr('course', decodeCourse(sess.course))}>`)
    lines.push('          <EVENTS>')

    const sessEvents = events.filter(e => e.swimsessionid === sess.swimsessionid)
    for (const ev of sessEvents) {
      const internalAttr = ev.internalevent === 'T' ? ' internalevent="T"' : ''
      const nameAttr = ev.internalevent === 'T' && ev.roundname ? attr('name', ev.roundname) : ''
      const daytimeAttr = attr('daytime', formatDaytime(ev.daytime, { pad: true }))
      const durationAttr = attr('duration', formatDaytime(ev.duration, { pad: true }))
      lines.push(`            <EVENT${attr('eventid', ev.swimeventid)}${attr('number', ev.eventnumber)}${attr('gender', decodeGender(ev.gender))}${attr('round', decodeRound(ev.round))}${attr('order', ev.sortcode)}${attr('preveventid', ev.preveventid ?? -1)}${daytimeAttr}${durationAttr}${internalAttr}${nameAttr}>`)

      // SWIMSTYLE (required by Splash even for pause/break events, hence code="ID0" placeholder)
      if (ev.swimstyleid) {
        lines.push(`              <SWIMSTYLE${attr('swimstyleid', ev.swimstyleid)}${attr('distance', ev.distance)}${attr('stroke', decodeStroke(ev.stroke))}${attr('relaycount', ev.relaycount ?? 1)}${attr('name', ev.stylename)} />`)
      } else if (ev.internalevent === 'T') {
        lines.push(`              <SWIMSTYLE stroke="UNKNOWN" code="ID0" />`)
      }

      // AGEGROUPS
      const evAgs = agByEvent.get(ev.swimeventid)
      if (evAgs && evAgs.length > 0) {
        lines.push('              <AGEGROUPS>')
        for (const ag of evAgs) {
          lines.push(`                <AGEGROUP${attr('agegroupid', ag.agegroupid)}${attr('name', ag.name)}${attr('agemin', ag.agemin)}${attr('agemax', ag.agemax)}${attr('gender', decodeGender(ag.gender))} />`)
        }
        lines.push('              </AGEGROUPS>')
      }

      // HEATS
      const evHeats = heatsByEvent.get(ev.swimeventid)
      if (evHeats && evHeats.length > 0) {
        lines.push('              <HEATS>')
        for (const h of evHeats) {
          const heatStatus = h.racestatus && h.racestatus >= 8 ? 'OFFICIAL' : h.racestatus === 2 ? 'SEEDED' : undefined
          lines.push(`                <HEAT${attr('heatid', h.heatid)}${attr('number', h.heatnumber)}${attr('status', heatStatus)} />`)
        }
        lines.push('              </HEATS>')
      }

      lines.push('            </EVENT>')
      summary.events++
    }

    lines.push('          </EVENTS>')
    lines.push('        </SESSION>')
    summary.sessions++
  }
  lines.push('      </SESSIONS>')

  // Clubs + Athletes + Results
  lines.push('      <CLUBS>')
  for (const [clubId, athletes] of athletesByClub) {
    const club = clubMap.get(clubId)
    if (!club) continue
    lines.push(`        <CLUB${attr('clubid', clubId)}${attr('code', club.code)}${attr('name', club.name)}${attr('nation', club.nation)}${attr('region', club.region)}>`)
    lines.push('          <ATHLETES>')

    for (const ath of athletes) {
      lines.push(`            <ATHLETE${attr('athleteid', ath.athleteid)}${attr('firstname', ath.firstname)}${attr('lastname', ath.lastname)}${attr('birthdate', parseOleDate(ath.birthdate))}${attr('gender', decodeGender(ath.gender))}${attr('nation', ath.nation)}${attr('license', ath.license)}>`)
      lines.push('              <RESULTS>')

      const athResults = athleteResults.get(ath.athleteid) ?? []
      for (const r of athResults) {
        const timeStr = msToLenexTime(r.swimtime)
        const status = decodeResultStatus(r.resultstatus)
        const rtStr = r.reactiontime != null ? msToLenexTime(r.reactiontime) : null
        lines.push(`                <RESULT${attr('resultid', r.swimresultid)}${attr('eventid', r.swimeventid)}${attr('heatid', r.heatid)}${attr('lane', r.lane)}${attr('swimtime', timeStr)}${attr('reactiontime', rtStr)}${attr('status', status)}${entryTimeAttrs(r)}>`)

        // Splits
        const resSplits = splitsByResult.get(r.swimresultid)
        if (resSplits && resSplits.length > 0) {
          lines.push('                  <SPLITS>')
          for (const sp of resSplits) {
            const spTime = msToLenexTime(sp.swimtime)
            if (spTime) {
              lines.push(`                    <SPLIT${attr('distance', sp.distance)}${attr('swimtime', spTime)} />`)
            }
          }
          lines.push('                  </SPLITS>')
        }

        lines.push('                </RESULT>')
        summary.results++
      }

      lines.push('              </RESULTS>')
      lines.push('            </ATHLETE>')
      summary.athletes++
    }

    lines.push('          </ATHLETES>')

    // ── RELAYS (relay teams from relay/relayposition tables) ────────────
    const clubRelays = db.prepare(
      `SELECT r.relayid, r.teamnumber, r.swimeventid, r.agegroupid, r.name
       FROM relay r
       WHERE r.clubid = ?
       ORDER BY r.swimeventid, r.teamnumber`
    ).all(clubId) as Array<{
      relayid: number; teamnumber: number | null; swimeventid: number | null; agegroupid: number | null
      name: string | null
    }>
    if (clubRelays.length > 0) {
      // Get event gender info for relay gender attribute
      const relayEventIds = [...new Set(clubRelays.map(r => r.swimeventid).filter(Boolean))]
      const eventGenderMap = new Map<number, number>()
      if (relayEventIds.length > 0) {
        const eph = relayEventIds.map(() => '?').join(',')
        const eventGenders = db.prepare(
          `SELECT swimeventid, gender FROM swimevent WHERE swimeventid IN (${eph})`
        ).all(...relayEventIds) as Array<{ swimeventid: number; gender: number | null }>
        for (const eg of eventGenders) eventGenderMap.set(eg.swimeventid, eg.gender ?? 3)
      }
      // Load all positions for this club's relays
      const relayIds = clubRelays.map(r => r.relayid)
      const rph = relayIds.map(() => '?').join(',')
      const relayPositions = db.prepare(
        `SELECT rp.relayid, rp.relaynumber, rp.athleteid
         FROM relayposition rp
         WHERE rp.relayid IN (${rph}) AND rp.athleteid IS NOT NULL
         ORDER BY rp.relayid, rp.relaynumber`
      ).all(...relayIds) as Array<{ relayid: number; relaynumber: number; athleteid: number }>
      const posByRelay = new Map<number, typeof relayPositions>()
      for (const p of relayPositions) {
        if (!posByRelay.has(p.relayid)) posByRelay.set(p.relayid, [])
        posByRelay.get(p.relayid)!.push(p)
      }

      lines.push('          <RELAYS>')
      for (const relay of clubRelays) {
        const gender = relay.swimeventid ? eventGenderMap.get(relay.swimeventid) : undefined
        lines.push(`            <RELAY${attr('number', relay.teamnumber ?? 1)}${attr('name', relay.name)}${attr('gender', gender != null ? decodeGender(gender) : undefined)}>`)
        const positions = posByRelay.get(relay.relayid) ?? []
        if (positions.length > 0) {
          lines.push('              <RELAYPOSITIONS>')
          for (const pos of positions) {
            lines.push(`                <RELAYPOSITION${attr('number', pos.relaynumber)}${attr('athleteid', pos.athleteid)} />`)
          }
          lines.push('              </RELAYPOSITIONS>')
        }
        // The team's result (LENEX: RELAY > RESULTS > RESULT, with the swimmers who
        // swam it as RELAYPOSITIONS) — only once its heat is validated, like individuals.
        const rr = relayResultById.get(relay.relayid)
        if (rr) {
          const timeStr = msToLenexTime(rr.swimtime)
          const status = decodeResultStatus(rr.resultstatus)
          const rtStr = rr.reactiontime != null ? msToLenexTime(rr.reactiontime) : null
          lines.push('              <RESULTS>')
          lines.push(`                <RESULT${attr('resultid', rr.relayid)}${attr('eventid', rr.swimeventid)}${attr('heatid', rr.heatid)}${attr('lane', rr.lane)}${attr('swimtime', timeStr)}${attr('reactiontime', rtStr)}${attr('status', status)}${entryTimeAttrs(rr)}>`)
          if (positions.length > 0) {
            lines.push('                  <RELAYPOSITIONS>')
            for (const pos of positions) {
              lines.push(`                    <RELAYPOSITION${attr('number', pos.relaynumber)}${attr('athleteid', pos.athleteid)} />`)
            }
            lines.push('                  </RELAYPOSITIONS>')
          }
          lines.push('                </RESULT>')
          lines.push('              </RESULTS>')
          summary.results++
        }
        lines.push('            </RELAY>')
      }
      lines.push('          </RELAYS>')
    }

    lines.push('        </CLUB>')
    summary.clubs++
  }
  lines.push('      </CLUBS>')

  lines.push('    </MEET>')
  lines.push('  </MEETS>')
  lines.push('</LENEX>')

  const xml = lines.join('\n')
  writeZipSingleEntry(filePath, 'results.lef', xml)

  return summary
}

// ── Meet structure export (for team-app invitation flow) ──────────────────────

export interface MeetExportSummary {
  sessions: number
  events: number
}

/**
 * Export the meet structure (sessions, events, age groups) as a LENEX .lxf.
 * Does NOT include athletes or results — only the competition skeleton.
 * The resulting file can be imported into team-app via /api/upload/meet.
 */
export function exportMeetLenex(filePath: string, db: Database.Database): MeetExportSummary {
  const summary: MeetExportSummary = { sessions: 0, events: 0 }

  // Meet metadata
  const globals = db.prepare(`SELECT name, data FROM bsglobal`).all() as Array<{ name: string; data: string | null }>
  const g: Record<string, string> = {}
  for (const row of globals) g[row.name] = row.data ?? ''

  // Parse MEETVALUES (backward-compat fallback for legacy databases)
  const mv = parseMeetValues(g['MEETVALUES'])

  // Canonical source: individual bsglobal keys; fall back to MEETVALUES
  const meetName = g['MeetName'] || mv['NAME'] || 'Meet'
  const meetCity = g['MeetCity'] || mv['CITY'] || ''
  const meetNation = g['MeetNation'] || mv['NATION'] || ''
  const meetCourse = decodeCourse(parseInt(g['MeetCourse'] || mv['COURSE'] || '1', 10))

  const ageDate = computeAgeDate(db)

  const sessions = db.prepare(
    `SELECT swimsessionid, sessionnumber, name, course, startdate, lanemin, lanemax FROM swimsession ORDER BY sessionnumber`
  ).all() as Array<{ swimsessionid: number; sessionnumber: number; name: string | null; course: number | null; startdate: string | null; lanemin: number | null; lanemax: number | null }>

  const events = db.prepare(
    `SELECT e.swimeventid, e.swimsessionid, e.eventnumber, e.gender, e.round, e.roundname,
            e.internalevent, e.masters, e.sortcode, e.swimstyleid, e.preveventid,
            e.daytime, e.duration,
            s.distance, s.stroke, s.relaycount, s.name AS stylename
     FROM swimevent e
     LEFT JOIN swimstyle s ON s.swimstyleid = e.swimstyleid
     ORDER BY e.sortcode, e.eventnumber`
  ).all() as Array<{
    swimeventid: number; swimsessionid: number; eventnumber: number
    gender: number; round: number; roundname: string | null; internalevent: string | null
    masters: string | null; sortcode: number; swimstyleid: number | null; preveventid: number | null
    daytime: string | number | null; duration: string | number | null
    distance: number | null; stroke: number | null; relaycount: number | null; stylename: string | null
  }>

  const ageGroups = db.prepare(
    `SELECT agegroupid, swimeventid, name, agemin, agemax, gender, finalseedtype, heatcount FROM agegroup ORDER BY sortcode`
  ).all() as Array<{
    agegroupid: number; swimeventid: number; name: string | null
    agemin: number | null; agemax: number | null; gender: number | null; finalseedtype: number | null
    heatcount: number | null
  }>
  const agByEvent = new Map<number, typeof ageGroups>()
  for (const ag of ageGroups) {
    const list = agByEvent.get(ag.swimeventid) ?? []
    list.push(ag)
    agByEvent.set(ag.swimeventid, list)
  }

  const lines: string[] = []
  lines.push('<?xml version="1.0" encoding="UTF-8"?>')
  lines.push('<LENEX version="3.0">')
  lines.push('  <MEETS>')
  const meetHeader = meetHeaderXml(exportMeetValues(g, meetName, meetCity, meetNation, meetCourse))
  lines.push(`    <MEET${meetHeader.attrs}>`)
  lines.push(`      <AGEDATE value="${ageDate}" type="DATE" />`)
  for (const c of meetHeader.children) lines.push(`      ${c}`)
  lines.push('      <SESSIONS>')

  for (const sess of sessions) {
    const sessDate = parseOleDate(sess.startdate) ?? ageDate
    lines.push(`        <SESSION${attr('number', sess.sessionnumber)}${attr('name', sess.name)}${attr('date', sessDate)}${attr('course', decodeCourse(sess.course))}${attr('lanemin', sess.lanemin)}${attr('lanemax', sess.lanemax)}>`)
    lines.push('          <EVENTS>')

    const sessEvents = events.filter(e => e.swimsessionid === sess.swimsessionid)
    for (const ev of sessEvents) {
      const evAttrs = [
        attr('eventid', ev.swimeventid),
        attr('number', ev.eventnumber),
        attr('gender', decodeGender(ev.gender)),
        attr('round', decodeRound(ev.round)),
        attr('order', ev.sortcode),
        attr('preveventid', ev.preveventid ?? -1),
      ]
      if (ev.roundname) evAttrs.push(attr('name', ev.roundname))
      evAttrs.push(attr('daytime', formatDaytime(ev.daytime, { pad: true })))
      evAttrs.push(attr('duration', formatDaytime(ev.duration, { pad: true })))
      if (ev.internalevent === 'T') evAttrs.push(` internalevent="T"`)
      if (ev.masters === 'T') evAttrs.push(` type="MASTERS"`)
      lines.push(`            <EVENT${evAttrs.join('')}>`)

      if (ev.swimstyleid) {
        lines.push(`              <SWIMSTYLE${attr('swimstyleid', ev.swimstyleid)}${attr('distance', ev.distance)}${attr('stroke', decodeStroke(ev.stroke))}${attr('relaycount', ev.relaycount ?? 1)}${attr('name', ev.stylename)} />`)
      } else if (ev.internalevent === 'T') {
        lines.push(`              <SWIMSTYLE stroke="UNKNOWN" code="ID0" />`)
      }

      const evAgs = agByEvent.get(ev.swimeventid)
      if (evAgs && evAgs.length > 0) {
        lines.push('              <AGEGROUPS>')
        for (const ag of evAgs) {
          let agStr = `                <AGEGROUP${attr('agegroupid', ag.agegroupid)}${attr('name', ag.name)}${attr('agemin', ag.agemin)}${attr('agemax', ag.agemax)}${attr('gender', decodeGender(ag.gender))}`
          if (ag.finalseedtype != null) agStr += attr('finalseedtype', ag.finalseedtype)
          if (ag.heatcount != null && ag.heatcount > 1) agStr += attr('heatcount', ag.heatcount)
          agStr += ' />'
          lines.push(agStr)
        }
        lines.push('              </AGEGROUPS>')
      }

      lines.push('            </EVENT>')
      summary.events++
    }

    lines.push('          </EVENTS>')
    lines.push('        </SESSION>')
    summary.sessions++
  }

  lines.push('      </SESSIONS>')
  lines.push('    </MEET>')
  lines.push('  </MEETS>')
  lines.push('</LENEX>')

  // + the Meet Manager settings LENEX can't carry (config/lenex-meet-fields.json dotfileKeys)
  writeZipEntries(filePath, [
    ['meet.lef', lines.join('\n')],
    ['.meetvalues', meetValuesDotfile(exportMeetValues(g, meetName, meetCity, meetNation, meetCourse))],
  ])
  return summary
}