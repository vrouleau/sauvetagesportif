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
 * Daktronics OmniSport 2000 ("SKORLED SWC - V1") protocol codec & bridge
 * supporting both RS-232 Serial (9600, 8, Even, 2) and UDP (port 5001).
 * Protocol spec: docs/DAKTRONICS_OMNISPORT_2000_PROTOCOL.md
 */

import dgram from 'node:dgram'
import type { WebContents } from 'electron'
import type {
  ActiveHeat,
  ScheduleEvent,
  QuantumResult,
  TimingSession,
  TimingResultHandler,
} from './quantum.ts'

// Standalone Windows-1252 codec so `node scripts/omnisport-sim-ui.ts` runs
// without pulling in quantum.ts's electron/db/records runtime imports.
const CP1252_EXTRA: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
}

function encodeCp1252(text: string): Buffer {
  const out = Buffer.alloc(text.length * 2)
  let n = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) out[n++] = cp
    else out[n++] = CP1252_EXTRA[cp] ?? 0x3f
  }
  return out.subarray(0, n)
}

function decodeCp1252(bytes: Buffer): string {
  return new TextDecoder('windows-1252').decode(bytes)
}

export const OMNISPORT_DEFAULT_PORT = 5001
export const OMNISPORT_DEFAULT_BAUD = 9600

const SYN = 0x16
const SOH = 0x01
const STX = 0x02
const EOT = 0x04
const ETB = 0x17
const FIXED_ADDR = '0000000'
const CURRFILE = 'CURRFILE  ' // 10 chars
const REQUEST_TIMEOUT_MS = 25_000
const SCHEDULE_BATCH_SIZE = 50
const MAX_STREAM_FRAME_BYTES = 8192
const DEFAULT_POLL_INTERVAL_MS = 7_000

export interface OmnisportTransport {
  send(frame: Buffer): void
  close(): void
}

export interface SerialPortInfo {
  path: string
  friendlyName?: string
  manufacturer?: string
}

export interface OmnisportConfig {
  /** 'serial' (RS-232 COM port, 9600/8/Even/2) or 'udp' (port 5001). Defaults to 'udp' if host is set, else 'serial'. */
  transport?: 'serial' | 'udp'
  /** Serial port path (e.g. 'COM3', '/dev/ttyUSB0') when transport === 'serial'. */
  serialPath?: string
  /** Serial baud rate (default 9600). */
  baudRate?: number
  /** Console IP/host when transport === 'udp'. */
  host?: string
  /** Console UDP port (default 5001). */
  port?: number
  /** Local UDP listen port (defaults to 5001). */
  listenPort?: number
  /** 10-char meet filename from cmd 170, or empty / "CURRFILE  " for active file. */
  meetFile?: string
  /** Convert start-list text to uppercase. */
  uppercase?: boolean
  /**
   * Physical first lane number wired to slot 1 on the OmniSport console (1 for 1–8 / 1–10 pools, 0 for 0–9 pools).
   * MUST NOT be tied to session.lanemin: OmniSport maps cmd 004 and result frames positionally by slot index,
   * so using session.lanemin (e.g. 2 when outer lanes 1 and 8 are left empty) shifts every swimmer by 1 lane.
   */
  firstLane?: number
  /** Timeout for synchronous result/upload requests in ms (default 25000). */
  timeoutMs?: number
  /** Opt-in conservative polling of active heat results via cmd 202 (default false). */
  autoPoll?: boolean
  /** Interval in ms between cmd 202 polls when autoPoll is enabled (default 7000). */
  pollIntervalMs?: number
  /** Optional injected transport factory for testing. */
  customTransport?: (onPacket: (raw: Buffer) => void) => OmnisportTransport
}

/**
 * Reassembles SYN (0x16) ... ETB (0x17) frames from a raw RS-232 byte stream.
 * Handles arbitrary chunk splitting, coalesced frames, leading noise, and
 * restarts cleanly if a new SYN arrives before ETB.
 */
export class OmnisportStreamFramer {
  private buf: number[] = []
  private inFrame = false
  private onPacket: (raw: Buffer) => void

  constructor(onPacket: (raw: Buffer) => void) {
    this.onPacket = onPacket
  }

  push(chunk: Buffer | Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i]
      if (b === SYN) {
        this.buf = [SYN]
        this.inFrame = true
        continue
      }
      if (!this.inFrame) continue
      this.buf.push(b)
      if (b === ETB) {
        const packet = Buffer.from(this.buf)
        this.buf = []
        this.inFrame = false
        this.onPacket(packet)
      } else if (this.buf.length >= MAX_STREAM_FRAME_BYTES) {
        this.buf = []
        this.inFrame = false
      }
    }
  }

  reset(): void {
    this.buf = []
    this.inFrame = false
  }
}

/** List available RS-232 / USB-to-serial ports on this machine. */
export async function listSerialPorts(): Promise<SerialPortInfo[]> {
  try {
    const { SerialPort } = await import('serialport')
    const list = await SerialPort.list()
    return list.map((p) => ({
      path: p.path,
      friendlyName: (p as { friendlyName?: string }).friendlyName || undefined,
      manufacturer: p.manufacturer || undefined,
    }))
  } catch (err) {
    console.error('[Omnisport] SerialPort.list failed:', err)
    return []
  }
}

export interface OmnisportFrame {
  dir: '0' | '1'
  cmd: number
  payload: string
}

export interface OmnisportMeetFile {
  raw: string
  label: string
}

// ── Protocol code lookup tables ──────────────────────────────────────────────

function roundCodes(round?: string): { sub: string; char: string } {
  switch ((round ?? '').toUpperCase()) {
    case 'PRE': return { sub: ' ', char: 'P' }
    case 'SEM': return { sub: 'S', char: 'S' }
    case 'FIN': return { sub: 'F', char: 'F' }
    case 'TIM': return { sub: ' ', char: ' ' }
    default:    return { sub: ' ', char: ' ' }
  }
}

function genderCode(gender?: string): string {
  switch ((gender ?? '').toUpperCase()) {
    case 'M': return '04'
    case 'F': return '03'
    case 'X': return '05'
    default:  return '00'
  }
}

function strokeCode(relayCount?: number): string {
  // Lifesaving events map to Freestyle (01) / Free Relay (06) on OmniSport 2000
  return (relayCount ?? 1) > 1 ? '06' : '01'
}

/** swimstyle.distance is per leg on relays (e.g. 4x50m = 50 with relayCount 4), whereas OmniSport expects total distance. */
function totalEventDistance(distance: number, relayCount?: number): number {
  return distance > 0 ? distance * Math.max(1, relayCount ?? 1) : 0
}

// ── Pure framing & checksum codec ────────────────────────────────────────────

/** Sum of bytes modulo 256 as 2 uppercase hex ASCII characters. */
export function calcChecksum(body: Buffer | string): string {
  const bytes = typeof body === 'string' ? encodeCp1252(body) : body
  let sum = 0
  for (let i = 0; i < bytes.length; i++) sum = (sum + bytes[i]) & 0xff
  return sum.toString(16).toUpperCase().padStart(2, '0')
}

/** Encode a single OmniSport 2000 wire frame: SYN + dir + "0000000" + SOH + cmd(3) + payload + EOT + cksum(2) + ETB. */
export function encodeFrame(dir: '0' | '1', cmd: number, payload = ''): Buffer {
  const cmdStr = String(cmd).padStart(3, '0')
  const payloadBytes = encodeCp1252(payload)
  const body = Buffer.concat([
    Buffer.from(`${dir}${FIXED_ADDR}`, 'ascii'),
    Buffer.from([SOH]),
    Buffer.from(cmdStr, 'ascii'),
    payloadBytes,
    Buffer.from([EOT]),
  ])
  const cksum = calcChecksum(body)
  return Buffer.concat([
    Buffer.from([SYN]),
    body,
    Buffer.from(cksum, 'ascii'),
    Buffer.from([ETB]),
  ])
}

/** Decode and verify a single OmniSport 2000 wire frame. Returns null if malformed or bad checksum. */
export function decodeFrame(raw: Buffer): OmnisportFrame | null {
  if (raw.length < 17) return null // SYN + 15 inner bytes + ETB
  if (raw[0] !== SYN || raw[raw.length - 1] !== ETB) return null

  const inner = raw.subarray(1, raw.length - 1)
  if (inner.length < 15) return null
  if (inner[8] !== SOH) return null

  const body = inner.subarray(0, inner.length - 2)
  const rxCksum = inner.subarray(inner.length - 2).toString('ascii')
  if (calcChecksum(body) !== rxCksum) return null
  if (body[body.length - 1] !== EOT) return null

  const dirByte = String.fromCharCode(body[0])
  const dir: '0' | '1' = dirByte === '1' ? '1' : '0'
  const cmdStr = body.subarray(9, 12).toString('ascii')
  if (!/^\d{3}$/.test(cmdStr)) return null
  const cmd = parseInt(cmdStr, 10)
  const payload = decodeCp1252(body.subarray(12, body.length - 1))
  return { dir, cmd, payload }
}

// ── Payload builders ─────────────────────────────────────────────────────────

/** 7-char event/heat key used in cmds 202/204/209 and response headers (101..184). */
export function buildEventKey(eventNumber: number, round: string | undefined, heatNumber: number): string {
  const { sub, char } = roundCodes(round)
  const ev = String(Math.max(0, Math.min(999, eventNumber))).padStart(3, '0')
  const ht = String(Math.max(0, Math.min(99, heatNumber))).padStart(2, '0')
  return `${ev}${sub}${ht}${char}`
}

/** Format time string ("MM:SS.cc", "SS.cc", "HH:MM:SS.cc", or "NT") to OmniSport 8-char "MM:SS.cc". */
export function toOmnisportTime(t?: string): string {
  if (!t || t === 'NT') return '00:00.00'
  const parts = t.trim().split(':')
  let mins = 0
  let secPart = '00.00'
  if (parts.length === 3) {
    mins = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10)
    secPart = parts[2]
  } else if (parts.length === 2) {
    mins = parseInt(parts[0], 10)
    secPart = parts[1]
  } else {
    secPart = parts[0]
  }
  const [sStr = '0', cStr = '0'] = secPart.split('.')
  const secs = parseInt(sStr, 10) || 0
  const cs = parseInt(cStr.padEnd(2, '0').slice(0, 2), 10) || 0
  if (isNaN(mins)) mins = 0
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/** Normalize OmniSport time ("00:31.25", "  31.25", " 1:05.42") to HH:MM:SS.cc (or '' if blank/zero). */
export function fromOmnisportTime(raw: string): string {
  const s = raw.trim()
  if (!s || /^0*:?0*\.0*$/.test(s)) return ''
  if (s.includes(':')) {
    const parts = s.split(':')
    if (parts.length === 2) {
      const m = parts[0].padStart(2, '0')
      const sec = parts[1].includes('.') ? parts[1].padStart(5, '0') : `${parts[1].padStart(2, '0')}.00`
      return `00:${m}:${sec}`
    }
    return s
  }
  const [secStr = '0', csStr = '00'] = s.split('.')
  return `00:00:${secStr.padStart(2, '0')}.${csStr.padEnd(2, '0').slice(0, 2)}`
}

function padField(text: string, width: number, uppercase: boolean): string {
  const clean = (uppercase ? text.toUpperCase() : text).replace(/[\r\n\x00-\x1f]/g, ' ')
  return clean.length >= width ? clean.slice(0, width) : clean.padEnd(width, ' ')
}

/** Format milliseconds to OmniSport 8-char "MM:SS.cc" (defaults to "00:00.00"). */
export function msToOmnisportTime(ms?: number): string {
  if (!ms || ms <= 0) return '00:00.00'
  const totalCs = Math.floor(ms / 10)
  const cs = totalCs % 100
  const totalSecs = Math.floor(totalCs / 100)
  const secs = totalSecs % 60
  const mins = Math.min(99, Math.floor(totalSecs / 60))
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/** Build command 206 event-schedule upload payloads (batches of up to 50 events, 30 chars each). */
export function buildScheduleBatches(events: ScheduleEvent[]): string[] {
  const batches: string[] = []
  let startIdx = 1
  for (let i = 0; i < events.length; i += SCHEDULE_BATCH_SIZE) {
    const slice = events.slice(i, i + SCHEDULE_BATCH_SIZE)
    const recs = slice.map((ev) => {
      const { sub, char } = roundCodes(ev.round)
      const evNum = String(Math.max(0, Math.min(999, ev.eventNumber))).padStart(3, '0')
      const dist = String(Math.max(0, Math.min(9999, totalEventDistance(ev.distance, ev.relayCount)))).padStart(4, '0')
      const gen = genderCode(ev.gender)
      const age = '03    ' // Open (6 chars)
      const stroke = strokeCode(ev.relayCount)
      const recTime = msToOmnisportTime(ev.recordTimeMs)
      return `${evNum}${sub}${char}${dist}${gen}${age}${stroke}00${recTime}0`
    }).join('')
    batches.push(
      `${String(startIdx).padStart(3, '0')}${String(slice.length).padStart(3, '0')}${recs}`,
    )
    startIdx += slice.length
  }
  return batches
}

/**
 * Build command 004 heat start-list payload (fixed-width header + 10 positional lane slots).
 * OmniSport 2000 assigns swimmers strictly by slot index (slot 0 = console lane 1, etc.) and ignores
 * slots past its configured lane count, so `firstLane` must be the console's physical first lane (1 or 0),
 * NOT `session.lanemin`. Empty outer lanes (e.g. lanes 1 and 8 when seeded 2..7) simply emit empty 36-char slots.
 */
export function buildHeatStartList(
  heat: ActiveHeat,
  firstLane = 1,
  laneCount = 10,
  uppercase = false,
): string {
  const { sub, char } = roundCodes(heat.round)
  const totalDist = totalEventDistance(heat.distance, heat.relayCount)
  const title1 = padField(heat.swimstyleName || `Event ${heat.eventNumber}`, 30, uppercase)
  const title2 = padField(`${totalDist}m`, 30, uppercase)
  const title3 = padField(`${heat.gender}, ${totalDist}m, ${heat.swimstyleName || ''}`, 30, uppercase)
  const evNum = String(Math.max(0, Math.min(999, heat.eventNumber))).padStart(3, '0')
  const htNum = String(Math.max(0, Math.min(99, heat.heatNumber))).padStart(2, '0')
  const heatLabel = padField(`Heat ${heat.heatNumber}`, 20, uppercase)
  const roundField = `${char}    `
  const reserved = ' '.repeat(4 * 23)

  let out = `0100009${String.fromCharCode(STX)}${title1}${title2}${title3}${evNum}${sub}${htNum}${heatLabel}${roundField}${reserved}`

  for (let slot = 0; slot < 10; slot++) {
    const lane = slot < laneCount ? firstLane + slot : -1
    const entry = lane >= 0 ? heat.entries.find((e) => e.lane === lane) : undefined
    if (entry) {
      const fullName = entry.firstName ? `${entry.lastName}, ${entry.firstName}` : entry.lastName
      const nameField = padField(fullName, 15, uppercase)
      const codeField = padField(entry.clubCode || entry.clubName || '', 5, uppercase)
      const laneField = `${String(lane).padStart(2, ' ')}   `
      const seedField = `${toOmnisportTime(entry.entryTime)}   `
      out += nameField + codeField + laneField + seedField
    } else if (lane < 0) {
      out += ' '.repeat(34)
    } else {
      out += ' '.repeat(20) + String(lane).padStart(2, ' ') + ' '.repeat(14)
    }
  }
  return out
}

// ── Inbound payload parsers ──────────────────────────────────────────────────

/** Parse cmd 170 meet filename list (`MMddyyHHmm` entries, filtering out "CURRFILE"). */
export function parseMeetFiles(payload: string): OmnisportMeetFile[] {
  const count = parseInt(payload.slice(0, 2), 10)
  if (!Number.isFinite(count) || count <= 0) return []
  const files: OmnisportMeetFile[] = []
  for (let i = 0; i < count; i++) {
    const raw = payload.slice(2 + i * 10, 2 + (i + 1) * 10)
    if (raw.length < 10) break
    if (raw.trim() === 'CURRFILE') continue
    const mm = raw.slice(0, 2)
    const dd = raw.slice(2, 4)
    const yy = parseInt(raw.slice(4, 6), 10)
    const hh = raw.slice(6, 8)
    const mi = raw.slice(8, 10)
    const label = Number.isFinite(yy) ? `${2000 + yy}-${mm}-${dd} - ${hh}:${mi}` : raw.trim()
    files.push({ raw, label })
  }
  return files
}

/** Parse cmd 171 active heat / start-list request. */
export function parseHeatRequest(payload: string): { eventNumber: number; heatNumber: number; wantsStartList: boolean } | null {
  if (payload.length < 8) return null
  const eventNumber = parseInt(payload.slice(0, 3), 10)
  const heatNumber = parseInt(payload.slice(4, 6), 10)
  if (!Number.isFinite(eventNumber) || !Number.isFinite(heatNumber)) return null
  return {
    eventNumber,
    heatNumber,
    wantsStartList: payload[7] === '1',
  }
}

export interface ParsedResultHeader {
  lastCmd: number
  raceNumber: string
  eventKey: string
}

export function parseResultHeader(payload: string): ParsedResultHeader | null {
  if (payload.length < 24) return null
  const lastCmd = parseInt(payload.slice(0, 3), 10)
  if (!Number.isFinite(lastCmd)) return null
  return {
    lastCmd,
    raceNumber: payload.slice(13, 17),
    eventKey: payload.slice(17, 24),
  }
}

/** Parse cmds 101..166 (primary touchpad / split times + DQ flag). */
export function parsePrimaryResults(
  cmd: number,
  payload: string,
  firstLane = 1,
): { header: ParsedResultHeader; splitIndex: number; lanes: Array<{ lane: number; time: string; dq: boolean }> } | null {
  const header = parseResultHeader(payload)
  if (!header) return null
  const laneCount = Math.floor((payload.length - 24) / 10)
  const lanes: Array<{ lane: number; time: string; dq: boolean }> = []
  for (let i = 0; i < laneCount; i++) {
    const base = 24 + i * 10
    const time = fromOmnisportTime(payload.slice(base, base + 8))
    const dq = payload[base + 9] === 'D'
    if (time || dq) lanes.push({ lane: firstLane + i, time, dq })
  }
  return { header, splitIndex: cmd - 100, lanes }
}

/** Parse cmds 167..169 (backup button times B1..B3). */
export function parseBackupResults(
  cmd: number,
  payload: string,
  firstLane = 1,
): { header: ParsedResultHeader; buttonIndex: number; lanes: Array<{ lane: number; time: string }> } | null {
  const header = parseResultHeader(payload)
  if (!header) return null
  const laneCount = Math.floor((payload.length - 24) / 9)
  const lanes: Array<{ lane: number; time: string }> = []
  for (let i = 0; i < laneCount; i++) {
    const base = 24 + i * 9
    const time = fromOmnisportTime(payload.slice(base, base + 8))
    if (time) lanes.push({ lane: firstLane + i, time })
  }
  return { header, buttonIndex: cmd - 166, lanes }
}

/** Parse cmds 181..184 (reaction / relay takeover times, legs 1..4). */
export function parseReactionResults(
  cmd: number,
  payload: string,
  firstLane = 1,
): { header: ParsedResultHeader; legIndex: number; lanes: Array<{ lane: number; reactionSecs: number }> } | null {
  const header = parseResultHeader(payload)
  if (!header) return null
  const laneCount = Math.floor((payload.length - 24) / 12)
  const lanes: Array<{ lane: number; reactionSecs: number }> = []
  for (let i = 0; i < laneCount; i++) {
    const base = 24 + i * 12
    const sign = payload[base + 2]
    const digits = payload.slice(base + 7, base + 11).trim()
    if (!digits) continue
    const val = parseFloat(`${sign === '-' ? '-' : ''}${digits}`)
    if (Number.isFinite(val)) lanes.push({ lane: firstLane + i, reactionSecs: val })
  }
  return { header, legIndex: cmd - 180, lanes }
}

// ── OmnisportBridge (UDP) ────────────────────────────────────────────────────

interface PendingResultPull {
  heatId: number
  eventDistance: number
  eventKey: string
  stage: 'primary' | 'backup' | 'reaction'
  /** lane -> splitIndex -> HH:MM:SS.cc */
  splitsByLane: Map<number, Map<number, string>>
  dqLanes: Set<number>
  backupsByLane: Map<number, [string, string, string]>
  reactionByLane: Map<number, number>
  /** True for background auto-poll pulls (suppresses results-not-found UI alerts). */
  silent?: boolean
  timer: ReturnType<typeof setTimeout>
}

export interface OmnisportStatus {
  connected: boolean
  active: boolean
  version: string
  transport: 'serial' | 'udp'
  meetFiles: Array<{ raw: string; label: string }>
  meetFile: string
  autoPoll: boolean
  session: TimingSession | null
}

export class OmnisportBridge {
  private webContents: WebContents | null
  private transport: OmnisportTransport | null = null
  private config: {
    transport: 'serial' | 'udp'
    serialPath: string
    baudRate: number
    host: string
    port: number
    listenPort: number
    meetFile: string
    uppercase: boolean
    firstLane: number
    timeoutMs: number
    autoPoll: boolean
    pollIntervalMs: number
  } | null = null
  private activeHeat: ActiveHeat | null = null
  private schedule: ScheduleEvent[] = []
  private connected = false
  private active = false
  private version = ''
  private meetFiles: Array<{ raw: string; label: string }> = []
  private session: TimingSession | null = null
  private resultHandler: TimingResultHandler | null = null
  private firstStatusSeen = false
  private pendingPull: PendingResultPull | null = null
  private uploadAckResolve: ((status: string) => void) | null = null
  private uploadingSchedule = false
  private polledHeatIds = new Set<number>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private connectProbeTimer: ReturnType<typeof setInterval> | null = null
  private lastActivityEmitAt = 0

  constructor(webContents: WebContents | null) {
    this.webContents = webContents
  }

  setResultHandler(handler: TimingResultHandler | null): void {
    this.resultHandler = handler
  }

  setSession(session: TimingSession | null): void {
    this.session = session
  }

  getStatus(): OmnisportStatus {
    return {
      connected: this.connected,
      active: this.active,
      version: this.version,
      transport: this.config?.transport ?? 'serial',
      meetFiles: this.meetFiles,
      meetFile: this.config?.meetFile ?? '',
      autoPoll: this.config?.autoPoll ?? false,
      session: this.session,
    }
  }

  /** Parse "host" or "host:port" into { host, port }. */
  static parseHostSpec(spec: string, defaultPort = OMNISPORT_DEFAULT_PORT): { host: string; port: number } {
    const trimmed = spec.trim()
    const m = trimmed.match(/^([^:]+):(\d+)$/)
    if (m) return { host: m[1], port: parseInt(m[2], 10) }
    return { host: trimmed || '127.0.0.1', port: defaultPort }
  }

  async configure(opts: OmnisportConfig): Promise<{ ok: boolean; listenPort: number; error?: string }> {
    this.stop()
    const transportKind: 'serial' | 'udp' = opts.transport ?? (opts.serialPath ? 'serial' : 'udp')
    const port = opts.port ?? OMNISPORT_DEFAULT_PORT
    const listenPort = opts.listenPort ?? OMNISPORT_DEFAULT_PORT
    const meetFile = opts.meetFile && opts.meetFile.trim() ? opts.meetFile.padEnd(10, ' ').slice(0, 10) : CURRFILE
    this.config = {
      transport: transportKind,
      serialPath: opts.serialPath ?? '',
      baudRate: opts.baudRate ?? OMNISPORT_DEFAULT_BAUD,
      host: opts.host ?? '127.0.0.1',
      port,
      listenPort,
      meetFile,
      uppercase: opts.uppercase ?? false,
      firstLane: opts.firstLane ?? 1,
      timeoutMs: opts.timeoutMs ?? REQUEST_TIMEOUT_MS,
      autoPoll: opts.autoPoll ?? false,
      pollIntervalMs: opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    }
    this.connected = false
    this.active = true
    this.firstStatusSeen = false

    const onPacket = (raw: Buffer) => {
      const frame = decodeFrame(raw)
      if (!frame) return
      this.handleFrame(frame)
    }

    let boundPort = 0
    if (opts.customTransport) {
      this.transport = opts.customTransport(onPacket)
    } else if (transportKind === 'serial') {
      if (!this.config.serialPath.trim()) {
        return { ok: false, listenPort: 0, error: 'Port série requis (ex. COM3)' }
      }
      const { SerialPort } = await import('serialport')
      const sp = new SerialPort({
        path: this.config.serialPath.trim(),
        baudRate: this.config.baudRate,
        dataBits: 8,
        parity: 'even',
        stopBits: 2,
        autoOpen: false,
      })
      const framer = new OmnisportStreamFramer(onPacket)
      sp.on('data', (chunk: Buffer) => framer.push(chunk))
      sp.on('error', (err: Error) => console.error('[Omnisport] Serial error:', err.message))

      await new Promise<void>((resolve, reject) => {
        sp.open((err: Error | null) => (err ? reject(err) : resolve()))
      })
      await new Promise<void>((resolve) => {
        sp.set({ dtr: true, rts: true }, () => resolve())
      })

      const baudRate = this.config.baudRate
      let writeChain = Promise.resolve()
      this.transport = {
        send: (frame: Buffer) => {
          writeChain = writeChain.then(
            () =>
              new Promise<void>((resolve) => {
                if (!sp.isOpen) return resolve()
                sp.write(frame, (err) => {
                  if (err) {
                    console.error('[Omnisport] Serial write error:', err.message)
                    return resolve()
                  }
                  const txMs = Math.ceil((frame.length * 12_000) / baudRate) + 25
                  setTimeout(resolve, txMs)
                })
              }),
          )
        },
        close: () => {
          framer.reset()
          if (sp.isOpen) sp.close()
        },
      }
    } else {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      sock.on('message', (msg) => onPacket(msg))
      sock.on('error', (err) => console.error('[Omnisport] UDP socket error:', err.message))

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
        sock.bind(listenPort)
      })

      boundPort = sock.address().port
      this.config.listenPort = boundPort
      const targetHost = this.config.host
      const targetPort = this.config.port

      this.transport = {
        send: (frame: Buffer) => {
          sock.send(frame, targetPort, targetHost, (err) => {
            if (err) console.error('[Omnisport] UDP send error:', err.message)
          })
        },
        close: () => {
          try { sock.close() } catch { /* already closed */ }
        },
      }
    }

    // Send initial cmd 200 (status query), retry every 3s until connected
    this.send('0', 200)
    this.connectProbeTimer = setInterval(() => {
      if (!this.connected) this.send('0', 200)
    }, 3000)

    return { ok: true, listenPort: boundPort }
  }

  setMeetFile(meetFile: string): void {
    if (!this.config) return
    this.config.meetFile = meetFile && meetFile.trim() ? meetFile.padEnd(10, ' ').slice(0, 10) : CURRFILE
  }

  /** Update the console's physical first lane (1 or 0) without reconnecting. Never tie to session.lanemin. */
  setFirstLane(firstLane: number): void {
    if (!this.config) return
    this.config.firstLane = Number.isInteger(firstLane) && firstLane >= 0 ? firstLane : 1
  }

  /** Enable or disable conservative background cmd 202 polling for the active heat. */
  setAutoPoll(enabled: boolean): void {
    if (!this.config) return
    this.config.autoPoll = enabled
    if (enabled && this.connected) {
      this.startPollTimer()
    } else {
      this.stopPollTimer()
    }
  }

  setSchedule(events: ScheduleEvent[]): void {
    this.schedule = events
  }

  setActiveHeat(heat: ActiveHeat): void {
    this.activeHeat = heat
    if (this.transport && this.config) {
      const payload = buildHeatStartList(heat, this.config.firstLane, 10, this.config.uppercase)
      this.send('0', 4, payload)
    }
  }

  /** Upload full event schedule via cmd 206 batches (waits for cmd 900 ACK per batch). */
  async uploadSchedule(events?: ScheduleEvent[]): Promise<{ ok: boolean; error?: string }> {
    if (events) this.schedule = events
    if (!this.transport || !this.config) return { ok: false, error: 'NOT CONNECTED' }
    const batches = buildScheduleBatches(this.schedule)
    this.uploadingSchedule = true
    try {
      for (const batch of batches) {
        const status = await this.sendAndWaitAck('1', 206, batch)
        if (status !== '00') {
          return {
            ok: false,
            error: status === 'TIMEOUT' ? 'TIMEOUT' : status === 'ABORT' ? 'ABORT' : 'BUSY',
          }
        }
      }
      return { ok: true }
    } finally {
      this.uploadingSchedule = false
    }
  }

  refreshMeetFiles(): void {
    this.send('0', 207)
  }

  /** Pull primary times/splits (202), backup buttons (204), and reaction times (209) for a heat. */
  askResults(eventId: number, heatId: number, opts?: { silent?: boolean }): void {
    if (!this.transport || !this.config) return
    const heat = this.findHeatById(eventId, heatId)
    if (!heat) {
      if (!opts?.silent) {
        this.webContents?.send('omnisport:results-not-found', { heatId, reason: 'HEAT NOT FOUND' })
      }
      return
    }
    this.cancelPendingPull()
    const eventKey = buildEventKey(heat.eventNumber, heat.round, heat.heatNumber)
    const pull: PendingResultPull = {
      heatId: heat.heatId,
      eventDistance: totalEventDistance(heat.distance, heat.relayCount),
      eventKey,
      stage: 'primary',
      splitsByLane: new Map(),
      dqLanes: new Set(),
      backupsByLane: new Map(),
      reactionByLane: new Map(),
      silent: opts?.silent,
      timer: setTimeout(() => this.onPullTimeout(), this.config.timeoutMs),
    }
    this.pendingPull = pull
    this.send('0', 202, `${this.config.meetFile}${eventKey}`)
  }

  // ── Internal helpers ────────────────────────────────────────────────────────

  private emitActivity(direction: 'tx' | 'rx'): void {
    const now = Date.now()
    if (now - this.lastActivityEmitAt < 120) return
    this.lastActivityEmitAt = now
    this.webContents?.send('omnisport:activity', { direction })
  }

  private send(dir: '0' | '1', cmd: number, payload = ''): void {
    if (!this.transport || !this.config) return
    const frame = encodeFrame(dir, cmd, payload)
    this.transport.send(frame)
    if (cmd !== 902 && cmd !== 900 && !(cmd === 200 && !this.connected)) {
      this.emitActivity('tx')
    }
  }

  private sendAndWaitAck(dir: '0' | '1', cmd: number, payload: string): Promise<string> {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        if (this.uploadAckResolve) {
          this.uploadAckResolve = null
          resolve('TIMEOUT')
        }
      }, this.config?.timeoutMs ?? REQUEST_TIMEOUT_MS)

      this.uploadAckResolve = (status: string) => {
        clearTimeout(timeout)
        this.uploadAckResolve = null
        resolve(status)
      }
      this.send(dir, cmd, payload)
    })
  }

  private findHeatById(eventId: number, heatId: number): ActiveHeat | null {
    if (this.activeHeat && this.activeHeat.heatId === heatId) return this.activeHeat
    const ev = this.schedule.find((e) => e.eventId === eventId)
    const h = ev?.heats.find((x) => x.heatId === heatId)
    if (!ev || !h) return null
    return {
      eventId: ev.eventId,
      eventNumber: ev.eventNumber,
      heatId: h.heatId,
      heatNumber: h.heatNumber,
      gender: ev.gender,
      distance: ev.distance,
      round: ev.round,
      daytime: ev.daytime,
      swimstyleName: ev.swimstyleName,
      swimstyleId: ev.swimstyleId,
      swimstyleCode: ev.swimstyleCode,
      relayCount: ev.relayCount,
      entries: h.entries,
    }
  }

  private findHeatByNumbers(eventNumber: number, heatNumber: number): ActiveHeat | null {
    if (this.activeHeat && this.activeHeat.eventNumber === eventNumber && this.activeHeat.heatNumber === heatNumber) {
      return this.activeHeat
    }
    const ev = this.schedule.find((e) => e.eventNumber === eventNumber)
    const h = ev?.heats.find((x) => x.heatNumber === heatNumber)
    if (!ev || !h) return null
    return {
      eventId: ev.eventId,
      eventNumber: ev.eventNumber,
      heatId: h.heatId,
      heatNumber: h.heatNumber,
      gender: ev.gender,
      distance: ev.distance,
      round: ev.round,
      daytime: ev.daytime,
      swimstyleName: ev.swimstyleName,
      swimstyleId: ev.swimstyleId,
      swimstyleCode: ev.swimstyleCode,
      relayCount: ev.relayCount,
      entries: h.entries,
    }
  }

  private cancelPendingPull(): void {
    if (this.pendingPull) {
      clearTimeout(this.pendingPull.timer)
      this.pendingPull = null
    }
  }

  private startPollTimer(): void {
    this.stopPollTimer()
    if (!this.config?.autoPoll) return
    this.pollTimer = setInterval(() => this.pollActiveHeat(), this.config.pollIntervalMs)
  }

  private stopPollTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  private pollActiveHeat(): void {
    if (!this.connected || !this.config?.autoPoll) return
    if (this.pendingPull || this.uploadingSchedule || this.uploadAckResolve) return
    const heat = this.activeHeat
    if (!heat || this.polledHeatIds.has(heat.heatId)) return
    this.askResults(heat.eventId, heat.heatId, { silent: true })
  }

  private onPullTimeout(): void {
    const pull = this.pendingPull
    if (!pull) return
    this.pendingPull = null
    // If we already got primary times before backup/reaction timed out, still deliver what we have
    if (pull.stage !== 'primary' && (pull.splitsByLane.size > 0 || pull.dqLanes.size > 0)) {
      this.emitAggregatedResult(pull)
    } else if (!pull.silent) {
      this.webContents?.send('omnisport:results-not-found', { heatId: pull.heatId, reason: 'TIMEOUT' })
    }
  }

  private emitAggregatedResult(pull: PendingResultPull): void {
    this.polledHeatIds.add(pull.heatId)
    const allLanes = new Set<number>([
      ...pull.splitsByLane.keys(),
      ...pull.dqLanes.keys(),
      ...pull.backupsByLane.keys(),
      ...pull.reactionByLane.keys(),
    ])
    const results: QuantumResult['results'] = []
    for (const lane of [...allLanes].sort((a, b) => a - b)) {
      const splitMap = pull.splitsByLane.get(lane) ?? new Map<number, string>()
      const orderedSplits = [...splitMap.entries()].sort((a, b) => a[0] - b[0])
      const finalSplit = orderedSplits.length > 0 ? orderedSplits[orderedSplits.length - 1] : undefined
      const swimtime = finalSplit ? finalSplit[1] : ''
      // Compute split distances proportionally if multiple splits exist (e.g. 2 splits on 100m -> 50m, 100m)
      const totalSplits = orderedSplits.length
      const splits: Array<{ distance: number; swimtime: string }> = []
      if (totalSplits > 1 && pull.eventDistance > 0) {
        const step = Math.round(pull.eventDistance / totalSplits)
        for (let i = 0; i < totalSplits - 1; i++) {
          splits.push({ distance: step * (i + 1), swimtime: orderedSplits[i][1] })
        }
      }
      const backuptimes: [string, string, string] = pull.backupsByLane.get(lane) ?? ['', '', '']
      const reactiontime = pull.reactionByLane.has(lane) ? pull.reactionByLane.get(lane)! : null
      const status = pull.dqLanes.has(lane) ? 'DSQ' : ''
      results.push({ lane, swimtime, reactiontime, backuptimes, status, splits })
    }
    const payload = { heatId: pull.heatId, results } satisfies QuantumResult
    if (this.resultHandler && payload.heatId) {
      void Promise.resolve(this.resultHandler(payload))
        .then((outcome) => {
          this.webContents?.send('omnisport:result', {
            ...payload,
            persisted: outcome.applied,
            changed: outcome.changed,
          })
        })
        .catch((e) => {
          console.error('[OmniSport] failed to persist timing results:', e)
          this.webContents?.send('omnisport:result', payload)
        })
      return
    }
    this.webContents?.send('omnisport:result', payload)
  }

  private handleFrame(frame: OmnisportFrame): void {
    // Any inbound frame with dir != '0' must be ACKed with 090000
    if (frame.dir !== '0') {
      this.send('0', 900, '00')
    }

    const { cmd, payload } = frame
    const firstLane = this.config?.firstLane ?? 1

    if (cmd !== 901 && cmd !== 900) {
      this.emitActivity('rx')
    }

    if (cmd === 901) {
      this.send('0', 902)
      return
    }

    if (cmd === 100) {
      const title = payload.slice(3, 43).trim() || 'OmniSport 2000'
      this.connected = true
      this.version = title
      if (this.connectProbeTimer) {
        clearInterval(this.connectProbeTimer)
        this.connectProbeTimer = null
      }
      this.webContents?.send('omnisport:connected', title)
      if (!this.firstStatusSeen) {
        this.firstStatusSeen = true
        this.send('0', 207)
      }
      if (this.config?.autoPoll) {
        this.startPollTimer()
      }
      return
    }

    if (cmd === 170) {
      const files = parseMeetFiles(payload)
      this.meetFiles = files
      this.webContents?.send('omnisport:meet-files', files)
      return
    }

    if (cmd === 171) {
      const req = parseHeatRequest(payload)
      if (!req) return
      const heat = this.findHeatByNumbers(req.eventNumber, req.heatNumber)
      if (heat) {
        this.activeHeat = heat
        this.webContents?.send('omnisport:heat-status', {
          eventId: String(heat.eventId),
          heatId: String(heat.heatId),
          status: req.wantsStartList ? 'READY' : 'ACTIVE',
        })
        if (req.wantsStartList && this.config) {
          const startList = buildHeatStartList(heat, this.config.firstLane, 10, this.config.uppercase)
          this.send('0', 4, startList)
        }
      }
      return
    }

    if (cmd === 900) {
      const code = payload.slice(0, 2)
      if (this.uploadAckResolve) {
        this.uploadAckResolve(code)
        return
      }
      if (this.pendingPull && (code === '04' || code === '05')) {
        const pull = this.pendingPull
        this.cancelPendingPull()
        if (pull.stage !== 'primary' && (pull.splitsByLane.size > 0 || pull.dqLanes.size > 0)) {
          this.emitAggregatedResult(pull)
        } else if (!pull.silent) {
          const reason = code === '04' ? 'MEET FILE NOT FOUND' : 'HEAT NOT FOUND'
          this.webContents?.send('omnisport:results-not-found', { heatId: pull.heatId, reason })
        }
      }
      return
    }

    const pull = this.pendingPull
    if (!pull || !this.config) return

    // Primary times & splits (101..166)
    if (cmd >= 101 && cmd <= 166 && pull.stage === 'primary') {
      const parsed = parsePrimaryResults(cmd, payload, firstLane)
      if (!parsed || parsed.header.eventKey !== pull.eventKey) return
      for (const l of parsed.lanes) {
        if (l.time) {
          if (!pull.splitsByLane.has(l.lane)) pull.splitsByLane.set(l.lane, new Map())
          pull.splitsByLane.get(l.lane)!.set(parsed.splitIndex, l.time)
        }
        if (l.dq) pull.dqLanes.add(l.lane)
      }
      if (parsed.header.lastCmd === cmd) {
        // Advance to backup buttons (204)
        clearTimeout(pull.timer)
        pull.stage = 'backup'
        pull.timer = setTimeout(() => this.onPullTimeout(), this.config.timeoutMs)
        this.send('0', 204, `${this.config.meetFile}${pull.eventKey}`)
      }
      return
    }

    // Backup button times (167..169)
    if (cmd >= 167 && cmd <= 169 && pull.stage === 'backup') {
      const parsed = parseBackupResults(cmd, payload, firstLane)
      if (!parsed || parsed.header.eventKey !== pull.eventKey) return
      const idx = parsed.buttonIndex - 1
      if (idx >= 0 && idx < 3) {
        for (const l of parsed.lanes) {
          const arr = pull.backupsByLane.get(l.lane) ?? ['', '', '']
          arr[idx] = l.time
          pull.backupsByLane.set(l.lane, arr)
        }
      }
      if (parsed.header.lastCmd === cmd) {
        // Advance to reaction / relay takeover times (209)
        clearTimeout(pull.timer)
        pull.stage = 'reaction'
        pull.timer = setTimeout(() => this.onPullTimeout(), this.config.timeoutMs)
        this.send('0', 209, `${this.config.meetFile}${pull.eventKey}`)
      }
      return
    }

    // Reaction / relay takeover times (181..184)
    if (cmd >= 181 && cmd <= 184 && pull.stage === 'reaction') {
      const parsed = parseReactionResults(cmd, payload, firstLane)
      if (!parsed || parsed.header.eventKey !== pull.eventKey) return
      if (parsed.legIndex === 1) {
        for (const l of parsed.lanes) {
          pull.reactionByLane.set(l.lane, l.reactionSecs)
        }
      }
      if (parsed.header.lastCmd === cmd) {
        this.cancelPendingPull()
        this.emitAggregatedResult(pull)
      }
    }
  }

  stop(): void {
    this.stopPollTimer()
    this.polledHeatIds.clear()
    this.uploadingSchedule = false
    this.cancelPendingPull()
    if (this.connectProbeTimer) {
      clearInterval(this.connectProbeTimer)
      this.connectProbeTimer = null
    }
    if (this.uploadAckResolve) {
      this.uploadAckResolve('ABORT')
      this.uploadAckResolve = null
    }
    if (this.transport) {
      try { this.transport.close() } catch { /* already closed */ }
      this.transport = null
    }
    this.connected = false
    this.active = false
    this.version = ''
    this.meetFiles = []
    this.session = null
  }

  destroy(): void {
    this.stop()
    this.webContents = null
  }
}
