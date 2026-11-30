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
 * Timing sheet PDF generator.
 *
 * Produces printable sheets in PORTRAIT with 3 lane strips per page
 * (plus blank, hand-identified strips — see generateBlankTimingSheetsHtml).
 * Each strip includes:
 * - Code128B barcode (rendered as inline SVG)
 * - Event info (name, heat, lane, athlete)
 * - TWO rows of underlined M : SS . HH fields (Chrono 1 and Chrono 2)
 * - Corner registration marks for perspective correction during scanning
 *
 * Each strip has BOTH judges' time entry on the same slip, so we only
 * need one sheet per lane (not one per judge).
 */

import { encodeBarcode } from './timingBarcode'
import { newBlankBatchId, makeBlankSheetCode } from './blankTimingSheet'

export interface TimingSheetLane {
  eventNumber: number
  swimEventId: number
  eventName: string
  heatNumber: number
  lane: number
  athleteName?: string
  clubCode?: string
  /** Printed instead of "Série N" — final heats read "Finale A, 15-18" like Splash */
  heatLabel?: string
  /** Simulated hand-written content (test sheets only — scripts/generate_results.py --sheets-pdf) */
  handwriting?: SheetHandwriting
  /** Print this lane on a "Fiche vierge" (no printed identity, hand-identified) — test sheets only */
  blank?: boolean
}

/** What a lane judge could have written on a strip. Times are "M:SS.HH". */
export interface SheetHandwriting {
  chrono1?: string
  chrono2?: string
  initials?: [string, string]
  /** A ticked DNS / DNF box, or DSQ with its code in the code box */
  flag?: 'DNS' | 'DNF' | 'DSQ'
  dsqCode?: string
  /** Seeds the pen jitter, so the same input always draws the same sheet */
  seed?: number
  /** Blank strips only: the hand-written Épreuve / Série / Couloir and swimmer line */
  identity?: { eventNumber: number; heatNumber: number; lane: number; name?: string }
}

export interface TimingSheetPage {
  strips: TimingSheetLane[] // 1-3 strips per page
}

/**
 * Generate all timing sheet pages for a given heat.
 * Groups lanes into pages of 3 strips each.
 * Each strip has both judges' time fields (no separate judge sheets needed).
 */
export function buildTimingSheetPages(
  swimEventId: number,
  eventNumber: number,
  eventName: string,
  heatNumber: number,
  lanes: number[],
  _judgeNumber?: number, // kept for API compat but ignored — both judges on same strip
  athleteNames?: Map<number, string>,
  clubCodes?: Map<number, string>,
  heatLabel?: string
): TimingSheetPage[] {
  const pages: TimingSheetPage[] = []
  for (let i = 0; i < lanes.length; i += 3) {
    const chunk = lanes.slice(i, i + 3)
    const strips: TimingSheetLane[] = chunk.map((lane) => ({
      eventNumber,
      swimEventId,
      eventName,
      heatNumber,
      lane,
      athleteName: athleteNames?.get(lane),
      clubCode: clubCodes?.get(lane),
      heatLabel,
    }))
    pages.push({ strips })
  }
  return pages
}

// ── HTML-based PDF generation ─────────────────────────────────────────────────

const SHEET_STYLES = `
    <style>
      @page { margin: 0; size: letter portrait; }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; }
      .page {
        width: 8.5in; height: 11in;
        page-break-after: always;
        padding: 0.3in 0.4in;
        display: flex; flex-direction: column;
        justify-content: flex-start;
        gap: 0.15in;
      }
      .page:last-child { page-break-after: avoid; }
      .strip {
        border: 1.5px solid #000;
        padding: 0.15in 0.25in;
        position: relative;
        height: 3.2in;
        display: flex; flex-direction: column;
        justify-content: space-between;
      }
      .cut-line {
        border-top: 1px dashed #aaa;
        margin: 0.05in 0;
        position: relative;
      }
      .cut-line::after {
        content: '✂';
        position: absolute;
        left: -0.15in;
        top: -0.4em;
        font-size: 10pt;
        color: #aaa;
      }
      .strip-header {
        margin-bottom: 0.05in;
      }
      .strip-info { font-size: 10pt; }
      .strip-info .event-name { font-weight: bold; font-size: 12pt; }
      .strip-info .details { color: #222; margin-top: 3pt; font-size: 10pt; }
      .strip-info .athlete { color: #444; font-weight: 500; margin-top: 2pt; font-size: 10pt; }
      .barcode-area { text-align: center; margin-top: 0.1in; }
      /* 48pt (was 60pt): with the athlete line, 60pt pushed the M/S/H digit labels
         out below the strip border. Code128 reads by bar width, height is ample. */
      .barcode-area svg { height: 42pt; width: 100%; }
      .barcode-text { font-family: monospace; font-size: 11pt; color: #000; margin-top: 3pt; text-align: center; font-weight: bold; letter-spacing: 2pt; }
      .judges-section { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 0.08in; }
      .judge-row { display: flex; align-items: flex-end; gap: 0.1in; }
      .judge-label { font-size: 9pt; font-weight: bold; width: 0.55in; text-align: right; color: #333; padding-bottom: 3pt; }
      /* Times: one underline per group (M : SS . HH) — free handwriting, but the
         printed separators still tell the reader which digits are which. */
      .digit-row { display: flex; align-items: flex-end; gap: 4pt; }
      .time-line { height: 0.48in; border-bottom: 2px solid #000; }
      .time-m { width: 0.5in; }
      .time-ss, .time-hh { width: 0.85in; }
      .separator { font-size: 20pt; font-weight: bold; width: 0.14in; text-align: center; line-height: 1; padding-bottom: 1pt; }      /* Judge's initials / signature, right end of each chrono row */
      .sig { margin-left: auto; display: flex; align-items: flex-end; gap: 6pt; }
      .sig-label { font-size: 9pt; color: #444; padding-bottom: 3pt; }
      .sig-line { width: 1.6in; height: 0.48in; border-bottom: 1.5px solid #000; }
      .labels-row { display: flex; align-items: flex-end; justify-content: space-between; }
      /* No-show / did-not-finish / disqualified: tick a box, or write the 2-digit DSQ code */
      .status-flags { display: flex; align-items: center; gap: 0.16in; font-size: 9pt; font-weight: bold; color: #111; }
      .flag { display: flex; align-items: center; gap: 4pt; }
      .flag-box { width: 0.2in; height: 0.2in; border: 1.5px solid #000; }
      .code-box { width: 0.5in; height: 0.26in; border: 1.5px solid #000; }
      .digit-labels { display: flex; gap: 4pt; margin-left: 0.65in; margin-top: 1pt; }
      .digit-labels span { text-align: center; font-size: 7pt; color: #999; }
      .digit-labels .sep-space { width: 0.14in; }
      /* Simulated handwriting (SheetHandwriting): a pen font, jittered per mark */
      .ink { font-family: 'Ink Free', 'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive; color: #1a2a8a; display: inline-block; line-height: 1; }
      .time-line, .sig-line, .code-box, .flag-box { position: relative; }
      .time-line .ink { position: absolute; left: 0; right: 0; bottom: 2pt; text-align: center; font-size: 24pt; }
      .sig-line .ink { position: absolute; left: 0.2in; bottom: 3pt; font-size: 18pt; }
      .code-box .ink { position: absolute; left: 0; right: 0; top: 0; text-align: center; font-size: 15pt; }
      .flag-box .ink { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
      .flag-box { font-size: 17pt; line-height: 1; }
      /* Backgrounds are dropped when printing (the app prints with printBackground: false): force the marks */
      .id-line, .name-line { position: relative; }
      .id-line .ink { position: absolute; left: 0.1in; right: 0; bottom: 2pt; font-size: 24pt; }
      .name-line .ink { position: absolute; left: 0.1in; bottom: 1pt; font-size: 15pt; }
      .reg-mark { position: absolute; width: 6pt; height: 6pt; background: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .reg-tl { top: 3pt; left: 3pt; }
      .reg-tr { top: 3pt; right: 3pt; }
      .reg-bl { bottom: 3pt; left: 3pt; }
      .reg-br { bottom: 3pt; right: 3pt; }
      /* Blank strip: hand-written identity on underlines */
      /* Blank strip carries a barcode too: tighter spacing so everything still fits the 3.2in strip */
      .blank-barcode { margin-top: 0; }
      .blank-barcode svg { height: 40pt; }
      .id-row { display: flex; align-items: flex-end; gap: 0.3in; margin-top: 0.05in; }
      .id-field { display: flex; align-items: flex-end; gap: 6pt; }
      .id-label { font-size: 12pt; font-weight: bold; }
      .id-line { width: 1.1in; height: 0.4in; border-bottom: 2px solid #000; }
      .name-row { display: flex; align-items: flex-end; gap: 6pt; margin-top: 0.05in; }
      .name-label { font-size: 9pt; color: #444; white-space: nowrap; }
      .name-line { flex: 1; height: 0.26in; border-bottom: 1px solid #666; }
    </style>
`

/** Deterministic pen jitter in [-1, 1) for the n-th mark of a sheet. */
const jitter = (seed: number, n: number): number => {
  const x = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453
  return (x - Math.floor(x)) * 2 - 1
}

/** A hand-written mark: slightly rotated, shifted and resized. */
const ink = (text: string, seed: number, n: number, amp = 1): string =>
  `<span class="ink" style="transform: translate(${(jitter(seed, n) * 3 * amp).toFixed(1)}pt, ${(jitter(seed, n + 50) * 2 * amp).toFixed(1)}pt) rotate(${(jitter(seed, n + 99) * 4).toFixed(1)}deg); font-size: ${(100 + jitter(seed, n + 7) * 8).toFixed(0)}%">${escHtml(text)}</span>`

/** "1:05.32" → its three hand-written groups. */
const splitTime = (t?: string): [string, string, string] | null => {
  const m = t?.match(/^(\d+):(\d{2})\.(\d{2})$/)
  return m ? [m[1], m[2], m[3]] : null
}

/** One chrono row: M : SS . HH on underlines (hand-filled when `time` is given). */
const chronoRowHtml = (label: string, time?: string, initials?: string, seed = 0, n = 0): string => {
  const g = splitTime(time)
  const mark = (v: string | undefined, k: number): string => (v ? ink(v, seed, n + k) : '')
  return `
  <div class="judge-row">
    <div class="judge-label">${label}</div>
    <div class="digit-row">
      <div class="time-line time-m">${mark(g?.[0], 0)}</div>
      <div class="separator">:</div>
      <div class="time-line time-ss">${mark(g?.[1], 1)}</div>
      <div class="separator">.</div>
      <div class="time-line time-hh">${mark(g?.[2], 2)}</div>
    </div>
    <div class="sig">
      <span class="sig-label">Initiales</span>
      <span class="sig-line">${mark(initials, 3)}</span>
    </div>
  </div>`
}

/** Chrono 1 / Chrono 2 rows (M:SS.HH) — shared by barcoded and blank strips. */
const chronoRowsHtml = (hw?: SheetHandwriting): string => {
  const seed = hw?.seed ?? 0
  const tick = (flag: 'DNS' | 'DNF'): string => (hw?.flag === flag ? ink('X', seed, 20 + flag.length + (flag === 'DNS' ? 0 : 5), 0.3) : '')
  const code = hw?.flag === 'DSQ' && hw.dsqCode ? ink(hw.dsqCode, seed, 40) : ''
  return `
<div class="judges-section">
  ${chronoRowHtml('Chrono 1', hw?.chrono1, hw?.initials?.[0], seed, 0)}
  ${chronoRowHtml('Chrono 2', hw?.chrono2, hw?.initials?.[1], seed, 10)}
  <div class="labels-row">
    <div class="digit-labels">
      <span class="time-m">min</span>
      <span class="sep-space"></span>
      <span class="time-ss">sec</span>
      <span class="sep-space"></span>
      <span class="time-hh">1/100</span>
    </div>
    <div class="status-flags">
      <span class="flag"><span class="flag-box">${tick('DNS')}</span>DNS</span>
      <span class="flag"><span class="flag-box">${tick('DNF')}</span>DNF</span>
      <span class="flag">DSQ<span class="code-box">${code}</span></span>
    </div>
  </div>
</div>
`
}

/** One "Fiche vierge" strip: own barcode, Épreuve / Série / Couloir on underlines (hand-filled when `hw.identity`). */
const blankStripHtml = (code: string, hw?: SheetHandwriting): string => {
  const seed = hw?.seed ?? 0
  const id = hw?.identity
  const field = (v: number | undefined, k: number): string => (v != null ? ink(String(v), seed, 60 + k) : '')
  return `
        <div class="strip">
          <div class="reg-mark reg-tl"></div>
          <div class="reg-mark reg-tr"></div>
          <div class="reg-mark reg-bl"></div>
          <div class="reg-mark reg-br"></div>
          <div class="barcode-area blank-barcode">
            ${generateCode128Svg(code)}
            <div class="barcode-text">FICHE VIERGE &nbsp;·&nbsp; ${code}</div>
          </div>
          <div class="id-row">
            <div class="id-field"><span class="id-label">Épreuve</span><span class="id-line">${field(id?.eventNumber, 0)}</span></div>
            <div class="id-field"><span class="id-label">Série</span><span class="id-line">${field(id?.heatNumber, 1)}</span></div>
            <div class="id-field"><span class="id-label">Couloir</span><span class="id-line">${field(id?.lane, 2)}</span></div>
          </div>
          <div class="name-row"><span class="name-label">Nageur / équipe (club)</span><span class="name-line">${id?.name ? ink(id.name, seed, 70) : ''}</span></div>
          ${chronoRowsHtml(hw)}
        </div>
      `
}

/**
 * Generate the HTML content for timing sheets (portrait, 3 strips/page).
 * Each strip has two judge time-entry rows.
 */
export function generateTimingSheetsHtml(heatPages: TimingSheetPage[]): string {
  // Strips are cut with scissors and handed to lane judges, so heats don't need
  // their own sheets: repack every strip, across heats, 3 per sheet.
  const allStrips = heatPages.flatMap((p) => p.strips)
  const pages: TimingSheetPage[] = []
  for (let i = 0; i < allStrips.length; i += 3) pages.push({ strips: allStrips.slice(i, i + 3) })

  const batchId = newBlankBatchId()
  let blankCount = 0
  const pagesHtml = pages.map((page) => {
    const stripsHtml = page.strips.map((strip) => {
      if (strip.blank) return blankStripHtml(makeBlankSheetCode(batchId, ++blankCount), strip.handwriting)
      // Barcode encodes lane with judge=1 (the strip covers both judges, barcode identifies the lane)
      const barcodeValue = encodeBarcode(strip.eventNumber, strip.swimEventId, strip.heatNumber, strip.lane, 1)
      const barcodeSvg = generateCode128Svg(barcodeValue)
      return `
        <div class="strip">
          <div class="reg-mark reg-tl"></div>
          <div class="reg-mark reg-tr"></div>
          <div class="reg-mark reg-bl"></div>
          <div class="reg-mark reg-br"></div>
          <div class="strip-header">
            <div class="strip-info">
              <div class="event-name">Épr. ${strip.eventNumber}: ${escHtml(strip.eventName)}</div>
              <div class="details">${escHtml(strip.heatLabel ?? `Série ${strip.heatNumber}`)} &nbsp;|&nbsp; Couloir ${strip.lane}</div>
              ${strip.athleteName ? `<div class="athlete">${escHtml(strip.athleteName)}${strip.clubCode ? ` <span style="color:#666">(${escHtml(strip.clubCode)})</span>` : ''}</div>` : ''}
            </div>
          </div>
          <div class="barcode-area">
            ${barcodeSvg}
            <div class="barcode-text">${barcodeValue}</div>
          </div>
          ${chronoRowsHtml(strip.handwriting)}
        </div>
      `
    }).join('<div class="cut-line"></div>')

    return `<div class="page">${stripsHtml}</div>`
  }).join('')

  return wrapSheetsHtml(pagesHtml)
}

/**
 * Blank timing sheets (late arrivals / missing sheets): same strip as above,
 * but no barcode — Épreuve / Série / Couloir are hand-written on underlines,
 * and Gemini reads them back along with the times (BLANK_SHEET_PROMPT).
 */
export function generateBlankTimingSheetsHtml(pageCount = 1): string {
  const pages = Math.max(1, Math.min(50, Math.floor(pageCount) || 1))
  const batchId = newBlankBatchId()
  let n = 0
  // Each strip gets its own Code128 `FV-<batch>-<nn>` so the scanner triggers on it
  // (hands-free) and two blank strips are never mistaken for one another.
  const strip = () => blankStripHtml(makeBlankSheetCode(batchId, ++n))
  const page = () => `<div class="page">${[strip(), strip(), strip()].join('<div class="cut-line"></div>')}</div>`
  return wrapSheetsHtml(Array.from({ length: pages }, page).join(''))
}

function wrapSheetsHtml(pagesHtml: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${SHEET_STYLES}</head><body>${pagesHtml}</body></html>`
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ── Code128B barcode SVG generator ────────────────────────────────────────────

/**
 * Code128B encoding table.
 * Each entry is a pattern of bar/space widths (6 elements for data, 7 for stop).
 */
const CODE128B_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', // 0-4
  '131222', '122213', '122312', '132212', '221213', // 5-9
  '221312', '231212', '112232', '122132', '122231', // 10-14
  '113222', '123122', '123221', '223211', '221132', // 15-19
  '221231', '213212', '223112', '312131', '311222', // 20-24
  '321122', '321221', '312212', '322112', '322211', // 25-29
  '212123', '212321', '232121', '111323', '131123', // 30-34
  '131321', '112313', '132113', '132311', '211313', // 35-39
  '231113', '231311', '112133', '112331', '132131', // 40-44
  '113123', '113321', '133121', '313121', '211331', // 45-49
  '231131', '213113', '213311', '213131', '311123', // 50-54
  '311321', '331121', '312113', '312311', '332111', // 55-59
  '314111', '221411', '431111', '111224', '111422', // 60-64
  '121124', '121421', '141122', '141221', '112214', // 65-69
  '112412', '122114', '122411', '142112', '142211', // 70-74
  '241211', '221114', '413111', '241112', '134111', // 75-79
  '111242', '121142', '121241', '114212', '124112', // 80-84
  '124211', '411212', '421112', '421211', '212141', // 85-89
  '214121', '412121', '111143', '111341', '131141', // 90-94
  '114113', '114311', '411113', '411311', '113141', // 95-99
  '114131', '311141', '411131', '211412', '211214', // 100-104
  '211232',                                          // 105 (Start Code B)
  '2331112',                                         // 106 (Stop)
]

const START_B = 104
const STOP = 106

/**
 * Generate an inline SVG string for a Code128B barcode.
 */
function generateCode128Svg(text: string): string {
  // Encode to Code128B values
  const values: number[] = [START_B]
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) - 32
    if (code < 0 || code > 95) continue
    values.push(code)
  }

  // Calculate checksum
  let checksum = values[0]
  for (let i = 1; i < values.length; i++) {
    checksum += values[i] * i
  }
  checksum = checksum % 103
  values.push(checksum)
  values.push(STOP)

  // Convert to bar widths
  const bars: number[] = []
  for (const val of values) {
    const pattern = CODE128B_PATTERNS[val]
    for (const ch of pattern) {
      bars.push(parseInt(ch, 10))
    }
  }

  // Calculate total width in modules
  const totalModules = bars.reduce((sum, w) => sum + w, 0)
  const quietZone = 10
  const fullWidth = totalModules + quietZone * 2

  // Generate SVG
  const height = 50
  let x = quietZone
  let isBar = true
  const rects: string[] = []

  for (const width of bars) {
    if (isBar) {
      rects.push(`<rect x="${x}" y="0" width="${width}" height="${height}" fill="#000"/>`)
    }
    x += width
    isBar = !isBar
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fullWidth} ${height}" preserveAspectRatio="none">${rects.join('')}</svg>`
}