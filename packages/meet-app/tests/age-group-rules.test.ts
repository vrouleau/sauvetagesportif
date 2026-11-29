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
 * Tests for age-group reference-date resolution, per Règlements des
 * compétitions de sauvetage sportif au Québec (Édition octobre 2026),
 * §1.1: every category uses age on 31 décembre.
 */
import { describe, it, expect } from 'vitest'
import { resolveMatchingAge, getSeasonYear } from '../src/main/ageGroupRules'
import { createTestDb } from './helpers'

describe('resolveMatchingAge', () => {
  it('born 2012-11-15, season 2025 → 13 (13-14)', () => {
    expect(resolveMatchingAge(new Date(2012, 10, 15), 'POOL', 2025)).toBe(13)
  })

  it('born 2013-02-15, season 2025 → 12 (11-12)', () => {
    expect(resolveMatchingAge(new Date(2013, 1, 15), 'POOL', 2025)).toBe(12)
  })

  it('born 2014-12-20: turns 11 before Dec 31 → 11 (no longer locked in 10-, 2026 rulebook)', () => {
    expect(resolveMatchingAge(new Date(2014, 11, 20), 'POOL', 2025)).toBe(11)
  })

  it('born 2015-01-01 → 10 on Dec 31 2025 (10 et moins)', () => {
    expect(resolveMatchingAge(new Date(2015, 0, 1), 'POOL', 2025)).toBe(10)
  })

  it('born 2010-10-15 → 15 (15-18)', () => {
    expect(resolveMatchingAge(new Date(2010, 9, 15), 'POOL', 2025)).toBe(15)
  })

  it('birthday on Dec 31 counts; Jan 1 of next year does not', () => {
    expect(resolveMatchingAge(new Date(2013, 11, 31), 'POOL', 2025)).toBe(12)
    expect(resolveMatchingAge(new Date(2012, 11, 31), 'POOL', 2025)).toBe(13)
  })

  it('pool and beach give the same age', () => {
    const bd = new Date(2012, 11, 1)
    expect(resolveMatchingAge(bd, 'BEACH', 2025)).toBe(resolveMatchingAge(bd, 'POOL', 2025))
  })

  it('is stable across repeated calls for the same season (no wall-clock drift)', () => {
    const birthdate = new Date(2014, 5, 10)
    expect(resolveMatchingAge(birthdate, 'POOL', 2025)).toBe(resolveMatchingAge(birthdate, 'POOL', 2025))
  })
})

describe('getSeasonYear', () => {
  it('reads the year from bsglobal.AGEDATE (Splash D;YYYYMMDDHHMMSSMMM format)', () => {
    const { db, cleanup } = createTestDb()
    try {
      db.prepare(`INSERT INTO bsglobal (name, data) VALUES ('AGEDATE', 'D;20250901000000000')`).run()
      expect(getSeasonYear(db)).toBe(2025)
    } finally {
      cleanup()
    }
  })

  it('falls back to the current year when AGEDATE is not set', () => {
    const { db, cleanup } = createTestDb()
    try {
      expect(getSeasonYear(db)).toBe(new Date().getFullYear())
    } finally {
      cleanup()
    }
  })
})
