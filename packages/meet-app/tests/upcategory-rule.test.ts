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
 * Registration category rule (rulebook Octobre 2026 §1.4, issue #152): own category, or
 * one category up when the meet allows it (MEETVALUES ALLOWUPCATEGORY), never down —
 * applied to late entries, the registration group choice and the "off category" list.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb } from './helpers'
import { addLateEntry, pickAgeGroupForAthlete, listOffCategoryEntries } from '../src/main/db'

beforeAll(() => {
  const userData = join(tmpdir(), 'sauvetagemeet-test-upcategory-rule')
  mkdirSync(userData, { recursive: true })
  process.env.TEST_USER_DATA = userData
})

type Db = ReturnType<typeof createTestDb>['db']

/**
 * Age date 2026-12-31. Event 1 has 13-14, 15-18 and 19+; event 2 only 15-18.
 * Athletes: 1 = 14 (born 2012), 2 = 13 (born 2013), 3 = 16 (born 2010).
 */
function seed(db: Db, allowUp: boolean | null) {
  const mv = ['AGEDATE=D;20261231000000000']
  if (allowUp !== null) mv.push(`ALLOWUPCATEGORY=B;${allowUp ? 'T' : 'F'}`)
  db.prepare(`INSERT INTO bsglobal (name, data) VALUES ('AGEDATE', 'D;20261231000000000')`).run()
  db.prepare(`INSERT INTO bsglobal (name, data) VALUES ('MEETVALUES', ?)`).run(mv.join('\r\n'))
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount) VALUES (1, 100, 'Freestyle', 1)`)
  db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
  db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (1, 1, 1, 1, 2, 1, 'F')`)
  db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (2, 1, 1, 2, 2, 2, 'F')`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (5, 1, '13-14', 13, 14, 2, 1)`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (10, 1, '15-18', 15, 18, 2, 2)`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (20, 1, '19+', 19, -1, 2, 3)`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (30, 2, '15-18', 15, 18, 2, 1)`)
  db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'TST', 'Test Club')`)
  db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (1, 1, 'Quatorze', 'Ans', 2, '2012-06-01')`)
  db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (2, 1, 'Treize', 'Ans', 2, '2013-06-01')`)
  db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (3, 1, 'Seize', 'Ans', 2, '2010-06-01')`)
  db.exec(`INSERT INTO heat (heatid, swimeventid, agegroupid, heatnumber, racestatus) VALUES (200, 2, 30, 1, 4)`)
}

const groupOf = (db: Db, id: number) =>
  (db.prepare('SELECT agegroupid FROM swimresult WHERE swimresultid=?').get(id) as { agegroupid: number }).agegroupid

describe('late entry into an event without the athlete\'s own category', () => {
  it('goes one category up when the meet allows it (absent key = allowed)', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seed(db, null)
      expect(groupOf(db, await addLateEntry(1, 2, 200, 1, 30000, db))).toBe(30)
    } finally { cleanup() }
  })

  it('is refused when up-categorization is off', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seed(db, false)
      await expect(addLateEntry(1, 2, 200, 1, 30000, db)).rejects.toThrow(/No age category/)
    } finally { cleanup() }
  })

  it('is refused for a 13-year-old, who may not enter 15-18', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seed(db, true)
      await expect(addLateEntry(2, 2, 200, 1, 30000, db)).rejects.toThrow(/No age category/)
    } finally { cleanup() }
  })
})

describe('pickAgeGroupForAthlete', () => {
  const groups = [
    { agegroupid: 5, name: '13-14', agemin: 13, agemax: 14 },
    { agegroupid: 10, name: '15-18', agemin: 15, agemax: 18 },
    { agegroupid: 20, name: '19+', agemin: 19, agemax: -1 },
  ]
  it('honours an allowed requested category', () => {
    expect(pickAgeGroupForAthlete(groups, 14, true, '15-18')?.agegroupid).toBe(10)
  })
  it('falls back to the athlete\'s own group for a forbidden request', () => {
    expect(pickAgeGroupForAthlete(groups, 14, false, '15-18')?.agegroupid).toBe(5)
    expect(pickAgeGroupForAthlete(groups, 13, true, '15-18')?.agegroupid).toBe(5)
    expect(pickAgeGroupForAthlete(groups, 16, true, '13-14')?.agegroupid).toBe(10) // never down
  })
  it('keeps the old behaviour without a birthdate', () => {
    expect(pickAgeGroupForAthlete(groups, null, false, 'Open')?.agegroupid).toBe(20)
    expect(pickAgeGroupForAthlete(groups, null, false)?.agegroupid).toBe(5)
  })
})

describe('listOffCategoryEntries', () => {
  it('lists individual entries outside the athlete\'s own category', () => {
    const { db, cleanup } = createTestDb()
    try {
      seed(db, true)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (1001, 1, 1, 10)`) // 14 in 15-18
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (1002, 3, 1, 10)`) // 16 in 15-18
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (1003, 2, 1, 5)`)  // 13 in 13-14
      const list = listOffCategoryEntries(db)
      expect(list).toEqual([
        { athlete: 'ANS, Quatorze', club: 'TST', event: '1. Freestyle', category: '15-18', own: '13-14' },
      ])
    } finally { cleanup() }
  })
})

// ── Shifted birth year from team-app's `.upcategory` LXF entry (#150) ──────────

import { tmpdir as tmpdir2 } from 'node:os'
import { unlinkSync } from 'node:fs'
import { importLenex, writeZipEntries } from '../src/main/lenex'
import { readShiftedBirthdates, realBirthdateOf } from '../src/main/db'

describe('.upcategory entry (team-app entries LXF)', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0"><MEETS><MEET name="Test Meet" city="Laval" nation="CAN" course="LCM">
  <AGEDATE value="2026-12-31" type="DATE" />
  <SESSIONS><SESSION number="1" name="Session 1"><EVENTS>
    <EVENT eventid="1" number="2" gender="F" round="TIM">
      <SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" name="200 m Obstacles" />
      <AGEGROUPS>
        <AGEGROUP agegroupid="1" agemin="13" agemax="14" />
        <AGEGROUP agegroupid="2" agemin="15" agemax="18" />
      </AGEGROUPS>
    </EVENT>
  </EVENTS></SESSION></SESSIONS>
  <CLUBS><CLUB name="Test Club" code="TST" nation="CAN"><ATHLETES>
    <ATHLETE athleteid="77" firstname="Alice" lastname="Dufort" gender="F" birthdate="2011-01-11">
      <ENTRIES><ENTRY eventid="1" agegroupid="2" /></ENTRIES>
    </ATHLETE>
  </ATHLETES></CLUB></CLUBS>
</MEET></MEETS></LENEX>`

  it('is stored on import and flags the athlete while the stored date is the shifted one', () => {
    const { db, cleanup } = createTestDb()
    const path = join(tmpdir2(), `upcat-${Date.now()}.lxf`)
    try {
      writeZipEntries(path, [
        ['meet.lef', xml],
        ['.upcategory', JSON.stringify({ '77': { birthdate: '2012-01-11', shifted: '2011-01-11' } })],
      ])
      importLenex(path, db)
      const ath = db.prepare(`SELECT externalid, birthdate FROM athlete WHERE lastname = 'Dufort'`).get() as
        { externalid: string; birthdate: string }
      const shifted = readShiftedBirthdates(db)
      expect(realBirthdateOf(shifted, ath.externalid, ath.birthdate)).toBe('2012-01-11')
      // Once the stored date no longer is the shifted one, nothing is flagged
      expect(realBirthdateOf(shifted, ath.externalid, '2012-01-11')).toBeNull()
    } finally {
      cleanup()
      try { unlinkSync(path) } catch {}
    }
  })
})
