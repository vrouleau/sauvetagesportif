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
 * Standalone test tool for issue #150 (docs/SPLASH_UPCATEGORIZED_TEST.md) — NOT part of the app.
 *
 * Takes an .smb exported by meet-app and writes a copy where every individual age group is
 * widened to cover the Splash ages (age on AGEDATE) of the athletes entered in it, with an
 * explicit AGEGROUP.NAME holding the natural bracket ("15-18") when the group had none.
 * Nothing else in the file changes: birthdates, results, heats and ids are copied as they are.
 *
 * Purpose: check in Splash whether a file that is already widened when it is loaded keeps
 * up-categorized swims in their age group (Splash otherwise sets swimresult.agegroupid to 0).
 *
 * Only reuses smb.ts's generic zip/GBIN helpers and the pure rule in splashAgeWidening.ts.
 * Relays are not widened (their age rule is different); the report lists relay age groups
 * separately so you know they were left alone.
 *
 * Usage:
 *   npx tsx scripts/widen_smb_agegroups.ts <input.smb> [output.smb] [--agedate YYYY-MM-DD]
 *                                           [--no-name] [--dry-run]
 * Default output: <input>-widened.smb next to the input file.
 */

import { readZipEntries, decodeGbin, encodeGbin, createZip, type ColDef, type ZipEntry } from '../src/main/smb'
import {
  computeWidenings, oleToIsoDate, parseAgeDate, splashAge,
  type AgeGroupRange, type Entrant,
} from '../src/main/splashAgeWidening'
import { writeFileSync } from 'node:fs'
import { basename, dirname, join, extname } from 'node:path'

type Table = { cols: ColDef[]; rows: Record<string, unknown>[] }

function usage(): never {
  console.error('Usage: npx tsx scripts/widen_smb_agegroups.ts <input.smb> [output.smb] [--agedate YYYY-MM-DD] [--no-name] [--dry-run]')
  process.exit(1)
}

function fmtRange(r: { agemin: number | null; agemax: number | null }): string {
  const min = r.agemin == null || r.agemin < 0 ? '–' : String(r.agemin)
  const max = r.agemax == null || r.agemax < 0 || r.agemax >= 99 ? '+' : String(r.agemax)
  return `${min}-${max}`
}

function main(): void {
  const args = process.argv.slice(2)
  const flags = new Set(args.filter(a => a === '--no-name' || a === '--dry-run'))
  let ageDateOverride: string | null = null
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--agedate') { ageDateOverride = args[++i] ?? usage(); continue }
    if (args[i].startsWith('--')) { if (!flags.has(args[i])) usage(); continue }
    positional.push(args[i])
  }
  const inputPath = positional[0] ?? usage()
  const outputPath = positional[1] ?? join(dirname(inputPath), `${basename(inputPath, extname(inputPath))}-widened.smb`)
  if (ageDateOverride && !/^\d{4}-\d{2}-\d{2}$/.test(ageDateOverride)) usage()

  const zipEntries = readZipEntries(inputPath)
  const tables = new Map<string, Table>()
  for (const [name, data] of zipEntries) {
    if (!name.toUpperCase().endsWith('.GBIN')) continue
    tables.set(name.replace(/-0001\.gbin$/i, '').toUpperCase(), decodeGbin(data))
  }
  const need = (t: string): Table => {
    const tab = tables.get(t)
    if (!tab) { console.error(`${t} table missing from ${inputPath}`); process.exit(2) }
    return tab
  }
  const agegroup = need('AGEGROUP')
  const swimresult = need('SWIMRESULT')
  const athlete = need('ATHLETE')
  const swimevent = need('SWIMEVENT')
  const swimstyle = tables.get('SWIMSTYLE')
  const bsglobal = tables.get('BSGLOBAL')

  // ── Age date: --agedate, else BSGLOBAL AGEDATE, else MEETVALUES AGEDATE= line ──
  let ageDate = ageDateOverride
  if (!ageDate && bsglobal) {
    const get = (n: string) => bsglobal.rows.find(r => r['name'] === n)?.['data'] as string | undefined
    ageDate = parseAgeDate(get('AGEDATE'))
    if (!ageDate) {
      const mv = /AGEDATE=([^\r\n]*)/.exec(get('MEETVALUES') ?? '')
      ageDate = parseAgeDate(mv?.[1])
    }
  }
  if (!ageDate) { console.error('No AGEDATE in the file — pass --agedate YYYY-MM-DD'); process.exit(2) }

  // ── Individual vs relay events (relaycount > 1 = relay) ──
  const relayStyles = new Set<number>(
    (swimstyle?.rows ?? []).filter(r => Number(r['relaycount'] ?? 1) > 1).map(r => r['swimstyleid'] as number),
  )
  const eventNumber = new Map<number, unknown>()
  const relayEvents = new Set<number>()
  for (const ev of swimevent.rows) {
    eventNumber.set(ev['swimeventid'] as number, ev['eventnumber'] ?? ev['swimeventid'])
    if (relayStyles.has(ev['swimstyleid'] as number)) relayEvents.add(ev['swimeventid'] as number)
  }

  const groups: AgeGroupRange[] = agegroup.rows
    .filter(r => !relayEvents.has(r['swimeventid'] as number))
    .map(r => ({
      agegroupid: r['agegroupid'] as number,
      swimeventid: r['swimeventid'] as number,
      agemin: (r['agemin'] as number | null) ?? null,
      agemax: (r['agemax'] as number | null) ?? null,
      name: (r['name'] as string | null) ?? null,
      gender: (r['gender'] as number | null) ?? null,
    }))
  const groupIds = new Set(groups.map(g => g.agegroupid))

  const birth = new Map<number, string | null>()
  for (const a of athlete.rows) birth.set(a['athleteid'] as number, oleToIsoDate(a['birthdate'] as number | null))

  const entrants: Entrant[] = []
  let noBirthdate = 0
  let orphans = 0
  for (const sr of swimresult.rows) {
    const agid = sr['agegroupid'] as number | null
    const evid = sr['swimeventid'] as number
    if (relayEvents.has(evid)) continue
    if (agid == null || agid === 0) {
      if (groups.some(g => g.swimeventid === evid)) orphans++
      continue
    }
    if (!groupIds.has(agid)) continue
    const bd = birth.get(sr['athleteid'] as number)
    if (!bd) { noBirthdate++; continue }
    entrants.push({ agegroupid: agid, birthdate: bd })
  }

  const { widenings, tooOld } = computeWidenings(groups, entrants, ageDate, { setName: !flags.has('--no-name') })

  // ── Report ──
  console.log(`Input:    ${inputPath}`)
  console.log(`Age date: ${ageDate}${ageDateOverride ? ' (from --agedate)' : ''}`)
  console.log(`Individual entries checked: ${entrants.length}`)
  if (widenings.length === 0) {
    console.log('\nNo age group needs widening: every entrant\'s age on the age date fits their group.')
  } else {
    console.log(`\n${widenings.length} age group(s) to widen:`)
    for (const w of widenings) {
      const ev = eventNumber.get(w.swimeventid)
      const count = entrants.filter(e => {
        if (e.agegroupid !== w.agegroupid) return false
        const age = splashAge(e.birthdate, ageDate!)
        return w.outsideAges.includes(age)
      }).length
      const name = w.newName ? `, name "${w.newName}"` : ' (keeps its name)'
      console.log(`  Event ${ev}, group ${w.agegroupid}: ${fmtRange(w.from)} → ${fmtRange(w.to)}${name}` +
        ` — ${count} swim(s) aged ${w.outsideAges.join(', ')}`)
      if (w.newOverlaps.length > 0) {
        const others = w.newOverlaps.map(id => {
          const g = groups.find(x => x.agegroupid === id)!
          return `group ${id} (${fmtRange(g)})`
        }).join(', ')
        console.log(`      ⚠ now overlaps ${others} in the same event — this is test T2`)
      }
    }
  }
  if (tooOld.length > 0) {
    const n = tooOld.reduce((sum, t) => sum + entrants.filter(e => e.agegroupid === t.agegroupid &&
      t.ages.includes(splashAge(e.birthdate, ageDate!))).length, 0)
    console.log(`\n⚠ ${n} swim(s) are in a group younger than the athlete (more than 1 year over agemax).` +
      ' Not widened: Splash will leave them without a group. Fix the entries in meet-app:')
    for (const t of tooOld) {
      console.log(`  Event ${eventNumber.get(t.swimeventid)}, group ${t.agegroupid} (max ${t.agemax}): aged ${t.ages.join(', ')}`)
    }
  }
  if (noBirthdate > 0) console.log(`\n⚠ ${noBirthdate} entry(ies) skipped: athlete has no birthdate.`)
  if (orphans > 0) {
    console.log(`\n⚠ ${orphans} individual swim(s) already have no age group (agegroupid 0).` +
      ' This file may have been through Splash already: use the original meet-app export.')
  }
  const relayGroups = agegroup.rows.filter(r => relayEvents.has(r['swimeventid'] as number)).length
  if (relayGroups > 0) console.log(`\n${relayGroups} relay age group(s) left unchanged.`)

  if (flags.has('--dry-run')) { console.log('\nDry run: no file written.'); return }
  if (widenings.length === 0) { console.log('\nNothing to change: no file written.'); return }

  // ── Apply to the AGEGROUP rows and re-encode; every other table is copied byte for byte ──
  const byId = new Map(widenings.map(w => [w.agegroupid, w]))
  agegroup.rows = agegroup.rows.map(r => {
    const w = byId.get(r['agegroupid'] as number)
    if (!w) return r
    return { ...r, agemin: w.to.agemin, agemax: w.to.agemax, ...(w.newName ? { name: w.newName } : {}) }
  })
  const outEntries: ZipEntry[] = []
  for (const [name, data] of zipEntries) {
    const isAgegroup = name.toUpperCase() === 'AGEGROUP-0001.GBIN'
    outEntries.push({ name, data: isAgegroup ? encodeGbin({ name: 'AGEGROUP', cols: agegroup.cols }, agegroup.rows) : data })
  }
  writeFileSync(outputPath, createZip(outEntries))
  console.log(`\nWrote ${outputPath}`)
}

main()
