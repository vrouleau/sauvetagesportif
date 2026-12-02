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
 * Masters transfer (mastersTransfer.ts): X swimmers of a shared prelim move to the Masters
 * Finale directe of the same race, in their 5-year group, with their time/status; relays when
 * every member is X. Both backends.
 */
import { describe, it, expect } from 'vitest'
import { createTestDb, createPgTestDb, isPgTestAvailable, type TestBackendKind } from './helpers'
import { transferMastersToFinals } from '../src/main/mastersTransfer'

const pgAvailable = await isPgTestAvailable()
const BACKENDS: TestBackendKind[] = pgAvailable ? ['sqlite', 'pg'] : ['sqlite']

const SEASON = 2027
const born = (age: number) => `${SEASON - age}-06-15` // age on Dec 31 of the season year

// Events
const PRELIM_M = 10, FINAL_M = 11, MASTERS_M = 12
const PRELIM_ALL = 20, MASTERS_F = 22                 // gender-0 prelim (2026 V9 .smb) → F final
const RELAY_PRE = 30, RELAY_MASTERS = 31
// Age groups
const MAS_25 = 120, MAS_30 = 121, MAS_75 = 122
const MASF_25 = 220
const R_100 = 310, R_140 = 311

function seed(db: any) {
  db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEETVALUES', 'AGEDATE=D;${SEASON}1231\r\n')`)
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (1, 100, 'Free', 1, 1)`)
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (2, 50, 'Obstacles', 1, 1)`)
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (3, 200, 'Relay', 4, 1)`)
  db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course, lanemin, lanemax) VALUES (1, 1, 'S1', 1, 1, 4)`)
  const ev = (id: number, style: number, num: number, gender: number, round: number, masters: string, prev: number | null = null) =>
    db.prepare(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, masters, sortcode, internalevent, preveventid)
                VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'F', ?)`).run(id, style, num, gender, round, masters, num, prev)
  ev(PRELIM_M, 1, 1, 1, 2, 'F')
  ev(FINAL_M, 1, 1, 1, 9, 'F', PRELIM_M)
  ev(MASTERS_M, 1, 100, 1, 1, 'T')
  ev(PRELIM_ALL, 2, 2, 0, 2, 'F')
  ev(MASTERS_F, 2, 101, 2, 1, 'T')
  ev(RELAY_PRE, 3, 3, 3, 2, 'F')
  ev(RELAY_MASTERS, 3, 102, 3, 1, 'T')
  const ag = (id: number, eventId: number, min: number, max: number, sort: number) =>
    db.prepare(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, gender, sortcode) VALUES (?, ?, ?, ?, 0, ?)`)
      .run(id, eventId, min, max, sort)
  ag(100, PRELIM_M, 15, 18, 1); ag(101, PRELIM_M, 19, -1, 2); ag(102, PRELIM_M, 25, 29, 3); ag(103, PRELIM_M, 30, 34, 4)
  ag(110, FINAL_M, 15, 18, 1); ag(111, FINAL_M, 19, -1, 2)
  ag(MAS_25, MASTERS_M, 25, 29, 1); ag(MAS_30, MASTERS_M, 30, 34, 2); ag(MAS_75, MASTERS_M, 75, 99, 3)
  ag(200, PRELIM_ALL, 19, -1, 1)
  ag(MASF_25, MASTERS_F, 25, 29, 1)
  ag(300, RELAY_PRE, 0, -1, 1)
  ag(R_100, RELAY_MASTERS, 100, 139, 1); ag(R_140, RELAY_MASTERS, 140, 179, 2)
  db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'TST', 'Test Club', 'CAN')`)
}

let nextResult = 1000
function athlete(db: any, id: number, opts: { age: number; gender?: number; x?: boolean; birthdate?: string | null }) {
  db.prepare(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, handicapex)
              VALUES (?, 1, 'F', ?, ?, ?, 'CAN', ?)`)
    .run(id, `A${id}`, opts.gender ?? 1, opts.birthdate === undefined ? born(opts.age) : opts.birthdate, opts.x ? 'X' : null)
}
function swim(db: any, athleteId: number, eventId: number, agegroupId: number, ms: number | null, status: number | null = null) {
  const id = nextResult++
  db.prepare(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, lane, swimtime, resultstatus)
              VALUES (?, ?, ?, ?, 1, 1, ?, ?)`).run(id, athleteId, eventId, agegroupId, ms, status)
  return id
}

describe.each(BACKENDS)('transferMastersToFinals [%s]', (kind) => {
  async function withDb(fn: (db: any) => void) {
    if (kind === 'sqlite') {
      const { db, cleanup } = createTestDb()
      try { seed(db); fn(db) } finally { cleanup() }
    } else {
      const { db, cleanup } = await createPgTestDb()
      try { seed(db); fn(db) } finally { await cleanup() }
    }
  }

  it('moves X swimmers into their 5-year group with time and status; Open swimmers stay', () => withDb(db => {
    athlete(db, 1, { age: 27, x: true })
    athlete(db, 2, { age: 31, x: true })
    athlete(db, 3, { age: 33, x: true })
    athlete(db, 4, { age: 28 })            // 25+ but swims Open: stays
    athlete(db, 5, { age: 17 })
    const r1 = swim(db, 1, PRELIM_M, 102, 61000)
    const r2 = swim(db, 2, PRELIM_M, 103, 59000)
    const r3 = swim(db, 3, PRELIM_M, 103, null, 3)    // DNS
    const r4 = swim(db, 4, PRELIM_M, 101, 58000)
    const r5 = swim(db, 5, PRELIM_M, 100, 62000)
    db.exec(`INSERT INTO split (swimresultid, distance, swimtime) VALUES (${r1}, 50, 29000)`)

    const res = transferMastersToFinals({ dryRun: false }, db)
    expect(res.moves).toHaveLength(3)
    expect(res.skipped).toEqual([])
    expect(res.finals).toEqual([{ finalEventId: MASTERS_M, finalEventNumber: 100, prelimEventNumbers: [1], count: 3 }])

    const row = (id: number) => db.prepare(`SELECT swimeventid, agegroupid, swimtime, resultstatus, heatid, lane FROM swimresult WHERE swimresultid = ?`).get(id)
    expect(row(r1)).toMatchObject({ swimeventid: MASTERS_M, agegroupid: MAS_25, swimtime: 61000 })
    expect(row(r2)).toMatchObject({ swimeventid: MASTERS_M, agegroupid: MAS_30, swimtime: 59000 })
    expect(row(r3)).toMatchObject({ swimeventid: MASTERS_M, agegroupid: MAS_30, resultstatus: 3 })
    expect(row(r4)).toMatchObject({ swimeventid: PRELIM_M, agegroupid: 101 })
    expect(row(r5)).toMatchObject({ swimeventid: PRELIM_M })
    // Splits travel with the row
    expect(db.prepare(`SELECT COUNT(*) AS c FROM split WHERE swimresultid = ?`).get(r1).c).toEqual(kind === 'pg' ? '1' : 1)

    // New heat(s) on the final, lanes from the session (1-4), age group then time
    const placed = db.prepare(`SELECT r.swimresultid, h.heatnumber, r.lane FROM swimresult r JOIN heat h ON h.heatid = r.heatid
                               WHERE r.swimeventid = ? ORDER BY h.heatnumber, r.lane`).all(MASTERS_M)
    expect(placed.map((p: any) => p.swimresultid)).toEqual([r1, r2, r3])
    expect(placed.map((p: any) => p.lane)).toEqual([1, 2, 3])
    expect(res.heatsCreated).toBe(1)
  }))

  it('dry run writes nothing, and a second run moves nothing', () => withDb(db => {
    athlete(db, 1, { age: 27, x: true })
    const r1 = swim(db, 1, PRELIM_M, 102, 61000)
    const plan = transferMastersToFinals({ dryRun: true }, db)
    expect(plan.moves.map(m => m.id)).toEqual([r1])
    expect(db.prepare(`SELECT swimeventid FROM swimresult WHERE swimresultid = ?`).get(r1).swimeventid).toBe(PRELIM_M)
    expect(db.prepare(`SELECT COUNT(*) AS c FROM heat WHERE swimeventid = ?`).get(MASTERS_M).c).toEqual(kind === 'pg' ? '0' : 0)

    transferMastersToFinals({ dryRun: false }, db)
    const again = transferMastersToFinals({ dryRun: false }, db)
    expect(again.moves).toEqual([])
    expect(again.heatsCreated).toBe(0)
  }))

  it('fills lanes and opens new heats after the final’s last heat', () => withDb(db => {
    db.prepare(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (5000, ?, 1, 2, 100)`).run(MASTERS_M)
    for (let i = 1; i <= 5; i++) { athlete(db, i, { age: 26, x: true }); swim(db, i, PRELIM_M, 102, 60000 + i) }
    const res = transferMastersToFinals({ dryRun: false }, db)
    expect(res.heatsCreated).toBe(2)
    const heats = db.prepare(`SELECT h.heatnumber, COUNT(*) AS n FROM swimresult r JOIN heat h ON h.heatid = r.heatid
                              WHERE r.swimeventid = ? GROUP BY h.heatnumber ORDER BY h.heatnumber`).all(MASTERS_M)
    expect(heats.map((h: any) => [Number(h.heatnumber), Number(h.n)])).toEqual([[2, 4], [3, 1]])
  }))

  it('a gender-0 prelim pairs by the swimmer’s gender', () => withDb(db => {
    athlete(db, 1, { age: 26, gender: 2, x: true })
    athlete(db, 2, { age: 26, gender: 1, x: true })   // no men's Masters final for this race
    const rf = swim(db, 1, PRELIM_ALL, 200, 40000)
    const rm = swim(db, 2, PRELIM_ALL, 200, 38000)
    const res = transferMastersToFinals({ dryRun: false }, db)
    expect(res.moves.map(m => m.id)).toEqual([rf])
    expect(db.prepare(`SELECT swimeventid, agegroupid FROM swimresult WHERE swimresultid = ?`).get(rf))
      .toMatchObject({ swimeventid: MASTERS_F, agegroupid: MASF_25 })
    expect(res.skipped).toEqual([expect.objectContaining({ id: rm, reason: 'no-final', prelimEventNumber: 2 })])
  }))

  it('skips, and reports, a swimmer with no age group or no birthdate', () => withDb(db => {
    athlete(db, 1, { age: 50, x: true })                       // no 50-54 group
    athlete(db, 2, { age: 0, x: true, birthdate: null })
    const r1 = swim(db, 1, PRELIM_M, 101, 70000)
    const r2 = swim(db, 2, PRELIM_M, 101, 70000)
    const res = transferMastersToFinals({ dryRun: false }, db)
    expect(res.moves).toEqual([])
    expect(res.skipped.map(s => [s.id, s.reason]).sort()).toEqual([[r1, 'no-age-group'], [r2, 'no-age']].sort())
    expect(db.prepare(`SELECT swimeventid FROM swimresult WHERE swimresultid = ?`).get(r1).swimeventid).toBe(PRELIM_M)
  }))

  it('moves a relay when every member is X, by age sum, with its members', () => withDb(db => {
    const ages = [30, 32, 35, 40] // sum 137 → 100-139
    ages.forEach((a, i) => athlete(db, 10 + i, { age: a, x: true }))
    athlete(db, 20, { age: 30 })
    const relay = (id: number, members: number[]) => {
      db.prepare(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, heatid, lane, name, gender, teamnumber, swimtime)
                  VALUES (?, 1, ?, 300, 1, 1, ?, 3, ?, 150000)`).run(id, RELAY_PRE, `TST ${id}`, id)
      members.forEach((a, i) => db.prepare(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (?, ?, ?)`).run(id, i + 1, a))
    }
    relay(7001, [10, 11, 12, 13])
    relay(7002, [10, 11, 12, 20])   // one non-Masters member: stays
    const res = transferMastersToFinals({ dryRun: false }, db)
    expect(res.moves).toEqual([expect.objectContaining({ kind: 'relay', id: 7001, ageGroupId: R_100, finalEventId: RELAY_MASTERS })])
    expect(db.prepare(`SELECT swimeventid, agegroupid FROM relay WHERE relayid = 7001`).get())
      .toMatchObject({ swimeventid: RELAY_MASTERS, agegroupid: R_100 })
    expect(db.prepare(`SELECT swimeventid FROM relay WHERE relayid = 7002`).get().swimeventid).toBe(RELAY_PRE)
    expect(db.prepare(`SELECT COUNT(*) AS c FROM relayposition WHERE relayid = 7001`).get().c).toEqual(kind === 'pg' ? '4' : 4)
  }))
})
