// SPDX-License-Identifier: AGPL-3.0-or-later
// Splash-style results LENEX: age group comes from RANKINGS, relays carry <RESULTS>.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import { unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import type Database from 'better-sqlite3'
import { createTestDb } from './helpers'
import { importLenex, writeZipSingleEntry } from '../src/main/lenex'

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<LENEX version="3.0"><MEETS><MEET name="M" city="C" nation="CAN" course="LCM">
 <SESSIONS><SESSION number="1"><EVENTS>
  <EVENT eventid="10" number="1" gender="F" round="TIM">
   <SWIMSTYLE swimstyleid="501" distance="100" relaycount="1" name="Obstacle" />
   <AGEGROUPS>
    <AGEGROUP agegroupid="11" agemin="15" agemax="18" />
    <AGEGROUP agegroupid="12" agemin="19" agemax="-1"><RANKINGS><RANKING place="1" resultid="100" /></RANKINGS></AGEGROUP>
   </AGEGROUPS>
   <HEATS><HEAT heatid="20" agegroupid="12" final="B" number="1" status="OFFICIAL" /></HEATS>
  </EVENT>
  <EVENT eventid="30" number="2" gender="F" round="TIM">
   <SWIMSTYLE swimstyleid="520" distance="50" relaycount="4" name="Relay" />
   <AGEGROUPS><AGEGROUP agegroupid="31" agemin="15" agemax="18"><RANKINGS><RANKING place="1" resultid="200" /></RANKINGS></AGEGROUP></AGEGROUPS>
   <HEATS><HEAT heatid="40" number="1" status="OFFICIAL" /></HEATS>
  </EVENT>
 </EVENTS></SESSION></SESSIONS>
 <CLUBS><CLUB clubid="1" code="AAA" name="A">
  <ATHLETES><ATHLETE athleteid="7" firstname="F" lastname="L" gender="F" birthdate="2000-01-01">
   <RESULTS><RESULT resultid="100" eventid="10" heatid="20" lane="3" swimtime="00:01:00.00" /></RESULTS>
  </ATHLETE></ATHLETES>
  <RELAYS><RELAY number="1" gender="F" name="A1"><RESULTS>
   <RESULT resultid="200" eventid="30" heatid="40" lane="4" swimtime="00:02:00.00">
    <RELAYPOSITIONS><RELAYPOSITION athleteid="7" number="1" /></RELAYPOSITIONS>
   </RESULT>
  </RESULTS></RELAY></RELAYS>
 </CLUB></CLUBS>
</MEET></MEETS></LENEX>`

describe('LENEX results import (Splash format)', () => {
  let db: Database.Database
  let cleanup: () => void
  const path = join(tmpdir(), `test-results-${randomBytes(4).toString('hex')}.lxf`)

  beforeEach(() => {
    const t = createTestDb()
    db = t.db
    cleanup = t.cleanup
    writeZipSingleEntry(path, 'meet.lef', XML)
    expect(importLenex(path, db).errors).toEqual([])
  })
  afterEach(() => { cleanup(); unlinkSync(path) })

  it('takes each result age group from RANKINGS', () => {
    expect(db.prepare('SELECT agegroupid FROM swimresult').get()).toEqual({ agegroupid: 12 })
  })

  it('imports relay RESULTS with heat, time and swimmers', () => {
    expect(db.prepare('SELECT agegroupid, heatid, lane, swimtime, name FROM relay').get())
      .toEqual({ agegroupid: 31, heatid: 40, lane: 4, swimtime: 120000, name: 'A1' })
    expect(db.prepare('SELECT COUNT(*) AS c FROM relayposition').get()).toEqual({ c: 1 })
  })

  it('keeps the Final letter on the heat and its swims', () => {
    expect(db.prepare('SELECT agegroupid, finalcode FROM heat WHERE heatid = 20').get())
      .toEqual({ agegroupid: 12, finalcode: 'B' })
    expect(db.prepare('SELECT qualcode FROM swimresult').get()).toEqual({ qualcode: 'B' })
  })

  it('imports OFFICIAL heats as validated', () => {
    expect(db.prepare('SELECT DISTINCT racestatus FROM heat').all()).toEqual([{ racestatus: 5 }])
  })
})
