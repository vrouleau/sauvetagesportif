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

/** Canonical age-category bracket codes, youngest → oldest. */
export const AGE_CODE_ORDER = ['10-', '11-12', '13-14', '15-18', 'Open', 'Masters'] as const

/**
 * Classify an age group into a canonical bracket code. Tries name-based
 * matching first (handles localized labels like "10 ans et moins"), then
 * falls back to numeric range. `agemax` of `null`/negative/`>= 99` means
 * "Open" (no upper limit), matching Splash's convention.
 */
export function ageGroupCodeFor(
  name: string | null | undefined,
  agemin: number | null | undefined,
  agemax: number | null | undefined
): string {
  if (name) {
    if (/10/.test(name) && /under|moins|-/.test(name.toLowerCase())) return '10-'
    if (/11.*12/.test(name)) return '11-12'
    if (/13.*14/.test(name)) return '13-14'
    if (/15.*18/.test(name)) return '15-18'
    if (/master/i.test(name)) return 'Masters'
  }
  if (agemin != null && agemax != null) {
    // agemax of -1 (or 99) means "no upper limit" (see CLAUDE.md), not "very young" —
    // exclude it here so it falls through to the agemin>=19 / open-ended checks below.
    if (agemax >= 0 && agemax <= 10) return '10-'
    if (agemin === 11 && agemax === 12) return '11-12'
    if (agemin === 13 && agemax === 14) return '13-14'
    if (agemin === 15 && agemax <= 18) return '15-18'
    if (agemin >= 19) return 'Open'
  }
  if (agemin != null && (agemax == null || agemax < 0 || agemax >= 99)) {
    if (agemin >= 19) return 'Open'
    if (agemin >= 15) return '15-18'
  }
  return 'Open'
}

/**
 * MEETVALUES key of the per-meet "allow up-categorization" toggle (type B,
 * 'T'/'F'; absent = allowed). Travels in the hidden `.meetvalues` LXF entry
 * (config/lenex-meet-fields.json dotfileKeys).
 */
export const ALLOW_UP_CATEGORY_KEY = 'ALLOWUPCATEGORY'

/** Is up-categorization allowed for this meet? Absent or unreadable = yes. */
export function isUpCategoryAllowed(meetValues: Record<string, string | undefined> | null | undefined): boolean {
  const raw = meetValues?.[ALLOW_UP_CATEGORY_KEY]
  if (raw == null || raw === '') return true
  const v = raw.includes(';') ? raw.slice(raw.indexOf(';') + 1) : raw
  return !(v === 'F' || v === '0')
}

/**
 * The athlete's own category from their age on the meet's age date
 * (rulebook Octobre 2026 §1.1: age on 31 Dec of the competition's year).
 * `null` when the age is unknown.
 */
export function naturalAgeCode(age: number | null | undefined): string | null {
  if (age == null || !Number.isFinite(age)) return null
  if (age <= 10) return '10-'
  if (age <= 12) return '11-12'
  if (age <= 14) return '13-14'
  if (age <= 18) return '15-18'
  return 'Open'
}

/**
 * The one category an athlete may be up-categorized into (rulebook §1.4), or
 * `null`. One category up, never down:
 * - within Junior: 10- → 11-12 → 13-14 (any age of the lower category);
 * - into 15-18: only at 14 (the 15-18 table excludes "moins de 14 ans");
 * - into Senior (Open): only from 15-18, at 18 (the Senior table excludes
 *   "moins de 18 ans"). The brevet requirement isn't tracked.
 */
export function upCategoryFor(age: number | null | undefined): string | null {
  const own = naturalAgeCode(age)
  if (own === '10-') return '11-12'
  if (own === '11-12') return '13-14'
  if (own === '13-14') return age! >= 14 ? '15-18' : null
  if (own === '15-18') return age! >= 18 ? 'Open' : null
  return null
}

/**
 * Categories an athlete may register in, or `null` when the age is unknown
 * (nothing to judge, no restriction). Own category, plus the one category up
 * when the meet allows up-categorization. Masters stays available to Senior
 * athletes as before (its own age rule is a separate question, #158).
 */
export function allowedAgeCodes(age: number | null | undefined, allowUp: boolean): string[] | null {
  const own = naturalAgeCode(age)
  if (!own) return null
  const allowed = [own]
  if (own === 'Open') allowed.push('Masters')
  const up = allowUp ? upCategoryFor(age) : null
  if (up) allowed.push(up)
  return allowed
}

/**
 * The individual-entry category dropdown: the codes the meet actually offers
 * (`availableCategories`) that the athlete may register in, plus
 * `preferredCode` (the category they're already registered in, so an older
 * registration that breaks the rule still shows). Unrelated to the relay
 * swim-up rule in `relayRules.ts`.
 */
export function registrationCategories(
  availableCategories: string[],
  age: number | null | undefined,
  allowUp: boolean,
  preferredCode?: string | null,
): string[] {
  const allowed = allowedAgeCodes(age, allowUp)
  if (!allowed) return availableCategories
  return availableCategories.filter(c => allowed.includes(c) || c === preferredCode)
}

/** Distinct age codes found across `styles`, ordered per `order`. */
export function computeAvailableCategories(
  styles: Array<{ categories: Array<{ age_code: string }> }>,
  order: readonly string[] = AGE_CODE_ORDER
): string[] {
  const set = new Set<string>()
  for (const style of styles) {
    for (const c of style.categories) set.add(c.age_code)
  }
  return order.filter(c => set.has(c))
}
