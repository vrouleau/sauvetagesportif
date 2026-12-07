// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createTestDb } from './helpers'
import { SqliteBackend } from '../src/main/sqliteBackend'
import { clearSecretsForTest, getSecret, initSecretStore } from '../src/main/secretStore'
import { loadGeminiKeys, saveGeminiKeys } from '../src/main/ocrGemini'
import { saveSMB, restoreSMB } from '../src/main/smb'

describe('secretStore & SMB secret stripping', () => {
  let db: SqliteBackend
  let cleanupDb: () => void
  let workDir: string

  beforeEach(() => {
    clearSecretsForTest()
    const t = createTestDb()
    db = new SqliteBackend(t.db)
    cleanupDb = t.cleanup
    workDir = mkdtempSync(join(tmpdir(), 'meetmgr-secret-test-'))
  })

  afterEach(() => {
    cleanupDb()
    rmSync(workDir, { recursive: true, force: true })
    clearSecretsForTest()
  })

  it('saveGeminiKeys stores keys in secretStore and never writes them to bsglobal', () => {
    saveGeminiKeys('free-key-123', 'paid-key-456')

    expect(loadGeminiKeys()).toEqual({ freeKey: 'free-key-123', paidKey: 'paid-key-456' })
    const rows = db.prepare(`SELECT name FROM bsglobal WHERE name IN ('GEMINI_KEY_FREE', 'GEMINI_KEY_PAID')`).all()
    expect(rows).toEqual([])
  })

  it('initSecretStore migrates legacy bsglobal secrets and scrubs them from the database', async () => {
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('GEMINI_KEY_FREE', 'legacy-free')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('GEMINI_KEY_PAID', 'legacy-paid')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('LIVE_PUSH_SECRET', 'legacy-live')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('NAME', 'Keep Me')

    await initSecretStore(db)

    expect(getSecret('GEMINI_KEY_FREE')).toBe('legacy-free')
    expect(getSecret('GEMINI_KEY_PAID')).toBe('legacy-paid')
    expect(getSecret('LIVE_PUSH_SECRET')).toBe('legacy-live')

    const remainingSecrets = db.prepare(
      `SELECT name FROM bsglobal WHERE name IN ('GEMINI_KEY_FREE', 'GEMINI_KEY_PAID', 'LIVE_PUSH_SECRET')`
    ).all()
    expect(remainingSecrets).toEqual([])

    const keepMe = db.prepare(`SELECT data FROM bsglobal WHERE name = 'NAME'`).get() as { data: string }
    expect(keepMe.data).toBe('Keep Me')
  })

  it('saveSMB strips any secret keys from BSGLOBAL export', () => {
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('GEMINI_KEY_FREE', 'secret-free')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('GEMINI_KEY_PAID', 'secret-paid')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('LIVE_PUSH_SECRET', 'secret-live')
    db.prepare(`INSERT INTO bsglobal (name, data) VALUES (?, ?)`).run('NAME', 'Exported Meet')

    const smbPath = join(workDir, 'backup.smb')
    saveSMB(smbPath, db)

    const restored = createTestDb()
    const restoredBackend = new SqliteBackend(restored.db)
    try {
      restoreSMB(smbPath, restoredBackend)
      const secrets = restoredBackend.prepare(
        `SELECT name FROM bsglobal WHERE name IN ('GEMINI_KEY_FREE', 'GEMINI_KEY_PAID', 'LIVE_PUSH_SECRET')`
      ).all()
      expect(secrets).toEqual([])

      const nameRow = restoredBackend.prepare(`SELECT data FROM bsglobal WHERE name = 'NAME'`).get() as { data: string }
      expect(nameRow.data).toBe('Exported Meet')
    } finally {
      restored.cleanup()
    }
  })
})
