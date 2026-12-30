// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb } from './helpers'
import { join } from 'path'
import { unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { importLenex, writeZipSingleEntry } from '../src/main/lenex'
import { getBrokenRecordsForEvents, buildQuantumRecordListsXml } from '../src/main/records'
import { getResultsList } from '../src/main/db'

describe('Record Lists (import, broken detection, Quantum XML)', () => {
  let db: ReturnType<typeof createTestDb>['db']
  let cleanup: () => void

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
  })

  afterEach(() => {
    cleanup()
  })

  function seedBasicPoolMeet(course = 'LCM', masters = 'F'): {
    eventId: number
    r1: number
    r2: number
    r3: number
  } {
    const lxf = `<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0">
  <MEETS>
    <MEET name="Test Meet" course="${course}">
      <AGEDATE type="DATE" value="2026-12-31" />
      <SESSIONS>
        <SESSION number="1" date="2026-06-01" course="${course}">
          <EVENTS>
            <EVENT eventid="10" number="1" gender="M" round="TIM"${masters === 'T' ? ' type="MASTERS"' : ''}>
              <SWIMSTYLE swimstyleid="501" distance="100" relaycount="1" stroke="FREE" name="100m Obstacles" />
              <AGEGROUPS>
                <AGEGROUP agegroupid="100" agemin="15" agemax="18" gender="M" />
              </AGEGROUPS>
            </EVENT>
          </EVENTS>
        </SESSION>
      </SESSIONS>
      <CLUBS>
        <CLUB clubid="1" name="Club A" code="CA" nation="CAN">
          <ATHLETES>
            <ATHLETE athleteid="101" firstname="Alice" lastname="Fastest" gender="M" birthdate="2009-05-01">
              <ENTRIES><ENTRY eventid="10" agegroupid="100" entrytime="00:01:02.00" /></ENTRIES>
            </ATHLETE>
            <ATHLETE athleteid="102" firstname="Bob" lastname="SecondBeat" gender="M" birthdate="2009-06-01">
              <ENTRIES><ENTRY eventid="10" agegroupid="100" entrytime="00:01:03.00" /></ENTRIES>
            </ATHLETE>
            <ATHLETE athleteid="103" firstname="Carl" lastname="Tied" gender="M" birthdate="2009-07-01">
              <ENTRIES><ENTRY eventid="10" agegroupid="100" entrytime="00:01:04.00" /></ENTRIES>
            </ATHLETE>
          </ATHLETES>
        </CLUB>
      </CLUBS>
    </MEET>
  </MEETS>
  <RECORDLISTS>
    <RECORDLIST name="Quebec Records" code="QC" type="NR" course="${course}" gender="M" updatemode="3">
      <AGEGROUP agemin="15" agemax="18" />
      <RECORDS>
        <RECORD swimtime="00:01:00.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="501" distance="100" relaycount="1" stroke="FREE" />
          <ATHLETE firstname="Prev" lastname="Holder" gender="M" birthdate="2000-01-01">
            <CLUB name="Old Club" code="OLD" nation="CAN" />
          </ATHLETE>
          <MEETINFO name="Past Meet" city="Quebec" date="2024-03-10" />
        </RECORD>
      </RECORDS>
    </RECORDLIST>
    <RECORDLIST name="Masters Records" code="MA" type="CR" course="${course}" gender="M" updatemode="2">
      <RECORDS>
        <RECORD swimtime="00:01:05.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="501" distance="100" relaycount="1" stroke="FREE" />
          <ATHLETE firstname="Master" lastname="Holder" gender="M" birthdate="1980-01-01" />
        </RECORD>
      </RECORDS>
    </RECORDLIST>
  </RECORDLISTS>
</LENEX>`
    const lxfPath = join(tmpdir(), `records-test-${Date.now()}-${Math.random()}.lxf`)
    writeZipSingleEntry(lxfPath, 'meet.lef', lxf)
    try {
      importLenex(lxfPath, db as never)
    } finally {
      try { unlinkSync(lxfPath) } catch {}
    }

    const ev = db.prepare(`SELECT swimeventid FROM swimevent LIMIT 1`).get() as { swimeventid: number }
    const results = db.prepare(
      `SELECT r.swimresultid, a.lastname FROM swimresult r JOIN athlete a ON a.athleteid = r.athleteid ORDER BY a.lastname`
    ).all() as Array<{ swimresultid: number; lastname: string }>
    const byName = new Map(results.map(x => [x.lastname, x.swimresultid]))

    db.prepare(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus) VALUES (500, ?, 1, 5)`).run(ev.swimeventid)
    db.prepare(`UPDATE swimresult SET heatid = 500, lane = 1, swimtime = 58500 WHERE swimresultid = ?`).run(byName.get('Fastest'))
    db.prepare(`UPDATE swimresult SET heatid = 500, lane = 2, swimtime = 59500 WHERE swimresultid = ?`).run(byName.get('SecondBeat'))
    db.prepare(`UPDATE swimresult SET heatid = 500, lane = 3, swimtime = 60000 WHERE swimresultid = ?`).run(byName.get('Tied'))

    return {
      eventId: ev.swimeventid,
      r1: byName.get('Fastest')!,
      r2: byName.get('SecondBeat')!,
      r3: byName.get('Tied')!,
    }
  }

  it('ingests <RECORDLISTS>, flags only the fastest beating result, ignores ties & wrong updatemode', () => {
    const { eventId, r1, r2, r3 } = seedBasicPoolMeet('LCM', 'F')

    const broken = getBrokenRecordsForEvents([eventId], db as never)
    // r1 (58.50) beats 1:00.00 and is fastest -> gets QC (updatemode=3 regular), NOT MA (updatemode=2 masters only)
    expect(broken.get(r1)?.map(b => b.code)).toEqual(['QC'])
    // r2 (59.50) also beat 1:00.00, but is slower than r1 -> obsolete, not flagged
    expect(broken.get(r2)).toBeUndefined()
    // r3 (1:00.00) tied -> not beaten
    expect(broken.get(r3)).toBeUndefined()

    const list = getResultsList([eventId], db as never)
    expect(list).toHaveLength(1)
    const row1 = list[0].ageGroups[0].athletes.find(a => a.swimtime === 58500)
    const row2 = list[0].ageGroups[0].athletes.find(a => a.swimtime === 59500)
    expect(row1?.brokenRecords?.map(b => b.code)).toEqual(['QC'])
    expect(row2?.brokenRecords).toBeUndefined()
  })

  it('builds Quantum <RECORDLISTS> XML when populated and <RECORDLISTS></RECORDLISTS> when empty', () => {
    expect(buildQuantumRecordListsXml(db as never)).toBe('<RECORDLISTS></RECORDLISTS>')

    seedBasicPoolMeet('LCM', 'F')
    const xml = buildQuantumRecordListsXml(db as never)
    expect(xml).toContain('<RECORDLISTS>')
    expect(xml).toContain('<RECORDLIST gender="M">')
    expect(xml).toContain('swimtime="00:01:00.00"')
    expect(xml).toContain('stroke="Obstacle"')
    expect(xml).toContain('code="OBS"')
    expect(xml).toContain('</RECORDLISTS>')
  })
})
