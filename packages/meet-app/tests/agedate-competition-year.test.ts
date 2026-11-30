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

// Default AGEDATE = Dec 31 of the competition's year (rulebook §1.1, #157):
// it follows the first session's date's year always; only the month-day the
// organizer typed is kept (and is the one getSeasonYear uses).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDb } from './helpers'
import type Database from 'better-sqlite3'

const { dbState } = vi.hoisted(() => ({ dbState: { db: null as unknown } }))
vi.mock('../src/main/connectionManager', () => ({
  isPgConnected: () => false,
  getDb: () => dbState.db,
  closeDb: () => {},
}))

const {
  competitionYear, setDefaultAgeDate, readMeetValues, setMeetValues,
  createSession, updateSession, deleteSession, flushMeet,
} = await import('../src/main/db')
const { getSeasonYear } = await import('../src/main/ageGroupRules')

const THIS_YEAR = new Date().getFullYear()

describe('AGEDATE follows the competition year', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    dbState.db = db
  })

  afterEach(() => {
    dbState.db = null
    cleanup()
  })

  const ageDate = () => readMeetValues(db)['AGEDATE']

  it('falls back to this year without a dated session', async () => {
    await flushMeet()
    expect(competitionYear(db)).toBe(THIS_YEAR)
    expect(ageDate()).toBe(`${THIS_YEAR}1231000000000`)
  })

  it('takes the first session date', async () => {
    const a = await createSession('A', 1)
    const b = await createSession('B', 2)
    await updateSession(a, { startdate: '2027-01-23' })
    await updateSession(b, { startdate: '2026-12-30' })
    expect(competitionYear(db)).toBe(2026)
  })

  it('moves a default AGEDATE when the session date changes, and back', async () => {
    const id = await createSession('A', 1)
    setDefaultAgeDate(db, THIS_YEAR)
    await updateSession(id, { startdate: `${THIS_YEAR + 1}-01-23` })
    expect(ageDate()).toBe(`${THIS_YEAR + 1}1231000000000`)
    expect(getSeasonYear(db)).toBe(THIS_YEAR + 1)
    await updateSession(id, { startdate: null })
    expect(ageDate()).toBe(`${THIS_YEAR}1231000000000`)
  })

  it('keeps the organizer month-day but follows the session year', async () => {
    const id = await createSession('A', 1)
    setMeetValues({ AGEDATE: { type: 'D', value: `${THIS_YEAR}0901000000000` } })
    expect(getSeasonYear(db)).toBe(THIS_YEAR)  // the edit reaches bsglobal.AGEDATE
    await updateSession(id, { startdate: `${THIS_YEAR + 1}-01-23` })
    expect(ageDate()).toBe(`${THIS_YEAR + 1}0901000000000`)
    await updateSession(id, { startdate: null })
    expect(ageDate()).toBe(`${THIS_YEAR}0901000000000`)
  })

  it('leaves AGEDATE alone when another session field changes', async () => {
    const id = await createSession('A', 1)
    setDefaultAgeDate(db, THIS_YEAR - 3)
    await updateSession(id, { name: 'Renamed' })
    expect(ageDate()).toBe(`${THIS_YEAR - 3}1231000000000`)
  })

  it('falls back when the dated session is deleted', async () => {
    const id = await createSession('A', 1)
    setDefaultAgeDate(db, THIS_YEAR)
    await updateSession(id, { startdate: `${THIS_YEAR + 1}-01-23` })
    await deleteSession(id)
    expect(ageDate()).toBe(`${THIS_YEAR}1231000000000`)
  })
})
