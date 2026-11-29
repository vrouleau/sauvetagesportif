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

import { describe, it, expect } from 'vitest'
import {
  computeWidenings, naturalLabel, oleToIsoDate, parseAgeDate, splashAge,
  type AgeGroupRange,
} from '../src/main/splashAgeWidening'

const AGEDATE = '2026-12-31'
const g = (agegroupid: number, agemin: number | null, agemax: number | null, name: string | null = null, swimeventid = 1): AgeGroupRange =>
  ({ agegroupid, swimeventid, agemin, agemax, name })

describe('splashAge', () => {
  it('counts completed years on the age date', () => {
    expect(splashAge('2012-06-15', AGEDATE)).toBe(14)
    expect(splashAge('2011-12-31', AGEDATE)).toBe(15)
    expect(splashAge('2012-01-01', AGEDATE)).toBe(14)
    expect(splashAge('2015-10-15', '2026-09-01')).toBe(10)
    expect(splashAge('2015-10-15', AGEDATE)).toBe(11)
  })
})

describe('naturalLabel', () => {
  it('writes the bracket the way it is printed', () => {
    expect(naturalLabel(15, 18)).toBe('15-18')
    expect(naturalLabel(19, -1)).toBe('19+')
    expect(naturalLabel(19, 99)).toBe('19+')
    expect(naturalLabel(0, 10)).toBe('10-')
    expect(naturalLabel(-1, 10)).toBe('10-')
    expect(naturalLabel(-1, -1)).toBe('Open')
  })
})

describe('computeWidenings', () => {
  it('lowers agemin for an up-categorized athlete and names the group', () => {
    const { widenings, tooOld } = computeWidenings(
      [g(1, 15, 18), g(2, 19, -1)],
      [{ agegroupid: 1, birthdate: '2012-03-01' }, { agegroupid: 1, birthdate: '2010-05-05' }],
      AGEDATE,
    )
    expect(tooOld).toEqual([])
    expect(widenings).toHaveLength(1)
    expect(widenings[0]).toMatchObject({
      agegroupid: 1, from: { agemin: 15, agemax: 18 }, to: { agemin: 14, agemax: 18 },
      newName: '15-18', outsideAges: [14], newOverlaps: [],
    })
  })

  it('lowers agemin by as many years as needed', () => {
    const { widenings } = computeWidenings([g(1, 15, 18)], [{ agegroupid: 1, birthdate: '2014-02-02' }], AGEDATE)
    expect(widenings[0].to).toEqual({ agemin: 12, agemax: 18 })
  })

  it('raises agemax by one year for a 10- athlete picked by age at season start', () => {
    const { widenings, tooOld } = computeWidenings(
      [g(1, 0, 10), g(2, 11, 12)],
      [{ agegroupid: 1, birthdate: '2015-10-15' }],
      AGEDATE,
    )
    expect(tooOld).toEqual([])
    expect(widenings[0]).toMatchObject({ to: { agemin: 0, agemax: 11 }, newName: '10-', newOverlaps: [2] })
  })

  it('does not widen for an athlete more than one year too old, and reports them', () => {
    const { widenings, tooOld } = computeWidenings(
      [g(1, 15, 18)],
      [{ agegroupid: 1, birthdate: '2002-01-01' }],
      AGEDATE,
    )
    expect(widenings).toEqual([])
    expect(tooOld).toEqual([{ agegroupid: 1, swimeventid: 1, agemax: 18, ages: [24] }])
  })

  it('reports overlaps the widening creates with another group of the same event only', () => {
    const { widenings } = computeWidenings(
      [g(1, 13, 14), g(2, 15, 18), g(3, 13, 14, null, 2)],
      [{ agegroupid: 2, birthdate: '2012-06-15' }],
      AGEDATE,
    )
    expect(widenings[0].newOverlaps).toEqual([1])
  })

  it('ignores overlaps with a group of the other gender', () => {
    const { widenings } = computeWidenings(
      [{ ...g(1, 13, 14), gender: 1 }, { ...g(2, 13, 14), gender: 2 }, { ...g(3, 15, 18), gender: 2 }],
      [{ agegroupid: 3, birthdate: '2012-06-15' }],
      AGEDATE,
    )
    expect(widenings[0].newOverlaps).toEqual([2])
  })

  it('keeps an existing name, and skips naming with setName=false', () => {
    const groups = [g(1, 15, 18, '15-18 F')]
    const entrants = [{ agegroupid: 1, birthdate: '2012-06-15' }]
    expect(computeWidenings(groups, entrants, AGEDATE).widenings[0].newName).toBeNull()
    expect(computeWidenings([g(1, 15, 18)], entrants, AGEDATE, { setName: false }).widenings[0].newName).toBeNull()
  })

  it('never touches open bounds or groups whose entrants all fit', () => {
    const { widenings } = computeWidenings(
      [g(1, -1, -1), g(2, 19, -1), g(3, 15, 18)],
      [
        { agegroupid: 1, birthdate: '2016-01-01' },
        { agegroupid: 2, birthdate: '1950-01-01' },
        { agegroupid: 3, birthdate: '2010-01-01' },
      ],
      AGEDATE,
    )
    expect(widenings).toEqual([])
  })

  it('is idempotent: widening the widened groups again changes nothing', () => {
    const entrants = [{ agegroupid: 1, birthdate: '2012-06-15' }]
    const first = computeWidenings([g(1, 15, 18)], entrants, AGEDATE).widenings[0]
    const again = computeWidenings([g(1, first.to.agemin, first.to.agemax, first.newName)], entrants, AGEDATE)
    expect(again.widenings).toEqual([])
  })
})

describe('date helpers', () => {
  it('converts OLE dates and AGEDATE strings', () => {
    expect(oleToIsoDate(46387)).toBe('2026-12-31')
    expect(oleToIsoDate(-36522)).toBeNull()
    expect(oleToIsoDate(null)).toBeNull()
    expect(parseAgeDate('D;20261231000000000')).toBe('2026-12-31')
    expect(parseAgeDate('20261231')).toBe('2026-12-31')
    expect(parseAgeDate('')).toBeNull()
  })
})
