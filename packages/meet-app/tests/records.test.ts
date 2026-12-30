// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDb } from './helpers'
import { join } from 'path'
import { unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { importLenex, writeZipSingleEntry } from '../src/main/lenex'
import { getBrokenRecordsForEvents, buildQuantumRecordListsXml, getFastestRecordTimesForEvents } from '../src/main/records'
import { getResultsList } from '../src/main/db'
import { saveSMB, restoreSMB } from '../src/main/smb'
import { SqliteBackend } from '../src/main/sqliteBackend'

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

  it('deduplicates badges to one per recordListId and enforces Open 19+ age bound', () => {
    const lxf = `<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0">
  <MEETS>
    <MEET name="Age Bound Meet" course="SCM">
      <AGEDATE type="DATE" value="2026-12-31" />
      <SESSIONS>
        <SESSION number="1" date="2026-06-01" course="SCM">
          <EVENTS>
            <EVENT eventid="20" number="1" gender="M" round="TIM">
              <SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" stroke="FREE" name="200m Obstacles" />
              <AGEGROUPS>
                <AGEGROUP agegroupid="200" agemin="15" agemax="18" gender="M" />
                <AGEGROUP agegroupid="201" agemin="19" agemax="-1" gender="M" />
              </AGEGROUPS>
            </EVENT>
          </EVENTS>
        </SESSION>
      </SESSIONS>
      <CLUBS>
        <CLUB clubid="1" name="Club A" code="CA" nation="CAN">
          <ATHLETES>
            <ATHLETE athleteid="201" firstname="Jr" lastname="Fast" gender="M" birthdate="2009-05-01">
              <ENTRIES><ENTRY eventid="20" agegroupid="200" entrytime="00:02:10.00" /></ENTRIES>
            </ATHLETE>
            <ATHLETE athleteid="202" firstname="Sr" lastname="FastOpen" gender="M" birthdate="2000-05-01">
              <ENTRIES><ENTRY eventid="20" agegroupid="201" entrytime="00:02:10.00" /></ENTRIES>
            </ATHLETE>
          </ATHLETES>
        </CLUB>
      </CLUBS>
    </MEET>
  </MEETS>
  <RECORDLISTS>
    <RECORDLIST name="Canadien" code="CAN" type="NR" course="SCM" gender="M" updatemode="1">
      <AGEGROUP agemin="15" agemax="18" />
      <RECORDS>
        <RECORD swimtime="00:02:00.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" stroke="FREE" />
          <ATHLETE firstname="Old" lastname="Jr" gender="M" />
        </RECORD>
      </RECORDS>
    </RECORDLIST>
    <RECORDLIST name="Canadien" code="CAN" type="NR" course="SCM" gender="M" updatemode="1">
      <AGEGROUP agemin="19" />
      <RECORDS>
        <RECORD swimtime="00:02:05.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" stroke="FREE" />
          <ATHLETE firstname="Old" lastname="Open" gender="M" />
        </RECORD>
      </RECORDS>
    </RECORDLIST>
    <RECORDLIST name="Canadien" code="CAN" type="NR" course="SCM" gender="M" updatemode="1">
      <RECORDS>
        <RECORD swimtime="00:02:15.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="503" distance="200" relaycount="1" stroke="FREE" />
          <ATHLETE firstname="Old" lastname="Unbounded" gender="M" />
        </RECORD>
      </RECORDS>
    </RECORDLIST>
  </RECORDLISTS>
</LENEX>`
    const lxfPath = join(tmpdir(), `records-dedup-${Date.now()}-${Math.random()}.lxf`)
    writeZipSingleEntry(lxfPath, 'meet.lef', lxf)
    try {
      importLenex(lxfPath, db as never)
    } finally {
      try { unlinkSync(lxfPath) } catch {}
    }

    const ev = db.prepare(`SELECT swimeventid FROM swimevent LIMIT 1`).get() as { swimeventid: number }
    const jr = db.prepare(`SELECT r.swimresultid FROM swimresult r JOIN athlete a ON a.athleteid=r.athleteid WHERE a.lastname='Fast'`).get() as { swimresultid: number }
    const sr = db.prepare(`SELECT r.swimresultid FROM swimresult r JOIN athlete a ON a.athleteid=r.athleteid WHERE a.lastname='FastOpen'`).get() as { swimresultid: number }

    db.prepare(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus) VALUES (600, ?, 1, 5)`).run(ev.swimeventid)
    // Jr (17) swims 1:58.00 -> beats 15-18 (2:00) AND unbounded (2:15), must get ONLY ONE 'CAN' badge
    db.prepare(`UPDATE swimresult SET heatid = 600, lane = 1, swimtime = 118000 WHERE swimresultid = ?`).run(jr.swimresultid)
    // Sr (26) swims 2:02.00 -> beats Open 19+ (2:05) -> gets 'CAN' badge
    db.prepare(`UPDATE swimresult SET heatid = 600, lane = 2, swimtime = 122000 WHERE swimresultid = ?`).run(sr.swimresultid)

    const broken = getBrokenRecordsForEvents([ev.swimeventid], db as never)
    expect(broken.get(jr.swimresultid)?.map(b => b.code)).toEqual(['CAN'])
    expect(broken.get(sr.swimresultid)?.map(b => b.code)).toEqual(['CAN'])
  })

  it('imports relay records with RELAYPOSITIONS and detects broken relay records', () => {
    const lxf = `<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0">
  <MEETS>
    <MEET name="Relay Meet" course="SCM">
      <AGEDATE type="DATE" value="2026-12-31" />
      <SESSIONS>
        <SESSION number="1" date="2026-06-01" course="SCM">
          <EVENTS>
            <EVENT eventid="30" number="1" gender="M" round="TIM">
              <SWIMSTYLE swimstyleid="528" distance="50" relaycount="4" stroke="FREE" name="4x50m Relais obstacles" />
              <AGEGROUPS>
                <AGEGROUP agegroupid="300" agemin="15" agemax="18" gender="M" />
              </AGEGROUPS>
            </EVENT>
          </EVENTS>
        </SESSION>
      </SESSIONS>
      <CLUBS>
        <CLUB clubid="1" name="Club A" code="CA" nation="CAN">
          <RELAYS>
            <RELAY name="Team Fast" gender="M" number="1">
              <ENTRIES><ENTRY eventid="30" agegroupid="300" entrytime="00:02:00.00" /></ENTRIES>
            </RELAY>
          </RELAYS>
        </CLUB>
      </CLUBS>
    </MEET>
  </MEETS>
  <RECORDLISTS>
    <RECORDLIST name="Provincial" code="QC" type="CR" course="SCM" gender="M" updatemode="1">
      <AGEGROUP agemin="15" agemax="18" />
      <RECORDS>
        <RECORD swimtime="00:01:55.00" status="APPROVED">
          <SWIMSTYLE swimstyleid="528" distance="50" relaycount="4" stroke="FREE" />
          <RELAY name="Old Relay">
            <CLUB name="Old Club" code="OLD" nation="CAN" />
            <RELAYPOSITIONS>
              <RELAYPOSITION number="1" firstname="A" lastname="One" gender="M" birthdate="2008-01-01" />
              <RELAYPOSITION number="2" firstname="B" lastname="Two" gender="M" birthdate="2008-02-01" />
            </RELAYPOSITIONS>
          </RELAY>
        </RECORD>
      </RECORDS>
    </RECORDLIST>
  </RECORDLISTS>
</LENEX>`
    const lxfPath = join(tmpdir(), `records-relay-${Date.now()}-${Math.random()}.lxf`)
    writeZipSingleEntry(lxfPath, 'meet.lef', lxf)
    try {
      importLenex(lxfPath, db as never)
    } finally {
      try { unlinkSync(lxfPath) } catch {}
    }

    const posCount = (db.prepare(`SELECT COUNT(*) AS c FROM recordposition`).get() as { c: number }).c
    expect(posCount).toBe(2)

    const ev = db.prepare(`SELECT swimeventid FROM swimevent LIMIT 1`).get() as { swimeventid: number }
    const rel = db.prepare(`SELECT relayid FROM relay LIMIT 1`).get() as { relayid: number }
    db.prepare(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus) VALUES (700, ?, 1, 5)`).run(ev.swimeventid)
    db.prepare(`UPDATE relay SET heatid = 700, lane = 1, swimtime = 110000 WHERE relayid = ?`).run(rel.relayid)

    const broken = getBrokenRecordsForEvents([ev.swimeventid], db as never)
    expect(broken.get(rel.relayid)?.map(b => b.code)).toEqual(['QC'])
  })

  it('emits full accented Quantum style names for MED and PT', () => {
    seedBasicPoolMeet('LCM', 'F')
    db.prepare(`INSERT OR IGNORE INTO swimstyle (swimstyleid, code, distance, relaycount, stroke, name) VALUES (526, 'ID526', 100, 1, 0, '100m Sauvetage Combiné')`).run()
    db.prepare(`INSERT OR IGNORE INTO swimstyle (swimstyleid, code, distance, relaycount, stroke, name) VALUES (521, 'ID521', 4, 1, 0, '4m Lancer de précision')`).run()
    db.prepare(`INSERT INTO record (recordid, recordlistid, course, gender, swimstyleid, swimtime) VALUES (900, 1, 1, 1, 526, 70000)`).run()
    db.prepare(`INSERT INTO record (recordid, recordlistid, course, gender, swimstyleid, swimtime) VALUES (901, 1, 1, 1, 521, 15000)`).run()

    const xml = buildQuantumRecordListsXml(db as never)
    expect(xml).toContain('stroke="Sauv. Combiné/Rescue Medley" code="MED"')
    expect(xml).toContain('stroke="Lancer Précis/Precision Throw" code="PT"')
  })

  it('skips record detection on BEACH meets', () => {
    const { eventId } = seedBasicPoolMeet('LCM', 'F')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', 'BEACH') ON CONFLICT(name) DO UPDATE SET data='BEACH'`).run()

    const broken = getBrokenRecordsForEvents([eventId], db as never)
    expect(broken.size).toBe(0)
  })

  it('round-trips record tables through saveSMB and restoreSMB', () => {
    seedBasicPoolMeet('LCM', 'F')
    db.prepare(
      `INSERT INTO recordposition (recordid, relaynumber, firstname, lastname, gender, birthdate)
       VALUES (1, 1, 'Leg', 'One', 1, '2008-01-01')`
    ).run()

    const smbPath = join(tmpdir(), `records-smb-${Date.now()}-${Math.random()}.smb`)
    const t2 = createTestDb()
    try {
      saveSMB(smbPath, new SqliteBackend(db) as never)
      restoreSMB(smbPath, new SqliteBackend(t2.db) as never)
      expect((t2.db.prepare(`SELECT COUNT(*) AS c FROM recordlist`).get() as { c: number }).c).toBe(2)
      expect((t2.db.prepare(`SELECT COUNT(*) AS c FROM recordagegroup`).get() as { c: number }).c).toBe(1)
      expect((t2.db.prepare(`SELECT COUNT(*) AS c FROM recordlistagegroup`).get() as { c: number }).c).toBe(1)
      expect((t2.db.prepare(`SELECT COUNT(*) AS c FROM record`).get() as { c: number }).c).toBe(2)
      expect((t2.db.prepare(`SELECT COUNT(*) AS c FROM recordposition`).get() as { c: number }).c).toBe(1)
    } finally {
      t2.cleanup()
      try { unlinkSync(smbPath) } catch {}
    }
  })

  it('returns fastest matching record time per event for OmniSport cmd 206', () => {
    const { eventId } = seedBasicPoolMeet('LCM', 'F')
    // Event is regular M 100m LCM; QC (updatemode=3) is 60000ms, MA (updatemode=2) is 65000ms
    const fastest = getFastestRecordTimesForEvents([eventId], db as never)
    expect(fastest.get(eventId)).toBe(60000)

    db.prepare(`INSERT INTO record (recordid, recordlistid, course, gender, swimstyleid, swimtime) VALUES (999, 1, 1, 1, 501, 55120)`).run()
    expect(getFastestRecordTimesForEvents([eventId], db as never).get(eventId)).toBe(55120)
  })
})
