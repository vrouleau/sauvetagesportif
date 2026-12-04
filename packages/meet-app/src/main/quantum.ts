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
import type { WebContents } from 'electron'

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
  relayCount?: number
  heats: Array<{
    heatId: number
    heatNumber: number
    heatName?: string   // "Série 1"
    heatOrder?: number
    entries: ScheduleEntry[]
  }>
}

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

function entryXml(e: ScheduleEntry, indent: string): string {
  const entrytime = toQuantumTime(e.entryTime)
  const clubname  = (e.clubCode || e.clubName || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const relayLegs = (e.relayMembers ?? []).filter((m) => m.athleteId && m.athleteId > 0)
  if (relayLegs.length > 1) {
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
  const firstname = e.firstName.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const lastname  = e.lastName.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  return [
    `${indent}<ENTRY lane="${e.lane}" entrytime="${entrytime}" clubname="${clubname}" code="${e.clubCode}">`,
    `${indent}  <ATHLETE firstname="${firstname}" lastname="${lastname}"` +
      (e.birthdate ? ` birthdate="${e.birthdate}"` : '') +
      (e.gender    ? ` gender="${e.gender}"`        : '') +
      ` nation="${e.nation}" athleteid="${e.athleteId}">`,
    `${indent}    <HANDICAP />`,
    `${indent}  </ATHLETE>`,
    `${indent}</ENTRY>`,
  ].join('\n')
}

// ── Encoding ─────────────────────────────────────────────────────────────────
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

const VERSION_STRING = 'VERSION;SPLASH Meet Manager 11.84087'
/** splash_send.txt unread for this long = Quantum missed it (see flush). */
const STALE_SEND_MS = 3000

// ── Result parser ────────────────────────────────────────────────────────────

/** Parses Quantum's `SEND RESULTS;START … SEND RESULTS;END` reply. */
export function parseQuantumResults(content: string): QuantumResult | null {
  const startIdx = content.indexOf('SEND RESULTS;START')
  const endIdx   = content.indexOf('SEND RESULTS;END')
  if (startIdx === -1 || endIdx === -1) return null

  const xml = content.slice(startIdx + 'SEND RESULTS;START'.length, endIdx)

  // Extract heatid from <HEAT heatid="N" ...>
  const heatId = parseInt(xml.match(/<HEAT[^>]*heatid="(\d+)"/i)?.[1] ?? '0')

  const results: QuantumResult['results'] = []
  // `\s` after the tag name: `<RESULT` must not match the `<RESULTS>` wrapper,
  // which would swallow the first lane's RESULT.
  const resultPattern = /<RESULT(\s[^>]*?)\/>|<RESULT(\s[^>]*)>([\s\S]*?)<\/RESULT>/gi
  let m: RegExpExecArray | null
  while ((m = resultPattern.exec(xml)) !== null) {
    const attrs = m[1] ?? m[2] ?? ''
    const inner = m[3] ?? ''

    const lane         = parseInt(attrs.match(/lane="(\d+)"/i)?.[1] ?? '0')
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
      const dist = parseInt(sa.match(/distance="(\d+)"/i)?.[1] ?? '0')
      const st   = sa.match(/swimtime="([^"]+)"/i)?.[1] ?? ''
      if (dist && st) splits.push({ distance: dist, swimtime: st })
    }
    results.push({ lane, swimtime, reactiontime, status, splits, backuptimes })
  }
  return results.length ? { heatId, results } : null
}

// ── QuantumBridge ─────────────────────────────────────────────────────────────

export class QuantumBridge {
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

  constructor(webContents: WebContents) {
    this.webContents = webContents
  }

  configure(folder: string): void {
    this.stop()
    this.folder = folder
    this.start()
  }

  setActiveHeat(heat: ActiveHeat): void {
    this.activeHeat = heat
  }

  setSchedule(events: ScheduleEvent[]): void {
    this.schedule = events
  }

  /** Quantum never pushes results: the meet manager asks with
   *  `ASK RESULTS;EVENTID=n;HEATID=n` (Quantum splits on ';' and takes the
   *  text after '=' of fields 1 and 2), and Quantum answers with
   *  `SEND RESULTS;START … SEND RESULTS;END` or `SEND RESULTS;NOT FOUND`. */
  askResults(eventId: number | string, heatId: number | string): void {
    this.lastAskedHeatId = Number(heatId) || 0
    this.queue(`ASK RESULTS;EVENTID=${eventId};HEATID=${heatId}`)
  }

  // ── XML builders ────────────────────────────────────────────────────────────

  private buildSchedule(): string {
    if (!this.schedule.length) return ''

    const eventLines = this.schedule.map((ev, i) => {
      const order      = ev.order ?? i + 1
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

      const heatLines = ev.heats.map((h) => {
        const heatName  = h.heatName  ?? `Série ${h.heatNumber}`
        const heatOrder = h.heatOrder ?? h.heatNumber
        const entryLines = h.entries.map((e) => entryXml(e, '          ')).join('\n')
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
    }).join('\n')

    return [
      'SEND NAMES;START',
      '<STARTLIST>',
      '  <EVENTS>',
      eventLines,
      '  </EVENTS>',
      '</STARTLIST>',
      'SEND NAMES;END',
    ].join('\n')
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
    const h = this.findHeat(eventId, heatId)
    if (!h) {
      this.log('SENT', `(no reply: heat ${heatId} of event ${eventId} unknown)`)
      return ''
    }

    const round     = h.round ?? 'PRE'
    const heatName  = `Série ${h.heatNumber}`
    const entryLines = h.entries.map((e) => entryXml(e, '            ')).join('\n')

    return [
      'SEND NAMES;START',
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
      'SEND NAMES;END',
    ].join('\n')
  }


  // ── File I/O ─────────────────────────────────────────────────────────────────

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
      if (!msg.startsWith('VERSION;')) this.log('SENT', msg.split('\n')[0])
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

  // ── Message handler ──────────────────────────────────────────────────────────

  private handle(content: string): void {
    const lines = content.split(/\r?\n/)
    for (const line of lines) {
      const t = line.trim()
      if (!t) continue

      if (t.startsWith('VERSION;')) {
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
        this.webContents?.send('quantum:result', parsed)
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
    try {
      appendFileSync(join(this.folder!, 'quantum.log'),
        `[${new Date().toISOString()}] ${direction}\n${text}\n`, 'utf8')
    } catch { /* logging only */ }
  }

  private start(): void {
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
  }

  destroy(): void {
    this.stop()
    this.webContents = null
  }
}