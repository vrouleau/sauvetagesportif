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
  naturalAgeCode, upCategoryFor, allowedAgeCodes, registrationCategories, isUpCategoryAllowed,
} from './ageGroupCode'

describe('naturalAgeCode', () => {
  it('maps an age to its own category', () => {
    expect(naturalAgeCode(8)).toBe('10-')
    expect(naturalAgeCode(10)).toBe('10-')
    expect(naturalAgeCode(11)).toBe('11-12')
    expect(naturalAgeCode(14)).toBe('13-14')
    expect(naturalAgeCode(18)).toBe('15-18')
    expect(naturalAgeCode(19)).toBe('Open')
    expect(naturalAgeCode(null)).toBeNull()
    expect(naturalAgeCode(Number.NaN)).toBeNull()
  })
})

describe('upCategoryFor (rulebook §1.4: one category up, never down)', () => {
  it('moves one Junior category up at any age of the lower category', () => {
    expect(upCategoryFor(7)).toBe('11-12')
    expect(upCategoryFor(10)).toBe('11-12')
    expect(upCategoryFor(11)).toBe('13-14')
    expect(upCategoryFor(12)).toBe('13-14')
  })
  it('allows 15-18 only at 14', () => {
    expect(upCategoryFor(13)).toBeNull()
    expect(upCategoryFor(14)).toBe('15-18')
  })
  it('allows Senior only from 15-18 at 18', () => {
    expect(upCategoryFor(15)).toBeNull()
    expect(upCategoryFor(17)).toBeNull()
    expect(upCategoryFor(18)).toBe('Open')
  })
  it('has nothing above Senior', () => {
    expect(upCategoryFor(25)).toBeNull()
    expect(upCategoryFor(null)).toBeNull()
  })
})

describe('allowedAgeCodes', () => {
  it('is the own category plus one up when allowed', () => {
    expect(allowedAgeCodes(14, true)).toEqual(['13-14', '15-18'])
    expect(allowedAgeCodes(13, true)).toEqual(['13-14'])
    expect(allowedAgeCodes(16, true)).toEqual(['15-18'])
  })
  it('is the own category only when the meet turns up-categorization off', () => {
    expect(allowedAgeCodes(14, false)).toEqual(['13-14'])
    expect(allowedAgeCodes(10, false)).toEqual(['10-'])
  })
  it('keeps Masters available to Senior athletes', () => {
    expect(allowedAgeCodes(35, true)).toEqual(['Open', 'Masters'])
    expect(allowedAgeCodes(35, false)).toEqual(['Open', 'Masters'])
  })
  it('does not restrict when the age is unknown', () => {
    expect(allowedAgeCodes(null, true)).toBeNull()
  })
})

describe('registrationCategories (the individual-entry dropdown)', () => {
  const all = ['10-', '11-12', '13-14', '15-18', 'Open']
  it('never offers a younger category', () => {
    expect(registrationCategories(all, 16, true)).toEqual(['15-18'])
    expect(registrationCategories(all, 12, true)).toEqual(['11-12', '13-14'])
  })
  it('keeps the category the athlete is already registered in', () => {
    expect(registrationCategories(all, 16, true, 'Open')).toEqual(['15-18', 'Open'])
  })
  it('offers nothing in a Senior-only meet for a 15-18 athlete when off', () => {
    expect(registrationCategories(['Open'], 18, false)).toEqual([])
    expect(registrationCategories(['Open'], 18, true)).toEqual(['Open'])
    expect(registrationCategories(['Open'], 16, true)).toEqual([])
  })
  it('offers every available category when the age is unknown', () => {
    expect(registrationCategories(all, null, false)).toEqual(all)
  })
})

describe('isUpCategoryAllowed', () => {
  it('is on unless the key says F or 0', () => {
    expect(isUpCategoryAllowed({})).toBe(true)
    expect(isUpCategoryAllowed(null)).toBe(true)
    expect(isUpCategoryAllowed({ ALLOWUPCATEGORY: 'T' })).toBe(true)
    expect(isUpCategoryAllowed({ ALLOWUPCATEGORY: 'F' })).toBe(false)
    expect(isUpCategoryAllowed({ ALLOWUPCATEGORY: 'B;F' })).toBe(false)
    expect(isUpCategoryAllowed({ ALLOWUPCATEGORY: '0' })).toBe(false)
  })
})
