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
 * Applying the DNS / DNF / DSQ flag ticked on a scanned timing sheet to the meet database.
 *
 * The sheet has a box for each of DNS and DNF and two small boxes for a 2-digit DSQ code. When
 * the operator keys one of them in Traitement, the lane's result gets the matching
 * resultstatus (Splash encoding, resultStatus.ts: DNS 3, DNF 5, DSQ 2) instead of a plain time.
 */

import { RS_DNS, RS_DNF, RS_DSQ } from './resultStatus'
import { ensureEventStartTimeEff } from './db'

export type ScanFlag = { status: 'DNS' | 'DNF' | 'DSQ'; dsqCode?: string | null }

// Must be the app's own codes (resultStatus.ts): anything else reads back as no status at all.
const RESULT_STATUS = { DNS: RS_DNS, DNF: RS_DNF, DSQ: RS_DSQ } as const

/**
 * A code as handwritten on the sheet ("07", "7", " 12 ") → the dsqitem.code string ("7", "12").
 * Returns null if it isn't a 1–2 digit number.
 */
export function normalizeDsqCode(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim()
  if (!/^\d{1,2}$/.test(s)) return null
  return String(parseInt(s, 10))
}

/**
 * Write the flag on the swimresult (or relay team) seeded at event/heat/lane.
 * DNS/DNF store no time; a DSQ keeps whatever chrono times were also written on the sheet.
 * Throws if the lane is empty, the heat is already validated, or the DSQ code is unknown.
 */
export function applyScanFlag(
  db: any,
  swimEventId: number, heatNumber: number, lane: number,
  flag: ScanFlag,
  time1: number | null, time2: number | null,
): void {
  const status = RESULT_STATUS[flag.status]

  let dsqItemId: number | null = null
  if (flag.status === 'DSQ') {
    const code = normalizeDsqCode(flag.dsqCode)
    if (code === null) throw new Error('Code DSQ invalide (1 ou 2 chiffres)')
    const item = db.prepare(`SELECT dsqitemid FROM dsqitem WHERE code = ? ORDER BY sortcode LIMIT 1`).get(code) as
      { dsqitemid: number } | undefined
    if (!item) throw new Error(`Code DSQ ${code} inconnu`)
    dsqItemId = item.dsqitemid
  }

  const keepTimes = flag.status === 'DSQ'
  const t1 = keepTimes ? time1 : null
  const t2 = keepTimes ? time2 : null
  const swimtime = t1 != null && t2 != null ? Math.round((t1 + t2) / 2) : (t1 ?? t2)

  const sr = db.prepare(`
    SELECT sr.swimresultid, h.racestatus
    FROM swimresult sr JOIN heat h ON sr.heatid = h.heatid
    WHERE h.swimeventid = ? AND h.heatnumber = ? AND sr.lane = ?
    LIMIT 1
  `).get(swimEventId, heatNumber, lane) as { swimresultid: number; racestatus: number | null } | undefined
  if (sr) {
    if (sr.racestatus === 5) throw new Error('Série déjà validée')
    db.prepare(`
      UPDATE swimresult
      SET swimtime = ?, backuptime1 = ?, backuptime2 = ?, resultstatus = ?, dsqitemid = ?, usetimetype = 0
      WHERE swimresultid = ?
    `).run(swimtime, t1, t2, status, dsqItemId, sr.swimresultid)
    ensureEventStartTimeEff(db, swimEventId)
    return
  }

  const rel = db.prepare(`
    SELECT r.relayid, h.racestatus
    FROM relay r JOIN heat h ON r.heatid = h.heatid
    WHERE h.swimeventid = ? AND h.heatnumber = ? AND r.lane = ?
    LIMIT 1
  `).get(swimEventId, heatNumber, lane) as { relayid: number; racestatus: number | null } | undefined
  if (rel) {
    if (rel.racestatus === 5) throw new Error('Série déjà validée')
    db.prepare(`
      UPDATE relay
      SET swimtime = ?, backuptime1 = ?, backuptime2 = ?, resultstatus = ?, dsqitemid = ?
      WHERE relayid = ?
    `).run(swimtime, t1, t2, status, dsqItemId, rel.relayid)
    ensureEventStartTimeEff(db, swimEventId)
    return
  }

  throw new Error('Aucune inscription à ce couloir')
}
