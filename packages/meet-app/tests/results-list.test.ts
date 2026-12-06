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
import { createTestDb } from './helpers'
import { getResultsList } from '../src/main/db'

/**
 * Reproduces the same age-group scoping bug as the Combined Results report:
 * a single swimeventid hosting two age groups (11-12 and 19+) must produce
 * two separate result groups, not one merged list.
 */
function seedSharedEvent(db: ReturnType<typeof createTestDb>['db']) {
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount) VALUES (1, 100, 'Freestyle', 1)`)
  db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
  db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (1, 1, 1, 1, 2, 1, 'F')`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (10, 1, '11-12F', 11, 12, 2, 1)`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (20, 1, '19+F', 19, -1, 2, 2)`)

  db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'TST', 'Test Club')`)
  db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (1, 1, 'Junior', 'Athlete', 2, '2014-01-01')`)
  db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (2, 1, 'Senior', 'Athlete', 2, '2000-01-01')`)

  // getResultsList only returns results from validated (racestatus=5) heats
  db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 5, 1)`)

  // Junior swims under the 11-12 age group, senior under 19+ — same swimeventid
  db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime) VALUES (1, 1, 1, 10, 1, 30000)`)
  db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime) VALUES (2, 2, 1, 20, 1, 32000)`)
}

describe('getResultsList age-group scoping', () => {
  it('splits results for a shared swimeventid into distinct age-group buckets', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedSharedEvent(db)
      const events = getResultsList([1], db)

      expect(events).toHaveLength(1)
      expect(events[0].ageGroups).toHaveLength(2)

      const junior = events[0].ageGroups.find(ag => ag.agegroupId === 10)
      const senior = events[0].ageGroups.find(ag => ag.agegroupId === 20)

      expect(junior?.athletes.map(a => a.athleteId)).toEqual([1])
      expect(senior?.athletes.map(a => a.athleteId)).toEqual([2])
    } finally {
      cleanup()
    }
  })

  it('orders athletes within an age group by result ascending', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedSharedEvent(db)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (3, 1, 'Faster', 'Athlete', 2, '2013-01-01')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime) VALUES (3, 3, 1, 10, 1, 25000)`)

      const events = getResultsList([1], db)
      const junior = events[0].ageGroups.find(ag => ag.agegroupId === 10)

      expect(junior?.athletes.map(a => a.athleteId)).toEqual([3, 1])
    } finally {
      cleanup()
    }
  })

  it('ranks Finale A ahead of Finale B regardless of raw time (§4.4.2.1)', () => {
    // Règlements Québec §4.4.2.1: at CQS, when 16 finalists split into Finale
    // A (ranks 1-8) and Finale B (ranks 9-16), a B-finalist's time is never
    // compared against an A-finalist's for placement/medals — A always wins,
    // even if a B swimmer happened to post the faster raw time. autoQualify
    // writes 'A'/'B'/... to swimresult.qualcode for exactly this grouping.
    const { db, cleanup } = createTestDb()
    try {
      db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount) VALUES (1, 100, 'Freestyle', 1)`)
      db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
      db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (1, 1, 1, 1, 1, 1, 'F')`)
      db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (10, 1, '19+M', 19, -1, 1, 1)`)
      db.exec(`INSERT INTO club (clubid, code, name) VALUES (1, 'TST', 'Test Club')`)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 5, 1)`)

      const athletes = [
        { id: 1, name: 'ASlow1', qualcode: 'A', time: 35000 },
        { id: 2, name: 'ASlow2', qualcode: 'A', time: 36000 },
        { id: 3, name: 'BFast1', qualcode: 'B', time: 20000 }, // fastest overall, but Finale B
        { id: 4, name: 'BFast2', qualcode: 'B', time: 21000 },
      ]
      for (const a of athletes) {
        db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (${a.id}, 1, '${a.name}', 'Athlete', 1, '2000-01-01')`)
        db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime, qualcode) VALUES (${a.id}, ${a.id}, 1, 10, 1, ${a.time}, '${a.qualcode}')`)
      }

      const events = getResultsList([1], db)
      const ageGroup = events[0].ageGroups.find(ag => ag.agegroupId === 10)

      // Both Finale A athletes rank ahead of both Finale B athletes, even
      // though B athletes posted faster raw times.
      expect(ageGroup?.athletes.map(a => a.athleteId)).toEqual([1, 2, 3, 4])
    } finally {
      cleanup()
    }
  })

  it('falls back to pure time ordering when qualcode is unset (no A/B split in use)', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedSharedEvent(db)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (3, 1, 'Faster', 'Athlete', 2, '2013-01-01')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime) VALUES (3, 3, 1, 10, 1, 25000)`)

      // No qualcode set anywhere (the common case for most meets) — ordering
      // must remain purely time-based, unaffected by the §4.4.2.1 fix.
      const events = getResultsList([1], db)
      const junior = events[0].ageGroups.find(ag => ag.agegroupId === 10)
      expect(junior?.athletes.map(a => a.athleteId)).toEqual([3, 1])
    } finally {
      cleanup()
    }
  })
})

describe('getResultsList disqualified results', () => {
  it('lists a DSQ with its time in the trailing unranked block', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedSharedEvent(db)
      // Fastest raw time but disqualified (status 3) + a slower valid swimmer in the same group
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (3, 1, 'Dq', 'Athlete', 2, '2014-01-01')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime, resultstatus) VALUES (3, 3, 1, 10, 1, 20000, 2)`)
      const ev = getResultsList([1], db)[0]
      const ag = ev.ageGroups.find(a => a.agegroupId === 10)!
      expect(ag.athletes.map(a => a.athleteId)).toEqual([1])
      expect(ev.unranked).toHaveLength(1)
      expect(ev.unranked[0]).toMatchObject({ athleteId: 3, status: 'DSQ', swimtime: 20000 })
    } finally {
      cleanup()
    }
  })
})

describe('getResultsList exhibition results', () => {
  it('lists EXH then DSQ in a trailing unranked block', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedSharedEvent(db)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (3, 1, 'Dq', 'Athlete', 2, '2014-01-01')`)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (4, 1, 'Ex', 'Athlete', 2, '2014-01-01')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime, resultstatus) VALUES (3, 3, 1, 10, 1, 20000, 2)`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, heatid, swimtime, resultstatus) VALUES (4, 4, 1, 10, 1, 25000, 4)`)
      const ev = getResultsList([1], db)[0]
      expect(ev.ageGroups.find(a => a.agegroupId === 10)!.athletes.map(a => a.athleteId)).toEqual([1])
      expect(ev.unranked.map(a => [a.athleteId, a.status])).toEqual([[4, 'EXH'], [3, 'DSQ']])
    } finally {
      cleanup()
    }
  })
})

function seedRelayEvent(db: ReturnType<typeof createTestDb>['db']) {
  db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount) VALUES (10, 50, '4x50m Relais obstacles', 4)`)
  db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, course) VALUES (1, 1, 'Session 1', 1)`)
  db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, sortcode, internalevent) VALUES (10, 1, 10, 10, 3, 1, 'F')`)
  db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, name, agemin, agemax, gender, sortcode) VALUES (100, 10, '15+', 15, -1, 3, 1)`)
  db.exec(`INSERT INTO club (clubid, code, name, shortname) VALUES (1, 'CAM', 'Club Aquatique', 'CAM')`)
  db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 10, 1, 5, 1)`)

  const members = [
    { id: 101, first: 'Louis', last: 'Gagne', birth: '2011-01-01' },
    { id: 102, first: 'Francois', last: 'Houle', birth: '1992-01-01' },
    { id: 103, first: 'Audrey', last: 'Desroches', birth: '2001-01-01' },
    { id: 104, first: 'Melodie', last: 'Beauchamp', birth: '2007-01-01' },
  ]
  for (const m of members) {
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate) VALUES (${m.id}, 1, '${m.first}', '${m.last}', 1, '${m.birth}')`)
  }
  db.exec(`INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, heatid, lane, swimtime) VALUES (1, 1, 10, 100, 1, 4, 39100)`)
  members.forEach((m, idx) => {
    db.exec(`INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (1, ${idx + 1}, ${m.id})`)
  })
}

describe('getResultsList relay leg times', () => {
  it('computes 4 individual leg times from cumulative relaysplit rows', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedRelayEvent(db)
      // Cumulative splits: 6.39, 14.73 (+8.34), 29.92 (+15.19), 39.10 (+9.18)
      db.exec(`INSERT INTO relaysplit (relayid, distance, swimtime) VALUES (1, 50, 6390), (1, 100, 14730), (1, 150, 29920), (1, 200, 39100)`)

      const ev = getResultsList([10], db)[0]
      const team = ev.ageGroups[0].athletes[0]
      expect(team.lastName).toBe('Gagne/Houle/Desroches/Beauchamp')
      expect(team.relayLegs).toEqual([
        { position: 1, lastName: 'Gagne', firstName: 'Louis', birthYear: 2011, legTime: 6390 },
        { position: 2, lastName: 'Houle', firstName: 'Francois', birthYear: 1992, legTime: 8340 },
        { position: 3, lastName: 'Desroches', firstName: 'Audrey', birthYear: 2001, legTime: 15190 },
        { position: 4, lastName: 'Beauchamp', firstName: 'Melodie', birthYear: 2007, legTime: 9180 },
      ])
    } finally {
      cleanup()
    }
  })

  it('derives the final leg time from relay.swimtime when the final split distance is omitted', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedRelayEvent(db)
      db.exec(`INSERT INTO relaysplit (relayid, distance, swimtime) VALUES (1, 50, 6390), (1, 100, 14730), (1, 150, 29920)`)

      const ev = getResultsList([10], db)[0]
      const team = ev.ageGroups[0].athletes[0]
      expect(team.relayLegs?.map(l => l.legTime)).toEqual([6390, 8340, 15190, 9180])
    } finally {
      cleanup()
    }
  })

  it('omits relayLegs when no relaysplit rows exist', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedRelayEvent(db)

      const ev = getResultsList([10], db)[0]
      const team = ev.ageGroups[0].athletes[0]
      expect(team.relayLegs).toBeUndefined()
    } finally {
      cleanup()
    }
  })

  it('handles partial relaysplit rows without fabricating missing leg times', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedRelayEvent(db)
      db.exec(`INSERT INTO relaysplit (relayid, distance, swimtime) VALUES (1, 50, 6390), (1, 150, 29920), (1, 200, 39100)`)

      const ev = getResultsList([10], db)[0]
      const team = ev.ageGroups[0].athletes[0]
      expect(team.relayLegs?.map(l => l.legTime)).toEqual([6390, undefined, undefined, 9180])
    } finally {
      cleanup()
    }
  })
})
