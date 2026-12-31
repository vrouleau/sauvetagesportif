// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif.
//
// Sauvetage Sportif is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Sauvetage Sportif is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with Sauvetage Sportif. If not, see <https://www.gnu.org/licenses/>.

/**
 * Daktronics OmniSport 2000 ("SKORLED SWC - V1") UDP simulator for testing
 * OmnisportBridge without a physical console.
 *
 * Used both in Vitest integration tests and via `scripts/omnisport-sim.ts`
 * for live interactive testing against SauvetageMeet.
 */

import dgram from 'node:dgram'
import {
  encodeFrame,
  decodeFrame,
  buildEventKey,
  toOmnisportTime,
  OmnisportStreamFramer,
  type OmnisportFrame,
  type OmnisportTransport,
} from './omnisport.ts'

export interface SimLaneResult {
  /** Split times in order (last element is final time), formatted as "MM:SS.cc" or "SS.cc". */
  splits: string[]
  /** Optional backup button times B1..B3. */
  backups?: [string?, string?, string?]
  /** Optional reaction time in seconds (e.g. 0.65 or -0.03). */
  reactionSecs?: number | null
  /** Optional DQ flag. */
  dq?: boolean
}

export interface SimHeatData {
  eventKey: string
  raceNumber?: string
  /** Number of lanes in packet (default 8). */
  laneCount?: number
  /** Physical console slot (1-based) -> simulated result. Empty slots are omitted. */
  lanes: Record<number, SimLaneResult>
}

export interface SimScheduleEvent {
  eventNumber: number
  roundSub: string
  roundChar: string
  round: 'PRE' | 'SEM' | 'FIN' | 'TIM'
  distance: number
  genderCode: string
  strokeCode: string
  isRelay: boolean
}

export interface SimStartListSlot {
  /** 1-based physical slot on the OmniSport console (slot index + 1, 1..10). */
  consoleSlot: number
  /** Lane number printed in cmd 004 (may be 0-based or 1-based), or null if blank. */
  printedLane: number | null
  name: string
  teamCode: string
  seedTimeSecs: number | null
}

export interface SimStartList {
  eventNumber: number
  heatNumber: number
  roundSub: string
  roundChar: string
  eventKey6: string
  eventKey7: string
  title: string
  distance: number
  /** Occupied console slots within the console's configured lane count. */
  occupiedSlots: SimStartListSlot[]
  /** Any occupied slots received beyond the console's configured lane count (ignored by real hardware). */
  ignoredSlots: SimStartListSlot[]
  raw: string
}

export interface OmnisportSimOptions {
  /** Local IP to bind for UDP (default '127.0.0.1'; use '127.0.0.2' when running alongside Splash on port 5001). */
  listenHost?: string
  /** UDP port the simulator listens on (0 = ephemeral, default 5002 for local testing, 5001 for Splash). */
  listenPort?: number
  /** Peer host to send UDP replies/events to (defaults to last sender or 127.0.0.1). */
  replyHost?: string
  /** Peer UDP port to send replies/events to (defaults to 5001). */
  replyPort?: number
  /** Fixed physical lane count configured on the simulated console (e.g. 6, 8, 10). When omitted, defaults to 8 and auto-expands up to 10 if start lists use slots 9–10. */
  laneCount?: number
  /** Pool length in meters (25 or 50, default 50) used to compute split count from event distance. */
  poolLength?: 25 | 50
  /** Console title returned in cmd 100. */
  title?: string
  /** Meet files returned in cmd 170 (10-char MMddyyHHmm strings). */
  meetFiles?: string[]
  /** Probability (0..1) of simulating a ~3s late touchpad per lane (default 0.05). */
  latePadRate?: number
  /** Probability (0..1) of simulating a closed/DNS lane per occupied lane (default 0.05). */
  dnsRate?: number
  /** Auto-generate results as soon as a cmd 004 start list arrives (default true; false in Web UI so polling gets 900 "05" until Generate Results is clicked). */
  autoGenerateOnStartList?: boolean
  /** Log raw packet payloads for protocol inspection. */
  verbose?: boolean
  /** Optional log callback for CLI display. */
  onLog?: (msg: string) => void
}

function parseSeedTimeSecs(raw: string): number | null {
  const s = raw.trim()
  if (!s || /^0*:?0*\.0*$/.test(s)) return null
  const parts = s.split(':')
  let secs = 0
  if (parts.length === 2) {
    const m = parseInt(parts[0], 10)
    const r = parseFloat(parts[1])
    if (!Number.isFinite(m) || !Number.isFinite(r)) return null
    secs = m * 60 + r
  } else {
    secs = parseFloat(s)
  }
  return Number.isFinite(secs) && secs > 0 ? secs : null
}

function roundFromChar(roundChar: string): 'PRE' | 'SEM' | 'FIN' | 'TIM' {
  switch (roundChar.toUpperCase()) {
    case 'P': return 'PRE'
    case 'S': return 'SEM'
    case 'F': return 'FIN'
    default:  return 'TIM'
  }
}

function roundSubFor(round: string): string {
  switch (round.toUpperCase()) {
    case 'FIN': return 'F'
    case 'SEM': return 'S'
    default:    return ' '
  }
}

/** Parse a cmd 206 event-schedule upload batch (`<startIdx:3><count:3><30-char recs...>`). */
export function parseScheduleBatch(payload: string): {
  startIdx: number
  count: number
  events: SimScheduleEvent[]
} {
  const startIdx = parseInt(payload.slice(0, 3), 10) || 1
  const count = parseInt(payload.slice(3, 6), 10) || 0
  const events: SimScheduleEvent[] = []
  for (let i = 0; i < count; i++) {
    const base = 6 + i * 30
    if (base + 30 > payload.length) break
    const rec = payload.slice(base, base + 30)
    const eventNumber = parseInt(rec.slice(0, 3), 10)
    if (!Number.isFinite(eventNumber)) continue
    const roundSub = rec[3] ?? ' '
    const roundChar = rec[4] ?? ' '
    const distance = parseInt(rec.slice(5, 9), 10) || 0
    const genderCode = rec.slice(9, 11)
    const strokeCode = rec.slice(17, 19)
    const isRelay = ['06', '07', '08', '09', '10'].includes(strokeCode)
    events.push({
      eventNumber,
      roundSub,
      roundChar,
      round: roundFromChar(roundChar),
      distance,
      genderCode,
      strokeCode,
      isRelay,
    })
  }
  return { startIdx, count, events }
}

/**
 * Estimate a realistic baseline time (seconds) from a cmd 004 start-list title & distance
 * when a lane has no seed time. Derived from median official pool results in team-app backup
 * `auto-2026-12-30-075650.db` (6 Quebec/Canadian meets, 3,644 individual + 394 relay results).
 */
export function estimateOmnisportBaselineSecs(title: string, distance: number): number {
  const t = title.toUpperCase()
  const d = Math.max(0, distance || 0)

  // Relays
  if (t.includes('RELAIS') || t.includes('RELAY')) {
    if (t.includes('COMBIN') || t.includes('MEDLEY')) return 124.6 // 4x50m Medley Relay
    if (t.includes('OBSTACLE')) return 135.9                       // 4x50m Obstacle Relay
    if (t.includes('MANNEQUIN') || t.includes('MANIKIN')) return 109.1 // 4x25m Manikin Relay
  }
  // Throws
  if (t.includes('CORDE') || t.includes('LINE THROW')) {
    return d <= 10 || t.includes('10') ? 26.3 : 20.6
  }
  if (t.includes('PRÉCISION') || t.includes('PRECISION')) {
    return d <= 5 || t.includes('4') ? 26.1 : 37.6
  }
  // Individual pool events
  if (t.includes('OBSTACLE')) {
    if (d <= 50) return 44.8
    if (d <= 100) return 96.5
    return 174.7
  }
  if (t.includes('REMORQUAGE') || t.includes('TOW')) {
    return d <= 50 ? 46.1 : 76.6
  }
  if (t.includes('PALME') || t.includes('FINS')) {
    return d <= 50 ? 43.9 : 76.0
  }
  if (t.includes('MANNEQUIN') || t.includes('MANIKIN') || t.includes('PORTAGE') || t.includes('CARRY')) {
    if (d <= 50) return t.includes('½') || t.includes('HALF') ? 55.7 : 48.1
    return 108.0
  }
  if (t.includes('ACIER') || t.includes('SUPER')) {
    return d <= 100 ? 117.6 : 196.6
  }
  if (t.includes('COMBIN') || t.includes('MEDLEY')) {
    return 99.8
  }
  return d > 0 ? d * 0.76 : 58.4
}

/**
 * Parse a cmd 004 heat start-list packet using positional console slots (slot 0 -> consoleSlot 1, ...),
 * matching real OmniSport 2000 hardware behavior. Slots at or past `maxConsoleLanes` are recorded in `ignoredSlots`.
 */
export function parseHeatStartList(payload: string, maxConsoleLanes = 10): SimStartList | null {
  const headerLen = 8 + 30 + 30 + 30 + 6 + 20 + 5 + 92 // 221 chars
  if (payload.length < headerLen) return null

  const title = payload.slice(8, 38).trim()
  const title2 = payload.slice(38, 68).trim()
  const eventKey6 = payload.slice(98, 104)
  const eventNumber = parseInt(payload.slice(98, 101), 10)
  const roundSub = payload[101] ?? ' '
  const heatNumber = parseInt(payload.slice(102, 104), 10)
  const roundChar = payload[124] ?? ' '
  if (!Number.isFinite(eventNumber) || !Number.isFinite(heatNumber)) return null

  const eventKey7 = `${eventKey6}${roundChar}`
  const distMatch = title2.match(/(\d+)\s*m\b/i) ?? title.match(/(\d+)\s*m\b/i)
  const distance = distMatch ? parseInt(distMatch[1], 10) : 0

  const occupiedSlots: SimStartListSlot[] = []
  const ignoredSlots: SimStartListSlot[] = []

  for (let slot = 0; slot < 10; slot++) {
    const base = headerLen + slot * 36
    if (base + 34 > payload.length) break
    const chunk = payload.slice(base, base + 36)
    const name = chunk.slice(0, 15).trim()
    if (!name) continue
    const teamCode = chunk.slice(15, 20).trim()
    const laneStr = chunk.slice(20, 22).trim()
    const parsedLane = laneStr ? parseInt(laneStr, 10) : NaN
    const seedTimeSecs = parseSeedTimeSecs(chunk.slice(25, 33))
    const entry: SimStartListSlot = {
      consoleSlot: slot + 1,
      printedLane: Number.isFinite(parsedLane) ? parsedLane : null,
      name,
      teamCode,
      seedTimeSecs,
    }
    if (slot < maxConsoleLanes) {
      occupiedSlots.push(entry)
    } else {
      ignoredSlots.push(entry)
    }
  }

  return {
    eventNumber,
    heatNumber,
    roundSub,
    roundChar,
    eventKey6,
    eventKey7,
    title,
    distance,
    occupiedSlots,
    ignoredSlots,
    raw: payload,
  }
}

function buildResultHeader(lastCmd: number, raceNumber: string, eventKey: string): string {
  const last = String(lastCmd).padStart(3, '0')
  const pad = ' '.repeat(10)
  const race = raceNumber.padStart(4, '0').slice(0, 4)
  const key = eventKey.padEnd(7, ' ').slice(0, 7)
  return `${last}${pad}${race}${key}` // 3 + 10 + 4 + 7 = 24 chars
}

function formatReactionField(secs?: number | null): string {
  if (secs == null || !Number.isFinite(secs)) return ' '.repeat(12)
  const sign = secs < 0 ? '-' : '+'
  const abs = Math.abs(secs).toFixed(2).slice(0, 4).padStart(4, ' ')
  // 12-char lane slot: sign at offset +2, 4-char value at offset +7..+10
  return `  ${sign}    ${abs} `
}

interface PendingRaceWaiter {
  eventNumber: number
  heatNumber: number
  dqLane?: number
  timer: ReturnType<typeof setTimeout>
  resolve: (data: SimHeatData) => void
}

export class OmnisportSimulator {
  private transport: OmnisportTransport | null = null
  private opts: Required<Omit<OmnisportSimOptions, 'onLog' | 'laneCount'>> & {
    laneCount?: number
    poolLength: 25 | 50
    onLog?: (msg: string) => void
  }
  private lastPeer: { address: string; port: number } | null = null
  private heats = new Map<string, SimHeatData>()
  private autoGeneratedHeats = new Set<string>()
  private schedule = new Map<string, SimScheduleEvent>()
  private startLists = new Map<string, SimStartList>()
  private receivedScheduleCount = 0
  private receivedStartLists: Array<{ eventKey6: string; raw: string }> = []
  private receivedFrames: OmnisportFrame[] = []
  private pendingRaceWaiters: PendingRaceWaiter[] = []
  private nextRaceNum = 1

  constructor(options: OmnisportSimOptions = {}) {
    this.opts = {
      listenHost: options.listenHost ?? '127.0.0.1',
      listenPort: options.listenPort ?? 5002,
      replyHost: options.replyHost ?? '127.0.0.1',
      replyPort: options.replyPort ?? 5001,
      laneCount: options.laneCount,
      poolLength: options.poolLength === 25 ? 25 : 50,
      title: options.title ?? 'OMNISPORT 2000 SIMULATOR',
      meetFiles: options.meetFiles ?? ['CURRFILE  ', '1224260900', '1224261330'],
      latePadRate: options.latePadRate ?? 0.05,
      dnsRate: options.dnsRate ?? 0.05,
      autoGenerateOnStartList: options.autoGenerateOnStartList ?? true,
      verbose: options.verbose ?? false,
      onLog: options.onLog,
    }
  }

  async start(): Promise<{ port: number }> {
    const onRawPacket = (msg: Buffer, peerLabel: string) => {
      const frame = decodeFrame(msg)
      if (!frame) {
        this.opts.onLog?.(`[RX invalid frame from ${peerLabel}: ${msg.length}B]`)
        return
      }
      this.receivedFrames.push(frame)
      const preview = this.opts.verbose && frame.payload
        ? ` payload=${JSON.stringify(frame.payload.slice(0, 140))}${frame.payload.length > 140 ? '…' : ''}`
        : ''
      this.opts.onLog?.(`[RX ${peerLabel}] dir=${frame.dir} cmd=${String(frame.cmd).padStart(3, '0')} len=${frame.payload.length}${preview}`)
      this.handleFrame(frame)
    }

    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    const udpFramer = new OmnisportStreamFramer((pkt) => {
      const peer = this.lastPeer ? `${this.lastPeer.address}:${this.lastPeer.port}` : 'udp'
      onRawPacket(pkt, peer)
    })

    sock.on('message', (msg, rinfo) => {
      this.lastPeer = { address: rinfo.address, port: rinfo.port }
      udpFramer.push(msg)
    })

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        sock.off('listening', onListen)
        reject(err)
      }
      const onListen = () => {
        sock.off('error', onErr)
        resolve()
      }
      sock.once('error', onErr)
      sock.once('listening', onListen)
      sock.bind(this.opts.listenPort, this.opts.listenHost)
    })

    const port = sock.address().port
    this.opts.listenPort = port
    this.transport = {
      send: (frame: Buffer) => {
        const host = this.opts.replyHost || this.lastPeer?.address || '127.0.0.1'
        const replyPort = this.opts.replyPort || this.lastPeer?.port || 5001
        sock.send(frame, replyPort, host)
      },
      close: () => {
        try { sock.close() } catch { /* already closed */ }
      },
    }
    return { port }
  }

  stop(): void {
    for (const w of this.pendingRaceWaiters) {
      clearTimeout(w.timer)
    }
    this.pendingRaceWaiters = []
    if (this.transport) {
      try { this.transport.close() } catch { /* already closed */ }
      this.transport = null
    }
  }

  setReplyTarget(host: string, port: number): void {
    this.opts.replyHost = host
    this.opts.replyPort = port
  }

  /** Set or clear the fixed physical lane count configured on the simulated console (e.g. 6, 8, 10). */
  setLaneCount(laneCount?: number): void {
    this.opts.laneCount = laneCount != null && Number.isFinite(laneCount) && laneCount > 0
      ? Math.min(10, Math.floor(laneCount))
      : undefined
  }

  /** Set the pool length (25m or 50m) used to determine split count per event distance. */
  setPoolLength(poolLength: 25 | 50): void {
    this.opts.poolLength = poolLength === 25 ? 25 : 50
  }

  /** Store explicit simulated results for a given 7-char eventKey (e.g. "001 01P" or "001F01F"). */
  setHeatResults(data: SimHeatData): void {
    this.autoGeneratedHeats.delete(data.eventKey)
    this.heats.set(data.eventKey, data)
  }

  /** Look up the round for an event from uploaded schedule (cmd 206) or stored start lists (cmd 004). */
  resolveEventRound(eventNumber: number, explicitRound?: string): 'PRE' | 'SEM' | 'FIN' | 'TIM' {
    if (explicitRound) {
      const r = explicitRound.toUpperCase()
      if (r === 'PRE' || r === 'SEM' || r === 'FIN' || r === 'TIM') return r
    }
    for (const sl of this.startLists.values()) {
      if (sl.eventNumber === eventNumber) return roundFromChar(sl.roundChar)
    }
    for (const ev of this.schedule.values()) {
      if (ev.eventNumber === eventNumber) return ev.round
    }
    return 'FIN'
  }

  /** Generate realistic timed results for ONLY the specified console slots (1-based). */
  generateHeatResults(
    eventKey: string,
    laneNumbers: number[],
    opts: {
      baseSecs?: number
      withSplits?: boolean
      splitCount?: number
      distance?: number
      dqLane?: number
      laneCount?: number
      seedTimesBySlot?: Record<number, number>
    } = {},
    markAutoGenerated = false,
  ): SimHeatData {
    const distance = opts.distance ?? 0
    const numSplits = opts.splitCount != null
      ? Math.max(1, opts.splitCount)
      : distance > 0
        ? Math.max(1, Math.min(16, Math.round(distance / this.opts.poolLength)))
        : opts.withSplits
          ? 2
          : 1
    const defaultBase = opts.baseSecs ?? (distance > 0 ? distance * 0.62 : 58.4)
    const lanes: Record<number, SimLaneResult> = {}
    const maxOccupied = laneNumbers.length > 0 ? Math.max(...laneNumbers) : 0
    const laneCount = opts.laneCount ?? this.opts.laneCount ?? Math.max(8, maxOccupied)

    const fmt = (s: number) => {
      const clamped = Math.max(0.01, s)
      const m = Math.floor(clamped / 60)
      const r = (clamped - m * 60).toFixed(2).padStart(5, '0')
      return `${String(m).padStart(2, '0')}:${r}`
    }

    for (const slot of laneNumbers) {
      if (slot < 1 || slot > laneCount) continue
      // Simulate a closed lane (DNS on console) 5% of the time: omit all times/splits/backups
      if (opts.dqLane !== slot && this.opts.dnsRate > 0 && Math.random() < this.opts.dnsRate) {
        this.opts.onLog?.(`[Sim] Closed lane (DNS) on ${eventKey} lane ${slot}`)
        continue
      }
      const seed = opts.seedTimesBySlot?.[slot]
      const finalSecs = seed && seed > 0
        ? Math.max(5, seed + (((slot * 7) % 5) - 2) * 0.18)
        : defaultBase + ((slot * 1.37) % 6.5)

      // Simulate a late touchpad (~3s late, 5% of the time) while backup buttons record the true finish
      const latePadDelay = this.opts.latePadRate > 0 && Math.random() < this.opts.latePadRate
        ? 2.5 + Math.random() * 1.0
        : 0
      const padSecs = finalSecs + latePadDelay
      if (latePadDelay > 0) {
        this.opts.onLog?.(`[Sim] Late touchpad on ${eventKey} lane ${slot}: pad=${fmt(padSecs)} vs true=${fmt(finalSecs)} (+${latePadDelay.toFixed(2)}s)`)
      }

      const splits: string[] = []
      if (numSplits === 1) {
        splits.push(fmt(padSecs))
      } else {
        for (let s = 1; s < numSplits; s++) {
          // Slightly faster opening splits, realistic cumulative progression
          const ratio = (s / numSplits) * (0.96 + 0.04 * (s / numSplits))
          splits.push(fmt(finalSecs * ratio))
        }
        splits.push(fmt(padSecs))
      }

      lanes[slot] = {
        splits,
        backups: [fmt(finalSecs - 0.04), fmt(finalSecs + 0.03), fmt(finalSecs - 0.01)],
        reactionSecs: Number((0.62 + (slot % 4) * 0.05).toFixed(2)),
        dq: opts.dqLane === slot,
      }
    }

    const existing = this.heats.get(eventKey)
    const raceNumber = existing?.raceNumber ?? String(this.nextRaceNum++).padStart(4, '0')
    const data: SimHeatData = { eventKey, raceNumber, laneCount, lanes }
    this.heats.set(eventKey, data)
    if (markAutoGenerated) {
      this.autoGeneratedHeats.add(eventKey)
    } else {
      this.autoGeneratedHeats.delete(eventKey)
    }
    return data
  }

  /** Generate results strictly for the occupied console slots recorded in a parsed cmd 004 start list. */
  generateHeatResultsFromStartList(
    startList: SimStartList,
    opts: { dqLane?: number; markAutoGenerated?: boolean } = {},
  ): SimHeatData {
    const occupiedConsoleSlots = startList.occupiedSlots.map((s) => s.consoleSlot)
    const seedTimesBySlot: Record<number, number> = {}
    for (const s of startList.occupiedSlots) {
      if (s.seedTimeSecs != null) seedTimesBySlot[s.consoleSlot] = s.seedTimeSecs
    }

    // Match dqLane by printed lane number first (handles L0 pools cleanly), falling back to console slot
    let dqConsoleSlot: number | undefined
    if (opts.dqLane != null) {
      const byPrinted = startList.occupiedSlots.find((s) => s.printedLane === opts.dqLane)
      dqConsoleSlot = byPrinted ? byPrinted.consoleSlot : opts.dqLane
    }

    const maxOccupied = occupiedConsoleSlots.length > 0 ? Math.max(...occupiedConsoleSlots) : 0
    const laneCount = this.opts.laneCount ?? Math.max(8, maxOccupied)

    return this.generateHeatResults(
      startList.eventKey7,
      occupiedConsoleSlots,
      {
        baseSecs: estimateOmnisportBaselineSecs(startList.title, startList.distance),
        distance: startList.distance,
        withSplits: startList.distance === 0 ? true : undefined,
        dqLane: dqConsoleSlot,
        laneCount,
        seedTimesBySlot,
      },
      opts.markAutoGenerated ?? false,
    )
  }

  /**
   * Simulate racing a heat using its actual occupied lanes from cmd 004.
   * If no start list has been received for this heat yet and a transport is active,
   * automatically sends cmd 171 to fetch cmd 004 from the meet software before generating results.
   */
  async runRace(
    eventNumber: number,
    heatNumber: number,
    opts: { round?: string; dqLane?: number; fetchStartList?: boolean; fetchTimeoutMs?: number } = {},
  ): Promise<SimHeatData> {
    const round = this.resolveEventRound(eventNumber, opts.round)
    const eventKey = buildEventKey(eventNumber, round, heatNumber)
    const existingStartList = this.startLists.get(eventKey)
      ?? [...this.startLists.values()].find((sl) => !opts.round && sl.eventNumber === eventNumber && sl.heatNumber === heatNumber)

    if (existingStartList) {
      return this.generateHeatResultsFromStartList(existingStartList, {
        dqLane: opts.dqLane,
        markAutoGenerated: false,
      })
    }

    if (this.transport && opts.fetchStartList !== false) {
      const timeoutMs = opts.fetchTimeoutMs ?? 600
      return await new Promise<SimHeatData>((resolve) => {
        const waiter: PendingRaceWaiter = {
          eventNumber,
          heatNumber,
          dqLane: opts.dqLane,
          resolve,
          timer: setTimeout(() => {
            this.pendingRaceWaiters = this.pendingRaceWaiters.filter((w) => w !== waiter)
            const fallbackCount = this.opts.laneCount ?? 8
            const fallbackLanes = Array.from({ length: fallbackCount }, (_, i) => i + 1)
            const sched = this.findScheduleEvent(eventNumber, roundSubFor(round))
            this.opts.onLog?.(`[Race ${eventKey}] No cmd 004 start list received; using fallback lanes 1..${fallbackCount}`)
            resolve(
              this.generateHeatResults(eventKey, fallbackLanes, {
                distance: sched?.distance,
                withSplits: true,
                dqLane: opts.dqLane,
                laneCount: fallbackCount,
              }),
            )
          }, timeoutMs),
        }
        this.pendingRaceWaiters.push(waiter)
        this.sendHeatSelect(eventNumber, heatNumber, true, roundSubFor(round))
      })
    }

    const fallbackCount = this.opts.laneCount ?? 8
    const fallbackLanes = Array.from({ length: fallbackCount }, (_, i) => i + 1)
    const sched = this.findScheduleEvent(eventNumber, roundSubFor(round))
    return this.generateHeatResults(eventKey, fallbackLanes, {
      distance: sched?.distance,
      withSplits: true,
      dqLane: opts.dqLane,
      laneCount: fallbackCount,
    })
  }

  /** Proactively send cmd 171 (console selected a heat and optionally requests start list). */
  sendHeatSelect(eventNumber: number, heatNumber: number, requestStartList = true, roundSub?: string): void {
    const ev = String(eventNumber).padStart(3, '0')
    const ht = String(heatNumber).padStart(2, '0')
    const flag = requestStartList ? '1' : '0'
    const resolvedSub = roundSub ?? roundSubFor(this.resolveEventRound(eventNumber))
    // payload: [0..2]=ev, [3]=roundSub, [4..5]=heat, [6]=' ', [7]=status('1'|'0')
    this.send('0', 171, `${ev}${resolvedSub}${ht} ${flag}`)
  }

  /** Send cmd 901 keepalive ping to the bridge. */
  sendPing(): void {
    this.send('0', 901, '')
  }

  getSchedule(): SimScheduleEvent[] {
    return [...this.schedule.values()]
  }

  getStartList(eventKey7: string): SimStartList | undefined {
    return this.startLists.get(eventKey7)
  }

  getStartLists(): SimStartList[] {
    return [...this.startLists.values()]
  }

  getStats() {
    return {
      consoleLaneCount: this.opts.laneCount ?? 'auto (8..10)',
      poolLength: this.opts.poolLength,
      scheduleEventsUploaded: this.receivedScheduleCount,
      startListsReceived: this.receivedStartLists.length,
      startListsKnown: [...this.startLists.values()].map((sl) => ({
        eventKey: sl.eventKey7,
        title: sl.title,
        distance: sl.distance,
        occupiedSlots: sl.occupiedSlots.map((s) => s.consoleSlot),
        printedLanes: sl.occupiedSlots.map((s) => s.printedLane),
      })),
      heatsStored: [...this.heats.keys()],
      framesReceived: this.receivedFrames.length,
    }
  }

  getReceivedStartLists() {
    return this.receivedStartLists
  }

  getReceivedFrames() {
    return this.receivedFrames
  }

  // ── Internal packet dispatch ────────────────────────────────────────────────

  private findScheduleEvent(eventNumber: number, roundSub?: string, roundChar?: string): SimScheduleEvent | undefined {
    if (roundSub != null && roundChar != null) {
      const exact = this.schedule.get(`${eventNumber}:${roundSub}${roundChar}`)
      if (exact) return exact
    }
    for (const ev of this.schedule.values()) {
      if (ev.eventNumber === eventNumber && (roundSub == null || ev.roundSub === roundSub)) return ev
    }
    for (const ev of this.schedule.values()) {
      if (ev.eventNumber === eventNumber) return ev
    }
    return undefined
  }

  private send(dir: '0' | '1', cmd: number, payload = ''): void {
    if (!this.transport) return
    const target = `${this.opts.replyHost || this.lastPeer?.address || '127.0.0.1'}:${this.opts.replyPort || this.lastPeer?.port || 5001}`
    const frame = encodeFrame(dir, cmd, payload)
    const preview = this.opts.verbose && payload
      ? ` payload=${JSON.stringify(payload.slice(0, 140))}${payload.length > 140 ? '…' : ''}`
      : ''
    this.opts.onLog?.(`[TX -> ${target}] dir=${dir} cmd=${String(cmd).padStart(3, '0')} len=${payload.length}${preview}`)
    this.transport.send(frame)
  }

  private handleFrame(frame: OmnisportFrame): void {
    const { cmd, payload } = frame

    if (cmd === 200) {
      // Reply with cmd 100 (3-char prefix + 40-char title; Splash reads from 0-based index 3)
      this.send('0', 100, `00 ${this.opts.title.padEnd(40, ' ').slice(0, 40)}`)
      return
    }

    if (cmd === 207) {
      // Reply with cmd 170 (2-digit count + N x 10-char filenames)
      const count = String(this.opts.meetFiles.length).padStart(2, '0')
      const body = this.opts.meetFiles.map((f) => f.padEnd(10, ' ').slice(0, 10)).join('')
      this.send('0', 170, `${count}${body}`)
      return
    }

    if (cmd === 206) {
      // Event schedule upload batch: <startIdx:3><count:3><30-char recs...>
      const batch = parseScheduleBatch(payload)
      if (batch.startIdx === 1) {
        this.schedule.clear()
        this.receivedScheduleCount = 0
      }
      for (const ev of batch.events) {
        this.schedule.set(`${ev.eventNumber}:${ev.roundSub}${ev.roundChar}`, ev)
      }
      this.receivedScheduleCount += batch.count
      this.opts.onLog?.(`[Schedule] Received ${batch.events.length} event(s) (total: ${this.schedule.size})`)
      this.send('0', 900, '00')
      return
    }

    if (cmd === 4) {
      // Heat start list received (004): parse exact positional console slots
      const maxSlots = this.opts.laneCount ?? 10
      const parsed = parseHeatStartList(payload, maxSlots)
      if (!parsed) return

      // Enrich distance from uploaded cmd 206 schedule when available
      const sched = this.findScheduleEvent(parsed.eventNumber, parsed.roundSub, parsed.roundChar)
      if (sched && sched.distance > 0) {
        parsed.distance = sched.distance
      }

      this.receivedStartLists.push({ eventKey6: parsed.eventKey6, raw: payload })
      this.startLists.set(parsed.eventKey7, parsed)

      const slotSummary = parsed.occupiedSlots.map((s) =>
        s.printedLane != null && s.printedLane !== s.consoleSlot
          ? `slot ${s.consoleSlot} (L${s.printedLane})`
          : String(s.consoleSlot),
      )
      this.opts.onLog?.(
        `[StartList ${parsed.eventKey7}] "${parsed.title || `Event ${parsed.eventNumber}`}"` +
        `${parsed.distance > 0 ? ` (${parsed.distance}m)` : ''} — ` +
        `${parsed.occupiedSlots.length} occupied lane(s): [${slotSummary.join(', ')}]`,
      )
      if (parsed.ignoredSlots.length > 0) {
        this.opts.onLog?.(
          `[WARN] Ignored ${parsed.ignoredSlots.length} occupied slot(s) beyond console laneCount=${maxSlots}: ` +
          `[${parsed.ignoredSlots.map((s) => s.consoleSlot).join(', ')}]`,
        )
      }

      // Fulfill any pending runRace() call waiting for this heat's start list
      const matchingWaiters = this.pendingRaceWaiters.filter(
        (w) => w.eventNumber === parsed.eventNumber && w.heatNumber === parsed.heatNumber,
      )
      if (matchingWaiters.length > 0) {
        this.pendingRaceWaiters = this.pendingRaceWaiters.filter((w) => !matchingWaiters.includes(w))
        for (const w of matchingWaiters) {
          clearTimeout(w.timer)
          const data = this.generateHeatResultsFromStartList(parsed, {
            dqLane: w.dqLane,
            markAutoGenerated: false,
          })
          w.resolve(data)
        }
        return
      }

      // Auto-populate (or refresh auto-generated) results strictly for occupied slots when enabled
      if (this.opts.autoGenerateOnStartList) {
        if (!this.heats.has(parsed.eventKey7) || this.autoGeneratedHeats.has(parsed.eventKey7)) {
          if (parsed.occupiedSlots.length > 0) {
            this.generateHeatResultsFromStartList(parsed, { markAutoGenerated: true })
          } else {
            this.heats.delete(parsed.eventKey7)
            this.autoGeneratedHeats.delete(parsed.eventKey7)
          }
        }
      }
      return
    }

    // Primary times (201/202), backup buttons (203/204), reaction times (208/209)
    if (cmd === 201 || cmd === 202 || cmd === 203 || cmd === 204 || cmd === 208 || cmd === 209) {
      const file = payload.slice(0, 10)
      if (file.trim() !== 'CURRFILE' && !this.opts.meetFiles.some((f) => f.trim() === file.trim())) {
        this.send('0', 900, '04') // MEET FILE NOT FOUND
        return
      }
      const isByEventKey = cmd === 202 || cmd === 204 || cmd === 209
      const key = isByEventKey ? payload.slice(10, 17) : payload.slice(10, 14)
      const heat = isByEventKey
        ? this.heats.get(key)
        : [...this.heats.values()].find((h) => h.raceNumber === key)

      if (!heat) {
        this.send('0', 900, '05') // HEAT NOT FOUND
        return
      }

      const laneCount = heat.laneCount ?? this.opts.laneCount ?? 8
      const race = heat.raceNumber ?? '0001'

      if (cmd === 201 || cmd === 202) {
        const laneResults = Object.values(heat.lanes)
        const maxSplits = laneResults.length > 0
          ? Math.max(1, ...laneResults.map((l) => l.splits.length))
          : 1
        const lastCmd = 100 + maxSplits
        for (let s = 1; s <= maxSplits; s++) {
          let p = buildResultHeader(lastCmd, race, heat.eventKey)
          for (let lane = 1; lane <= laneCount; lane++) {
            const lr = heat.lanes[lane]
            const t = lr?.splits[s - 1]
            const time8 = t ? toOmnisportTime(t) : '        '
            const dqChar = lr?.dq ? 'D' : ' '
            p += `${time8} ${dqChar}` // 10 chars
          }
          this.send('0', 100 + s, p)
        }
        return
      }

      if (cmd === 203 || cmd === 204) {
        const lastCmd = 169 // send all 3 backup button packets (167, 168, 169)
        for (let b = 0; b < 3; b++) {
          let p = buildResultHeader(lastCmd, race, heat.eventKey)
          for (let lane = 1; lane <= laneCount; lane++) {
            const t = heat.lanes[lane]?.backups?.[b]
            const time8 = t ? toOmnisportTime(t) : '        '
            p += `${time8} ` // 9 chars
          }
          this.send('0', 167 + b, p)
        }
        return
      }

      if (cmd === 208 || cmd === 209) {
        const lastCmd = 181
        let p = buildResultHeader(lastCmd, race, heat.eventKey)
        for (let lane = 1; lane <= laneCount; lane++) {
          p += formatReactionField(heat.lanes[lane]?.reactionSecs)
        }
        this.send('0', 181, p)
        return
      }
    }
  }
}
