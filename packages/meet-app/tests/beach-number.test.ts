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
 * Tests for beach number generation.
 *
 * - Property-based tests: **Validates: Requirements 2.5, 3.2, 3.4, 4.5**
 * - Unit tests for sequence numbering: **Validates: Requirements 3.1, 3.2, 3.4, 3.5**
 * - Unit tests for late arrival: **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5**
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import * as fc from 'fast-check'
import { createTestDb, createPgTestDb, isPgTestAvailable, resetTestDb, type TestBackendKind } from './helpers'
import { generateBeachNumbers, assignLateBeachNumber } from '../src/main/beachNumber'
import type Database from 'better-sqlite3'
import type { DbBackend } from '../src/main/dbBackend'

// ── Shared Helpers ────────────────────────────────────────────────────────────

/** Insert clubs and athletes into the DB, with swimresult entries to make them "registered". */
function populateDb(
  db: Database.Database,
  clubs: Array<{ code: string; name: string; athletes: Array<{ firstname: string; lastname: string }> }>
) {
  let clubId = 1
  let athleteId = 1
  let swimresultId = 1

  db.exec(`INSERT OR IGNORE INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (1, 100, 'Freestyle', 1, 1)`)
  db.exec(`INSERT OR IGNORE INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
  db.exec(`INSERT OR IGNORE INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 1, 1, 1, 5, 1, 'F')`)

  const insertClub = db.prepare(`INSERT INTO club (clubid, code, name) VALUES (?, ?, ?)`)
  // gender=1 (M) for every generated athlete — the property tests below only assert
  // determinism/uniqueness/idempotency, never the literal category code, so a fixed
  // sex is enough; it just needs to be a valid one for categoryCodeFor() to resolve.
  const insertAthlete = db.prepare(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender) VALUES (?, ?, ?, ?, 1)`)
  const insertResult = db.prepare(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid) VALUES (?, ?, ?)`)

  for (const club of clubs) {
    insertClub.run(clubId, club.code, club.name)
    for (const athlete of club.athletes) {
      insertAthlete.run(athleteId, clubId, athlete.firstname, athlete.lastname)
      insertResult.run(swimresultId, athleteId, 1)
      athleteId++
      swimresultId++
    }
    clubId++
  }
}

/** Read all assigned beach numbers from the DB. */
function getAllBeachNumbers(db: Database.Database): Array<{ athleteid: number; nameprefix: string }> {
  return db.prepare(`
    SELECT athleteid, nameprefix FROM athlete
    WHERE nameprefix IS NOT NULL AND nameprefix != ''
    ORDER BY athleteid
  `).all() as Array<{ athleteid: number; nameprefix: string }>
}

/** Insert a single club. */
function insertClub(db: Database.Database, clubid: number, code: string, name: string) {
  db.prepare(`INSERT INTO club (clubid, code, name) VALUES (?, ?, ?)`).run(clubid, code, name)
}

/** Insert a single athlete. Defaults to gender=1 (M) — see categoryCodeFor() in beachNumber.ts,
 *  which requires a valid athlete.gender to resolve a beach-number category. */
function insertAthlete(db: Database.Database, athleteid: number, clubid: number, lastname: string, firstname: string, gender: 1 | 2 = 1) {
  db.prepare(
    `INSERT INTO athlete (athleteid, clubid, lastname, firstname, gender) VALUES (?, ?, ?, ?, ?)`
  ).run(athleteid, clubid, lastname, firstname, gender)
}

/** Insert a swimresult linking an athlete. */
function insertSwimresult(db: Database.Database, swimresultid: number, athleteid: number) {
  db.prepare(`INSERT INTO swimresult (swimresultid, athleteid) VALUES (?, ?)`).run(swimresultid, athleteid)
}

/** Get nameprefix for an athlete. */
function getNameprefix(db: Database.Database, athleteid: number): string | null {
  const row = db.prepare(`SELECT nameprefix FROM athlete WHERE athleteid = ?`).get(athleteid) as { nameprefix: string | null } | undefined
  return row?.nameprefix ?? null
}

// ── Arbitraries (for property tests) ──────────────────────────────────────────

/** Generate a club code (1-6 chars, starts with alpha). */
const arbClubCode = fc.stringMatching(/^[A-Za-z][A-Za-z0-9\-]{0,5}$/)

/** Generate an athlete name (non-empty alpha string). */
const arbName = fc.stringMatching(/^[A-Za-z]{1,10}$/)

/** Generate an athlete record. */
const arbAthlete = fc.record({
  firstname: arbName,
  lastname: arbName,
})

/** Generate a club with athletes (1–20 athletes per club to keep tests fast). */
const arbClub = fc.record({
  code: arbClubCode,
  name: arbName,
  athletes: fc.array(arbAthlete, { minLength: 1, maxLength: 20 }),
})

/** Generate a list of clubs (1–10 clubs, ≤26 for no exhaustion errors). */
const arbClubs = fc.array(arbClub, { minLength: 1, maxLength: 10 })

// ── Property Tests ────────────────────────────────────────────────────────────

describe('Beach number generation - Property tests', () => {
  /**
   * Property 1: Determinism
   * Same input clubs/athletes always produce the same beach numbers.
   *
   * **Validates: Requirements 2.5, 3.2**
   */
  it('Property 1: Determinism — same input always produces same beach numbers', () => {
    fc.assert(
      fc.property(arbClubs, (clubs) => {
        const { db: db1, cleanup: cleanup1 } = createTestDb()
        try {
          populateDb(db1, clubs)
          generateBeachNumbers(db1)
          const results1 = getAllBeachNumbers(db1)

          const { db: db2, cleanup: cleanup2 } = createTestDb()
          try {
            populateDb(db2, clubs)
            generateBeachNumbers(db2)
            const results2 = getAllBeachNumbers(db2)

            expect(results1).toEqual(results2)
          } finally {
            cleanup2()
          }
        } finally {
          cleanup1()
        }
      }),
      { numRuns: 20 }
    )
  }, 30_000)

  /**
   * Property 2: Uniqueness
   * No two athletes share the same beach number in a meet.
   *
   * **Validates: Requirements 3.4**
   */
  it('Property 2: Uniqueness — no two athletes share the same beach number', () => {
    fc.assert(
      fc.property(arbClubs, (clubs) => {
        const { db, cleanup } = createTestDb()
        try {
          populateDb(db, clubs)
          generateBeachNumbers(db)
          const results = getAllBeachNumbers(db)

          const beachNumbers = results.map(r => r.nameprefix)
          const uniqueNumbers = new Set(beachNumbers)
          expect(uniqueNumbers.size).toBe(beachNumbers.length)
        } finally {
          cleanup()
        }
      }),
      { numRuns: 50 }
    )
  }, 30_000)

  /**
   * Property 3: Idempotency
   * Re-running generateBeachNumbers on same data yields identical results.
   *
   * **Validates: Requirements 4.5**
   */
  it('Property 3: Idempotency — re-running generation on same data yields identical results', () => {
    fc.assert(
      fc.property(arbClubs, (clubs) => {
        const { db, cleanup } = createTestDb()
        try {
          populateDb(db, clubs)

          generateBeachNumbers(db)
          const results1 = getAllBeachNumbers(db)

          generateBeachNumbers(db)
          const results2 = getAllBeachNumbers(db)

          expect(results1).toEqual(results2)
        } finally {
          cleanup()
        }
      }),
      { numRuns: 50 }
    )
  }, 30_000)
})

// ── Property Test: Late Arrival Stability ─────────────────────────────────────

describe('Beach number generation - Late arrival stability property test', () => {
  /**
   * Property 4: Late arrival stability
   * Existing beach numbers are never changed when a new athlete (late arrival) is added.
   * The new number extends the sequence without disturbing any previously assigned numbers.
   *
   * **Validates: Requirements 5.5**
   */
  it('Property 4: Late arrival stability — existing beach numbers unchanged when new athlete added', () => {
    fc.assert(
      fc.property(
        arbClubs,
        // Generate a club index to add the late arrival to (within bounds of generated clubs)
        fc.nat(),
        // Generate a late arrival athlete
        arbAthlete,
        (clubs, clubIndexRaw, lateAthlete) => {
          // Skip empty clubs array (shouldn't happen with minLength:1 but guard)
          if (clubs.length === 0) return

          const { db, cleanup } = createTestDb()
          try {
            // Step 1: Populate DB with initial clubs and athletes
            populateDb(db, clubs)

            // Step 2: Generate initial beach numbers
            generateBeachNumbers(db)

            // Step 3: Record all existing beach numbers
            const beforeNumbers = getAllBeachNumbers(db)

            // Step 4: Add a late arrival athlete to one of the existing clubs
            // Pick a club using modulo to stay in bounds
            const clubIndex = clubIndexRaw % clubs.length
            const targetClubId = clubIndex + 1 // clubids are 1-based in populateDb

            // Calculate next available athlete ID and swimresult ID
            const totalAthletes = clubs.reduce((sum, c) => sum + c.athletes.length, 0)
            const newAthleteId = totalAthletes + 1
            const newSwimresultId = totalAthletes + 1

            // Insert the late arrival athlete (gender=1/M — required for categoryCodeFor() to resolve)
            db.prepare(
              `INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender) VALUES (?, ?, ?, ?, 1)`
            ).run(newAthleteId, targetClubId, lateAthlete.firstname, lateAthlete.lastname)

            // Step 5: Call assignLateBeachNumber for the new athlete
            const newBeachNumber = assignLateBeachNumber(db, newAthleteId)

            // Step 6: Verify ALL previously assigned beach numbers remain unchanged
            const afterNumbers = getAllBeachNumbers(db)
            for (const before of beforeNumbers) {
              const after = afterNumbers.find(a => a.athleteid === before.athleteid)
              expect(after).toBeDefined()
              expect(after!.nameprefix).toBe(before.nameprefix)
            }

            // Step 7: Verify the new athlete got a valid beach number
            // Format check: club letter + category code (digit 0-9 or letter A-Z) + 2-digit sequence
            expect(newBeachNumber).toMatch(/^[A-Z][0-9A-Z]\d{2}$/)

            // Verify it doesn't conflict with any existing numbers
            const existingNumbers = beforeNumbers.map(b => b.nameprefix)
            expect(existingNumbers).not.toContain(newBeachNumber)

            // Verify it's stored in the DB
            const storedNumber = db.prepare(
              `SELECT nameprefix FROM athlete WHERE athleteid = ?`
            ).get(newAthleteId) as { nameprefix: string | null }
            expect(storedNumber.nameprefix).toBe(newBeachNumber)
          } finally {
            cleanup()
          }
        }
      ),
      { numRuns: 50 }
    )
  }, 30_000)
})

// ── Unit Tests: Sequence Numbering ────────────────────────────────────────────

describe('Sequence numbering (generateBeachNumbers)', () => {
  it('assigns sequences sorted alphabetically by lastname, firstname (case-insensitive)', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'ABC', 'Alpha Club')
      // Insert athletes out of alphabetical order
      insertAthlete(db, 1, 1, 'Zeta', 'Anna')
      insertAthlete(db, 2, 1, 'Alpha', 'Charlie')
      insertAthlete(db, 3, 1, 'Alpha', 'Bob')
      insertAthlete(db, 4, 1, 'mango', 'Diane') // lowercase lastname
      // Create swimresults so they count as registered
      insertSwimresult(db, 1, 1)
      insertSwimresult(db, 2, 2)
      insertSwimresult(db, 3, 3)
      insertSwimresult(db, 4, 4)

      const result = generateBeachNumbers(db)

      expect(result.errors).toEqual([])
      expect(result.assigned).toBe(4)
      // No age group on any of these entries → 'Open' bracket; all athletes default to
      // gender=1 (M) → category code '9' (Open/M). Alphabetical order within category:
      // Alpha Bob (A901), Alpha Charlie (A902), mango Diane (A903), Zeta Anna (A904)
      expect(getNameprefix(db, 3)).toBe('A901') // Alpha, Bob
      expect(getNameprefix(db, 2)).toBe('A902') // Alpha, Charlie
      expect(getNameprefix(db, 4)).toBe('A903') // mango, Diane
      expect(getNameprefix(db, 1)).toBe('A904') // Zeta, Anna
    } finally {
      cleanup()
    }
  })

  it('produces zero-padded sequences within category (901, 902, ..., 910)', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'T', 'Test Club')
      // Insert 10 athletes to verify padding
      for (let i = 1; i <= 10; i++) {
        const lastname = `Name${String(i).padStart(2, '0')}` // Name01..Name10 for sort order
        insertAthlete(db, i, 1, lastname, 'First')
        insertSwimresult(db, i, i)
      }

      const result = generateBeachNumbers(db)

      expect(result.errors).toEqual([])
      expect(result.assigned).toBe(10)
      // No age group → 'Open'/M → category code '9'. First athlete (Name01) gets T901,
      // last (Name10) gets T910
      expect(getNameprefix(db, 1)).toBe('T901')
      expect(getNameprefix(db, 2)).toBe('T902')
      expect(getNameprefix(db, 9)).toBe('T909')
      expect(getNameprefix(db, 10)).toBe('T910')
    } finally {
      cleanup()
    }
  })

  it('reports error when >99 athletes in a single category', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'X', 'Big Club')
      // Insert 101 athletes (all in same category since no agegroup)
      for (let i = 1; i <= 101; i++) {
        const lastname = `Athlete${String(i).padStart(3, '0')}`
        insertAthlete(db, i, 1, lastname, 'First')
        insertSwimresult(db, i, i)
      }

      const result = generateBeachNumbers(db)

      // Should have assigned exactly 99 and reported an error
      expect(result.assigned).toBe(99)
      expect(result.errors.length).toBe(1)
      expect(result.errors[0]).toContain('more than 99 athletes')
      expect(result.errors[0]).toContain('Big Club')
      // Athletes beyond 99 should NOT have beach numbers
      expect(getNameprefix(db, 100)).toBeNull()
      expect(getNameprefix(db, 101)).toBeNull()
    } finally {
      cleanup()
    }
  })

  it('pool meet (MEET_TYPE=POOL) does not trigger generation', () => {
    const { db, cleanup } = createTestDb()
    try {
      db.prepare(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'POOL')`).run()
      insertClub(db, 1, 'ABC', 'Pool Club')
      insertAthlete(db, 1, 1, 'Doe', 'John')
      insertSwimresult(db, 1, 1)

      // Simulate the import guard: only call generateBeachNumbers if MEET_TYPE is BEACH
      const meetType = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
      if ((meetType?.data || 'POOL').toUpperCase() === 'BEACH') {
        generateBeachNumbers(db)
      }

      // nameprefix should remain unchanged (NULL)
      expect(getNameprefix(db, 1)).toBeNull()
    } finally {
      cleanup()
    }
  })
})

// ── Unit Tests: Hardcoded category codes ──────────────────────────────────────
//
// The character after the club letter is now a FIXED global code per (age bracket, sex) —
// see CATEGORY_ORDER in beachNumber.ts. It is no longer assigned dynamically per club in
// order of appearance, so the same category must produce the same code for every club.

describe('Hardcoded category codes (age bracket + sex)', () => {
  function setup(db: Database.Database) {
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (601, 16, 'Drapeau Sur Plage', 1, 0)`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode) VALUES (100, 1, 601, 1, 3, 5, 1)`)
    // agegroupid → (agemin, agemax, name): 10=10-, 20=11-12, 30=13-14, 40=15-18, 50=Open (19+), 60=Masters
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, sortcode) VALUES (10, 100, 1, 10, 1)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, sortcode) VALUES (20, 100, 11, 12, 2)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, sortcode) VALUES (30, 100, 13, 14, 3)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, sortcode) VALUES (40, 100, 15, 18, 4)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, sortcode) VALUES (50, 100, 19, -1, 5)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, name, sortcode) VALUES (60, 100, 30, -1, 'Masters', 6)`)
  }

  function registerAthlete(
    db: Database.Database, athleteId: number, clubId: number, lastname: string,
    gender: 1 | 2, agegroupId: number
  ) {
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender) VALUES (${athleteId}, ${clubId}, 'A', '${lastname}', ${gender})`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (${athleteId}, ${athleteId}, 100, ${agegroupId})`)
  }

  it('maps each (bracket, sex) to the documented fixed code, the same for every club', () => {
    const { db, cleanup } = createTestDb()
    try {
      setup(db)
      db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'A', 'Club A')`)
      db.exec(`INSERT INTO club (clubid, code, name) VALUES (2, 'B', 'Club B')`)

      // Club A: one athlete per bracket/sex combination
      registerAthlete(db, 1, 1, 'TenF', 2, 10)
      registerAthlete(db, 2, 1, 'TenM', 1, 10)
      registerAthlete(db, 3, 1, 'ElevenTwelveF', 2, 20)
      registerAthlete(db, 4, 1, 'ElevenTwelveM', 1, 20)
      registerAthlete(db, 5, 1, 'ThirteenFourteenF', 2, 30)
      registerAthlete(db, 6, 1, 'ThirteenFourteenM', 1, 30)
      registerAthlete(db, 7, 1, 'FifteenEighteenF', 2, 40)
      registerAthlete(db, 8, 1, 'FifteenEighteenM', 1, 40)
      registerAthlete(db, 9, 1, 'OpenF', 2, 50)
      registerAthlete(db, 10, 1, 'OpenM', 1, 50)
      registerAthlete(db, 11, 1, 'MastersF', 2, 60)
      registerAthlete(db, 12, 1, 'MastersM', 1, 60)

      // Club B: same brackets, reversed insertion/discovery order, to prove the code
      // does not depend on which club or which order categories are first seen in.
      registerAthlete(db, 21, 2, 'MastersM', 1, 60)
      registerAthlete(db, 22, 2, 'MastersF', 2, 60)
      registerAthlete(db, 23, 2, 'TenM', 1, 10)
      registerAthlete(db, 24, 2, 'TenF', 2, 10)

      const result = generateBeachNumbers(db)
      expect(result.errors).toEqual([])

      // Club A: fixed codes '0'..'9', then 'A', 'B'
      expect(getNameprefix(db, 1)).toBe('A001')
      expect(getNameprefix(db, 2)).toBe('A101')
      expect(getNameprefix(db, 3)).toBe('A201')
      expect(getNameprefix(db, 4)).toBe('A301')
      expect(getNameprefix(db, 5)).toBe('A401')
      expect(getNameprefix(db, 6)).toBe('A501')
      expect(getNameprefix(db, 7)).toBe('A601')
      expect(getNameprefix(db, 8)).toBe('A701')
      expect(getNameprefix(db, 9)).toBe('A801')
      expect(getNameprefix(db, 10)).toBe('A901')
      expect(getNameprefix(db, 11)).toBe('AA01')
      expect(getNameprefix(db, 12)).toBe('AB01')

      // Club B: same category codes as club A, despite different discovery order
      expect(getNameprefix(db, 21)).toBe('BB01')
      expect(getNameprefix(db, 22)).toBe('BA01')
      expect(getNameprefix(db, 23)).toBe('B101')
      expect(getNameprefix(db, 24)).toBe('B001')
    } finally {
      cleanup()
    }
  })

  it('assignLateBeachNumber resolves the same fixed code as generateBeachNumbers', () => {
    const { db, cleanup } = createTestDb()
    try {
      setup(db)
      db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'C', 'Club C')`)
      registerAthlete(db, 1, 1, 'Filler', 1, 10) // occupies club letter 'C', category '1'

      generateBeachNumbers(db)

      registerAthlete(db, 2, 1, 'MastersF', 2, 60)
      const beachNumber = assignLateBeachNumber(db, 2)

      expect(beachNumber).toBe('CA01')
    } finally {
      cleanup()
    }
  })
})

// ── Unit Tests: Late Arrival ──────────────────────────────────────────────────

describe('Late arrival (assignLateBeachNumber)', () => {
  it('assigns next sequence number after existing max for the club', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'C', 'Club C')
      insertAthlete(db, 1, 1, 'Alpha', 'One')
      insertAthlete(db, 2, 1, 'Beta', 'Two')
      insertAthlete(db, 3, 1, 'Gamma', 'Three')
      insertSwimresult(db, 1, 1)
      insertSwimresult(db, 2, 2)
      insertSwimresult(db, 3, 3)

      // No age group → 'Open'/M → category '9'. Generate initial numbers:
      // Alpha->C901, Beta->C902, Gamma->C903
      generateBeachNumbers(db)

      // Add a late arrival athlete
      insertAthlete(db, 4, 1, 'Late', 'Arrival')

      const beachNumber = assignLateBeachNumber(db, 4)

      expect(beachNumber).toBe('C904')
      expect(getNameprefix(db, 4)).toBe('C904')
    } finally {
      cleanup()
    }
  })

  it('assigns a new letter for a late arrival from a new club', () => {
    const { db, cleanup } = createTestDb()
    try {
      // Club with code 'ABC' gets letter 'A'
      insertClub(db, 1, 'ABC', 'Alpha Club')
      insertAthlete(db, 1, 1, 'Doe', 'John')
      insertSwimresult(db, 1, 1)
      generateBeachNumbers(db)

      // Add a new club that wasn't in the initial import
      insertClub(db, 2, 'DEF', 'Delta Club')
      insertAthlete(db, 2, 2, 'New', 'Person')

      const beachNumber = assignLateBeachNumber(db, 2)

      // Should get letter 'D' (first char of 'DEF' not already used); no age group → 'Open'/M → '9'
      expect(beachNumber).toBe('D901')
      expect(getNameprefix(db, 2)).toBe('D901')
    } finally {
      cleanup()
    }
  })

  it('reuses existing beach number if athlete already has one', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'M', 'My Club')
      insertAthlete(db, 1, 1, 'Already', 'Assigned')
      insertSwimresult(db, 1, 1)
      generateBeachNumbers(db)

      const existingNumber = getNameprefix(db, 1)
      expect(existingNumber).toBe('M901')

      // Call assignLateBeachNumber again for same athlete (e.g., added to another event)
      const beachNumber = assignLateBeachNumber(db, 1)

      expect(beachNumber).toBe('M901')
      expect(getNameprefix(db, 1)).toBe('M901')
    } finally {
      cleanup()
    }
  })

  it('throws when club reaches 99 athletes capacity in category', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'F', 'Full Club')
      // Insert 99 athletes with swimresults
      for (let i = 1; i <= 99; i++) {
        insertAthlete(db, i, 1, `Athlete${String(i).padStart(2, '0')}`, 'First')
        insertSwimresult(db, i, i)
      }
      generateBeachNumbers(db)

      // Add athlete #100 as a late arrival
      insertAthlete(db, 100, 1, 'Overflow', 'Athlete')

      expect(() => assignLateBeachNumber(db, 100)).toThrow(/maximum capacity/)
    } finally {
      cleanup()
    }
  })

  it('preserves existing beach numbers when assigning to late arrival', () => {
    const { db, cleanup } = createTestDb()
    try {
      insertClub(db, 1, 'P', 'Preserve Club')
      insertAthlete(db, 1, 1, 'First', 'Athlete')
      insertAthlete(db, 2, 1, 'Second', 'Athlete')
      insertSwimresult(db, 1, 1)
      insertSwimresult(db, 2, 2)
      generateBeachNumbers(db)

      const before1 = getNameprefix(db, 1)
      const before2 = getNameprefix(db, 2)

      // Add late arrival
      insertAthlete(db, 3, 1, 'Late', 'Comer')
      assignLateBeachNumber(db, 3)

      // Existing numbers unchanged
      expect(getNameprefix(db, 1)).toBe(before1)
      expect(getNameprefix(db, 2)).toBe(before2)
      expect(getNameprefix(db, 3)).toBe('P903')
    } finally {
      cleanup()
    }
  })
})

// ── Unit Tests: Club Letter Assignment Edge Cases ─────────────────────────────

describe('Club letter assignment edge cases', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
  })

  afterEach(() => cleanup())

  // ── Local Helpers ─────────────────────────────────────────────────────────

  let nextClubId = 0
  let nextAthleteId = 0
  let nextResultId = 0

  beforeEach(() => {
    nextClubId = 1
    nextAthleteId = 1
    nextResultId = 1
  })

  function addClubWithAthletes(code: string, name: string, athleteCount = 1): number {
    const clubId = nextClubId++
    db.prepare('INSERT INTO club (clubid, code, name) VALUES (?, ?, ?)').run(clubId, code, name)
    for (let i = 0; i < athleteCount; i++) {
      const athleteId = nextAthleteId++
      db.prepare(
        'INSERT INTO athlete (athleteid, clubid, lastname, firstname, gender) VALUES (?, ?, ?, ?, 1)'
      ).run(athleteId, clubId, `Last${athleteId}`, `First${athleteId}`)
      db.prepare(
        'INSERT INTO swimresult (swimresultid, athleteid) VALUES (?, ?)'
      ).run(nextResultId++, athleteId)
    }
    return clubId
  }

  function getPrefix(athleteId: number): string | null {
    const row = db.prepare('SELECT nameprefix FROM athlete WHERE athleteid = ?').get(athleteId) as { nameprefix: string | null }
    return row.nameprefix
  }

  // ── Tests ─────────────────────────────────────────────────────────────────

  it('club code with no alpha characters uses A-Z fallback', () => {
    addClubWithAthletes('123', 'Numeric Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(1)
    expect(result.errors).toHaveLength(0)
    // No age group → 'Open'/M → category '9'
    expect(getPrefix(1)).toBe('A901')
  })

  it('club code chars already taken uses next available from code, then fallback', () => {
    // "ABC" sorted before "ACD" → "ABC" gets 'A', "ACD" tries 'A' (taken) then 'C' (free)
    addClubWithAthletes('ABC', 'Alpha Club')
    addClubWithAthletes('ACD', 'Ace Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(2)
    expect(result.errors).toHaveLength(0)
    expect(getPrefix(1)).toBe('A901')
    expect(getPrefix(2)).toBe('C901')
  })

  it('all code chars taken falls back to first available A-Z letter', () => {
    // "A1" takes 'A'. "AB" tries 'A' (taken), then 'B' (free).
    // "AC" code has only A and C → tries 'A' (taken), 'C' free → gets 'C'
    // Now "AAA" has only letter 'A' which is taken → fallback finds 'D' (first free after A,B,C)
    addClubWithAthletes('A1', 'A1 Club')
    addClubWithAthletes('AB', 'AB Club')
    addClubWithAthletes('AC', 'AC Club')
    addClubWithAthletes('AAA', 'All-A Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(4)
    expect(result.errors).toHaveLength(0)
    // Sorted: A1, AAA, AB, AC
    // "A1" → 'A'
    expect(getPrefix(1)).toBe('A901')
    // "AAA" → tries 'A' (taken) × 3 → fallback picks 'B' (first free)
    expect(getPrefix(4)).toBe('B901')
    // "AB" → tries 'A' (taken), 'B' (taken) → fallback picks 'C'
    expect(getPrefix(2)).toBe('C901')
    // "AC" → tries 'A' (taken), 'C' (taken) → fallback picks 'D'
    expect(getPrefix(3)).toBe('D901')
  })

  it('>26 clubs produces error, excess clubs have no beach numbers', () => {
    // Create 27 clubs. Use codes "A1".."Z1" for 26 clubs (each gets their first char letter)
    // then "ZZ" as overflow club whose code letters are all taken
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    for (let i = 0; i < 26; i++) {
      addClubWithAthletes(`${letters[i]}1`, `Club ${letters[i]}`)
    }
    // 27th club: code "ZZ" sorts after "Z1", so processed last, all letters exhausted
    addClubWithAthletes('ZZ', 'Overflow Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(26)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('no letter available')
    expect(result.errors[0]).toContain('all 26 letters exhausted')
    // The overflow club's athlete (id 27) has no beach number
    expect(getPrefix(27)).toBeNull()
  })

  it('case-insensitive letter assignment (lowercase code chars map to uppercase)', () => {
    addClubWithAthletes('abc', 'Lowercase Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(1)
    expect(result.errors).toHaveLength(0)
    // 'a' in code maps to letter 'A'
    expect(getPrefix(1)).toBe('A901')
  })

  it('mixed case code chars are treated case-insensitively for collision', () => {
    // Both "Abc" and "aBc" uppercase to "ABC"
    addClubWithAthletes('Abc', 'Abc Club')
    addClubWithAthletes('aBc', 'aBc Club')

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(2)
    expect(result.errors).toHaveLength(0)
    // Same UPPER(code), first processed gets 'A', second tries 'A' (taken) gets 'B'
    const prefixes = [getPrefix(1), getPrefix(2)]
    expect(prefixes).toContain('A901')
    expect(prefixes).toContain('B901')
  })

  it('deterministic ordering by UPPER(code)', () => {
    // Insert clubs in non-alphabetical order, verify letter assignment follows UPPER(code) sort
    addClubWithAthletes('ZZZ', 'Zulu Club')   // clubid 1, athleteid 1
    addClubWithAthletes('AAA', 'Alpha Club')  // clubid 2, athleteid 2
    addClubWithAthletes('MMM', 'Mike Club')   // clubid 3, athleteid 3

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(3)
    expect(result.errors).toHaveLength(0)
    // ORDER BY UPPER(code): AAA, MMM, ZZZ
    // "AAA" (athleteid 2) → 'A'
    expect(getPrefix(2)).toBe('A901')
    // "MMM" (athleteid 3) → 'M'
    expect(getPrefix(3)).toBe('M901')
    // "ZZZ" (athleteid 1) → 'Z'
    expect(getPrefix(1)).toBe('Z901')
  })

  it('deterministic ordering ignores case of code', () => {
    // 'bbb' and 'AAA': UPPER gives "BBB" and "AAA", so AAA sorted first
    addClubWithAthletes('bbb', 'Bravo Club')  // clubid 1, athleteid 1
    addClubWithAthletes('AAA', 'Alpha Club')  // clubid 2, athleteid 2

    const result = generateBeachNumbers(db)

    expect(result.assigned).toBe(2)
    expect(result.errors).toHaveLength(0)
    // "AAA" processed first → gets 'A'
    expect(getPrefix(2)).toBe('A901')
    // "bbb" (BBB) processed second → gets 'B'
    expect(getPrefix(1)).toBe('B901')
  })
})

// ── Unit Tests: generateHeatsBeach auto-assigns beach numbers ─────────────────

import { generateHeats } from '../src/main/db'

describe('Beach heat generation assigns missing beach numbers', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    // Set up as a beach meet
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    // Swim style with distance=8 (max per heat)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (1, 8, 'Beach Sprint', 1, 1, 1)`)
    // Session and event
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 1, 1, 1, 5, 1, 'F')`)
    // Club
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
  })

  afterEach(() => cleanup())

  function getPrefix(athleteId: number): string | null {
    const row = db.prepare(`SELECT nameprefix FROM athlete WHERE athleteid = ?`).get(athleteId) as { nameprefix: string | null } | undefined
    return row?.nameprefix ?? null
  }

  it('assigns beach number to athlete without one when generating heats', async () => {
    // Athlete with no beach number
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (1, 1, 'Jean', 'Dupont', 1, '2000-01-01', 'CAN')`)
    // Entry for the athlete
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (1, 1, 1, 60000)`)

    expect(getPrefix(1)).toBeNull()

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBeGreaterThanOrEqual(1)
    expect(result.entriesAssigned).toBe(1)
    // Beach number should now be assigned. No age group → 'Open' bracket; gender=1 (M) → '9'
    expect(getPrefix(1)).toBe('A901')
  })

  it('does not overwrite existing beach number when generating heats', async () => {
    // Athlete already has a beach number
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (1, 1, 'Jean', 'Dupont', 1, '2000-01-01', 'CAN', 'A901')`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (1, 1, 1, 60000)`)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBeGreaterThanOrEqual(1)
    // Beach number should remain unchanged
    expect(getPrefix(1)).toBe('A901')
  })

  it('assigns beach numbers to multiple athletes from different clubs', async () => {
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (2, 'DEF', 'Delta Club', 'CAN')`)
    // Athletes without beach numbers
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (1, 1, 'Jean', 'Dupont', 1, '2000-01-01', 'CAN')`)
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (2, 2, 'Marie', 'Tremblay', 2, '2001-05-15', 'CAN')`)
    // Entries
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (1, 1, 1, 60000)`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (2, 2, 1, 61000)`)

    expect(getPrefix(1)).toBeNull()
    expect(getPrefix(2)).toBeNull()

    await generateHeats(1, undefined, db)

    // Both should now have beach numbers with different club letters. No age group →
    // 'Open' bracket; athlete 1 is gender=1 (M) → '9', athlete 2 is gender=2 (F) → '8'
    expect(getPrefix(1)).toBe('A901')
    expect(getPrefix(2)).toBe('D801')
  })

  it('assigns beach number using next sequence when club already has numbered athletes', async () => {
    // Athlete 1 already has a beach number
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (1, 1, 'Jean', 'Dupont', 1, '2000-01-01', 'CAN', 'A901')`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (1, 1, 1, 60000)`)
    // Athlete 2 from same club, no beach number
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (2, 1, 'Pierre', 'Martin', 1, '1999-03-20', 'CAN')`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (2, 2, 1, 62000)`)

    expect(getPrefix(2)).toBeNull()

    await generateHeats(1, undefined, db)

    // Athlete 1 stays A901, athlete 2 gets A902
    expect(getPrefix(1)).toBe('A901')
    expect(getPrefix(2)).toBe('A902')
  })
})

// ── Unit Tests: Beach heat generation respects swimstyle.distance as max per heat ──

describe('Beach heat generation respects swimstyle.distance as max per heat', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
  })

  afterEach(() => cleanup())

  function insertAthletes(count: number) {
    for (let i = 1; i <= count; i++) {
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (${i}, 1, 'Athlete', '${i}', 1, '2000-01-01', 'CAN', 'A${100 + i}')`)
    }
  }

  function insertEntries(eventId: number, count: number) {
    for (let i = 1; i <= count; i++) {
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, entrytime) VALUES (${eventId * 1000 + i}, ${i}, ${eventId}, NULL)`)
    }
  }

  function getHeats(eventId: number): Array<{ heatid: number; heatnumber: number; athlete_count: number }> {
    return db.prepare(`
      SELECT h.heatid, h.heatnumber, COUNT(r.swimresultid) as athlete_count
      FROM heat h
      LEFT JOIN swimresult r ON r.heatid = h.heatid
      WHERE h.swimeventid = ?
      GROUP BY h.heatid
      ORDER BY h.heatnumber
    `).all(eventId) as Array<{ heatid: number; heatnumber: number; athlete_count: number }>
  }

  it('creates one heat when entries fit within distance capacity', async () => {
    // distance=16 means max 16 per heat; 10 entries should fit in 1 heat
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau Sur Plage', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 601, 1, 1, 5, 1, 'F')`)
    insertAthletes(10)
    insertEntries(1, 10)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(1)
    expect(result.entriesAssigned).toBe(10)
    const heats = getHeats(1)
    expect(heats).toHaveLength(1)
    expect(heats[0].athlete_count).toBe(10)
  })

  it('splits into multiple heats when entries exceed distance capacity', async () => {
    // distance=10 means max 10 per heat; 17 entries → 2 heats (9+8, balanced)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (602, 10, 'Sprint Sur Plage 90m', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (2, 1, 602, 2, 1, 5, 2, 'F')`)
    insertAthletes(17)
    insertEntries(2, 17)

    const result = await generateHeats(2, undefined, db)

    expect(result.heatsCreated).toBe(2)
    expect(result.entriesAssigned).toBe(17)
    const heats = getHeats(2)
    expect(heats).toHaveLength(2)
    // Balanced: 9+8
    expect(heats[0].athlete_count).toBe(9)
    expect(heats[1].athlete_count).toBe(8)
    // Neither heat exceeds max per heat
    expect(heats[0].athlete_count).toBeLessThanOrEqual(10)
    expect(heats[1].athlete_count).toBeLessThanOrEqual(10)
  })

  it('respects distance=32 for course-nage-course events', async () => {
    // distance=32; 28 entries should fit in 1 heat
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (612, 32, 'Course-nage-course', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (3, 1, 612, 3, 1, 5, 3, 'F')`)
    insertAthletes(28)
    insertEntries(3, 28)

    const result = await generateHeats(3, undefined, db)

    expect(result.heatsCreated).toBe(1)
    expect(result.entriesAssigned).toBe(28)
    const heats = getHeats(3)
    expect(heats).toHaveLength(1)
    expect(heats[0].athlete_count).toBe(28)
  })

  it('splits into heats when entries exceed distance=32', async () => {
    // distance=32; 40 entries → 2 heats (20+20, balanced)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (612, 32, 'Course-nage-course', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (3, 1, 612, 3, 1, 5, 3, 'F')`)
    insertAthletes(40)
    insertEntries(3, 40)

    const result = await generateHeats(3, undefined, db)

    expect(result.heatsCreated).toBe(2)
    expect(result.entriesAssigned).toBe(40)
    const heats = getHeats(3)
    expect(heats).toHaveLength(2)
    // Neither heat exceeds 32
    expect(heats[0].athlete_count).toBeLessThanOrEqual(32)
    expect(heats[1].athlete_count).toBeLessThanOrEqual(32)
    // Balanced distribution
    expect(heats[0].athlete_count).toBe(20)
    expect(heats[1].athlete_count).toBe(20)
  })

  it('uses different maxPerHeat for different events based on their swimstyle', async () => {
    // Two events: Sprint (distance=10) and Drapeau (distance=16)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (602, 10, 'Sprint', 1, 1, 2)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 601, 1, 1, 5, 1, 'F')`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (2, 1, 602, 2, 1, 5, 2, 'F')`)
    insertAthletes(15)
    insertEntries(1, 15)
    insertEntries(2, 15)

    await generateHeats(undefined, 1, db)

    // Drapeau (distance=16): 15 entries → 1 heat of 15
    const heatsDrapeau = getHeats(1)
    expect(heatsDrapeau).toHaveLength(1)
    expect(heatsDrapeau[0].athlete_count).toBe(15)

    // Sprint (distance=10): 15 entries → 2 heats (8+7, balanced)
    const heatsSprint = getHeats(2)
    expect(heatsSprint).toHaveLength(2)
    expect(heatsSprint[0].athlete_count).toBeLessThanOrEqual(10)
    expect(heatsSprint[1].athlete_count).toBeLessThanOrEqual(10)
    expect(heatsSprint[0].athlete_count + heatsSprint[1].athlete_count).toBe(15)
  })

  it('uses maxentries override when set on the event', async () => {
    // swimstyle.distance=16 but event.maxentries=6 overrides
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent, maxentries) VALUES (1, 1, 601, 1, 1, 5, 1, 'F', 6)`)
    insertAthletes(12)
    insertEntries(1, 12)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(2)
    const heats = getHeats(1)
    expect(heats).toHaveLength(2)
    // Each heat ≤ 6 (the maxentries override)
    expect(heats[0].athlete_count).toBeLessThanOrEqual(6)
    expect(heats[1].athlete_count).toBeLessThanOrEqual(6)
    expect(heats[0].athlete_count + heats[1].athlete_count).toBe(12)
  })

  it('puts everybody in one heat when maxentries=0 (beach flags: order decided on the beach)', async () => {
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent, maxentries) VALUES (1, 1, 601, 1, 1, 5, 1, 'F', 0)`)
    insertAthletes(30)
    insertEntries(1, 30)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(1)
    expect(result.entriesAssigned).toBe(30)
    const heats = getHeats(1)
    expect(heats).toHaveLength(1)
    expect(heats[0].athlete_count).toBe(30)
  })

  it('does not hang on a template style with distance=0 and no maxentries (Flags/Sprint, #165 B3)', async () => {
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 0, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 601, 1, 1, 5, 1, 'F')`)
    insertAthletes(12)
    insertEntries(1, 12)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(1)
    expect(result.entriesAssigned).toBe(12)
  }, 5000)

  it('creates a single empty heat when maxentries=0 even with no entries', async () => {
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent, maxentries) VALUES (1, 1, 601, 1, 1, 5, 1, 'F', 0)`)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(1)
    expect(result.entriesAssigned).toBe(0)
    expect(getHeats(1)).toHaveLength(1)
  })

  it('no heat ever exceeds swimstyle.distance', async () => {
    // distance=10; 28 entries → 3 heats, none exceeding 10
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (602, 10, 'Sprint', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 602, 1, 1, 5, 1, 'F')`)
    insertAthletes(28)
    insertEntries(1, 28)

    await generateHeats(1, undefined, db)

    const heats = getHeats(1)
    expect(heats).toHaveLength(3) // ceil(28/10) = 3
    for (const heat of heats) {
      expect(heat.athlete_count).toBeLessThanOrEqual(10)
      expect(heat.athlete_count).toBeGreaterThan(0)
    }
    const total = heats.reduce((sum, h) => sum + h.athlete_count, 0)
    expect(total).toBe(28)
  })
})

// ── Unit Tests: Beach relay heat generation ────────────────────────────────

describe('Beach relay heat generation', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
    // Beach relay swimstyle: relaycount=4, distance=4 (max teams per heat)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (605, 4, 'Relais Sauvetage', 4, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 605, 1, 3, 5, 1, 'F')`)
  })

  afterEach(() => cleanup())

  function insertRelayTeams(eventId: number, count: number) {
    for (let i = 1; i <= count; i++) {
      db.exec(`INSERT INTO relay (relayid, clubid, swimeventid, name, teamnumber) VALUES (${i}, 1, ${eventId}, 'Team ${i}', ${i})`)
    }
  }

  function getRelayHeats(eventId: number) {
    return db.prepare(`
      SELECT h.heatid, h.heatnumber, COUNT(r.relayid) as team_count
      FROM heat h
      LEFT JOIN relay r ON r.heatid = h.heatid
      WHERE h.swimeventid = ?
      GROUP BY h.heatid
      ORDER BY h.heatnumber
    `).all(eventId) as Array<{ heatid: number; heatnumber: number; team_count: number }>
  }

  it('assigns relay teams to heats instead of skipping the event', async () => {
    insertRelayTeams(1, 5)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBeGreaterThanOrEqual(1)
    expect(result.entriesAssigned).toBe(5)
    const heats = getRelayHeats(1)
    const total = heats.reduce((sum, h) => sum + h.team_count, 0)
    expect(total).toBe(5)
  })

  it('splits relay teams across heats respecting the distance cap', async () => {
    // distance=4 → max 4 teams per heat; 9 teams → 3 heats
    insertRelayTeams(1, 9)

    const result = await generateHeats(1, undefined, db)

    expect(result.heatsCreated).toBe(3)
    expect(result.entriesAssigned).toBe(9)
    const heats = getRelayHeats(1)
    for (const heat of heats) {
      expect(heat.team_count).toBeLessThanOrEqual(4)
    }
  })

  it('writes heat/lane assignment onto the relay table, not swimresult', async () => {
    insertRelayTeams(1, 3)

    await generateHeats(1, undefined, db)

    const relayRows = db.prepare(`SELECT relayid, heatid, lane FROM relay WHERE swimeventid=1`).all() as Array<{ relayid: number; heatid: number | null; lane: number | null }>
    expect(relayRows).toHaveLength(3)
    for (const row of relayRows) {
      expect(row.heatid).not.toBeNull()
      expect(row.lane).not.toBeNull()
    }
    const swimresultCount = (db.prepare(`SELECT COUNT(*) as c FROM swimresult WHERE swimeventid=1`).get() as { c: number }).c
    expect(swimresultCount).toBe(0)
  })
})

// ── Unit Tests: Relay-only athletes ───────────────────────────────────────────
//
// An athlete who only swims relay events (no individual swimresult row) previously never
// got a beach number at all: generateBeachNumbers, assignLateBeachNumber, and the
// generateHeatsBeach "missing number" scan all keyed off swimresult only.

describe('Relay-only athletes get beach numbers', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (605, 4, 'Relais Sauvetage', 4, 1, 1)`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 605, 1, 3, 5, 1, 'F')`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, gender, sortcode) VALUES (200, 1, 10, 12, 3, 1)`)
    db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'ABC', 'Alpha Club')`)
  })

  afterEach(() => cleanup())

  function getPrefix(athleteId: number): string | null {
    const row = db.prepare(`SELECT nameprefix FROM athlete WHERE athleteid = ?`).get(athleteId) as { nameprefix: string | null } | undefined
    return row?.nameprefix ?? null
  }

  it('generateBeachNumbers assigns a number to an athlete registered only for a relay', () => {
    insertAthlete(db, 1, 1, 'Relay', 'Only')
    db.prepare(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber) VALUES (1, 1, 1, 200, 1)`).run()
    db.prepare(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (1, 1, 1)`).run()

    const result = generateBeachNumbers(db)

    expect(result.errors).toEqual([])
    expect(result.assigned).toBe(1)
    // Relay's own age group (10-12) doesn't match a strict bracket → 'Open'; athlete's own
    // gender=1 (M, the insertAthlete() default) → category '9'
    expect(getPrefix(1)).toBe('A901')
  })

  it('generateBeachNumbers assigns numbers to both individual and relay-only athletes in the same club', () => {
    insertAthlete(db, 1, 1, 'Individual', 'Swimmer')
    insertSwimresult(db, 1, 1)
    insertAthlete(db, 2, 1, 'Relay', 'Only')
    db.prepare(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber) VALUES (1, 1, 1, 200, 1)`).run()
    db.prepare(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (1, 1, 2)`).run()

    const result = generateBeachNumbers(db)

    expect(result.errors).toEqual([])
    expect(result.assigned).toBe(2)
    expect(getPrefix(1)).not.toBeNull()
    expect(getPrefix(2)).not.toBeNull()
    expect(getPrefix(1)).not.toBe(getPrefix(2))
  })

  it('assignLateBeachNumber assigns a number to a relay-only late arrival, using the team category', () => {
    insertAthlete(db, 1, 1, 'Relay', 'Only')
    db.prepare(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber) VALUES (1, 1, 1, 200, 1)`).run()
    db.prepare(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (1, 1, 1)`).run()

    const beachNumber = assignLateBeachNumber(db, 1)

    expect(beachNumber).toMatch(/^[A-Z][0-9A-Z]\d{2}$/)
    expect(getPrefix(1)).toBe(beachNumber)
  })

  it('generateHeats (beach relay) assigns beach numbers to relay-only athletes missing one', async () => {
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    insertAthlete(db, 1, 1, 'Relay', 'Only')
    db.prepare(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber) VALUES (1, 1, 1, 200, 1)`).run()
    db.prepare(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (1, 1, 1)`).run()

    expect(getPrefix(1)).toBeNull()

    await generateHeats(1, undefined, db)

    expect(getPrefix(1)).not.toBeNull()
  })
})

// ── PostgreSQL backend parity ───────────────────────────────────────────────
//
// generateBeachNumbers()/assignLateBeachNumber() had no PG-backend coverage at all until this
// block — which is exactly how a real bug shipped: `SELECT DISTINCT ... ORDER BY UPPER(c.code)`
// (ORDER BY expression not in the SELECT list — SQLite tolerates this, Postgres rejects it) and
// `COLLATE NOCASE` (SQLite-only syntax, not valid Postgres) both passed every SQLite test but
// crashed real usage the moment a beach meet's entries were imported against a shared Postgres
// backend. Fixed in beachNumber.ts; this suite would have caught it. Skipped automatically if no
// Postgres server is reachable.
const pgAvailable = await isPgTestAvailable()
const BACKENDS: TestBackendKind[] = pgAvailable ? ['sqlite', 'pg'] : ['sqlite']
if (!pgAvailable) {
  console.warn(
    '[beach-number.test.ts] Postgres not reachable — skipping PG-backend tests. ' +
    'Start it with: docker compose -f packages/meet-app/docker-compose.postgres.yml up -d'
  )
}

describe.each(BACKENDS)('Beach number generation backend parity [%s]', (kind) => {
  let db: DbBackend
  let dropPgDb: (() => Promise<void>) | undefined
  let cleanupSqlite: (() => void) | undefined

  beforeAll(async () => {
    if (kind === 'pg') {
      const h = await createPgTestDb()
      db = h.db
      dropPgDb = h.cleanup
    }
  })

  afterAll(async () => {
    if (kind === 'pg' && dropPgDb) await dropPgDb()
  })

  beforeEach(() => {
    if (kind === 'sqlite') {
      const t = createTestDb()
      db = t.db as unknown as DbBackend
      cleanupSqlite = t.cleanup
    } else {
      resetTestDb(db)
    }
    // Minimal beach-meet seed: two clubs, several athletes each, spread across two age
    // groups/genders so generateBeachNumbers exercises real category grouping + sorting.
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke) VALUES (601, 16, 'Drapeau Sur Plage', 1, 0)`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode) VALUES (100, 1, 601, 1, 1, 5, 1)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, gender, sortcode) VALUES (200, 100, 10, 12, 1, 1)`)
    db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, gender, sortcode) VALUES (201, 100, 13, 14, 2, 2)`)
    db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'zeta', 'Zeta Club')`)
    db.exec(`INSERT INTO club (clubid, code, name) VALUES (2, 'alpha', 'Alpha Club')`)
    // gender matches the age group each athlete is placed in (200=M, 201=F) — categoryCodeFor()
    // reads the athlete's own gender, not the age group's, so the fixture needs to agree.
    const athletes: Array<[number, number, string, string, number, number]> = [
      [1, 1, 'Zed', 'Adams', 200, 1], [2, 1, 'Yves', 'Baker', 200, 1], [3, 1, 'Xena', 'Clark', 201, 2],
      [4, 2, 'Ann', 'Davis', 200, 1], [5, 2, 'Bob', 'Evans', 201, 2],
    ]
    for (const [athleteId, clubId, firstname, lastname, agegroupId, gender] of athletes) {
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender) VALUES (${athleteId}, ${clubId}, '${firstname}', '${lastname}', ${gender})`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (${athleteId}, ${athleteId}, 100, ${agegroupId})`)
    }
  })

  afterEach(() => {
    if (kind === 'sqlite') cleanupSqlite?.()
  })

  it('generateBeachNumbers runs without a SQL error and assigns valid beach numbers', () => {
    const result = generateBeachNumbers(db as unknown as Database.Database)
    expect(result.errors).toEqual([])
    expect(result.assigned).toBe(5)

    const rows = db.prepare(`SELECT athleteid, nameprefix FROM athlete ORDER BY athleteid`).all() as
      Array<{ athleteid: number; nameprefix: string | null }>
    for (const row of rows) {
      expect(row.nameprefix).toMatch(/^[A-Z][0-9A-Z]\d{2}$/)
    }
  })

  it('assignLateBeachNumber runs without a SQL error for a late arrival', () => {
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender) VALUES (6, 1, 'Cara', 'Late', 1)`)
    db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid) VALUES (6, 6, 100, 200)`)

    const beachNumber = assignLateBeachNumber(db as unknown as Database.Database, 6)
    expect(beachNumber).toMatch(/^[A-Z][0-9A-Z]\d{2}$/)
  })
})
