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
 * Outils → "Transférer les Masters vers les finales…" (App.tsx, menu:transfer-masters): shows the plan from a dry run,
 * asks for confirmation, then moves the Masters swims (main: mastersTransfer.ts).
 * alert/confirm go through main (nativeDialogs.ts).
 */

interface Move { kind: 'individual' | 'relay'; name: string; swimTimeMs: number | null; status: string | null }
interface Skip { kind: 'individual' | 'relay'; name: string; clubCode: string | null; prelimEventNumber: number | null; reason: 'no-final' | 'no-age-group' | 'no-age' }
interface Result {
  moves: Move[]
  skipped: Skip[]
  finals: Array<{ finalEventNumber: number | null; prelimEventNumbers: number[]; count: number }>
  heatsCreated: number
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dbApi = () => (window as any).api?.db

const REASONS = {
  fr: { 'no-final': 'aucune finale Masters pour cette épreuve', 'no-age-group': 'aucune catégorie Masters pour son âge', 'no-age': 'date de naissance manquante' },
  en: { 'no-final': 'no Masters final for this event', 'no-age-group': 'no Masters age group for their age', 'no-age': 'missing birthdate' },
}

function skippedLines(skipped: Skip[], lang: 'fr' | 'en'): string[] {
  if (skipped.length === 0) return []
  const head = lang === 'en'
    ? `\n⚠ ${skipped.length} Masters swim(s) will stay in the prelim:`
    : `\n⚠ ${skipped.length} nage(s) Masters resteront dans l'éliminatoire :`
  const shown = skipped.slice(0, 15).map(s =>
    `  #${s.prelimEventNumber ?? '?'} ${s.name}${s.clubCode ? ` (${s.clubCode})` : ''} — ${REASONS[lang][s.reason]}`)
  if (skipped.length > shown.length) shown.push(`  … +${skipped.length - shown.length}`)
  return [head, ...shown]
}

/** Returns true when something was moved (the caller refreshes). */
export async function runMastersTransfer(lang: 'fr' | 'en'): Promise<boolean> {
  const api = dbApi()
  if (!api?.transferMasters) return false
  const plan = await api.transferMasters(true) as Result

  if (plan.moves.length === 0) {
    alert([
      lang === 'en'
        ? 'No Masters swim to transfer (athletes marked X in a prelim that has a Masters final).'
        : 'Aucune nage Masters à transférer (athlètes marqués X dans une éliminatoire qui a une finale Masters).',
      ...skippedLines(plan.skipped, lang),
    ].join('\n'))
    return false
  }

  const noTime = plan.moves.filter(m => m.swimTimeMs == null && !m.status).length
  const lines = [
    lang === 'en'
      ? `Move ${plan.moves.length} Masters swim(s) from the prelims to the Masters finals?`
      : `Transférer ${plan.moves.length} nage(s) Masters des éliminatoires vers les finales Masters ?`,
    '',
    ...plan.finals.map(f => `  #${f.prelimEventNumbers.join(', #')} → #${f.finalEventNumber ?? '?'} : ${f.count}`),
  ]
  if (noTime > 0) {
    lines.push('', lang === 'en'
      ? `⚠ ${noTime} of them have no time and no status yet (prelim not finished?).`
      : `⚠ ${noTime} d'entre elles n'ont ni temps ni statut (éliminatoire pas terminée ?).`)
  }
  lines.push(...skippedLines(plan.skipped, lang))
  lines.push('', lang === 'en'
    ? 'Do it before auto-qualifying the Open finals. Back up the meet first (.smb).'
    : 'À faire avant l\'auto-qualification des finales Open. Sauvegardez la compétition d\'abord (.smb).')
  if (!confirm(lines.join('\n'))) return false

  const done = await api.transferMasters(false) as Result
  alert(lang === 'en'
    ? `✓ ${done.moves.length} Masters swim(s) transferred, ${done.heatsCreated} heat(s) created.`
    : `✓ ${done.moves.length} nage(s) Masters transférée(s), ${done.heatsCreated} série(s) créée(s).`)
  return done.moves.length > 0
}
