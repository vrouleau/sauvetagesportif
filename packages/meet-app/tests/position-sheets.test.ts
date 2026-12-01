// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif (AGPL-3.0-or-later; see LICENSE).

/**
 * Beach position entry sheets: one sheet per event, rows = registered entries + 4 late rows,
 * never more than the event's position limit, continuing over pages of ROWS_PER_PAGE rows.
 */
import { describe, it, expect } from 'vitest'
import {
  generatePositionSheetsHtml, positionSheetRowCount, EXTRA_ROWS, ROWS_PER_PAGE,
  type PositionSheetEvent,
} from '../src/main/positionSheets'

const ev = (over: Partial<PositionSheetEvent> = {}): PositionSheetEvent => ({
  eventNumber: 1, eventName: 'Drapeau Sur Plage', genderLabel: 'Masculin', entryCount: 10, ...over,
})

const pages = (html: string) => html.split('class="sheet-page"').length - 1
const positions = (html: string) =>
  [...html.matchAll(/<td class="pos-col">(\d+)<\/td>/g)].map((m) => Number(m[1]))

describe('positionSheetRowCount', () => {
  it('is registered entries + 4 late rows', () => {
    expect(positionSheetRowCount(10)).toBe(10 + EXTRA_ROWS)
    expect(positionSheetRowCount(0)).toBe(EXTRA_ROWS)
  })

  it('is capped at the position limit', () => {
    expect(positionSheetRowCount(14, 16)).toBe(16)
    expect(positionSheetRowCount(30, 16)).toBe(16)
    expect(positionSheetRowCount(5, 16)).toBe(9)
  })

  it('has no cap when the limit is absent or 0', () => {
    expect(positionSheetRowCount(30, 0)).toBe(34)
    expect(positionSheetRowCount(30, undefined)).toBe(34)
  })
})

describe('generatePositionSheetsHtml', () => {
  it('prints one page per event with positions 1..n and blank bib boxes', () => {
    const html = generatePositionSheetsHtml([ev({ entryCount: 10, maxPositions: 16 })])
    expect(pages(html)).toBe(1)
    expect(positions(html)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1))
    expect((html.match(/<td class="id-box"><\/td>/g) ?? []).length).toBe(14)
  })

  it('has a page break per event', () => {
    const html = generatePositionSheetsHtml([ev({ eventNumber: 1 }), ev({ eventNumber: 2 }), ev({ eventNumber: 3 })])
    expect(pages(html)).toBe(3)
    expect(html).toContain('page-break-after: always')
    expect(html).toContain('Épr. 2: Masculin, Drapeau Sur Plage')
  })

  it('is capped at maxentries even when more are registered, with no 16-row ceiling beyond it', () => {
    const html = generatePositionSheetsHtml([ev({ entryCount: 50, maxPositions: 40 })])
    expect(positions(html)).toHaveLength(40)
    expect(Math.max(...positions(html))).toBe(40)
  })

  it('continues a long event over several pages, numbering carried on', () => {
    const html = generatePositionSheetsHtml([ev({ entryCount: 36, maxPositions: 40 })])
    expect(pages(html)).toBe(Math.ceil(40 / ROWS_PER_PAGE))
    expect(positions(html)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
    expect(html).toContain('(suite 2/3)')
    expect(html).toContain('(suite 3/3)')
    expect(html).not.toContain('(suite 1/')
  })

  it('a 16-place final is exactly one page', () => {
    const html = generatePositionSheetsHtml([ev({ entryCount: 16, maxPositions: 16 })])
    expect(pages(html)).toBe(1)
    expect(positions(html)).toHaveLength(16)
  })

  it('greys the late rows (past the registered entries) only', () => {
    const html = generatePositionSheetsHtml([ev({ entryCount: 3, maxPositions: 16 })])
    expect((html.match(/class="late-row"/g) ?? []).length).toBe(EXTRA_ROWS)
  })

  it('renders English labels when asked', () => {
    const html = generatePositionSheetsHtml([ev({ genderLabel: 'Men' })], 'en')
    expect(html).toContain('Event 1: Men')
    expect(html).toContain('Beach #')
  })

  it('escapes event names', () => {
    const html = generatePositionSheetsHtml([ev({ eventName: 'A <b> & "C"' })])
    expect(html).toContain('A &lt;b&gt; &amp; &quot;C&quot;')
  })

  it('returns an empty document body for no events', () => {
    expect(pages(generatePositionSheetsHtml([]))).toBe(0)
  })
})
