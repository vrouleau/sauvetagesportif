// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif (AGPL-3.0-or-later; see LICENSE).

/**
 * Beach marshalling presence sheet (Reports tab → "Présences marshalling").
 *
 * One event per page (page break between events): every registered athlete/team with the
 * check-in box they tick when they report to the marshal. The operator then marks the athletes
 * who did not come as absent (DNS) in the heats tab, so that no more than `maxentries` remain
 * present. Built from the registrations, not the heats, so it can be printed before heat
 * generation. A long event continues on the next page(s) with the header repeated.
 */

export type MarshallingLang = 'fr' | 'en'

export interface MarshallingEntry {
  /** Beach number (bib); empty when not assigned yet */
  beachNumber: string
  name: string
  club: string
  category: string
}

export interface MarshallingEvent {
  eventNumber: number
  eventName: string
  genderLabel: string
  /** Position limit (maxentries) — printed as "N places"; absent/0 = no limit */
  maxPositions?: number
  entries: MarshallingEntry[]
}

export const MARSHALLING_ROWS_PER_PAGE = 26
const ROW_HEIGHT_IN = 0.34

const TEXT: Record<MarshallingLang, {
  event: string; bib: string; name: string; club: string; category: string; present: string
  cont: string; entries: string; places: string; hint: string
}> = {
  fr: {
    event: 'Épr.', bib: '# plage', name: 'Nom', club: 'Club', category: 'Catégorie', present: 'Présent',
    cont: 'suite', entries: 'inscrits', places: 'places',
    hint: 'Cochez votre case en arrivant à la zone de marshalling.',
  },
  en: {
    event: 'Event', bib: 'Beach #', name: 'Name', club: 'Club', category: 'Category', present: 'Present',
    cont: 'cont.', entries: 'entered', places: 'places',
    hint: 'Tick your box when you report to the marshalling area.',
  },
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Rows in bib order (unnumbered last), then by name. */
export function sortMarshallingEntries(entries: MarshallingEntry[]): MarshallingEntry[] {
  return [...entries].sort((a, b) => {
    if (!a.beachNumber !== !b.beachNumber) return a.beachNumber ? -1 : 1
    return a.beachNumber.localeCompare(b.beachNumber) || a.name.localeCompare(b.name)
  })
}

/** One page (or more, past MARSHALLING_ROWS_PER_PAGE rows) per event. */
export function generateMarshallingSheetsHtml(events: MarshallingEvent[], lang: MarshallingLang = 'fr'): string {
  const tx = TEXT[lang]
  const styles = `
    <style>
      @page { size: letter portrait; }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: Arial, Helvetica, sans-serif; }
      .sheet-page { page-break-after: always; break-after: page; }
      .sheet-page:last-child { page-break-after: auto; break-after: auto; }
      .sheet-title {
        font-weight: bold; font-size: 13pt; padding: 6pt 8pt;
        background: #e8e8e8; border: 1.5px solid #000; border-bottom: none;
      }
      .sheet-sub { font-size: 9pt; padding: 3pt 8pt; border-left: 1.5px solid #000; border-right: 1.5px solid #000; color: #333; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      col.bib-col { width: 12%; } col.name-col { width: 34%; } col.club-col { width: 28%; }
      col.cat-col { width: 14%; } col.chk-col { width: 12%; }
      th { font-size: 9pt; padding: 3pt 6pt; background: #f4f4f4; border: 1.5px solid #000; text-align: left; }
      th.chk-col, td.chk-col { text-align: center; }
      td { border: 1px solid #999; padding: 1pt 6pt; height: ${ROW_HEIGHT_IN}in; font-size: 10pt; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      td.bib-col { font-family: monospace; font-weight: bold; font-size: 11pt; }
      td.chk-col { border-left: 1.5px solid #000; border-right: 1.5px solid #000; }
      .box { display: inline-block; width: 0.2in; height: 0.2in; border: 1.5px solid #000; vertical-align: middle; }
    </style>
  `

  const pagesHtml = events.map((ev) => {
    const entries = sortMarshallingEntries(ev.entries)
    const eventTitle = `${tx.event} ${ev.eventNumber}: ${escHtml(ev.genderLabel)}, ${escHtml(ev.eventName)}`
    const pageCount = Math.max(1, Math.ceil(entries.length / MARSHALLING_ROWS_PER_PAGE))
    const counts = `${entries.length} ${tx.entries}` + (ev.maxPositions && ev.maxPositions > 0 ? ` — ${ev.maxPositions} ${tx.places}` : '')

    return Array.from({ length: pageCount }, (_, page) => {
      const slice = entries.slice(page * MARSHALLING_ROWS_PER_PAGE, (page + 1) * MARSHALLING_ROWS_PER_PAGE)
      const rows = slice.map((e) => `
          <tr>
            <td class="bib-col">${escHtml(e.beachNumber)}</td>
            <td>${escHtml(e.name)}</td>
            <td>${escHtml(e.club)}</td>
            <td>${escHtml(e.category)}</td>
            <td class="chk-col"><span class="box"></span></td>
          </tr>`).join('')
      const cont = page > 0 ? ` (${tx.cont} ${page + 1}/${pageCount})` : ''
      return `
        <div class="sheet-page">
          <div class="sheet-title">${eventTitle}${cont}</div>
          <div class="sheet-sub">${counts} — ${tx.hint}</div>
          <table>
            <colgroup><col class="bib-col"><col class="name-col"><col class="club-col"><col class="cat-col"><col class="chk-col"></colgroup>
            <thead><tr>
              <th class="bib-col">${tx.bib}</th><th>${tx.name}</th><th>${tx.club}</th><th>${tx.category}</th><th class="chk-col">${tx.present}</th>
            </tr></thead>
            <tbody>${rows}
            </tbody>
          </table>
        </div>`
    }).join('')
  }).join('')

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>${pagesHtml}</body></html>`
}

// ── Building the sheet data from the heat list + the entries report ───────────

interface SheetSourceEvent {
  id: number
  number: number
  nameFr: string
  nameEn: string
  gender: 'ALL' | 'M' | 'F' | 'X'
  isAdmin?: boolean
  positionLimit?: number
}

interface SheetSourceEntry {
  eventId: number
  lastName: string
  firstName: string
  clubName: string
  clubCode: string
  beachNumber: string | null
  ageGroupName: string
  isRelay: boolean
}

function genderLabelOf(g: 'ALL' | 'M' | 'F' | 'X', lang: MarshallingLang): string {
  return lang === 'en'
    ? (g === 'ALL' ? 'All' : g === 'M' ? 'Men' : g === 'F' ? 'Women' : 'Mixed')
    : (g === 'ALL' ? 'Tous' : g === 'M' ? 'Masculin' : g === 'F' ? 'Féminin' : 'Mixte')
}

/**
 * The selected events (in schedule order, admin events skipped) with their registered entries.
 * Events nobody registered for are left out.
 */
export function buildMarshallingEvents(
  events: SheetSourceEvent[], entries: SheetSourceEntry[], selectedEventIds: number[], lang: MarshallingLang = 'fr',
): MarshallingEvent[] {
  const wanted = new Set(selectedEventIds)
  const byEvent = new Map<number, MarshallingEntry[]>()
  for (const e of entries) {
    if (!byEvent.has(e.eventId)) byEvent.set(e.eventId, [])
    byEvent.get(e.eventId)!.push({
      beachNumber: e.beachNumber ?? '',
      // Individuals "LASTNAME, First"; a relay row carries the team name in lastName
      name: e.isRelay ? e.lastName : `${e.lastName.toUpperCase()}, ${e.firstName}`.replace(/, $/, ''),
      club: e.clubName || e.clubCode,
      category: e.ageGroupName,
    })
  }
  const out: MarshallingEvent[] = []
  for (const ev of events) {
    if (ev.isAdmin || !wanted.has(ev.id)) continue
    const list = byEvent.get(ev.id)
    if (!list || list.length === 0) continue
    out.push({
      eventNumber: ev.number,
      eventName: lang === 'en' ? ev.nameEn : ev.nameFr,
      genderLabel: genderLabelOf(ev.gender, lang),
      maxPositions: ev.positionLimit,
      entries: list,
    })
  }
  return out
}
