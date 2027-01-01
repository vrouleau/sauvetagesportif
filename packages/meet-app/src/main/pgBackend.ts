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
 * PgBackend — Synchronous PostgreSQL queries via Worker thread.
 *
 * Pattern: Main thread blocks on Atomics.wait(SharedArrayBuffer) while
 * the Worker executes the async PG query. Result is transferred back
 * via a MessagePort + receiveMessageOnPort (synchronous read).
 *
 * This is the standard Node.js pattern for sync-over-async without deadlocks.
 */

import { Worker, MessageChannel, receiveMessageOnPort } from 'worker_threads'
import { join } from 'path'
import type { DbBackend, PreparedStatement } from './dbBackend'

/**
 * Convert SQLite-style `?` placeholders to PostgreSQL `$1, $2, ...` style.
 *
 * Skips `?` characters inside single-quoted string literals (tracking `''`-escaped quotes) —
 * a naive global replace corrupts any query with a literal `?` in its SQL text (e.g.
 * `db.ts`'s `getHeatListSessions` uses `'???'` as its "unknown age group" fallback string).
 * That both mangles the literal itself and shifts every real placeholder after it out of
 * sync with the bound params array, producing Postgres errors like "could not determine data
 * type of parameter $1" — found via `tests/results-entry.test.ts`'s PG-parity coverage.
 */
export function rewritePlaceholders(sql: string): string {
  let idx = 0
  let inString = false
  let result = ''
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]
    if (ch === "'") {
      if (inString && sql[i + 1] === "'") {
        // Escaped quote ('') inside a string literal — consume both chars, stay in-string.
        result += "''"
        i++
        continue
      }
      inString = !inString
      result += ch
      continue
    }
    if (ch === '?' && !inString) {
      result += `$${++idx}`
      continue
    }
    result += ch
  }
  return result
}

/**
 * Normalize PG result rows: Date → string, bigint → number.
 */
function normalizeRow(row: Record<string, any>): Record<string, any> {
  if (!row) return row
  const out: Record<string, any> = {}
  for (const [key, val] of Object.entries(row)) {
    if (val instanceof Date) {
      out[key] = val.toISOString().replace('T', ' ').replace('Z', '')
    } else if (typeof val === 'bigint') {
      out[key] = Number(val)
    } else {
      out[key] = val
    }
  }
  return out
}

export interface PgConnectionConfig {
  host: string
  port: number
  database: string
  user: string
  password: string
}

let queryIdCounter = 0

export class PgBackend implements DbBackend {
  readonly type = 'pg' as const
  private worker: Worker
  private config: PgConnectionConfig
  private _closed = false

  constructor(config: PgConnectionConfig) {
    this.config = config
    const workerPath = join(__dirname, 'pgWorker.js')
    this.worker = new Worker(workerPath, {
      workerData: { config },
    })
    this.worker.unref()
  }

  prepare(sql: string): PreparedStatement {
    const pgSql = rewritePlaceholders(sql)
    return new PgStatement(this, pgSql)
  }

  exec(sql: string): void {
    this.querySync(sql)
  }

  /**
   * Match better-sqlite3's transaction API (including nested transactions via SAVEPOINT).
   * Pins a dedicated PoolClient in pgWorker.js for the duration of the transaction.
   */
  transaction<T>(fn: (...args: any[]) => T): (...args: any[]) => T {
    return (...args: any[]) => {
      this.sendSync({ type: 'tx-begin' }, 'BEGIN')
      try {
        const result = fn(...args)
        this.sendSync({ type: 'tx-commit' }, 'COMMIT')
        return result
      } catch (e) {
        try { this.sendSync({ type: 'tx-rollback' }, 'ROLLBACK') } catch { /* surface original error */ }
        throw e
      }
    }
  }

  close(): void {
    if (!this._closed) {
      this._closed = true
      this.worker.postMessage({ type: 'close' })
      const timer = setTimeout(() => this.worker.terminate(), 1000)
      timer.unref?.()
      this.worker.once('exit', () => clearTimeout(timer))
    }
  }

  disableForeignKeys(): void {
    try { this.sendSync({ type: 'fk-disable' }, 'SET session_replication_role = replica') } catch { /* ignore — needs superuser; best-effort */ }
  }

  enableForeignKeys(): void {
    try { this.sendSync({ type: 'fk-enable' }, 'SET session_replication_role = DEFAULT') } catch { /* ignore */ }
  }

  /** Test the connection — async, used only during connect flow */
  async testConnection(): Promise<void> {
    const { Pool } = require('pg')
    const pool = new Pool({
      host: this.config.host,
      port: this.config.port,
      database: this.config.database,
      user: this.config.user,
      password: this.config.password,
      max: 1,
      connectionTimeoutMillis: 5000,
    })
    try {
      const client = await pool.connect()
      await client.query('SELECT 1')
      client.release()
    } finally {
      await pool.end()
    }
  }

  /**
   * Execute a query synchronously by blocking on SharedArrayBuffer.
   * The Worker runs the async PG query and posts the result on a MessagePort.
   */
  querySync(sql: string, params?: any[]): { rows: any[]; rowCount: number } {
    return this.sendSync({ type: 'query', sql, params: params || [] }, sql)
  }

  private sendSync(
    payload: Record<string, unknown>,
    label: string,
  ): { rows: any[]; rowCount: number } {
    const id = ++queryIdCounter

    // Create a dedicated channel for this call's response
    const { port1: workerPort, port2: mainPort } = new MessageChannel()

    // SharedArrayBuffer for signaling completion
    const signal = new SharedArrayBuffer(4)
    const int32 = new Int32Array(signal)
    Atomics.store(int32, 0, 0)

    try {
      // Send request + response port to worker
      this.worker.postMessage(
        { ...payload, id, signal, port: workerPort },
        [workerPort]
      )

      // Block until worker signals done (30s timeout)
      const waitResult = Atomics.wait(int32, 0, 0, 30000)
      if (waitResult === 'timed-out') {
        throw new Error(`PG query timed out (30s): ${label.substring(0, 80)}`)
      }

      // Read result synchronously from the port
      const msg = receiveMessageOnPort(mainPort)
      if (!msg) {
        throw new Error(`No response from PG worker for query: ${label.substring(0, 80)}`)
      }

      const data = msg.message
      if (data.error) {
        throw new Error(`PG: ${data.error}`)
      }

      return { rows: data.rows || [], rowCount: data.rowCount ?? 0 }
    } finally {
      mainPort.close()
    }
  }
}

class PgStatement implements PreparedStatement {
  constructor(private backend: PgBackend, private sql: string) {}

  get(...params: any[]): any {
    const result = this.backend.querySync(this.sql, params)
    return result.rows[0] ? normalizeRow(result.rows[0]) : undefined
  }

  all(...params: any[]): any[] {
    const result = this.backend.querySync(this.sql, params)
    return result.rows.map(normalizeRow)
  }

  run(...params: any[]): { changes: number; lastInsertRowid: number | bigint } {
    const result = this.backend.querySync(this.sql, params)
    return {
      changes: result.rowCount ?? 0,
      lastInsertRowid: 0,
    }
  }
}