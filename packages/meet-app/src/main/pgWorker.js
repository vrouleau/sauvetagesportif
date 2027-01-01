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
 * pgWorker.js — Worker thread that executes PostgreSQL queries.
 *
 * Protocol:
 * - Main thread posts: { type: 'query', id, sql, params, signal: SharedArrayBuffer, port: MessagePort }
 * - Worker executes query via pg Pool
 * - Worker posts result on the transferred MessagePort
 * - Worker signals completion via Atomics.notify on the SharedArrayBuffer
 * - Main thread unblocks (Atomics.wait returns) and reads from the port
 */
const { parentPort, workerData } = require('worker_threads')
const { Pool, types } = require('pg')

// ── Disable automatic Date parsing for timestamp columns ──────────────────────
// PG type OIDs: 1114 = timestamp without time zone, 1184 = timestamp with time zone
// Return raw strings so formatDaytime() in db.ts can parse them correctly
// without timezone conversion issues.
types.setTypeParser(1114, (val) => val) // timestamp → raw string
types.setTypeParser(1184, (val) => val) // timestamptz → raw string
// PG OID 1082 = date. Without this, node-pg returns a JS Date (parsed at LOCAL
// midnight); normalizeRow() then does toISOString() (UTC), which shifts the day
// backwards in any timezone west of UTC and, for session startdate, left the
// Date field blank/wrong. Return the raw "YYYY-MM-DD" string so parseOleDate()
// gets exactly what <input type="date"> needs, with no timezone conversion.
types.setTypeParser(1082, (val) => val) // date → raw string

// PG OID 20 = int8/bigint. node-pg returns this as a STRING by default (to
// avoid silent precision loss past Number.MAX_SAFE_INTEGER), but every bigint
// this app ever sees is a COUNT(*)/row id well under that range, and
// better-sqlite3 already returns these as plain numbers — parse it the same
// way here so backend-parity code (e.g. `=== 0` / arithmetic on COUNT(*))
// doesn't silently break only on the PG backend.
types.setTypeParser(20, (val) => parseInt(val, 10))

let pool = null
// Dedicated client pinned while inside a transaction (txDepth > 0) or while
// session_replication_role = replica (fkDisabled === true) so BEGIN/SAVEPOINT/
// COMMIT/ROLLBACK and session settings stay on the same PG backend connection.
let pinnedClient = null
let txDepth = 0
let fkDisabled = false

function getPool(config) {
  if (!pool && config) {
    pool = new Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    })
    pool.on('error', (err) => {
      console.error('[pgWorker] Idle PG client error:', err.message || err)
    })
  }
  return pool
}

async function ensurePinnedClient(p) {
  if (!pinnedClient) {
    pinnedClient = await p.connect()
  }
  return pinnedClient
}

function maybeReleasePinnedClient(destroy = false) {
  if (pinnedClient && txDepth === 0 && !fkDisabled) {
    const client = pinnedClient
    pinnedClient = null
    client.release(destroy)
  }
}

// Initialize pool from workerData
if (workerData && workerData.config) {
  getPool(workerData.config)
}

parentPort.on('message', async (msg) => {
  if (msg.type === 'close') {
    if (pinnedClient) {
      const client = pinnedClient
      pinnedClient = null
      txDepth = 0
      fkDisabled = false
      try { client.release(true) } catch { /* ignore */ }
    }
    if (pool) {
      await pool.end()
      pool = null
    }
    return
  }

  const { signal, port } = msg
  if (!signal || !port) return
  const int32 = new Int32Array(signal)

  let response
  try {
    const p = getPool()
    if (!p) throw new Error('PG pool not initialized')

    if (msg.type === 'tx-begin') {
      const client = await ensurePinnedClient(p)
      if (txDepth === 0) {
        try {
          await client.query('BEGIN')
        } catch (beginErr) {
          maybeReleasePinnedClient(true)
          throw beginErr
        }
      } else {
        await client.query(`SAVEPOINT sp_${txDepth}`)
      }
      txDepth++
      response = { rows: [], rowCount: 0 }
    } else if (msg.type === 'tx-commit') {
      if (txDepth > 0) {
        txDepth--
        if (txDepth === 0) {
          let failed = false
          try {
            await pinnedClient.query('COMMIT')
          } catch (commitErr) {
            failed = true
            throw commitErr
          } finally {
            maybeReleasePinnedClient(failed)
          }
        } else {
          await pinnedClient.query(`RELEASE SAVEPOINT sp_${txDepth}`)
        }
      }
      response = { rows: [], rowCount: 0 }
    } else if (msg.type === 'tx-rollback') {
      if (txDepth > 0) {
        txDepth--
        if (txDepth === 0) {
          try {
            await pinnedClient.query('ROLLBACK')
          } finally {
            maybeReleasePinnedClient()
          }
        } else {
          await pinnedClient.query(`ROLLBACK TO SAVEPOINT sp_${txDepth}`)
        }
      }
      response = { rows: [], rowCount: 0 }
    } else if (msg.type === 'fk-disable') {
      const client = await ensurePinnedClient(p)
      fkDisabled = true
      try {
        await client.query('SET session_replication_role = replica')
      } catch (e) {
        fkDisabled = false
        maybeReleasePinnedClient()
        throw e
      }
      response = { rows: [], rowCount: 0 }
    } else if (msg.type === 'fk-enable') {
      if (pinnedClient) {
        try {
          await pinnedClient.query('SET session_replication_role = DEFAULT')
        } finally {
          fkDisabled = false
          maybeReleasePinnedClient()
        }
      } else {
        fkDisabled = false
      }
      response = { rows: [], rowCount: 0 }
    } else if (msg.type === 'query') {
      const runner = pinnedClient || p
      const result = await runner.query(msg.sql, msg.params || [])
      response = { rows: result.rows, rowCount: result.rowCount }
    } else {
      throw new Error(`Unknown pgWorker message type: ${msg.type}`)
    }
  } catch (e) {
    response = { error: e.message || String(e) }
  }

  // Post result on the transferred port BEFORE signaling
  // (so it's available when main thread reads after Atomics.wait returns)
  port.postMessage(response)
  port.close()

  // Signal main thread that result is ready
  Atomics.store(int32, 0, 1)
  Atomics.notify(int32, 0)
})