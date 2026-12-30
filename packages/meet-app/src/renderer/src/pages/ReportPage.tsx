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

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { msToDisplay as msToDisplayShared } from '@shared/logic/timeFormat'
import { useLang } from '@shared/context/LangContext'
import { translations } from '@shared/i18n'
import { eventDisplayName } from '@shared/logic/eventName'
import type { HeatListSession, HeatListEvent, Session, AgeGroup } from '../data/mockData'

// Local aliases matching the IPC return shapes (structurally compatible)
type HeatListSessionRow = HeatListSession
type HeatListEventRow = HeatListEvent
type SessionRow = Session
type AgeGroupRow = AgeGroup

// ── API helpers ───────────────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dbApi = () => (window as any).api?.db
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const reportApi = () => (window as any).api?.report

// ── Types ─────────────────────────────────────────────────────────────────────

interface MeetInfo { name: string; city: string; nation: string }

interface FlatItem {
  key: string
  type: 'session' | 'event'
  id: number          // sessionId or eventId
  sessionId: number
  label: string
  isAdmin: boolean
}

interface ReportEventSection {
  eventId: number
  eventNumber: number
  eventName: string     // style name only
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  gender: 'M' | 'F' | 'X' | 'ALL'
  ageMin: number
  ageMax: number | null
  sessionDate: string   // YYYY-MM-DD
  scheduledTime: string // HH:MM or ''
  effectiveTime?: string // H:MM or undefined
  officialAt?: string   // H:MM or undefined
  heats: HeatListEventRow['heats']
  /** Final events: reserves not seeded in a lane (shown after each age group's finals) */
  reserves?: HeatListEventRow['reserves']
}

/**
 * Reserves to print after heat `idx` of `heats`: those of its age group, once the age group's last
 * heat is reached. Index -1 returns reserves whose age group matches no heat (printed at the end).
 */
function reservesAfterHeat(s: ReportEventSection, idx: number): NonNullable<ReportEventSection['reserves']> {
  const reserves = s.reserves ?? []
  if (reserves.length === 0) return []
  const heats = s.heats.filter(h => h.entries.length > 0)
  if (idx === -1) {
    const groups = new Set(heats.map(h => h.ageGroupName ?? ''))
    return reserves.filter(r => !groups.has(r.category))
  }
  const heat = heats[idx]
  if (!heat) return []
  const next = heats[idx + 1]
  if (next && (next.ageGroupName ?? '') === (heat.ageGroupName ?? '')) return []
  return reserves.filter(r => r.category === (heat.ageGroupName ?? ''))
}

/**
 * Short phase tag appended to event headers. Prelim and final can share the
 * same event number (Splash convention), so once a Timed Final has been split
 * into a Prelim + Final pair, reports need this to tell the two sections apart.
 * Omitted for single-round (Timed Final) events since there's no ambiguity.
 */
/** Language of the report being generated (set from the UI language on each render). */
let reportLang: 'fr' | 'en' = 'fr'
const tx = (fr: string, en: string): string => (reportLang === 'en' ? en : fr)

function phaseTag(phase: 'Finale' | 'Eliminatoire' | 'Finale directe'): string {
  if (phase === 'Eliminatoire') return tx('&nbsp;(&Eacute;lim.)', '&nbsp;(Prelim.)')
  if (phase === 'Finale') return tx('&nbsp;(Finale)', '&nbsp;(Final)')
  return ''
}

type ReportType = 'heatList' | 'startList' | 'timingSheets' | 'blankTimingSheets' | 'positionSheets' | 'marshallingSheets' | 'combinedResults' | 'beachNumbers' | 'entriesByEvent' | 'pointStandings' | 'resultsList' | 'brokenRecords'

/** Reports that need no event selection to generate */
const NO_SELECTION_REPORTS: ReportType[] = ['beachNumbers', 'blankTimingSheets']

const REPORT_LABELS: Record<'fr' | 'en', Record<ReportType, string>> = {
  fr: {
    heatList: 'Liste des Séries',
    startList: 'Fiche de Départs',
    timingSheets: 'Fiches Chrono',
    blankTimingSheets: 'Fiches Chrono Vierges',
    positionSheets: 'Fiches positions',
    marshallingSheets: 'Présences marshalling',
    entriesByEvent: 'Liste des inscriptions par épreuves',
    resultsList: 'Liste des Résultats',
    brokenRecords: 'Nouveaux records par discipline',
    combinedResults: 'Résultat Combiné',
    pointStandings: 'Classement au points',
    beachNumbers: 'Identifiants plage',
  },
  en: {
    heatList: 'Heat List',
    startList: 'Start Sheet',
    timingSheets: 'Timing Sheets',
    blankTimingSheets: 'Blank Timing Sheets',
    positionSheets: 'Position Sheets',
    marshallingSheets: 'Marshalling Check-in',
    entriesByEvent: 'Entries by Event',
    resultsList: 'Results List',
    brokenRecords: 'Broken Records by Event',
    combinedResults: 'Combined Results',
    pointStandings: 'Point Standings',
    beachNumbers: 'Beach Numbers',
  },
}

// ── HTML generator ────────────────────────────────────────────────────────────

/**
 * Time column of the heat list: always the entry (seed) time, like Splash's "Liste des séries" --
 * it is a start list, so it never shows the swum result, even once the event has been run.
 * 'NT' when there is none.
 */
function heatListTime(e: { entryTime?: string }): string {
  return e.entryTime || 'NT'
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/ /g, '&nbsp;')
}

/** Same wording as the meet tab (shared i18n); a negative bound means open ("10 ans et moins"). */
function formatAgeRange(minAge: number, maxAge: number | null): string {
  return translations[reportLang].events.ageRangeLabel(
    minAge < 0 ? null : minAge, maxAge == null || maxAge < 0 ? null : maxAge, '')
}

function genderPrefix(gender: 'M' | 'F' | 'X' | 'ALL', minAge: number): string {
  const adult = minAge >= 15
  if (gender === 'ALL') return tx('Tous', 'All')
  if (gender === 'X') return adult ? tx('Mixte', 'Mixed') : tx('Tous', 'All')
  if (gender === 'F') return adult ? tx('Dames', 'Women') : tx('Filles', 'Girls')
  return adult ? tx('Messieurs', 'Men') : tx('Garçons', 'Boys')
}

/** "AN" column of the heat list (Splash): two-digit birth year, blank for relay teams. */
function birthYear2(birthYear: number): string {
  return birthYear ? String(birthYear % 100).padStart(2, '0') : ''
}

/** Age group name as Splash prints it in headings: "15-18" -> "15 - 18 ans", "19-+" -> "19 ans et plus". */
function groupLabel(name: string | undefined): string {
  if (!name) return ''
  const m = /^(\d+)-(\d+|\+)$/.exec(name.trim())
  if (!m) return name
  return formatAgeRange(Number(m[1]), m[2] === '+' ? null : Number(m[2]))
}

/** Heat heading: "Série 3 de 5", or for a final heat "Finale, 15 - 18 ans" (letter added when the age group has several finals). */
function heatTitle(s: ReportEventSection, heat: ReportEventSection['heats'][number], totalHeats: number): string {
  if (!heat.finalCode) return `${tx('S&eacute;rie', 'Heat')}&nbsp;${heat.number}&nbsp;${tx('de', 'of')}&nbsp;${totalHeats}`
  const sameGroup = s.heats.filter(h => h.finalCode && (h.ageGroupName ?? '') === (heat.ageGroupName ?? '') && h.entries.length > 0)
  const letter = sameGroup.length > 1 ? '&nbsp;' + esc(heat.finalCode) : ''
  const grp = groupLabel(heat.ageGroupName)
  return `${tx('Finale', 'Final')}${letter}${grp ? ',&nbsp;' + esc(grp) : ''}`
}

// ── PDF header info (passed to main process for displayHeaderFooter) ─────────

export interface PdfHeaderInfo {
  line1: string   // meet name
  line2: string   // city + date range
  today: string   // formatted date for footer
}

/** Single header/footer definition shared by every report except the timing sheets:
 *  line 1 = "meet name — report name", line 2 = city + date range. */
function buildPdfHeaderInfo(meetInfo: MeetInfo, sections: ReportEventSection[], reportType: ReportType): PdfHeaderInfo {
  const dates = [...new Set(sections.map(s => s.sessionDate).filter(Boolean))].sort()
  const dateRange = dates.length > 1
    ? `${dates[0]} - ${dates[dates.length - 1]}`
    : (dates[0] ?? '')
  return {
    line1: `${meetInfo.name || tx('Compétition', 'Meet')} — ${REPORT_LABELS[reportLang][reportType]}`,
    line2: `${meetInfo.city ?? ''}${dateRange ? (meetInfo.city ? ', ' : '') + dateRange : ''}`,
    today: new Date().toLocaleDateString('fr-CA'),
  }
}

// ── PDF / Print generator (no TOC, no links, one <tr> per entry) ─────────────

function generatePdfHtml(
  sections: ReportEventSection[],
): string {
  function buildEventHtml(s: ReportEventSection): string {
    const totalHeats = s.heats.length
    const prefix = genderPrefix(s.gender, s.ageMin)
    const centerName = s.gender === 'X'
      ? esc(s.eventName)
      : `${esc(prefix)},&nbsp;${esc(s.eventName)}`
    const ageRange = esc(formatAgeRange(s.ageMin, s.ageMax))
    const dateTimeStr = [s.sessionDate, s.scheduledTime].filter(Boolean).join(' - ')
    let html = `<div class="ev">
<table width="100%" cellspacing="0" cellpadding="0" border="0">
<tr valign="top">
  <td width="20%">${tx('&Eacute;preuve', 'Event')} ${s.eventNumber}${phaseTag(s.phase)}</td>
  <td width="50%" align="center">${centerName}</td>
  <td width="30%" align="right">${ageRange}</td>
</tr>
<tr valign="top">
  <td colspan="2">${esc(dateTimeStr)}</td>
  <td align="right">${tx('Liste des s&eacute;ries', 'Heat list')}</td>
</tr>
</table>
<hr class="ev-rule">
<table width="100%" cellspacing="0" cellpadding="0" border="0">
<tr>
  <td width="2%"><em class="f8">Ex</em></td><td width="1%"></td><td width="3%"></td><td width="1%"></td><td width="32%"></td>
  <td width="5%"><em class="f8">AN</em></td>
  <td width="35%"></td><td width="20%"></td><td width="1%"></td>
</tr>
</table>
`
    const reserveBlock = (rows: NonNullable<ReportEventSection['reserves']>): string => {
      if (rows.length === 0) return ''
      return `<div class="hb">
<div class="hl">${tx('R&eacute;serves', 'Reserves')}${rows[0].category ? ',&nbsp;' + esc(groupLabel(rows[0].category)) : ''}</div>
<table width="100%" cellspacing="0" cellpadding="0" border="0">
${rows.map(e => `<tr>
  <td width="2%">${e.handicapex ? esc(e.handicapex) : ''}</td>
  <td width="1%"></td>
  <td width="3%"></td>
  <td width="1%"></td>
  <td width="32%">${esc(e.firstName ? e.lastName + ', ' + e.firstName : e.lastName)}</td>
  <td width="5%">${birthYear2(e.birthYear)}</td>
  <td width="35%">${esc(e.clubName || e.clubCode)}</td>
  <td width="20%" align="right">${esc(e.entryTime ?? "")}</td>
  <td width="1%"></td>
</tr>`).join('\n')}
</table>
</div>
`
    }
    const printable = s.heats.filter(h => h.entries.length > 0)
    printable.forEach((heat, idx) => {
      const sorted = [...heat.entries].sort((a, b) => a.lane - b.lane)
      html += `<div class="hb">
<div class="hl">${heatTitle(s, heat, totalHeats)}</div>
<table width="100%" cellspacing="0" cellpadding="0" border="0">
${sorted.map(e => {
  const age = birthYear2(e.birthYear)
  const t = heatListTime(e)
  const ex = e.handicapex ? esc(e.handicapex) : ''
  return `<tr>
  <td width="2%">${ex}</td>
  <td width="1%"></td>
  <td width="3%" align="right">${e.lane}</td>
  <td width="1%"></td>
  <td width="32%">${esc(e.lastName + ', ' + e.firstName)}</td>
  <td width="5%">${age}</td>
  <td width="35%">${esc(e.clubName || e.clubCode)}</td>
  <td width="20%" align="right">${esc(t)}</td>
  <td width="1%"></td>
</tr>`
}).join('\n')}
</table>
</div>
`
      html += reserveBlock(reservesAfterHeat(s, idx))
    })
    html += reserveBlock(reservesAfterHeat(s, -1))

    html += `</div>\n`
    return html
  }

  const eventsHtml = sections.map(buildEventHtml).join('\n')

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
.f8 { font-size: 7.5pt; }
body { margin: 0; padding: 0; }
.ev { margin-bottom: 10pt; }
hr.ev-rule { border: none; border-top: 1px solid black; margin: 2px 0 4px 0; }
.hb { break-inside: avoid; page-break-inside: avoid; margin-bottom: 8pt; }
.hl { text-decoration: underline; margin-bottom: 2pt; }
@page { size: Letter portrait; }
</style>
</head>
<body>
<center>
${eventsHtml}
</center>
</body>
</html>`
}

// ── Start List (Fiche de Départs) PDF generator ──────────────────────────────

/** Rows-per-page capacity (tunable). Accounts for page header taking ~3 rows. */
const STARTLIST_ROWS_PER_PAGE = 36

interface StartListLaneEvent {
  eventNumber: number
  eventName: string
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  gender: 'M' | 'F' | 'X' | 'ALL'
  ageMin: number
  ageMax: number | null
  sessionDate: string
  scheduledTime: string
  /** Heats that have an entry in this lane */
  heats: Array<{
    heatNumber: number
    totalHeats: number
    lastName: string
    firstName: string
    birthYear: number
    clubCode: string
    entryTime: string
  }>
}

/**
 * Compute how many "rows" an event occupies for a given lane.
 * Always at least 1 row for the event header (even if no swimmer in this lane).
 * Plus 1 row per heat entry.
 */
function eventRowCount(ev: StartListLaneEvent): number {
  return 1 + ev.heats.length
}

/**
 * Build per-lane event data from the report sections.
 */
function buildLaneData(
  sections: ReportEventSection[],
  laneMin: number,
  laneMax: number,
): Map<number, StartListLaneEvent[]> {
  const laneData = new Map<number, StartListLaneEvent[]>()
  for (let lane = laneMin; lane <= laneMax; lane++) {
    const events: StartListLaneEvent[] = []
    for (const section of sections) {
      const laneHeats: StartListLaneEvent['heats'] = []
      for (const heat of section.heats) {
        const entry = heat.entries.find(e => e.lane === lane)
        if (entry) {
          laneHeats.push({
            heatNumber: heat.number,
            totalHeats: section.heats.length,
            lastName: entry.lastName,
            firstName: entry.firstName,
            birthYear: entry.birthYear,
            clubCode: entry.clubCode || entry.clubName,
            entryTime: entry.status ? entry.status : (entry.entryTime ?? 'NT'),
          })
        }
      }
      events.push({
        eventNumber: section.eventNumber,
        eventName: section.eventName,
        phase: section.phase,
        gender: section.gender,
        ageMin: section.ageMin,
        ageMax: section.ageMax,
        sessionDate: section.sessionDate,
        scheduledTime: section.scheduledTime,
        heats: laneHeats,
      })
    }
    laneData.set(lane, events)
  }
  return laneData
}

/**
 * Compute synchronized page breaks.
 *
 * Algorithm: walk through events one by one. For each event, compute its row
 * count for EVERY lane (always >= 1 since we print the header even if empty).
 * Accumulate rows per lane. As soon as ANY lane would overflow the page
 * capacity by adding the next event, ALL lanes page-break.
 */
function computePageBreaks(
  laneData: Map<number, StartListLaneEvent[]>,
): number[] {
  if (laneData.size === 0) return []

  const numEvents = laneData.values().next().value!.length
  const lanes = [...laneData.values()]

  const pageBreaks: number[] = []
  const rowsOnPage = new Array(lanes.length).fill(0)

  for (let i = 0; i < numEvents; i++) {
    const eventRows = lanes.map(events => eventRowCount(events[i]))

    let wouldOverflow = false
    for (let l = 0; l < lanes.length; l++) {
      if (rowsOnPage[l] > 0 && rowsOnPage[l] + eventRows[l] > STARTLIST_ROWS_PER_PAGE) {
        wouldOverflow = true
        break
      }
    }

    if (wouldOverflow) {
      pageBreaks.push(i)
      for (let l = 0; l < lanes.length; l++) {
        rowsOnPage[l] = eventRows[l]
      }
    } else {
      for (let l = 0; l < lanes.length; l++) {
        rowsOnPage[l] += eventRows[l]
      }
    }
  }

  return pageBreaks
}

/**
 * Per-lane merge pass: given the global page breaks, determine which breaks
 * this lane actually needs. If two consecutive pages can be combined for THIS
 * lane without overflowing, merge them (skip the break).
 */
function mergeLanePageBreaks(
  events: StartListLaneEvent[],
  globalBreaks: number[],
): number[] {
  if (globalBreaks.length === 0) return []

  const boundaries = [0, ...globalBreaks, events.length]
  const merged: number[] = []

  let p = 0
  while (p < boundaries.length - 1) {
    const pageStart = boundaries[p]

    // Try to merge with the next page
    if (p + 2 < boundaries.length) {
      const nextEnd = boundaries[p + 2]
      // Compute total rows for this lane across both pages
      let total = 0
      for (let i = pageStart; i < nextEnd; i++) {
        total += eventRowCount(events[i])
      }

      if (total <= STARTLIST_ROWS_PER_PAGE) {
        // Merge: remove the boundary between them
        boundaries.splice(p + 1, 1)
        // Don't advance — try to merge again with the next page
        continue
      }
    }

    // Can't merge — keep the break
    if (p + 1 < boundaries.length - 1) {
      merged.push(boundaries[p + 1])
    }
    p++
  }

  return merged
}

function generateStartListPdfHtml(
  sections: ReportEventSection[],
  laneMin: number,
  laneMax: number,
  meetInfo: MeetInfo,
): string {
  const laneData = buildLaneData(sections, laneMin, laneMax)
  const globalBreaks = computePageBreaks(laneData)
  const currentYear = new Date().getFullYear()

  let html = ''

  for (let lane = laneMin; lane <= laneMax; lane++) {
    const events = laneData.get(lane)!

    // Per-lane merge: collapse pages that fit for this lane
    const laneBreaks = mergeLanePageBreaks(events, globalBreaks)
    const laneBreakSet = new Set(laneBreaks)
    const totalPages = 1 + laneBreaks.length
    let pageNum = 1

    // Lane start (page break between lanes, not before first)
    if (html.length > 0) {
      html += `<div class="lane-break"></div>\n`
    }

    // Page header for first page of this lane
    html += buildStartListPageHeader(meetInfo, lane, pageNum, totalPages)

    for (let i = 0; i < events.length; i++) {
      // Check if we need a page break before this event
      if (laneBreakSet.has(i)) {
        pageNum++
        html += `<div class="page-break"></div>\n`
        html += buildStartListPageHeader(meetInfo, lane, pageNum, totalPages)
      }

      const ev = events[i]
      const prefix = genderPrefix(ev.gender, ev.ageMin)
      const evLabel = ev.gender === 'X'
        ? esc(ev.eventName)
        : `${esc(prefix)}, ${esc(ev.eventName)}`
      const ageRange = esc(formatAgeRange(ev.ageMin, ev.ageMax))
      const dateTimeStr = [ev.sessionDate, ev.scheduledTime].filter(Boolean).join(' - ')

      // Always print event header (even if no swimmer in this lane)
      html += `<div class="sl-event">
<table width="100%" cellspacing="0" cellpadding="0" border="0">
<tr>
  <td width="15%">&Eacute;pr. ${ev.eventNumber}${phaseTag(ev.phase)}</td>
  <td width="55%">${evLabel}</td>
  <td width="30%" align="right">${ageRange}</td>
</tr>
${dateTimeStr ? `<tr>\n  <td colspan="3" class="f8">${esc(dateTimeStr)}</td>\n</tr>\n` : ''}</table>\n`

      if (ev.heats.length > 0) {
        html += `<table width="100%" cellspacing="0" cellpadding="1" border="0" class="sl-heats">
<tr class="sl-hdr">
  <td width="7%"><em class="f8">${tx('S&eacute;rie', 'Heat')}</em></td>
  <td width="28%"><em class="f8">${tx('Nom', 'Name')}</em></td>
  <td width="5%"><em class="f8">Age</em></td>
  <td width="9%"><em class="f8">Club</em></td>
  <td width="12%" align="right"><em class="f8">Inscr.</em></td>
  <td width="20%" align="right"><em class="f8">${tx('Temps 1', 'Time 1')}</em></td>
  <td width="19%" align="right"><em class="f8">${tx('Temps 2', 'Time 2')}</em></td>
</tr>
`
        for (const h of ev.heats) {
          const age = currentYear - h.birthYear
          const ageStr = (age > 0 && age < 120) ? String(age) : '?'
          html += `<tr class="sl-row">
  <td>${h.heatNumber}/${h.totalHeats}</td>
  <td>${esc(h.lastName + ', ' + h.firstName)}</td>
  <td>${ageStr}</td>
  <td>${esc(h.clubCode)}</td>
  <td align="right">${esc(h.entryTime)}</td>
  <td align="right" class="sl-time-cell"></td>
  <td align="right" class="sl-time-cell"></td>
</tr>\n`
        }
        html += `</table>\n`
      } else {
        html += `<hr class="sl-empty-sep">\n`
      }

      html += `</div>\n`
    }
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
.f8 { font-size: 7.5pt; }
body { margin: 0; padding: 0; }
.sl-event { margin-bottom: 12pt; break-inside: avoid; page-break-inside: avoid; }
.sl-heats { border-collapse: collapse; }
.sl-heats td { border-bottom: 1px solid #ccc; padding: 1px 3px; }
.sl-hdr td { border-bottom: 2px solid #333; padding: 1px 3px; }
.sl-time-cell { min-width: 70px; height: 18px; }
.sl-empty-sep { border: none; border-top: 1px solid #ccc; margin: 2px 0 0 0; }
.sl-page-hdr { margin-bottom: 10pt; border-bottom: 2px solid black; padding-bottom: 4pt; margin-top: 0; }
.page-break { break-before: page; page-break-before: always; }
.lane-break { break-before: page; page-break-before: always; }
@page { size: Letter portrait; }
</style>
</head>
<body>
${html}
</body>
</html>`
}

function buildStartListPageHeader(
  _meetInfo: MeetInfo,
  lane: number,
  pageNum: number,
  totalPages: number,
): string {
  return `<div class="sl-page-hdr">
<table width="100%" cellspacing="0" cellpadding="2" border="0">
<tr>
  <td width="35%">${tx('Fiche de d&eacute;parts', 'Start sheet')}</td>
  <td width="30%" align="center"><b style="font-size:12pt">Couloir ${lane}</b></td>
  <td width="35%" align="right">Page ${pageNum} / ${totalPages}</td>
</tr>
</table>
</div>\n`
}

function generateBrokenRecordsPdfHtml(rows: Array<{
  eventId: number; eventNumber: number; gender: number; styleName: string
  heatNumber: number | null; athleteName: string; age: number | null
  clubCode: string; clubNation: string; swimtime: number; previousTime: number
  recordListName: string; recordListCode: string; ageGroupLabel: string
}>): string {
  const genderTitle = (g: number): string => {
    if (g === 1) return tx('Messieurs', 'Men')
    if (g === 2) return tx('Dames', 'Women')
    if (g === 3) return tx('Mixte', 'Mixed')
    return tx('Tous', 'All')
  }
  const byEvent = new Map<number, typeof rows>()
  for (const r of rows) {
    const arr = byEvent.get(r.eventId) ?? []
    arr.push(r)
    byEvent.set(r.eventId, arr)
  }

  let body = `<div class="title-bar">
  <span class="title-left">${esc(tx('Nouveaux records par discipline', 'Broken Records by Event'))}</span>
  <span class="title-right">${esc(tx('Toutes les épreuves', 'All events'))}</span>
</div>\n`

  if (rows.length === 0) {
    body += `<p style="font-size:9pt;margin-top:8pt;">${esc(tx('Aucun record battu.', 'No broken records.'))}</p>`
  } else {
    for (const evRows of byEvent.values()) {
      const first = evRows[0]
      body += `<div class="ev-hdr">${esc(`${genderTitle(first.gender)}, ${first.styleName}`)}</div>\n`
      body += `<table width="100%" cellspacing="0" cellpadding="1" border="0" class="rec-tbl">\n`
      for (const r of evRows) {
        const heatLbl = r.heatNumber != null ? `${tx('Série', 'Heat')} ${r.heatNumber}` : ''
        body += `<tr>
  <td width="5%" align="right">${r.eventNumber}.</td>
  <td width="11%">${esc(heatLbl)}</td>
  <td width="30%">${esc(r.athleteName)}</td>
  <td width="6%" align="right">${r.age ?? ''}</td>
  <td width="8%">${esc(r.clubNation || r.clubCode)}</td>
  <td width="10%" align="right">${esc(msToDisplay(r.swimtime))}</td>
  <td width="18%" style="padding-left:8pt">${esc(r.recordListName)}</td>
  <td width="12%" align="right">${esc(r.ageGroupLabel)}</td>
</tr>\n`
      }
      body += `</table>\n`
    }
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  @page { size: letter portrait; margin: 0.7in 0.5in 0.6in 0.5in; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: #000; margin: 0; }
  .title-bar { display: flex; justify-content: space-between; font-size: 11pt; border-bottom: 1px solid #000; padding-bottom: 3pt; margin-bottom: 8pt; }
  .ev-hdr { font-weight: bold; font-size: 9pt; margin: 8pt 0 2pt 0; }
  .rec-tbl { font-size: 9pt; border-collapse: collapse; }
  .rec-tbl td { vertical-align: top; }
</style>
</head>
<body>${body}</body>
</html>`
}

// ── Combined Results PDF generator ───────────────────────────────────────────

interface CombinedResultCategory {
  name: string
  subtitle: string
  athletes: Array<{
    athleteId: number
    lastName: string
    firstName: string
    age: number
    clubName: string
    totalPoints: number
    eventCount: number
  }>
}

function generateCombinedResultsPdfHtml(categories: CombinedResultCategory[]): string {
  function buildCategoryHtml(cat: CombinedResultCategory): string {
    let html = `<div class="cr-category">
<div class="cr-title">${esc(cat.name)}</div>\n`



    if (cat.athletes.length === 0) {
      html += `</div>\n`
      return html
    }

    html += `<table width="100%" cellspacing="0" cellpadding="1" border="0" class="cr-table">\n`

    // Assign ranks (tied athletes share the same rank, next rank skips)
    let rank = 1
    let lastPoints: number | null = null
    let sameCount = 0

    for (let i = 0; i < cat.athletes.length; i++) {
      const a = cat.athletes[i]

      if (a.totalPoints !== lastPoints) {
        rank = i + 1
        sameCount = 1
        lastPoints = a.totalPoints
      } else {
        sameCount++
      }

      // Only show rank number if it's the first athlete at this point level
      const rankStr = (sameCount === 1) ? `${rank}.` : ''

      html += `<tr>
  <td width="5%" align="right" class="cr-rank">${rankStr}</td>
  <td width="1%"></td>
  <td width="34%">${esc(a.lastName + ', ' + a.firstName)}</td>
  <td width="5%" align="right">${birthYear2(a.birthYear)}</td>
  <td width="3%"></td>
  <td width="32%">${esc(a.clubName)}</td>
  <td width="12%" align="right">${a.totalPoints}</td>
  <td width="8%" align="right">${a.eventCount}</td>
</tr>\n`
    }

    html += `</table>\n</div>\n`
    return html
  }

  const categoriesHtml = categories.map(buildCategoryHtml).join('\n')

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
body { margin: 0; padding: 0; }
.cr-category { margin-bottom: 16pt; }
.cr-title { font-size: 12pt; font-weight: normal; margin-bottom: 6pt; border-bottom: 1px solid black; padding-bottom: 2pt; }
.cr-subtitle { font-size: 9pt; margin-bottom: 4pt; }
.cr-table { border-collapse: collapse; }
.cr-table td { padding: 1px 2px; }
.cr-rank { font-size: 9pt; }
@page { size: Letter portrait; }
</style>
</head>
<body>
${categoriesHtml}
</body>
</html>`
}

// ── Beach Numbers (Identifiants plage) PDF generator ─────────────────────────

interface BeachNumberReportRow {
  clubName: string
  beachNumber: string
  lastName: string
  firstName: string
}

function generateBeachNumbersPdfHtml(rows: BeachNumberReportRow[]): string {
  // Group by club name (already sorted by club name from the query)
  const clubs = new Map<string, BeachNumberReportRow[]>()
  for (const row of rows) {
    const existing = clubs.get(row.clubName)
    if (existing) {
      existing.push(row)
    } else {
      clubs.set(row.clubName, [row])
    }
  }

  let html = ''
  for (const [clubName, athletes] of clubs) {
    html += `<div class="ev">
<h3>${esc(clubName)}</h3>
<table>
${athletes.map(a => `<tr><td>${esc(a.beachNumber)}</td><td>${esc(a.lastName)}</td><td>${esc(a.firstName)}</td></tr>`).join('\n')}
</table>
</div>\n`
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
body { margin: 0; padding: 0; }
.ev { margin-bottom: 14pt; }
.ev h3 { font-size: 11pt; margin: 0 0 4pt 0; border-bottom: 1px solid black; padding-bottom: 2pt; }
.ev table { border-collapse: collapse; width: 100%; }
.ev table td { text-align: left; padding: 1px 6px 1px 0; }
@page { size: Letter portrait; }
</style>
</head>
<body>
${html}
</body>
</html>`
}

// ── Entries by Event (Liste des inscriptions par épreuves) PDF generator ──────

interface EntryByEventReportRow {
  eventId: number
  eventNumber: number
  eventName: string
  eventNameEn?: string
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe'
  gender: number
  ageMin: number
  ageMax: number
  lastName: string
  firstName: string
  birthdate: string | number | null
  clubName: string
  clubCode: string
  entryTime: number | null
  beachNumber: string | null
  ageGroupName: string
  isRelay: boolean
  upCategorized?: boolean
}

function msToDisplay(ms: number | null): string {
  return msToDisplayShared(ms, { noTimeText: 'NT' })!
}

function decodeGenderNum(g: number): 'M' | 'F' | 'X' | 'ALL' {
  if (g === 0) return 'ALL'
  if (g === 1) return 'M'
  if (g === 2) return 'F'
  return 'X'
}

function generateEntriesByEventPdfHtml(
  rows: EntryByEventReportRow[],
  isBeach: boolean,
  lang: 'fr' | 'en',
  sections: ReportEventSection[] = [],
): string {
  const scheduleByEvent = new Map<number, { sessionDate: string; scheduledTime: string }>()
  for (const s of sections) {
    scheduleByEvent.set(s.eventId, { sessionDate: s.sessionDate, scheduledTime: s.scheduledTime })
  }
  // Group rows by event
  const events = new Map<number, { eventNumber: number; eventName: string; phase: 'Finale' | 'Eliminatoire' | 'Finale directe'; gender: number; ageMin: number; ageMax: number; sessionDate: string; scheduledTime: string; entries: EntryByEventReportRow[] }>()

  for (const row of rows) {
    if (!events.has(row.eventId)) {
      const sched = scheduleByEvent.get(row.eventId)
      events.set(row.eventId, {
        eventNumber: row.eventNumber,
        eventName: eventDisplayName({ nameFr: row.eventName, nameEn: row.eventNameEn }, lang),
        phase: row.phase,
        gender: row.gender,
        ageMin: row.ageMin,
        ageMax: row.ageMax,
        sessionDate: sched?.sessionDate ?? '',
        scheduledTime: sched?.scheduledTime ?? '',
        entries: [],
      })
    }
    events.get(row.eventId)!.entries.push(row)
  }

  const meetYear = new Date().getFullYear()

  let html = ''
  for (const [, ev] of events) {
    const gender = decodeGenderNum(ev.gender)
    const prefix = genderPrefix(gender, ev.ageMin)
    const centerName = gender === 'X'
      ? esc(ev.eventName ?? '')
      : `${esc(prefix)}, ${esc(ev.eventName ?? '')}`
    const ageRange = esc(formatAgeRange(ev.ageMin, ev.ageMax))
    const dateTimeStr = [ev.sessionDate, ev.scheduledTime].filter(Boolean).join(' - ')
    const entryCount = ev.entries.length

    html += `<div class="ev">
<table width="100%" cellspacing="0" cellpadding="0" border="0">
<tr valign="top">
  <td width="15%">&Eacute;preuve ${ev.eventNumber}${phaseTag(ev.phase)}</td>
  <td width="55%" align="center">${centerName}</td>
  <td width="30%" align="right">${ageRange}</td>
</tr>
${dateTimeStr ? `<tr valign="top">\n  <td colspan="3">${esc(dateTimeStr)}</td>\n</tr>\n` : ''}</table>
<hr class="ev-rule">
<table width="100%" cellspacing="0" cellpadding="1" border="0" class="entry-table">
<tr class="entry-hdr">
  <td width="3%" align="right"><em class="f8">#</em></td>
  ${isBeach ? '<td width="8%"><em class="f8">No.</em></td>' : ''}
  <td width="${isBeach ? '29' : '37'}%"><em class="f8">${tx('Nom', 'Name')}</em></td>
  <td width="5%"><em class="f8">Age</em></td>
  <td width="10%"><em class="f8">Cat.</em></td>
  <td width="25%"><em class="f8">Club</em></td>
  ${!isBeach ? `<td width="15%" align="right"><em class="f8">${tx('Temps inscr.', 'Entry time')}</em></td>` : ''}
</tr>
`

    for (let i = 0; i < ev.entries.length; i++) {
      const e = ev.entries[i]
      const birthYear = parseBirthYearEntry(e.birthdate)
      const age = e.isRelay ? '' : (birthYear > 0 ? meetYear - birthYear : '?')
      const entryTimeStr = isBeach ? '' : msToDisplay(e.entryTime)
      const beachNum = isBeach && e.beachNumber ? esc(e.beachNumber) : ''
      const name = e.isRelay ? esc(e.lastName) : esc(e.lastName + ', ' + e.firstName)
      const catLabel = (e.ageGroupName ?? '').replace(/^-1-(\d+)$/, '-$1').replace(/-\+$/, '+')

      html += `<tr>
  <td align="right">${i + 1}.</td>
  ${isBeach ? `<td>${beachNum}</td>` : ''}
  <td>${name}</td>
  <td>${age}</td>
  <td>${esc(catLabel)}${e.upCategorized ? ' <b class="up" title="' + esc(tx('Surclassé', 'Up-categorized')) + '">&#8593;</b>' : ''}</td>
  <td>${esc(e.clubName)}</td>
  ${!isBeach ? `<td align="right">${esc(entryTimeStr)}</td>` : ''}
</tr>\n`
    }

    html += `</table>
<div class="entry-count">${entryCount} inscription${entryCount !== 1 ? 's' : ''}</div>
</div>\n`
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
.f8 { font-size: 7.5pt; }
body { margin: 0; padding: 0; }
.ev { margin-bottom: 14pt; break-inside: avoid; page-break-inside: avoid; }
hr.ev-rule { border: none; border-top: 1px solid black; margin: 2px 0 4px 0; }
.entry-table { border-collapse: collapse; }
.entry-table td { padding: 1px 3px; }
.entry-hdr td { border-bottom: 2px solid #333; padding: 1px 3px; }
.entry-count { font-size: 7.5pt; color: #555; text-align: right; margin-top: 2pt; }
.up { color: #b45309; }
.legend { font-size: 7.5pt; color: #555; margin: 0 0 8pt 0; }
@page { size: Letter portrait; }
</style>
</head>
<body>
${rows.some(r => r.upCategorized) ? `<p class="legend"><b class="up">&#8593;</b> ${esc(tx("Surclassé : inscrit dans une catégorie plus âgée que celle de l'athlète", "Up-categorized: entered in a category older than the athlete's own"))}</p>` : ''}${html}
</body>
</html>`
}

function parseBirthYearEntry(bd: string | number | null): number {
  if (bd == null) return 0
  if (typeof bd === 'number') return new Date(bd).getFullYear()
  const m = String(bd).match(/(\d{4})/)
  return m ? Number(m[1]) : 0
}

// ── Point Standings (Classement au points) PDF generator ─────────────────────

interface PointStandingsGroup {
  label: string
  clubs: Array<{ clubName: string; clubCode: string; points: number }>
}

interface PointStandingsData {
  groups: PointStandingsGroup[]
}

function fmtPoints(pts: number): string {
  return pts > 0
    ? pts.toLocaleString('fr-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '-'
}

// One ranked club list per age bracket (ties share a rank, blank rank number for repeats).
function generatePointStandingsGroupHtml(group: PointStandingsGroup): string {
  let rank = 1
  let lastPoints: number | null = null
  let sameCount = 0
  let rows = ''

  for (let i = 0; i < group.clubs.length; i++) {
    const club = group.clubs[i]

    if (club.points !== lastPoints) {
      rank = i + 1
      sameCount = 1
      lastPoints = club.points
    } else {
      sameCount++
    }

    const rankStr = sameCount === 1 ? `${rank}.` : ''
    rows += `<tr>
  <td align="right" width="4%">${rankStr}</td>
  <td width="60%">${esc(club.clubName)}</td>
  <td width="16%">${esc(club.clubCode)}</td>
  <td width="20%" align="right">${fmtPoints(club.points)}</td>
</tr>\n`
  }

  return `<div class="ps-group">
<div class="ps-group-title">${esc(group.label)}</div>
<table width="100%" cellspacing="0" cellpadding="2" border="0" class="ps-table">
${rows}</table>
</div>`
}

function generatePointStandingsPdfHtml(data: PointStandingsData): string {
  if (!data.groups || data.groups.length === 0) {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><p>${tx('Aucun résultat disponible.', 'No results available.')}</p></body></html>`
  }

  const body = data.groups.map(generatePointStandingsGroupHtml).join('\n')

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
body { margin: 0; padding: 0; }
.ps-group { margin-bottom: 16pt; }
.ps-group-title { font-weight: bold; margin-bottom: 4pt; }
.ps-table { border-collapse: collapse; }
.ps-table td { padding: 1px 4px; }
@page { size: Letter portrait; }
</style>
</head>
<body>
${body}
</body>
</html>`
}

// ── Results List (Liste des Résultats) PDF generator ─────────────────────────

interface ResultsListRelayLegRow {
  position: number
  lastName: string
  firstName: string
  birthYear: number
  legTime?: number
}

interface ResultsListAthleteRow {
  athleteId: number
  lastName: string
  firstName: string
  birthYear: number
  clubName: string
  swimtime: number
  status?: 'DSQ' | 'EXH'
  qualCode?: string
  dsqCode?: string
  dsqName?: string
  dsqNameEn?: string
  relayLegs?: ResultsListRelayLegRow[]
  splits?: Array<{ distance: number; lapTime: number }>
  brokenRecords?: Array<{ code: string; listName: string; previousTime: number; holderName: string }>
}

interface ResultsListAgeGroupRow {
  agegroupId: number
  ageMin: number
  ageMax: number | null
  athletes: ResultsListAthleteRow[]
}

interface ResultsListEventRow {
  eventId: number
  ageGroups: ResultsListAgeGroupRow[]
  unranked: ResultsListAthleteRow[]
}

/**
 * Final results per event, split into age-group subsections (an event can host
 * several age brackets under one swimeventid, e.g. 11-12 and 19+ racing together).
 */
function generateResultsListPdfHtml(
  sections: ReportEventSection[],
  resultsByEvent: Map<number, ResultsListEventRow>,
  isBeach: boolean,
): string {
  let html = ''

  for (const s of sections) {
    const ageGroups = resultsByEvent.get(s.eventId)?.ageGroups ?? []
    const unranked = resultsByEvent.get(s.eventId)?.unranked ?? []

    // Overall age range: union of the age groups that actually have results,
    // falling back to the event's own range when nobody has finished yet.
    let overallMin = s.ageMin
    let overallMax = s.ageMax
    if (ageGroups.length > 0) {
      overallMin = Math.min(...ageGroups.map(ag => ag.ageMin))
      const openEnd = ageGroups.some(ag => ag.ageMax == null || ag.ageMax < 0 || ag.ageMax === 99)
      overallMax = openEnd ? -1 : Math.max(...ageGroups.map(ag => ag.ageMax ?? 0))
    }

    const prefix = genderPrefix(s.gender, overallMin)
    const centerName = (s.gender === 'X') ? esc(s.eventName) : `${esc(prefix)},&nbsp;${esc(s.eventName)}`
    const ageRange = esc(formatAgeRange(overallMin, overallMax))
    const timePart = s.scheduledTime
      ? (s.effectiveTime ? `${s.scheduledTime} (eff ${s.effectiveTime})` : s.scheduledTime)
      : (s.effectiveTime ? `(eff ${s.effectiveTime})` : '')
    const dateTimeStr = [s.sessionDate, timePart].filter(Boolean).join(' - ')
    const phaseLabel = s.phase === 'Eliminatoire'
      ? ` ${tx('Éliminatoires', 'Prelims')}`
      : s.phase === 'Finale'
        ? ` ${tx('Finale', 'Final')}`
        : ''
    const resultsTitle = `${tx('Liste résultats', 'Results')}${phaseLabel}`
    const provisionalNote = !s.officialAt ? tx('Liste résultats provisoire', 'provisional results') : ''
    html += `<div class="ev">
<table width="100%" cellspacing="0" cellpadding="0" border="0">
<tr valign="top">
  <td width="20%">${tx('&Eacute;preuve', 'Event')} ${s.eventNumber}</td>
  <td width="50%" align="center">${centerName}</td>
  <td width="30%" align="right">${ageRange}</td>
</tr>
<tr valign="top">
  <td colspan="2">${esc(dateTimeStr)}</td>
  <td align="right">${esc(resultsTitle)}</td>
</tr>
</table>
<hr class="ev-rule">
${provisionalNote ? `<div class="provisional">${esc(provisionalNote)}</div>` : ''}
`

    if (ageGroups.length === 0 && unranked.length === 0) {
      html += `</div>\n`
      continue
    }

    const splitDistances = isBeach ? [] : [...new Set(
      [...ageGroups.flatMap(ag => ag.athletes), ...unranked]
        .flatMap(a => a.splits?.map(sp => sp.distance) ?? [])
    )].sort((a, b) => a - b)
    const splitColCount = splitDistances.length
    const splitHdrCells = splitDistances.map(d => `<td align="right" class="f8 split-col">${d}m</td>`).join('')
    const totalCols = 6 + splitColCount

    html += `<table width="100%" cellspacing="0" cellpadding="1" border="0" class="res-table">
<tr class="res-hdr">
  <td width="6%" align="right" class="f8">${tx('Rang', 'Rank')}</td>
  <td width="6%" align="right" class="f8">${tx('AN', 'YB')}</td>
  <td width="${splitColCount > 0 ? '26%' : '38%'}"></td>
  <td width="${splitColCount > 0 ? '20%' : '32%'}"></td>
  <td width="12%" align="right" class="f8">${isBeach ? 'Position' : tx('Temps', 'Time')}</td>
  <td width="6%" align="right" class="f8">Pts</td>
  ${splitHdrCells}
</tr>
</table>
`

    // One result row; `label` is the rank, or the EXH/DSQ status (Splash puts the status in the rank column).
    const resultRow = (a: ResultsListAthleteRow, label: string): string => {
      const an = a.birthYear > 0 ? String(a.birthYear % 100).padStart(2, '0') : ''
      const value = isBeach ? String(Math.round(a.swimtime / 1000)) : msToDisplay(a.swimtime)
      const name = a.firstName ? `${a.lastName}, ${a.firstName}` : a.lastName
      // Splash prints the DSQ reason under the swimmer: "5 - Les activités qui…"
      const reason = a.status === 'DSQ' ? ((reportLang === 'en' ? a.dsqNameEn : undefined) ?? a.dsqName ?? '') : ''
      const reasonRow = reason
        ? `\n<tr><td></td><td></td><td colspan="${totalCols - 2}" class="dsq-reason">${a.dsqCode ? `<span class="dsq-code">${esc(a.dsqCode)}&nbsp;-&nbsp;</span>` : ''}${esc(reason)}</td></tr>`
        : ''
      let legsRow = ''
      if (!isBeach && a.relayLegs && a.relayLegs.length > 0) {
        const legs = a.relayLegs
        const half = Math.ceil(legs.length / 2)
        const legCells = (leg: ResultsListRelayLegRow | undefined, isLeft: boolean): string => {
          if (!leg) return `<td width="30%"></td><td width="6%"></td><td width="14%"${isLeft ? ' class="leg-gap"' : ''}></td>`
          const legName = `${leg.lastName} ${leg.firstName}`.trim()
          const legAn = leg.birthYear > 0 ? String(leg.birthYear % 100).padStart(2, '0') : ''
          const legTime = leg.legTime != null ? msToDisplay(leg.legTime) : ''
          return `<td width="30%">${esc(legName)}</td><td width="6%" align="right">${legAn}</td><td width="14%" align="right"${isLeft ? ' class="leg-gap"' : ''}>${esc(legTime)}</td>`
        }
        const rowsHtml: string[] = []
        for (let i = 0; i < half; i++) {
          rowsHtml.push(`<tr>${legCells(legs[i], true)}${legCells(legs[i + half], false)}</tr>`)
        }
        legsRow = `\n<tr><td></td><td></td><td colspan="${totalCols - 2}"><table width="100%" cellspacing="0" cellpadding="0" border="0" class="relay-legs">${rowsHtml.join('')}</table></td></tr>`
      }
      const qualLabel = !isBeach && a.status !== 'DSQ' && a.qualCode && s.phase !== 'Finale' ? esc(a.qualCode) : ''
      const recBadges = !isBeach && a.brokenRecords && a.brokenRecords.length > 0
        ? a.brokenRecords.map(b => `<span style="font-weight:bold;color:#b45309">${esc(b.code)}</span>`).join(' ')
        : ''
      const codeCell = [qualLabel, recBadges].filter(Boolean).join(' ')
      const splitCells = splitDistances.map(d => {
        const sp = a.splits?.find(x => x.distance === d)
        return `<td align="right" class="f8 split-col">${sp ? esc(msToDisplay(sp.lapTime)) : ''}</td>`
      }).join('')
      return `<tr>
  <td width="6%" align="right">${label}</td>
  <td width="6%" align="right">${an}</td>
  <td width="${splitColCount > 0 ? '26%' : '38%'}">${esc(name)}</td>
  <td width="${splitColCount > 0 ? '20%' : '32%'}">${esc(a.clubName)}</td>
  <td width="12%" align="right">${esc(value)}</td>
  <td width="6%" align="right">${codeCell}</td>
  ${splitCells}
</tr>${legsRow}${reasonRow}`
    }

    for (const ag of ageGroups) {
      // Final rounds read "Finale, 15 - 18 ans" like Splash; other rounds just the age range
      // A Final split into several heats (A, B…) gets one heading per letter ("Finale A, 15 - 18 ans");
      // ranks keep counting across them, since the A final outranks the B final (§4.4.2.1).
      const split = s.phase === 'Finale' && new Set(ag.athletes.map(a => a.qualCode).filter(Boolean)).size > 1
      const titleFor = (code?: string): string =>
        (s.phase === 'Finale' ? tx('Finale', 'Final') + (split && code ? ' ' + code : '') + ', ' : '') + formatAgeRange(ag.ageMin, ag.ageMax)
      let rank = 0
      let rankedCount = 0
      let lastTime: number | null = null
      let open = false
      let prevCode: string | undefined
      ag.athletes.forEach((a, i) => {
        if (i === 0 || (split && a.qualCode !== prevCode)) {
          if (open) html += `</table>\n`
          html += `<div class="ag-hdr">${esc(titleFor(a.qualCode))}</div>
<table width="100%" cellspacing="0" cellpadding="1" border="0" class="res-table">
`
          open = true
        }
        prevCode = a.qualCode
        // A DSQ closes its final without taking a rank ("disq." in French, like Splash)
        if (a.status) {
          html += resultRow(a, a.status === 'DSQ' ? tx('disq.', 'DSQ') : a.status) + '\n'
        } else {
          rankedCount++
          const isTie = lastTime !== null && a.swimtime === lastTime
          if (!isTie) {
            rank = rankedCount
            lastTime = a.swimtime
          }
          html += resultRow(a, isTie ? '' : `${rank}.`) + '\n'
        }
      })
      if (open) html += `</table>\n`
    }

    // Exhibition then disqualified results, after every age group (like Splash)
    if (unranked.length > 0) {
      html += `<table width="100%" cellspacing="0" cellpadding="1" border="0" class="res-table unranked">
${unranked.map(a => resultRow(a, a.status ?? '')).join('\n')}
</table>
`
    }

    html += `</div>\n`
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
BODY, TABLE, TD { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: black; }
.f8 { font-size: 7.5pt; }
body { margin: 0; padding: 0; }
.ev { margin-bottom: 14pt; break-inside: avoid; page-break-inside: avoid; }
hr.ev-rule { border: none; border-top: 1px solid black; margin: 2px 0 2px 0; }
.provisional { font-size: 7.5pt; text-align: right; margin-bottom: 2px; }
.res-table { border-collapse: collapse; }
.res-table td { padding: 1px 3px; }
.res-hdr td { padding: 2px 3px; }
.ag-hdr { font-weight: bold; margin: 6pt 0 2pt 0; }
.unranked { margin-top: 8pt; }
.dsq-reason { font-style: italic; font-size: 8pt; padding-bottom: 3pt; white-space: normal; overflow-wrap: break-word; }
.dsq-code { white-space: nowrap; }
.relay-legs { width: 100%; border-collapse: collapse; margin-bottom: 2pt; }
.relay-legs td { font-size: 7.5pt; padding: 0 3px; }
.relay-legs td.leg-gap { padding-right: 12pt; }
.split-col { white-space: nowrap; padding-left: 4pt; }
</style>
</head>
<body>
${html}
</body>
</html>`
}

// ── HTML export generator (TOC + hyperlinks, matches reference .htm format) ────

function generateHeatListHtml(
  meetInfo: MeetInfo,
  sections: ReportEventSection[],
  forExport: boolean,
): string {
  // ── TOC ──────────────────────────────────────────────────────────────────────
  const half = Math.ceil(sections.length / 2)
  const leftToc = sections.slice(0, half)
  const rightToc = sections.slice(half)

  function tocLink(s: ReportEventSection, i: number): string {
    const prefix = genderPrefix(s.gender, s.ageMin)
    const fullName = s.gender === 'X'
      ? `${esc(s.eventName)}`
      : `${esc(prefix)},&nbsp;${esc(s.eventName)}`
    const age = esc(formatAgeRange(s.ageMin, s.ageMax))
    return `<a href=#ref${i + 1}>N°&nbsp;${s.eventNumber}${phaseTag(s.phase)}.&nbsp;${fullName}&nbsp;&nbsp;${age}</a>`
  }

  const tocHtml = `<table width=100% border=0 cellspacing=0 cellpadding=0><tr valign=top>
<td width=50%><em id=f8>${leftToc.map((s, i) => tocLink(s, i)).join('<br>')}</em></td>
<td width=50%><em id=f8>${rightToc.map((s, i) => tocLink(s, i + half)).join('<br>')}</em></td>
</tr></table>`

  // ── Meet header ───────────────────────────────────────────────────────────────
  const meetHeaderLine1 = esc(meetInfo.name || 'Compétition')
  const dates = [...new Set(sections.map(s => s.sessionDate).filter(Boolean))].sort()
  const dateRange = dates.length > 1
    ? `${dates[0]} - ${dates[dates.length - 1]}`
    : (dates[0] ?? '')
  const meetHeaderLine2 = esc(`${meetInfo.city}${dateRange ? ', ' + dateRange : ''}`)

  const headerHtml = `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top><td align=center width=100%>${meetHeaderLine1}<br>${meetHeaderLine2}</td></tr>
</table>`

  const HR = `<table width=100% border=0 cellspacing=0 cellpadding=0><tr><td><hr noshade size="1" color="black"></td></tr></table>`

  // ── Events ────────────────────────────────────────────────────────────────────
  function buildEventHtml(s: ReportEventSection, idx: number): string {
    const totalHeats = s.heats.length
    const prefix = genderPrefix(s.gender, s.ageMin)
    const centerName = s.gender === 'X'
      ? esc(s.eventName)
      : `${esc(prefix)}, ${esc(s.eventName)}`
    const ageRange = esc(formatAgeRange(s.ageMin, s.ageMax))
    const dateTimeStr = s.sessionDate
      ? esc(`${s.sessionDate} - ${s.scheduledTime}`)
      : esc(s.scheduledTime)

    let html = `<a name=ref${idx + 1}>\n`

    // TOP link (not on first event)
    if (idx > 0) {
      html += `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top><td width=100%><a href="#_top">&lt;&lt; TOP &gt;&gt;</a></td></tr>
</table>\n`
    }

    // Event header
    html += `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top>
<td width=25%>Epreuve ${s.eventNumber}${phaseTag(s.phase)}<br>${dateTimeStr}</td>
<td align=center width=50%>${centerName}<br><br></td>
<td align=right width=25%>${ageRange}<br>${tx('Liste des s&eacute;ries', 'Heat list')}</td>
</tr>
</table>
${HR}
<br>
`

    // Column header (Age label)
    html += `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top>
<td width=2%><em id=f8>Ex</em></td><td width=1%></td><td width=3%></td><td width=1%></td><td width=32%></td>
<td width=5%><em id=f8>AN</em></td>
<td width=35%></td><td width=20%></td><td width=1%></td>
</tr>
</table>
`

    // Heats
    const reserveBlock = (rows: NonNullable<ReportEventSection['reserves']>): string => {
      if (rows.length === 0) return ''
      const label = `${tx('R&eacute;serves', 'Reserves')}${rows[0].category ? ',&nbsp;' + esc(groupLabel(rows[0].category)) : ''}`
      return `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top><td width=100%><u>${label}</u></td><td width=2%></td></tr>
</table>
<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top>
<td width=2%>${rows.map(e => `${e.handicapex ? esc(e.handicapex) : ''}`).join('<br>')}<br><br><br></td>
<td width=1%></td>
<td align=right width=3%></td>
<td width=1%></td>
<td width=32%>${rows.map(e => `${esc(e.firstName ? e.lastName + ', ' + e.firstName : e.lastName)}`).join('<br>')}<br><br><br></td>
<td width=5%>${rows.map(e => `${birthYear2(e.birthYear)}`).join('<br>')}</td>
<td width=35%>${rows.map(e => `${esc(e.clubName || e.clubCode)}`).join('<br>')}<br><br></td>
<td align=right width=20%>${rows.map(e => `${esc(e.entryTime ?? "")}`).join('<br>')}<br><br><br></td>
<td width=1%></td>
</tr>
</table>\n`
    }
    const printable = s.heats.filter(h => h.entries.length > 0)
    for (let hi = 0; hi < printable.length; hi++) {
      const heat = printable[hi]

      html += `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top><td width=100%><u>${heatTitle(s, heat, totalHeats)}</u></td><td width=2%></td></tr>
</table>\n`

      const sorted = [...heat.entries].sort((a, b) => a.lane - b.lane)

      const exceptions = sorted.map(e => `${e.handicapex ? esc(e.handicapex) : ''}`).join('<br>')
      const lanes = sorted.map(e => `${e.lane}`).join('<br>')
      const names = sorted.map(e => `${esc(e.lastName + ', ' + e.firstName)}`).join('<br>')
      const ages  = sorted.map(e => `${birthYear2(e.birthYear)}`).join('<br>')
      const clubs = sorted.map(e => `${esc(e.clubName || e.clubCode)}`).join('<br>')
      const times = sorted.map(e => `${esc(heatListTime(e))}`).join('<br>')

      html += `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top>
<td width=2%>${exceptions}<br><br><br></td>
<td width=1%></td>
<td align=right width=3%>${lanes}<br><br><br></td>
<td width=1%></td>
<td width=32%>${names}<br><br><br></td>
<td width=5%>${ages}</td>
<td width=35%>${clubs}<br><br></td>
<td align=right width=20%>${times}<br><br><br></td>
<td width=1%></td>
</tr>
</table>\n`
      html += reserveBlock(reservesAfterHeat(s, hi))
    }
    html += reserveBlock(reservesAfterHeat(s, -1))

    return html
  }

  const eventsHtml = sections.map((s, i) => buildEventHtml(s, i)).join('\n')

  // Trailing TOP link
  const trailingTop = sections.length > 0
    ? `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr valign=top><td width=100%><a href="#_top">&lt;&lt; TOP &gt;&gt;</a></td></tr>
</table>\n`
    : ''

  const SPLASH_FOOTER = !forExport ? '' : `<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr><td><hr noshade size="1" color="black"></td></tr></table>
<table width=100% border=0 cellspacing=0 cellpadding=0>
<tr>
  <td width=40%><em id=f8>SauvetageMeet</em></td>
  <td align=center width=20%></td>
  <td align=right width=40%><em id=f8>${new Date().toLocaleDateString('fr-CA')}</em></td>
</tr>
</table>`

  // ── Print CSS ─────────────────────────────────────────────────────────────────
  const printCss = `@page { size: A4 portrait; margin: 1cm 1.5cm; }
@media print { body { background: white !important; } .paper-wrap { box-shadow: none !important; background: white !important; padding: 0 !important; } }`

  // ── Preview-only CSS ──────────────────────────────────────────────────────────
  const previewCss = forExport ? '' : `
body { background: #6b7280; margin: 0; padding: 16px; }
.paper-wrap {
  background: white;
  width: 794px;
  margin: 0 auto;
  padding: 50px 60px;
  box-shadow: 0 2px 12px rgba(0,0,0,0.4);
  min-height: 1122px;
}`

  return `<a name=_top>
<!doctype html>
<html><head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
<STYLE><!--
BODY,TABLE,TD {font-family: Arial, helvetica; font-style:normal; font-size: 9pt;}
#f8 {font-family: Arial, helvetica; font-style:normal; font-size: 7.5pt;}
a { color: inherit; text-decoration: underline; }
${printCss}
${previewCss}
--></STYLE>
</head><body>
${forExport ? '' : '<div class="paper-wrap">'}
<center>
${tocHtml}
${HR}
<br>
${headerHtml}
${HR}
<br>
${eventsHtml}
${trailingTop}
${SPLASH_FOOTER}
</center>
${forExport ? '' : '</div>'}
</body></html>`
}

// ── ReportPage ─────────────────────────────────────────────────────────────────

export default function ReportPage({ refreshKey = 0, meetType = 'POOL' }: { refreshKey?: number; meetType?: string }) {
  const { lang } = useLang()
  reportLang = lang
  const [heatSessions, setHeatSessions]   = useState<HeatListSessionRow[]>([])
  const [fullSessions, setFullSessions]   = useState<SessionRow[]>([])
  const [meetInfo, setMeetInfo]           = useState<MeetInfo>({ name: '', city: '', nation: '' })
  const [reportType, setReportType]       = useState<ReportType>('heatList')
  const [loading, setLoading]             = useState(true)

  const [selectedEventIds, setSelectedEventIds] = useState<Set<number>>(new Set())
  const [collapsedSessions, setCollapsedSessions] = useState<Set<number>>(new Set())
  const lastClickedIdx = useRef<number | null>(null)

  const [previewUrl, setPreviewUrlState]   = useState<string | null>(null)
  const [exportHtml, setExportHtml]        = useState<string | null>(null)
  const [pdfHtml, setPdfHtml]              = useState<string | null>(null)
  const [pdfHeaderInfo, setPdfHeaderInfo]  = useState<PdfHeaderInfo | null>(null)
  const [generating, setGenerating]        = useState(false)
  const iframeRef  = useRef<HTMLIFrameElement>(null)
  const blobUrlRef = useRef<string | null>(null)

  function setPreviewUrl(url: string | null) {
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
    blobUrlRef.current = url
    setPreviewUrlState(url)
  }

  useEffect(() => () => { if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current) }, [])

  // ── Load data ──────────────────────────────────────────────────────────────

  useEffect(() => {
    setLoading(true)
    const api = dbApi()
    if (!api) { setLoading(false); return }
    Promise.all([
      api.getHeatListSessions() as Promise<HeatListSessionRow[]>,
      api.getSessions()         as Promise<SessionRow[]>,
      api.getMeetInfo()         as Promise<MeetInfo>,
    ]).then(([hs, fs, mi]) => {
      setHeatSessions(hs)
      setFullSessions(fs)
      setMeetInfo(mi)
      // Select all events by default
      const allEventIds = new Set<number>()
      hs.forEach(s => s.events.forEach(e => { if (!e.isAdmin) allEventIds.add(e.id) }))
      setSelectedEventIds(allEventIds)
    }).catch(console.error).finally(() => setLoading(false))
  }, [refreshKey])

  // ── Flat items for selector ────────────────────────────────────────────────

  const flatItems = useMemo<FlatItem[]>(() => {
    const items: FlatItem[] = []
    for (const s of heatSessions) {
      items.push({
        key: `session:${s.id}`,
        type: 'session',
        id: s.id,
        sessionId: s.id,
        label: `Session ${s.number}${s.name ? ' – ' + s.name : ''}${s.time ? ' (' + s.time + ')' : ''}`,
        isAdmin: false,
      })
      if (collapsedSessions.has(s.id)) continue
      for (const e of s.events) {
        if (e.isAdmin) continue
        items.push({
          key: `event:${e.id}`,
          type: 'event',
          id: e.id,
          sessionId: s.id,
          label: e.number
            ? `${e.number}. ${eventDisplayName(e, lang)}${e.scheduledTime ? ' ' + e.scheduledTime : ''}`
            : eventDisplayName(e, lang),
          isAdmin: false,
        })
      }
    }
    return items
  }, [heatSessions, collapsedSessions, lang])

  const toggleSessionCollapse = useCallback((sessionId: number) => {
    lastClickedIdx.current = null
    setCollapsedSessions(prev => {
      const next = new Set(prev)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      return next
    })
  }, [])

  // ── Age-group lookup from fullSessions ────────────────────────────────────

  const ageGroupMap = useMemo(() => {
    const m = new Map<number, AgeGroupRow[]>()
    for (const s of fullSessions) {
      for (const e of s.events) m.set(e.id, e.ageGroups)
    }
    return m
  }, [fullSessions])

  const sessionDateMap = useMemo(() => {
    const m = new Map<number, string>()
    for (const s of fullSessions) m.set(s.id, s.date ?? '')
    return m
  }, [fullSessions])

  // ── Selection helpers ──────────────────────────────────────────────────────

  function getSessionEventIds(sessionId: number): number[] {
    return heatSessions
      .find(s => s.id === sessionId)
      ?.events.filter(e => !(e.isAdmin)).map(e => e.id) ?? []
  }

  function isSessionSelected(sessionId: number): boolean {
    const ids = getSessionEventIds(sessionId)
    return ids.length > 0 && ids.every(id => selectedEventIds.has(id))
  }

  function isSessionPartial(sessionId: number): boolean {
    const ids = getSessionEventIds(sessionId)
    return ids.some(id => selectedEventIds.has(id)) && !ids.every(id => selectedEventIds.has(id))
  }

  const handleItemClick = useCallback((idx: number, item: FlatItem, e: React.MouseEvent) => {
    if (item.isAdmin) return

    const targetEventIds: number[] = item.type === 'session'
      ? getSessionEventIds(item.id)
      : [item.id]

    setSelectedEventIds(prev => {
      const next = new Set(prev)

      if (e.ctrlKey || e.metaKey) {
        // Toggle
        if (item.type === 'session') {
          const allSel = targetEventIds.every(id => next.has(id))
          targetEventIds.forEach(id => allSel ? next.delete(id) : next.add(id))
        } else {
          if (next.has(item.id)) next.delete(item.id); else next.add(item.id)
        }
      } else if (e.shiftKey && lastClickedIdx.current !== null) {
        // Range select
        const lo = Math.min(lastClickedIdx.current, idx)
        const hi = Math.max(lastClickedIdx.current, idx)
        for (let i = lo; i <= hi; i++) {
          const ri = flatItems[i]
          if (!ri || ri.isAdmin) continue
          if (ri.type === 'event') next.add(ri.id)
          else getSessionEventIds(ri.id).forEach(id => next.add(id))
        }
      } else {
        // Single click: if item already the only selection, deselect; else select only it
        const onlyThis =
          item.type === 'event'
            ? next.size === 1 && next.has(item.id)
            : targetEventIds.every(id => next.has(id)) && next.size === targetEventIds.length

        if (onlyThis) {
          targetEventIds.forEach(id => next.delete(id))
        } else {
          next.clear()
          targetEventIds.forEach(id => next.add(id))
        }
      }

      return next
    })

    lastClickedIdx.current = idx
  }, [flatItems, heatSessions]) // eslint-disable-line

  // ── Build report sections from selection ───────────────────────────────────

  function buildSections(): ReportEventSection[] {
    const sections: ReportEventSection[] = []
    for (const hs of heatSessions) {
      const sDate = sessionDateMap.get(hs.id) ?? ''
      for (const ev of hs.events) {
        if (ev.isAdmin) continue
        if (!selectedEventIds.has(ev.id)) continue
        const ags = ageGroupMap.get(ev.id) ?? []
        // Span of ALL the event's age groups (a Masters event can have 7 five-year groups):
        // youngest minimum to oldest maximum, open-ended if any group has no upper limit.
        const ageMin = ags.length ? Math.min(...ags.map(a => a.minAge ?? 0)) : 0
        const ageMax = !ags.length || ags.some(a => a.maxAge == null || a.maxAge < 0 || a.maxAge >= 99)
          ? null
          : Math.max(...ags.map(a => a.maxAge ?? 0))
        sections.push({
          eventId: ev.id,
          eventNumber: ev.number,
          eventName: eventDisplayName(ev, lang),
          phase: ev.phase,
          gender: ev.gender,
          ageMin,
          ageMax,
          sessionDate: sDate,
          scheduledTime: ev.scheduledTime ?? '',
          effectiveTime: ev.effectiveTime,
          officialAt: ev.officialAt,
          heats: ev.heats,
          reserves: ev.reserves,
        })
      }
    }
    return sections
  }

  // ── Generate ───────────────────────────────────────────────────────────────

  async function handleGenerate() {
    const sections = buildSections()
    if (sections.length === 0 && reportType !== 'combinedResults' && reportType !== 'beachNumbers' && reportType !== 'entriesByEvent' && reportType !== 'pointStandings' && reportType !== 'resultsList' && reportType !== 'brokenRecords' && reportType !== 'blankTimingSheets') return

    let pdf: string
    let exported: string
    let hdrInfo: PdfHeaderInfo

    if (reportType === 'marshallingSheets') {
      // Beach check-in sheet: one page per selected event, a box per registered athlete/team.
      const timing = (window as any).api?.timing
      if (!timing) return
      const res = await timing.generateMarshallingSheets([...selectedEventIds], lang)
      if (!res.ok) { alert(`Erreur: ${res.error}`); return }
      pdf = res.html
      exported = '' // No HTML export
      hdrInfo = { line1: '', line2: '', today: '' }
    } else if (reportType === 'positionSheets') {
      // Beach position entry sheets: one per selected event, rows = entries + 4 (max maxentries).
      // Like the timing sheets they carry no page header.
      const timing = (window as any).api?.timing
      if (!timing) return
      const res = await timing.generatePositionSheets([...selectedEventIds], lang)
      if (!res.ok) { alert(`Erreur: ${res.error}`); return }
      pdf = res.html
      exported = '' // No HTML export
      hdrInfo = { line1: '', line2: '', today: '' }
    } else if (reportType === 'timingSheets' || reportType === 'blankTimingSheets') {
      // Barcoded strips for the selected events' seeded heats, or blank hand-filled strips.
      // The sheets carry no page header (the OCR reads the strips), so the header stays empty.
      const timing = (window as any).api?.timing
      if (!timing) return
      const res = reportType === 'timingSheets'
        ? await timing.generateSheets([...selectedEventIds], lang)
        : await timing.generateBlankSheets(1)
      if (!res.ok) { alert(`Erreur: ${res.error}`); return }
      pdf = res.html
      exported = '' // No HTML export
      hdrInfo = { line1: '', line2: '', today: '' }
    } else if (reportType === 'beachNumbers') {
      // Fetch beach number report data from main process
      const rows = await dbApi()?.getBeachNumberReport() as BeachNumberReportRow[] | undefined
      pdf = generateBeachNumbersPdfHtml(rows ?? [])
      exported = '' // No HTML export for beachNumbers
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'beachNumbers')
    } else if (reportType === 'entriesByEvent') {
      // Fetch entries by event from main process
      const eventIds = [...selectedEventIds]
      if (eventIds.length === 0) return
      const rows = await dbApi()?.getEntriesByEvent(eventIds) as EntryByEventReportRow[] | undefined
      const isBeach = meetType === 'BEACH'
      pdf = generateEntriesByEventPdfHtml(rows ?? [], isBeach, lang, sections)
      exported = '' // No HTML export
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'entriesByEvent')
    } else if (reportType === 'pointStandings') {
      // Fetch point standings from main process
      const eventIds = [...selectedEventIds]
      if (eventIds.length === 0) return
      const data = await dbApi()?.getPointStandings(eventIds) as PointStandingsData | undefined
      if (!data || data.groups.length === 0) {
        alert(tx('Aucune donnée de classement aux points disponible. Vérifiez que des résultats existent pour les épreuves sélectionnées.', 'No point standings data available. Check that results exist for the selected events.'))
        return
      }
      pdf = generatePointStandingsPdfHtml(data)
      exported = '' // No HTML export
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'pointStandings')
    } else if (reportType === 'brokenRecords') {
      const eventIds = [...selectedEventIds]
      const rows = (await dbApi()?.getBrokenRecordsReport?.(eventIds)) ?? []
      pdf = generateBrokenRecordsPdfHtml(rows)
      exported = ''
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'brokenRecords')
    } else if (reportType === 'resultsList') {
      // Fetch per-event results (split by age group) from main process
      const eventIds = [...selectedEventIds]
      if (eventIds.length === 0) return
      const eventRows = await dbApi()?.getResultsList(eventIds) as ResultsListEventRow[] | undefined
      const resultsByEvent = new Map((eventRows ?? []).map(e => [e.eventId, e]))
      pdf = generateResultsListPdfHtml(sections, resultsByEvent, meetType === 'BEACH')
      exported = '' // No HTML export for resultsList
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'resultsList')
    } else if (reportType === 'combinedResults') {
      // Fetch combined results from main process
      const eventIds = [...selectedEventIds]
      if (eventIds.length === 0) return
      const categories = await dbApi()?.getCombinedResults(eventIds) as CombinedResultCategory[] | undefined
      if (!categories || categories.length === 0) {
        alert(tx('Aucun résultat combiné disponible. Vérifiez que des résultats existent pour les épreuves sélectionnées.', 'No combined results available. Check that results exist for the selected events.'))
        return
      }
      pdf = generateCombinedResultsPdfHtml(categories)
      exported = '' // No HTML export for combinedResults
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, 'combinedResults')
    } else if (reportType === 'startList') {
      // Determine lane range from sessions
      let laneMin = 1
      let laneMax = 8
      for (const hs of heatSessions) {
        if (hs.laneMin < laneMin) laneMin = hs.laneMin
        if (hs.laneMax > laneMax) laneMax = hs.laneMax
      }
      if (heatSessions.length > 0) {
        laneMin = Math.min(...heatSessions.map(s => s.laneMin))
        laneMax = Math.max(...heatSessions.map(s => s.laneMax))
      }
      pdf = generateStartListPdfHtml(sections, laneMin, laneMax, meetInfo)
      exported = '' // No HTML export for startList
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, reportType)
    } else {
      exported = generateHeatListHtml(meetInfo, sections, true)
      pdf = generatePdfHtml(sections)
      hdrInfo = buildPdfHeaderInfo(meetInfo, sections, reportType)
    }

    setExportHtml(exported)
    setPdfHtml(pdf)
    setPdfHeaderInfo(hdrInfo)
    setGenerating(true)
    setPreviewUrl(null)
    try {
      const result = await reportApi()?.previewPdf(pdf, hdrInfo)
      if (result?.ok) {
        const bytes = atob(result.data)
        const arr = new Uint8Array(bytes.length)
        for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
        const blob = new Blob([arr], { type: 'application/pdf' })
        setPreviewUrl(URL.createObjectURL(blob))
      }
    } catch (err) {
      console.error('PDF preview error', err)
    } finally {
      setGenerating(false)
    }
  }

  // ── Print / PDF / HTML ─────────────────────────────────────────────────────

  async function handleSavePdf() {
    if (!pdfHtml || !pdfHeaderInfo) return
    const r = await reportApi()?.savePdf(pdfHtml, pdfHeaderInfo, REPORT_LABELS[lang][reportType])
    if (r && !r.ok && !r.canceled) alert(`Erreur PDF: ${r.error}`)
  }

  async function handleSaveHtml() {
    if (!exportHtml) return
    const r = await reportApi()?.saveHtml(exportHtml, REPORT_LABELS[lang][reportType])
    if (r && !r.ok && !r.canceled) alert(`Erreur HTML: ${r.error}`)
  }

  // ── UI ─────────────────────────────────────────────────────────────────────

  const hasPreview = previewUrl !== null || generating

  return (
    <div className="flex flex-col h-full bg-gray-100" style={{ userSelect: 'none' }}>

      {/* ── Top toolbar ── */}
      <div className="flex items-center gap-2 px-3 py-2 bg-gray-200 border-b border-gray-300 shrink-0">
        <label className="text-xs font-medium text-gray-600">Rapport:</label>
        <select
          className="text-xs border border-gray-400 bg-white px-2 py-0.5 h-6"
          value={reportType}
          onChange={e => setReportType(e.target.value as ReportType)}
        >
          <option value="heatList">{REPORT_LABELS[lang].heatList}</option>
          <option value="startList">{REPORT_LABELS[lang].startList}</option>
          {meetType !== 'BEACH' && (
            <>
              <option value="timingSheets">{REPORT_LABELS[lang].timingSheets}</option>
              <option value="blankTimingSheets">{REPORT_LABELS[lang].blankTimingSheets}</option>
            </>
          )}
          <option value="entriesByEvent">{REPORT_LABELS[lang].entriesByEvent}</option>
          <option value="resultsList">{REPORT_LABELS[lang].resultsList}</option>
          {meetType !== 'BEACH' && (
            <option value="brokenRecords">{REPORT_LABELS[lang].brokenRecords}</option>
          )}
          <option value="combinedResults">{REPORT_LABELS[lang].combinedResults}</option>
          <option value="pointStandings">{REPORT_LABELS[lang].pointStandings}</option>
          {meetType === 'BEACH' && (
            <>
              <option value="marshallingSheets">{REPORT_LABELS[lang].marshallingSheets}</option>
              <option value="positionSheets">{REPORT_LABELS[lang].positionSheets}</option>
              <option value="beachNumbers">{REPORT_LABELS[lang].beachNumbers}</option>
            </>
          )}
        </select>
        <button
          onClick={handleGenerate}
          disabled={(selectedEventIds.size === 0 && !NO_SELECTION_REPORTS.includes(reportType)) || loading || generating}
          className="px-3 py-0.5 h-6 text-xs bg-blue-600 text-white border border-blue-700 hover:bg-blue-700 disabled:opacity-40"
        >
          {generating ? tx('Génération…', 'Generating…') : tx('Générer', 'Generate')}
        </button>
      </div>

      {/* ── Main area ── */}
      <div className="flex flex-1 overflow-hidden">

        {/* ── Left: cascade session/event selector ── */}
        <div className="w-72 border-r border-gray-300 bg-white flex flex-col shrink-0">
          <div className="px-2 py-1 text-xs font-semibold text-gray-500 bg-gray-50 border-b border-gray-200">
            {tx('Sessions / Épreuves', 'Sessions / Events')}
          </div>
          <div className="flex-1 overflow-y-auto text-xs">
            {loading && (
              <div className="p-3 text-gray-400 italic">Chargement…</div>
            )}
            {!loading && flatItems.length === 0 && (
              <div className="p-3 text-gray-400 italic">{tx('Aucune donnée', 'No data')}</div>
            )}
            {flatItems.map((item, idx) => {
              const isSession = item.type === 'session'
              const isCollapsed = isSession && collapsedSessions.has(item.id)
              const selected = isSession
                ? isSessionSelected(item.id)
                : selectedEventIds.has(item.id)
              const partial = isSession && isSessionPartial(item.id)

              return (
                <div
                  key={item.key}
                  onClick={e => handleItemClick(idx, item, e)}
                  className={[
                    'flex items-center gap-1 px-2 cursor-default',
                    isSession
                      ? 'py-1 font-semibold border-b border-gray-100 bg-gray-50 hover:bg-gray-100'
                      : 'py-0.5 pl-7 hover:bg-gray-50',
                    selected && !partial ? 'bg-blue-100 text-blue-900 hover:bg-blue-100' : '',
                    partial ? 'bg-blue-50 text-blue-800' : '',
                  ].filter(Boolean).join(' ')}
                >
                  {isSession && (
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); toggleSessionCollapse(item.id) }}
                      className="w-4 h-4 flex items-center justify-center text-[10px] text-gray-500 hover:text-gray-800 shrink-0"
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? tx('Déplier la session', 'Expand session') : tx('Replier la session', 'Collapse session')}
                    >
                      {isCollapsed ? '▶' : '▼'}
                    </button>
                  )}
                  {/* checkbox-like indicator */}
                  <span className={[
                    'w-3 h-3 border flex items-center justify-center shrink-0',
                    selected && !partial ? 'bg-blue-600 border-blue-700' : 'bg-white border-gray-400',
                    partial ? 'bg-blue-300 border-blue-500' : '',
                  ].join(' ')}>
                    {(selected || partial) && (
                      <span className="text-white text-[8px] leading-none">
                        {partial ? '–' : '✓'}
                      </span>
                    )}
                  </span>
                  <span className="truncate">{item.label}</span>
                </div>
              )
            })}
          </div>
          {/* Selection summary */}
          <div className="px-2 py-1 text-xs text-gray-500 border-t border-gray-200 bg-gray-50">
            {lang === 'en'
              ? `${selectedEventIds.size} event${selectedEventIds.size !== 1 ? 's' : ''} selected`
              : `${selectedEventIds.size} épreuve${selectedEventIds.size !== 1 ? 's' : ''} sélectionnée${selectedEventIds.size !== 1 ? 's' : ''}`}
          </div>
        </div>

        {/* ── Right: preview pane ── */}
        <div className="flex flex-col flex-1 overflow-hidden">

          {/* Preview toolbar */}
          <div className="flex items-center gap-1 px-3 py-1.5 bg-gray-200 border-b border-gray-300 shrink-0">
            <button
              onClick={handleSavePdf}
              disabled={!pdfHtml || generating}
              className="px-3 py-0.5 text-xs border border-gray-400 bg-white hover:bg-gray-100 disabled:opacity-40"
            >
              PDF
            </button>
            <button
              onClick={handleSaveHtml}
              disabled={!exportHtml || generating || reportType === 'startList' || reportType === 'combinedResults' || reportType === 'beachNumbers' || reportType === 'entriesByEvent' || reportType === 'pointStandings' || reportType === 'resultsList' || reportType === 'brokenRecords'}
              className="px-3 py-0.5 text-xs border border-gray-400 bg-white hover:bg-gray-100 disabled:opacity-40"
            >
              HTML
            </button>
          </div>

          {/* Preview iframe */}
          <div className="flex-1 overflow-hidden bg-gray-500 relative">
            {!hasPreview && (
              <div className="flex items-center justify-center h-full text-gray-300 text-sm italic">
                {tx('Sélectionnez des épreuves et cliquez sur', 'Select events and click')} <span className="mx-1 px-2 bg-gray-600 rounded">{tx('Générer', 'Generate')}</span>
              </div>
            )}
            {generating && (
              <div className="absolute inset-0 flex items-center justify-center bg-gray-700/70 z-10">
                <span className="text-white text-sm">{tx("Génération de l'aperçu…", 'Generating preview…')}</span>
              </div>
            )}
            {previewUrl && (
              <iframe
                ref={iframeRef}
                src={previewUrl}
                className="w-full h-full border-0"
                title={tx('Aperçu du rapport', 'Report preview')}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
