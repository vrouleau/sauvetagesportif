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
 * Two age groups with the same ages on one event. Splash places swims by age, not
 * by agegroup id, so it lists every athlete under both and its results report
 * prints each bracket twice (Nov 2026 test meet: an entries LXF carried 15-18 /
 * 19+ twice per event). The LXF import keeps the first and points entries at it;
 * creating or editing into a twin is refused.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb } from './helpers'
import { createAgeGroup, updateAgeGroup, ageRangeKey } from '../src/main/db'
import { importLenex, writeZipSingleEntry } from '../src/main/lenex'

beforeAll(() => {
  const userData = join(tmpdir(), 'sauvetagemeet-test-duplicate-age-groups')
  mkdirSync(userData, { recursive: true })
  process.env.TEST_USER_DATA = userData
})

type Db = ReturnType<typeof createTestDb>['db']

describe('ageRangeKey', () => {
  it('treats every Open spelling as one range', () => {
    expect(ageRangeKey(19, -1)).toBe(ageRangeKey(19, 99))
    expect(ageRangeKey(19, null)).toBe(ageRangeKey(19, -1))
    expect(ageRangeKey(15, 18)).not.toBe(ageRangeKey(15, 17))
  })
})

/** The test meet's event 2 as the entries LXF carried it: 15-18, 19+, 15-18, 19+. */
const LEF = `<?xml version="1.0" encoding="utf-8"?>
<LENEX version="3.0"><MEETS><MEET name="Invitation" city="Montreal" course="LCM">
  <AGEDATE value="2026-12-31" type="DATE" />
  <SESSIONS><SESSION number="1" date="2026-11-28" course="LCM"><EVENTS>
    <EVENT eventid="2" number="2" order="1" gender="ALL" round="TIM" preveventid="-1">
      <SWIMSTYLE stroke="UNKNOWN" distance="200" relaycount="1" swimstyleid="503" name="200 m Nage avec obstacles" />
      <AGEGROUPS>
        <AGEGROUP agegroupid="1" agemin="15" agemax="18" />
        <AGEGROUP agegroupid="2" agemin="19" agemax="-1" />
        <AGEGROUP agegroupid="3" agemin="15" agemax="18" />
        <AGEGROUP agegroupid="4" agemin="19" agemax="99" />
      </AGEGROUPS>
    </EVENT>
  </EVENTS></SESSION></SESSIONS>
  <CLUBS><CLUB name="Club" code="CLB" nation="CAN" clubid="1"><ATHLETES>
    <ATHLETE athleteid="11" firstname="Jonathan" lastname="Girard-Gauthier" birthdate="2010-05-17" gender="M">
      <ENTRIES><ENTRY eventid="2" agegroupid="3" entrytime="00:03:24.04" /></ENTRIES></ATHLETE>
    <ATHLETE athleteid="12" firstname="Sandra" lastname="Laurendeau" birthdate="1997-04-20" gender="F">
      <ENTRIES><ENTRY eventid="2" agegroupid="4" entrytime="00:03:26.15" /></ENTRIES></ATHLETE>
  </ATHLETES></CLUB></CLUBS>
</MEET></MEETS></LENEX>`

describe('LXF import', () => {
  it('creates each age range once per event and points entries at the kept group', () => {
    const { db, cleanup } = createTestDb()
    const lxf = join(tmpdir(), `dup-ag-${process.pid}-${Date.now()}.lxf`)
    try {
      writeZipSingleEntry(lxf, 'meet.lef', LEF)
      const summary = importLenex(lxf, db)
      expect(summary.errors).toEqual([])
      expect(summary.ageGroupsMerged).toBe(2)

      const ags = db.prepare(`SELECT agegroupid FROM agegroup WHERE swimeventid=2 ORDER BY sortcode`).all() as { agegroupid: number }[]
      expect(ags.map(a => a.agegroupid)).toEqual([1, 2])

      const entries = db.prepare(`
        SELECT a.lastname, r.agegroupid FROM swimresult r JOIN athlete a USING (athleteid) ORDER BY a.lastname
      `).all() as { lastname: string; agegroupid: number }[]
      expect(entries).toEqual([
        { lastname: 'Girard-Gauthier', agegroupid: 1 },
        { lastname: 'Laurendeau', agegroupid: 2 },
      ])
    } finally {
      cleanup()
    }
  })
})

function seedEvent(db: Db) {
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount) VALUES (503, 200, 'Obstacles', 1)`)
  db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Samedi', 1)`)
  db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (2, 1, 503, 2, 0, 1, 'F')`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (3, 2, '', 15, 18, 0, 1)`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (4, 2, '', 19, -1, 0, 2)`)
}

describe('creating and editing age groups', () => {
  it('refuses a twin of an existing range, Open included', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seedEvent(db)
      await expect(createAgeGroup(2, '', 19, 99, 'ALL', db)).rejects.toThrow()
      await expect(createAgeGroup(2, '', 19, null, 'ALL', db)).rejects.toThrow()
      await createAgeGroup(2, '', 13, 14, 'ALL', db)
      expect((db.prepare(`SELECT COUNT(*) AS n FROM agegroup WHERE swimeventid=2`).get() as { n: number }).n).toBe(3)
    } finally {
      cleanup()
    }
  })

  it('refuses editing into a twin, but an existing pair stays editable', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seedEvent(db)
      await expect(updateAgeGroup(4, { agemin: 15, agemax: 18 }, db)).rejects.toThrow()
      // Older data with a twin pair: the survivor can still be renamed
      db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (5, 2, '', 15, 18, 2, 3)`)
      await updateAgeGroup(3, { name: 'Junior', agemin: 15, agemax: 18 }, db)
      expect((db.prepare(`SELECT name FROM agegroup WHERE agegroupid=3`).get() as { name: string }).name).toBe('Junior')
    } finally {
      cleanup()
    }
  })
})
