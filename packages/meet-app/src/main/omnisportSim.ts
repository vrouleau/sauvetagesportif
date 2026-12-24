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
  toOmnisportTime,
  OmnisportStreamFramer,
  OMNISPORT_DEFAULT_BAUD,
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
  /** Lane number (1-based) -> simulated result. */
  lanes: Record<number, SimLaneResult>
}

export interface OmnisportSimOptions {
  /** Optional RS-232 COM port path (e.g. 'COM10'); when set, runs over serial (9600, 8, Even, 2) instead of UDP. */
  serialPath?: string
  /** Serial baud rate (default 9600). */
  baudRate?: number
  /** Local IP to bind for UDP (default '127.0.0.1'; use '127.0.0.2' when running alongside Splash on port 5001). */
  listenHost?: string
  /** UDP port the simulator listens on (0 = ephemeral, default 5002 for local testing, 5001 for Splash). */
  listenPort?: number
  /** Peer host to send UDP replies/events to (defaults to last sender or 127.0.0.1). */
  replyHost?: string
  /** Peer UDP port to send replies/events to (defaults to 5001). */
  replyPort?: number
  /** Console title returned in cmd 100. */
  title?: string
  /** Meet files returned in cmd 170 (10-char MMddyyHHmm strings). */
  meetFiles?: string[]
  /** Log raw packet payloads for protocol inspection. */
  verbose?: boolean
  /** Optional log callback for CLI display. */
  onLog?: (msg: string) => void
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

export class OmnisportSimulator {
  private transport: OmnisportTransport | null = null
  private opts: Required<Omit<OmnisportSimOptions, 'onLog' | 'serialPath'>> & { serialPath?: string; onLog?: (msg: string) => void }
  private lastPeer: { address: string; port: number } | null = null
  private heats = new Map<string, SimHeatData>()
  private receivedScheduleCount = 0
  private receivedStartLists: Array<{ eventKey6: string; raw: string }> = []
  private receivedFrames: OmnisportFrame[] = []

  constructor(options: OmnisportSimOptions = {}) {
    this.opts = {
      serialPath: options.serialPath,
      baudRate: options.baudRate ?? OMNISPORT_DEFAULT_BAUD,
      listenHost: options.listenHost ?? '127.0.0.1',
      listenPort: options.listenPort ?? 5002,
      replyHost: options.replyHost ?? '127.0.0.1',
      replyPort: options.replyPort ?? 5001,
      title: options.title ?? 'OMNISPORT 2000 SIMULATOR',
      meetFiles: options.meetFiles ?? ['CURRFILE  ', '1224260900', '1224261330'],
      verbose: options.verbose ?? false,
      onLog: options.onLog,
    }
  }

  async start(): Promise<{ port: number; serialPath?: string }> {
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

    if (this.opts.serialPath) {
      const { SerialPort } = await import('serialport')
      const sp = new SerialPort({
        path: this.opts.serialPath,
        baudRate: this.opts.baudRate,
        dataBits: 8,
        parity: 'even',
        stopBits: 2,
        autoOpen: false,
      })
      const framer = new OmnisportStreamFramer((pkt) => onRawPacket(pkt, this.opts.serialPath!))
      sp.on('data', (chunk: Buffer) => framer.push(chunk))
      sp.on('error', (err: Error) => this.opts.onLog?.(`[Serial error] ${err.message}`))

      await new Promise<void>((resolve, reject) => {
        sp.open((err: Error | null) => (err ? reject(err) : resolve()))
      })

      this.transport = {
        send: (frame: Buffer) => {
          if (sp.isOpen) sp.write(frame)
        },
        close: () => {
          framer.reset()
          if (sp.isOpen) sp.close()
        },
      }
      return { port: 0, serialPath: this.opts.serialPath }
    }

    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })

    sock.on('message', (msg, rinfo) => {
      this.lastPeer = { address: rinfo.address, port: rinfo.port }
      onRawPacket(msg, `${rinfo.address}:${rinfo.port}`)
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
    if (this.transport) {
      try { this.transport.close() } catch { /* already closed */ }
      this.transport = null
    }
  }

  setReplyTarget(host: string, port: number): void {
    this.opts.replyHost = host
    this.opts.replyPort = port
  }

  /** Store simulated results for a given 7-char eventKey (e.g. "001 01P" or "001F01F"). */
  setHeatResults(data: SimHeatData): void {
    this.heats.set(data.eventKey, data)
  }

  /** Generate realistic timed results for a heat (optionally with 2 splits, backups, reaction times, and a DQ lane). */
  generateHeatResults(
    eventKey: string,
    laneNumbers: number[],
    opts: { baseSecs?: number; withSplits?: boolean; dqLane?: number } = {},
  ): SimHeatData {
    const base = opts.baseSecs ?? 58.4
    const lanes: Record<number, SimLaneResult> = {}
    const maxLane = Math.max(8, ...laneNumbers)
    for (const lane of laneNumbers) {
      const finalSecs = base + ((lane * 1.37) % 6.5)
      const fmt = (s: number) => {
        const m = Math.floor(s / 60)
        const r = (s - m * 60).toFixed(2).padStart(5, '0')
        return `${String(m).padStart(2, '0')}:${r}`
      }
      const splits = opts.withSplits ? [fmt(finalSecs * 0.48), fmt(finalSecs)] : [fmt(finalSecs)]
      lanes[lane] = {
        splits,
        backups: [fmt(finalSecs - 0.04), fmt(finalSecs + 0.03), fmt(finalSecs - 0.01)],
        reactionSecs: Number((0.62 + (lane % 4) * 0.05).toFixed(2)),
        dq: opts.dqLane === lane,
      }
    }
    const data: SimHeatData = { eventKey, raceNumber: '0001', laneCount: maxLane, lanes }
    this.setHeatResults(data)
    return data
  }

  /** Proactively send cmd 171 (console selected a heat and optionally requests start list). */
  sendHeatSelect(eventNumber: number, heatNumber: number, requestStartList = true, roundSub = ' '): void {
    const ev = String(eventNumber).padStart(3, '0')
    const ht = String(heatNumber).padStart(2, '0')
    const flag = requestStartList ? '1' : '0'
    // payload: [0..2]=ev, [3]=roundSub, [4..5]=heat, [6]=' ', [7]=status('1'|'0')
    this.send('0', 171, `${ev}${roundSub}${ht} ${flag}`)
  }

  /** Send cmd 901 keepalive ping to the bridge. */
  sendPing(): void {
    this.send('0', 901, '')
  }

  getStats() {
    return {
      scheduleEventsUploaded: this.receivedScheduleCount,
      startListsReceived: this.receivedStartLists.length,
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

  private send(dir: '0' | '1', cmd: number, payload = ''): void {
    if (!this.transport) return
    const target = this.opts.serialPath
      ? this.opts.serialPath
      : `${this.opts.replyHost || this.lastPeer?.address || '127.0.0.1'}:${this.opts.replyPort || this.lastPeer?.port || 5001}`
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
      // Reply with cmd 100 (2-char prefix + 40-char title)
      this.send('0', 100, `00${this.opts.title.padEnd(40, ' ').slice(0, 40)}`)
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
      // Event schedule upload batch: <startIdx:3><count:3><recs...>
      const count = parseInt(payload.slice(3, 6), 10) || 0
      this.receivedScheduleCount += count
      this.send('0', 900, '00')
      return
    }

    if (cmd === 4) {
      // Heat start list received (004): extract 6-char event/heat key at offset 98 (8 + 30 + 30 + 30)
      const eventKey6 = payload.slice(98, 104)
      const roundChar = payload[124] ?? ' '
      const eventKey7 = `${eventKey6}${roundChar}`
      this.receivedStartLists.push({ eventKey6, raw: payload })
      // Auto-populate simulated times if not already present, so "→ Daktronics" then "← Daktronics" works right away
      if (!this.heats.has(eventKey7)) {
        const occupiedLanes: number[] = []
        for (let slot = 0; slot < 10; slot++) {
          const base = 8 + 90 + 6 + 20 + 5 + 92 + slot * 36
          const name = payload.slice(base, base + 15).trim()
          const lane = parseInt(payload.slice(base + 20, base + 22).trim(), 10)
          if (name && Number.isFinite(lane)) occupiedLanes.push(lane)
        }
        if (occupiedLanes.length > 0) {
          this.generateHeatResults(eventKey7, occupiedLanes, { withSplits: true })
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

      const laneCount = heat.laneCount ?? 8
      const race = heat.raceNumber ?? '0001'

      if (cmd === 201 || cmd === 202) {
        const maxSplits = Math.max(1, ...Object.values(heat.lanes).map((l) => l.splits.length))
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
