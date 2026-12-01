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

    it('refuses to validate a heat with more entries in the running than places, allows it once absentees are DNS', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 6)
      await generateHeats(1, undefined, db) // 6 entries, limit 4 → 2 are set to DNS automatically
      const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid

      // The marshal brings one back: 5 in the running for 4 places
      const dns = db.prepare(`SELECT swimresultid FROM swimresult WHERE resultstatus = ${RS_DNS}`).all() as Array<{ swimresultid: number }>
      expect(dns).toHaveLength(2)
      db.prepare(`UPDATE swimresult SET resultstatus = NULL WHERE swimresultid = ?`).run(dns[0].swimresultid)

      await expect(validateHeat(heat, db)).rejects.toThrow(/5 .*4/)
      expect(heatStatus(heat)).not.toBe(5)

      // WDR counts as absent too
      db.prepare(`UPDATE swimresult SET resultstatus = ${RS_WDR} WHERE swimresultid = ?`).run(dns[0].swimresultid)
      await validateHeat(heat, db)
      expect(heatStatus(heat)).toBe(5)
    })

    it('the event-level validate is blocked the same way, and nothing gets validated', async () => {
      addEvent(1, 601, 16, 4)
      addEntries(1, 6)
      await generateHeats(1, undefined, db)
      db.prepare(`UPDATE swimresult SET resultstatus = NULL`).run() // everybody back in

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

// ── Presence (= not DNS) ──────────────────────────────────────────────────────

describe('Beach presence: present = not DNS, at most `limit` present', () => {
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

  const dnsIds = () => (db.prepare(`SELECT swimresultid AS id FROM swimresult WHERE resultstatus = ${RS_DNS} ORDER BY swimresultid`).all() as Array<{ id: number }>).map((r) => r.id)

  it('refuses to bring an absent entry back while the event is full, allows it after another is marked absent', async () => {
    await generateHeats(1, undefined, db) // 6 entries, 4 places → 2 DNS
    const [absent1, absent2] = dnsIds()

    await expect(saveResult(absent1, undefined, null, null, undefined, null, db)).rejects.toThrow(/complète|full/i)
    expect(dnsIds()).toContain(absent1)

    // Mark a present one absent, then absent1 may come back
    const present = (db.prepare(`SELECT swimresultid AS id FROM swimresult WHERE resultstatus IS NULL LIMIT 1`).get() as { id: number }).id
    await saveResult(present, undefined, null, 'DNS', undefined, null, db)
    await saveResult(absent1, undefined, null, null, undefined, null, db)
    expect(dnsIds()).toEqual([absent2, present].sort((a, b) => a - b))
  })

  it('only guards the way back: other edits of an over-full event are never blocked', async () => {
    // Nobody DNS: 6 present for 4 places (legacy state). Recording a status must still work.
    await saveResult(1001, undefined, null, 'DNF', undefined, null, db)
    await saveResult(1002, '3', null, null, undefined, null, db)
    expect((db.prepare(`SELECT resultstatus AS s FROM swimresult WHERE swimresultid = 1001`).get() as { s: number }).s).not.toBeNull()
  })

  it('a late entry into a full event starts absent (DNS); into a non-full one it starts present', async () => {
    await generateHeats(1, undefined, db) // full: 4 present
    const heat = (db.prepare(`SELECT heatid FROM heat WHERE swimeventid = 1`).get() as { heatid: number }).heatid
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (50, 1, 'L', 'Late', 1, '2000-01-01', 'CAN')`)
    db.exec(`INSERT INTO athlete (athleteid, clubid, firstname, lastname, gender, birthdate, nation) VALUES (51, 1, 'M', 'Later', 1, '2000-01-01', 'CAN')`)

    const full = await addLateEntry(50, 1, heat, 7, null, db)
    expect((db.prepare(`SELECT resultstatus AS s FROM swimresult WHERE swimresultid = ?`).get(full) as { s: number | null }).s).toBe(RS_DNS)

    // One present marked absent → room for one more
    const present = (db.prepare(`SELECT swimresultid AS id FROM swimresult WHERE resultstatus IS NULL LIMIT 1`).get() as { id: number }).id
    await saveResult(present, undefined, null, 'DNS', undefined, null, db)
    const room = await addLateEntry(51, 1, heat, 8, null, db)
    expect((db.prepare(`SELECT resultstatus AS s FROM swimresult WHERE swimresultid = ?`).get(room) as { s: number | null }).s).toBeNull()
  })

  it('does not apply to pool meets', async () => {
    db.exec(`UPDATE bsglobal SET data = 'POOL' WHERE name = 'MEET_TYPE'`)
    db.exec(`UPDATE swimresult SET resultstatus = ${RS_DNS}`)
    await saveResult(1001, undefined, null, null, undefined, null, db)
    expect(dnsIds()).not.toContain(1001)
  })
})

// ── Late-entry candidates carry the beach number ──────────────────────────────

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

describe('relay team added late into a beach event', () => {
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

  it('starts absent (DNS) when every place is taken', async () => {
    const t = setupRelay() // limit = 2 places (distance 2); teams 1 and 2 already seeded
    try {
      seat(t.db, 1, 1)
      seat(t.db, 2, 2)
      await assignRelayToHeatLane(3, 1, 3, t.db)
      expect(status(t.db, 3)).toBe(RS_DNS)
    } finally {
      t.cleanup()
    }
  })

  it('starts present when there is room', async () => {
    const t = setupRelay()
    try {
      t.db.exec(`DELETE FROM relay WHERE relayid = 3`) // two teams for two places
      seat(t.db, 1, 1)
      await assignRelayToHeatLane(2, 1, 2, t.db)
      expect(status(t.db, 2)).toBeNull()
    } finally {
      t.cleanup()
    }
  })

  it('moving a team that is already in a heat never flips its status', async () => {
    const t = setupRelay()
    try {
      seat(t.db, 1, 1)
      seat(t.db, 2, 2)
      await assignRelayToHeatLane(1, 1, 5, t.db) // move within the heat (team 3 is still unseeded)
      expect(status(t.db, 1)).toBeNull()
    } finally {
      t.cleanup()
    }
  })
})
