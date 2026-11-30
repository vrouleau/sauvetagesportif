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

/**
 * DNS / DNF / DSQ ticked on a scanned timing sheet (scanResultFlag.ts) and the boxes printed
 * on the sheet itself (timingSheets.ts).
 */
import { describe, it, expect } from 'vitest'
import { createTestDb, seedMeet } from './helpers'
import { applyScanFlag, normalizeDsqCode } from '../src/main/scanResultFlag'
import { generateTimingSheetsHtml, generateBlankTimingSheetsHtml, buildTimingSheetPages } from '../src/main/timingSheets'

describe('normalizeDsqCode', () => {
  it('maps handwritten 1–2 digit codes to the dsqitem.code string', () => {
    expect(normalizeDsqCode('07')).toBe('7')
    expect(normalizeDsqCode('7')).toBe('7')
    expect(normalizeDsqCode(' 12 ')).toBe('12')
    expect(normalizeDsqCode('52')).toBe('52')
  })
  it('rejects anything that is not 1–2 digits', () => {
    for (const bad of ['', '  ', 'A1', '123', '1.5', '-3', null, undefined]) {
      expect(normalizeDsqCode(bad as string | null | undefined)).toBeNull()
    }
  })
})

describe('applyScanFlag', () => {
  function withSeededLane(fn: (db: any) => void, heatRacestatus = 4) {
    const { db, cleanup } = createTestDb()
    try {
      seedMeet(db)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, ${heatRacestatus}, 1)`)
      db.exec(`INSERT INTO swimresult (swimresultid, athleteid, swimeventid, heatid, lane, agegroupid) VALUES (1, 1, 1, 1, 4, 1)`)
      db.exec(`INSERT INTO dsqitem (dsqitemid, code, lenexcode, name, sortcode) VALUES (4007, '7', '7', 'Code sept', 7)`)
      db.exec(`INSERT INTO dsqitem (dsqitemid, code, lenexcode, name, sortcode) VALUES (4012, '12', '12', 'Code douze', 12)`)
      fn(db)
    } finally {
      cleanup()
    }
  }
  const row = (db: any) =>
    db.prepare(`SELECT swimtime, backuptime1, backuptime2, resultstatus, dsqitemid FROM swimresult WHERE swimresultid = 1`).get()

  it('DNS stores status 3 (RS_DNS) and no time, even if chrono times are passed', () => {
    withSeededLane((db) => {
      applyScanFlag(db, 1, 1, 4, { status: 'DNS' }, 65000, 65100)
      expect(row(db)).toEqual({ swimtime: null, backuptime1: null, backuptime2: null, resultstatus: 3, dsqitemid: null })
    })
  })

  it('DNF stores status 5 (RS_DNF) and no time', () => {
    withSeededLane((db) => {
      applyScanFlag(db, 1, 1, 4, { status: 'DNF' }, null, null)
      expect(row(db)).toEqual({ swimtime: null, backuptime1: null, backuptime2: null, resultstatus: 5, dsqitemid: null })
    })
  })

  it('DSQ stores status 2 (RS_DSQ), resolves the 2-digit code to its dsqitem and keeps the written times', () => {
    withSeededLane((db) => {
      applyScanFlag(db, 1, 1, 4, { status: 'DSQ', dsqCode: '07' }, 65000, 65100)
      expect(row(db)).toEqual({ swimtime: 65050, backuptime1: 65000, backuptime2: 65100, resultstatus: 2, dsqitemid: 4007 })
      applyScanFlag(db, 1, 1, 4, { status: 'DSQ', dsqCode: '12' }, null, null)
      expect(row(db)).toEqual({ swimtime: null, backuptime1: null, backuptime2: null, resultstatus: 2, dsqitemid: 4012 })
    })
  })

  it('rejects a DSQ with a missing, malformed or unknown code, writing nothing', () => {
    withSeededLane((db) => {
      expect(() => applyScanFlag(db, 1, 1, 4, { status: 'DSQ' }, null, null)).toThrow(/invalide/i)
      expect(() => applyScanFlag(db, 1, 1, 4, { status: 'DSQ', dsqCode: '1x' }, null, null)).toThrow(/invalide/i)
      expect(() => applyScanFlag(db, 1, 1, 4, { status: 'DSQ', dsqCode: '33' }, null, null)).toThrow(/inconnu/i)
      expect(row(db).resultstatus).toBeNull()
    })
  })

  it('rejects an empty lane', () => {
    withSeededLane((db) => {
      expect(() => applyScanFlag(db, 1, 1, 6, { status: 'DNS' }, null, null)).toThrow(/inscription/i)
    })
  })

  it('rejects a validated heat (racestatus 5) and leaves the result untouched', () => {
    withSeededLane((db) => {
      expect(() => applyScanFlag(db, 1, 1, 4, { status: 'DNS' }, null, null)).toThrow(/validée/i)
      expect(row(db).resultstatus).toBeNull()
    }, 5)
  })

  it('applies to a relay team seeded at the lane', () => {
    const { db, cleanup } = createTestDb()
    try {
      seedMeet(db)
      db.exec(`INSERT INTO heat (heatid, swimeventid, heatnumber, racestatus, sortcode) VALUES (1, 1, 1, 4, 1)`)
      db.exec(`INSERT INTO relay (relayid, swimeventid, heatid, lane, clubid, agegroupid) VALUES (1, 1, 1, 5, 1, 1)`)
      applyScanFlag(db, 1, 1, 5, { status: 'DNF' }, null, null)
      expect(db.prepare(`SELECT resultstatus, swimtime FROM relay WHERE relayid = 1`).get()).toEqual({ resultstatus: 5, swimtime: null })
    } finally {
      cleanup()
    }
  })
})

describe('DNS / DNF / DSQ boxes on the printed sheet', () => {
  const check = (html: string, strips: number) => {
    expect((html.match(/class="flag-box"/g) ?? []).length).toBe(strips * 2) // DNS + DNF
    expect((html.match(/class="code-box"/g) ?? []).length).toBe(strips) // one wide box for the DSQ code
    expect((html.match(/<\/span>DNS</g) ?? []).length).toBe(strips)
    expect((html.match(/<\/span>DNF</g) ?? []).length).toBe(strips)
    expect((html.match(/>DSQ<span class="code-box">/g) ?? []).length).toBe(strips)
  }
  it('is on every blank strip', () => check(generateBlankTimingSheetsHtml(), 3))
  it('is on every barcoded strip', () => {
    check(generateTimingSheetsHtml(buildTimingSheetPages(1496, 5, '100m Freestyle', 2, [3, 4])), 2)
  })
})
