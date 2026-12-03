// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({}))

import { parseQuantumResults } from '../src/main/quantum'

// Reply captured from Quantum-AQ 6.1.21.0 to `ASK RESULTS;EVENTID=1065;HEATID=4058`
const REPLY = `SEND RESULTS;START

<HEAT heatid="4058" order="0">
  <RESULTS>
    <RESULT lane="4" swimtime="00:00:01.00">
      <SPLITS />
    </RESULT>
    <RESULT lane="5" swimtime="00:00:02.00">
      <SPLITS />
    </RESULT>
    <RESULT lane="6" swimtime="00:00:03.00">
      <SPLITS />
    </RESULT>
  </RESULTS>
</HEAT>
SEND RESULTS;END
`

describe('parseQuantumResults', () => {
  it('reads every lane, including the first one after <RESULTS>', () => {
    const r = parseQuantumResults(REPLY)
    expect(r?.heatId).toBe(4058)
    expect(r?.results.map((x) => [x.lane, x.swimtime])).toEqual([
      [4, '00:00:01.00'],
      [5, '00:00:02.00'],
      [6, '00:00:03.00'],
    ])
    expect(r?.results.every((x) => x.splits.length === 0)).toBe(true)
  })

  it('reads splits and self-closing results', () => {
    const r = parseQuantumResults(`SEND RESULTS;START
<HEAT heatid="7"><RESULTS>
<RESULT lane="1" swimtime="00:01:02.34" reactiontime="+65"><SPLITS><SPLIT distance="50" swimtime="00:00:30.12" /></SPLITS></RESULT>
<RESULT lane="2" status="DNS" />
</RESULTS></HEAT>
SEND RESULTS;END`)
    expect(r?.results).toEqual([
      { lane: 1, swimtime: '00:01:02.34', reactiontime: 0.65, status: '', splits: [{ distance: 50, swimtime: '00:00:30.12' }], backuptimes: ['', '', ''] },
      { lane: 2, swimtime: '', reactiontime: null, status: 'DNS', splits: [], backuptimes: ['', '', ''] },
    ])
  })

  it('reads the reaction time as signed hundredths (Quantum FormatReactionTimeLenex)', () => {
    const r = parseQuantumResults(`SEND RESULTS;START
<HEAT heatid="9"><RESULTS>
<RESULT lane="1" swimtime="00:00:30.00" reactiontime="+65" />
<RESULT lane="2" swimtime="00:00:31.00" reactiontime="-3" />
<RESULT lane="3" swimtime="00:00:32.00" reactiontime="0.65" />
</RESULTS></HEAT>
SEND RESULTS;END`)
    expect(r?.results.map((x) => x.reactiontime)).toEqual([0.65, -0.03, null])
  })

  it('reads the backup buttons 1-3', () => {
    const r = parseQuantumResults(`SEND RESULTS;START
<HEAT heatid="9"><RESULTS>
<RESULT lane="3" swimtime="00:00:42.22" backuptime1="00:00:42.12" backuptime2="00:00:42.13" backuptime3=""><SPLITS /></RESULT>
</RESULTS></HEAT>
SEND RESULTS;END`)
    expect(r?.results[0].backuptimes).toEqual(['00:00:42.12', '00:00:42.13', ''])
  })

  it('returns null without a complete block', () => {
    expect(parseQuantumResults('SEND RESULTS;NOT FOUND')).toBeNull()
  })
})

import { QuantumBridge, type ScheduleEvent } from '../src/main/quantum'

describe('QuantumBridge ASK NAMES for one heat', () => {
  const athlete = (lane: number, lastName: string) => ({
    lane, athleteId: lane, lastName, firstName: 'X', nation: 'CAN', clubCode: 'C',
  })
  const schedule: ScheduleEvent[] = [{
    eventId: 1065, eventNumber: 1, gender: 'X', distance: 50, round: 'FIN',
    heats: [
      { heatId: 4057, heatNumber: 1, entries: [athlete(4, 'HeatOne')] },
      { heatId: 4058, heatNumber: 2, entries: [athlete(1, 'HeatTwo')] },
    ],
  }]

  it('answers with the heat Quantum asked for, not the last heat sent', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule(schedule)
    // Série 1 was the last heat sent with "→ Quantum"
    q.setActiveHeat({ eventId: 1065, eventNumber: 1, heatId: 4057, heatNumber: 1, gender: 'X', distance: 50,
      entries: [athlete(4, 'HeatOne')] })
    const xml = (q as unknown as { buildStartList(e: string, h: string): string }).buildStartList('1065', '4058')
    expect(xml).toContain('heatid="4058"')
    expect(xml).toContain('number="2"')
    expect(xml).toContain('HeatTwo')
    expect(xml).not.toContain('HeatOne')
  })
})

import { encodeCp1252, decodeCp1252 } from '../src/main/quantum'

describe('Quantum file encoding (Windows-1252)', () => {
  it('writes accented names as single Windows-1252 bytes, not UTF-8', () => {
    const b = encodeCp1252('Léa Fournier, Club de sauvetage de Sept-Îles')
    expect(b.includes(0xe9)).toBe(true)   // é
    expect(b.includes(0xce)).toBe(true)   // Î
    expect(b.includes(0xc3)).toBe(false)  // no UTF-8 lead byte ("LÃ©a")
    expect(decodeCp1252(b)).toBe('Léa Fournier, Club de sauvetage de Sept-Îles')
  })

  it('maps the Windows-1252 extras and replaces what it cannot hold', () => {
    expect([...encodeCp1252('Œuvre – “x” €')]).toEqual([0x8c, 0x75, 0x76, 0x72, 0x65, 0x20, 0x96, 0x20, 0x93, 0x78, 0x94, 0x20, 0x80])
    expect(decodeCp1252(encodeCp1252('Dvořák'))).toBe('Dvo?ák')
  })
})

import { swimstyleXml } from '../src/main/quantum'

describe('Quantum SWIMSTYLE (custom style short code)', () => {
  it('sends the Quantum short code as SWIMSTYLE@code with the real swimstyleid', () => {
    expect(swimstyleXml({ eventId: 1065, distance: 200, swimstyleName: '200m Obstacle Swim', swimstyleId: 503, swimstyleCode: 'OBS200' }, ''))
      .toBe('<SWIMSTYLE distance="200" relaycount="1" swimstyleid="503" name="200m Obstacle Swim" stroke="UNKNOWN" code="OBS200" />')
  })

  it('omits code when none is configured and falls back to the event id', () => {
    expect(swimstyleXml({ eventId: 1065, distance: 50, swimstyleName: 'A & "B"' }, ''))
      .toBe('<SWIMSTYLE distance="50" relaycount="1" swimstyleid="1065" name="A &amp; &quot;B&quot;" stroke="UNKNOWN" />')
  })

  it('puts the code in the ASK NAMES start list of a heat', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule([{ eventId: 7, eventNumber: 3, gender: 'F', distance: 100, swimstyleId: 501, swimstyleCode: 'OBS100',
      heats: [{ heatId: 70, heatNumber: 1, entries: [] }] }])
    const xml = (q as unknown as { buildStartList(e: string, h: string): string }).buildStartList('7', '70')
    expect(xml).toContain('swimstyleid="501"')
    expect(xml).toContain('code="OBS100"')
  })
})

import { eventInfoAttrs } from '../src/main/quantum'

describe('Quantum EVENT date, time and print title', () => {
  it('sends the session date, a padded time and the title', () => {
    expect(eventInfoAttrs({ date: '2026-12-05', daytime: '9:05', title: '100m Nage avec obstacles – Dames' }))
      .toBe(' date="2026-12-05" daytime="09:05" name="100m Nage avec obstacles – Dames"')
  })

  it('omits what is unknown', () => {
    expect(eventInfoAttrs({})).toBe('')
  })

  it('puts them on the EVENT of an ASK NAMES start list', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule([{ eventId: 8, eventNumber: 4, gender: 'M', distance: 100, date: '2026-12-05', daytime: '13:30',
      title: '100m Nage avec obstacles – Messieurs', heats: [{ heatId: 80, heatNumber: 1, entries: [] }] }])
    const xml = (q as unknown as { buildStartList(e: string, h: string): string }).buildStartList('8', '80')
    expect(xml).toContain('<EVENT eventid="8" date="2026-12-05" daytime="13:30" name="100m Nage avec obstacles – Messieurs" gender="M"')
  })
})
