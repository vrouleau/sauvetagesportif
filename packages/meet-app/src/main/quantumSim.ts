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
 * Swiss Timing Quantum AQ simulator engine supporting both:
 *  - DH Splash (File): `splash_send.txt` / `splash_receive.txt` (Windows-1252)
 *  - DH Splash TCP:    TCP server (`:2608`, SOH 0x01 + UTF-8 XML + EOT 0x04)
 *                      + UDP KEEPALIVE responder (`:2606` -> `:2607`)
 *
 * Works with both SauvetageMeet (`src/main/quantum.ts`) and real Splash Meet Manager.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import net from 'node:net'
import dgram from 'node:dgram'
import os from 'node:os'
// Standalone protocol constants & codecs (avoids importing electron/db via quantum.ts
// so `node scripts/quantum-sim-ui.ts` runs directly without Vite/Electron bundling).
export const QUANTUM_DEFAULT_TCP_PORT = 2608
export const QUANTUM_DEFAULT_UDP_SEND_PORT = 2606
export const QUANTUM_DEFAULT_UDP_LISTEN_PORT = 2607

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

/** Auto-detects UTF-8 (strict) vs Windows-1252 so accented names never show as "Ã©". */
function decodeTextAuto(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return decodeCp1252(bytes)
  }
}

const QUANTUM_FRAME_START = 0x01
const QUANTUM_FRAME_END = 0x04

function encodeQuantumTcpFrame(xml: string): Buffer {
  const body = Buffer.from(xml.trim(), 'utf8')
  const frame = Buffer.allocUnsafe(body.length + 2)
  frame[0] = QUANTUM_FRAME_START
  body.copy(frame, 1)
  frame[body.length + 1] = QUANTUM_FRAME_END
  return frame
}

class QuantumFrameDecoder {
  private chunks: number[] = []
  private inFrame = false

  push(data: Buffer): string[] {
    const messages: string[] = []
    for (let i = 0; i < data.length; i++) {
      const b = data[i]
      if (b === QUANTUM_FRAME_START) {
        this.chunks = []
        this.inFrame = true
      } else if (b === QUANTUM_FRAME_END) {
        if (this.inFrame && this.chunks.length > 0) {
          messages.push(Buffer.from(this.chunks).toString('utf8'))
        }
        this.chunks = []
        this.inFrame = false
      } else if (this.inFrame) {
        this.chunks.push(b)
      }
    }
    return messages
  }

  reset(): void {
    this.chunks = []
    this.inFrame = false
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export type QSimHeatStatus = 'W' | 'R' | 'S' | 'O' // Waiting | Ready | Started | Official

export interface QSimEntry {
  lane: number
  athleteId: number
  firstName: string
  lastName: string
  clubCode: string
  nation: string
  gender?: string
  birthdate?: string
  entryTimeSecs: number | null
  relayMembers?: Array<{ position: number; firstName: string; lastName: string; nation: string }>
}

export interface QSimHeat {
  heatId: number
  heatNumber: number
  heatName: string
  order: number
  status: QSimHeatStatus
  entries: QSimEntry[]
}

export interface QSimEvent {
  eventId: number
  eventNumber: number
  gender: string // M | F | X
  distance: number
  relayCount: number
  round: string // PRE | FIN | TIM | SEM
  order: number
  daytime: string
  swimstyleCode: string
  swimstyleName: string
  swimstyleId: number
  heats: QSimHeat[]
}

export interface QSimRecord {
  gender: string
  distance: number
  relayCount: number
  stroke: string
  code: string
  swimtime: string
  swimtimeSecs: number
}

export interface QSimSplit {
  distance: number
  swimtime: string // HH:MM:SS.cc
  secs: number
}

export interface QSimLaneResult {
  lane: number
  status: '' | 'DNS' | 'DNF' | 'DSQ'
  swimtime: string // HH:MM:SS.cc or ''
  swimtimeSecs: number | null
  reactionSecs: number | null
  backuptimes: [string, string, string] // HH:MM:SS.cc or ''
  backupSecs: [number | null, number | null, number | null]
  splits: QSimSplit[]
  latePad: boolean
}

export interface QSimHeatResults {
  heatId: number
  eventId: number
  order: number
  results: Record<number, QSimLaneResult>
  timedAt: string
}

export interface QSimGenConfig {
  dnsRate: number          // 0..1 (default 0.05)
  dsqRate: number          // 0..1 (default 0.03)
  latePadRate: number      // 0..1 (default 0.06)
  buttonCount: 0 | 1 | 2 | 3 // backup buttons pressed per lane (default 3)
  includeReaction: boolean // generate start reaction times (default true)
  paceVariancePct: number  // % spread around seed time (default 4)
  buttonJitterSecs: number // +/- seconds manual button variance (default 0.14)
}

export interface QuantumSimOptions {
  enableFile?: boolean
  folder?: string
  enableTcp?: boolean
  tcpHost?: string
  tcpPort?: number
  udpListenPort?: number
  udpReplyPort?: number
  poolLength?: 25 | 50
  laneCount?: number
  version?: string
  name?: string
  role?: string
  genConfig?: Partial<QSimGenConfig>
  onLog?: (direction: 'TX' | 'RX' | 'SYS', msg: string) => void
  onChange?: () => void
}

// ── Time & XML Helpers ────────────────────────────────────────────────────────

export function parseTimeToSecs(raw?: string | null): number | null {
  if (!raw) return null
  const s = raw.trim().toUpperCase()
  if (!s || s === 'NT' || s === '00:00:00.00' || s === '0:00.00') return null
  const parts = s.split(':')
  let secs = 0
  if (parts.length === 3) {
    secs = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2])
  } else if (parts.length === 2) {
    secs = parseInt(parts[0], 10) * 60 + parseFloat(parts[1])
  } else {
    secs = parseFloat(s)
  }
  return Number.isFinite(secs) && secs > 0 ? secs : null
}

/** Formats seconds to Quantum's `HH:MM:SS.cc` format. */
export function formatQuantumTime(totalSecs: number): string {
  const clamped = Math.max(0, totalSecs)
  const cs = Math.round(clamped * 100)
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

/** Formats seconds to compact display `MM:SS.cc` or `SS.cc`. */
export function formatDisplayTime(totalSecs: number | null | undefined): string {
  if (totalSecs == null || !Number.isFinite(totalSecs)) return ''
  const clamped = Math.max(0, totalSecs)
  const cs = Math.round(clamped * 100)
  const m = Math.floor(cs / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  if (m > 0) return `${m}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
  return `${s}.${String(c).padStart(2, '0')}`
}

/** Formats reaction time in LENEX/Quantum signed hundredths (e.g. `+65`, `-3`). */
export function formatQuantumReaction(secs: number): string {
  const hundredths = Math.round(secs * 100)
  return hundredths >= 0 ? `+${hundredths}` : `${hundredths}`
}

function getAttr(attrs: string, key: string): string {
  const m = attrs.match(new RegExp(`\\b${key}="([^"]*)"`, 'i'))
  return m ? decodeXmlEntities(m[1]) : ''
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

function gaussianRand(): number {
  // Box-Muller transform for realistic timing variance
  let u = 0
  let v = 0
  while (u === 0) u = Math.random()
  while (v === 0) v = Math.random()
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v)
}

/**
 * Default realistic baseline time (seconds) for an event when no seed time is provided.
 * Derived from median official pool results in team-app backup `auto-2026-12-30-075650.db`
 * (6 Quebec/Canadian meets, 3,644 individual + 394 relay results).
 */
export function estimateBaselineSecs(distance: number, relayCount = 1, swimstyleCode = '', gender = 'M'): number {
  const d = Math.max(4, distance || 50)
  const rc = Math.max(1, relayCount || 1)
  const totalDist = d * rc
  const code = swimstyleCode.toUpperCase().trim()
  const genderFactor = gender === 'F' ? 1.10 : gender === 'X' ? 1.04 : 1.0

  // Relays (match exact codes first, before single-event substring checks)
  if (rc > 1) {
    if (code === 'RMED' || (code.includes('MED') && rc === 4)) return Math.round(123 * (gender === 'F' ? 1.15 : 1.0) * 100) / 100
    if (code === 'ROBS' || (code.includes('OBS') && rc === 4)) return Math.round(133 * (gender === 'F' ? 1.09 : 1.0) * 100) / 100
    if (code === 'RCAR' || ((code.includes('CAR') || code.includes('MAN')) && rc === 4)) return Math.round(102 * (gender === 'F' ? 1.18 : 1.0) * 100) / 100
    if (code === 'LT' || code.includes('LIN') || d <= 15) {
      // Line throw pairs (10m: med 26.3s, 12.5m: med 20.6s)
      const base = d <= 10 ? 25.5 : 19.2
      return Math.round(base * (gender === 'F' ? 1.19 : 1.0) * 100) / 100
    }
  }

  // Exact/category pool baselines (M median where n is large, overall median for youth/small n)
  // Youth / small-sample events show nearly identical M/F medians, so no extra factor for them.
  if (code === 'PT' || d <= 7) {
    // 4m precision throw (med 26.1s), 7m precision throw (med 37.6s)
    return d <= 5 ? 26.1 : 37.6
  }
  if (code === 'OBS' || code.includes('OBS')) {
    if (totalDist <= 50) return 44.8   // 50m OBS (11-12)
    if (totalDist <= 100) return 96.5  // 100m OBS (13-14)
    return Math.round(165 * genderFactor * 100) / 100 // 200m OBS (M 2:45, F 3:02)
  }
  if (code === 'CF') {
    if (totalDist <= 50) return 43.9   // 50m carry half-full + fins
    return Math.round(70.2 * (gender === 'F' ? 1.14 : 1.0) * 100) / 100 // 100m carry + fins (M 1:10, F 1:20)
  }
  if (code === 'TF' || code.includes('TOW')) {
    if (totalDist <= 50) return 46.1   // 50m tow half-full + fins
    return Math.round(71.0 * (gender === 'F' ? 1.13 : 1.0) * 100) / 100 // 100m tow + fins (M 1:11, F 1:20)
  }
  if (code === 'CAR' || code.includes('CAR') || code.includes('MAN')) {
    if (totalDist <= 50) return Math.round(43.8 * (gender === 'F' ? 1.17 : 1.0) * 100) / 100 // 50m carry (M 43.8, F 51.4)
    return Math.round(105 * genderFactor * 100) / 100 // 100m carry (no DB samples; extrapolated)
  }
  if (code === 'SUP' || code.includes('SUP')) {
    if (totalDist <= 100) return 117.6 // 100m Super Lifesaver (1:57.6)
    return Math.round(183 * (gender === 'F' ? 1.14 : 1.0) * 100) / 100 // 200m Super Lifesaver (M 3:03, F 3:28)
  }
  if (code === 'MED' || code.includes('MED')) {
    return Math.round(91.7 * (gender === 'F' ? 1.18 : 1.0) * 100) / 100 // 100m Rescue Medley (M 1:32, F 1:48)
  }

  // Fallback for unknown styles
  return Math.round((totalDist / 50) * 38 * genderFactor * 100) / 100
}

// ── XML Parsers (Quantum/Splash incoming) ─────────────────────────────────────

function parseEventsXmlBlock(xml: string): QSimEvent[] {
  const events: QSimEvent[] = []
  const eventRe = /<EVENT(\s[^>]*)>([\s\S]*?)<\/EVENT>/gi
  let em: RegExpExecArray | null
  let orderFallback = 1
  while ((em = eventRe.exec(xml)) !== null) {
    const ea = em[1]
    const body = em[2]
    const eventId = parseInt(getAttr(ea, 'eventid'), 10) || orderFallback
    const eventNumber = parseInt(getAttr(ea, 'number'), 10) || eventId
    const gender = (getAttr(ea, 'gender') || 'X').toUpperCase()
    const round = (getAttr(ea, 'round') || 'PRE').toUpperCase()
    const order = parseInt(getAttr(ea, 'order'), 10) || orderFallback
    const daytime = getAttr(ea, 'daytime') || ''

    const ssMatch = body.match(/<SWIMSTYLE(\s[^>]*)\/?>/i)
    const sa = ssMatch ? ssMatch[1] : ''
    const distance = parseInt(getAttr(sa, 'distance'), 10) || 0
    const relayCount = parseInt(getAttr(sa, 'relaycount'), 10) || 1
    const swimstyleId = parseInt(getAttr(sa, 'swimstyleid'), 10) || 0
    const swimstyleCode = getAttr(sa, 'code') || getAttr(sa, 'stroke') || 'FRE'
    const swimstyleName = getAttr(sa, 'name') || swimstyleCode

    const heats: QSimHeat[] = []
    const heatRe = /<HEAT(\s[^>]*?)\/>|<HEAT(\s[^>]*)>([\s\S]*?)<\/HEAT>/gi
    let hm: RegExpExecArray | null
    let heatOrderFallback = 1
    while ((hm = heatRe.exec(body)) !== null) {
      const ha = hm[1] ?? hm[2] ?? ''
      const hBody = hm[3] ?? ''
      const heatId = parseInt(getAttr(ha, 'heatid'), 10) || heatOrderFallback
      const heatNumber = parseInt(getAttr(ha, 'number'), 10) || heatOrderFallback
      const heatName = getAttr(ha, 'name') || `Heat ${heatNumber}`
      const hOrder = parseInt(getAttr(ha, 'order'), 10) || heatNumber

      const entries: QSimEntry[] = []
      const entryRe = /<ENTRY(\s[^>]*)>([\s\S]*?)<\/ENTRY>|<ENTRY(\s[^>]*?)\/>/gi
      let entm: RegExpExecArray | null
      while ((entm = entryRe.exec(hBody)) !== null) {
        const enta = entm[1] ?? entm[3] ?? ''
        const entBody = entm[2] ?? ''
        const lane = parseInt(getAttr(enta, 'lane'), 10)
        if (!Number.isFinite(lane)) continue
        const clubCode = getAttr(enta, 'code') || getAttr(enta, 'clubname') || ''
        const entryTimeSecs = parseTimeToSecs(getAttr(enta, 'entrytime'))

        const athletes: Array<{
          athleteId: number
          firstName: string
          lastName: string
          nation: string
          gender: string
          birthdate: string
          position: number
        }> = []
        const athRe = /<ATHLETE(\s[^>]*?)\/?>/gi
        let am: RegExpExecArray | null
        let pos = 1
        while ((am = athRe.exec(entBody)) !== null) {
          const aa = am[1]
          athletes.push({
            athleteId: parseInt(getAttr(aa, 'athleteid'), 10) || 0,
            firstName: getAttr(aa, 'firstname'),
            lastName: getAttr(aa, 'lastname'),
            nation: getAttr(aa, 'nation') || clubCode,
            gender: getAttr(aa, 'gender'),
            birthdate: getAttr(aa, 'birthdate'),
            position: parseInt(getAttr(aa, 'number'), 10) || pos,
          })
          pos++
        }

        if (athletes.length > 1) {
          entries.push({
            lane,
            athleteId: athletes[0].athleteId,
            firstName: '',
            lastName: clubCode || athletes.map((a) => a.lastName).filter(Boolean).join('/'),
            clubCode,
            nation: athletes[0].nation || clubCode,
            entryTimeSecs,
            relayMembers: athletes.map((a) => ({
              position: a.position,
              firstName: a.firstName,
              lastName: a.lastName,
              nation: a.nation,
            })),
          })
        } else {
          const a = athletes[0]
          entries.push({
            lane,
            athleteId: a?.athleteId ?? 0,
            firstName: a?.firstName ?? '',
            lastName: a?.lastName ?? `Lane ${lane}`,
            clubCode,
            nation: a?.nation || clubCode,
            gender: a?.gender,
            birthdate: a?.birthdate,
            entryTimeSecs,
          })
        }
      }

      entries.sort((a, b) => a.lane - b.lane)
      heats.push({ heatId, heatNumber, heatName, order: hOrder, status: 'W', entries })
      heatOrderFallback++
    }

    heats.sort((a, b) => a.heatNumber - b.heatNumber)
    events.push({
      eventId,
      eventNumber,
      gender,
      distance,
      relayCount,
      round,
      order,
      daytime,
      swimstyleCode,
      swimstyleName,
      swimstyleId,
      heats,
    })
    orderFallback++
  }
  events.sort((a, b) => a.order - b.order || a.eventNumber - b.eventNumber)
  return events
}

export function parseQuantumStartListXml(xml: string): QSimEvent[] {
  return parseEventsXmlBlock(xml)
}

export function parseQuantumMeetXml(xml: string): QSimEvent[] {
  return parseEventsXmlBlock(xml)
}

export function parseQuantumRecordsXml(xml: string): QSimRecord[] {
  const records: QSimRecord[] = []
  const listRe = /<RECORDLIST(\s[^>]*)>([\s\S]*?)<\/RECORDLIST>/gi
  let lm: RegExpExecArray | null
  while ((lm = listRe.exec(xml)) !== null) {
    const gender = (getAttr(lm[1], 'gender') || 'X').toUpperCase()
    const recRe = /<RECORD(\s[^>]*)>([\s\S]*?)<\/RECORD>|<RECORD(\s[^>]*?)\/>/gi
    let rm: RegExpExecArray | null
    while ((rm = recRe.exec(lm[2])) !== null) {
      const ra = rm[1] ?? rm[3] ?? ''
      const rBody = rm[2] ?? ''
      const swimtime = getAttr(ra, 'swimtime')
      const swimtimeSecs = parseTimeToSecs(swimtime)
      if (!swimtimeSecs) continue
      const ssMatch = rBody.match(/<SWIMSTYLE(\s[^>]*)\/?>/i)
      const sa = ssMatch ? ssMatch[1] : ''
      records.push({
        gender,
        distance: parseInt(getAttr(sa, 'distance'), 10) || 0,
        relayCount: parseInt(getAttr(sa, 'relaycount'), 10) || 1,
        stroke: getAttr(sa, 'stroke'),
        code: getAttr(sa, 'code'),
        swimtime,
        swimtimeSecs,
      })
    }
  }
  return records
}

// ── XML Builder (Quantum outgoing results) ────────────────────────────────────

export function buildQuantumHeatResultsXml(heatResults: QSimHeatResults): string {
  const lanes = Object.values(heatResults.results).sort((a, b) => a.lane - b.lane)
  const lines: string[] = [
    `<HEAT heatid="${heatResults.heatId}" order="${heatResults.order}">`,
    `  <RESULTS>`,
  ]
  for (const r of lanes) {
    const attrs: string[] = [`lane="${r.lane}"`]
    if (r.status === 'DNS' || r.status === 'DNF' || r.status === 'DSQ') {
      attrs.push(`status="${r.status}"`)
    }
    if (r.swimtime) {
      attrs.push(`swimtime="${escXml(r.swimtime)}"`)
    }
    for (let i = 0; i < 3; i++) {
      if (r.backuptimes[i]) attrs.push(`backuptime${i + 1}="${escXml(r.backuptimes[i])}"`)
    }
    if (r.reactionSecs != null && Number.isFinite(r.reactionSecs)) {
      attrs.push(`reactiontime="${formatQuantumReaction(r.reactionSecs)}"`)
    }
    if (r.splits.length > 0 && r.status !== 'DNS') {
      lines.push(`    <RESULT ${attrs.join(' ')}>`)
      lines.push(`      <SPLITS>`)
      for (const sp of r.splits) {
        lines.push(`        <SPLIT distance="${sp.distance}" swimtime="${escXml(sp.swimtime)}" />`)
      }
      lines.push(`      </SPLITS>`)
      lines.push(`    </RESULT>`)
    } else {
      lines.push(`    <RESULT ${attrs.join(' ')} />`)
    }
  }
  lines.push(`  </RESULTS>`)
  lines.push(`</HEAT>`)
  return lines.join('\n')
}

// ── QuantumSimulator ──────────────────────────────────────────────────────────

export class QuantumSimulator {
  private opts: Required<Pick<QuantumSimOptions,
    'enableFile' | 'folder' | 'enableTcp' | 'tcpHost' | 'tcpPort' |
    'udpListenPort' | 'udpReplyPort' | 'poolLength' | 'laneCount' |
    'version' | 'name' | 'role'
  >> & Pick<QuantumSimOptions, 'onLog' | 'onChange'>

  private genConfig: QSimGenConfig
  private events: QSimEvent[] = []
  private records: QSimRecord[] = []
  private results = new Map<number, QSimHeatResults>() // heatId -> results

  private activeEventId = 0
  private activeHeatId = 0
  private startArmed = false
  private raceRunning = false
  private raceStartedAtMs = 0
  private activeEnd: 'start' | 'turn' = 'start'
  private blindTimeSecs = 18
  private haEnabled = false

  // File transport state
  private filePollTimer: ReturnType<typeof setInterval> | null = null
  private fileHeartbeatTimer: ReturnType<typeof setInterval> | null = null
  private lastHostSeenAt = 0
  private lastHostLabel = ''

  // TCP/UDP transport state
  private tcpServer: net.Server | null = null
  private tcpClients = new Set<net.Socket>()
  private udpSocket: dgram.Socket | null = null
  private lastUdpPeer = ''

  constructor(options: QuantumSimOptions = {}) {
    this.opts = {
      enableFile: options.enableFile ?? true,
      folder: options.folder ?? 'C:\\quantum',
      enableTcp: options.enableTcp ?? true,
      tcpHost: options.tcpHost ?? '0.0.0.0',
      tcpPort: options.tcpPort ?? QUANTUM_DEFAULT_TCP_PORT,
      udpListenPort: options.udpListenPort ?? QUANTUM_DEFAULT_UDP_SEND_PORT,
      udpReplyPort: options.udpReplyPort ?? QUANTUM_DEFAULT_UDP_LISTEN_PORT,
      poolLength: options.poolLength ?? 50,
      laneCount: options.laneCount ?? 8,
      version: options.version ?? '6.1.21.0',
      name: options.name ?? 'Quantum-AQ Sim',
      role: options.role ?? 'Primary',
      onLog: options.onLog,
      onChange: options.onChange,
    }
    this.genConfig = {
      dnsRate: options.genConfig?.dnsRate ?? 0.05,
      dsqRate: options.genConfig?.dsqRate ?? 0.03,
      latePadRate: options.genConfig?.latePadRate ?? 0.06,
      buttonCount: options.genConfig?.buttonCount ?? 3,
      includeReaction: options.genConfig?.includeReaction ?? true,
      paceVariancePct: options.genConfig?.paceVariancePct ?? 4,
      buttonJitterSecs: options.genConfig?.buttonJitterSecs ?? 0.14,
    }
  }

  private log(dir: 'TX' | 'RX' | 'SYS', msg: string): void {
    this.opts.onLog?.(dir, msg)
  }

  private emitChange(): void {
    this.opts.onChange?.()
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.opts.enableFile) this.startFileTransport()
    if (this.opts.enableTcp) await this.startTcpTransport()
  }

  async stop(): Promise<void> {
    this.stopFileTransport()
    await this.stopTcpTransport()
  }

  async reconfigure(patch: Partial<Pick<QuantumSimOptions,
    'enableFile' | 'folder' | 'enableTcp' | 'tcpPort' | 'udpListenPort' | 'udpReplyPort' | 'poolLength' | 'laneCount'
  >>): Promise<void> {
    const needRestartFile = patch.enableFile !== undefined || patch.folder !== undefined
    const needRestartTcp = patch.enableTcp !== undefined || patch.tcpPort !== undefined ||
      patch.udpListenPort !== undefined || patch.udpReplyPort !== undefined

    if (needRestartFile) this.stopFileTransport()
    if (needRestartTcp) await this.stopTcpTransport()

    Object.assign(this.opts, patch)

    if (needRestartFile && this.opts.enableFile) this.startFileTransport()
    if (needRestartTcp && this.opts.enableTcp) await this.startTcpTransport()
    this.emitChange()
  }

  setGenConfig(patch: Partial<QSimGenConfig>): void {
    Object.assign(this.genConfig, patch)
    this.emitChange()
  }

  setPoolLength(len: 25 | 50): void {
    this.opts.poolLength = len
    this.emitChange()
  }

  setLaneCount(n: number): void {
    this.opts.laneCount = Math.max(4, Math.min(10, n))
    this.emitChange()
  }

  setHaEnabled(v: boolean): void {
    this.haEnabled = v
    this.emitChange()
  }

  setActiveEnd(end: 'start' | 'turn'): void {
    this.activeEnd = end
    this.emitChange()
  }

  // ── State Getters ───────────────────────────────────────────────────────────

  getEvents(): QSimEvent[] { return this.events }
  getRecords(): QSimRecord[] { return this.records }
  getGenConfig(): QSimGenConfig { return { ...this.genConfig } }
  getPoolLength(): 25 | 50 { return this.opts.poolLength }
  getLaneCount(): number { return this.opts.laneCount }

  getActiveEvent(): QSimEvent | undefined {
    return this.events.find((e) => e.eventId === this.activeEventId) ?? this.events[0]
  }

  getActiveHeat(): QSimHeat | undefined {
    const ev = this.getActiveEvent()
    if (!ev) return undefined
    return ev.heats.find((h) => h.heatId === this.activeHeatId) ?? ev.heats[0]
  }

  getHeatResults(heatId: number): QSimHeatResults | undefined {
    return this.results.get(heatId)
  }

  findRecordForEvent(ev?: QSimEvent): QSimRecord | undefined {
    if (!ev) return undefined
    return this.records.find((r) =>
      r.gender === ev.gender &&
      r.distance === ev.distance &&
      r.relayCount === ev.relayCount &&
      (r.code && ev.swimstyleCode
        ? r.code.toUpperCase() === ev.swimstyleCode.toUpperCase()
        : r.stroke.toUpperCase() === ev.swimstyleName.toUpperCase()),
    )
  }

  getSnapshot() {
    const activeEvent = this.getActiveEvent() ?? null
    const activeHeat = this.getActiveHeat() ?? null
    const activeResults = activeHeat ? (this.results.get(activeHeat.heatId) ?? null) : null
    const matchedRecord = activeEvent ? (this.findRecordForEvent(activeEvent) ?? null) : null
    const fileActive = this.opts.enableFile && (Date.now() - this.lastHostSeenAt < 15000)
    return {
      name: this.opts.name,
      version: this.opts.version,
      role: this.opts.role,
      poolLength: this.opts.poolLength,
      laneCount: this.opts.laneCount,
      blindTimeSecs: this.blindTimeSecs,
      activeEnd: this.activeEnd,
      haEnabled: this.haEnabled,
      startArmed: this.startArmed,
      raceRunning: this.raceRunning,
      elapsedSecs: this.raceRunning ? (Date.now() - this.raceStartedAtMs) / 1000 : 0,
      genConfig: { ...this.genConfig },
      transports: {
        enableFile: this.opts.enableFile,
        folder: this.opts.folder,
        fileHostConnected: fileActive,
        lastHostLabel: this.lastHostLabel,
        enableTcp: this.opts.enableTcp,
        tcpPort: this.opts.tcpPort,
        tcpClients: this.tcpClients.size,
        udpListenPort: this.opts.udpListenPort,
        lastUdpPeer: this.lastUdpPeer,
      },
      activeEventId: activeEvent?.eventId ?? 0,
      activeHeatId: activeHeat?.heatId ?? 0,
      activeEvent,
      activeHeat,
      activeResults,
      matchedRecord,
      events: this.events.map((e) => ({
        ...e,
        heats: e.heats.map((h) => ({
          ...h,
          entryCount: h.entries.length,
          hasResults: this.results.has(h.heatId),
        })),
      })),
      recordCount: this.records.length,
    }
  }

  // ── Data Import / Merge ─────────────────────────────────────────────────────

  mergeEvents(incoming: QSimEvent[], replaceAll: boolean): void {
    if (replaceAll) {
      this.events = incoming
    } else {
      for (const inc of incoming) {
        const existingIdx = this.events.findIndex((e) => e.eventId === inc.eventId)
        if (existingIdx === -1) {
          this.events.push(inc)
        } else {
          const existing = this.events[existingIdx]
          // Preserve heat statuses & entries if incoming is schedule-only
          if (inc.heats.length > 0) {
            for (const ih of inc.heats) {
              const ehIdx = existing.heats.findIndex((h) => h.heatId === ih.heatId)
              if (ehIdx === -1) {
                existing.heats.push(ih)
              } else {
                const eh = existing.heats[ehIdx]
                if (ih.entries.length > 0) eh.entries = ih.entries
                eh.heatName = ih.heatName || eh.heatName
                eh.heatNumber = ih.heatNumber || eh.heatNumber
              }
            }
            existing.heats.sort((a, b) => a.heatNumber - b.heatNumber)
          }
          existing.eventNumber = inc.eventNumber || existing.eventNumber
          existing.daytime = inc.daytime || existing.daytime
          existing.distance = inc.distance || existing.distance
          existing.relayCount = inc.relayCount || existing.relayCount
          existing.swimstyleCode = inc.swimstyleCode || existing.swimstyleCode
          existing.swimstyleName = inc.swimstyleName || existing.swimstyleName
        }
      }
      this.events.sort((a, b) => a.order - b.order || a.eventNumber - b.eventNumber)
    }

    // Ensure valid selection
    if (!this.events.some((e) => e.eventId === this.activeEventId)) {
      this.activeEventId = this.events[0]?.eventId ?? 0
      this.activeHeatId = this.events[0]?.heats[0]?.heatId ?? 0
    } else {
      const ev = this.getActiveEvent()
      if (ev && !ev.heats.some((h) => h.heatId === this.activeHeatId)) {
        this.activeHeatId = ev.heats[0]?.heatId ?? 0
      }
    }
    this.emitChange()
  }

  importXml(xml: string): { type: string; count: number } {
    if (/<STARTLIST\b/i.test(xml)) {
      const evs = parseQuantumStartListXml(xml)
      // Full meet vs single heat/event: replace only when >1 event or no existing events
      const replace = evs.length > 1 || this.events.length === 0
      this.mergeEvents(evs, replace)
      this.log('SYS', `Imported STARTLIST: ${evs.length} event(s), ${evs.reduce((s, e) => s + e.heats.length, 0)} heat(s)`)
      return { type: 'STARTLIST', count: evs.length }
    }
    if (/<MEET\b/i.test(xml)) {
      const evs = parseQuantumMeetXml(xml)
      this.mergeEvents(evs, true)
      this.log('SYS', `Imported MEET schedule: ${evs.length} event(s), ${evs.reduce((s, e) => s + e.heats.length, 0)} heat(s)`)
      return { type: 'MEET', count: evs.length }
    }
    if (/<RECORDLISTS\b/i.test(xml)) {
      this.records = parseQuantumRecordsXml(xml)
      this.log('SYS', `Imported RECORDLISTS: ${this.records.length} record(s)`)
      this.emitChange()
      return { type: 'RECORDLISTS', count: this.records.length }
    }
    return { type: 'UNKNOWN', count: 0 }
  }

  // ── Race Control ────────────────────────────────────────────────────────────

  selectHeat(eventId: number, heatId: number, announce = true): void {
    const ev = this.events.find((e) => e.eventId === eventId)
    if (!ev) return
    const h = ev.heats.find((x) => x.heatId === heatId)
    if (!h) return
    this.activeEventId = eventId
    this.activeHeatId = heatId
    this.raceRunning = false
    this.startArmed = true
    if (h.status === 'W') h.status = 'R'
    if (announce) {
      this.sendStatus(eventId, heatId, 'READY')
    }
    this.emitChange()
  }

  nextHeat(): void {
    const evIdx = this.events.findIndex((e) => e.eventId === this.activeEventId)
    if (evIdx === -1) return
    const ev = this.events[evIdx]
    const hIdx = ev.heats.findIndex((h) => h.heatId === this.activeHeatId)
    if (hIdx >= 0 && hIdx + 1 < ev.heats.length) {
      this.selectHeat(ev.eventId, ev.heats[hIdx + 1].heatId)
      return
    }
    for (let i = evIdx + 1; i < this.events.length; i++) {
      if (this.events[i].heats.length > 0) {
        this.selectHeat(this.events[i].eventId, this.events[i].heats[0].heatId)
        return
      }
    }
  }

  armStart(): void {
    this.startArmed = !this.startArmed
    this.emitChange()
  }

  startLiveRace(): void {
    const ev = this.getActiveEvent()
    const h = this.getActiveHeat()
    if (!ev || !h) return
    this.startArmed = false
    this.raceRunning = true
    this.raceStartedAtMs = Date.now()
    h.status = 'S'
    const map: Record<number, QSimLaneResult> = {}
    for (const ent of h.entries) {
      map[ent.lane] = {
        lane: ent.lane,
        status: '',
        swimtime: '',
        swimtimeSecs: null,
        reactionSecs: this.genConfig.includeReaction ? Math.round(randBetween(0.58, 0.84) * 100) / 100 : null,
        backuptimes: ['', '', ''],
        backupSecs: [null, null, null],
        splits: [],
        latePad: false,
      }
    }
    this.results.set(h.heatId, {
      heatId: h.heatId,
      eventId: ev.eventId,
      order: h.order,
      results: map,
      timedAt: new Date().toISOString(),
    })
    this.sendStatus(ev.eventId, h.heatId, 'START')
    this.emitChange()
  }

  /** Triggers a manual touchpad/split pulse on a lane during a live race. */
  triggerLaneTouch(lane: number): void {
    const ev = this.getActiveEvent()
    const h = this.getActiveHeat()
    if (!ev || !h) return
    if (!this.raceRunning) {
      this.log('SYS', `Pulse ignored on lane ${lane} (race not started)`)
      return
    }
    const hr = this.results.get(h.heatId)
    if (!hr) return
    const lr = hr.results[lane]
    if (!lr || lr.status === 'DNS') return
    const elapsed = Math.round(((Date.now() - this.raceStartedAtMs) / 1000) * 100) / 100
    const raceDist = Math.max((ev.distance || 50) * Math.max(1, ev.relayCount || 1), 10)
    const totalDist = Math.max(raceDist, this.opts.poolLength)
    const pool = this.opts.poolLength
    const nextSplitDist = Math.min(totalDist, (lr.splits.length + 1) * pool)
    const formatted = formatQuantumTime(elapsed)
    if (lr.splits.length === 0 || nextSplitDist <= totalDist) {
      if (lr.swimtimeSecs == null) {
        lr.splits.push({ distance: nextSplitDist, swimtime: formatted, secs: elapsed })
        if (nextSplitDist >= totalDist) {
          lr.swimtimeSecs = elapsed
          lr.swimtime = formatted
        }
      }
    }
    this.log('SYS', `Touchpad pulse L${lane}: ${formatted} (${nextSplitDist}m)`)
    this.emitChange()
  }

  /** Triggers a manual backup button pulse (1..3) on a lane. */
  triggerBackupButton(lane: number, btnIdx: 0 | 1 | 2): void {
    const ev = this.getActiveEvent()
    const h = this.getActiveHeat()
    if (!ev || !h) return
    const hr = this.results.get(h.heatId)
    if (!hr || !hr.results[lane]) return
    const lr = hr.results[lane]
    let secs: number
    if (this.raceRunning) {
      secs = Math.round(((Date.now() - this.raceStartedAtMs) / 1000) * 100) / 100
    } else if (lr.swimtimeSecs != null) {
      const jitter = gaussianRand() * (this.genConfig.buttonJitterSecs / 2)
      secs = Math.max(0.5, Math.round((lr.swimtimeSecs + jitter) * 100) / 100)
    } else {
      return
    }
    lr.backupSecs[btnIdx] = secs
    lr.backuptimes[btnIdx] = formatQuantumTime(secs)
    this.log('SYS', `Manual button B${btnIdx + 1} L${lane}: ${lr.backuptimes[btnIdx]}`)
    this.emitChange()
  }

  toggleLaneStatus(lane: number, status: '' | 'DNS' | 'DNF' | 'DSQ'): void {
    const ev = this.getActiveEvent()
    const h = this.getActiveHeat()
    if (!ev || !h) return
    let hr = this.results.get(h.heatId)
    if (!hr) {
      hr = { heatId: h.heatId, eventId: ev.eventId, order: h.order, results: {}, timedAt: new Date().toISOString() }
      this.results.set(h.heatId, hr)
    }
    const lr: QSimLaneResult = hr.results[lane] ?? {
      lane,
      status: '',
      swimtime: '',
      swimtimeSecs: null,
      reactionSecs: null,
      backuptimes: ['', '', ''],
      backupSecs: [null, null, null],
      splits: [],
      latePad: false,
    }
    lr.status = lr.status === status ? '' : status
    if (lr.status === 'DNS') {
      lr.swimtime = ''
      lr.swimtimeSecs = null
      lr.reactionSecs = null
      lr.backuptimes = ['', '', '']
      lr.backupSecs = [null, null, null]
      lr.splits = []
      lr.latePad = false
    }
    hr.results[lane] = lr
    this.log('SYS', `Lane ${lane} status -> ${lr.status || 'OK'}`)
    this.emitChange()
  }

  clearHeatResults(heatId = this.activeHeatId): void {
    this.results.delete(heatId)
    for (const ev of this.events) {
      const h = ev.heats.find((x) => x.heatId === heatId)
      if (h) { h.status = 'W'; break }
    }
    this.raceRunning = false
    this.emitChange()
  }

  /** Generates realistic results (splits, backup buttons, reaction times, DNS/DSQ, late pad). */
  generateResultsForHeat(
    eventId = this.activeEventId,
    heatId = this.activeHeatId,
    overrides?: Partial<QSimGenConfig>,
  ): QSimHeatResults | null {
    const ev = this.events.find((e) => e.eventId === eventId)
    const h = ev?.heats.find((x) => x.heatId === heatId)
    if (!ev || !h) return null

    const cfg: QSimGenConfig = { ...this.genConfig, ...(overrides ?? {}) }
    const pool = this.opts.poolLength
    const totalDist = Math.max((ev.distance || 50) * Math.max(1, ev.relayCount || 1), 10)
    const splitDists: number[] = []
    if (totalDist > pool) {
      for (let d = pool; d <= totalDist; d += pool) splitDists.push(d)
      if (splitDists[splitDists.length - 1] !== totalDist) splitDists.push(totalDist)
    } else {
      splitDists.push(totalDist)
    }

    // Fallback baseline for NT entries: prefer the heat's median entry time,
    // then the event's median entry time, before falling back to generic style
    // baselines (which don't know the age category, e.g. 10- vs Open).
    const medianOf = (vals: number[]): number | null => {
      if (!vals.length) return null
      const sorted = [...vals].sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    }
    const heatSeeds = h.entries.map((e) => e.entryTimeSecs).filter((t): t is number => t != null && t > 0)
    const eventSeeds = heatSeeds.length
      ? []
      : ev.heats.flatMap((x) => x.entries.map((e) => e.entryTimeSecs)).filter((t): t is number => t != null && t > 0)
    const ntFallbackBase =
      medianOf(heatSeeds) ??
      medianOf(eventSeeds) ??
      estimateBaselineSecs(ev.distance, ev.relayCount, ev.swimstyleCode, ev.gender)

    const lanes: Record<number, QSimLaneResult> = {}
    for (const ent of h.entries) {
      const r = Math.random()
      const isDns = r < cfg.dnsRate
      const isDsq = !isDns && r < cfg.dnsRate + cfg.dsqRate
      if (isDns) {
        lanes[ent.lane] = {
          lane: ent.lane,
          status: 'DNS',
          swimtime: '',
          swimtimeSecs: null,
          reactionSecs: null,
          backuptimes: ['', '', ''],
          backupSecs: [null, null, null],
          splits: [],
          latePad: false,
        }
        continue
      }

      const base = ent.entryTimeSecs && ent.entryTimeSecs > 0
        ? ent.entryTimeSecs
        : ntFallbackBase
      const variance = (cfg.paceVariancePct / 100) * base
      const trueFinish = Math.max(5.0, Math.round((base + gaussianRand() * (variance * 0.55)) * 100) / 100)
      const latePad = Math.random() < cfg.latePadRate
      const padFinish = latePad
        ? Math.round((trueFinish + randBetween(1.8, 3.6)) * 100) / 100
        : trueFinish

      // Cumulative realistic splits (slightly faster opening split)
      const splits: QSimSplit[] = []
      const nSplits = splitDists.length
      if (nSplits === 1) {
        splits.push({ distance: totalDist, swimtime: formatQuantumTime(padFinish), secs: padFinish })
      } else {
        let cum = 0
        for (let i = 0; i < nSplits; i++) {
          const isLast = i === nSplits - 1
          if (isLast) {
            splits.push({ distance: splitDists[i], swimtime: formatQuantumTime(padFinish), secs: padFinish })
          } else {
            const frac = splitDists[i] / totalDist
            const openingBonus = i === 0 ? -0.45 : 0
            cum = Math.max(cum + 8, trueFinish * frac + openingBonus + gaussianRand() * 0.25)
            const spRounded = Math.round(cum * 100) / 100
            splits.push({ distance: splitDists[i], swimtime: formatQuantumTime(spRounded), secs: spRounded })
          }
        }
      }

      // Manual backup buttons centered around TRUE finish (so latePad is visible!)
      const backupSecs: [number | null, number | null, number | null] = [null, null, null]
      const backuptimes: [string, string, string] = ['', '', '']
      for (let b = 0; b < cfg.buttonCount; b++) {
        const jitter = gaussianRand() * (cfg.buttonJitterSecs * 0.55)
        const bt = Math.max(0.5, Math.round((trueFinish + jitter) * 100) / 100)
        backupSecs[b] = bt
        backuptimes[b] = formatQuantumTime(bt)
      }

      // Reaction time (false start on some DSQs)
      let reactionSecs: number | null = null
      if (cfg.includeReaction) {
        if (isDsq && Math.random() < 0.4) {
          reactionSecs = -Math.round(randBetween(0.02, 0.11) * 100) / 100
        } else {
          reactionSecs = Math.round(randBetween(0.56, 0.86) * 100) / 100
        }
      }

      lanes[ent.lane] = {
        lane: ent.lane,
        status: isDsq ? 'DSQ' : '',
        swimtime: formatQuantumTime(padFinish),
        swimtimeSecs: padFinish,
        reactionSecs,
        backuptimes,
        backupSecs,
        splits,
        latePad,
      }
    }

    const heatResults: QSimHeatResults = {
      heatId: h.heatId,
      eventId: ev.eventId,
      order: h.order,
      results: lanes,
      timedAt: new Date().toISOString(),
    }
    this.results.set(h.heatId, heatResults)
    this.raceRunning = false
    if (h.status === 'W') h.status = 'S'
    const dnsCount = Object.values(lanes).filter((l) => l.status === 'DNS').length
    const dsqCount = Object.values(lanes).filter((l) => l.status === 'DSQ').length
    const lateCount = Object.values(lanes).filter((l) => l.latePad).length
    this.log(
      'SYS',
      `Generated E${ev.eventNumber} H${h.heatNumber}: ${Object.keys(lanes).length} lanes ` +
      `(DNS=${dnsCount}, DSQ=${dsqCount}, latePad=${lateCount}, B=${cfg.buttonCount})`,
    )
    this.emitChange()
    return heatResults
  }

  /** Marks a heat Official and notifies connected host (triggers ASK RESULTS). */
  markOfficial(eventId = this.activeEventId, heatId = this.activeHeatId): void {
    const ev = this.events.find((e) => e.eventId === eventId)
    const h = ev?.heats.find((x) => x.heatId === heatId)
    if (!ev || !h) return
    if (!this.results.has(heatId)) {
      this.generateResultsForHeat(eventId, heatId)
    }
    h.status = 'O'
    this.raceRunning = false
    this.sendStatus(eventId, heatId, 'OFFICIAL')
    this.emitChange()
  }

  // ── Outgoing Protocol Commands ──────────────────────────────────────────────

  requestFullStartList(): void {
    if (this.opts.enableFile) {
      this.writeFileMessage('ASK NAMES')
    }
    if (this.opts.enableTcp && this.tcpClients.size > 0) {
      this.broadcastTcp('<ASKSCHEDULE />')
      this.broadcastTcp('<ASKNAMES />')
    }
    this.emitChange()
  }

  requestHeatStartList(eventId = this.activeEventId, heatId = this.activeHeatId): void {
    if (this.opts.enableFile) {
      this.writeFileMessage(`ASK NAMES;EVENTID=${eventId};HEATID=${heatId}`)
    }
    if (this.opts.enableTcp && this.tcpClients.size > 0) {
      this.broadcastTcp(`<ASKNAMES eventid="${eventId}" heatid="${heatId}" />`)
    }
  }

  requestRecords(): void {
    if (this.opts.enableTcp && this.tcpClients.size > 0) {
      this.broadcastTcp('<ASKRECORDS />')
    } else {
      this.log('SYS', 'ASKRECORDS requires DH Splash TCP connection')
    }
  }

  sendStatus(eventId: number, heatId: number, status: 'READY' | 'START' | 'OFFICIAL'): void {
    if (this.opts.enableFile) {
      this.writeFileMessage(`STATUS;EVENTID=${eventId};HEATID=${heatId};${status}`)
    }
    // In TCP mode, status is advertised inside UDP <KEEPALIVE> replies automatically.
  }

  // ── DH Splash (File) Transport ──────────────────────────────────────────────

  private get sendFile(): string { return join(this.opts.folder, 'splash_send.txt') }
  private get receiveFile(): string { return join(this.opts.folder, 'splash_receive.txt') }

  private startFileTransport(): void {
    try {
      if (!existsSync(this.opts.folder)) mkdirSync(this.opts.folder, { recursive: true })
    } catch (e) {
      this.log('SYS', `Cannot create folder ${this.opts.folder}: ${(e as Error).message}`)
      return
    }
    this.log('SYS', `DH Splash (File) watching ${this.opts.folder}`)
    this.filePollTimer = setInterval(() => this.pollFile(), 100)
    this.fileHeartbeatTimer = setInterval(() => {
      if (this.opts.enableFile && !existsSync(this.receiveFile)) {
        this.writeFileMessage(`VERSION;${this.opts.name} ${this.opts.version}`, true)
      }
    }, 6000)
    this.writeFileMessage(`VERSION;${this.opts.name} ${this.opts.version}`, true)
  }

  private stopFileTransport(): void {
    if (this.filePollTimer) { clearInterval(this.filePollTimer); this.filePollTimer = null }
    if (this.fileHeartbeatTimer) { clearInterval(this.fileHeartbeatTimer); this.fileHeartbeatTimer = null }
  }

  private writeFileMessage(content: string, quiet = false): void {
    if (!this.opts.enableFile) return
    try {
      writeFileSync(this.receiveFile, encodeCp1252(content.replace(/\r?\n/g, '\r\n') + '\r\n'))
      if (!quiet) this.log('TX', `[FILE] ${content.split('\n')[0]}`)
    } catch (e) {
      this.log('SYS', `File write error: ${(e as Error).message}`)
    }
  }

  private pollFile(): void {
    if (!existsSync(this.sendFile)) return
    let raw = ''
    try {
      raw = decodeTextAuto(readFileSync(this.sendFile))
      unlinkSync(this.sendFile) // Quantum deletes splash_send.txt after reading
    } catch {
      return
    }
    if (!raw.trim()) return
    this.lastHostSeenAt = Date.now()

    if (raw.startsWith('VERSION;')) {
      this.lastHostLabel = raw.trim().slice(8)
      return
    }

    this.log('RX', `[FILE] ${raw.split('\n')[0].trim()}`)

    if (raw.includes('SEND NAMES;START') && raw.includes('SEND NAMES;END')) {
      const start = raw.indexOf('SEND NAMES;START') + 'SEND NAMES;START'.length
      const end = raw.indexOf('SEND NAMES;END')
      const xml = raw.slice(start, end)
      this.importXml(xml)
      return
    }

    const askMatch = raw.match(/ASK RESULTS;EVENTID=(\d+);HEATID=(\d+)/i)
    if (askMatch) {
      const heatId = parseInt(askMatch[2], 10)
      const hr = this.results.get(heatId)
      if (!hr) {
        this.writeFileMessage('SEND RESULTS;NOT FOUND')
        return
      }
      const xml = buildQuantumHeatResultsXml(hr)
      this.writeFileMessage(['SEND RESULTS;START', '', xml, 'SEND RESULTS;END'].join('\r\n'))
    }
  }

  // ── DH Splash TCP + UDP Transport ───────────────────────────────────────────

  private pickReplyIp(remoteAddress: string): string {
    const cleanRemote = remoteAddress.replace(/^::ffff:/, '')
    if (cleanRemote === '127.0.0.1' || cleanRemote === '::1') return '127.0.0.1'
    const rParts = cleanRemote.split('.').map(Number)
    const all = Object.values(os.networkInterfaces())
      .flat()
      .filter((i): i is os.NetworkInterfaceInfo => Boolean(i && i.family === 'IPv4' && !i.internal))
    if (rParts.length === 4 && !rParts.some(Number.isNaN)) {
      const sameSubnet = all.find((i) => {
        const iParts = i.address.split('.').map(Number)
        const mParts = i.netmask.split('.').map(Number)
        if (iParts.length !== 4 || mParts.length !== 4) return false
        return iParts.every((octet, idx) => (octet & mParts[idx]) === (rParts[idx] & mParts[idx]))
      })
      if (sameSubnet) return sameSubnet.address
    }
    return all[0]?.address ?? '127.0.0.1'
  }

  private async startTcpTransport(): Promise<void> {
    await new Promise<void>((resolve) => {
      const srv = net.createServer((socket) => {
        socket.setNoDelay(true)
        this.tcpClients.add(socket)
        const decoder = new QuantumFrameDecoder()
        const peer = `${socket.remoteAddress}:${socket.remotePort}`
        this.log('SYS', `TCP client connected: ${peer}`)
        this.emitChange()

        socket.on('data', (chunk) => {
          for (const xml of decoder.push(chunk)) {
            this.handleTcpXml(socket, xml)
          }
        })
        socket.on('close', () => {
          this.tcpClients.delete(socket)
          this.log('SYS', `TCP client disconnected: ${peer}`)
          this.emitChange()
        })
        socket.on('error', () => {
          this.tcpClients.delete(socket)
        })
      })
      srv.on('error', (err) => {
        this.log('SYS', `TCP listen error on :${this.opts.tcpPort}: ${err.message}`)
        resolve()
      })
      srv.listen(this.opts.tcpPort, this.opts.tcpHost, () => {
        this.tcpServer = srv
        this.log('SYS', `DH Splash TCP listening on ${this.opts.tcpHost}:${this.opts.tcpPort}`)
        resolve()
      })
    })

    await new Promise<void>((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      const decoder = new QuantumFrameDecoder()
      sock.on('message', (msg, rinfo) => {
        decoder.reset()
        for (const xml of decoder.push(msg)) {
          if (/<KEEPALIVE\b/i.test(xml)) {
            const peerKey = `${rinfo.address}:${rinfo.port}`
            if (this.lastUdpPeer !== peerKey) {
              this.lastUdpPeer = peerKey
              this.log('RX', `[UDP] <KEEPALIVE /> from ${peerKey} (replying to :${this.opts.udpReplyPort}${rinfo.port !== this.opts.udpReplyPort ? ` and :${rinfo.port}` : ''})`)
            }
            const h = this.getActiveHeat()
            const ev = this.getActiveEvent()
            const statusStr = h?.status === 'O' ? 'OFFICIAL' : h?.status === 'S' ? 'START' : 'READY'
            const replyIp = this.pickReplyIp(rinfo.address)
            const reply =
              `<KEEPALIVE name="${escXml(this.opts.name)}" version="${escXml(this.opts.version)}" role="${escXml(this.opts.role)}" isactiv="true">` +
              `<STATUS eventid="${ev?.eventId ?? ''}" heatid="${h?.heatId ?? ''}" status="${statusStr}" />` +
              `<IPADDRESS ip="${replyIp}" mask="255.255.255.0" port="${this.opts.tcpPort}" />` +
              `</KEEPALIVE>`
            const frame = encodeQuantumTcpFrame(reply)
            const replyPorts = new Set<number>([this.opts.udpReplyPort])
            if (rinfo.port) replyPorts.add(rinfo.port)
            for (const port of replyPorts) {
              sock.send(frame, port, rinfo.address)
            }
          }
        }
      })
      sock.on('error', (err) => {
        this.log('SYS', `UDP listen error on :${this.opts.udpListenPort}: ${err.message}`)
        resolve()
      })
      sock.bind(this.opts.udpListenPort, () => {
        this.udpSocket = sock
        this.log('SYS', `DH Splash UDP KEEPALIVE listening on :${this.opts.udpListenPort}`)
        resolve()
      })
    })
  }

  private async stopTcpTransport(): Promise<void> {
    for (const c of this.tcpClients) {
      try { c.destroy() } catch { /* ignore */ }
    }
    this.tcpClients.clear()
    if (this.tcpServer) {
      await new Promise<void>((res) => this.tcpServer!.close(() => res()))
      this.tcpServer = null
    }
    if (this.udpSocket) {
      try { this.udpSocket.close() } catch { /* ignore */ }
      this.udpSocket = null
    }
  }

  private broadcastTcp(xml: string): void {
    const frame = encodeQuantumTcpFrame(xml)
    for (const client of this.tcpClients) {
      try { client.write(frame) } catch { /* ignore */ }
    }
    this.log('TX', `[TCP] ${xml.split('\n')[0]}`)
  }

  private handleTcpXml(socket: net.Socket, raw: string): void {
    const xml = raw.trim()
    if (!xml) return
    this.log('RX', `[TCP] ${xml.split('\n')[0]}`)

    if (/^<STARTLIST\b/i.test(xml) || /^<MEET\b/i.test(xml) || /^<RECORDLISTS\b/i.test(xml)) {
      this.importXml(xml)
      return
    }

    if (/^<ASKRESULTS\b/i.test(xml)) {
      const heatId = parseInt(xml.match(/heatid="(\d+)"/i)?.[1] ?? '0', 10)
      const hr = this.results.get(heatId)
      const reply = hr
        ? `<HEATRESULTS>\n${buildQuantumHeatResultsXml(hr)}\n</HEATRESULTS>`
        : '<HEATRESULTS />'
      socket.write(encodeQuantumTcpFrame(reply))
      this.log('TX', `[TCP] <HEATRESULTS> heatid=${heatId} (${hr ? Object.keys(hr.results).length : 0} lanes)`)
    }
  }
}
