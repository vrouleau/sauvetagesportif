// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import type { DbBackend } from './connectionManager'
import { swimstyleQuantumCode } from './swimstyleNames'

function parseBirthYearLocal(bd: string | null | undefined): number | null {
  if (!bd) return null
  const m = String(bd).match(/^(\d{4})/)
  if (m) return parseInt(m[1], 10)
  const n = Number(bd)
  if (!Number.isNaN(n) && n > 1000) {
    const d = new Date((n - 25569) * 86400 * 1000)
    return d.getUTCFullYear()
  }
  return null
}

function competitionYearLocal(db: DbBackend): number {
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'AGEDATE'`).get() as { data: string } | undefined
  if (row?.data) {
    const m = row.data.match(/^D;(\d{4})/)
    if (m) return parseInt(m[1], 10)
  }
  return new Date().getFullYear()
}

export interface BrokenRecordBadge {
  recordId: number
  recordListId: number
  code: string
  listName: string
  previousTime: number
  holderName: string
  meetDate: string | null
}

export interface BrokenRecordReportRow {
  eventId: number
  eventNumber: number
  gender: number
  styleName: string
  heatNumber: number | null
  athleteName: string
  age: number | null
  clubCode: string
  clubNation: string
  swimtime: number
  previousTime: number
  recordListName: string
  recordListCode: string
  ageGroupLabel: string
}

interface RecordRow {
  recordid: number
  recordlistid: number
  code: string
  listname: string
  updatemode: number | null
  swimstyleid: number
  course: number
  gender: number
  swimtime: number
  agemin: number | null
  agemax: number | null
  firstname: string | null
  lastname: string | null
  meetdate: string | null
}

function ageMatches(age: number | null, agemin: number | null, agemax: number | null): boolean {
  if (agemin == null && agemax == null) return true
  if (agemin != null && agemin < 0 && (agemax == null || agemax < 0)) return true
  if (age == null) return false
  if (agemin != null && agemin >= 0 && age < agemin) return false
  if (agemax != null && agemax >= 0 && age > agemax) return false
  return true
}

function updateModeMatches(updatemode: number | null, isMasters: boolean): boolean {
  const mode = updatemode ?? 1
  if (mode === 0) return false
  if (mode === 2) return isMasters
  if (mode === 3) return !isMasters
  return true
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function msToLenexTime(ms: number): string {
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  const cs = Math.floor((ms % 1000) / 10)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/**
 * Compute broken records for the given event IDs.
 * Rules:
 * - Pool meets only.
 * - Strictly faster (`swimtime < record.swimtime`).
 * - Fastest qualifying result per (eventId, recordId) wins (second beat is obsolete).
 * - Respects recordlist.updatemode (0=None, 1=All, 2=Master Only, 3=Regular Only).
 */
export function getBrokenRecordsForEvents(
  eventIds: number[],
  db: DbBackend,
): Map<number, BrokenRecordBadge[]> {
  const result = new Map<number, BrokenRecordBadge[]>()
  if (eventIds.length === 0) return result

  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') return result

  const allRecords = db.prepare(`
    SELECT r.recordid, r.recordlistid, rl.code, rl.name AS listname, rl.updatemode,
           r.swimstyleid, r.course, r.gender, r.swimtime,
           rag.agemin, rag.agemax, r.firstname, r.lastname, r.meetdate
    FROM record r
    JOIN recordlist rl ON rl.recordlistid = r.recordlistid
    LEFT JOIN recordagegroup rag ON rag.recordagegroupid = r.recordagegroupid
    WHERE r.swimtime IS NOT NULL AND r.swimtime > 0
  `).all() as RecordRow[]

  if (allRecords.length === 0) return result

  const compYear = competitionYearLocal(db)
  const placeholders = eventIds.map(() => '?').join(',')

  const events = db.prepare(`
    SELECT e.swimeventid, e.swimstyleid, e.gender, e.masters,
           COALESCE(s.course, 1) AS course, st.relaycount
    FROM swimevent e
    JOIN swimsession s ON s.swimsessionid = e.swimsessionid
    JOIN swimstyle st ON st.swimstyleid = e.swimstyleid
    WHERE e.swimeventid IN (${placeholders})
  `).all(...eventIds) as Array<{
    swimeventid: number
    swimstyleid: number
    gender: number
    masters: string | null
    course: number
    relaycount: number | null
  }>

  for (const ev of events) {
    const isRelay = (ev.relaycount ?? 1) > 1
    const matchingRecords = allRecords.filter(
      r => r.swimstyleid === ev.swimstyleid && r.course === ev.course && (r.updatemode ?? 1) !== 0
    )
    if (matchingRecords.length === 0) continue

    interface Candidate {
      resultId: number
      swimtime: number
      gender: number
      age: number | null
      agMin: number | null
      agMax: number | null
      isMasters: boolean
    }
    const candidates: Candidate[] = []

    if (!isRelay) {
      const rows = db.prepare(`
        SELECT r.swimresultid AS resultId, r.swimtime, a.gender, a.birthdate, a.handicapex
        FROM swimresult r
        JOIN athlete a ON a.athleteid = r.athleteid
        WHERE r.swimeventid = ?
          AND r.swimtime IS NOT NULL AND r.swimtime > 0
          AND (r.resultstatus IS NULL OR r.resultstatus = 0)
      `).all(ev.swimeventid) as Array<{
        resultId: number
        swimtime: number
        gender: number
        birthdate: string | null
        handicapex: string | null
      }>
      for (const row of rows) {
        const by = parseBirthYearLocal(row.birthdate)
        const age = by != null ? compYear - by : null
        candidates.push({
          resultId: row.resultId,
          swimtime: row.swimtime,
          gender: row.gender,
          age,
          agMin: age,
          agMax: age,
          isMasters: ev.masters === 'T' || row.handicapex === 'X',
        })
      }
    } else {
      const rows = db.prepare(`
        SELECT r.relayid AS resultId, r.swimtime, r.gender, ag.agemin, ag.agemax
        FROM relay r
        LEFT JOIN agegroup ag ON ag.agegroupid = r.agegroupid
        WHERE r.swimeventid = ?
          AND r.swimtime IS NOT NULL AND r.swimtime > 0
          AND (r.resultstatus IS NULL OR r.resultstatus = 0)
      `).all(ev.swimeventid) as Array<{
        resultId: number
        swimtime: number
        gender: number
        agemin: number | null
        agemax: number | null
      }>
      for (const row of rows) {
        candidates.push({
          resultId: row.resultId,
          swimtime: row.swimtime,
          gender: row.gender,
          age: row.agemin,
          agMin: row.agemin,
          agMax: row.agemax,
          isMasters: ev.masters === 'T',
        })
      }
    }

    for (const rec of matchingRecords) {
      const qualifiers = candidates.filter(c => {
        if (c.swimtime >= rec.swimtime) return false
        if (rec.gender !== 0 && c.gender !== rec.gender) return false
        if (!updateModeMatches(rec.updatemode, c.isMasters)) return false
        if (!isRelay) {
          return ageMatches(c.age, rec.agemin, rec.agemax)
        }
        // For relays: if record has an age bracket, relay agegroup must fit inside it
        if (rec.agemin == null && rec.agemax == null) return true
        if (rec.agemin != null && rec.agemin < 0 && (rec.agemax == null || rec.agemax < 0)) return true
        if (c.agMin == null && c.agMax == null) return false
        if (rec.agemin != null && rec.agemin >= 0 && (c.agMin ?? 0) < rec.agemin) return false
        if (rec.agemax != null && rec.agemax >= 0 && (c.agMax ?? 999) > rec.agemax) return false
        return true
      })
      if (qualifiers.length === 0) continue

      // Only the fastest time in this event breaks the record (second beat is obsolete)
      let minTime = qualifiers[0].swimtime
      for (const q of qualifiers) {
        if (q.swimtime < minTime) minTime = q.swimtime
      }
      const badge: BrokenRecordBadge = {
        recordId: rec.recordid,
        recordListId: rec.recordlistid,
        code: rec.code || 'REC',
        listName: rec.listname || '',
        previousTime: rec.swimtime,
        holderName: [rec.firstname, rec.lastname].filter(Boolean).join(' '),
        meetDate: rec.meetdate,
      }
      for (const q of qualifiers) {
        if (q.swimtime === minTime) {
          const arr = result.get(q.resultId) ?? []
          if (!arr.some(b => b.recordListId === badge.recordListId)) {
            arr.push(badge)
            result.set(q.resultId, arr)
          }
        }
      }
    }
  }

  return result
}

/**
 * Build `<RECORDLISTS>...</RECORDLISTS>` XML for Quantum (`<ASKRECORDS />`).
 * Always returns `<RECORDLISTS></RECORDLISTS>` (never self-closing) when empty.
 */
export function buildQuantumRecordListsXml(db: DbBackend): string {
  const rows = db.prepare(`
    SELECT r.gender, r.swimtime,
           s.swimstyleid, s.distance, s.relaycount, s.stroke, s.code AS stylecode
    FROM record r
    JOIN swimstyle s ON s.swimstyleid = r.swimstyleid
    WHERE r.swimtime IS NOT NULL AND r.swimtime > 0
    ORDER BY r.gender, s.swimstyleid, r.swimtime ASC
  `).all() as Array<{
    gender: number
    swimtime: number
    swimstyleid: number
    distance: number
    relaycount: number
    stroke: number
    stylecode: string | null
  }>

  if (rows.length === 0) return '<RECORDLISTS></RECORDLISTS>'

  const strokeRev: Record<number, string> = {
    1: 'FREE', 2: 'BACK', 3: 'BREAST', 4: 'FLY', 5: 'MEDLEY', 6: 'FREE', 7: 'MEDLEY',
  }
  const genderRev: Record<number, string> = { 0: 'ALL', 1: 'M', 2: 'F', 3: 'MIXED' }
  // Quantum's SplashReadtcp.ProcessXmlInfo compares SWIMSTYLE@stroke against
  // MvvmExtCstScheduleOneEntry.StyleString (the full Style column in Tables -> Styles,
  // loaded from config/LSTSTYLE.en-UK), NOT StyleAbbrev ("OBS").
  const quantumStyleNameByCode: Record<string, string> = {
    OBS: 'Obstacle',
    CAR: 'Portage Mannequin/Manikin Carry',
    CF: 'Port. Palmes/Manikin Carry Fins',
    TF: 'Remorquage Palme/Man. Tow Fins',
    SUP: 'Sauveteur Acier/Superlifesaver',
    MED: 'Sauv. Combiné/Rescue Medley',
    ROBS: 'Relais Obstacle/Obstacle Relay',
    RCAR: 'Relais Portage/Manikin Relay',
    RMED: 'Relais Medley/Medley Relay',
    LT: 'Lancer Corde/Line Throw',
    PT: 'Lancer Précis/Precision Throw',
  }

  // Quantum's SplashXmlRecordLists only reads RECORDLIST@gender, RECORD@swimtime,
  // SWIMSTYLE@{distance,relaycount,stroke,code}, and optional SPLITS.
  // It takes FirstOrDefault per (gender, relaycount, distance, style), so keep the
  // fastest time per (gender, swimstyleid).
  const byGender = new Map<number, Map<number, typeof rows[number]>>()
  for (const r of rows) {
    let styleMap = byGender.get(r.gender)
    if (!styleMap) {
      styleMap = new Map()
      byGender.set(r.gender, styleMap)
    }
    if (!styleMap.has(r.swimstyleid)) {
      styleMap.set(r.swimstyleid, r)
    }
  }

  const lines: string[] = ['<RECORDLISTS>']
  for (const [gender, styleMap] of byGender) {
    lines.push(`  <RECORDLIST gender="${genderRev[gender] || 'M'}">`)
    lines.push('    <RECORDS>')
    for (const r of styleMap.values()) {
      const qCode = swimstyleQuantumCode(r.swimstyleid) || r.stylecode || strokeRev[r.stroke] || 'FREE'
      const qStyleName = quantumStyleNameByCode[qCode] || qCode
      lines.push(`      <RECORD swimtime="${msToLenexTime(r.swimtime)}">`)
      lines.push(
        `        <SWIMSTYLE distance="${r.distance || 0}" relaycount="${r.relaycount || 1}" stroke="${escapeXml(qStyleName)}" code="${escapeXml(qCode)}" />`
      )
      lines.push('      </RECORD>')
    }
    lines.push('    </RECORDS>')
    lines.push('  </RECORDLIST>')
  }
  lines.push('</RECORDLISTS>')
  return lines.join('\n')
}

/**
 * Return flat rows for the "Nouveaux records par discipline" report, matching Splash's layout.
 * Reuses getBrokenRecordsForEvents() so tie/fastest-only/updatemode/dedup rules stay identical.
 */
export function getBrokenRecordsReport(
  eventIds: number[],
  db: DbBackend,
): BrokenRecordReportRow[] {
  if (eventIds.length === 0) return []
  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') return []

  const brokenMap = getBrokenRecordsForEvents(eventIds, db)
  if (brokenMap.size === 0) return []

  const compYear = competitionYearLocal(db)
  const placeholders = eventIds.map(() => '?').join(',')

  const events = db.prepare(`
    SELECT e.swimeventid, e.eventnumber, e.gender, st.name AS stylename, st.relaycount
    FROM swimevent e
    JOIN swimstyle st ON st.swimstyleid = e.swimstyleid
    WHERE e.swimeventid IN (${placeholders})
    ORDER BY e.eventnumber
  `).all(...eventIds) as Array<{
    swimeventid: number
    eventnumber: number
    gender: number
    stylename: string
    relaycount: number | null
  }>

  const recAgStmt = db.prepare(`
    SELECT rag.agemin, rag.agemax
    FROM record r
    LEFT JOIN recordagegroup rag ON rag.recordagegroupid = r.recordagegroupid
    WHERE r.recordid = ?
  `)

  const fmtAg = (min: number | null | undefined, max: number | null | undefined): string => {
    const hasMin = min != null && min >= 0
    const hasMax = max != null && max >= 0
    if (!hasMin && !hasMax) return 'Open'
    if (hasMin && !hasMax) return `${min}+`
    if (!hasMin && hasMax) return `${max}-`
    return `${min} - ${max}`
  }

  const out: BrokenRecordReportRow[] = []

  for (const ev of events) {
    const isRelay = (ev.relaycount ?? 1) > 1
    if (!isRelay) {
      const results = db.prepare(`
        SELECT r.swimresultid AS resultId, r.swimtime, h.heatnumber,
               a.firstname, a.lastname, a.birthdate,
               COALESCE(c.code, c.shortname, '') AS clubcode,
               COALESCE(c.nation, 'CAN') AS clubnation
        FROM swimresult r
        JOIN athlete a ON a.athleteid = r.athleteid
        LEFT JOIN heat h ON h.heatid = r.heatid
        LEFT JOIN club c ON c.clubid = a.clubid
        WHERE r.swimeventid = ?
      `).all(ev.swimeventid) as Array<{
        resultId: number
        swimtime: number
        heatnumber: number | null
        firstname: string | null
        lastname: string | null
        birthdate: string | null
        clubcode: string
        clubnation: string
      }>
      for (const r of results) {
        const badges = brokenMap.get(r.resultId)
        if (!badges) continue
        const by = parseBirthYearLocal(r.birthdate)
        const age = by != null ? compYear - by : null
        const athleteName = [r.lastname, r.firstname].filter(Boolean).join(', ')
        for (const b of badges) {
          const ag = recAgStmt.get(b.recordId) as { agemin: number | null; agemax: number | null } | undefined
          out.push({
            eventId: ev.swimeventid,
            eventNumber: ev.eventnumber,
            gender: ev.gender,
            styleName: ev.stylename,
            heatNumber: r.heatnumber,
            athleteName,
            age,
            clubCode: r.clubcode,
            clubNation: r.clubnation,
            swimtime: r.swimtime,
            previousTime: b.previousTime,
            recordListName: b.listName,
            recordListCode: b.code,
            ageGroupLabel: fmtAg(ag?.agemin, ag?.agemax),
          })
        }
      }
    } else {
      const results = db.prepare(`
        SELECT r.relayid AS resultId, r.swimtime, h.heatnumber,
               r.name AS teamname,
               COALESCE(c.code, c.shortname, '') AS clubcode,
               COALESCE(c.nation, 'CAN') AS clubnation
        FROM relay r
        LEFT JOIN heat h ON h.heatid = r.heatid
        LEFT JOIN club c ON c.clubid = r.clubid
        WHERE r.swimeventid = ?
      `).all(ev.swimeventid) as Array<{
        resultId: number
        swimtime: number
        heatnumber: number | null
        teamname: string | null
        clubcode: string
        clubnation: string
      }>
      for (const r of results) {
        const badges = brokenMap.get(r.resultId)
        if (!badges) continue
        for (const b of badges) {
          const ag = recAgStmt.get(b.recordId) as { agemin: number | null; agemax: number | null } | undefined
          out.push({
            eventId: ev.swimeventid,
            eventNumber: ev.eventnumber,
            gender: ev.gender,
            styleName: ev.stylename,
            heatNumber: r.heatnumber,
            athleteName: r.teamname || r.clubcode,
            age: null,
            clubCode: r.clubcode,
            clubNation: r.clubnation,
            swimtime: r.swimtime,
            previousTime: b.previousTime,
            recordListName: b.listName,
            recordListCode: b.code,
            ageGroupLabel: fmtAg(ag?.agemin, ag?.agemax),
          })
        }
      }
    }
  }

  out.sort((a, b) =>
    a.eventNumber - b.eventNumber ||
    a.swimtime - b.swimtime ||
    a.recordListName.localeCompare(b.recordListName)
  )
  return out
}

/**
 * Return the fastest matching record time (ms) per eventId, for timing consoles
 * like Daktronics OmniSport 2000 that only accept one "MM:SS.cc" record time per event (cmd 206).
 */
export function getFastestRecordTimesForEvents(
  eventIds: number[],
  db: DbBackend,
): Map<number, number> {
  const out = new Map<number, number>()
  if (eventIds.length === 0) return out

  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') return out

  const placeholders = eventIds.map(() => '?').join(',')
  const events = db.prepare(`
    SELECT e.swimeventid, e.swimstyleid, e.gender, e.masters, COALESCE(s.course, 1) AS course
    FROM swimevent e
    JOIN swimsession s ON s.swimsessionid = e.swimsessionid
    WHERE e.swimeventid IN (${placeholders})
  `).all(...eventIds) as Array<{
    swimeventid: number
    swimstyleid: number
    gender: number
    masters: string | null
    course: number
  }>

  const records = db.prepare(`
    SELECT r.swimstyleid, r.course, r.gender, r.swimtime, rl.updatemode
    FROM record r
    JOIN recordlist rl ON rl.recordlistid = r.recordlistid
    WHERE r.swimtime IS NOT NULL AND r.swimtime > 0
  `).all() as Array<{
    swimstyleid: number
    course: number
    gender: number
    swimtime: number
    updatemode: number | null
  }>

  if (records.length === 0) return out

  for (const ev of events) {
    const isMasters = ev.masters === 'T'
    let fastest: number | undefined
    for (const r of records) {
      if (r.swimstyleid !== ev.swimstyleid || r.course !== ev.course) continue
      if (ev.gender !== 0 && r.gender !== 0 && r.gender !== ev.gender) continue
      if (!updateModeMatches(r.updatemode, isMasters)) continue
      if (fastest === undefined || r.swimtime < fastest) fastest = r.swimtime
    }
    if (fastest !== undefined) out.set(ev.swimeventid, fastest)
  }

  return out
}
