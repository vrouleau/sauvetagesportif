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
import { generateHeats, saveResult, validateHeat, validateEvent, getHeatListSessions } from '../src/main/db'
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
