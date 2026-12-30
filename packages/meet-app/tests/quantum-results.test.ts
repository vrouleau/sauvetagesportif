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

import { daytimeAttr } from '../src/main/quantum'

describe('Quantum EVENT daytime', () => {
  it('sends a zero-padded HH:MM, nothing when unknown', () => {
    expect(daytimeAttr({ daytime: '9:05' })).toBe(' daytime="09:05"')
    expect(daytimeAttr({})).toBe('')
  })

  it('puts it on the EVENT of an ASK NAMES start list, with no date or title attribute', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule([{ eventId: 8, eventNumber: 4, gender: 'M', distance: 100, daytime: '13:30',
      heats: [{ heatId: 80, heatNumber: 1, entries: [] }] }])
    const xml = (q as unknown as { buildStartList(e: string, h: string): string }).buildStartList('8', '80')
    expect(xml).toContain('<EVENT eventid="8" daytime="13:30" gender="M"')
    expect(xml).not.toMatch(/<EVENT[^>]* (date|name)=/)
  })
})

import net from 'net'
import dgram from 'dgram'
import {
  encodeQuantumTcpFrame,
  QuantumFrameDecoder,
  parseQuantumKeepAlive,
  QUANTUM_FRAME_START,
  QUANTUM_FRAME_END,
} from '../src/main/quantum'

describe('DH Splash TCP framing & parsers', () => {
  it('frames UTF-8 XML with SOH (0x01) and EOT (0x04) and decodes split/coalesced chunks', () => {
    const msg1 = '<STARTLIST><EVENTS><EVENT eventid="1" name="Léa Sept-Îles" /></EVENTS></STARTLIST>'
    const msg2 = '<ASKRESULTS eventid="1" heatid="2" />'
    const f1 = encodeQuantumTcpFrame(msg1)
    const f2 = encodeQuantumTcpFrame(msg2)
    expect(f1[0]).toBe(QUANTUM_FRAME_START)
    expect(f1[f1.length - 1]).toBe(QUANTUM_FRAME_END)

    const combined = Buffer.concat([f1, f2])
    const dec = new QuantumFrameDecoder()
    // Feed in awkward 7-byte slices to verify stream reassembly
    const out: string[] = []
    for (let i = 0; i < combined.length; i += 7) {
      out.push(...dec.push(combined.subarray(i, i + 7)))
    }
    expect(out).toEqual([msg1, msg2])
  })

  it('parses TCP <HEATRESULTS><HEAT>…</HEAT></HEATRESULTS> replies', () => {
    const tcpReply = `<HEATRESULTS><HEAT heatid="4058"><RESULTS><RESULT lane="3" swimtime="00:00:54.12" reactiontime="+68" backuptime1="00:00:54.10"><SPLITS><SPLIT distance="50" swimtime="00:00:26.05" /></SPLITS></RESULT></RESULTS></HEAT></HEATRESULTS>`
    const r = parseQuantumResults(tcpReply)
    expect(r).toEqual({
      heatId: 4058,
      results: [{
        lane: 3,
        swimtime: '00:00:54.12',
        reactiontime: 0.68,
        status: '',
        backuptimes: ['00:00:54.10', '', ''],
        splits: [{ distance: 50, swimtime: '00:00:26.05' }],
      }],
    })
  })

  it('parses UDP <KEEPALIVE> replies', () => {
    const ka = parseQuantumKeepAlive(
      `<KEEPALIVE name="Quantum" version="6.1.21.0" role="Primary" isactiv="true"><STATUS eventid="1065" heatid="4058" status="OFFICIAL" /><IPADDRESS ip="192.168.1.50" mask="255.255.255.0" port="2608" /></KEEPALIVE>`,
    )
    expect(ka).toEqual({
      name: 'Quantum',
      version: '6.1.21.0',
      role: 'Primary',
      isActiv: true,
      eventId: '1065',
      heatId: '4058',
      status: 'OFFICIAL',
      ip: '192.168.1.50',
      mask: '255.255.255.0',
      port: 2608,
    })
  })

  it('builds <MEET> and per-event <STARTLIST> without XML declaration', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule([{
      eventId: 10, eventNumber: 1, gender: 'F', distance: 100, round: 'FIN', swimstyleCode: 'OBS100',
      heats: [
        { heatId: 101, heatNumber: 1, entries: [{ lane: 4, athleteId: 9, lastName: 'Fournier', firstName: 'Léa', nation: 'CAN', clubCode: 'CSQ' }] },
        { heatId: 102, heatNumber: 2, entries: [] },
      ],
    }])
    const meet = q.buildMeetXml()
    expect(meet.startsWith('<MEET>')).toBe(true)
    expect(meet).toContain('<ROUNDS>')
    expect(meet).toContain('<ROUND round="FIN" roundtitle="Finals" roundone="Final" heats="1 2 3 ')
    expect(meet).toContain('heatid="101"')
    expect(meet).toContain('heatid="102"')
    expect(meet).not.toContain('<?xml')

    const evStartlist = q.buildStartListXml('10')
    expect(evStartlist.startsWith('<STARTLIST>')).toBe(true)
    expect(evStartlist).toContain('Fournier')
    expect(evStartlist).toContain('heatid="102"')
  })

  it('collapses Line Throw (distance < 25m, relaycount=2) into one <ATHLETE> with both members so Quantum displays them', () => {
    const q = new QuantumBridge(null as never)
    q.setSchedule([{
      eventId: 1095, eventNumber: 32, gender: 'X', distance: 10, round: 'FIN', relayCount: 2, swimstyleCode: 'LT',
      heats: [{
        heatId: 4129, heatNumber: 4,
        entries: [{
          lane: 5, athleteId: 770, lastName: 'Boucher/Fournier', firstName: '', nation: '', clubCode: 'CSQ',
          relayMembers: [
            { position: 1, athleteId: 705, firstName: 'Sophie', lastName: 'Boucher', nation: 'CAN' },
            { position: 2, athleteId: 656, firstName: 'Juliette', lastName: 'Fournier', nation: 'CAN' },
          ],
        }],
      }],
    }])
    const xml = q.buildStartListXml('1095', '4129')
    expect(xml).toContain('lastname="Boucher/Fournier"')
    expect(xml).toContain('clubname="CSQ"')
    expect(xml.match(/<ATHLETE\b/g)?.length).toBe(1)
  })
})

describe('QuantumBridge TCP + UDP loopback', () => {
  it('handles ASKSCHEDULE, ASKRECORDS, ASKNAMES, UDP KEEPALIVE OFFICIAL -> ASKRESULTS -> HEATRESULTS', async () => {
    const sentEvents: Array<{ channel: string; payload: unknown }> = []
    const fakeWebContents = {
      send: (channel: string, payload: unknown) => { sentEvents.push({ channel, payload }) },
    }

    const receivedTcp: string[] = []
    let serverClient: net.Socket | null = null
    const serverDec = new QuantumFrameDecoder()

    const tcpServer = net.createServer((sock) => {
      serverClient = sock
      sock.on('data', (chunk) => {
        for (const msg of serverDec.push(chunk)) {
          receivedTcp.push(msg)
          if (msg.startsWith('<ASKRESULTS')) {
            sock.write(encodeQuantumTcpFrame(
              `<HEATRESULTS><HEAT heatid="4058"><RESULTS><RESULT lane="4" swimtime="00:00:58.42" reactiontime="+64"><SPLITS /></RESULT></RESULTS></HEAT></HEATRESULTS>`,
            ))
          }
        }
      })
    })
    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', () => resolve()))
    const tcpPort = (tcpServer.address() as net.AddressInfo).port

    // Mock Quantum UDP listener (2606 equivalent) and reply port (2607 equivalent)
    const mockQuantumUdp = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => mockQuantumUdp.bind(0, '127.0.0.1', () => resolve()))
    const udpSendPort = (mockQuantumUdp.address() as net.AddressInfo).port

    // Pick a free port for bridge's UDP listen port
    const probeUdp = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => probeUdp.bind(0, '127.0.0.1', () => resolve()))
    const udpListenPort = (probeUdp.address() as net.AddressInfo).port
    await new Promise<void>((resolve) => probeUdp.close(() => resolve()))

    let keepAliveReplied = false
    mockQuantumUdp.on('message', (msg, rinfo) => {
      const dec = new QuantumFrameDecoder()
      const frames = dec.push(msg)
      if (!keepAliveReplied && frames.some((f) => f.includes('KEEPALIVE'))) {
        keepAliveReplied = true
        const reply = encodeQuantumTcpFrame(
          `<KEEPALIVE name="Quantum" version="6.1.21.0" role="Primary" isactiv="true"><STATUS eventid="1065" heatid="4058" status="OFFICIAL" /><IPADDRESS ip="127.0.0.1" mask="255.255.255.0" port="${tcpPort}" /></KEEPALIVE>`,
        )
        mockQuantumUdp.send(reply, udpListenPort, rinfo.address)
      }
    })

    const bridge = new QuantumBridge(fakeWebContents as never)
    bridge.setSchedule([{
      eventId: 1065, eventNumber: 1, gender: 'F', distance: 100, round: 'FIN', swimstyleCode: 'OBS100',
      heats: [{
        heatId: 4058, heatNumber: 2,
        entries: [{ lane: 4, athleteId: 42, lastName: 'Fournier', firstName: 'Léa', nation: 'CAN', clubCode: 'CSQ' }],
      }],
    }])

    try {
      bridge.configure({
        transport: 'tcp',
        host: '127.0.0.1',
        tcpPort,
        udpSendPort,
        udpListenPort,
      })

      const waitFor = async (pred: () => boolean, timeoutMs = 3000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          if (pred()) return
          await new Promise((r) => setTimeout(r, 20))
        }
        throw new Error('Timed out waiting for condition')
      }

      // Wait for TCP connect + UDP KEEPALIVE OFFICIAL -> ASKRESULTS -> HEATRESULTS
      await waitFor(() => sentEvents.some((e) => e.channel === 'quantum:result'))

      expect(sentEvents.some((e) => e.channel === 'quantum:connected' && String(e.payload).includes('6.1.21.0'))).toBe(true)
      expect(sentEvents.some((e) => e.channel === 'quantum:heat-status')).toBe(true)
      const resEvt = sentEvents.find((e) => e.channel === 'quantum:result')
      expect((resEvt?.payload as { heatId: number; results: Array<{ lane: number; swimtime: string }> }).heatId).toBe(4058)
      expect((resEvt?.payload as { results: Array<{ lane: number; swimtime: string }> }).results[0].swimtime).toBe('00:00:58.42')

      // Now simulate Quantum requesting schedule, records, and heat names over TCP
      serverClient!.write(encodeQuantumTcpFrame('<ASKSCHEDULE />'))
      serverClient!.write(encodeQuantumTcpFrame('<ASKRECORDS />'))
      serverClient!.write(encodeQuantumTcpFrame('<ASKNAMES eventid="1065" heatid="4058" />'))

      await waitFor(() =>
        receivedTcp.some((m) => m.startsWith('<MEET>')) &&
        receivedTcp.some((m) => m === '<RECORDLISTS></RECORDLISTS>') &&
        receivedTcp.some((m) => m.startsWith('<STARTLIST>')),
      )

      const startlist = receivedTcp.find((m) => m.startsWith('<STARTLIST>'))!
      expect(startlist).toContain('Léa')
      expect(startlist).toContain('heatid="4058"')
    } finally {
      bridge.destroy()
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()))
      await new Promise<void>((resolve) => mockQuantumUdp.close(() => resolve()))
    }
  })
})
