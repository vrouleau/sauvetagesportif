// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif (AGPL-3.0-or-later; see LICENSE).

/**
 * Beach marshalling presence sheet: one event per page, a check-in box per registered
 * athlete/team, bib order, built from the registrations.
 */
import { describe, it, expect } from 'vitest'
import {
  generateMarshallingSheetsHtml, buildMarshallingEvents, sortMarshallingEntries,
  MARSHALLING_ROWS_PER_PAGE, type MarshallingEvent, type MarshallingEntry,
} from '../src/main/marshallingSheets'

const entry = (n: number, over: Partial<MarshallingEntry> = {}): MarshallingEntry => ({
  beachNumber: `A${String(n).padStart(3, '0')}`, name: `NAME${n}, First`, club: 'Alpha', category: '15-18', ...over,
})
const event = (over: Partial<MarshallingEvent> = {}): MarshallingEvent => ({
  eventNumber: 1, eventName: 'Drapeau Sur Plage', genderLabel: 'Masculin', maxPositions: 16,
  entries: [entry(1), entry(2), entry(3)], ...over,
})
const pages = (html: string) => html.split('class="sheet-page"').length - 1
const boxes = (html: string) => (html.match(/class="box"/g) ?? []).length

describe('generateMarshallingSheetsHtml', () => {
  it('has one page per event with a check-in box per entry', () => {
    const html = generateMarshallingSheetsHtml([
      event({ eventNumber: 1 }),
      event({ eventNumber: 2, entries: [entry(1), entry(2)] }),
    ])
    expect(pages(html)).toBe(2)
    expect(boxes(html)).toBe(5)
    expect(html).toContain('page-break-after: always')
    expect(html).toContain('Épr. 2: Masculin, Drapeau Sur Plage')
  })

  it('shows how many entered and how many places', () => {
    expect(generateMarshallingSheetsHtml([event({ maxPositions: 16 })])).toContain('3 inscrits — 16 places')
    expect(generateMarshallingSheetsHtml([event({ maxPositions: undefined })])).not.toContain('places')
    expect(generateMarshallingSheetsHtml([event({ maxPositions: 8 })], 'en')).toContain('3 entered — 8 places')
  })

  it('continues a long event over several pages and never splits two events on one page', () => {
    const many = Array.from({ length: MARSHALLING_ROWS_PER_PAGE * 2 + 1 }, (_, i) => entry(i + 1))
    const html = generateMarshallingSheetsHtml([event({ entries: many }), event({ eventNumber: 2 })])
    expect(pages(html)).toBe(3 + 1)
    expect(boxes(html)).toBe(many.length + 3)
    expect(html).toContain('(suite 3/3)')
  })

  it('prints in bib order with unnumbered athletes last', () => {
    const sorted = sortMarshallingEntries([
      entry(3), entry(1, { beachNumber: '', name: 'ZED, Z' }), entry(2), entry(9, { beachNumber: '', name: 'ABE, A' }),
    ])
    expect(sorted.map((e) => e.beachNumber)).toEqual(['A002', 'A003', '', ''])
    expect(sorted.slice(2).map((e) => e.name)).toEqual(['ABE, A', 'ZED, Z'])
  })

  it('escapes names', () => {
    const html = generateMarshallingSheetsHtml([event({ entries: [entry(1, { name: '<b>O\'Neil</b> & "Co"' })] })])
    expect(html).toContain('&lt;b&gt;O\'Neil&lt;/b&gt; &amp; &quot;Co&quot;')
  })
})

describe('buildMarshallingEvents', () => {
  const events = [
    { id: 1, number: 1, nameFr: 'Drapeau', nameEn: 'Flags', gender: 'M' as const, positionLimit: 16 },
    { id: 2, number: 2, nameFr: 'Pause', nameEn: 'Break', gender: 'ALL' as const, isAdmin: true },
    { id: 3, number: 3, nameFr: 'Relais', nameEn: 'Relay', gender: 'X' as const, positionLimit: 8 },
    { id: 4, number: 4, nameFr: 'Vide', nameEn: 'Empty', gender: 'F' as const },
  ]
  const rows = [
    { eventId: 1, lastName: 'Tremblay', firstName: 'Anne', clubName: 'Alpha Club', clubCode: 'ALP', beachNumber: 'A101', ageGroupName: '15-18', isRelay: false },
    { eventId: 1, lastName: 'Roy', firstName: '', clubName: '', clubCode: 'BET', beachNumber: null, ageGroupName: '15-18', isRelay: false },
    { eventId: 3, lastName: 'Alpha 1', firstName: '', clubName: 'Alpha Club', clubCode: 'ALP', beachNumber: null, ageGroupName: 'Open', isRelay: true },
  ]

  it('keeps selected, non-admin events with entries, in schedule order', () => {
    const built = buildMarshallingEvents(events, rows, [4, 3, 2, 1])
    expect(built.map((e) => e.eventNumber)).toEqual([1, 3])
    expect(built[0].maxPositions).toBe(16)
    expect(built[0].genderLabel).toBe('Masculin')
  })

  it('drops events that were not selected', () => {
    expect(buildMarshallingEvents(events, rows, [3]).map((e) => e.eventNumber)).toEqual([3])
  })

  it('formats individuals as "LAST, First", falls back to the club code, and uses the team name for relays', () => {
    const [flags, relay] = buildMarshallingEvents(events, rows, [1, 3])
    expect(flags.entries[0]).toEqual({ beachNumber: 'A101', name: 'TREMBLAY, Anne', club: 'Alpha Club', category: '15-18' })
    expect(flags.entries[1]).toMatchObject({ beachNumber: '', name: 'ROY', club: 'BET' })
    expect(relay.entries[0].name).toBe('Alpha 1')
  })

  it('uses English names and labels when asked', () => {
    const [flags] = buildMarshallingEvents(events, rows, [1], 'en')
    expect(flags.eventName).toBe('Flags')
    expect(flags.genderLabel).toBe('Men')
  })
})
