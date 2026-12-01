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
 * Beach position entry sheet PDF generator (Reports tab → "Fiches positions").
 *
 * Beach events are ranked (finish order), not timed — officials watch the
 * finish and write down each athlete's beach number next to the FINISH
 * POSITION they crossed in (position is known first — it's the order they
 * watch athletes finish in — the beach number is what they read off the
 * athlete and write down). Beach prelims are run on the beach, so an event is
 * a single heat: ONE sheet per event, with a pre-printed position number
 * (1, 2, 3, ...) per row and a blank box to write the beach number in.
 *
 * Row count = registered entries + EXTRA_ROWS (late marshalled athletes), never
 * more than the event's position limit (maxentries): a final cannot physically
 * hold more, and the app refuses a position above it.
 *
 * Rows are a fixed, uniform size, ROWS_PER_PAGE per page (a 16-place final is
 * exactly one page); a longer event (e.g. 40 places) continues on the next
 * page(s) with the numbering carried on. Fixed `in` heights rather than
 * computed-to-fill ones: 100vh and stretch-to-fit inline heights proved
 * unreliable against Electron's real print path.
 */

export type PositionSheetLang = 'fr' | 'en'

export interface PositionSheetEvent {
  eventNumber: number
  eventName: string
  genderLabel: string
  /** Registered entries in the event (DNS ones included: they may still turn up) */
  entryCount: number
  /** Position limit (maxentries); the sheet never has more rows than this. Absent/0 = no limit */
  maxPositions?: number
}

export const EXTRA_ROWS = 4
export const ROWS_PER_PAGE = 16
const ROW_HEIGHT_IN = 0.55

const TEXT: Record<PositionSheetLang, { event: string; position: string; beachNo: string; cont: string }> = {
  fr: { event: 'Épr.', position: 'Position', beachNo: '# plage', cont: 'suite' },
  en: { event: 'Event', position: 'Position', beachNo: 'Beach #', cont: 'cont.' },
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Number of position rows an event's sheet gets. */
export function positionSheetRowCount(entryCount: number, maxPositions?: number): number {
  const rows = entryCount + EXTRA_ROWS
  return maxPositions && maxPositions > 0 ? Math.min(rows, maxPositions) : rows
}

/**
 * Generate the HTML content for beach position entry sheets: one numbered position list per
 * event (position pre-printed, beach number blank), continuing on further pages past
 * ROWS_PER_PAGE rows.
 */
export function generatePositionSheetsHtml(events: PositionSheetEvent[], lang: PositionSheetLang = 'fr'): string {
  const tx = TEXT[lang]
  const styles = `
    <style>
      @page { size: letter portrait; }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: Arial, Helvetica, sans-serif; }
      .sheet-page {
        page-break-after: always;
        break-after: page;
      }
      .sheet-page:last-child { page-break-after: auto; break-after: auto; }
      .sheet-title {
        font-weight: bold;
        font-size: 13pt;
        padding: 6pt 8pt;
        background: #e8e8e8;
        border: 1.5px solid #000;
        border-bottom: none;
      }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      col.pos-col { width: 35%; }
      col.id-col { width: 65%; }
      th {
        font-size: 10pt;
        padding: 4pt 8pt;
        background: #f4f4f4;
        border: 1.5px solid #000;
        text-align: left;
      }
      th.pos-col, td.pos-col { text-align: center; }
      td {
        border: 1px solid #999;
        padding: 2pt 8pt;
        height: ${ROW_HEIGHT_IN}in;
      }
      td.pos-col {
        font-family: monospace;
        font-size: 14pt;
        font-weight: bold;
        border-left: 1.5px solid #000;
        border-right: 1.5px solid #000;
      }
      td.id-box { background: #fafafa; }
      tr.late-row td.pos-col { color: #bbb; }
    </style>
  `

  const pagesHtml = events.map((ev) => {
    const eventTitle = `${tx.event} ${ev.eventNumber}: ${escHtml(ev.genderLabel)}, ${escHtml(ev.eventName)}`
    const rowCount = positionSheetRowCount(ev.entryCount, ev.maxPositions)
    const pageCount = Math.max(1, Math.ceil(rowCount / ROWS_PER_PAGE))

    return Array.from({ length: pageCount }, (_, page) => {
      const first = page * ROWS_PER_PAGE
      const last = Math.min(first + ROWS_PER_PAGE, rowCount)
      const rows = Array.from({ length: last - first }, (_, k) => {
        const idx = first + k
        const late = idx >= ev.entryCount
        return `
          <tr${late ? ' class="late-row"' : ''}>
            <td class="pos-col">${idx + 1}</td>
            <td class="id-box"></td>
          </tr>
        `
      }).join('')
      const cont = page > 0 ? ` (${tx.cont} ${page + 1}/${pageCount})` : ''

      return `
        <div class="sheet-page">
          <div class="sheet-title">${eventTitle}${cont}</div>
          <table>
            <colgroup><col class="pos-col"><col class="id-col"></colgroup>
            <thead>
              <tr><th class="pos-col">${tx.position}</th><th class="id-col">${tx.beachNo}</th></tr>
            </thead>
            <tbody>
              ${rows}
            </tbody>
          </table>
        </div>
      `
    }).join('')
  }).join('')

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>${pagesHtml}</body></html>`
}
