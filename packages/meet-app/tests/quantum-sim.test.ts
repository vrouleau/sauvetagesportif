// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import dgram from 'node:dgram'
import {
  QuantumSimulator,
  parseQuantumStartListXml,
  parseQuantumMeetXml,
  parseQuantumRecordsXml,
  buildQuantumHeatResultsXml,
  formatQuantumTime,
  formatQuantumReaction,
} from '../src/main/quantumSim.ts'
import {
  parseQuantumResults,
  parseQuantumKeepAlive,
  encodeQuantumTcpFrame,
  decodeCp1252,
  encodeCp1252,
  QuantumFrameDecoder,
  getUdpBroadcastTargets,
} from '../src/main/quantum.ts'

const SAMPLE_STARTLIST = `<STARTLIST>
  <EVENTS>
    <EVENT eventid="10" daytime="08:40" gender="F" number="5" order="5" round="FIN">
      <SWIMSTYLE distance="100" relaycount="1" swimstyleid="504" name="100 m Obstacle" stroke="UNKNOWN" code="OBS" />
      <HEATS>
        <HEAT heatid="501" name="Série 1" number="1" order="1">
          <ENTRIES>
            <ENTRY lane="4" entrytime="00:01:08.50" clubname="BOU" code="BOU">
              <ATHLETE firstname="Émilie" lastname="Boucher" birthdate="2008-05-01" gender="F" nation="BOU" athleteid="101" />
            </ENTRY>
            <ENTRY lane="5" entrytime="00:01:05.20" clubname="TER" code="TER">
              <ATHLETE firstname="Maéva" lastname="Lefebvre" birthdate="2007-02-14" gender="F" nation="TER" athleteid="102" />
            </ENTRY>
            <ENTRY lane="6" entrytime="00:01:06.90" clubname="REP" code="REP">
              <ATHLETE firstname="Annaëlle" lastname="Poirier" birthdate="2008-09-20" gender="F" nation="REP" athleteid="103" />
            </ENTRY>
            <ENTRY lane="7" entrytime="NT" clubname="SAL" code="SAL">
              <ATHLETE firstname="Alice" lastname="Tremblay" birthdate="2009-01-10" gender="F" nation="SAL" athleteid="104" />
            </ENTRY>
          </ENTRIES>
        </HEAT>
      </HEATS>
    </EVENT>
  </EVENTS>
</STARTLIST>`

const SAMPLE_MEET = `<MEET>
  <SESSIONS>
    <SESSION number="1">
      <EVENTS>
        <EVENT eventid="20" daytime="09:00" gender="M" number="6" order="6" round="PRE">
          <SWIMSTYLE distance="200" relaycount="1" swimstyleid="505" name="200 m Obstacle" stroke="UNKNOWN" code="OBS" />
          <HEATS>
            <HEAT heatid="601" name="Série 1" number="1" order="1" />
          </HEATS>
        </EVENT>
      </EVENTS>
    </SESSION>
  </SESSIONS>
</MEET>`

const SAMPLE_RECORDS = `<RECORDLISTS>
  <RECORDLIST gender="F">
    <RECORD swimtime="00:01:02.10">
      <SWIMSTYLE distance="100" relaycount="1" stroke="Obstacle" code="OBS" />
    </RECORD>
  </RECORDLIST>
</RECORDLISTS>`

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('QuantumSimulator XML parsing & formatting', () => {
  it('formats Quantum times and signed hundredths reaction times', () => {
    expect(formatQuantumTime(65.42)).toBe('00:01:05.42')
    expect(formatQuantumTime(0)).toBe('00:00:00.00')
    expect(formatQuantumReaction(0.65)).toBe('+65')
    expect(formatQuantumReaction(-0.03)).toBe('-3')
  })

  it('parses STARTLIST with accented names and NT entry time', () => {
    const events = parseQuantumStartListXml(SAMPLE_STARTLIST)
    expect(events).toHaveLength(1)
    expect(events[0].eventNumber).toBe(5)
    expect(events[0].swimstyleCode).toBe('OBS')
    expect(events[0].heats[0].entries).toHaveLength(4)
    expect(events[0].heats[0].entries[0].firstName).toBe('Émilie')
    expect(events[0].heats[0].entries[0].entryTimeSecs).toBeCloseTo(68.5, 2)
    expect(events[0].heats[0].entries[3].entryTimeSecs).toBeNull()
  })

  it('parses MEET schedule and RECORDLISTS', () => {
    const meetEvents = parseQuantumMeetXml(SAMPLE_MEET)
    expect(meetEvents).toHaveLength(1)
    expect(meetEvents[0].distance).toBe(200)
    expect(meetEvents[0].heats[0].heatId).toBe(601)

    const recs = parseQuantumRecordsXml(SAMPLE_RECORDS)
    expect(recs).toHaveLength(1)
    expect(recs[0].swimtimeSecs).toBeCloseTo(62.1, 2)
    expect(recs[0].code).toBe('OBS')
  })
})

describe('QuantumSimulator result generation', () => {
  it('generates realistic splits, B1-B3 backup buttons, reaction times, and round-trips through parseQuantumResults', () => {
    const sim = new QuantumSimulator({ enableFile: false, enableTcp: false, poolLength: 50 })
    sim.importXml(SAMPLE_STARTLIST)
    sim.importXml(SAMPLE_RECORDS)
    expect(sim.getSnapshot().matchedRecord?.swimtime).toBe('00:01:02.10')

    const hr = sim.generateResultsForHeat(10, 501, {
      dnsRate: 0,
      dsqRate: 0,
      latePadRate: 0,
      buttonCount: 3,
      includeReaction: true,
    })
    expect(hr).not.toBeNull()
    expect(Object.keys(hr!.results)).toHaveLength(4)

    for (const lane of Object.values(hr!.results)) {
      expect(lane.splits.map((s) => s.distance)).toEqual([50, 100])
      expect(lane.backuptimes.every((b) => b.length > 0)).toBe(true)
      expect(lane.reactionSecs).not.toBeNull()
    }

    const xml = buildQuantumHeatResultsXml(hr!)
    const parsed = parseQuantumResults(`SEND RESULTS;START\n${xml}\nSEND RESULTS;END`)
    expect(parsed).not.toBeNull()
    expect(parsed!.heatId).toBe(501)
    expect(parsed!.results).toHaveLength(4)
    expect(parsed!.results[0].splits).toHaveLength(2)
    expect(parsed!.results[0].backuptimes[0]).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{2}$/)
    expect(parsed!.results[0].reactiontime).toBeGreaterThan(0)
  })

  it('produces 4 splits for 100m in a 25m pool and honors DNS / latePad', () => {
    const sim = new QuantumSimulator({ enableFile: false, enableTcp: false, poolLength: 25 })
    sim.importXml(SAMPLE_STARTLIST)

    const dnsHr = sim.generateResultsForHeat(10, 501, { dnsRate: 1, dsqRate: 0 })!
    expect(Object.values(dnsHr.results).every((r) => r.status === 'DNS' && r.swimtime === '')).toBe(true)

    const lateHr = sim.generateResultsForHeat(10, 501, {
      dnsRate: 0,
      dsqRate: 0,
      latePadRate: 1,
      buttonCount: 2,
    })!
    const l4 = lateHr.results[4]
    expect(l4.splits.map((s) => s.distance)).toEqual([25, 50, 75, 100])
    expect(l4.latePad).toBe(true)
    expect(l4.swimtimeSecs!).toBeGreaterThan(l4.backupSecs[0]! + 1.0)
  })

  it('computes total relay distance (4x25m = 100m) for splits in 50m and 25m pools', () => {
    const relayXml = `<STARTLIST>
      <EVENTS>
        <EVENT eventid="39" gender="X" number="39" order="39" round="FIN">
          <SWIMSTYLE distance="25" relaycount="4" swimstyleid="520" name="4x25m Relais portage" stroke="UNKNOWN" code="RCAR" />
          <HEATS>
            <HEAT heatid="3901" name="Série 1" number="1" order="1">
              <ENTRIES>
                <ENTRY lane="4" entrytime="NT" clubname="SAL" code="SAL">
                  <ATHLETE firstname="A" lastname="One" athleteid="1" number="1" />
                  <ATHLETE firstname="B" lastname="Two" athleteid="2" number="2" />
                  <ATHLETE firstname="C" lastname="Three" athleteid="3" number="3" />
                  <ATHLETE firstname="D" lastname="Four" athleteid="4" number="4" />
                </ENTRY>
              </ENTRIES>
            </HEAT>
          </HEATS>
        </EVENT>
      </EVENTS>
    </STARTLIST>`

    const sim50 = new QuantumSimulator({ enableFile: false, enableTcp: false, poolLength: 50 })
    sim50.importXml(relayXml)
    const hr50 = sim50.generateResultsForHeat(39, 3901, { dnsRate: 0, dsqRate: 0, latePadRate: 0 })!
    expect(hr50.results[4].splits.map((s) => s.distance)).toEqual([50, 100])

    const sim25 = new QuantumSimulator({ enableFile: false, enableTcp: false, poolLength: 25 })
    sim25.importXml(relayXml)
    const hr25 = sim25.generateResultsForHeat(39, 3901, { dnsRate: 0, dsqRate: 0, latePadRate: 0 })!
    expect(hr25.results[4].splits.map((s) => s.distance)).toEqual([25, 50, 75, 100])
  })

  it('uses the heat median entry time as baseline for NT entries instead of Open style baseline', () => {
    const youthCarryXml = `<STARTLIST>
      <EVENTS>
        <EVENT eventid="12" gender="X" number="12" order="12" round="FIN">
          <SWIMSTYLE distance="50" relaycount="1" swimstyleid="510" name="50m Manikin Carry" stroke="UNKNOWN" code="CAR" />
          <HEATS>
            <HEAT heatid="1201" name="Série 1" number="1" order="1">
              <ENTRIES>
                <ENTRY lane="2" entrytime="NT" clubname="CHI" code="CHI">
                  <ATHLETE firstname="Samuel" lastname="Martel" athleteid="20" />
                </ENTRY>
                <ENTRY lane="3" entrytime="00:01:17.11" clubname="RIM" code="RIM">
                  <ATHLETE firstname="Chloé" lastname="Roy" athleteid="21" />
                </ENTRY>
                <ENTRY lane="4" entrytime="00:01:16.55" clubname="BOU" code="BOU">
                  <ATHLETE firstname="Justin" lastname="Dubé" athleteid="22" />
                </ENTRY>
                <ENTRY lane="5" entrytime="00:01:15.54" clubname="SAG" code="SAG">
                  <ATHLETE firstname="Rosalie" lastname="Martel" athleteid="23" />
                </ENTRY>
              </ENTRIES>
            </HEAT>
          </HEATS>
        </EVENT>
      </EVENTS>
    </STARTLIST>`

    const sim = new QuantumSimulator({ enableFile: false, enableTcp: false, poolLength: 25 })
    sim.importXml(youthCarryXml)
    const hr = sim.generateResultsForHeat(12, 1201, {
      dnsRate: 0,
      dsqRate: 0,
      latePadRate: 0,
      paceVariancePct: 4,
    })!
    // Median seed is 76.55s (~1:16.55), NOT Open 50m carry baseline (~45.5s)
    expect(hr.results[2].swimtimeSecs!).toBeGreaterThan(68)
    expect(hr.results[2].swimtimeSecs!).toBeLessThan(85)
  })
})

describe('QuantumSimulator DH Splash File & TCP transports', () => {
  it('exchanges Windows-1252 STARTLIST and RESULTS via DH Splash files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qsim-file-'))
    tempDirs.push(dir)

    const sim = new QuantumSimulator({ enableFile: true, folder: dir, enableTcp: false })
    await sim.start()
    try {
      // Simulate host writing SEND NAMES in Windows-1252
      writeFileSync(
        join(dir, 'splash_send.txt'),
        encodeCp1252(`SEND NAMES;START\r\n${SAMPLE_STARTLIST}\r\nSEND NAMES;END\r\n`),
      )
      await new Promise((r) => setTimeout(r, 260))
      expect(existsSync(join(dir, 'splash_send.txt'))).toBe(false)
      expect(sim.getEvents()).toHaveLength(1)

      sim.generateResultsForHeat(10, 501, { dnsRate: 0, dsqRate: 0 })
      writeFileSync(join(dir, 'splash_send.txt'), encodeCp1252('ASK RESULTS;EVENTID=10;HEATID=501\r\n'))
      await new Promise((r) => setTimeout(r, 260))

      const reply = decodeCp1252(readFileSync(join(dir, 'splash_receive.txt')))
      const parsed = parseQuantumResults(reply)
      expect(parsed).not.toBeNull()
      expect(parsed!.heatId).toBe(501)
      expect(parsed!.results).toHaveLength(4)
    } finally {
      await sim.stop()
    }
  })

  it('answers UDP KEEPALIVE and TCP ASKRESULTS', async () => {
    const tcpPort = 32608
    const udpPort = 32606
    const sim = new QuantumSimulator({
      enableFile: false,
      enableTcp: true,
      tcpHost: '127.0.0.1',
      tcpPort,
      udpListenPort: udpPort,
      udpReplyPort: 32607,
    })
    await sim.start()
    try {
      sim.importXml(SAMPLE_STARTLIST)
      sim.generateResultsForHeat(10, 501, { dnsRate: 0, dsqRate: 0 })
      sim.markOfficial(10, 501)

      // 1. UDP KEEPALIVE
      const ka = await new Promise<ReturnType<typeof parseQuantumKeepAlive>>((resolve, reject) => {
        const sock = dgram.createSocket('udp4')
        const dec = new QuantumFrameDecoder()
        const t = setTimeout(() => { sock.close(); reject(new Error('KEEPALIVE timeout')) }, 2000)
        sock.on('message', (msg) => {
          const frames = dec.push(msg)
          if (frames.length) {
            clearTimeout(t)
            sock.close()
            resolve(parseQuantumKeepAlive(frames[0]))
          }
        })
        sock.bind(0, '127.0.0.1', () => {
          sock.send(encodeQuantumTcpFrame('<KEEPALIVE />'), udpPort, '127.0.0.1')
        })
      })
      expect(ka?.status).toBe('OFFICIAL')
      expect(ka?.heatId).toBe('501')
      expect(ka?.port).toBe(tcpPort)

      // 2. TCP ASKRESULTS
      const resXml = await new Promise<string>((resolve, reject) => {
        const client = net.createConnection({ host: '127.0.0.1', port: tcpPort })
        const dec = new QuantumFrameDecoder()
        const t = setTimeout(() => { client.destroy(); reject(new Error('TCP timeout')) }, 2000)
        client.on('connect', () => {
          client.write(encodeQuantumTcpFrame('<ASKRESULTS eventid="10" heatid="501" />'))
        })
        client.on('data', (chunk) => {
          const frames = dec.push(chunk)
          if (frames.length) {
            clearTimeout(t)
            client.destroy()
            resolve(frames[0])
          }
        })
      })
      const parsed = parseQuantumResults(resXml)
      expect(parsed?.heatId).toBe(501)
      expect(parsed?.results).toHaveLength(4)
    } finally {
      await sim.stop()
    }
  })

  it('computes directed IPv4 subnet broadcast targets plus fallback limited broadcast and loopback', () => {
    const targets = getUdpBroadcastTargets({
      Ethernet: [
        { address: '192.168.1.3', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: '192.168.1.3/24' },
      ],
      WiFi: [
        { address: '10.20.30.40', netmask: '255.255.240.0', family: 'IPv4', mac: '', internal: false, cidr: '10.20.30.40/20' },
      ],
      Loopback: [
        { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: '127.0.0.1/8' },
      ],
    })
    expect(targets).toContain('192.168.1.255')
    expect(targets).toContain('10.20.31.255')
    expect(targets).toContain('255.255.255.255')
    expect(targets).toContain('127.0.0.1')
    expect(targets).not.toContain('127.255.255.255')
  })
})
