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
 * Masters transfer: after the prelims, move every Masters swim (athlete handicapex='X'; a relay
 * when all its members are X) from the shared prelim into the Masters Finale directe of the same
 * race, in the swimmer's age group — meet-app's version of scripts/splash/masters_transfer.vbs
 * (docs/MASTERS_TRANSFER.md, `masters` skill).
 *
 * Pairing: a prelim (round PRE, not flagged Masters) goes with the Masters final (round TIM,
 * masters='T') of the same swimstyle and gender. A prelim of gender 0 (All) uses the swimmer's
 * gender, so the 2026 gender-0 prelims pair too (the VBS skipped them).
 *
 * The row itself moves (swimeventid, agegroupid, heatid, lane updated in place), so its time,
 * status, DSQ code, reaction time, splits and relay members go along unchanged. The moved swims
 * get new heats after the final's last one, filled in order (age group, then time): they record
 * the prelim swim, they aren't a race to seed. Run it before qualifying the Open finals.
 */

import { getLocalDb, nextId, athleteMatchingAge, HEAT_SEEDED } from './db'
import { ROUND } from './rounds'
import { decodeResultStatus } from './resultStatus'

type Db = ReturnType<typeof getLocalDb>

export const MASTERS_MIN_AGE = 25
const RELAY_AGE_TOTAL_MIN = 100

export interface MastersMove {
  kind: 'individual' | 'relay'
  /** swimresultid or relayid */
  id: number
  name: string
  clubCode: string | null
  prelimEventId: number
  prelimEventNumber: number | null
  finalEventId: number
  finalEventNumber: number | null
  ageGroupId: number
  ageGroupName: string
  swimTimeMs: number | null
  status: string | null
}

export type MastersSkipReason = 'no-final' | 'no-age-group' | 'no-age'

export interface MastersSkip {
  kind: 'individual' | 'relay'
  id: number
  name: string
  clubCode: string | null
  prelimEventNumber: number | null
  reason: MastersSkipReason
}

export interface MastersTransferResult {
  dryRun: boolean
  moves: MastersMove[]
  skipped: MastersSkip[]
  /** Per Masters final: how many swims it receives */
  finals: Array<{ finalEventId: number; finalEventNumber: number | null; prelimEventNumbers: number[]; count: number }>
  heatsCreated: number
}

interface EventRow {
  swimeventid: number
  eventnumber: number | null
  swimstyleid: number
  gender: number | null
  swimsessionid: number | null
  relaycount: number | null
}

interface AgeGroupRow { agegroupid: number; name: string | null; agemin: number | null; agemax: number | null; sortcode: number | null }

function openEnded(agemax: number | null): boolean {
  return agemax == null || agemax < 0 || agemax >= 99
}

function ageGroupLabel(ag: AgeGroupRow): string {
  if (ag.name) return ag.name
  if (ag.agemin == null) return '?'
  return openEnded(ag.agemax) ? `${ag.agemin}+` : `${ag.agemin}-${ag.agemax}`
}

function groupForAge(groups: AgeGroupRow[], age: number): AgeGroupRow | undefined {
  return groups.find(g => g.agemin != null && age >= g.agemin && (openEnded(g.agemax) || age <= (g.agemax as number)))
}

/**
 * Move the Masters swims of every prelim into their Masters final. With dryRun the plan is
 * returned and nothing is written. Running it again moves only what's left (nothing, normally).
 */
export function transferMastersToFinals(opts: { dryRun: boolean }, injectedDb?: Db): MastersTransferResult {
  const db = injectedDb ?? getLocalDb()

  const events = db.prepare(`
    SELECT e.swimeventid, e.eventnumber, e.swimstyleid, e.gender, e.swimsessionid, s.relaycount, e.round, e.masters
    FROM swimevent e LEFT JOIN swimstyle s ON s.swimstyleid = e.swimstyleid
    WHERE COALESCE(e.internalevent, 'F') <> 'T'
    ORDER BY e.sortcode, e.eventnumber
  `).all() as Array<EventRow & { round: number | null; masters: string | null }>

  const finals = new Map<string, EventRow>()
  for (const e of events) {
    if (e.round !== ROUND.TIM || e.masters !== 'T') continue
    const key = `${e.swimstyleid}_${e.gender ?? 0}`
    if (!finals.has(key)) finals.set(key, e)
  }
  const prelims = events.filter(e => e.round === ROUND.PRE && e.masters !== 'T')

  const findFinal = (prelim: EventRow, swimmerGender: number | null): EventRow | undefined => {
    const g = prelim.gender && prelim.gender > 0 ? prelim.gender : (swimmerGender ?? 0)
    return finals.get(`${prelim.swimstyleid}_${g}`) ?? finals.get(`${prelim.swimstyleid}_0`)
  }

  const groupsStmt = db.prepare(
    `SELECT agegroupid, name, agemin, agemax, sortcode FROM agegroup WHERE swimeventid = ? ORDER BY sortcode, agemin`,
  )
  const groupCache = new Map<number, AgeGroupRow[]>()
  const groupsOf = (eventId: number): AgeGroupRow[] => {
    if (!groupCache.has(eventId)) groupCache.set(eventId, groupsStmt.all(eventId) as AgeGroupRow[])
    return groupCache.get(eventId)!
  }

  const moves: MastersMove[] = []
  const skipped: MastersSkip[] = []

  for (const prelim of prelims) {
    const isRelay = (prelim.relaycount ?? 1) > 1

    if (!isRelay) {
      const rows = db.prepare(`
        SELECT r.swimresultid, r.swimtime, r.resultstatus, a.gender, a.birthdate, a.lastname, a.firstname, c.code AS clubcode
        FROM swimresult r
        JOIN athlete a ON a.athleteid = r.athleteid
        LEFT JOIN club c ON c.clubid = a.clubid
        WHERE r.swimeventid = ? AND a.handicapex = 'X'
        ORDER BY a.lastname, a.firstname
      `).all(prelim.swimeventid) as Array<{
        swimresultid: number; swimtime: number | null; resultstatus: number | null; gender: number | null
        birthdate: string | null; lastname: string | null; firstname: string | null; clubcode: string | null
      }>
      for (const r of rows) {
        const name = r.firstname ? `${r.lastname ?? ''}, ${r.firstname}` : (r.lastname ?? '')
        const base = { kind: 'individual' as const, id: r.swimresultid, name, clubCode: r.clubcode, prelimEventNumber: prelim.eventnumber }
        const final = findFinal(prelim, r.gender)
        if (!final) { skipped.push({ ...base, reason: 'no-final' }); continue }
        const age = athleteMatchingAge(db, r.birthdate)
        if (age == null) { skipped.push({ ...base, reason: 'no-age' }); continue }
        const masterGroups = groupsOf(final.swimeventid).filter(g => g.agemin != null && g.agemin >= MASTERS_MIN_AGE && g.agemin < RELAY_AGE_TOTAL_MIN)
        const ag = groupForAge(masterGroups, age)
        if (!ag) { skipped.push({ ...base, reason: 'no-age-group' }); continue }
        moves.push({
          ...base, prelimEventId: prelim.swimeventid, finalEventId: final.swimeventid, finalEventNumber: final.eventnumber,
          ageGroupId: ag.agegroupid, ageGroupName: ageGroupLabel(ag),
          swimTimeMs: r.swimtime && r.swimtime > 0 ? r.swimtime : null, status: decodeResultStatus(r.resultstatus),
        })
      }
      continue
    }

    // Relays: a team moves when every member is a Masters swimmer.
    const relays = db.prepare(`
      SELECT r.relayid, r.name, r.gender, r.swimtime, r.resultstatus, c.code AS clubcode
      FROM relay r LEFT JOIN club c ON c.clubid = r.clubid
      WHERE r.swimeventid = ?
        AND EXISTS (SELECT 1 FROM relayposition p WHERE p.relayid = r.relayid AND p.athleteid IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM relayposition p JOIN athlete a ON a.athleteid = p.athleteid
          WHERE p.relayid = r.relayid AND (a.handicapex IS NULL OR a.handicapex <> 'X'))
      ORDER BY r.relayid
    `).all(prelim.swimeventid) as Array<{
      relayid: number; name: string | null; gender: number | null; swimtime: number | null; resultstatus: number | null; clubcode: string | null
    }>
    for (const r of relays) {
      const name = r.name || `${r.clubcode ?? ''}`
      const base = { kind: 'relay' as const, id: r.relayid, name, clubCode: r.clubcode, prelimEventNumber: prelim.eventnumber }
      const final = findFinal(prelim, r.gender)
      if (!final) { skipped.push({ ...base, reason: 'no-final' }); continue }
      const members = db.prepare(`
        SELECT a.birthdate FROM relayposition p JOIN athlete a ON a.athleteid = p.athleteid WHERE p.relayid = ?
      `).all(r.relayid) as Array<{ birthdate: string | null }>
      const ages = members.map(m => athleteMatchingAge(db, m.birthdate))
      if (ages.some(a => a == null)) { skipped.push({ ...base, reason: 'no-age' }); continue }
      const groups = groupsOf(final.swimeventid)
      const byTotal = groups.some(g => g.agemin != null && g.agemin >= RELAY_AGE_TOTAL_MIN)
      const relayAge = byTotal
        ? (ages as number[]).reduce((s, a) => s + a, 0)
        : Math.min(...(ages as number[]))
      const ag = groupForAge(groups, relayAge)
      if (!ag) { skipped.push({ ...base, reason: 'no-age-group' }); continue }
      moves.push({
        ...base, prelimEventId: prelim.swimeventid, finalEventId: final.swimeventid, finalEventNumber: final.eventnumber,
        ageGroupId: ag.agegroupid, ageGroupName: ageGroupLabel(ag),
        swimTimeMs: r.swimtime && r.swimtime > 0 ? r.swimtime : null, status: decodeResultStatus(r.resultstatus),
      })
    }
  }

  // Per final: summary, and the heat/lane order (age group, then time, no time last).
  const byFinal = new Map<number, MastersMove[]>()
  for (const m of moves) {
    if (!byFinal.has(m.finalEventId)) byFinal.set(m.finalEventId, [])
    byFinal.get(m.finalEventId)!.push(m)
  }
  const finalsSummary: MastersTransferResult['finals'] = []
  for (const [finalEventId, list] of byFinal) {
    const sortOf = new Map(groupsOf(finalEventId).map((g, i) => [g.agegroupid, i]))
    list.sort((a, b) =>
      (sortOf.get(a.ageGroupId)! - sortOf.get(b.ageGroupId)!) ||
      ((a.swimTimeMs ?? Number.MAX_SAFE_INTEGER) - (b.swimTimeMs ?? Number.MAX_SAFE_INTEGER)) ||
      a.name.localeCompare(b.name))
    finalsSummary.push({
      finalEventId,
      finalEventNumber: list[0].finalEventNumber,
      prelimEventNumbers: [...new Set(list.map(m => m.prelimEventNumber).filter((n): n is number => n != null))],
      count: list.length,
    })
  }

  let heatsCreated = 0
  if (!opts.dryRun && moves.length > 0) {
    const run = db.transaction(() => {
      for (const [finalEventId, list] of byFinal) {
        const final = events.find(e => e.swimeventid === finalEventId)!
        const session = db.prepare(`SELECT lanemin, lanemax FROM swimsession WHERE swimsessionid = ?`)
          .get(final.swimsessionid) as { lanemin: number | null; lanemax: number | null } | undefined
        const laneMin = session?.lanemin ?? 1
        const laneMax = Math.max(session?.lanemax ?? 8, laneMin)
        const maxHeat = db.prepare(`SELECT MAX(heatnumber) AS mh FROM heat WHERE swimeventid = ?`)
          .get(finalEventId) as { mh: number | string | null }
        let heatNumber = Number(maxHeat?.mh ?? 0)
        let heatId = 0
        let lane = laneMax + 1
        for (const m of list) {
          if (lane > laneMax) {
            heatNumber++
            heatId = nextId('heat', 'heatid', db)
            db.prepare(
              `INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (?, ?, ?, ${HEAT_SEEDED}, ?)`,
            ).run(heatId, finalEventId, heatNumber, heatNumber * 100)
            heatsCreated++
            lane = laneMin
          }
          db.prepare(
            m.kind === 'relay'
              ? `UPDATE relay SET swimeventid = ?, agegroupid = ?, heatid = ?, lane = ? WHERE relayid = ?`
              : `UPDATE swimresult SET swimeventid = ?, agegroupid = ?, heatid = ?, lane = ? WHERE swimresultid = ?`,
          ).run(finalEventId, m.ageGroupId, heatId, lane, m.id)
          lane++
        }
      }
    })
    run()
  }

  return { dryRun: opts.dryRun, moves, skipped, finals: finalsSummary, heatsCreated }
}
