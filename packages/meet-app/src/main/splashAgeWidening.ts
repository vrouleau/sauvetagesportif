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
 * Age-group widening for Splash (issue #150, docs/UPCATEGORIZED_VS_SPLASH.md).
 *
 * Splash keeps an individual swim in its age group only when the athlete's age on the meet's
 * AGEDATE fits that group's agemin/agemax. Otherwise it sets swimresult.agegroupid to 0, so the
 * swim gets no place, points or medal. Up-categorized athletes (and under-13 athletes, whose
 * bracket we pick by age at season start) fail that check. The fix being tested: widen each
 * group's range to cover the Splash ages of the athletes actually entered in it, and give it an
 * explicit name so printouts still show the natural bracket.
 *
 * Pure functions only (no Electron, no DB): used by scripts/widen_smb_agegroups.ts, and meant to
 * be reused by the .smb export if the Splash tests pass.
 */

/** agemin/agemax "no limit" sentinels as Splash stores them (-1; 99+ also read as open). */
function isNoMax(v: number | null): boolean {
  return v == null || v < 0 || v >= 99
}
function isNoMin(v: number | null): boolean {
  return v == null || v < 0
}

export interface AgeGroupRange {
  agegroupid: number
  swimeventid: number
  agemin: number | null
  agemax: number | null
  name: string | null
  /** 0 = all, 1 = M, 2 = F, 3 = mixed. Groups of different genders never compete together. */
  gender?: number | null
}

export interface Entrant {
  agegroupid: number
  /** YYYY-MM-DD */
  birthdate: string
}

export interface Widening {
  agegroupid: number
  swimeventid: number
  from: { agemin: number | null; agemax: number | null }
  to: { agemin: number | null; agemax: number | null }
  /** Name written into AGEGROUP.NAME, or null when the group keeps its existing name. */
  newName: string | null
  /** Splash ages of the entrants outside the original range that the widening covers (sorted, unique). */
  outsideAges: number[]
  /** Other groups of the same event whose range overlaps the widened one (and did not before). */
  newOverlaps: number[]
}

/** Entrants older than their group by more than `maxUpward`: not widened (an entry error, not up-categorization). */
export interface TooOld {
  agegroupid: number
  swimeventid: number
  agemax: number
  ages: number[]
}

/** Age on `ageDate`, both YYYY-MM-DD (Splash's rule: completed years on the age date). */
export function splashAge(birthdate: string, ageDate: string): number {
  const [by, bm, bd] = birthdate.split('-').map(Number)
  const [ry, rm, rd] = ageDate.split('-').map(Number)
  let age = ry - by
  if (rm < bm || (rm === bm && rd < bd)) age--
  return age
}

/**
 * The bracket's usual label, written as the explicit name of a widened group so Splash prints
 * the natural bracket instead of the widened range: "15-18", "19+" (open top), "10-" (no
 * bottom, the Quebec "10 ans et moins" code).
 */
export function naturalLabel(agemin: number | null, agemax: number | null): string {
  const noMin = isNoMin(agemin) || agemin === 0
  const noMax = isNoMax(agemax)
  if (noMin && noMax) return 'Open'
  if (noMin) return `${agemax}-`
  if (noMax) return `${agemin}+`
  return `${agemin}-${agemax}`
}

function rangesOverlap(
  a: { agemin: number | null; agemax: number | null },
  b: { agemin: number | null; agemax: number | null },
): boolean {
  const aMin = isNoMin(a.agemin) ? -Infinity : a.agemin!
  const aMax = isNoMax(a.agemax) ? Infinity : a.agemax!
  const bMin = isNoMin(b.agemin) ? -Infinity : b.agemin!
  const bMax = isNoMax(b.agemax) ? Infinity : b.agemax!
  return aMin <= bMax && bMin <= aMax
}

/** Two groups share athletes unless they are for opposite genders (0/null = all). */
function gendersMeet(a: number | null | undefined, b: number | null | undefined): boolean {
  if (!a || !b) return true
  return a === b || a === 3 || b === 3
}

/**
 * Widenings needed so every entrant's Splash age fits their group. Groups whose entrants all
 * fit are left out. A group without an explicit name gets its natural label (unless
 * `setName` is false); a group that already has a name keeps it.
 *
 * `agemin` is lowered as far as needed: an up-categorized athlete is younger than the group,
 * by any number of years. `agemax` is raised by at most `maxUpward` years (default 1): the only
 * legitimate case is a "10-" athlete picked by age at season start who is a year older on
 * AGEDATE. Older entrants are returned in `tooOld` and left for the organizer to fix.
 */
export function computeWidenings(
  groups: AgeGroupRange[],
  entrants: Entrant[],
  ageDate: string,
  opts: { setName?: boolean; maxUpward?: number } = {},
): { widenings: Widening[]; tooOld: TooOld[] } {
  const setName = opts.setName ?? true
  const maxUpward = opts.maxUpward ?? 1
  const agesByGroup = new Map<number, number[]>()
  for (const e of entrants) {
    if (!e.birthdate) continue
    const list = agesByGroup.get(e.agegroupid) ?? []
    list.push(splashAge(e.birthdate, ageDate))
    agesByGroup.set(e.agegroupid, list)
  }

  const widened = new Map<number, { agemin: number | null; agemax: number | null }>()
  const out: Widening[] = []
  const tooOld: TooOld[] = []
  for (const g of groups) {
    const ages = agesByGroup.get(g.agegroupid)
    if (!ages || ages.length === 0) continue
    let agemin = g.agemin
    let agemax = g.agemax
    const outside = new Set<number>()
    const old = new Set<number>()
    for (const age of ages) {
      if (!isNoMin(g.agemin) && age < g.agemin!) {
        outside.add(age)
        agemin = Math.min(agemin!, age)
      } else if (!isNoMax(g.agemax) && age > g.agemax!) {
        if (age - g.agemax! <= maxUpward) {
          outside.add(age)
          agemax = Math.max(agemax!, age)
        } else {
          old.add(age)
        }
      }
    }
    if (old.size > 0) {
      tooOld.push({ agegroupid: g.agegroupid, swimeventid: g.swimeventid, agemax: g.agemax!, ages: [...old].sort((a, b) => a - b) })
    }
    if (outside.size === 0) continue
    widened.set(g.agegroupid, { agemin, agemax })
    const hasName = g.name != null && g.name.trim() !== ''
    out.push({
      agegroupid: g.agegroupid,
      swimeventid: g.swimeventid,
      from: { agemin: g.agemin, agemax: g.agemax },
      to: { agemin, agemax },
      newName: setName && !hasName ? naturalLabel(g.agemin, g.agemax) : null,
      outsideAges: [...outside].sort((a, b) => a - b),
      newOverlaps: [],
    })
  }

  const byGroupId = new Map(groups.map(x => [x.agegroupid, x]))
  // Overlaps created by the widening (compared with each other group's final range).
  for (const w of out) {
    for (const other of groups) {
      if (other.agegroupid === w.agegroupid || other.swimeventid !== w.swimeventid) continue
      if (!gendersMeet(byGroupId.get(w.agegroupid)?.gender, other.gender)) continue
      const otherFinal = widened.get(other.agegroupid) ?? other
      const before = rangesOverlap(w.from, other)
      if (!before && rangesOverlap(w.to, otherFinal)) w.newOverlaps.push(other.agegroupid)
    }
  }
  return { widenings: out, tooOld }
}

/** OLE Automation date (days since 1899-12-30, as in .smb/GBIN) → YYYY-MM-DD, or null. */
export function oleToIsoDate(ole: number | null | undefined): string | null {
  if (ole == null || ole <= 0 || ole === -36522) return null
  const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(ole * 86400000))
  const y = dt.getUTCFullYear()
  if (y < 1900 || y > 2100) return null
  return `${y}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

/** bsglobal AGEDATE (`D;YYYYMMDDHHMMSSMMM`, or bare digits) → YYYY-MM-DD, or null. */
export function parseAgeDate(raw: string | null | undefined): string | null {
  if (!raw) return null
  const digits = raw.includes(';') ? raw.slice(raw.indexOf(';') + 1) : raw
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(digits.trim())
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}
