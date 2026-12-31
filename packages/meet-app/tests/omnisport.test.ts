// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({}))

import {
  calcChecksum,
  encodeFrame,
  decodeFrame,
  buildEventKey,
  buildScheduleBatches,
  buildHeatStartList,
  parseMeetFiles,
  parseHeatRequest,
  fromOmnisportTime,
  OmnisportStreamFramer,
  OmnisportBridge,
} from '../src/main/omnisport'
import {
  OmnisportSimulator,
  parseScheduleBatch,
  parseHeatStartList,
} from '../src/main/omnisportSim'
import type { ScheduleEvent, QuantumResult } from '../src/main/quantum'

describe('OmniSport 2000 wire framing & checksum', () => {
  it('encodes cmd 902 to the exact SKORLED SWC - V1 wire bytes', () => {
    const frame = encodeFrame('0', 902, '')
    // 16 30 30 30 30 30 30 30 30 01 39 30 32 04 32 30 17
    expect([...frame]).toEqual([
      0x16, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30,
      0x01, 0x39, 0x30, 0x32, 0x04, 0x32, 0x30, 0x17,
    ])
    expect(decodeFrame(frame)).toEqual({ dir: '0', cmd: 902, payload: '' })
  })

  it('round-trips Windows-1252 accented payloads and rejects bad checksums', () => {
    const frame = encodeFrame('1', 206, 'Léa Fournier')
    expect(decodeFrame(frame)).toEqual({ dir: '1', cmd: 206, payload: 'Léa Fournier' })

    const corrupted = Buffer.from(frame)
    corrupted[corrupted.length - 2] ^= 0x01 // flip checksum byte
    expect(decodeFrame(corrupted)).toBeNull()
    expect(decodeFrame(frame.subarray(1))).toBeNull() // missing SYN
    expect(calcChecksum('00000000\x01902\x04')).toBe('20')
  })
})

describe('OmniSport 2000 builders & parsers', () => {
  it('builds 7-char event keys and batches >50 events into cmd 206 chunks', () => {
    expect(buildEventKey(1, 'PRE', 2)).toBe('001 02P')
    expect(buildEventKey(12, 'FIN', 1)).toBe('012F01F')
    expect(buildEventKey(3, 'TIM', 5)).toBe('003 05 ')

    const events: ScheduleEvent[] = Array.from({ length: 55 }, (_, i) => ({
      eventId: i + 1,
      eventNumber: i + 1,
      gender: i % 2 === 0 ? 'M' : 'F',
      distance: 100,
      round: 'FIN',
      heats: [],
    }))
    const batches = buildScheduleBatches(events)
    expect(batches).toHaveLength(2)
    expect(batches[0].slice(0, 6)).toBe('001050')
    expect(batches[0].length).toBe(6 + 50 * 30)
    expect(batches[1].slice(0, 6)).toBe('051005')
    expect(batches[1].length).toBe(6 + 5 * 30)
  })

  it('builds cmd 004 heat start list with 10 lane slots and optional uppercase', () => {
    const p = buildHeatStartList({
      eventId: 10,
      eventNumber: 4,
      heatId: 40,
      heatNumber: 2,
      gender: 'F',
      distance: 100,
      round: 'PRE',
      swimstyleName: '100m Obstacle',
      entries: [
        { lane: 4, athleteId: 1, lastName: 'Tremblay', firstName: 'Léa', nation: 'CAN', clubCode: 'CSQ', entryTime: '1:04.25' },
      ],
    }, 1, 8, true)

    expect(p.startsWith('0100009\x02')).toBe(true)
    expect(p).toContain('004 02')
    expect(p).toContain('TREMBLAY, LÉA  CSQ   4   01:04.25   ')
  })

  it('keeps positional slot alignment when outer lanes are empty (seeded 2..7 in an 8-lane pool)', () => {
    const p = buildHeatStartList({
      eventId: 20,
      eventNumber: 7,
      heatId: 70,
      heatNumber: 1,
      gender: 'M',
      distance: 50,
      round: 'FIN',
      swimstyleName: '50m Manikin Carry',
      entries: [
        { lane: 2, athleteId: 2, lastName: 'Bouchard', firstName: 'Marc', nation: 'CAN', clubCode: 'GAT', entryTime: '35.10' },
        { lane: 7, athleteId: 7, lastName: 'Lavoie', firstName: 'Luc', nation: 'CAN', clubCode: 'CSQ', entryTime: '36.40' },
      ],
    }, 1, 10, false)

    // Header before the 10 x 36-char lane slots is 8 + 30 + 30 + 30 + 6 + 20 + 5 + 92 = 221 chars
    const headerLen = 8 + 30 + 30 + 30 + 6 + 20 + 5 + 92
    const slots = Array.from({ length: 10 }, (_, i) => p.slice(headerLen + i * 36, headerLen + (i + 1) * 36))

    // Slot 0 = physical lane 1 (empty — must NOT shift lane 2 into slot 0)
    expect(slots[0]).toBe(`${' '.repeat(20)} 1${' '.repeat(14)}`)
    // Slot 1 = physical lane 2 (Bouchard)
    expect(slots[1]).toBe('Bouchard, Marc GAT   2   00:35.10   ')
    // Slot 6 = physical lane 7 (Lavoie)
    expect(slots[6]).toBe('Lavoie, Luc    CSQ   7   00:36.40   ')
    // Slot 7 = physical lane 8 (empty)
    expect(slots[7]).toBe(`${' '.repeat(20)} 8${' '.repeat(14)}`)
  })

  it('supports 0-based physical pools (firstLane = 0, e.g. 10-lane 0..9 with outer lanes 0 and 9 empty)', () => {
    const p = buildHeatStartList({
      eventId: 21,
      eventNumber: 8,
      heatId: 80,
      heatNumber: 1,
      gender: 'F',
      distance: 100,
      round: 'FIN',
      swimstyleName: '100m Obstacle',
      entries: [
        { lane: 1, athleteId: 1, lastName: 'Pelletier', firstName: 'Zoé', nation: 'CAN', clubCode: 'MTL', entryTime: '1:05.00' },
        { lane: 8, athleteId: 8, lastName: 'Morin', firstName: 'Eva', nation: 'CAN', clubCode: 'QUE', entryTime: '1:06.20' },
      ],
    }, 0, 10, false)

    const headerLen = 8 + 30 + 30 + 30 + 6 + 20 + 5 + 92
    const slots = Array.from({ length: 10 }, (_, i) => p.slice(headerLen + i * 36, headerLen + (i + 1) * 36))

    expect(slots[0]).toBe(`${' '.repeat(20)} 0${' '.repeat(14)}`)
    expect(slots[1]).toBe('Pelletier, Zoé MTL   1   01:05.00   ')
    expect(slots[8]).toBe('Morin, Eva     QUE   8   01:06.20   ')
    expect(slots[9]).toBe(`${' '.repeat(20)} 9${' '.repeat(14)}`)
  })

  it('parses cmd 170 meet files, cmd 171 heat requests, and OmniSport times', () => {
    expect(parseMeetFiles('02CURRFILE  1224260930')).toEqual([
      { raw: '1224260930', label: '2026-12-24 - 09:30' },
    ])
    expect(parseHeatRequest('005F02 1')).toEqual({ eventNumber: 5, heatNumber: 2, wantsStartList: true })
    expect(parseHeatRequest('005 02 0')).toEqual({ eventNumber: 5, heatNumber: 2, wantsStartList: false })
    expect(fromOmnisportTime('00:31.25')).toBe('00:00:31.25')
    expect(fromOmnisportTime(' 1:05.42')).toBe('00:01:05.42')
    expect(fromOmnisportTime('00:00.00')).toBe('')
  })
})

describe('OmnisportStreamFramer (RS-232 serial byte stream)', () => {
  it('reassembles split chunks, coalesced frames, leading noise, and recovers from partial SYN', () => {
    const f1 = encodeFrame('0', 902, '')
    const f2 = encodeFrame('0', 100, '00 OMNISPORT 2000')
    const packets: Buffer[] = []
    const framer = new OmnisportStreamFramer((p) => packets.push(p))

    // Leading noise + partial frame aborted by a fresh SYN + f1 + f2 all glued together, fed 3 bytes at a time
    const stream = Buffer.concat([
      Buffer.from([0xff, 0x00, 0x41]), // leading noise
      Buffer.from([0x16, 0x30, 0x30]), // aborted partial frame (no ETB)
      f1,
      f2,
    ])
    for (let i = 0; i < stream.length; i += 3) {
      framer.push(stream.subarray(i, i + 3))
    }

    expect(packets).toHaveLength(2)
    expect(decodeFrame(packets[0])).toEqual({ dir: '0', cmd: 902, payload: '' })
    expect(decodeFrame(packets[1])).toEqual({ dir: '0', cmd: 100, payload: '00 OMNISPORT 2000' })
  })

  it('drives OmnisportBridge over a chunked serial stream transport', async () => {
    const sent: Buffer[] = []
    let pushIncoming: ((chunk: Buffer) => void) | null = null
    const events: Array<{ channel: string; payload: unknown }> = []
    const webContents = { send: (channel: string, payload: unknown) => events.push({ channel, payload }) }

    const bridge = new OmnisportBridge(webContents as never)
    await bridge.configure({
      transport: 'serial',
      serialPath: 'COM3',
      customTransport: (onPacket) => {
        const framer = new OmnisportStreamFramer(onPacket)
        pushIncoming = (chunk) => framer.push(chunk)
        return { send: (frame) => sent.push(frame), close: () => framer.reset() }
      },
    })

    // Bridge immediately sent cmd 200 on connect
    expect(decodeFrame(sent[0])?.cmd).toBe(200)

    // Feed cmd 100 response 1 byte at a time (simulating 9600 baud serial)
    const reply100 = encodeFrame('0', 100, '00 OMNISPORT 2000 SERIAL')
    for (let i = 0; i < reply100.length; i++) {
      pushIncoming!(reply100.subarray(i, i + 1))
    }

    expect(events.some((e) => e.channel === 'omnisport:connected' && e.payload === 'OMNISPORT 2000 SERIAL')).toBe(true)
    // And bridge automatically followed up with cmd 207 (meet files)
    expect(sent.some((f) => decodeFrame(f)?.cmd === 207)).toBe(true)
    bridge.destroy()
  })
})

describe('OmnisportBridge <-> OmnisportSimulator UDP integration', () => {
  let bridge: OmnisportBridge | null = null
  let sim: OmnisportSimulator | null = null

  afterEach(() => {
    bridge?.destroy()
    bridge = null
    sim?.stop()
    sim = null
  })

  function makeMockWebContents() {
    const events: Array<{ channel: string; payload: unknown }> = []
    const waiters = new Map<string, Array<(payload: unknown) => void>>()
    const webContents = {
      send(channel: string, payload: unknown) {
        events.push({ channel, payload })
        const list = waiters.get(channel)
        if (list?.length) {
          waiters.delete(channel)
          list.forEach((fn) => fn(payload))
        }
      },
    }
    const waitFor = <T = unknown>(channel: string, timeoutMs = 2000): Promise<T> => {
      const existing = events.find((e) => e.channel === channel)
      if (existing) return Promise.resolve(existing.payload as T)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${channel}`)), timeoutMs)
        const list = waiters.get(channel) ?? []
        list.push((p) => { clearTimeout(timer); resolve(p as T) })
        waiters.set(channel, list)
      })
    }
    return { webContents, events, waitFor }
  }

  const schedule: ScheduleEvent[] = [{
    eventId: 101,
    eventNumber: 1,
    gender: 'F',
    distance: 100,
    round: 'FIN',
    swimstyleName: '100m Manikin Carry',
    heats: [{
      heatId: 501,
      heatNumber: 1,
      entries: [
        { lane: 3, athleteId: 11, lastName: 'Roy', firstName: 'Chloé', nation: 'CAN', clubCode: 'CSQ', entryTime: '1:02.00' },
        { lane: 4, athleteId: 12, lastName: 'Gagnon', firstName: 'Alice', nation: 'CAN', clubCode: 'MTL', entryTime: '1:01.50' },
      ],
    }],
  }]

  it('connects, fetches meet files, uploads schedule, handles heat request 171->004, and pulls full results', async () => {
    const { webContents, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)
    bridge.setSchedule(schedule)

    // Re-trigger probe now that simulator knows our ephemeral listenPort
    ;(bridge as unknown as { send(d: '0' | '1', c: number, p?: string): void }).send('0', 200)

    const title = await waitFor<string>('omnisport:connected')
    expect(title).toBe('OMNISPORT 2000 SIMULATOR')

    const files = await waitFor<Array<{ raw: string; label: string }>>('omnisport:meet-files')
    expect(files).toHaveLength(2)
    expect(files[0].raw).toBe('1224260900')

    // Upload event schedule (cmd 206 -> 900 "00")
    const upload = await bridge.uploadSchedule()
    expect(upload).toEqual({ ok: true })
    expect(sim.getStats().scheduleEventsUploaded).toBe(1)

    // Console selects Event 1 Heat 1 (cmd 171) -> Auto-follow event + cmd 004 sent back
    sim.sendHeatSelect(1, 1, true, 'F')
    const status = await waitFor<{ eventId: string; heatId: string; status: string }>('omnisport:heat-status')
    expect(status).toEqual({ eventId: '101', heatId: '501', status: 'READY' })

    // Give cmd 004 a moment to arrive at simulator
    await new Promise((r) => setTimeout(r, 50))
    expect(sim.getReceivedStartLists().length).toBeGreaterThanOrEqual(1)

    // Load deterministic results in simulator (2 splits, B1-B3 backups, reaction times, DQ on lane 3)
    const eventKey = buildEventKey(1, 'FIN', 1)
    sim.setHeatResults({
      eventKey,
      raceNumber: '0007',
      laneCount: 8,
      lanes: {
        3: { splits: ['00:30.10', '01:02.45'], backups: ['01:02.40', '01:02.50'], reactionSecs: -0.03, dq: true },
        4: { splits: ['00:29.80', '01:00.92'], backups: ['01:00.88', '01:00.95', '01:00.91'], reactionSecs: 0.65 },
      },
    })

    // Pull results (202 -> 101..102 -> 204 -> 167..169 -> 209 -> 181)
    bridge.askResults(101, 501)
    const result = await waitFor<QuantumResult>('omnisport:result')
    expect(result.heatId).toBe(501)
    expect(result.results).toEqual([
      {
        lane: 3,
        swimtime: '00:01:02.45',
        reactiontime: -0.03,
        backuptimes: ['00:01:02.40', '00:01:02.50', ''],
        status: 'DSQ',
        splits: [{ distance: 50, swimtime: '00:00:30.10' }],
      },
      {
        lane: 4,
        swimtime: '00:01:00.92',
        reactiontime: 0.65,
        backuptimes: ['00:01:00.88', '00:01:00.95', '00:01:00.91'],
        status: '',
        splits: [{ distance: 50, swimtime: '00:00:29.80' }],
      },
    ])
  })

  it('reports HEAT NOT FOUND on cmd 900 status 05 and replies 902 to ping 901', async () => {
    const { webContents, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)
    bridge.setSchedule(schedule)

    sim.sendPing()
    await new Promise((r) => setTimeout(r, 50))
    expect(sim.getReceivedFrames().some((f) => f.cmd === 902)).toBe(true)

    bridge.askResults(101, 501)
    const notFound = await waitFor<{ heatId: number; reason: string }>('omnisport:results-not-found')
    expect(notFound).toEqual({ heatId: 501, reason: 'HEAT NOT FOUND' })
  })

  it('maps results accurately with outer lanes empty (lanes 2..7) and supports live setFirstLane(0)', async () => {
    const { webContents, events, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      firstLane: 1,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)
    bridge.setSchedule(schedule)

    // Physical 8-lane console reports touchpad 1 (stray hit), touchpad 2 (lane 2), touchpad 7 (lane 7)
    const eventKey = buildEventKey(1, 'FIN', 1)
    sim.setHeatResults({
      eventKey,
      raceNumber: '0009',
      laneCount: 8,
      lanes: {
        1: { splits: ['00:45.00'] },
        2: { splits: ['00:35.12'] },
        7: { splits: ['00:36.45'] },
      },
    })

    bridge.askResults(101, 501)
    const res1 = await waitFor<QuantumResult>('omnisport:result')
    expect(res1.results.map((r) => [r.lane, r.swimtime])).toEqual([
      [1, '00:00:45.00'],
      [2, '00:00:35.12'],
      [7, '00:00:36.45'],
    ])

    // Switch live to a 0-based physical console (0..9): slot 1 -> lane 0, slot 2 -> lane 1, slot 7 -> lane 6
    events.length = 0
    bridge.setFirstLane(0)
    bridge.askResults(101, 501)
    const res0 = await waitFor<QuantumResult>('omnisport:result')
    expect(res0.results.map((r) => [r.lane, r.swimtime])).toEqual([
      [0, '00:00:45.00'],
      [1, '00:00:35.12'],
      [6, '00:00:36.45'],
    ])
  })

  it('emulator tracks uploaded schedule and sends results ONLY for occupied lanes (including auto-fetch via cmd 171)', async () => {
    const { webContents, events, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    const multiSchedule: ScheduleEvent[] = [
      {
        eventId: 201,
        eventNumber: 1,
        gender: 'M',
        distance: 50,
        round: 'PRE',
        swimstyleName: '50m Manikin Carry',
        heats: [{
          heatId: 601,
          heatNumber: 1,
          entries: [
            { lane: 3, athleteId: 1, lastName: 'Côté', firstName: 'Léo', nation: 'CAN', clubCode: 'CSQ', entryTime: '34.50' },
          ],
        }],
      },
      {
        eventId: 202,
        eventNumber: 2,
        gender: 'F',
        distance: 200,
        round: 'FIN',
        swimstyleName: '200m Obstacle',
        heats: [{
          heatId: 602,
          heatNumber: 1,
          entries: [
            // Outer lanes 1 and 8 empty, plus lanes 3, 5, 6 empty -> ONLY lanes 2, 4, 7 occupied
            { lane: 2, athleteId: 2, lastName: 'Bouchard', firstName: 'Léa', nation: 'CAN', clubCode: 'GAT', entryTime: '2:18.00' },
            { lane: 4, athleteId: 4, lastName: 'Gagnon', firstName: 'Zoé', nation: 'CAN', clubCode: 'MTL', entryTime: '2:12.50' },
            { lane: 7, athleteId: 7, lastName: 'Lavoie', firstName: 'Eva', nation: 'CAN', clubCode: 'QUE', entryTime: '2:21.30' },
          ],
        }],
      },
    ]

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      firstLane: 1,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)
    bridge.setSchedule(multiSchedule)

    // Upload schedule (cmd 206) -> simulator parses event numbers, rounds, and distances
    expect(await bridge.uploadSchedule()).toEqual({ ok: true })
    expect(sim.getSchedule()).toMatchObject([
      { eventNumber: 1, round: 'PRE', distance: 50 },
      { eventNumber: 2, round: 'FIN', distance: 200 },
    ])

    // Run race on Event 2 Heat 1 WITHOUT specifying round or pushing cmd 004 first:
    // simulator infers FIN from cmd 206, sends cmd 171, receives cmd 004, and generates results ONLY for lanes 2, 4, 7
    const raceData = await sim.runRace(2, 1, { dqLane: 4 })
    expect(Object.keys(raceData.lanes).map(Number).sort((a, b) => a - b)).toEqual([2, 4, 7])
    expect(raceData.lanes[4].dq).toBe(true)
    expect(raceData.lanes[2].splits).toHaveLength(4) // 200m -> 4 x 50m splits

    events.length = 0
    bridge.askResults(202, 602)
    const result = await waitFor<QuantumResult>('omnisport:result')
    expect(result.heatId).toBe(602)
    expect(result.results.map((r) => r.lane)).toEqual([2, 4, 7])
    expect(result.results.find((r) => r.lane === 4)?.status).toBe('DSQ')
    expect(result.results.find((r) => r.lane === 2)?.splits.map((s) => s.distance)).toEqual([50, 100, 150])
  })

  it('emulator honors positional slots for 0-based pools, refreshes on updated cmd 004, and truncates beyond fixed laneCount', async () => {
    const { webContents, events, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      firstLane: 0,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)

    // 10-lane 0-based pool (0..9) with ONLY lanes 0 and 8 occupied (console slots 1 and 9)
    bridge.setActiveHeat({
      eventId: 301,
      eventNumber: 3,
      heatId: 701,
      heatNumber: 1,
      gender: 'M',
      distance: 100,
      round: 'FIN',
      swimstyleName: '100m Obstacle',
      entries: [
        { lane: 0, athleteId: 10, lastName: 'Roy', firstName: 'Sam', nation: 'CAN', clubCode: 'CSQ', entryTime: '1:03.00' },
        { lane: 8, athleteId: 18, lastName: 'Morin', firstName: 'Max', nation: 'CAN', clubCode: 'MTL', entryTime: '1:04.00' },
      ],
    })
    await new Promise((r) => setTimeout(r, 50))

    bridge.askResults(301, 701)
    const res0 = await waitFor<QuantumResult>('omnisport:result')
    expect(res0.results.map((r) => r.lane)).toEqual([0, 8])

    // Re-send updated cmd 004 after lane 8 is scratched -> auto-generated results drop lane 8
    events.length = 0
    bridge.setActiveHeat({
      eventId: 301,
      eventNumber: 3,
      heatId: 701,
      heatNumber: 1,
      gender: 'M',
      distance: 100,
      round: 'FIN',
      swimstyleName: '100m Obstacle',
      entries: [
        { lane: 0, athleteId: 10, lastName: 'Roy', firstName: 'Sam', nation: 'CAN', clubCode: 'CSQ', entryTime: '1:03.00' },
      ],
    })
    await new Promise((r) => setTimeout(r, 50))

    bridge.askResults(301, 701)
    const resScratch = await waitFor<QuantumResult>('omnisport:result')
    expect(resScratch.results.map((r) => r.lane)).toEqual([0])
  })

  it('scales relay per-leg distance by relayCount (4x50m -> 200m) across schedule, start list, and 4 splits', async () => {
    const { webContents, waitFor } = makeMockWebContents()
    sim = new OmnisportSimulator({ listenPort: 0, poolLength: 50, dnsRate: 0, latePadRate: 0 })
    const { port: simPort } = await sim.start()

    const relaySchedule: ScheduleEvent[] = [{
      eventId: 37,
      eventNumber: 37,
      gender: 'F',
      distance: 50,
      relayCount: 4,
      round: 'FIN',
      swimstyleName: '4x50m Obstacle Relay',
      heats: [{
        heatId: 3701,
        heatNumber: 1,
        entries: [
          { lane: 1, athleteId: 101, lastName: 'Bouchard/Bélanger/Caron/Roy', firstName: '', nation: 'CAN', clubCode: 'SOR', entryTime: '2:05.00' },
        ],
      }],
    }]

    bridge = new OmnisportBridge(webContents as never)
    const { listenPort } = await bridge.configure({
      host: '127.0.0.1',
      port: simPort,
      listenPort: 0,
      timeoutMs: 1500,
    })
    sim.setReplyTarget('127.0.0.1', listenPort)
    bridge.setSchedule(relaySchedule)

    const upload = await bridge.uploadSchedule()
    expect(upload).toEqual({ ok: true })
    expect(sim.getSchedule()[0].distance).toBe(200)

    bridge.setActiveHeat({
      eventId: 37,
      eventNumber: 37,
      heatId: 3701,
      heatNumber: 1,
      gender: 'F',
      distance: 50,
      relayCount: 4,
      round: 'FIN',
      swimstyleName: '4x50m Obstacle Relay',
      entries: relaySchedule[0].heats[0].entries,
    })
    await new Promise((r) => setTimeout(r, 50))

    const sl = sim.getStartList(buildEventKey(37, 'FIN', 1))
    expect(sl?.distance).toBe(200)

    await sim.runRace(37, 1, { round: 'FIN' })
    bridge.askResults(37, 3701)
    const res = await waitFor<QuantumResult>('omnisport:result')
    expect(res.results).toHaveLength(1)
    expect(res.results[0].splits.map((s) => s.distance)).toEqual([50, 100, 150])
  })
})

describe('OmnisportSimulator schedule & start-list parsers', () => {
  it('parses cmd 206 schedule batches and cmd 004 positional slots with fixed laneCount truncation', () => {
    const batches = buildScheduleBatches([
      { eventId: 1, eventNumber: 5, gender: 'F', distance: 50, round: 'PRE', relayCount: 4, heats: [] },
    ])
    const parsedBatch = parseScheduleBatch(batches[0])
    expect(parsedBatch.startIdx).toBe(1)
    expect(parsedBatch.events).toEqual([
      {
        eventNumber: 5,
        roundSub: ' ',
        roundChar: 'P',
        round: 'PRE',
        distance: 200,
        genderCode: '03',
        strokeCode: '06',
        isRelay: true,
      },
    ])

    // 6-lane console ignores occupied slot 7 (matching real OmniSport 2000 hardware behavior)
    const payload = buildHeatStartList({
      eventId: 1,
      eventNumber: 5,
      heatId: 1,
      heatNumber: 2,
      gender: 'F',
      distance: 100,
      round: 'PRE',
      swimstyleName: '100m Manikin',
      entries: [
        { lane: 2, athleteId: 2, lastName: 'Alpha', firstName: 'A', nation: 'CAN', clubCode: 'AAA', entryTime: '1:05.00' },
        { lane: 7, athleteId: 7, lastName: 'Beta', firstName: 'B', nation: 'CAN', clubCode: 'BBB', entryTime: '1:06.00' },
      ],
    }, 1, 10, false)

    const sl = parseHeatStartList(payload, 6)
    expect(sl).not.toBeNull()
    expect(sl!.occupiedSlots.map((s) => [s.consoleSlot, s.printedLane, s.seedTimeSecs])).toEqual([[2, 2, 65]])
    expect(sl!.ignoredSlots.map((s) => [s.consoleSlot, s.printedLane])).toEqual([[7, 7]])
  })

  it('encodes recordTimeMs in cmd 206 event records at offset 21..29 and defaults to 00:00.00', () => {
    const batches = buildScheduleBatches([
      { eventId: 1, eventNumber: 1, gender: 'M', distance: 100, round: 'FIN', recordTimeMs: 74320, heats: [] },
      { eventId: 2, eventNumber: 2, gender: 'F', distance: 50, round: 'FIN', heats: [] },
    ])
    expect(batches).toHaveLength(1)
    // Header is 6 chars ("001002"), each event record is 30 chars, record time is offset 21..29
    const rec1 = batches[0].slice(6, 36)
    const rec2 = batches[0].slice(36, 66)
    expect(rec1.slice(21, 29)).toBe('01:14.32')
    expect(rec2.slice(21, 29)).toBe('00:00.00')
  })
})

describe('OmnisportBridge conservative auto-poll', () => {
  it('silently probes cmd 202 on 900 "05", chains 204/209 when times appear, then stops polling that heat', async () => {
    const sentCmds: number[] = []
    let pushFrame: ((frame: Buffer) => void) | null = null
    const events: Array<{ channel: string; payload: unknown }> = []
    const webContents = { send: (channel: string, payload: unknown) => events.push({ channel, payload }) }

    const bridge = new OmnisportBridge(webContents as never)
    await bridge.configure({
      transport: 'serial',
      serialPath: 'COM3',
      autoPoll: true,
      pollIntervalMs: 40,
      timeoutMs: 1000,
      customTransport: (onPacket) => {
        pushFrame = onPacket
        return {
          send: (frame) => {
            const decoded = decodeFrame(frame)
            if (decoded) sentCmds.push(decoded.cmd)
          },
          close: () => {},
        }
      },
    })

    // Connect -> starts poll timer
    pushFrame!(encodeFrame('0', 100, '00 OMNISPORT 2000'))
    bridge.setActiveHeat({
      eventId: 10,
      eventNumber: 1,
      heatId: 101,
      heatNumber: 1,
      gender: 'F',
      distance: 50,
      round: 'FIN',
      entries: [],
    })

    // Wait for at least one poll cmd 202
    await new Promise((r) => setTimeout(r, 70))
    expect(sentCmds).toContain(202)
    // Reply HEAT NOT FOUND (900 "05") -> must NOT emit results-not-found or send 204/209
    pushFrame!(encodeFrame('0', 900, '05'))
    expect(events.some((e) => e.channel === 'omnisport:results-not-found')).toBe(false)
    expect(sentCmds).not.toContain(204)
    expect(sentCmds).not.toContain(209)

    // Wait for next poll cmd 202, then reply with a single primary packet (101)
    await new Promise((r) => setTimeout(r, 70))
    const key = buildEventKey(1, 'FIN', 1)
    const header = `101${' '.repeat(10)}0001${key}`
    pushFrame!(encodeFrame('0', 101, `${header}00:31.25  `))
    // Bridge chains into 204 -> reply 169
    expect(sentCmds).toContain(204)
    pushFrame!(encodeFrame('0', 169, `${'169'}${' '.repeat(10)}0001${key}00:31.20 `))
    // Bridge chains into 209 -> reply 181
    expect(sentCmds).toContain(209)
    pushFrame!(encodeFrame('0', 181, `${'181'}${' '.repeat(10)}0001${key}  +    0.65 `))

    expect(events.some((e) => e.channel === 'omnisport:result')).toBe(true)

    // Confirm polling stops for this heat after results arrive
    const countBefore = sentCmds.filter((c) => c === 202).length
    await new Promise((r) => setTimeout(r, 120))
    expect(sentCmds.filter((c) => c === 202).length).toBe(countBefore)

    bridge.setAutoPoll(false)
    expect(bridge.getStatus().autoPoll).toBe(false)
    bridge.destroy()
  })
})
