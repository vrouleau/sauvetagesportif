// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif (AGPL-3.0-or-later; see LICENSE).

/**
 * Beach position limit: a final holds at most `maxentries` places, so a result position above
 * it is refused (saveResult), a heat with more entries still in the running (not DNS/WDR) than
 * places cannot be validated, and the heat list tells the UI the limit.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type Database from 'better-sqlite3'
import { createTestDb } from './helpers'
import { generateHeats, saveResult, addLateEntry, validateHeat, validateEvent, getHeatListSessions, getAvailableAthletesForEvent, assignRelayToHeatLane } from '../src/main/db'
import { RS_DNS, RS_WDR } from '../src/main/resultStatus'

describe('Beach position limit', () => {
  let db: Database.Database
  let cleanup: () => void

  function setup(meetType: 'BEACH' | 'POOL') {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', '${meetType}')`)
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
  }

  afterEach(() => cleanup())

  function addEvent(eventId: number, styleId: number, distance: number, maxentries: number | null) {
    db.exec(`INSERT OR IGNORE INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (${styleId}, ${distance}, 'Style ${styleId}', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent, maxentries) VALUES (${eventId}, 1, ${styleId}, ${eventId}, 1, 5, ${eventId}, 'F', ${maxentries ?? 'NULL'})`)
  }

  function addEntries(eventId: number, count: number) {
    for (let i = 1; i <= count; i++) {
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (${eventId * 100 + i}, 1, 'A', 'N${i}', 1, '2000-01-01', 'CAN', 'A${eventId}${i}')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid) VALUES (${eventId * 1000 + i}, ${eventId * 100 + i}, ${eventId})`)
    }
  }

  const status = (id: number) => (db.prepare(`SELECT resultstatus AS s FROM swimresult WHERE swimresultid = ?`).get(id) as { s: number | null }).s
  const time = (id: number) => (db.prepare(`SELECT swimtime AS t FROM swimresult WHERE swimresultid = ?`).get(id) as { t: number | null }).t
  const heatStatus = (heatId: number) => (db.prepare(`SELECT racestatus AS r FROM heat WHERE heatid = ?`).get(heatId) as { r: number }).r

  describe('saveResult', () => {
    beforeEach(() => setup('BEACH'))

    it('accepts positions up to maxentries and refuses one above', async () => {
      addEvent(1, 601, 16, 8)
      addEntries(1, 10)

      await saveResult(1001, '8', null, null, undefined, null, db)
      expect(time(1001)).toBe(8000)

      await expect(saveResult(1002, '9', null, null, undefined, null, db)).rejects.toThrow(/9 > 8/)
      expect(time(1002)).toBeNull()
    })

    it('falls back to swimstyle.distance when maxentries is unset; distance 0 means no limit', async () => {
      addEvent(1, 603, 6, null)
      addEntries(1, 8)
      await saveResult(1001, '6', null, null, undefined, null, db)
      await expect(saveResult(1002, '7', null, null, undefined, null, db)).rejects.toThrow()

      addEvent(2, 604, 0, null)
      addEntries(2, 3)
      await saveResult(2001, '40', null, null, undefined, null, db)
      expect(time(2001)).toBe(40000)
    })

    it('maxentries=0 means no limit', async () => {
      addEvent(1, 601, 16, 0)
      addEntries(1, 3)
      await saveResult(1001, '30', null, null, undefined, null, db)
      expect(time(1001)).toBe(30000)
    })

    it('does not check statuses that carry no position (DNS) or an existing DSQ', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 6)
      await saveResult(1001, undefined, null, 'DNS', undefined, null, db)
      expect(status(1001)).toBe(RS_DNS)
      await saveResult(1002, '9', null, 'DSQ', undefined, null, db)
      expect(time(1002)).toBe(9000)
    })

    it('is not applied to pool meets', async () => {
      cleanup()
      setup('POOL')
      addEvent(1, 501, 50, 4)
      addEntries(1, 6)
      await saveResult(1001, '50.00', null, null, undefined, null, db)
      expect(time(1001)).toBe(50000)
    })
  })

  describe('validation block', () => {
    beforeEach(() => setup('BEACH'))

    it('refuses to validate a heat with more entries in the running than places, allows it once the extras are DNS/WDR', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 6)
      await generateHeats(1, undefined, db) // everybody registered is in the heat: 6 for 4 places
      const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid

      await expect(validateHeat(heat, db)).rejects.toThrow(/6 .*4/)
      expect(heatStatus(heat)).not.toBe(5)

      // One DNS is not enough (5 left), a WDR counts as out too
      db.prepare(`UPDATE swimresult SET resultstatus = ${RS_DNS} WHERE swimresultid = 1001`).run()
      await expect(validateHeat(heat, db)).rejects.toThrow(/5 .*4/)
      db.prepare(`UPDATE swimresult SET resultstatus = ${RS_WDR} WHERE swimresultid = 1002`).run()
      await validateHeat(heat, db)
      expect(heatStatus(heat)).toBe(5)
    })

    it('an entry taken out of the heat (Retirer de la serie) no longer counts', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 5)
      await generateHeats(1, undefined, db)
      const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid
      await expect(validateHeat(heat, db)).rejects.toThrow(/5 .*4/)

      db.prepare(`UPDATE swimresult SET heatid = NULL, lane = NULL WHERE swimresultid = 1001`).run()
      await validateHeat(heat, db)
      expect(heatStatus(heat)).toBe(5)
    })

    it('the event-level validate is blocked the same way, and nothing gets validated', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 6)
      await generateHeats(1, undefined, db) // 6 in the heat for 4 places

      await expect(validateEvent(1, db)).rejects.toThrow()
      expect((db.prepare(`SELECT COUNT(*) AS c FROM heat WHERE racestatus = 5`).get() as { c: number }).c).toBe(0)
    })

    it('does not block an event with no limit (maxentries=0)', async () => {
      addEvent(1, 601, 16, 0)
      addEntries(1, 20)
      await generateHeats(1, undefined, db)
      const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid
      await validateHeat(heat, db)
      expect(heatStatus(heat)).toBe(5)
    })
  })

  describe('heat list', () => {
    it('exposes positionLimit for beach events only (none when the limit is 0)', async () => {
      setup('BEACH')
      addEvent(1, 601, 16, 8)
      addEvent(2, 603, 6, null)
      addEvent(3, 604, 16, 0)
      const sessions = await getHeatListSessions(db)
      const byId = new Map(sessions[0].events.map(e => [e.id, e.positionLimit]))
      expect(byId.get(1)).toBe(8)
      expect(byId.get(2)).toBe(6)
      expect(byId.get(3)).toBeUndefined()
    })

    it('has no positionLimit on a pool meet', async () => {
      setup('POOL')
      addEvent(1, 501, 50, 8)
      const sessions = await getHeatListSessions(db)
      expect(sessions[0].events[0].positionLimit).toBeUndefined()
    })
  })
})

// ── Places in the heat ────────────────────────────────────────────────────────

describe('Beach heat places: un-marking a DNS needs a free place; adding back reuses the entry', () => {
  let db: Database.Database
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'Session 1', 1, 8)`)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent, maxentries) VALUES (1, 1, 601, 1, 1, 5, 1, 'F', 4)`)
    for (let i = 1; i <= 6; i++) {
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (${i}, 1, 'A', 'N${i}', 1, '2000-01-01', 'CAN', 'A${i}')`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid) VALUES (${1000 + i}, ${i}, 1)`)
    }
  })

  afterEach(() => cleanup())

  const status = (id: number) => (db.prepare(`SELECT resultstatus AS s FROM swimresult WHERE swimresultid = ${id}`).get() as { s: number | null }).s

  it('refuses to un-mark a DNS while the heat has all its places, allows it once somebody is taken out', async () => {
    await generateHeats(1, undefined, db) // 6 in the heat, 4 places
    db.exec(`UPDATE swimresult SET resultstatus = ${RS_DNS} WHERE swimresultid IN (1005, 1006)`) // 4 left: full

    await expect(saveResult(1005, undefined, null, null, undefined, null, db)).rejects.toThrow(/compl|full/i)
    expect(status(1005)).toBe(RS_DNS)

    db.exec(`UPDATE swimresult SET heatid = NULL, lane = NULL WHERE swimresultid = 1001`) // taken out of the heat
    await saveResult(1005, undefined, null, null, undefined, null, db)
    expect(status(1005)).toBeNull()
  })

  it('only guards the way back: other edits of an over-full heat are never blocked', async () => {
    await generateHeats(1, undefined, db) // 6 in the running for 4 places
    await saveResult(1001, undefined, null, 'DNF', undefined, null, db)
    await saveResult(1002, '3', null, null, undefined, null, db)
    expect(status(1001)).not.toBeNull()
  })

  it('adding back an athlete taken out of the heat reuses their entry (no duplicate)', async () => {
    await generateHeats(1, undefined, db)
    const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid
    db.exec(`UPDATE swimresult SET heatid = NULL, lane = NULL WHERE swimresultid = 1001`)

    const id = await addLateEntry(1, 1, heat, 9, null, db)

    expect(id).toBe(1001)
    expect((db.prepare(`SELECT COUNT(*) AS c FROM swimresult WHERE athleteid = 1 AND swimeventid = 1`).get() as { c: number }).c).toBe(1)
    expect(db.prepare(`SELECT heatid, lane FROM swimresult WHERE swimresultid = 1001`).get()).toEqual({ heatid: heat, lane: 9 })
  })

  it('a late entry for an athlete with no entry creates one, with no automatic DNS even when full', async () => {
    await generateHeats(1, undefined, db)
    const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (50, 1, 'L', 'Late', 1, '2000-01-01', 'CAN')`)

    const id = await addLateEntry(50, 1, heat, 7, null, db)

    expect(id).not.toBe(1001)
    expect(status(id)).toBeNull()
  })

  it('does not apply to pool meets', async () => {
    db.exec(`UPDATE bsglobal SET data = 'POOL' WHERE name = 'MEET_TYPE'`)
    db.exec(`UPDATE swimresult SET resultstatus = ${RS_DNS}`)
    await saveResult(1001, undefined, null, null, undefined, null, db)
    expect(status(1001)).toBeNull()
  })
})

describe('getAvailableAthletesForEvent', () => {
  it('returns each athlete with their beach number so the late-entry popup can show and search it', async () => {
    const t = createTestDb()
    const db = t.db
    try {
      db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
      db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
      db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'S', 1, 8)`)
      db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
      db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 601, 1, 1, 5, 1, 'F')`)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation, nameprefix) VALUES (1, 1, 'A', 'Numbered', 1, '2000-01-01', 'CAN', 'A501')`)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (2, 1, 'B', 'Plain', 1, '2000-01-01', 'CAN')`)
      const list = await getAvailableAthletesForEvent(1, db)
      expect(list.find((x) => x.lastName === 'Numbered')?.beachNumber).toBe('A501')
      expect(list.find((x) => x.lastName === 'Plain')?.beachNumber).toBeUndefined()
    } finally {
      t.cleanup()
    }
  })
})

describe('late-entry candidates are filtered by age category', () => {
  it('offers only athletes who may enter the event, and the refused ones would be refused by addLateEntry', async () => {
    const t = createTestDb()
    const db = t.db
    try {
      db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
      db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
      db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'S', 1, 8)`)
      db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (601, 16, 'Drapeau', 1, 1, 1)`)
      db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 601, 1, 1, 5, 1, 'F')`)
      db.exec(`INSERT INTO agegroup (agegroupid, swimeventid, agemin, agemax, gender, sortcode) VALUES (10, 1, 15, 18, 1, 1)`)
      const year = new Date().getFullYear()
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (1, 1, 'Y', 'Teen', 1, '${year - 16}-06-01', 'CAN')`)
      db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (2, 1, 'O', 'Senior', 1, '${year - 40}-06-01', 'CAN')`)

      const list = await getAvailableAthletesForEvent(1, db)
      expect(list.map((a) => a.lastName)).toEqual(['Teen'])

      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 4, 100)`)
      await expect(addLateEntry(2, 1, 1, 1, null, db)).rejects.toThrow(/cat/i)
      await addLateEntry(1, 1, 1, 1, null, db)
    } finally {
      t.cleanup()
    }
  })
})

describe('relay team added into a beach heat', () => {
  function setupRelay() {
    const t = createTestDb()
    const db = t.db
    db.exec(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH')`)
    db.exec(`INSERT INTO club (clubid, code, name, nation) VALUES (1, 'ABC', 'Alpha Club', 'CAN')`)
    db.exec(`INSERT INTO swimsession (swimsessionid, sessionnumber, name, lanemin, lanemax) VALUES (1, 1, 'S', 1, 8)`)
    db.exec(`INSERT INTO swimstyle (swimstyleid, distance, name, relaycount, stroke, sortcode) VALUES (604, 2, 'Relais', 4, 1, 1)`)
    db.exec(`INSERT INTO swimevent (swimeventid, swimsessionid, swimstyleid, eventnumber, gender, round, sortcode, internalevent) VALUES (1, 1, 604, 1, 3, 5, 1, 'F')`)
    db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 4, 100)`)
    for (let i = 1; i <= 3; i++) db.exec(`INSERT INTO relay (relayid, clubid, swimeventid, name, teamnumber) VALUES (${i}, 1, 1, 'T${i}', ${i})`)
    return t
  }
  const status = (db: Database.Database, id: number) => (db.prepare(`SELECT resultstatus AS s FROM relay WHERE relayid = ?`).get(id) as { s: number | null }).s

  const seat = (db: Database.Database, id: number, lane: number) =>
    db.prepare(`UPDATE relay SET heatid = 1, lane = ? WHERE relayid = ?`).run(lane, id)

  it('assigning a team into a full heat never marks it DNS (the page flags the extra rows instead)', async () => {
    const t = setupRelay() // limit = 2 places (distance 2); teams 1 and 2 already seeded
    try {
      seat(t.db, 1, 1)
      seat(t.db, 2, 2)
      await assignRelayToHeatLane(3, 1, 3, t.db)
      expect(status(t.db, 3)).toBeNull()
      expect((t.db.prepare(`SELECT heatid FROM relay WHERE relayid = 3`).get() as { heatid: number }).heatid).toBe(1)
    } finally {
      t.cleanup()
    }
  })
})
