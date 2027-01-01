// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

/**
 * Encrypted local store for meet-app secrets (Gemini API keys, Live Push secret).
 *
 * Uses Electron's async safeStorage API (same pattern as connectionManager.ts)
 * so secrets stay in userData/secrets.json encrypted by the OS keychain/DPAPI
 * and NEVER land in the shareable meet database (`bsglobal`) or `.smb` backups.
 */
import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { DbBackend } from './dbBackend'

export const SECRET_KEYS = ['GEMINI_KEY_FREE', 'GEMINI_KEY_PAID', 'LIVE_PUSH_SECRET'] as const
export type SecretKey = (typeof SECRET_KEYS)[number]
export const SECRET_BSGLOBAL_KEYS: ReadonlySet<string> = new Set<string>(SECRET_KEYS)

const SECRETS_FILE = 'secrets.json'
const LEGACY_GEMINI_FILE = 'gemini-config.json'

const cache: Record<SecretKey, string> = {
  GEMINI_KEY_FREE: '',
  GEMINI_KEY_PAID: '',
  LIVE_PUSH_SECRET: '',
}

let persistChain: Promise<void> = Promise.resolve()

function getUserDataPath(filename: string): string | null {
  if (process.env.VITEST) return null
  try {
    if (!app || typeof app.getPath !== 'function') return null
    return join(app.getPath('userData'), filename)
  } catch {
    return null
  }
}

async function encryptPayload(plain: Record<SecretKey, string>): Promise<{ encrypted: boolean; data: string }> {
  const json = JSON.stringify(plain)
  try {
    if (safeStorage && typeof safeStorage.isAsyncEncryptionAvailable === 'function' && await safeStorage.isAsyncEncryptionAvailable()) {
      const buf = await safeStorage.encryptStringAsync(json)
      return { encrypted: true, data: buf.toString('base64') }
    }
  } catch (err) {
    console.warn('[secretStore] OS keychain encryption failed; falling back to plaintext file:', err)
  }
  console.warn('[secretStore] OS keychain encryption unavailable; storing secrets with mode 0o600')
  return { encrypted: false, data: json }
}

async function decryptPayload(raw: { encrypted?: boolean; data?: string }): Promise<{ values: Partial<Record<SecretKey, string>>; shouldReEncrypt: boolean }> {
  if (!raw || typeof raw.data !== 'string') return { values: {}, shouldReEncrypt: false }
  if (raw.encrypted) {
    if (safeStorage && typeof safeStorage.isAsyncEncryptionAvailable === 'function' && await safeStorage.isAsyncEncryptionAvailable()) {
      const dec = await safeStorage.decryptStringAsync(Buffer.from(raw.data, 'base64'))
      return { values: JSON.parse(dec.result), shouldReEncrypt: dec.shouldReEncrypt }
    }
    return { values: {}, shouldReEncrypt: false }
  }
  return { values: JSON.parse(raw.data), shouldReEncrypt: false }
}

export function persistSecrets(): Promise<void> {
  const snapshot: Record<SecretKey, string> = { ...cache }
  persistChain = persistChain
    .catch(() => undefined)
    .then(async () => {
      const path = getUserDataPath(SECRETS_FILE)
      if (!path) return
      const payload = await encryptPayload(snapshot)
      writeFileSync(path, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
    })
    .catch((err) => {
      console.error('[secretStore] Failed to persist secrets:', err)
    })
  return persistChain
}

/**
 * Load encrypted secrets from userData and perform one-time migration of any
 * legacy plaintext keys found in `bsglobal` or `gemini-config.json`.
 */
export async function initSecretStore(db?: DbBackend): Promise<void> {
  let dirty = false

  // 1. Load existing encrypted secrets.json
  const secretsPath = getUserDataPath(SECRETS_FILE)
  if (secretsPath && existsSync(secretsPath)) {
    try {
      const raw = JSON.parse(readFileSync(secretsPath, 'utf-8'))
      const { values, shouldReEncrypt } = await decryptPayload(raw)
      for (const k of SECRET_KEYS) {
        if (typeof values[k] === 'string' && values[k]) {
          cache[k] = values[k]!
        }
      }
      if (shouldReEncrypt) dirty = true
    } catch (err) {
      console.error('[secretStore] Failed to read secrets.json:', err)
    }
  }

  // 2. Migrate legacy plaintext gemini-config.json if present
  const legacyPath = getUserDataPath(LEGACY_GEMINI_FILE)
  if (legacyPath && existsSync(legacyPath)) {
    try {
      const legacy = JSON.parse(readFileSync(legacyPath, 'utf-8'))
      const freeKey = legacy.freeKey || legacy.apiKey || ''
      const paidKey = legacy.paidKey || ''
      if (freeKey && !cache.GEMINI_KEY_FREE) { cache.GEMINI_KEY_FREE = freeKey; dirty = true }
      if (paidKey && !cache.GEMINI_KEY_PAID) { cache.GEMINI_KEY_PAID = paidKey; dirty = true }
      unlinkSync(legacyPath)
    } catch { /* ignore malformed legacy file */ }
  }

  // 3. Migrate and scrub any legacy plaintext secrets in bsglobal
  if (db) {
    try {
      let foundInDb = false
      for (const k of SECRET_KEYS) {
        const row = db.prepare(`SELECT data FROM bsglobal WHERE name = ?`).get(k) as { data: string } | undefined
        if (row?.data) {
          foundInDb = true
          if (!cache[k]) {
            cache[k] = row.data
            dirty = true
          }
        }
      }
      if (foundInDb) {
        db.prepare(`DELETE FROM bsglobal WHERE name IN ('GEMINI_KEY_FREE', 'GEMINI_KEY_PAID', 'LIVE_PUSH_SECRET')`).run()
      }
    } catch { /* DB may not be initialized yet */ }
  }

  if (dirty) {
    await persistSecrets()
  }
}

export function getSecret(key: SecretKey): string {
  return cache[key] || ''
}

export function setSecret(key: SecretKey, value: string): void {
  cache[key] = value || ''
  void persistSecrets()
}

export function setSecrets(updates: Partial<Record<SecretKey, string>>): void {
  for (const k of SECRET_KEYS) {
    if (updates[k] !== undefined) {
      cache[k] = updates[k] || ''
    }
  }
  void persistSecrets()
}

export function clearSecretsForTest(): void {
  for (const k of SECRET_KEYS) {
    cache[k] = ''
  }
}
