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
 * Up-categorized athlete, team-app -> meet-app -> team-app (#150): the meet-app
 * step. Reads team-app's committed entries export, records times, and checks the
 * results export against the committed file team-app's test imports next
 * (packages/team-app/tests/unit/test_roundtrip_upcategory.py explains the chain and
 * how to regenerate: UPDATE_GOLDEN=1 rewrites results.lxf).
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { mkdirSync, unlinkSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDb } from './helpers'
import { importLenex, exportLenexResults, readZipEntries } from '../src/main/lenex'
import { readShiftedBirthdates, realBirthdateOf } from '../src/main/db'

const GOLDEN = join(__dirname, '../../team-app/tests/fixtures/roundtrip_upcategory')
const UPDATE = process.env.UPDATE_GOLDEN === '1'

beforeAll(() => {
  const userData = join(tmpdir(), 'sauvetagemeet-test-roundtrip-upcategory')
  mkdirSync(userData, { recursive: true })
  process.env.TEST_USER_DATA = userData
})

/** Zip entries as text, by name: zip timestamps differ between runs, contents must not. */
function contents(path: string): Record<string, string> {
  return Object.fromEntries([...readZipEntries(path)].map(([n, b]) => [n, b.toString('utf8')]).sort())
}

describe('round trip of an up-categorized athlete', () => {
  it('imports team-app\'s entries and exports the results team-app expects', () => {
    const { db, cleanup } = createTestDb()
    const out = join(tmpdir(), `roundtrip-upcat-${process.pid}-${Date.now()}.lxf`)
    try {
      const summary = importLenex(join(GOLDEN, 'entries.lxf'), db)
      expect(summary.errors).toEqual([])

      // Dufort arrives one year older, in 15-18, and is flagged as shifted
      const dufort = db.prepare(`SELECT athleteid, externalid, birthdate FROM athlete WHERE lastname='Dufort'`).get() as
        { athleteid: number; externalid: string; birthdate: string }
      expect(realBirthdateOf(readShiftedBirthdates(db), dufort.externalid, dufort.birthdate)).toBe('2012-01-11')
      const groups = db.prepare(`
        SELECT a.lastname, ag.agemin, ag.agemax FROM swimresult r
        JOIN athlete a USING (athleteid) JOIN agegroup ag ON ag.agegroupid = r.agegroupid ORDER BY a.lastname
      `).all()
      expect(groups).toEqual([
        { lastname: 'David', agemin: 15, agemax: 18 },
        { lastname: 'Dufort', agemin: 15, agemax: 18 },
      ])

      // Race: one official heat, Dufort 2:46.68 lane 3, David 2:41.23 lane 4
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus) VALUES (900, 2, 1, 5)`)
      const time = db.prepare(`UPDATE swimresult SET heatid=900, lane=?, swimtime=? WHERE athleteid=?`)
      time.run(3, 166680, dufort.athleteid)
      const david = db.prepare(`SELECT athleteid FROM athlete WHERE lastname='David'`).get() as { athleteid: number }
      time.run(4, 161230, david.athleteid)

      exportLenexResults(out, db)
      const golden = join(GOLDEN, 'results.lxf')
      if (UPDATE) copyFileSync(out, golden)
      expect(contents(out), 'meet-app\'s results export changed: if intended, regenerate the round-trip golden files').toEqual(contents(golden))
      // What team-app gets back: the shifted birthdate, which its import matches to the real member
      expect(contents(out)['meet.lef'] ?? Object.values(contents(out)).find(x => x.includes('<LENEX'))).toContain('birthdate="2011-01-11"')
    } finally {
      cleanup()
      try { unlinkSync(out) } catch { /* not written */ }
    }
  })
})
