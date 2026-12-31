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

import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'fs'
import { join } from 'path'
import net from 'net'
import dgram from 'dgram'
import os from 'os'
import type { WebContents } from 'electron'
import { buildQuantumRecordListsXml } from './records'
import { getLocalDb } from './db'

// ── Configuration ─────────────────────────────────────────────────────────────

export const QUANTUM_DEFAULT_TCP_PORT = 2608
export const QUANTUM_DEFAULT_UDP_SEND_PORT = 2606
export const QUANTUM_DEFAULT_UDP_LISTEN_PORT = 2607

export interface QuantumConfig {
  transport: 'file' | 'tcp'
  /** File mode: shared exchange folder (e.g. "C:\\quantum") */
  folder?: string
  /** TCP mode: Quantum IP/hostname; empty = UDP broadcast auto-discovery */
  host?: string
  /** TCP mode: Quantum TCP listen port (default 2608) */
  tcpPort?: number
  /** TCP mode: Quantum UDP listen port for KEEPALIVE polls (default 2606) */
  udpSendPort?: number
  /** TCP mode: local UDP port where Quantum sends KEEPALIVE replies (default 2607) */
  udpListenPort?: number
}

// ── Shared entry shape used by both schedule and active-heat ─────────────────

export interface ScheduleEntry {
  lane: number
  athleteId: number
  lastName: string
  firstName: string
  birthdate?: string   // "YYYY-MM-DD"
  gender?: string
  nation: string
  clubCode: string
  clubName?: string
  entryTime?: string
  relayMembers?: Array<{
    position: number
    athleteId?: number
    firstName?: string
    lastName: string
    birthYear?: number
    gender?: string
    nation?: string
  }>   // "NT" or "MM:SS.cc" — converted to HH:MM:SS.cc on send
}

export interface ScheduleEvent {
  eventId: number
  eventNumber: number
  gender: string
  distance: number
  order?: number
  round?: string        // PRE | FIN | TIM | BREAK
  status?: string       // SEEDED | …
  daytime?: string      // "HH:MM"
  swimstyleName?: string
  swimstyleId?: number
  /** Short code of the matching custom swim style in Quantum (SWIMSTYLE@code) */
  swimstyleCode?: string
  /** Optional fastest matching record time in ms (used by Daktronics OmniSport cmd 206). */
  recordTimeMs?: number
  relayCount?: number
  heats: Array<{
    heatId: number
    heatNumber: number
    heatName?: string   // "Série 1"
    heatOrder?: number
    entries: ScheduleEntry[]
  }>
}

export interface TimingSession {
  id: number
  number: number
  name: string
}

export interface QuantumStatus {
  connected: boolean
  active: boolean
  version: string
  transport: 'file' | 'tcp'
  session: TimingSession | null
}

export type TimingResultHandler = (result: QuantumResult) => Promise<{ applied: boolean; changed: boolean }> | { applied: boolean; changed: boolean }

export interface ActiveHeat {
  eventId: number
  eventNumber: number
  heatId: number
  heatNumber: number
  gender: string
  distance: number
  round?: string
  daytime?: string
  swimstyleName?: string
  swimstyleId?: number
  swimstyleCode?: string
  relayCount?: number
  entries: ScheduleEntry[]
}

export interface QuantumResult {
  heatId: number
  results: Array<{
    lane: number
    swimtime: string
    reactiontime: number | null
    /** Backup buttons 1-3 (HH:MM:SS.cc, '' when not pressed) */
    backuptimes: [string, string, string]
    status: string
    splits: Array<{ distance: number; swimtime: string }>
  }>
}

export interface QuantumKeepAlive {
  name: string
  version: string
  role: string
  isActiv: boolean
  eventId: string
  heatId: string
  status: string
  ip: string
  mask: string
  port: number
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function toQuantumTime(t?: string): string {
  if (!t || t === 'NT') return 'NT'
  const parts = t.split(':')
  // MM:SS.cc → 00:MM:SS.cc
  if (parts.length === 2) return `00:${parts[0].padStart(2, '0')}:${parts[1]}`
  if (parts.length === 3) return t
  return 'NT'
}

const xmlAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** LENEX SWIMSTYLE for a Quantum start list. Our events are all custom styles
 *  (stroke UNKNOWN); LENEX names a custom style with `code` (max 6 chars), so
 *  the `quantum_code` of config/swimstyle-names.json goes there for Quantum to
 *  match against the custom styles defined in it. swimstyleid falls back to
 *  the event id when the event has no swim style. relaycount stays 1: relay
 *  heats are sent as plain ENTRY/ATHLETE rows, not LENEX relay entries. */
export function swimstyleXml(
  s: { eventId: number | string; distance: number; relayCount?: number; swimstyleName?: string; swimstyleId?: number; swimstyleCode?: string },
  indent: string,
): string {
  const code = s.swimstyleCode ? ` code="${xmlAttr(s.swimstyleCode)}"` : ''
  if (!(s.distance > 0)) return `${indent}<SWIMSTYLE stroke="UNKNOWN"${code} />`
  return `${indent}<SWIMSTYLE distance="${s.distance}" relaycount="${s.relayCount ?? 1}" swimstyleid="${s.swimstyleId ?? s.eventId}"` +
    ` name="${xmlAttr(s.swimstyleName ?? '')}" stroke="UNKNOWN"${code} />`
}

/** EVENT@daytime ("HH:MM", zero-padded), the only event date/time attribute
 *  Quantum's Splash reader knows (SplashXmlEvent: eventid, number, order, round,
 *  gender, daytime). There is no EVENT date or title: SESSION@date is never read
 *  and "Title for print" / scoreboard title are not filled by the Splash import. */
export function daytimeAttr(ev: { daytime?: string }): string {
  const m = ev.daytime?.match(/^(\d{1,2}):(\d{2})/)
  return m ? ` daytime="${m[1].padStart(2, '0')}:${m[2]}"` : ''
}

function entryXml(e: ScheduleEntry, indent: string, collapseRelayToPair = false): string {
  const entrytime = toQuantumTime(e.entryTime)
  const clubname  = (e.clubCode || e.clubName || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const relayLegs = (e.relayMembers ?? []).filter((m) => m.athleteId && m.athleteId > 0)
  if (relayLegs.length > 1 && !collapseRelayToPair) {
    const athletes = relayLegs.map((m) => {
      const fn = (m.firstName ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      const ln = (m.lastName ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      return `${indent}  <ATHLETE firstname="${fn}" lastname="${ln}"` +
        (m.birthYear && m.birthYear > 0 ? ` birthdate="${m.birthYear}-01-01"` : '') +
        (m.gender ? ` gender="${m.gender}"` : '') +
        ` nation="${m.nation ?? ''}" athleteid="${m.athleteId}" number="${m.position}" />`
    }).join('\n')
    return [
      `${indent}<ENTRY lane="${e.lane}" entrytime="${entrytime}" clubname="${clubname}" code="${e.clubCode}">`,
      athletes,
      `${indent}</ENTRY>`,
    ].join('\n')
  }
  const pairLabel = collapseRelayToPair && relayLegs.length > 1
    ? (e.lastName || relayLegs.map((m) => m.lastName).filter(Boolean).join('/'))
    : ''
  const firstname = (pairLabel ? '' : e.firstName).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const lastname  = (pairLabel || e.lastName).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const nation    = (e.nation || (collapseRelayToPair ? relayLegs[0]?.nation : '') || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const athleteId = e.athleteId || (collapseRelayToPair ? relayLegs[0]?.athleteId ?? 0 : 0)
  return [
    `${indent}<ENTRY lane="${e.lane}" entrytime="${entrytime}" clubname="${clubname}" code="${e.clubCode}">`,
    `${indent}  <ATHLETE firstname="${firstname}" lastname="${lastname}"` +
      (e.birthdate ? ` birthdate="${e.birthdate}"` : '') +
      (e.gender    ? ` gender="${e.gender}"`        : '') +
      ` nation="${nation}" athleteid="${athleteId}">`,
    `${indent}    <HANDICAP />`,
    `${indent}  </ATHLETE>`,
    `${indent}</ENTRY>`,
  ].join('\n')
}

// ── Encoding (File protocol: Windows-1252) ───────────────────────────────────
// Quantum reads and writes the exchange files in Windows-1252 (UTF-8 names
// showed up as "LÃ©a Fournier", "Sept-ÃŽles").

/** Windows-1252 bytes 0x80-0x9F that are not Latin-1 control codes. */
const CP1252_EXTRA: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
}

/** Text → Windows-1252 bytes; a character it cannot hold becomes '?'. */
export function encodeCp1252(text: string): Buffer {
  const out = Buffer.alloc(text.length * 2)
  let n = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) out[n++] = cp
    else out[n++] = CP1252_EXTRA[cp] ?? 0x3f
  }
  return out.subarray(0, n)
}

export function decodeCp1252(bytes: Buffer): string {
  return new TextDecoder('windows-1252').decode(bytes)
}

// ── Framing (TCP & UDP protocol: SOH 0x01 + UTF-8 XML + EOT 0x04) ────────────

export const QUANTUM_FRAME_START = 0x01
export const QUANTUM_FRAME_END   = 0x04

/** Encodes an XML payload into Quantum's MainMessageInterpreter wire frame.
 *  Quantum requires UTF-8 XML with no `<?xml ...?>` declaration or leading whitespace. */
export function encodeQuantumTcpFrame(xml: string): Buffer {
  const body = Buffer.from(xml.trim(), 'utf8')
  const frame = Buffer.allocUnsafe(body.length + 2)
  frame[0] = QUANTUM_FRAME_START
  body.copy(frame, 1)
  frame[body.length + 1] = QUANTUM_FRAME_END
  return frame
}

/** Stateful SOH (0x01) … EOT (0x04) stream frame decoder for Quantum TCP/UDP. */
export class QuantumFrameDecoder {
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

const VERSION_STRING = 'VERSION;SPLASH Meet Manager 11.84087'
/** splash_send.txt unread for this long = Quantum missed it (see flush). */
const STALE_SEND_MS = 3000
const KEEPALIVE_INTERVAL_MS = 1500
const TCP_RECONNECT_MS = 2000

/** Compute directed IPv4 subnet broadcast addresses for all non-internal interfaces,
 *  plus 255.255.255.255 and 127.0.0.1 for local simulator testing. On Windows,
 *  sending only to 255.255.255.255 leaves just one adapter (often a virtual NIC). */
export function getUdpBroadcastTargets(
  ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string[] {
  const targets = new Set<string>()
  for (const list of Object.values(ifaces)) {
    if (!list) continue
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal || !info.address || !info.netmask) continue
      const ipParts = info.address.split('.').map(Number)
      const maskParts = info.netmask.split('.').map(Number)
      if (ipParts.length !== 4 || maskParts.length !== 4) continue
      if (ipParts.some(Number.isNaN) || maskParts.some(Number.isNaN)) continue
      const bcast = ipParts.map((octet, i) => (octet | (~maskParts[i] & 0xff)) >>> 0).join('.')
      targets.add(bcast)
    }
  }
  targets.add('255.255.255.255')
  targets.add('127.0.0.1')
  return [...targets]
}

// ── Parsers ──────────────────────────────────────────────────────────────────

/** Parses Quantum's UDP `<KEEPALIVE …><STATUS …/><IPADDRESS …/></KEEPALIVE>` reply. */
export function parseQuantumKeepAlive(xml: string): QuantumKeepAlive | null {
  const root = xml.match(/<KEEPALIVE([^>]*)>/i)?.[1]
  if (root === undefined) return null
  const attr = (s: string, k: string) => s.match(new RegExp(`${k}="([^"]*)"`, 'i'))?.[1] ?? ''
  const statusAttrs = xml.match(/<STATUS([^>]*)\/?>/i)?.[1] ?? ''
  const ipAttrs     = xml.match(/<IPADDRESS([^>]*)\/?>/i)?.[1] ?? ''
  return {
    name:    attr(root, 'name'),
    version: attr(root, 'version'),
    role:    attr(root, 'role'),
    isActiv: attr(root, 'isactiv').toLowerCase() === 'true',
    eventId: attr(statusAttrs, 'eventid'),
    heatId:  attr(statusAttrs, 'heatid'),
    status:  attr(statusAttrs, 'status').toUpperCase(),
    ip:      attr(ipAttrs, 'ip'),
    mask:    attr(ipAttrs, 'mask'),
    port:    parseInt(attr(ipAttrs, 'port'), 10) || QUANTUM_DEFAULT_TCP_PORT,
  }
}

/** Parses `<HEAT heatid="N"><RESULTS>…</RESULTS></HEAT>` from either file or TCP replies. */
export function parseQuantumHeatXml(xml: string): QuantumResult | null {
  if (!/<HEAT\b/i.test(xml)) return null
  const heatId = parseInt(xml.match(/<HEAT[^>]*heatid="(\d+)"/i)?.[1] ?? '0', 10)

  const results: QuantumResult['results'] = []
  // `\s` after the tag name: `<RESULT` must not match the `<RESULTS>` wrapper,
  // which would swallow the first lane's RESULT.
  const resultPattern = /<RESULT(\s[^>]*?)\/>|<RESULT(\s[^>]*)>([\s\S]*?)<\/RESULT>/gi
  let m: RegExpExecArray | null
  while ((m = resultPattern.exec(xml)) !== null) {
    const attrs = m[1] ?? m[2] ?? ''
    const inner = m[3] ?? ''

    const lane         = parseInt(attrs.match(/lane="(\d+)"/i)?.[1] ?? '0', 10)
    const swimtime     = attrs.match(/swimtime="([^"]+)"/i)?.[1] ?? ''
    // LENEX-style signed hundredths (Quantum's FormatReactionTimeLenex: µs / 10000,
    // "+" when positive): "+65" = 0.65 s, "-3" = -0.03 s. Absent (no platforms) → null.
    const rtRaw        = attrs.match(/reactiontime="([^"]+)"/i)?.[1] ?? ''
    const reactiontime = /^[+-]?\d+$/.test(rtRaw) ? parseInt(rtRaw, 10) / 100 : null
    const status       = attrs.match(/status="([^"]*)"/i)?.[1] ?? ''
    const backup = (n: number) => attrs.match(new RegExp(`backuptime${n}="([^"]*)"`, 'i'))?.[1] ?? ''
    const backuptimes: [string, string, string] = [backup(1), backup(2), backup(3)]

    const splits: Array<{ distance: number; swimtime: string }> = []
    const splitPat = /<SPLIT(\s[^>]*)\/>/gi
    let sm: RegExpExecArray | null
    while ((sm = splitPat.exec(inner)) !== null) {
      const sa   = sm[1]
      const dist = parseInt(sa.match(/distance="(\d+)"/i)?.[1] ?? '0', 10)
      const st   = sa.match(/swimtime="([^"]+)"/i)?.[1] ?? ''
      if (dist && st) splits.push({ distance: dist, swimtime: st })
    }
    results.push({ lane, swimtime, reactiontime, status, splits, backuptimes })
  }
  return results.length ? { heatId, results } : null
}

/** Parses Quantum's results reply — both file protocol (`SEND RESULTS;START … END`)
 *  and TCP protocol (`<HEATRESULTS><HEAT …>…</HEAT></HEATRESULTS>`). */
export function parseQuantumResults(content: string): QuantumResult | null {
  const startIdx = content.indexOf('SEND RESULTS;START')
  const endIdx   = content.indexOf('SEND RESULTS;END')
  if (startIdx !== -1 && endIdx !== -1) {
    const xml = content.slice(startIdx + 'SEND RESULTS;START'.length, endIdx)
    return parseQuantumHeatXml(xml)
  }
  if (/<HEATRESULTS\b/i.test(content)) {
    return parseQuantumHeatXml(content)
  }
  return null
}

// ── QuantumBridge ─────────────────────────────────────────────────────────────

export class QuantumBridge {
  private mode: 'file' | 'tcp' = 'file'
  private folder: string | null = null
  private webContents: WebContents | null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private activeHeat: ActiveHeat | null = null
  private schedule: ScheduleEvent[] = []
  /** Messages waiting for Quantum to consume (delete) splash_send.txt. */
  private outbox: string[] = []
  private lastAskedHeatId = 0
  private lastWriteAt = 0
  private lastWritten = ''

  // ── TCP / UDP state ─────────────────────────────────────────────────────────
  private tcpHost = ''
  private tcpPort = QUANTUM_DEFAULT_TCP_PORT
  private udpSendPort = QUANTUM_DEFAULT_UDP_SEND_PORT
  private udpListenPort = QUANTUM_DEFAULT_UDP_LISTEN_PORT
  private tcpSocket: net.Socket | null = null
  private tcpConnected = false
  private tcpDecoder = new QuantumFrameDecoder()
  private tcpReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private udpSocket: dgram.Socket | null = null
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null
  private lastKeepAliveStatusKey = ''
  private lastConnectedLabel = ''
  private connected = false
  private active = false
  private session: TimingSession | null = null
  private resultHandler: TimingResultHandler | null = null
  private lastActivityEmitAt = 0

  constructor(webContents: WebContents) {
    this.webContents = webContents
  }

  setResultHandler(handler: TimingResultHandler | null): void {
    this.resultHandler = handler
  }

  setSession(session: TimingSession | null): void {
    this.session = session
  }

  getStatus(): QuantumStatus {
    return {
      connected: this.connected,
      active: this.active,
      version: this.lastConnectedLabel,
      transport: this.mode,
      session: this.session,
    }
  }

  private async emitResult(parsed: QuantumResult): Promise<void> {
    if (this.resultHandler && parsed.heatId) {
      try {
        const outcome = await this.resultHandler(parsed)
        this.webContents?.send('quantum:result', {
          ...parsed,
          persisted: outcome.applied,
          changed: outcome.changed,
        })
        return
      } catch (e) {
        console.error('[Quantum] failed to persist timing results:', e)
      }
    }
    this.webContents?.send('quantum:result', parsed)
  }

  /** Accepts either a folder path (file mode, legacy) or a QuantumConfig object. */
  configure(folderOrConfig: string | QuantumConfig): void {
    this.stop()
    if (typeof folderOrConfig === 'string') {
      this.mode = 'file'
      this.folder = folderOrConfig
      this.active = Boolean(this.folder)
      if (this.active) this.startFile()
      return
    }
    if (folderOrConfig.transport === 'tcp') {
      this.mode = 'tcp'
      this.folder = folderOrConfig.folder ?? null
      this.tcpHost = (folderOrConfig.host ?? '').trim()
      this.tcpPort = folderOrConfig.tcpPort || QUANTUM_DEFAULT_TCP_PORT
      this.udpSendPort = folderOrConfig.udpSendPort || QUANTUM_DEFAULT_UDP_SEND_PORT
      this.udpListenPort = folderOrConfig.udpListenPort || QUANTUM_DEFAULT_UDP_LISTEN_PORT
      this.active = true
      this.startTcp()
    } else {
      this.mode = 'file'
      this.folder = folderOrConfig.folder ?? ''
      this.active = Boolean(this.folder)
      if (this.active) this.startFile()
    }
  }

  setActiveHeat(heat: ActiveHeat): void {
    this.activeHeat = heat
    // In TCP mode, immediately push the heat's start list so edits to lanes/athletes
    // appear in Quantum right away without waiting for Quantum to send <ASKNAMES>.
    if (this.mode === 'tcp' && this.tcpConnected) {
      const xml = this.buildStartListXml(String(heat.eventId), String(heat.heatId))
      if (xml) this.sendTcp(xml)
    }
  }

  setSchedule(events: ScheduleEvent[]): void {
    this.schedule = events
  }

  /** Quantum never pushes results: the meet manager asks and Quantum replies.
   *  - File mode: `ASK RESULTS;EVENTID=n;HEATID=n` → `SEND RESULTS;START … END`
   *  - TCP mode:  `<ASKRESULTS eventid="n" heatid="n" />` → `<HEATRESULTS><HEAT …>…</HEAT></HEATRESULTS>` */
  askResults(eventId: number | string, heatId: number | string): void {
    this.lastAskedHeatId = Number(heatId) || 0
    if (this.mode === 'tcp') {
      this.sendTcp(`<ASKRESULTS eventid="${eventId}" heatid="${heatId}" />`)
    } else {
      this.queue(`ASK RESULTS;EVENTID=${eventId};HEATID=${heatId}`)
    }
  }

  /** TCP mode: push the full meet schedule (`<MEET>`) to Quantum on demand. */
  sendScheduleTcp(): void {
    if (this.mode !== 'tcp') return
    const xml = this.buildMeetXml()
    if (xml) this.sendTcp(xml)
  }

  /** TCP mode: query Quantum's loaded events/heats (`<ASKEVENTS />`). */
  askEventsTcp(): void {
    if (this.mode !== 'tcp') return
    this.sendTcp('<ASKEVENTS />')
  }

  // ── XML builders ────────────────────────────────────────────────────────────

  private buildEventXml(ev: ScheduleEvent, orderIndex: number, includeEntries: boolean): string {
    const order      = ev.order ?? orderIndex + 1
    const round      = ev.round ?? 'PRE'
    const genderAttr = ev.gender !== 'X' ? ` gender="${ev.gender}"` : ''
    const numAttr    = ev.eventNumber > 0 ? ` number="${ev.eventNumber}"` : ''
    const dayAttr    = daytimeAttr(ev)
    const statAttr   = ev.status  ? ` status="${ev.status}"`  : ''

    const swimstyleEl = swimstyleXml(ev, '      ')

    if (ev.heats.length === 0) {
      return [
        `    <EVENT eventid="${ev.eventId}"${dayAttr}${numAttr}${genderAttr} order="${order}" round="${round}"${statAttr}>`,
        swimstyleEl,
        `      <HEATS />`,
        `    </EVENT>`,
      ].join('\n')
    }

    // Non-swimming pairs (e.g. 10m / 12.5m Line Throw, distance < 25m with relaycount=2):
    // Quantum's LapsInfo.IsRaceRelay is false when there is no relay takeover lap, so
    // sending multiple <ATHLETE> tags hides the members behind the club code. Collapse
    // them into a single <ATHLETE> carrying the pair name ("Boucher/Fournier").
    const collapseRelayToPair = ev.distance > 0 && ev.distance < 25 && (ev.relayCount ?? 1) > 1
    const heatLines = ev.heats.map((h) => {
      const heatName  = xmlAttr(h.heatName ?? `Série ${h.heatNumber}`)
      const heatOrder = h.heatOrder ?? h.heatNumber
      if (!includeEntries) {
        return `        <HEAT heatid="${h.heatId}" name="${heatName}" number="${h.heatNumber}" order="${heatOrder}" />`
      }
      const entryLines = h.entries.map((e) => entryXml(e, '          ', collapseRelayToPair)).join('\n')
      return [
        `        <HEAT heatid="${h.heatId}" name="${heatName}" number="${h.heatNumber}" order="${heatOrder}">`,
        `          <ENTRIES>`,
        entryLines,
        `          </ENTRIES>`,
        `        </HEAT>`,
      ].join('\n')
    }).join('\n')

    return [
      `    <EVENT eventid="${ev.eventId}"${dayAttr}${numAttr}${genderAttr} order="${order}" round="${round}"${statAttr}>`,
      swimstyleEl,
      `      <HEATS>`,
      heatLines,
      `      </HEATS>`,
      `    </EVENT>`,
    ].join('\n')
  }

  /** `<MEET>` schedule XML for DH Splash TCP (`<ASKSCHEDULE />` reply).
   *  Quantum's SplashReadtcp clears Rounds, sets FirstHeatOffset=0, and subtracts
   *  1 from HEAT@number (`n = number - 1`) to index into the round's heat label
   *  map (`TextMap[n]`). Without `<ROUNDS>`, Quantum auto-fills `0, 1, 2, …`;
   *  providing `<ROUND heats="1 2 3 …" />` maps 0-based indices back to 1-based
   *  heat numbers in Quantum's UI. */
  buildMeetXml(): string {
    if (!this.schedule.length) return ''
    const roundMeta: Record<string, { title: string; one: string }> = {
      PRE: { title: 'Preliminaries', one: 'Prelim' },
      FIN: { title: 'Finals', one: 'Final' },
      TIM: { title: 'Timed Finals', one: 'Timed Final' },
      SEM: { title: 'Semifinals', one: 'Semifinal' },
    }
    const roundsUsed = Array.from(new Set(this.schedule.map((ev) => ev.round ?? 'PRE')))
    const maxHeatNum = Math.max(
      20,
      ...this.schedule.flatMap((ev) => ev.heats.map((h) => h.heatNumber)),
    )
    const heatLabels = Array.from({ length: maxHeatNum }, (_, i) => String(i + 1)).join(' ')
    const roundLines = roundsUsed.map((r) => {
      const m = roundMeta[r] ?? { title: r, one: r }
      return `        <ROUND round="${xmlAttr(r)}" roundtitle="${xmlAttr(m.title)}" roundone="${xmlAttr(m.one)}" heats="${heatLabels}" />`
    }).join('\n')
    const eventLines = this.schedule.map((ev, i) => this.buildEventXml(ev, i, false)).join('\n')
    return [
      '<MEET>',
      '  <SESSIONS>',
      '    <SESSION number="1">',
      '      <ROUNDS>',
      roundLines,
      '      </ROUNDS>',
      '      <EVENTS>',
      eventLines,
      '      </EVENTS>',
      '    </SESSION>',
      '  </SESSIONS>',
      '</MEET>',
    ].join('\n')
  }

  /** `<STARTLIST>` XML for the entire schedule, a single event, or a single heat. */
  buildStartListXml(eventId?: string, heatId?: string): string {
    if (eventId && heatId) {
      const h = this.findHeat(eventId, heatId)
      if (!h) {
        this.log('SENT', `(no reply: heat ${heatId} of event ${eventId} unknown)`)
        return ''
      }
      const round      = h.round ?? 'PRE'
      const heatName   = `Série ${h.heatNumber}`
      const collapseRelayToPair = h.distance > 0 && h.distance < 25 && (h.relayCount ?? 1) > 1
      const entryLines = h.entries.map((e) => entryXml(e, '            ', collapseRelayToPair)).join('\n')
      return [
        '<STARTLIST>',
        '  <EVENTS>',
        `    <EVENT eventid="${eventId}"${daytimeAttr(h)} gender="${h.gender}" number="${h.eventNumber}" order="0" round="${round}">`,
        swimstyleXml(h, '      '),
        '      <HEATS>',
        `        <HEAT heatid="${heatId}" name="${heatName}" number="${h.heatNumber}" order="${h.heatNumber}">`,
        '          <ENTRIES>',
        entryLines,
        '          </ENTRIES>',
        '        </HEAT>',
        '      </HEATS>',
        '    </EVENT>',
        '  </EVENTS>',
        '</STARTLIST>',
      ].join('\n')
    }

    if (eventId) {
      const idx = this.schedule.findIndex((e) => String(e.eventId) === eventId)
      if (idx === -1) {
        this.log('SENT', `(no reply: event ${eventId} unknown)`)
        return ''
      }
      const ev = this.schedule[idx]
      return [
        '<STARTLIST>',
        '  <EVENTS>',
        this.buildEventXml(ev, idx, true),
        '  </EVENTS>',
        '</STARTLIST>',
      ].join('\n')
    }

    if (!this.schedule.length) return ''
    const eventLines = this.schedule.map((ev, i) => this.buildEventXml(ev, i, true)).join('\n')
    return [
      '<STARTLIST>',
      '  <EVENTS>',
      eventLines,
      '  </EVENTS>',
      '</STARTLIST>',
    ].join('\n')
  }

  private buildSchedule(): string {
    const xml = this.buildStartListXml()
    if (!xml) return ''
    return ['SEND NAMES;START', xml, 'SEND NAMES;END'].join('\n')
  }

  /** The heat Quantum asked about: the last one sent with "→ Quantum" when it
   *  is that heat (freshest lanes), else the schedule's copy. Never another
   *  heat: Quantum files the reply under the heatid it asked for, so answering
   *  with the active heat's swimmers would give its heat N our id for heat M,
   *  and ASK RESULTS for M would then return heat N's times. */
  private findHeat(eventId: string, heatId: string): ActiveHeat | null {
    const a = this.activeHeat
    if (a && String(a.eventId) === eventId && String(a.heatId) === heatId) return a
    const ev = this.schedule.find((e) => String(e.eventId) === eventId)
    const h = ev?.heats.find((x) => String(x.heatId) === heatId)
    if (!ev || !h) return null
    return {
      eventId: ev.eventId, eventNumber: ev.eventNumber, heatId: h.heatId, heatNumber: h.heatNumber,
      gender: ev.gender, distance: ev.distance, round: ev.round, swimstyleName: ev.swimstyleName,
      daytime: ev.daytime,
      swimstyleId: ev.swimstyleId, swimstyleCode: ev.swimstyleCode, relayCount: ev.relayCount,
      entries: h.entries,
    }
  }

  private buildStartList(eventId: string, heatId: string): string {
    const xml = this.buildStartListXml(eventId, heatId)
    if (!xml) return ''
    return ['SEND NAMES;START', xml, 'SEND NAMES;END'].join('\n')
  }

  // ── TCP & UDP transport (DH Splash TCP) ─────────────────────────────────────

  private startTcp(): void {
    this.lastKeepAliveStatusKey = ''
    this.lastConnectedLabel = ''
    this.tcpDecoder.reset()
    this.startUdpKeepAlive()
    if (this.tcpHost && this.tcpHost !== 'auto' && this.tcpHost !== '255.255.255.255') {
      this.connectTcp(this.tcpHost, this.tcpPort)
    }
  }

  private connectTcp(host: string, port: number): void {
    if (this.tcpSocket) {
      this.tcpSocket.removeAllListeners()
      this.tcpSocket.destroy()
      this.tcpSocket = null
    }
    this.tcpConnected = false
    this.tcpDecoder.reset()
    if (this.tcpReconnectTimer) {
      clearTimeout(this.tcpReconnectTimer)
      this.tcpReconnectTimer = null
    }

    const socket = net.createConnection({ host, port })
    socket.setNoDelay(true)
    this.tcpSocket = socket

    socket.on('connect', () => {
      this.tcpConnected = true
      this.emitConnected(`Quantum (${host}:${port} TCP)`)
    })

    socket.on('data', (chunk: Buffer) => {
      const frames = this.tcpDecoder.push(chunk)
      for (const xml of frames) {
        this.log('RECEIVED', xml)
        this.handleTcpMessage(xml)
      }
    })

    socket.on('error', (err) => {
      console.error('[Quantum TCP] socket error:', err.message)
    })

    socket.on('close', () => {
      this.tcpConnected = false
      if (this.tcpSocket === socket) this.tcpSocket = null
      this.emitDisconnected()
      if (this.mode === 'tcp' && this.udpSocket) {
        this.tcpReconnectTimer = setTimeout(() => {
          this.tcpReconnectTimer = null
          if (this.mode === 'tcp' && this.udpSocket && !this.tcpSocket && host) {
            this.connectTcp(host, port)
          }
        }, TCP_RECONNECT_MS)
      }
    })
  }

  private sendTcp(xml: string): void {
    if (!this.tcpSocket || !this.tcpConnected) return
    try {
      this.tcpSocket.write(encodeQuantumTcpFrame(xml))
      this.emitActivity('tx')
      this.log('SENT', xml.split('\n')[0])
    } catch (e) {
      console.error('[Quantum TCP] write error:', e)
    }
  }

  private handleTcpMessage(raw: string): void {
    const xml = raw.trim()
    if (!xml) return
    this.emitActivity('rx')

    if (/^<ASKSCHEDULE\b/i.test(xml)) {
      const meet = this.buildMeetXml()
      if (meet) this.sendTcp(meet)
      return
    }

    if (/^<ASKRECORDS\b/i.test(xml)) {
      // Quantum's SplashReadtcp.ProcessXmlInfo checks xml.IndexOf("<RECORDLISTS>"),
      // so self-closing <RECORDLISTS /> throws ArgumentOutOfRangeException.
      let reply = '<RECORDLISTS></RECORDLISTS>'
      try {
        reply = buildQuantumRecordListsXml(getLocalDb())
      } catch (e) {
        console.error('[Quantum TCP] buildQuantumRecordListsXml failed:', e)
      }
      this.sendTcp(reply)
      return
    }

    if (/^<ASKNAMES\b/i.test(xml)) {
      const eventId = xml.match(/eventid="([^"]+)"/i)?.[1]
      const heatId  = xml.match(/heatid="([^"]+)"/i)?.[1]
      const response = this.buildStartListXml(eventId, heatId)
      if (response) this.sendTcp(response)
      return
    }

    if (/^<HEATRESULTS\b/i.test(xml)) {
      const parsed = parseQuantumResults(xml)
      if (parsed) {
        if (!parsed.heatId) parsed.heatId = this.lastAskedHeatId
        void this.emitResult(parsed)
      } else {
        this.webContents?.send('quantum:results-not-found', { heatId: this.lastAskedHeatId })
      }
      return
    }
  }

  private startUdpKeepAlive(): void {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    this.udpSocket = sock

    const decoder = new QuantumFrameDecoder()
    sock.on('message', (msg: Buffer, rinfo) => {
      decoder.reset()
      const frames = decoder.push(msg)
      for (const xml of frames) {
        this.handleUdpKeepAlive(xml, rinfo.address)
      }
    })

    sock.on('error', (err) => {
      console.error('[Quantum UDP] socket error:', err.message)
    })

    sock.bind(this.udpListenPort, '0.0.0.0', () => {
      const isBroadcast = !this.tcpHost || this.tcpHost === 'auto' || this.tcpHost === '255.255.255.255'
      if (isBroadcast) {
        try { sock.setBroadcast(true) } catch { /* ignore */ }
      }
      const frame = encodeQuantumTcpFrame('<KEEPALIVE />')
      let lastTargetsKey = ''
      const sendPoll = () => {
        if (!this.udpSocket) return
        const targets = isBroadcast ? getUdpBroadcastTargets() : [this.tcpHost]
        const key = targets.join(',')
        if (key !== lastTargetsKey) {
          lastTargetsKey = key
          console.log(`[Quantum UDP] polling ${targets.join(', ')} on :${this.udpSendPort} (listening :${this.udpListenPort})`)
        }
        for (const targetHost of targets) {
          sock.send(frame, this.udpSendPort, targetHost, (err) => {
            if (err) console.error(`[Quantum UDP] send error (${targetHost}:${this.udpSendPort}):`, err.message)
          })
        }
      }
      sendPoll()
      this.keepAliveTimer = setInterval(sendPoll, KEEPALIVE_INTERVAL_MS)
    })
  }

  private handleUdpKeepAlive(xml: string, remoteAddress: string): void {
    const ka = parseQuantumKeepAlive(xml)
    if (!ka) return

    // Prefer the packet's actual source IP over <IPADDRESS ip="..."> because
    // a multi-homed Quantum host (e.g. WSL/Docker/VPN/dual-NIC) may advertise
    // an unreachable adapter IP while remoteAddress is guaranteed reachable.
    const cleanRemote = remoteAddress.replace(/^::ffff:/, '')
    const discoveredHost = cleanRemote || ka.ip
    const discoveredPort = ka.port || this.tcpPort
    if (!this.tcpSocket && discoveredHost) {
      console.log(`[Quantum UDP] discovered ${discoveredHost}:${discoveredPort} (advertised ${ka.ip || 'none'})`)
      this.tcpHost = discoveredHost
      this.tcpPort = discoveredPort
      this.connectTcp(discoveredHost, discoveredPort)
    }

    const parts = [ka.name || 'Quantum', ka.version].filter(Boolean).join(' ')
    const roleTag = ka.role ? ` · ${ka.role}` : ''
    this.emitConnected(`${parts} (TCP${roleTag})`)

    if (ka.eventId && ka.heatId && (ka.status === 'READY' || ka.status === 'OFFICIAL')) {
      const key = `${ka.eventId}|${ka.heatId}|${ka.status}`
      if (key !== this.lastKeepAliveStatusKey) {
        this.lastKeepAliveStatusKey = key
        this.webContents?.send('quantum:heat-status', {
          eventId: ka.eventId,
          heatId: ka.heatId,
          status: ka.status,
        })
        if (ka.status === 'OFFICIAL') {
          this.askResults(ka.eventId, ka.heatId)
        }
      }
    }
  }

  private emitConnected(label: string): void {
    this.connected = true
    if (label !== this.lastConnectedLabel) {
      this.lastConnectedLabel = label
      this.webContents?.send('quantum:connected', label)
    }
  }

  private emitDisconnected(): void {
    if (!this.connected) return
    this.connected = false
    this.lastConnectedLabel = ''
    this.webContents?.send('quantum:disconnected')
  }

  private emitActivity(direction: 'tx' | 'rx'): void {
    const now = Date.now()
    if (now - this.lastActivityEmitAt < 120) return
    this.lastActivityEmitAt = now
    this.webContents?.send('quantum:activity', { direction })
  }

  // ── File I/O (DH Splash File protocol) ──────────────────────────────────────

  private get sendFile(): string    { return join(this.folder!, 'splash_send.txt') }
  private get receiveFile(): string { return join(this.folder!, 'splash_receive.txt') }

  /** Quantum reads splash_send.txt then deletes it; writing again before that
   *  would overwrite an unread message (e.g. the heartbeat clobbering an
   *  ASK RESULTS), so messages wait in the outbox until the file is gone. */
  private queue(content: string): void {
    if (!this.folder) return
    this.outbox.push(content)
    this.flush()
  }

  private flush(): void {
    if (!this.folder || !this.outbox.length) return
    try {
      // Quantum notices splash_send.txt through a file watcher: a file written
      // while Quantum was closed is never read and never deleted. Past a few
      // seconds, write over it so the queue can't stay blocked behind it.
      // Only our own message (or a heartbeat left by a previous run) is
      // overwritten, never a file someone else put there.
      if (existsSync(this.sendFile)) {
        if (Date.now() - this.lastWriteAt < STALE_SEND_MS) return
        const pending = decodeCp1252(readFileSync(this.sendFile))
        if (pending !== this.lastWritten && pending !== VERSION_STRING) return
      }
      const msg = this.outbox.shift()!
      writeFileSync(this.sendFile, encodeCp1252(msg))
      this.lastWriteAt = Date.now()
      this.lastWritten = msg
      if (!msg.startsWith('VERSION;')) {
        this.emitActivity('tx')
        this.log('SENT', msg.split('\n')[0])
      }
    } catch (e) { console.error('[Quantum] write error:', e) }
  }

  private read(): string {
    if (!this.folder) return ''
    try {
      if (!existsSync(this.receiveFile)) return ''
      const content = decodeCp1252(readFileSync(this.receiveFile))
      if (content.trim()) {
        writeFileSync(this.receiveFile, '', 'utf8')
        return content
      }
    } catch (e) { console.error('[Quantum] read error:', e) }
    return ''
  }

  // ── File message handler ────────────────────────────────────────────────────

  private handle(content: string): void {
    const lines = content.split(/\r?\n/)
    const hasData = lines.some((l) => {
      const t = l.trim()
      return t.length > 0 && !t.startsWith('VERSION;')
    })
    if (hasData) this.emitActivity('rx')

    for (const line of lines) {
      const t = line.trim()
      if (!t) continue

      if (t.startsWith('VERSION;')) {
        this.connected = true
        this.lastConnectedLabel = t
        this.webContents?.send('quantum:connected', t)
        continue
      }

      if (t.startsWith('ASK NAMES')) {
        if (t.includes(';')) {
          const eventId = t.match(/EVENTID=(\d+)/i)?.[1] ?? '0'
          const heatId  = t.match(/HEATID=(\d+)/i)?.[1]  ?? '0'
          const response = this.buildStartList(eventId, heatId)
          if (response) this.queue(response)
        } else {
          const response = this.buildSchedule()
          if (response) this.queue(response)
        }
        continue
      }

      if (t.startsWith('STATUS;')) {
        const eventId = t.match(/EVENTID=(\d+)/i)?.[1]
        const heatId  = t.match(/HEATID=(\d+)/i)?.[1]
        const status  = t.match(/;(READY|OFFICIAL)$/i)?.[1]?.toUpperCase()
        if (eventId && heatId && status) {
          this.webContents?.send('quantum:heat-status', { eventId, heatId, status })
          // A heat made official in Quantum: fetch its results right away.
          if (status === 'OFFICIAL') this.askResults(eventId, heatId)
        }
        continue
      }

      if (t.startsWith('SEND RESULTS;NOT FOUND')) {
        this.webContents?.send('quantum:results-not-found', { heatId: this.lastAskedHeatId })
        continue
      }
    }

    if (content.includes('SEND RESULTS;START') && content.includes('SEND RESULTS;END')) {
      const parsed = parseQuantumResults(content)
      if (parsed) {
        if (!parsed.heatId) parsed.heatId = this.lastAskedHeatId
        void this.emitResult(parsed)
      }
    }
  }

  private poll(): void {
    this.flush()
    const content = this.read()
    if (!content) return
    if (!/^\s*VERSION;[^\n]*\s*$/.test(content)) this.log('RECEIVED', content)
    this.handle(content)
  }

  /** Traffic except heartbeats goes to quantum.log in the Quantum folder, so a
   *  message can be inspected after the bridge consumed it. */
  private log(direction: 'SENT' | 'RECEIVED', text: string): void {
    if (!this.folder) return
    try {
      appendFileSync(join(this.folder, 'quantum.log'),
        `[${new Date().toISOString()}] ${direction}\n${text}\n`, 'utf8')
    } catch { /* logging only */ }
  }

  private startFile(): void {
    this.outbox = []
    this.queue(VERSION_STRING)
    this.pollTimer    = setInterval(() => this.poll(), 150)
    this.heartbeatTimer = setInterval(() => {
      if (!this.outbox.length) this.queue(VERSION_STRING)
    }, 6000)
  }

  stop(): void {
    if (this.pollTimer)     { clearInterval(this.pollTimer);     this.pollTimer     = null }
    if (this.heartbeatTimer){ clearInterval(this.heartbeatTimer); this.heartbeatTimer = null }
    if (this.keepAliveTimer){ clearInterval(this.keepAliveTimer); this.keepAliveTimer = null }
    if (this.tcpReconnectTimer) { clearTimeout(this.tcpReconnectTimer); this.tcpReconnectTimer = null }
    if (this.tcpSocket) {
      this.tcpSocket.removeAllListeners()
      this.tcpSocket.destroy()
      this.tcpSocket = null
    }
    this.tcpConnected = false
    this.active = false
    if (this.udpSocket) {
      this.udpSocket.removeAllListeners()
      try { this.udpSocket.close() } catch { /* ignore */ }
      this.udpSocket = null
    }
    this.lastKeepAliveStatusKey = ''
    this.lastConnectedLabel = ''
    this.connected = false
    this.session = null
  }

  destroy(): void {
    this.stop()
    this.webContents = null
  }
}
