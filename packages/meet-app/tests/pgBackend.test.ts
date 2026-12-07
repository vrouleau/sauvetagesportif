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

import { describe, it, expect } from 'vitest'
import { rewritePlaceholders } from '../src/main/pgBackend'
import { inClause } from '../src/main/db'
import { createPgTestDb, isPgTestAvailable } from './helpers'

describe('rewritePlaceholders', () => {
  it('rewrites simple ? placeholders positionally', () => {
    expect(rewritePlaceholders('SELECT * FROM t WHERE a=? AND b=?')).toBe(
      'SELECT * FROM t WHERE a=$1 AND b=$2'
    )
  })

  it('does not touch a literal ? inside a string literal', () => {
    expect(rewritePlaceholders(`SELECT COALESCE(a, '???') FROM t`)).toBe(
      `SELECT COALESCE(a, '???') FROM t`
    )
  })

  it('numbers real placeholders correctly around a literal ? string (found via db.ts getHeatListSessions)', () => {
    // Real shape of the bug: a literal '???' fallback string appears in the SELECT list,
    // *before* the real placeholder in the WHERE clause. A naive global replace would
    // consume 3 of the 4 total `?` characters on the literal string (turning it into
    // '$1$2$3') and push the real placeholder to $4 — while only one value is ever bound,
    // leaving $1-$3 (or $4, depending on order) unbound and producing a Postgres error like
    // "could not determine data type of parameter $1".
    const sql = `SELECT COALESCE(name, '???') AS n FROM heat WHERE heatid IN (?) AND lane IS NOT NULL`
    expect(rewritePlaceholders(sql)).toBe(
      `SELECT COALESCE(name, '???') AS n FROM heat WHERE heatid IN ($1) AND lane IS NOT NULL`
    )
  })

  it('handles an escaped quote (\'\') inside a string containing a ?', () => {
    expect(rewritePlaceholders(`SELECT * FROM t WHERE name='it''s a ?' AND id=?`)).toBe(
      `SELECT * FROM t WHERE name='it''s a ?' AND id=$1`
    )
  })

  it('handles multiple string literals interleaved with real placeholders', () => {
    expect(rewritePlaceholders(`INSERT INTO t (a, b, c) VALUES (?, '??', ?)`)).toBe(
      `INSERT INTO t (a, b, c) VALUES ($1, '??', $2)`
    )
  })
})

describe('inClause validation', () => {
  it('returns NULL for empty or invalid arrays instead of invalid IN () SQL', () => {
    expect(inClause([])).toEqual({ clause: 'NULL', params: [] })
    expect(inClause(['1; DROP TABLE bsglobal' as unknown as number, NaN, Infinity])).toEqual({
      clause: 'NULL',
      params: [],
    })
  })

  it('filters out non-integer values and keeps safe integers', () => {
    const res = inClause([1, '2; DELETE FROM club' as unknown as number, 3.5, 4])
    expect(res.params).toEqual([1, 4])
    expect(res.clause).toBe('?,?')
  })
})

const pgAvailable = await isPgTestAvailable()

describe.skipIf(!pgAvailable)('PgBackend transactions (pinned PoolClient + SAVEPOINT)', () => {
  it('rolls back outer transaction atomically across multiple statements', async () => {
    const { db, cleanup } = await createPgTestDb()
    try {
      const failTx = db.transaction(() => {
        db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('TX_TEST_1', 'a')
        db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('TX_TEST_2', 'b')
        throw new Error('force rollback')
      })
      expect(() => failTx()).toThrow('force rollback')
      const rows = db.prepare(`SELECT name FROM bsglobal WHERE name IN ('TX_TEST_1', 'TX_TEST_2')`).all()
      expect(rows).toEqual([])
    } finally {
      await cleanup()
    }
  })

  it('supports nested transactions via SAVEPOINT', async () => {
    const { db, cleanup } = await createPgTestDb()
    try {
      const outer = db.transaction(() => {
        db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('TX_OUTER', 'keep')
        const innerFail = db.transaction(() => {
          db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('TX_INNER', 'discard')
          throw new Error('inner rollback')
        })
        expect(() => innerFail()).toThrow('inner rollback')
      })
      outer()
      expect(db.prepare(`SELECT data FROM bsglobal WHERE name = 'TX_OUTER'`).get()).toEqual({ data: 'keep' })
      expect(db.prepare(`SELECT data FROM bsglobal WHERE name = 'TX_INNER'`).get()).toBeUndefined()
    } finally {
      await cleanup()
    }
  })
})
