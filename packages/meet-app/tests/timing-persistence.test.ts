// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect } from 'vitest'
import { createTestDb, seedMeet } from './helpers'
import { applyTimingResultsToDb, validateHeat } from '../src/main/db'
import { QuantumBridge } from '../src/main/quantum'
import { OmnisportBridge } from '../src/main/omnisport'

describe('applyTimingResultsToDb', () => {
  it('returns no-heat when heatId is 0', async () => {
    const { db, cleanup } = createTestDb()
    try {
      const outcome = await applyTimingResultsToDb(0, [], db)
      expect(outcome).toEqual({ applied: false, changed: false, savedCount: 0, reason: 'no-heat' })
    } finally {
      cleanup()
    }
  })

  it('persists individual results, splits, reaction time, and backup times', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seedMeet(db)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 4, 1)`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, heatid, lane, agegroupid) VALUES (1, 1, 1, 1, 4, 1)`)

      const payload = [
        {
          lane: 4,
          swimtime: '00:01:05.42',
          reactiontime: 0.65,
          backuptimes: ['00:01:05.38', '00:01:05.47', ''],
          status: '',
          splits: [{ distance: 50, swimtime: '00:00:31.10' }],
        },
      ]

      const first = await applyTimingResultsToDb(1, payload, db)
      expect(first).toEqual({ applied: true, changed: true, savedCount: 1 })

      const row = db.prepare(
        `SELECT swimtime, padtime, reactiontime, backuptime1, backuptime2, backuptime3, resultstatus FROM swimresult WHERE swimresultid = 1`
      ).get() as Record<string, number | null>
      expect(row.swimtime).toBe(65420)
      expect(row.padtime).toBe(65420)
      expect(row.reactiontime).toBe(650)
      expect(row.backuptime1).toBe(65380)
      expect(row.backuptime2).toBe(65470)
      expect(row.backuptime3).toBeNull()
      expect(row.resultstatus).toBeNull()

      const splits = db.prepare(`SELECT distance, swimtime FROM split WHERE swimresultid = 1`).all() as Array<{ distance: number; swimtime: number }>
      expect(splits).toEqual([{ distance: 50, swimtime: 31100 }])

      // Replaying the exact same payload reports changed: false
      const second = await applyTimingResultsToDb(1, payload, db)
      expect(second).toEqual({ applied: true, changed: false, savedCount: 1 })
    } finally {
      cleanup()
    }
  })

  it('persists relay results, splits, reaction time, and backup times', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seedMeet(db)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (2, 1, 2, 4, 2)`)
      db.prepare(`INSERT INTO relay (relayid, swimeventid, clubid, heatid, lane, agegroupid) VALUES (900, 1, 1, 2, 3, 1)`).run()

      const outcome = await applyTimingResultsToDb(2, [
        {
          lane: 3,
          swimtime: '00:02:10.50',
          reactiontime: 0.42,
          backuptimes: ['00:02:10.48', '', ''],
          status: 'DSQ',
          splits: [{ distance: 50, swimtime: '00:00:30.00' }],
        },
      ], db)
      expect(outcome).toEqual({ applied: true, changed: true, savedCount: 1 })

      const row = db.prepare(
        `SELECT swimtime, padtime, reactiontime, backuptime1, resultstatus FROM relay WHERE relayid = 900`
      ).get() as Record<string, number | null>
      expect(row.swimtime).toBe(130500)
      expect(row.padtime).toBe(130500)
      expect(row.reactiontime).toBe(420)
      expect(row.backuptime1).toBe(130480)
      expect(row.resultstatus).not.toBeNull()

      const splits = db.prepare(`SELECT distance, swimtime FROM relaysplit WHERE relayid = 900`).all() as Array<{ distance: number; swimtime: number }>
      expect(splits).toEqual([{ distance: 50, swimtime: 30000 }])
    } finally {
      cleanup()
    }
  })

  it('skips validated heats', async () => {
    const { db, cleanup } = createTestDb()
    try {
      seedMeet(db)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (3, 1, 3, 4, 3)`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, heatid, lane, agegroupid) VALUES (2, 1, 1, 3, 2, 1)`)
      await validateHeat(3, db)

      const outcome = await applyTimingResultsToDb(3, [
        { lane: 2, swimtime: '00:01:00.00', reactiontime: 0.5, backuptimes: [], status: '', splits: [] },
      ], db)
      expect(outcome).toEqual({ applied: false, changed: false, savedCount: 0, reason: 'validated' })
    } finally {
      cleanup()
    }
  })
})

describe('bridge getStatus and session tracking', () => {
  it('QuantumBridge tracks session and resets on stop', () => {
    const fakeWebContents = { send: () => {} } as any
    const q = new QuantumBridge(fakeWebContents)
    expect(q.getStatus()).toEqual({ connected: false, active: false, version: '', transport: 'file', session: null })
    q.setSession({ id: 7, number: 2, name: 'PM' })
    expect(q.getStatus().session).toEqual({ id: 7, number: 2, name: 'PM' })
    q.stop()
    expect(q.getStatus().session).toBeNull()
  })

  it('OmnisportBridge tracks session and resets on stop', () => {
    const fakeWebContents = { send: () => {} } as any
    const o = new OmnisportBridge(fakeWebContents)
    expect(o.getStatus()).toEqual({
      connected: false,
      active: false,
      version: '',
      transport: 'serial',
      meetFiles: [],
      meetFile: '',
      autoPoll: false,
      session: null,
    })
    o.setSession({ id: 3, number: 1, name: 'AM' })
    expect(o.getStatus().session).toEqual({ id: 3, number: 1, name: 'AM' })
    o.stop()
    expect(o.getStatus().session).toBeNull()
  })
})
