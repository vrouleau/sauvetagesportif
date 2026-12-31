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

import { roundToLenex } from './rounds'
import { getBrokenRecordsForEvents, getBrokenRecordsReport, getFastestRecordTimesForEvents } from './records'
import { swimstyleNameEn } from './swimstyleNames'
import { courseToName } from './courses'
import { SPLASH_DSQ_NO_OPTIONS, dsqAppliesTo } from './dsqCodes'
import { app, BrowserWindow, shell, ipcMain, dialog, nativeImage, Menu, session } from 'electron'
import { join } from 'path'
import { randomUUID } from 'node:crypto'
import { writeFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'

// Set app name early so userData path is consistent in dev and production
// Use a separate name in dev to isolate appdata from the installed app
app.setName(app.isPackaged ? 'SauvetageMeet' : 'SauvetageMeet-Dev')

import { QuantumBridge, type ActiveHeat, type ScheduleEvent, type QuantumConfig, type TimingSession } from './quantum'
import { OmnisportBridge, listSerialPorts, type OmnisportConfig } from './omnisport'
import { initSecretStore } from './secretStore'
import { assignLateBeachNumber } from './beachNumber'
import { resolveMatchingAge, getSeasonYear } from './ageGroupRules'
import {
  getHeatListSessions, getSessions, getAthletes,
  saveResult,
  applyTimingResultsToDb,
  ensureEventStartTimeEff, setEventStartTimeEff,
  removeFromHeat, assignToHeatLane, swapLanes, addLateEntry,
  pickAgeGroupForAthlete, athleteMatchingAge, upCategoryAllowed, listOffCategoryEntries,
  saveRelayResult, saveBackupTimes, removeRelayFromHeat, assignRelayToHeatLane, swapRelayLanes,
  getAvailableAthletesForEvent, getAvailableRelayTeamsForEvent,
  createSession, deleteSession, updateSession, competitionYear, setDefaultAgeDate,
  createBreak,
  createEvent, deleteEvent, updateEvent,
  createAgeGroup, deleteAgeGroup, updateAgeGroup, moveAgeGroup,
  saveAthlete,
  flushMeet,
  clearMeetBsglobal,
  generateHeats,
  getLocalDb, closeLocalDb,
  getMeetValues, setMeetValues,
  getMeetInfo,
  getSwimStyles,
  reorderEvents,
  renumberEvents,
  validateHeat, invalidateHeat,
  validateEvent, invalidateEvent, validateSession, invalidateSession,
  getFinalEvents, getFinalCandidates, setQualification, autoQualify,
  clearFinalSeeding, seedFinals, inClause,
  getCombinedResults,
  getBeachNumberReport,
  getEntriesByEvent,
  getPointStandings,
  getResultsList,
  setAthleteClub,
  deleteAthlete,
  nextId,
  duplicateEvent,
  validateImportedEventNumbers,
  parseOleDate,
  readShiftedBirthdates, realBirthdateOf,
  type SessionUpdate,
  type EventUpdate,
  type AgeGroupUpdate,
} from './db'
import { transferMastersToFinals } from './mastersTransfer'
import { importLenex, exportLenexResults, exportMeetLenex, checkLenexSwimstyles } from './lenex'
import { rangesLabel } from './swimstyleRanges'
import { saveSMB, restoreSMB } from './smb'
import { archiveFileName } from './scanArchive'
import { regenerateCombinedEvents } from './combinedEvents'
import { regeneratePointScores } from './pointScores'
import {
  closeScanDb, insertScan,
  getScanById, findExistingScan,
  updateScanIdentity, validateScan,
  getScanSummary, getScansByStatus,
  clearAllScans, deleteScan,
  saveScansArchive, readScansArchiveInfo, loadScansArchive, InvalidScanArchiveError,
  type ScanStatus,
} from './timingScanDb'
import { applyScanFlag, type ScanFlag } from './scanResultFlag'
import { generateTimingSheetsHtml, generateBlankTimingSheetsHtml, buildTimingSheetPages } from './timingSheets'
import { isBlankScan, findBlankSheetCandidates, findBlankSheetAlternatives, listEventLabels } from './blankTimingSheet'
import { generatePositionSheetsHtml, type PositionSheetEvent } from './positionSheets'
import { generateMarshallingSheetsHtml, buildMarshallingEvents } from './marshallingSheets'
import { type OcrEngine } from './ocrEngine'
import { startGeminiBackground, setGeminiBackgroundEnabled, isGeminiBackgroundEnabled, resetGeminiAttempted, recognizeScan } from './geminiBackground'
import { GeminiOcrEngine, getCurrentGeminiTier, loadGeminiKeys, saveGeminiKeys } from './ocrGemini'
import {
  connectToPg, disconnectPg, getConnectionInfo, restoreSavedConnection, isPgConnected,
} from './connectionManager'
import type { PgConnectionConfig } from './pgBackend'
import { livePush } from './livePush'
import { isAgeCodeAllowedOnTeam, wouldMissNativeAnchor, requiredNativeCount } from '@shared/logic/relayRules'

let quantum: QuantumBridge | null = null
let omnisport: OmnisportBridge | null = null

// ── DSQ code seeding ──────────────────────────────────────────────────────────

function getDsqConfigPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'dsq-codes.json')
    : join(__dirname, '../../../../config/dsq-codes.json')
}

/**
 * Seed dsqitem table from config/dsq-codes.json.
 * @param db - database handle (SQLite or PG-like)
 * @param meetType - 'pool' or 'beach'
 * @param lang - app language ('fr' or 'en'); determines which translation goes into the `name` column
 */
function seedDsqCodes(db: ReturnType<typeof getLocalDb>, meetType: string, lang: string = 'fr'): void {
  try {
    const configPath = getDsqConfigPath()

    const { readFileSync, existsSync } = require('fs')
    if (!existsSync(configPath)) {
      console.warn('[DSQ] Config file not found:', configPath)
      return
    }

    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    const codes: Array<{ code: string; name_fr: string; name_en?: string; options?: string }> =
      meetType === 'beach' ? (config.beach || []) : (config.pool || [])

    if (codes.length === 0) return

    // ID ranges: pool 4001-4099, beach 4101-4199
    const baseId = meetType === 'beach' ? 4101 : 4001

    // 'INSERT OR REPLACE' is SQLite-only syntax — Postgres needs ON CONFLICT. The standard
    // ON CONFLICT ... DO UPDATE form works on both backends (SQLite 3.24+, which better-sqlite3
    // bundles), so no backend branching is needed — same portable form lenex.ts already uses
    // for bsglobal upserts.
    const stmt = db.prepare(
      `INSERT INTO dsqitem (dsqitemid, code, lenexcode, name, options, appliesto, sortcode)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (dsqitemid) DO UPDATE SET code=excluded.code, lenexcode=excluded.lenexcode,
         name=excluded.name, options=excluded.options, appliesto=excluded.appliesto, sortcode=excluded.sortcode`
    )

    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      // Use the language-appropriate name based on the current app toggle
      const name = (lang === 'en' && c.name_en) ? c.name_en : c.name_fr
      stmt.run(baseId + i, c.code, c.code, name, SPLASH_DSQ_NO_OPTIONS, dsqAppliesTo(c.options), i + 1)
    }


  } catch (e) {
    console.error('[DSQ] Error seeding codes:', e)
  }
}

// ── Quantum IPC ───────────────────────────────────────────────────────────────

ipcMain.handle('quantum:configure', (_event, folderOrConfig: string | QuantumConfig) => {
  omnisport?.stop()
  quantum?.configure(folderOrConfig)
  return { ok: true }
})

ipcMain.handle('quantum:send-schedule', () => {
  quantum?.sendScheduleTcp()
  return { ok: true }
})

ipcMain.handle('quantum:stop', () => {
  quantum?.stop()
  return { ok: true }
})

ipcMain.handle('quantum:activate-heat', (_event, data: ActiveHeat) => {
  quantum?.setActiveHeat(data)
  return { ok: true }
})

ipcMain.handle('quantum:set-schedule', (_event, events: ScheduleEvent[]) => {
  quantum?.setSchedule(events)
  return { ok: true }
})

ipcMain.handle('quantum:ask-results', (_event, eventId: number, heatId: number) => {
  quantum?.askResults(eventId, heatId)
  return { ok: true }
})

ipcMain.handle('quantum:get-status', () => {
  return quantum?.getStatus() ?? { connected: false, version: '', transport: 'file' as const, session: null }
})

ipcMain.handle('quantum:set-session', (_event, session: TimingSession | null) => {
  quantum?.setSession(session)
  return { ok: true }
})

// ── Daktronics OmniSport 2000 IPC ─────────────────────────────────────────────

ipcMain.handle('omnisport:list-serial-ports', async () => {
  return await listSerialPorts()
})

ipcMain.handle('omnisport:configure', async (_event, opts: OmnisportConfig) => {
  quantum?.stop()
  if (!omnisport) return { ok: false, error: 'Bridge not ready' }
  try {
    return await omnisport.configure(opts)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('omnisport:stop', () => {
  omnisport?.stop()
  return { ok: true }
})

ipcMain.handle('omnisport:set-meet-file', (_event, meetFile: string) => {
  omnisport?.setMeetFile(meetFile)
  return { ok: true }
})

ipcMain.handle('omnisport:set-first-lane', (_event, firstLane: number) => {
  omnisport?.setFirstLane(firstLane)
  return { ok: true }
})

ipcMain.handle('omnisport:set-auto-poll', (_event, enabled: boolean) => {
  omnisport?.setAutoPoll(enabled)
  return { ok: true }
})

ipcMain.handle('omnisport:refresh-meet-files', () => {
  omnisport?.refreshMeetFiles()
  return { ok: true }
})

ipcMain.handle('omnisport:activate-heat', (_event, data: ActiveHeat) => {
  omnisport?.setActiveHeat(data)
  return { ok: true }
})

function attachOmnisportRecordTimes(events: ScheduleEvent[]): ScheduleEvent[] {
  try {
    const map = getFastestRecordTimesForEvents(events.map(e => e.eventId), getLocalDb())
    if (map.size === 0) return events
    return events.map(e => (e.recordTimeMs != null ? e : { ...e, recordTimeMs: map.get(e.eventId) }))
  } catch {
    return events
  }
}

ipcMain.handle('omnisport:set-schedule', (_event, events: ScheduleEvent[]) => {
  omnisport?.setSchedule(attachOmnisportRecordTimes(events))
  return { ok: true }
})

ipcMain.handle('omnisport:upload-schedule', async (_event, events?: ScheduleEvent[]) => {
  if (!omnisport) return { ok: false, error: 'Bridge not ready' }
  return await omnisport.uploadSchedule(events ? attachOmnisportRecordTimes(events) : undefined)
})

ipcMain.handle('omnisport:ask-results', (_event, eventId: number, heatId: number) => {
  omnisport?.askResults(eventId, heatId)
  return { ok: true }
})

ipcMain.handle('omnisport:get-status', () => {
  return omnisport?.getStatus() ?? {
    connected: false,
    version: '',
    transport: 'serial' as const,
    meetFiles: [],
    meetFile: '',
    autoPoll: false,
    session: null,
  }
})

ipcMain.handle('omnisport:set-session', (_event, session: TimingSession | null) => {
  omnisport?.setSession(session)
  return { ok: true }
})

// ── DB IPC ────────────────────────────────────────────────────────────────────

// ── DB IPC ────────────────────────────────────────────────────────────────────


ipcMain.handle('db:heat-list-sessions', () => getHeatListSessions())

ipcMain.handle('db:sessions', () => getSessions())

ipcMain.handle('db:athletes', () => getAthletes())

// Quick fingerprint for change-detection polling (PG mode)
ipcMain.handle('db:fingerprint', () => {
  if (!isPgConnected()) return null
  const db = getLocalDb()
  // Use MAX(xmin) across key tables — xmin changes on any INSERT or UPDATE
  const row = db.prepare(`
    SELECT
      (SELECT MAX(xmin::text::bigint) FROM swimsession) AS s_xmin,
      (SELECT MAX(xmin::text::bigint) FROM swimevent) AS e_xmin,
      (SELECT MAX(xmin::text::bigint) FROM heat) AS h_xmin,
      (SELECT MAX(xmin::text::bigint) FROM swimresult) AS r_xmin,
      (SELECT MAX(xmin::text::bigint) FROM athlete) AS a_xmin,
      (SELECT MAX(xmin::text::bigint) FROM agegroup) AS ag_xmin,
      (SELECT COUNT(*) FROM swimresult) AS r_count,
      (SELECT COUNT(*) FROM heat) AS h_count
  `).get() as Record<string, number>
  return row
})

ipcMain.handle('db:save-result', (
  _event,
  swimresultId: number,
  finalTime: string | undefined,
  reactionTimeSecs: number | null,
  status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null,
  splits: Record<number, string> | undefined,
  dsqItemId?: number | null,
) => saveResult(swimresultId, finalTime, reactionTimeSecs, status, splits, dsqItemId))

ipcMain.handle('db:save-backup-times', (
  _event,
  kind: 'swimresult' | 'relay',
  id: number,
  times: Array<string | null | undefined>,
  padTime?: string | null,
) => saveBackupTimes(kind, id, times, undefined, padTime))

ipcMain.handle('db:save-relay-result', (
  _event,
  relayId: number,
  finalTime: string | undefined,
  reactionTimeSecs: number | null,
  status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null,
  splits: Record<number, string> | undefined,
  dsqItemId?: number | null,
) => saveRelayResult(relayId, finalTime, reactionTimeSecs, status, splits, dsqItemId))

ipcMain.handle('db:create-session', (_event, name: string, number: number) =>
  createSession(name, number).then(id => ({ id }))
)

ipcMain.handle('db:update-session', (_event, sessionId: number, data: SessionUpdate) =>
  updateSession(sessionId, data).then(() => ({ ok: true }))
)

ipcMain.handle('db:delete-session', (_event, sessionId: number) =>
  deleteSession(sessionId).then(() => ({ ok: true }))
)

ipcMain.handle('db:create-break', (_event, sessionId: number, number: number, name: string) =>
  createBreak(sessionId, number, name).then(id => ({ id }))
)

ipcMain.handle('db:create-event', (
  _event,
  sessionId: number, number: number,
  gender: 'M' | 'F' | 'X', distance: number,
  phase: 'Finale' | 'Eliminatoire' | 'Finale directe', styleName: string,
) => createEvent(sessionId, number, gender, distance, phase, styleName).then(id => ({ id })))

ipcMain.handle('db:delete-event', (_event, eventId: number) =>
  deleteEvent(eventId).then(() => ({ ok: true }))
)

ipcMain.handle('db:duplicate-event', (_event, sourceEventId: number, targetSessionId: number) =>
  duplicateEvent(sourceEventId, targetSessionId).then(id => ({ id }))
)

ipcMain.handle('db:update-event', (_event, eventId: number, data: EventUpdate) =>
  updateEvent(eventId, data).then(() => ({ ok: true }))
)

ipcMain.handle('db:set-event-start-time-eff', (_event, eventId: number, time: string | null) => {
  setEventStartTimeEff(eventId, time)
  return { ok: true }
})

ipcMain.handle('db:create-age-group', (
  _event,
  eventId: number, name: string,
  minAge: number, maxAge: number | null, gender: 'M' | 'F' | 'X',
) => createAgeGroup(eventId, name, minAge, maxAge, gender).then(id => ({ id })))

ipcMain.handle('db:delete-age-group', (_event, agegroupId: number) =>
  deleteAgeGroup(agegroupId).then(() => ({ ok: true }))
)

ipcMain.handle('db:update-age-group', (_event, agegroupId: number, data: AgeGroupUpdate) =>
  updateAgeGroup(agegroupId, data).then(() => ({ ok: true }))
)

ipcMain.handle('db:move-age-group', async (_event, agegroupId: number, targetEventId: number) => {
  try {
    await moveAgeGroup(agegroupId, targetEventId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

// COURSE goes to the shared editor as a LENEX name ('LCM'/'SCM'/'SCY'), stored as Splash's code (courses.ts)
ipcMain.handle('db:get-meet-config', () => {
  const mv = getMeetValues()
  return mv['COURSE'] != null ? { ...mv, COURSE: courseToName(mv['COURSE']) } : mv
})

ipcMain.handle('db:list-off-category-entries', () => listOffCategoryEntries())

ipcMain.handle('db:set-meet-config', (_event, entries: Record<string, { type: string; value: string }>) => {
  setMeetValues(entries)
  // Reload live push config in case LIVE_URL was changed
  livePush.reload(getLocalDb())
  return { ok: true }
})

// ── Live push IPC ─────────────────────────────────────────────────────────────

// ── Native alert/confirm (focus-safe replacements for window.alert/confirm) ──
// On Windows, a renderer-side window.alert()/confirm() leaves the page without
// keyboard focus once the dialog closes: the window still looks active, so no
// 'focus' event fires and the resync in createWindow() never runs. Fields then
// ignore clicks/typing until the user switches to another window and back
// (seen right after "Générer séries", which confirms then alerts). The renderer
// replaces window.alert/confirm with these (renderer/src/nativeDialogs.ts):
// same blocking semantics via sendSync, but the dialog is shown from main
// (async — main's event loop keeps running for Quantum/LivePush) and focus is
// handed back to the page explicitly afterwards.
function refocusAfterDialog(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return
  win.focus()
  win.webContents.focus()
}

ipcMain.on('dialog:alert-sync', async (event, message: string) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const opts: Electron.MessageBoxOptions = { type: 'info', title: 'SauvetageMeet', message: String(message ?? ''), buttons: ['OK'], noLink: true }
  try {
    if (win) await dialog.showMessageBox(win, opts)
    else await dialog.showMessageBox(opts)
  } finally {
    refocusAfterDialog(win)
    event.returnValue = true
  }
})

ipcMain.on('dialog:confirm-sync', async (event, message: string, okLabel: string, cancelLabel: string) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const opts: Electron.MessageBoxOptions = {
    type: 'question', title: 'SauvetageMeet', message: String(message ?? ''),
    buttons: [okLabel || 'OK', cancelLabel || 'Annuler'], defaultId: 0, cancelId: 1, noLink: true,
  }
  let ok = false
  try {
    const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    ok = response === 0
  } finally {
    refocusAfterDialog(win)
    event.returnValue = ok
  }
})

ipcMain.handle('live:get-status', () => {
  return { status: livePush.getStatus(), queueSize: livePush.getQueueSize() }
})

ipcMain.handle('live:announce', (_event, payload: { type: 'call_to_marshall' | 'call_to_scratch'; event_id: number; event_number: number; event_name: string; gender: string }) => {
  livePush.notifyAnnouncement(payload)
  return { ok: true }
})

ipcMain.handle('db:get-swim-styles', () => getSwimStyles())

ipcMain.handle('db:get-meet-type', () => {
  const db = getLocalDb()
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  return (row?.data || 'POOL').toUpperCase()
})

// Age to use for age-group matching, per §1.1-1.3 (see ageGroupRules.ts) — replaces the
// renderer's old calcAge(), which computed age from wall-clock "today" instead of the
// season's own reference dates.
ipcMain.handle('db:get-matching-age', (_event, birthDate: string) => {
  const db = getLocalDb()
  const bd = new Date(birthDate)
  if (isNaN(bd.getTime())) return null
  const row = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  const meetType = (row?.data || 'POOL').toUpperCase() as 'POOL' | 'BEACH'
  return resolveMatchingAge(bd, meetType, getSeasonYear(db))
})

ipcMain.handle('db:get-dsq-items', () => {
  const db = getLocalDb()
  try {
    // `options` on the wire = our appliesto tag (dsqCodes.ts), not Splash's own options column
    return db.prepare(`SELECT dsqitemid, code, name, appliesto AS options, sortcode FROM dsqitem WHERE code IS NOT NULL AND code != '' ORDER BY sortcode`).all()
  } catch {
    return []
  }
})

ipcMain.handle('db:register', (_event, data: { athlete_id: number; event_id: number; entry_time_ms: number | null; age_code: string; is_hc?: boolean }) => {
  const db = getLocalDb()
  // Check if already registered
  const existing = db.prepare(
    `SELECT swimresultid FROM swimresult WHERE athleteid = ? AND swimeventid = ?`
  ).get(data.athlete_id, data.event_id) as { swimresultid: number } | undefined
  let id: number
  if (existing) {
    // Update entry time. Only touch resultstatus when is_hc is explicitly present — plain
    // entry-time edits (handleRegister/handleUpdateEntryTime) never send it, so they never
    // clobber a DNS/DNF/DSQ/EXH status set elsewhere (e.g. at result entry).
    if (typeof data.is_hc === 'boolean') {
      db.prepare(`UPDATE swimresult SET entrytime = ?, resultstatus = ? WHERE swimresultid = ?`)
        .run(data.entry_time_ms, data.is_hc ? 4 : null, existing.swimresultid)
    } else {
      db.prepare(`UPDATE swimresult SET entrytime = ? WHERE swimresultid = ?`).run(data.entry_time_ms, existing.swimresultid)
    }
    id = existing.swimresultid
  } else {
    // Find the best matching age group for this event
    const athlete = db.prepare(`SELECT birthdate FROM athlete WHERE athleteid = ?`).get(data.athlete_id) as { birthdate: string | number | null } | undefined
    let agegroupId: number | null = null

    const ageGroups = db.prepare(
      `SELECT agegroupid, name, agemin, agemax FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`
    ).all(data.event_id) as Array<{ agegroupid: number; name: string | null; agemin: number | null; agemax: number | null }>

    if (ageGroups.length > 0) {
      // The category the user picked if the athlete may enter it, else their own group,
      // else the one category up when the meet allows it (rulebook §1.4, #152). Never a
      // category the rule forbids: refuse instead.
      const picked = pickAgeGroupForAthlete(
        ageGroups, athleteMatchingAge(db, athlete?.birthdate), upCategoryAllowed(db), data.age_code,
      )
      if (!picked) {
        return { ok: false, error: "Aucune catégorie d'âge admissible pour cet athlète dans cette épreuve. / No age category this athlete may enter in this event." }
      }
      agegroupId = picked.agegroupid
    }

    id = nextId('swimresult', 'swimresultid')
    db.prepare(
      `INSERT INTO swimresult (swimresultid, athleteid, swimeventid, agegroupid, entrytime, usetimetype, resultstatus)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(id, data.athlete_id, data.event_id, agegroupId, data.entry_time_ms, data.is_hc ? 4 : null)
  }

  // Assign a beach number immediately for beach meets, instead of waiting on the next heat generation
  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
  if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') {
    assignLateBeachNumber(db, data.athlete_id)
  }

  return { ok: true, id }
})

ipcMain.handle('db:unregister', (_event, athleteId: number, eventId: number) => {
  const db = getLocalDb()
  db.prepare(
    `DELETE FROM swimresult WHERE athleteid = ? AND swimeventid = ? AND heatid IS NULL`
  ).run(athleteId, eventId)
  return { ok: true }
})

// ── Relay Team Management (new team-centric handlers) ─────────────────────────

/**
 * Parse DEADLINE from MEETVALUES. Returns ISO date string (YYYY-MM-DD) or null.
 */
function parseDeadline(raw: string | undefined): string | null {
  if (!raw || raw.length < 8) return null
  const y = raw.slice(0, 4)
  const m = raw.slice(4, 6)
  const d = raw.slice(6, 8)
  return `${y}-${m}-${d}`
}

/**
 * Convert team number (1-based) to letter: 1=A, 2=B, etc.
 */
function teamNumberToLetter(n: number): string {
  return String.fromCharCode(64 + n) // 65='A'
}

/**
 * Build the ageCode string from agemin/agemax.
 */
function buildAgeCode(agemin: number | null, agemax: number | null): string {
  const min = agemin ?? 0
  if (agemax == null || agemax < 0 || agemax >= 99) return `${min}+`
  return `${min}-${agemax}`
}

/**
 * Decode event gender: 1=M 2=F 3=X
 */
function decodeRelayGender(g: number | null): 'M' | 'F' | 'X' {
  if (g === 1) return 'M'
  if (g === 2) return 'F'
  return 'X'
}

/**
 * Ordered list of age category codes (youngest → oldest) used across this meet's
 * relay events. Used to decide whether two age groups on a relay team are "adjacent"
 * (see the composition rule: a team may span at most 2 adjacent age categories).
 */
function getRelayAgeCategoryOrder(db: ReturnType<typeof getLocalDb>): string[] {
  const rows = db.prepare(`
    SELECT DISTINCT ag.agemin, ag.agemax
    FROM agegroup ag
    JOIN swimevent e ON ag.swimeventid = e.swimeventid
    JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE ss.relaycount > 1
  `).all() as Array<{ agemin: number | null; agemax: number | null }>
  const codes = new Set(rows.map(r => buildAgeCode(r.agemin, r.agemax)))
  return Array.from(codes).sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
}

/**
 * The event's own age category, if it has exactly one distinct agegroup code —
 * this is the category a team under that event is anchored to. Returns null when
 * the event has 0 or 2+ distinct codes (ambiguous — anchor rule doesn't apply).
 */
function getEventNativeAgeCode(db: ReturnType<typeof getLocalDb>, swimeventid: number): string | null {
  const rows = db.prepare(`SELECT DISTINCT agemin, agemax FROM agegroup WHERE swimeventid = ?`)
    .all(swimeventid) as Array<{ agemin: number | null; agemax: number | null }>
  const codes = new Set(rows.map(r => buildAgeCode(r.agemin, r.agemax)))
  return codes.size === 1 ? Array.from(codes)[0] : null
}

// isAgeCodeAllowedOnTeam / wouldMissNativeAnchor / requiredNativeCount are shared with
// RelayEntryPage.tsx via shared-ui/src/logic/relayRules.ts (imported above).
// meet-app counts members by their registration age group: an athlete up-categorized in
// team-app arrives with a shifted birthdate (#150), so meet-app can't tell them apart from a
// real member — team-app already enforced the real-category rule (#159) before export.

ipcMain.handle('db:get-clubs', () => {
  const db = getLocalDb()
  const rows = db.prepare(
    `SELECT c.clubid, c.name, c.code,
            (SELECT COUNT(*) FROM athlete a WHERE a.clubid = c.clubid) AS athlete_count,
            (SELECT COUNT(DISTINCT a.athleteid)
               FROM athlete a
               JOIN swimresult r ON r.athleteid = a.athleteid
               JOIN swimevent e ON e.swimeventid = r.swimeventid
               LEFT JOIN swimstyle ss ON ss.swimstyleid = e.swimstyleid
              WHERE a.clubid = c.clubid AND COALESCE(ss.relaycount, 1) <= 1) AS registered_athlete_count
     FROM club c ORDER BY c.name, c.code`
  ).all() as Array<{ clubid: number; name: string | null; code: string | null; athlete_count: number; registered_athlete_count: number }>
  return rows.map(r => ({
    id: r.clubid,
    name: r.name || r.code || String(r.clubid),
    athlete_count: Number(r.athlete_count),
    // Athletes with at least one individual entry — drives the
    // "N athlètes inscrits" toolbar badge on the individual entry page.
    registered_athlete_count: Number(r.registered_athlete_count),
  }))
})

ipcMain.handle('db:get-relay-page-data', (_event, clubId?: number) => {
  const db = getLocalDb()
  const meetValues = getMeetValues()
  const closureDate = parseDeadline(meetValues['DEADLINE'])
  const isClosed = closureDate ? new Date() > new Date(closureDate + 'T23:59:59') : false

  // 1. Get all relay events (relaycount > 1) with their swim styles
  const relayEvents = db.prepare(`
    SELECT e.swimeventid, e.eventnumber, e.gender AS eventgender, e.swimstyleid,
           ss.distance, ss.relaycount, ss.name AS stylename
    FROM swimevent e
    JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE ss.relaycount > 1
      AND (e.internalevent IS NULL OR e.internalevent = 'F')
    ORDER BY e.eventnumber
  `).all() as Array<{
    swimeventid: number; eventnumber: number; eventgender: number; swimstyleid: number
    distance: number | null; relaycount: number; stylename: string | null
  }>

  if (relayEvents.length === 0) {
    return {
      ageCategories: [],
      teamsByEvent: {},
      eligibleAthletes: {},
      closureDate,
      isClosed,
    }
  }

  // 2. Get all age groups for these relay events
  const eventIds = relayEvents.map(e => e.swimeventid)
  const placeholders = eventIds.map(() => '?').join(',')
  const ageGroups = db.prepare(`
    SELECT agegroupid, swimeventid, name, agemin, agemax, gender, sortcode
    FROM agegroup
    WHERE swimeventid IN (${placeholders})
    ORDER BY swimeventid, sortcode
  `).all(...eventIds) as Array<{
    agegroupid: number; swimeventid: number; name: string | null
    agemin: number | null; agemax: number | null; gender: number | null; sortcode: number | null
  }>

  // 3. Build age categories and event groups
  // Group age groups by their age range to form categories
  const ageCategoryMap = new Map<string, {
    ageCode: string; ageMin: number; ageMax: number | null
    events: Array<{
      eventId: number; eventName: string; eventNameEn: string; swimstyleId: number
      relaycount: number; gender: 'M' | 'F' | 'X'; eventNumber: number
      agegroupid: number
    }>
  }>()

  for (const ag of ageGroups) {
    const ev = relayEvents.find(e => e.swimeventid === ag.swimeventid)
    if (!ev) continue

    const ageCode = buildAgeCode(ag.agemin, ag.agemax)
    if (!ageCategoryMap.has(ageCode)) {
      ageCategoryMap.set(ageCode, {
        ageCode,
        ageMin: ag.agemin ?? 0,
        ageMax: (ag.agemax == null || ag.agemax < 0 || ag.agemax >= 99) ? null : ag.agemax,
        events: [],
      })
    }

    const category = ageCategoryMap.get(ageCode)!
    // Avoid duplicates (same event in same category)
    if (!category.events.some(e => e.eventId === ev.swimeventid)) {
      const frName = ev.stylename || `${ev.distance}m Relay`
      category.events.push({
        eventId: ev.swimeventid,
        eventName: frName,
        eventNameEn: swimstyleNameEn(ev.swimstyleid, frName),
        swimstyleId: ev.swimstyleid,
        relaycount: ev.relaycount,
        gender: decodeRelayGender(ev.eventgender),
        eventNumber: ev.eventnumber ?? 0,
        agegroupid: ag.agegroupid,
      })
    }
  }

  // Sort age categories by ageMin ascending
  const ageCategories = Array.from(ageCategoryMap.values())
    .sort((a, b) => a.ageMin - b.ageMin)
    .map(cat => ({
      ageCode: cat.ageCode,
      ageMin: cat.ageMin,
      ageMax: cat.ageMax,
      events: cat.events
        .sort((a, b) => a.eventNumber - b.eventNumber)
        .map(e => ({
          eventId: e.eventId,
          eventName: e.eventName,
          eventNameEn: e.eventNameEn,
          swimstyleId: e.swimstyleId,
          relaycount: e.relaycount,
          gender: e.gender,
          eventNumber: e.eventNumber,
        })),
    }))

  // Age category codes, youngest → oldest (already sorted by ageMin above) — used to
  // check the "at most 2 adjacent age categories" relay team composition rule
  const relayAgeCategoryOrder = ageCategories.map(cat => cat.ageCode)

  // 4. Load existing relay teams
  const teamsByEvent: Record<string, Array<{
    id: number; teamNumber: string; teamName: string | null
    ageGroup?: string
    members: Array<{ position: number; athleteId: number | null; athleteName: string | null; beachNumber?: string }>
    clubId?: number; clubName?: string; hc?: boolean; entryTimeMs?: number | null
  }>> = {}

  // Build a lookup for agegroupid -> ageCode
  const agegroupToAgeCode = new Map<number, string>()
  for (const ag of ageGroups) {
    agegroupToAgeCode.set(ag.agegroupid, buildAgeCode(ag.agemin, ag.agemax))
  }

  // Query relays
  let relayQuery = `
    SELECT r.relayid, r.clubid, r.swimeventid, r.agegroupid, r.teamnumber, r.name, r.resultstatus, r.entrytime
    FROM relay r
    WHERE r.swimeventid IN (${placeholders})
  `
  const relayParams: unknown[] = [...eventIds]
  if (clubId != null) {
    relayQuery += ` AND r.clubid = ?`
    relayParams.push(clubId)
  }
  relayQuery += ` ORDER BY r.swimeventid, r.teamnumber`

  const relays = db.prepare(relayQuery).all(...relayParams) as Array<{
    relayid: number; clubid: number; swimeventid: number
    agegroupid: number | null; teamnumber: number | null; name: string | null; resultstatus: number | null
    entrytime: number | null
  }>

  // Load all relay positions for these relays
  const relayIds = relays.map(r => r.relayid)
  let positions: Array<{ relayid: number; relaynumber: number; athleteid: number; firstname: string | null; lastname: string | null; beachnumber: string | null }> = []
  if (relayIds.length > 0) {
    const rph = relayIds.map(() => '?').join(',')
    positions = db.prepare(`
      SELECT rp.relayid, rp.relaynumber, rp.athleteid, a.firstname, a.lastname, a.nameprefix AS beachnumber
      FROM relayposition rp
      LEFT JOIN athlete a ON rp.athleteid = a.athleteid
      WHERE rp.relayid IN (${rph})
      ORDER BY rp.relayid, rp.relaynumber
    `).all(...relayIds) as typeof positions
  }

  // Group positions by relayid
  const positionsByRelay = new Map<number, typeof positions>()
  for (const p of positions) {
    if (!positionsByRelay.has(p.relayid)) positionsByRelay.set(p.relayid, [])
    positionsByRelay.get(p.relayid)!.push(p)
  }

  // Build club names lookup for admin all-clubs view
  const clubNamesMap = new Map<number, string>()
  if (clubId == null) {
    const clubIds = [...new Set(relays.map(r => r.clubid).filter(Boolean))]
    if (clubIds.length > 0) {
      const cph = clubIds.map(() => '?').join(',')
      const clubs = db.prepare(`SELECT clubid, name, code FROM club WHERE clubid IN (${cph})`).all(...clubIds) as Array<{ clubid: number; name: string | null; code: string | null }>
      for (const c of clubs) {
        clubNamesMap.set(c.clubid, c.name || c.code || String(c.clubid))
      }
    }
  }

  // Build teamsByEvent
  // First, compute each athlete's registered age group from their individual entries
  const athleteAgeGroupMap = new Map<number, string>() // athleteId → age code
  {
    // Get the dominant age group per athlete (from their individual swimresult registrations)
    const regRows = db.prepare(`
      SELECT sr.athleteid, ag.agemin, ag.agemax, COUNT(*) as cnt
      FROM swimresult sr
      JOIN agegroup ag ON sr.agegroupid = ag.agegroupid
      JOIN swimevent e ON sr.swimeventid = e.swimeventid
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE ss.relaycount = 1
      GROUP BY sr.athleteid, ag.agemin, ag.agemax
      ORDER BY sr.athleteid, cnt DESC
    `).all() as Array<{ athleteid: number; agemin: number | null; agemax: number | null; cnt: number }>

    // For each athlete, take their most common age group registration
    const seen = new Set<number>()
    for (const row of regRows) {
      if (seen.has(row.athleteid)) continue // already picked most common (ORDER BY cnt DESC)
      seen.add(row.athleteid)
      athleteAgeGroupMap.set(row.athleteid, buildAgeCode(row.agemin, row.agemax))
    }
  }

  for (const r of relays) {
    const ageCode = r.agegroupid ? (agegroupToAgeCode.get(r.agegroupid) ?? 'Open') : 'Open'
    const key = `${r.swimeventid}-${ageCode}`
    if (!teamsByEvent[key]) teamsByEvent[key] = []

    // Find relaycount for this event
    const ev = relayEvents.find(e => e.swimeventid === r.swimeventid)
    const relaycount = ev?.relaycount ?? 4

    // Build members list (fill empty positions)
    const relayPositions = positionsByRelay.get(r.relayid) ?? []
    const members: Array<{ position: number; athleteId: number | null; athleteName: string | null; beachNumber?: string }> = []
    for (let pos = 1; pos <= relaycount; pos++) {
      const rp = relayPositions.find(p => p.relaynumber === pos)
      if (rp) {
        members.push({
          position: pos,
          athleteId: rp.athleteid,
          athleteName: rp.lastname || rp.firstname ? `${rp.lastname ?? ''}, ${rp.firstname ?? ''}` : null,
          beachNumber: rp.beachnumber || undefined,
        })
      } else {
        members.push({ position: pos, athleteId: null, athleteName: null })
      }
    }

    // Compute team age group (informational only — no longer shown in the UI,
    // which now just relies on the event's own category): the oldest category
    // present among members' individual registrations.
    const memberAgeCodes: string[] = []
    for (const m of members) {
      if (m.athleteId) {
        const ac = athleteAgeGroupMap.get(m.athleteId)
        if (ac) memberAgeCodes.push(ac)
      }
    }
    let computedAgeGroup = ageCode // fallback to event agegroup
    if (memberAgeCodes.length > 0) {
      computedAgeGroup = memberAgeCodes[0]
      let bestIdx = relayAgeCategoryOrder.indexOf(computedAgeGroup)
      for (const ac of memberAgeCodes.slice(1)) {
        const idx = relayAgeCategoryOrder.indexOf(ac)
        if (idx > bestIdx) { bestIdx = idx; computedAgeGroup = ac }
      }
    }

    teamsByEvent[key].push({
      id: r.relayid,
      teamNumber: teamNumberToLetter(r.teamnumber ?? 1),
      teamName: r.name ?? null,
      ageGroup: computedAgeGroup,
      members,
      clubId: r.clubid,
      clubName: clubNamesMap.get(r.clubid) ?? undefined,
      hc: r.resultstatus === 4,
      entryTimeMs: r.entrytime || null,
    })
  }

  // 5. Compute eligible athletes per event/ageCode
  type EligibleEntry = { id: number; name: string; beachNumber?: string; gender: 'M' | 'F'; ageGroup?: string; realAgeGroup?: string }
  const eligibleAthletes: Record<string, EligibleEntry[]> = {}

  // Get all athletes (filtered by club if specified)
  let athleteQuery = `SELECT athleteid, clubid, firstname, lastname, gender, birthdate, externalid, nameprefix FROM athlete`
  const athleteParams: unknown[] = []
  if (clubId != null) {
    athleteQuery += ` WHERE clubid = ?`
    athleteParams.push(clubId)
  }
  athleteQuery += ` ORDER BY lastname, firstname`

  const athletes = db.prepare(athleteQuery).all(...athleteParams) as Array<{
    athleteid: number; clubid: number | null; firstname: string | null; lastname: string | null
    gender: number | null; birthdate: string | number | null; externalid: string | number | null
    nameprefix: string | null
  }>

  // Up-categorized athletes (team-app wrote a shifted birthdate, #150): their real
  // category comes from the real birthdate, so the relay dropdown can flag them (↑).
  const shiftedBirthdates = readShiftedBirthdates(db)
  const realAgeGroupOf = new Map<number, string>()
  for (const ath of athletes) {
    const realBd = realBirthdateOf(shiftedBirthdates, ath.externalid, ath.birthdate)
    if (!realBd) continue
    const realAge = athleteMatchingAge(db, realBd)
    if (realAge == null) continue
    // The meet may have no relay category for the real age (e.g. a 13-14 athlete
    // up-categorized into 15-18 at a meet whose relays are 15-18 / 19+): fall back
    // to the standard bands. An unknown code is harmless to the relay rules.
    const realCat = ageCategories.find(c => realAge >= c.ageMin && (c.ageMax == null || realAge <= c.ageMax))
    realAgeGroupOf.set(ath.athleteid, realCat?.ageCode ??
      (realAge <= 10 ? '0-10' : realAge <= 12 ? '11-12' : realAge <= 14 ? '13-14' : realAge <= 18 ? '15-18' : '19+'))
  }

  for (const cat of ageCategories) {
    for (const ev of cat.events) {
      const key = `${ev.eventId}-${cat.ageCode}`
      if (eligibleAthletes[key]) continue // already computed

      const eligible: EligibleEntry[] = []
      for (const ath of athletes) {
        // Gender filter only — age group is determined by team composition, not pre-filtered
        const athGender: 'M' | 'F' = ath.gender === 1 ? 'M' : 'F'
        if (ev.gender !== 'X' && athGender !== ev.gender) continue

        const regGroup = athleteAgeGroupMap.get(ath.athleteid) ?? undefined
        const realGroup = realAgeGroupOf.get(ath.athleteid)
        eligible.push({
          id: ath.athleteid,
          name: `${ath.lastname ?? ''}, ${ath.firstname ?? ''}`,
          ...(ath.nameprefix ? { beachNumber: ath.nameprefix } : {}),
          gender: athGender,
          ageGroup: regGroup,
          ...(regGroup && realGroup && realGroup !== regGroup ? { realAgeGroup: realGroup } : {}),
        })
      }

      eligibleAthletes[key] = eligible
    }
  }

  const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined

  return {
    ageCategories,
    teamsByEvent,
    eligibleAthletes,
    closureDate,
    isClosed,
    meetType: (meetTypeRow?.data ?? 'POOL').toUpperCase() === 'BEACH' ? 'BEACH' : 'POOL',
  }
})

ipcMain.handle('db:create-relay-team', (_event, eventId: number, ageCode: string, clubId?: number) => {
  const db = getLocalDb()

  // Meet-app is admin/organizer context — no closure enforcement
  // (Closure is only enforced for coach role; meet-app desktop user is always admin)

  // Find the age group id for the given event and ageCode
  const ageGroups = db.prepare(
    `SELECT agegroupid, agemin, agemax FROM agegroup WHERE swimeventid = ? ORDER BY sortcode`
  ).all(eventId) as Array<{ agegroupid: number; agemin: number | null; agemax: number | null }>

  let agegroupId: number | null = null
  for (const ag of ageGroups) {
    const code = buildAgeCode(ag.agemin, ag.agemax)
    if (code === ageCode) {
      agegroupId = ag.agegroupid
      break
    }
  }
  if (!agegroupId && ageGroups.length > 0) {
    agegroupId = ageGroups[0].agegroupid
  }

  // Determine next team number for this event + agegroup + club
  let teamQuery = `SELECT COALESCE(MAX(teamnumber), 0) AS maxnum FROM relay WHERE swimeventid = ?`
  const teamParams: unknown[] = [eventId]
  if (agegroupId) {
    teamQuery += ` AND agegroupid = ?`
    teamParams.push(agegroupId)
  }
  if (clubId != null) {
    teamQuery += ` AND clubid = ?`
    teamParams.push(clubId)
  }
  const maxRow = db.prepare(teamQuery).get(...teamParams) as { maxnum: number }
  const teamNumber = (maxRow?.maxnum ?? 0) + 1

  if (teamNumber > 26) {
    throw new Error('Maximum of 26 teams per event/category/club')
  }

  const relayId = nextId('relay', 'relayid')
  db.prepare(
    `INSERT INTO relay (relayid, clubid, swimeventid, agegroupid, teamnumber) VALUES (?, ?, ?, ?, ?)`
  ).run(relayId, clubId ?? null, eventId, agegroupId, teamNumber)

  return { teamId: relayId, teamNumber: teamNumberToLetter(teamNumber) }
})

ipcMain.handle('db:delete-relay-team', (_event, teamId: number) => {
  const db = getLocalDb()

  // Delete relay positions first (CASCADE should handle it, but be explicit)
  db.prepare(`DELETE FROM relayposition WHERE relayid = ?`).run(teamId)
  // Delete the relay team itself
  db.prepare(`DELETE FROM relay WHERE relayid = ?`).run(teamId)

  return { ok: true }
})

ipcMain.handle('db:set-relay-team-member', (_event, teamId: number, position: number, athleteId: number | null) => {
  const db = getLocalDb()

  // Validate position
  const relay = db.prepare(
    `SELECT r.relayid, r.swimeventid, r.agegroupid, r.clubid, r.resultstatus
     FROM relay r WHERE r.relayid = ?`
  ).get(teamId) as { relayid: number; swimeventid: number; agegroupid: number | null; clubid: number | null; resultstatus: number | null } | undefined
  if (!relay) throw new Error('Relay team not found')
  // HC (hors concours / exhibition) teams bypass composition rules the same way SERC does —
  // an HC team is frequently an ad-hoc pickup team that couldn't validly compose otherwise.
  const isHC = relay.resultstatus === 4

  // Get relaycount for position validation
  const eventStyle = db.prepare(`
    SELECT ss.relaycount FROM swimevent e
    JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
    WHERE e.swimeventid = ?
  `).get(relay.swimeventid) as { relaycount: number } | undefined
  const relaycount = eventStyle?.relaycount ?? 4

  if (position < 1 || position > relaycount) {
    throw new Error(`Invalid position: must be between 1 and ${relaycount}`)
  }

  // Remove existing position entry
  db.prepare(
    `DELETE FROM relayposition WHERE relayid = ? AND relaynumber = ?`
  ).run(teamId, position)

  // Insert new member if provided
  if (athleteId != null) {
    // Uniqueness check: athlete cannot be on another team for the same event + agegroup + club
    const existingAssignment = db.prepare(`
      SELECT r.relayid, r.teamnumber
      FROM relay r
      JOIN relayposition rp ON r.relayid = rp.relayid
      WHERE r.swimeventid = ? AND r.agegroupid = ? AND r.clubid = ?
        AND rp.athleteid = ? AND r.relayid != ?
    `).get(relay.swimeventid, relay.agegroupid, relay.clubid, athleteId, teamId) as { relayid: number; teamnumber: number } | undefined

    if (existingAssignment) {
      const teamLetter = teamNumberToLetter(existingAssignment.teamnumber ?? 1)
      throw new Error(`Athlete is already assigned to Team ${teamLetter} for this event`)
    }

    // Intra-team uniqueness: athlete cannot already be in another position on the same team
    const sameTeamDup = db.prepare(`
      SELECT relaynumber FROM relayposition
      WHERE relayid = ? AND athleteid = ? AND relaynumber != ?
    `).get(teamId, athleteId, position) as { relaynumber: number } | undefined

    if (sameTeamDup) {
      throw new Error(`Athlete is already assigned to position ${sameTeamDup.relaynumber} on this team`)
    }

    // Gender balance validation for mixed (X) events:
    // Exactly N/2 men and N/2 women required (e.g., 2M+2F for 4-person relay)
    // SERC events (swimstyle 530) have NO gender/age restrictions
    const eventInfo = db.prepare(`
      SELECT e.gender AS "eventGender", ss.relaycount, e.swimstyleid
      FROM swimevent e
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE e.swimeventid = ?
    `).get(relay.swimeventid) as { eventGender: number | null; relaycount: number; swimstyleid: number | null } | undefined

    const isSERC = eventInfo?.swimstyleid === 530
    const eventGenderVal = eventInfo?.eventGender ?? 0
    // gender 1=M, 2=F; anything else (0 or 3) is mixed (X) — don't assume mixed is
    // always encoded as 3, some data (Splash-native imports, see api.py's MDB fixup) uses 0
    if (!isSERC && !isHC && eventGenderVal !== 1 && eventGenderVal !== 2) {
      const rc = eventInfo?.relaycount ?? 4
      const maxPerGender = Math.floor(rc / 2)

      // Get athlete's gender
      const athlete = db.prepare(`SELECT gender FROM athlete WHERE athleteid = ?`).get(athleteId) as { gender: number | null } | undefined
      const athleteGender = athlete?.gender // 1=M, 2=F

      // Count current genders on this team (excluding current position)
      const currentMembers = db.prepare(`
        SELECT a.gender FROM relayposition rp
        JOIN athlete a ON rp.athleteid = a.athleteid
        WHERE rp.relayid = ? AND rp.relaynumber != ?
      `).all(teamId, position) as Array<{ gender: number | null }>

      let mCount = 0
      let fCount = 0
      for (const cm of currentMembers) {
        if (cm.gender === 1) mCount++
        else if (cm.gender === 2) fCount++
      }

      if (athleteGender === 1 && mCount >= maxPerGender) {
        throw new Error(`Cannot add another man: mixed relay requires exactly ${maxPerGender} men and ${maxPerGender} women`)
      }
      if (athleteGender === 2 && fCount >= maxPerGender) {
        throw new Error(`Cannot add another woman: mixed relay requires exactly ${maxPerGender} men and ${maxPerGender} women`)
      }
    }

    // Age group composition validation: a team is anchored to the event's own
    // age category — members must be from that exact category, or the single
    // adjacent-younger one (swim-up), and at least 1 member must match the exact
    // category. SERC events and HC teams skip this check.
    if (!isSERC && !isHC) {
    const nativeCode = getEventNativeAgeCode(db, relay.swimeventid)

    // Get the new athlete's dominant registration age group (from individual entries)
    const newAthleteAgRow = db.prepare(`
      SELECT ag.agemin, ag.agemax, COUNT(*) as cnt
      FROM swimresult sr
      JOIN agegroup ag ON sr.agegroupid = ag.agegroupid
      JOIN swimevent e ON sr.swimeventid = e.swimeventid
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      WHERE sr.athleteid = ? AND ss.relaycount = 1
      GROUP BY ag.agemin, ag.agemax
      ORDER BY cnt DESC
      LIMIT 1
    `).get(athleteId) as { agemin: number | null; agemax: number | null } | undefined

    if (nativeCode && newAthleteAgRow) {
      const newAthleteAgeCode = buildAgeCode(newAthleteAgRow.agemin, newAthleteAgRow.agemax)
      const order = getRelayAgeCategoryOrder(db)

      if (!isAgeCodeAllowedOnTeam(newAthleteAgeCode, nativeCode, order)) {
        throw new Error(
          `Cannot assign: must be from the event's own age category (${nativeCode}) or the next-younger category`
        )
      }

      // Get age groups of other assigned team members (excluding current position)
      const otherMembers = db.prepare(`
        SELECT rp.athleteid FROM relayposition rp
        WHERE rp.relayid = ? AND rp.relaynumber != ? AND rp.athleteid IS NOT NULL
      `).all(teamId, position) as Array<{ athleteid: number }>

      const memberAgeCodes: string[] = []
      for (const om of otherMembers) {
        const agRow = db.prepare(`
          SELECT ag.agemin, ag.agemax, COUNT(*) as cnt
          FROM swimresult sr
          JOIN agegroup ag ON sr.agegroupid = ag.agegroupid
          JOIN swimevent e ON sr.swimeventid = e.swimeventid
          JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
          WHERE sr.athleteid = ? AND ss.relaycount = 1
          GROUP BY ag.agemin, ag.agemax
          ORDER BY cnt DESC
          LIMIT 1
        `).get(om.athleteid) as { agemin: number | null; agemax: number | null } | undefined
        if (agRow) {
          memberAgeCodes.push(buildAgeCode(agRow.agemin, agRow.agemax))
        }
      }

      const remainingAfterThis = relaycount - otherMembers.length - 1
      if (wouldMissNativeAnchor(memberAgeCodes, newAthleteAgeCode, nativeCode, remainingAfterThis, relaycount)) {
        throw new Error(
          `Cannot assign: this team must include at least ${requiredNativeCount(relaycount)} members from the event's own age category (${nativeCode})`
        )
      }
    }
    } // end if (!isSERC && !isHC)

    db.prepare(
      `INSERT INTO relayposition (relayid, relaynumber, athleteid) VALUES (?, ?, ?)`
    ).run(teamId, position, athleteId)

    // Assign a beach number immediately for beach meets, instead of waiting on the next heat generation
    const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    if ((meetTypeRow?.data || 'POOL').toUpperCase() === 'BEACH') {
      assignLateBeachNumber(db, athleteId)
    }
  }

  return { ok: true }
})

ipcMain.handle('db:set-relay-team-name', (_event, teamId: number, name: string | null) => {
  const db = getLocalDb()

  // Update the relay team name
  db.prepare(`UPDATE relay SET name = ? WHERE relayid = ?`).run(name, teamId)

  return { ok: true }
})

ipcMain.handle('db:set-relay-team-hc', (_event, teamId: number, isHC: boolean) => {
  const db = getLocalDb()

  // Hors concours / exhibition — result kept but excluded from points/standings and from
  // composition rules (mirrors resultstatus=4 on the individual swimresult path).
  db.prepare(`UPDATE relay SET resultstatus = ? WHERE relayid = ?`).run(isHC ? 4 : null, teamId)

  return { ok: true }
})

ipcMain.handle('db:set-relay-team-entry-time', (_event, teamId: number, entryTimeMs: number | null) => {
  const db = getLocalDb()

  // Pool relay seed time (ms, null = NT). generateHeats seeds relays by relay.entrytime.
  const ms = entryTimeMs != null && entryTimeMs > 0 ? Math.round(entryTimeMs) : null
  db.prepare(`UPDATE relay SET entrytime = ? WHERE relayid = ?`).run(ms, teamId)

  return { ok: true }
})

ipcMain.handle('db:reorder-events', (_event, updates: Array<{ eventId: number; sessionId: number; sortcode: number }>) =>
  reorderEvents(updates).then(() => ({ ok: true }))
)

ipcMain.handle('db:renumber-events', (_event, updates: Array<{ eventId: number; eventnumber: number }>) =>
  renumberEvents(updates).then(() => ({ ok: true }))
)

ipcMain.handle('db:generate-heats', async (_event, eventId?: number, sessionId?: number) => {
  try {
    const result = await generateHeats(eventId, sessionId)
    // Push start lists to team-app for live spectator view
    _pushStartListsAfterGeneration(eventId, sessionId)
    return { ok: true, ...result }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:validate-event', async (_event, eventId: number) => {
  try {
    await validateEvent(eventId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:invalidate-event', async (_event, eventId: number) => {
  try {
    await invalidateEvent(eventId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:validate-heat', async (_event, heatId: number) => {
  try {
    await validateHeat(heatId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:invalidate-heat', async (_event, heatId: number) => {
  try {
    await invalidateHeat(heatId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:validate-session', async (_event, sessionId: number) => {
  try {
    await validateSession(sessionId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:invalidate-session', async (_event, sessionId: number) => {
  try {
    await invalidateSession(sessionId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:remove-from-heat', async (_event, swimresultId: number) => {
  await removeFromHeat(swimresultId)
  return { ok: true }
})

ipcMain.handle('db:assign-to-heat-lane', async (_event, swimresultId: number, heatId: number, lane: number) => {
  await assignToHeatLane(swimresultId, heatId, lane)
  return { ok: true }
})

ipcMain.handle('db:swap-lanes', async (_event, resultIdA: number, heatIdA: number, laneA: number, resultIdB: number, heatIdB: number, laneB: number) => {
  await swapLanes(resultIdA, heatIdA, laneA, resultIdB, heatIdB, laneB)
  return { ok: true }
})

ipcMain.handle('db:remove-relay-from-heat', async (_event, relayId: number) => {
  await removeRelayFromHeat(relayId)
  return { ok: true }
})

ipcMain.handle('db:assign-relay-to-heat-lane', async (_event, relayId: number, heatId: number, lane: number) => {
  await assignRelayToHeatLane(relayId, heatId, lane)
  return { ok: true }
})

ipcMain.handle('db:swap-relay-lanes', async (_event, relayIdA: number, heatIdA: number, laneA: number, relayIdB: number, heatIdB: number, laneB: number) => {
  await swapRelayLanes(relayIdA, heatIdA, laneA, relayIdB, heatIdB, laneB)
  return { ok: true }
})

ipcMain.handle('db:add-late-entry', async (_event, athleteId: number, eventId: number, heatId: number, lane: number, entryTime: number | null) => {
  // Refusals (no admissible age category, validated heat…) go back to the page as a message, not a console error
  try {
    const id = await addLateEntry(athleteId, eventId, heatId, lane, entryTime)
    return { ok: true, swimresultId: id }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('db:available-athletes-for-event', async (_event, eventId: number) => {
  return getAvailableAthletesForEvent(eventId)
})

ipcMain.handle('db:available-relay-teams-for-event', async (_event, eventId: number) => {
  return getAvailableRelayTeamsForEvent(eventId)
})

ipcMain.handle('db:save-athlete', (_event, athlete: Parameters<typeof saveAthlete>[0]) =>
  saveAthlete(athlete).then(({ id }) => ({ ok: true, id }))
)

ipcMain.handle('db:set-athlete-club', (_event, athleteId: number, clubId: number) => {
  setAthleteClub(athleteId, clubId)
})

ipcMain.handle('db:delete-athlete', (_event, athleteId: number) => {
  deleteAthlete(athleteId)
  return { ok: true }
})

// ── Finals IPC ────────────────────────────────────────────────────────────────

ipcMain.handle('db:get-final-events', () => getFinalEvents())

ipcMain.handle('db:get-final-candidates', (_event, finalEventId: number) =>
  getFinalCandidates(finalEventId)
)

ipcMain.handle('db:set-qualification', (_event, finalEventId: number, athleteId: number, qualCode: string | null, noAdvance: boolean) => {
  setQualification(finalEventId, athleteId, qualCode, noAdvance)
  return { ok: true }
})

// The optional ageGroupId (the age group's id on the prelim) limits the action to one age group;
// omitted (undefined) = every age group of the event.
ipcMain.handle('db:auto-qualify', (_event, finalEventId: number, ageGroupId?: number | null) => {
  const result = autoQualify(finalEventId, undefined, ageGroupId)
  return { ok: true, ...result }
})

ipcMain.handle('db:clear-final-seeding', (_event, finalEventId: number, ageGroupId?: number | null) => {
  clearFinalSeeding(finalEventId, undefined, ageGroupId)
  return { ok: true }
})

ipcMain.handle('db:seed-finals', (_event, finalEventId: number, ageGroupId?: number | null) => {
  return seedFinals(finalEventId, undefined, ageGroupId)
})

// Masters swims of the prelims → their Masters finals (mastersTransfer.ts). dryRun = the plan only.
ipcMain.handle('db:transfer-masters', (_event, dryRun: boolean) => {
  return transferMastersToFinals({ dryRun: dryRun !== false })
})

ipcMain.handle('db:flush-meet', async () => {
  try {
    await flushMeet()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

// ── Scans belong to a meet ────────────────────────────────────────────────────

/**
 * The scan database (timing_scans.sqlite) is a separate file from the meet database and its
 * scans point at that meet's event ids. After a meet is replaced (SMB restore, new meet) the old
 * scans would sit in the queue and could be accepted into the NEW meet's entries (same ids, other
 * swimmers). So they are cleared, after asking when there is anything to lose.
 * Returns how many scans were deleted.
 */
async function flushScansForReplacedMeet(win: BrowserWindow | null): Promise<number> {
  let summary: Record<ScanStatus, number>
  try { summary = getScanSummary() } catch { return 0 }
  const total = summary.unprocessed + summary.recognized + summary.validated + summary.error
  if (total === 0) return 0

  const pending = summary.unprocessed + summary.recognized
  const box = await dialog.showMessageBox(win ?? BrowserWindow.getFocusedWindow()!, {
    type: 'warning',
    buttons: ['Supprimer les fiches', 'Garder les fiches'],
    defaultId: 0,
    cancelId: 1,
    title: 'Fiches scannées',
    message: `${total} fiche(s) scannée(s) appartiennent à l'ancienne compétition.`,
    detail:
      (pending > 0 ? `${pending} n'ont pas encore été validées. ` : 'Toutes ont été validées. ') +
      "Si vous les gardez, elles pourraient être acceptées dans les épreuves de la nouvelle compétition (mauvais nageurs). " +
      'Supprimer les fiches ?',
  })
  refocusAfterDialog(win)
  if (box.response !== 0) return 0
  const deleted = clearAllScans()
  resetGeminiAttempted()
  return deleted
}

// ── Scan archive (File menu) ──────────────────────────────────────────────────
// "Sauvegarder / Charger les fiches scannées": keep a finished meet's scanned sheets in a
// `.scans` file next to its `.smb`, and bring them back later to browse (Traitement tab).

function currentMeetName(): string {
  try { return (getMeetInfo().name ?? '').trim() } catch { return '' }
}

function currentMeetType(): string {
  try {
    const row = getLocalDb().prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    return (row?.data || '').toUpperCase()
  } catch { return '' }
}

async function scanArchiveBox(win: BrowserWindow | null, options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  const parent = win ?? BrowserWindow.getFocusedWindow()
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  refocusAfterDialog(win)
  return result
}

async function saveScansToFile(win: BrowserWindow | null): Promise<void> {
  let summary: Record<ScanStatus, number>
  try { summary = getScanSummary() } catch { summary = { unprocessed: 0, recognized: 0, validated: 0, error: 0 } }
  if (summary.unprocessed + summary.recognized + summary.validated + summary.error === 0) {
    await scanArchiveBox(win, { type: 'info', buttons: ['OK'], title: 'Fiches scannées', message: 'Aucune fiche scannée à sauvegarder.' })
    return
  }
  const meetName = currentMeetName()
  const parent = win ?? BrowserWindow.getFocusedWindow()
  const options: Electron.SaveDialogOptions = {
    title: 'Sauvegarder les fiches scannées',
    filters: [{ name: 'Fiches scannées', extensions: ['scans'] }],
    defaultPath: archiveFileName(meetName),
  }
  const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
  refocusAfterDialog(win)
  if (picked.canceled || !picked.filePath) return
  try {
    const info = saveScansArchive(picked.filePath, { meetName, meetType: currentMeetType() })
    await scanArchiveBox(win, {
      type: 'info', buttons: ['OK'], title: 'Fiches scannées',
      message: `${info.total} fiche(s) sauvegardée(s).`,
      detail: `${info.validated} validée(s), ${info.pending} non validée(s).\n${picked.filePath}`,
    })
  } catch (e) {
    dialog.showErrorBox('Sauvegarde des fiches', e instanceof Error ? e.message : String(e))
    refocusAfterDialog(win)
  }
}

async function loadScansFromFile(win: BrowserWindow | null): Promise<void> {
  const parent = win ?? BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    title: 'Charger des fiches scannées',
    filters: [{ name: 'Fiches scannées', extensions: ['scans'] }],
    properties: ['openFile'],
  }
  const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
  refocusAfterDialog(win)
  if (picked.canceled || picked.filePaths.length === 0) return
  const filePath = picked.filePaths[0]

  try {
    const info = readScansArchiveInfo(filePath)
    let current = 0
    try {
      const s = getScanSummary()
      current = s.unprocessed + s.recognized + s.validated + s.error
    } catch { /* no scan database yet */ }

    const meetNow = currentMeetName()
    const otherMeet = !!info.meetName && !!meetNow && info.meetName.toLowerCase() !== meetNow.toLowerCase()
    const when = info.savedAt ? new Date(info.savedAt).toLocaleString('fr-CA') : ''
    const details: string[] = [
      `${info.validated} validée(s), ${info.pending} non validée(s).`,
      current > 0 ? `Les ${current} fiche(s) actuellement dans l'application seront REMPLACÉES (sauvegardez-les d'abord si besoin).` : '',
      otherMeet
        ? `⚠ Ces fiches viennent de « ${info.meetName} », mais la compétition ouverte est « ${meetNow} ». ` +
          "Pour les consulter, restaurez d'abord le .smb correspondant : valider une fiche ici l'enregistrerait dans la mauvaise compétition."
        : '',
      'Elles apparaîtront dans l\'onglet Traitement (filtre « Validés » ou « Tous »).',
    ].filter(Boolean)

    const box = await scanArchiveBox(win, {
      type: otherMeet ? 'warning' : 'question',
      buttons: ['Charger', 'Annuler'],
      defaultId: otherMeet ? 1 : 0,
      cancelId: 1,
      title: 'Charger des fiches scannées',
      message: `Charger ${info.total} fiche(s)${info.meetName ? ` de « ${info.meetName} »` : ''}${when ? ` (sauvegardées le ${when})` : ''} ?`,
      detail: details.join('\n\n'),
    })
    if (box.response !== 0) return

    const loaded = loadScansArchive(filePath)
    resetGeminiAttempted()
    await scanArchiveBox(win, { type: 'info', buttons: ['OK'], title: 'Fiches scannées', message: `${loaded} fiche(s) chargée(s).` })
  } catch (e) {
    dialog.showErrorBox(
      'Chargement des fiches',
      e instanceof InvalidScanArchiveError ? e.message : `Impossible de charger les fiches : ${e instanceof Error ? e.message : String(e)}`,
    )
    refocusAfterDialog(win)
  }
}

// ── File IPC ──────────────────────────────────────────────────────────────────

ipcMain.handle('file:open-lenex-dialog', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showOpenDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Ouvrir un fichier LENEX',
    filters: [{ name: 'LENEX', extensions: ['lxf'] }],
    properties: ['openFile'],
  })
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle('file:import-lenex', async (event, filePath: string, lang?: string) => {
  try {
    const db = getLocalDb()

    // Swimstyle ids must belong to the known 5xx (pool) / 6xx (beach) series —
    // checked BEFORE the wipe below so a refused file leaves the meet intact.
    // Mixed pool+beach is refused outright; out-of-range ids (stale/foreign
    // template) ask for confirmation.
    const fr = (lang || 'fr') !== 'en'
    const issues = checkLenexSwimstyles(filePath)
    if (issues.mixed) {
      return {
        ok: false,
        error: fr
          ? `Ce fichier mélange des épreuves piscine et plage (séries ${rangesLabel()}). Un meet doit être soit piscine, soit plage.`
          : `This file mixes pool and beach events (series ${rangesLabel()}). A meet must be either pool or beach.`,
      }
    }
    if (issues.outOfRange.length) {
      const win = BrowserWindow.fromWebContents(event.sender)
      const list = issues.outOfRange.map(s => `  • ${s.id} — ${s.name || '?'}`).join('\n')
      const opts: Electron.MessageBoxOptions = {
        type: 'warning', title: 'SauvetageMeet', noLink: true, defaultId: 1, cancelId: 1,
        message: fr
          ? `${issues.outOfRange.length} style(s) de nage hors des séries connues (${rangesLabel()}) :`
          : `${issues.outOfRange.length} swim style(s) outside the known series (${rangesLabel()}):`,
        detail: fr
          ? `${list}\n\nLe fichier provient probablement d'un ancien gabarit. Importer quand même ?`
          : `${list}\n\nThe file probably comes from an old template. Import anyway?`,
        buttons: fr ? ['Importer quand même', 'Annuler'] : ['Import anyway', 'Cancel'],
      }
      let response = 1
      try {
        response = (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response
      } finally {
        refocusAfterDialog(win)
      }
      if (response !== 0) {
        return { ok: false, error: fr ? 'Importation annulée.' : 'Import cancelled.' }
      }
    }

    // Wipe all meet data (clubs, athletes, and event structure)
    db.exec(`DELETE FROM relaysplit`)
    db.exec(`DELETE FROM relayposition`)
    db.exec(`DELETE FROM relay`)
    db.exec(`DELETE FROM split`)
    db.exec(`DELETE FROM swimresult`)
    db.exec(`DELETE FROM heat`)
    db.exec(`DELETE FROM agegroup`)
    db.exec(`DELETE FROM swimevent`)
    db.exec(`DELETE FROM swimsession`)
    db.exec(`DELETE FROM swimstyle`)
    db.exec(`DELETE FROM athlete`)
    db.exec(`DELETE FROM club`)
    db.exec(`DELETE FROM dsqitem`)
    clearMeetBsglobal(db)  // keeps Splash's own keys — a shared Splash DB is refused without them

    const summary = importLenex(filePath, db)
    summary.errors.push(...validateImportedEventNumbers(db))

    // Seed DSQ codes if the dsqitem table is empty after import
    const dsqCount = db.prepare(`SELECT COUNT(*) AS c FROM dsqitem`).get() as { c: number }
    if (dsqCount.c === 0) {
      const meetTypeRow = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
      const meetType = (meetTypeRow?.data || 'pool').toLowerCase()
      seedDsqCodes(db, meetType, lang || 'fr')
    }

    // Generate combined events & point scores definitions for imported meet
    regenerateCombinedEvents(db)
    regeneratePointScores(db)

    livePush.reload(db)
    const meetTypeRow2 = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    const detectedMeetType = (meetTypeRow2?.data || 'POOL').toUpperCase()
    event.sender.send('file:meet-type-changed', detectedMeetType)
    return { ok: true, summary, meetType: detectedMeetType }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('file:export-meet-lenex', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Exporter la structure du meet LENEX',
    filters: [{ name: 'LENEX', extensions: ['lxf'] }],
    defaultPath: 'meet.lxf',
  })
  if (result.canceled || !result.filePath) return { ok: false, canceled: true }
  try {
    const summary = exportMeetLenex(result.filePath, getLocalDb())
    return { ok: true, summary }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
})

ipcMain.handle('file:export-lenex-results', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Exporter les résultats LENEX',
    filters: [{ name: 'LENEX', extensions: ['lxf'] }],
    defaultPath: 'results.lxf',
  })
  if (result.canceled || !result.filePath) return { ok: false, canceled: true }
  try {
    const summary = exportLenexResults(result.filePath, getLocalDb())
    return { ok: true, summary }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

// ── PostgreSQL connection IPC ─────────────────────────────────────────────────

ipcMain.handle('pg:connect', async (_event, config: PgConnectionConfig) => {
  try {
    await connectToPg(config)
    return { ok: true, info: getConnectionInfo() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('pg:disconnect', () => {
  disconnectPg()
  return { ok: true, info: getConnectionInfo() }
})

ipcMain.handle('pg:status', () => {
  return getConnectionInfo()
})

// ── File IPC ──────────────────────────────────────────────────────────────────

ipcMain.handle('file:save-smb', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Sauvegarder la compétition',
    filters: [{ name: 'Splash Meet Backup', extensions: ['smb'] }],
    defaultPath: 'meet.smb',
  })
  if (result.canceled || !result.filePath) return { ok: false, canceled: true }
  try {
    const summary = saveSMB(result.filePath, getLocalDb())
    return { ok: true, ...summary }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('file:restore-smb', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showOpenDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Restaurer une compétition',
    filters: [{ name: 'Splash Meet Backup', extensions: ['smb'] }],
    properties: ['openFile'],
  })
  if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
  try {
    const summary = restoreSMB(result.filePaths[0], getLocalDb())
    // Regenerate combined events & point scores after restore
    regenerateCombinedEvents(getLocalDb())
    regeneratePointScores(getLocalDb())
    const warnings = validateImportedEventNumbers(getLocalDb())
    const scansCleared = await flushScansForReplacedMeet(win)
    return { ok: true, ...summary, warnings, scansCleared }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('file:new-meet', async (event, meetType?: string, lang?: string) => {
  try {
    const type = (meetType || 'pool').toLowerCase()
    const db = getLocalDb()

    // Wipe all meet data (clubs, athletes, and event structure)
    db.exec(`DELETE FROM relaysplit`)
    db.exec(`DELETE FROM relayposition`)
    db.exec(`DELETE FROM relay`)
    db.exec(`DELETE FROM split`)
    db.exec(`DELETE FROM swimresult`)
    db.exec(`DELETE FROM heat`)
    db.exec(`DELETE FROM agegroup`)
    db.exec(`DELETE FROM swimevent`)
    db.exec(`DELETE FROM swimsession`)
    db.exec(`DELETE FROM swimstyle`)
    db.exec(`DELETE FROM athlete`)
    db.exec(`DELETE FROM club`)
    db.exec(`DELETE FROM dsqitem`)
    clearMeetBsglobal(db)  // keeps Splash's own keys — a shared Splash DB is refused without them

    // Resolve template path based on meet type
    const templateFile = type === 'beach' ? 'template_beach.lxf' : 'template_pool.lxf'
    const templatePath = app.isPackaged
      ? join(process.resourcesPath, templateFile)
      : join(__dirname, '../../../../config', templateFile)

    // Import the template lenex file — this seeds the swimstyle catalog (each style is
    // declared via a stub EVENT, since Lenex has no standalone style catalog outside of
    // events) but we don't want the template's stub session/events in the new meet.
    const summary = importLenex(templatePath, db)
    db.exec(`DELETE FROM agegroup`)
    db.exec(`DELETE FROM swimevent`)
    db.exec(`DELETE FROM swimsession`)
    summary.sessions = 0
    summary.events = 0
    summary.ageGroups = 0
    // The template's own <AGEDATE> is a stale year: a new meet takes Dec 31 of
    // this year until its first session gets a date (#157, followCompetitionYear)
    setDefaultAgeDate(db, competitionYear(db))

    // Set MEET_TYPE in BSGLOBAL
    db.prepare(
      `INSERT INTO bsglobal (name, data) VALUES ('MEET_TYPE', ?)
       ON CONFLICT(name) DO UPDATE SET data = excluded.data`
    ).run(type.toUpperCase())

    // Default new meets to combining age groups within a heat (small-meet-friendly;
    // still overridable per meet in Réglages du meet → Répartition des séries),
    // at least 3 swimmers per heat (what Splash enforces), and REGIONAL level.
    setMeetValues({
      COMBINEAGEGROUPS: { type: 'B', value: 'T' },
      MINPERHEAT: { type: 'I', value: '3' },
      MEETLEVEL: { type: 'S', value: 'REGIONAL' },
    })

    // Seed DSQ codes from config/dsq-codes.json
    seedDsqCodes(db, type, lang || 'fr')

    // Generate combined events & point scores definitions for new meet
    regenerateCombinedEvents(db)
    regeneratePointScores(db)

    const scansCleared = await flushScansForReplacedMeet(BrowserWindow.fromWebContents(event.sender))

    return { ok: true, summary, meetType: type.toUpperCase(), scansCleared }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

// ── Report IPC ────────────────────────────────────────────────────────────────

ipcMain.handle('db:get-meet-info', () => getMeetInfo())

ipcMain.handle('db:get-combined-results', (_event, selectedEventIds: number[]) =>
  getCombinedResults(selectedEventIds)
)

ipcMain.handle('db:get-beach-number-report', () => getBeachNumberReport())

ipcMain.handle('db:get-entries-by-event', (_event, selectedEventIds: number[]) =>
  getEntriesByEvent(selectedEventIds)
)

ipcMain.handle('db:get-point-standings', (_event, selectedEventIds: number[]) =>
  getPointStandings(selectedEventIds)
)

ipcMain.handle('db:get-results-list', (_event, selectedEventIds: number[]) =>
  getResultsList(selectedEventIds)
)

ipcMain.handle('db:get-broken-records', (_event, eventId: number) =>
  Object.fromEntries(getBrokenRecordsForEvents([eventId], getLocalDb()))
)

ipcMain.handle('db:get-broken-records-report', (_event, eventIds: number[]) =>
  getBrokenRecordsReport(eventIds, getLocalDb())
)

interface PdfHeaderInfo { line1: string; line2: string; today: string }

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function buildHeaderTemplate(h: PdfHeaderInfo): string {
  if (!h.line1 && !h.line2) return '<span></span>'
  return `<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:10pt;` +
    `text-align:center;padding:0 0.6in 4pt;box-sizing:border-box;` +
    `border-bottom:1px solid black;line-height:1.5">` +
    `${escHtml(h.line1)}<br>` +
    `<span style="font-size:8pt">${escHtml(h.line2)}</span></div>`
}

function buildFooterTemplate(h: PdfHeaderInfo): string {
  return `<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:8pt;` +
    `display:flex;justify-content:space-between;padding:0 0.6in;box-sizing:border-box">` +
    `<span>SauvetageMeet v${escHtml(app.getVersion())}</span><span></span><span>${escHtml(h.today)}</span></div>`
}

async function htmlToPdfBuffer(html: string, h: PdfHeaderInfo): Promise<Buffer> {
  const tmpPath = join(tmpdir(), `mm_rpt_${randomUUID()}.html`)
  writeFileSync(tmpPath, html, 'utf-8')
  const hidden = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, javascript: false, contextIsolation: true },
  })
  try {
    await hidden.loadFile(tmpPath)
    const useHeader = !!(h.line1 || h.line2)
    const pdf = await hidden.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: false,
      margins: useHeader
        ? { marginType: 'custom', top: 1.1, bottom: 0.65, left: 0.6, right: 0.6 }
        : { marginType: 'custom', top: 0.4, bottom: 0.5, left: 0.6, right: 0.6 },
      displayHeaderFooter: useHeader,
      ...(useHeader ? {
        headerTemplate: buildHeaderTemplate(h),
        footerTemplate: buildFooterTemplate(h),
      } : {}),
    })
    return Buffer.from(pdf)
  } finally {
    hidden.destroy()
    try { unlinkSync(tmpPath) } catch { /* ignore */ }
  }
}

async function printHtml(html: string, h: PdfHeaderInfo): Promise<void> {
  const tmpPath = join(tmpdir(), `mm_rpt_${randomUUID()}.html`)
  writeFileSync(tmpPath, html, 'utf-8')
  const hidden = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, javascript: false, contextIsolation: true },
  })
  try {
    await hidden.loadFile(tmpPath)
    const useHeader = !!(h.line1 || h.line2)
    await new Promise<void>((resolve, reject) => {
      hidden.webContents.print({
        silent: false,
        printBackground: false,
        pageSize: 'Letter',
        margins: useHeader
          ? { marginType: 'custom', top: 1.1, bottom: 0.65, left: 0.6, right: 0.6 }
          : { marginType: 'custom', top: 0.4, bottom: 0.5, left: 0.6, right: 0.6 },
        ...(useHeader ? {
          headerTemplate: buildHeaderTemplate(h),
          footerTemplate: buildFooterTemplate(h),
        } : {}),
      } as any, (success, errType) => {
        if (success) resolve()
        else reject(new Error(errType ?? 'print-error'))
      })
    })
  } finally {
    hidden.destroy()
    try { unlinkSync(tmpPath) } catch { /* ignore */ }
  }
}

function sanitizeFileName(name?: string): string | null {
  if (!name) return null
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '').trim()
  return cleaned || null
}

ipcMain.handle('report:preview-pdf', async (_event, html: string, h: PdfHeaderInfo) => {
  try {
    const buf = await htmlToPdfBuffer(html, h)
    return { ok: true, data: buf.toString('base64') }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('report:save-html', async (event, html: string, fileName?: string) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Sauvegarder le rapport HTML',
    filters: [{ name: 'HTML', extensions: ['htm', 'html'] }],
    defaultPath: `${sanitizeFileName(fileName) ?? 'Liste des séries'}.htm`,
  })
  if (result.canceled || !result.filePath) return { ok: false, canceled: true }
  try {
    writeFileSync(result.filePath, html, 'utf-8')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('report:save-pdf', async (event, html: string, h: PdfHeaderInfo, fileName?: string) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
    title: 'Sauvegarder le rapport PDF',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    defaultPath: `${sanitizeFileName(fileName) ?? 'Liste des séries'}.pdf`,
  })
  if (result.canceled || !result.filePath) return { ok: false, canceled: true }
  try {
    const buf = await htmlToPdfBuffer(html, h)
    writeFileSync(result.filePath, buf)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('report:print', async (_event, html: string, h: PdfHeaderInfo) => {
  try {
    await printHtml(html, h)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

// ── Timing Sheet IPC ──────────────────────────────────────────────────────────

// Active OCR engine instance (lazy-loaded)
let activeOcrEngine: OcrEngine | null = null

ipcMain.handle('timing:save-scan', async (_event, data: {
  eventNumber: number
  swimEventId: number
  heatNumber: number
  lane: number
  barcodeRaw: string
  imageBase64: string
}) => {
  try {
    const imageBlob = Buffer.from(data.imageBase64, 'base64')

    // If this barcode was already scanned, delete the old one (rescan)
    const existing = findExistingScan(data.barcodeRaw)
    if (existing) {
      deleteScan(existing.scanId)
    }

    const scanId = insertScan({
      eventNumber: data.eventNumber,
      swimEventId: data.swimEventId,
      heatNumber: data.heatNumber,
      lane: data.lane,
      barcodeRaw: data.barcodeRaw,
      imageBlob,
      scannedAt: new Date().toISOString(),
    })
    return { ok: true, scanId, duplicate: false }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:get-scan-summary', () => {
  return getScanSummary()
})

ipcMain.handle('timing:get-scans-for-processing', (_event, filter: ScanStatus | 'all') => {
  if (filter === 'all') {
    const unprocessed = getScansByStatus('unprocessed')
    const recognized = getScansByStatus('recognized')
    const validated = getScansByStatus('validated')
    return [...unprocessed, ...recognized, ...validated].map(scanToDto)
  }
  if (filter === 'unprocessed') {
    // "Non traités" = unprocessed + recognized (not yet confirmed by operator)
    const unprocessed = getScansByStatus('unprocessed')
    const recognized = getScansByStatus('recognized')
    return [...unprocessed, ...recognized].map(scanToDto)
  }
  return getScansByStatus(filter).map(scanToDto)
})

ipcMain.handle('timing:run-ocr', async (_event, scanId: number, _engineName: string) => {
  try {
    const scan = getScanById(scanId)
    if (!scan) return { ok: false, error: 'Scan not found' }

    // Use Gemini vision (only engine)
    let geminiEngine = activeOcrEngine as InstanceType<typeof GeminiOcrEngine> | null
    if (!geminiEngine || (geminiEngine as any).name !== 'gemini') {
      geminiEngine = new GeminiOcrEngine()
      await geminiEngine.initialize()
      if (activeOcrEngine) await activeOcrEngine.dispose()
      activeOcrEngine = geminiEngine as unknown as OcrEngine
    }

    const visionResult = await recognizeScan(geminiEngine, scan)

    return {
      ok: true,
      result: {
        time1: visionResult.time1,
        time2: visionResult.time2,
        overallConfidence: visionResult.confidence,
        flag: visionResult.flag,
        dsqCode: visionResult.dsqCode,
      },
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:validate-scan', (
  _event, scanId: number, time1: string, timeMs1: number | null, time2: string, timeMs2: number | null,
  // Blank sheets: the event/heat/lane the operator confirmed (none on barcoded strips)
  target?: { eventNumber: number; swimEventId: number; heatNumber: number; lane: number },
  // DNS / DNF / DSQ ticked on the sheet (DSQ with its 2-digit code); times are optional with a flag
  flag?: ScanFlag,
) => {
  try {
    const before = getScanById(scanId)
    if (before && isBlankScan(before.barcodeRaw)) {
      if (!target || !(target.swimEventId > 0)) {
        return { ok: false, error: 'Fiche vierge : épreuve / série / couloir non résolus' }
      }
      updateScanIdentity(scanId, target)
    }

    if (flag) {
      // Write the meet database first: if the lane is empty / heat validated / DSQ code unknown,
      // report it and leave the scan unvalidated so the operator can fix it.
      const scan = getScanById(scanId)
      if (scan) applyScanFlag(getLocalDb(), scan.swimEventId, scan.heatNumber, scan.lane, flag, timeMs1, timeMs2)
      validateScan(scanId, time1, timeMs1, time2, timeMs2, flag)
      return { ok: true }
    }

    validateScan(scanId, time1, timeMs1 as number, time2, timeMs2 as number)

    // Also write directly to the meet database
    const scan = getScanById(scanId)
    if (scan) {
      const db = getLocalDb()
      const avgTime = Math.round(((timeMs1 as number) + (timeMs2 as number)) / 2)

      _writeScanTimes(db, scan.swimEventId, scan.heatNumber, scan.lane, timeMs1, timeMs2, avgTime)
    }

    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

/** Entries seeded at a blank sheet's handwritten event/heat/lane (0, 1, or prelim+final). */
ipcMain.handle('timing:find-blank-targets', (_event, eventNumber: number, heatNumber: number, lane: number) => {
  try {
    return findBlankSheetCandidates(getLocalDb(), eventNumber, heatNumber, lane)
  } catch {
    return []
  }
})

/** Look-alike readings (7↔1, 2↔7, …) of a blank sheet's handwritten event/heat/lane that exist in the meet. */
ipcMain.handle('timing:find-blank-alternatives', (_event, eventNumber: number, heatNumber: number, lane: number) => {
  try {
    return findBlankSheetAlternatives(getLocalDb(), eventNumber, heatNumber, lane)
  } catch {
    return []
  }
})

/** Event names for grouping the Traitement scan list. */
ipcMain.handle('timing:get-event-labels', () => {
  try {
    return listEventLabels(getLocalDb())
  } catch {
    return []
  }
})

ipcMain.handle('timing:mark-error', (_event, scanId: number, _notes: string) => {
  try {
    deleteScan(scanId)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:clear-all-scans', () => {
  const deleted = clearAllScans()
  resetGeminiAttempted()
  return { ok: true, deleted }
})

ipcMain.handle('timing:set-gemini-background', (_event, value: boolean) => {
  setGeminiBackgroundEnabled(value)
  return { ok: true }
})

ipcMain.handle('timing:get-gemini-background', () => {
  return { enabled: isGeminiBackgroundEnabled(), tier: getCurrentGeminiTier() }
})

ipcMain.handle('timing:get-gemini-key', () => {
  const keys = loadGeminiKeys()
  return {
    freeKey: keys.freeKey ? '***' + keys.freeKey.slice(-4) : '',
    paidKey: keys.paidKey ? '***' + keys.paidKey.slice(-4) : '',
    hasFreeKey: !!keys.freeKey,
    hasPaidKey: !!keys.paidKey,
  }
})

ipcMain.handle('timing:set-gemini-key', (_event, freeKey: string | null, paidKey: string | null) => {
  const current = loadGeminiKeys()
  saveGeminiKeys(
    freeKey !== null ? freeKey : current.freeKey,
    paidKey !== null ? paidKey : current.paidKey
  )
  // Reset engine so it picks up the new keys
  if (activeOcrEngine && (activeOcrEngine as any).name === 'gemini') {
    activeOcrEngine.dispose()
    activeOcrEngine = null
  }
  return { ok: true }
})

ipcMain.handle('timing:generate-sheets', async (_event, eventIds: number[], lang?: string) => {
  try {
    const db = getLocalDb()
    if (!Array.isArray(eventIds) || eventIds.length === 0) return { ok: false, error: 'Aucune épreuve sélectionnée.' }
    // Heats of the chosen events, in session / event order
    const { clause, params } = inClause(eventIds)
    const heats = db.prepare(`
      SELECT e.eventnumber, e.swimeventid, e.swimstyleid, h.heatnumber, h.heatid,
             h.finalcode,
             COALESCE(NULLIF(ag.name, ''), CASE WHEN ag.agemin IS NOT NULL THEN CASE WHEN ag.agemin < 0 AND ag.agemax IS NOT NULL AND ag.agemax >= 0 AND ag.agemax < 99 THEN CAST(ag.agemax AS TEXT) || '-' WHEN ag.agemax IS NULL OR ag.agemax < 0 OR ag.agemax >= 99 THEN CAST(ag.agemin AS TEXT) || '+' ELSE CAST(ag.agemin AS TEXT) || '-' || CAST(ag.agemax AS TEXT) END END) AS agname,
             ss.name as stylename, ss.distance
      FROM heat h
      JOIN swimevent e ON h.swimeventid = e.swimeventid
      JOIN swimsession s ON e.swimsessionid = s.swimsessionid
      JOIN swimstyle ss ON e.swimstyleid = ss.swimstyleid
      LEFT JOIN agegroup ag ON h.agegroupid = ag.agegroupid
      WHERE e.swimeventid IN (${clause})
      ORDER BY s.sessionnumber, e.sortcode, e.eventnumber, h.heatnumber
    `).all(...params) as Array<{
      eventnumber: number; swimeventid: number; swimstyleid: number | null; heatnumber: number; heatid: number
      finalcode: string | null; agname: string | null
      stylename: string; distance: number
    }>

    const allStrips: Array<{ strip: ReturnType<typeof buildTimingSheetPages>[number]['strips'][number]; order: number }> = []
    let heatOrder = 0
    const meetTypeTS = db.prepare(`SELECT data FROM bsglobal WHERE name = 'MEET_TYPE'`).get() as { data: string } | undefined
    const isBeachTS = (meetTypeTS?.data || 'POOL').toUpperCase() === 'BEACH'

    for (const heat of heats) {
      // Seeded lanes (lane 0 = unseeded) — individual entries live in swimresult,
      // relay teams in relay; a heat holds one or the other.
      const entries = db.prepare(`
        SELECT sr.lane, a.lastname || COALESCE(', ' || a.firstname, '') AS label, c.code AS clubcode
        FROM swimresult sr
        LEFT JOIN athlete a ON sr.athleteid = a.athleteid
        LEFT JOIN club c ON a.clubid = c.clubid
        WHERE sr.heatid = ? AND sr.lane > 0
        UNION ALL
        SELECT r.lane, r.name AS label, c.code AS clubcode
        FROM relay r
        LEFT JOIN club c ON r.clubid = c.clubid
        WHERE r.heatid = ? AND r.lane > 0
        ORDER BY 1
      `).all(heat.heatid, heat.heatid) as Array<{ lane: number; label: string | null; clubcode: string | null }>

      const laneNumbers = [...new Set(entries.map((e) => e.lane))]
      if (laneNumbers.length === 0) continue // skip heats with no seeded lanes
      // Style names usually already carry the distance ("50m Portage…", "4x50m Relais…")
      // Event name follows the UI language; the printed labels stay French (the OCR prompts read them)
      const styleName = lang === 'en' ? swimstyleNameEn(heat.swimstyleid, heat.stylename) : heat.stylename
      const eventName = isBeachTS || /^\d/.test(styleName)
        ? styleName
        : `${heat.distance}m ${styleName}`

      const athleteNames = new Map<number, string>()
      const clubCodes = new Map<number, string>()
      for (const entry of entries) {
        if (entry.label) athleteNames.set(entry.lane, entry.label)
        if (entry.clubcode) clubCodes.set(entry.lane, entry.clubcode)
      }

      // One strip per lane (both chronos on same strip)
      const pages = buildTimingSheetPages(
        heat.swimeventid, heat.eventnumber, eventName, heat.heatnumber, laneNumbers, undefined, athleteNames, clubCodes,
        // Final heats read "Finale A, 15-18" like Splash (the printed labels stay French)
        heat.finalcode ? `Finale ${heat.finalcode}${heat.agname ? `, ${heat.agname}` : ''}` : undefined
      )
      for (const p of pages) for (const s of p.strips) allStrips.push({ strip: s, order: heatOrder })
      heatOrder++
    }

    // Sorted lane → event → heat (event/heat order = the query's session/event order), so the
    // strips can be cut and handed to each lane judge as one pile. Pages never mix lanes.
    allStrips.sort((a, b) => a.strip.lane - b.strip.lane || a.order - b.order)
    const allPages: ReturnType<typeof buildTimingSheetPages> = []
    for (let i = 0; i < allStrips.length;) {
      const lane = allStrips[i].strip.lane
      const strips: typeof allStrips[number]['strip'][] = []
      while (i < allStrips.length && allStrips[i].strip.lane === lane && strips.length < 3) strips.push(allStrips[i++].strip)
      allPages.push({ strips })
    }

    const html = generateTimingSheetsHtml(allPages)
    return { ok: true, html }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:generate-blank-sheets', (_event, pageCount?: number) => {
  try {
    return { ok: true, html: generateBlankTimingSheetsHtml(pageCount ?? 1) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:generate-position-sheets', async (_event, eventIds: number[], lang?: string) => {
  try {
    const l = lang === 'en' ? 'en' : 'fr'
    const genderLabel = (g: 'ALL' | 'M' | 'F' | 'X'): string => l === 'en'
      ? (g === 'ALL' ? 'All' : g === 'M' ? 'Men' : g === 'F' ? 'Women' : 'Mixed')
      : (g === 'ALL' ? 'Tous' : g === 'M' ? 'Masculin' : g === 'F' ? 'Féminin' : 'Mixte')

    const wanted = new Set(eventIds)
    const sessions = await getHeatListSessions()

    // One sheet per event (a beach event is a single heat): registered entries + late rows,
    // capped at the event's position limit. Needs the heats generated, like the timing sheets.
    const sheetEvents: PositionSheetEvent[] = []
    for (const session of sessions) {
      for (const ev of session.events) {
        if (ev.isAdmin || !wanted.has(ev.id)) continue
        const entryCount = ev.heats.reduce((n, h) => n + h.entries.filter((e) => e.lane > 0).length, 0)
        if (entryCount === 0) continue
        sheetEvents.push({
          eventNumber: ev.number,
          eventName: l === 'en' ? ev.nameEn : ev.nameFr,
          genderLabel: genderLabel(ev.gender),
          entryCount,
          maxPositions: ev.positionLimit,
        })
      }
    }

    if (sheetEvents.length === 0) {
      return {
        ok: false,
        error: l === 'en'
          ? 'No entries to print: generate the heats of the selected events first.'
          : 'Aucune inscription à imprimer : générez d\'abord les séries des épreuves sélectionnées.',
      }
    }
    return { ok: true, html: generatePositionSheetsHtml(sheetEvents, l) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

ipcMain.handle('timing:generate-marshalling-sheets', async (_event, eventIds: number[], lang?: string) => {
  try {
    const l = lang === 'en' ? 'en' : 'fr'
    const sessions = await getHeatListSessions()
    const events = sessions.flatMap((s) => s.events)
    const sheetEvents = buildMarshallingEvents(events, getEntriesByEvent(eventIds), eventIds, l)
    if (sheetEvents.length === 0) {
      return {
        ok: false,
        error: l === 'en' ? 'No entries to print for the selected events.' : 'Aucune inscription \u00e0 imprimer pour les \u00e9preuves s\u00e9lectionn\u00e9es.',
      }
    }
    return { ok: true, html: generateMarshallingSheetsHtml(sheetEvents, l) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
})

/** Convert a scan record to a DTO (with base64 image for renderer) */
function scanToDto(scan: ReturnType<typeof getScanById> & {}) {
  return {
    scanId: scan.scanId,
    eventNumber: scan.eventNumber,
    swimEventId: scan.swimEventId,
    heatNumber: scan.heatNumber,
    lane: scan.lane,
    barcodeRaw: scan.barcodeRaw,
    imageBase64: scan.imageBlob.toString('base64'),
    scannedAt: scan.scannedAt,
    status: scan.status,
    recognizedTime1: scan.recognizedTime1,
    recognizedTime2: scan.recognizedTime2,
    validatedTime1: scan.validatedTime1,
    validatedTime2: scan.validatedTime2,
    timeMs1: scan.timeMs1,
    timeMs2: scan.timeMs2,
    ocrEngine: scan.ocrEngine,
    ocrConfidence: scan.ocrConfidence,
    notes: scan.notes,
    resultStatus: scan.resultStatus,
    dsqCode: scan.dsqCode,
  }
}

// ── Window ────────────────────────────────────────────────────────────────────

function createWindow(): void {
  const iconPath = join(app.getAppPath(), 'resources', 'icon.ico')
  const icon = nativeImage.createFromPath(iconPath)

  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    title: 'SauvetageMeet',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    quantum = new QuantumBridge(mainWindow.webContents)
    quantum.setResultHandler((parsed) => applyTimingResultsToDb(parsed.heatId, parsed.results))
    omnisport = new OmnisportBridge(mainWindow.webContents)
    omnisport.setResultHandler((parsed) => applyTimingResultsToDb(parsed.heatId, parsed.results))
  })

  // On Windows, a focus() called right after show() can lose a race against
  // the OS still mapping the window (most visible when launched from a
  // script/dev process rather than double-clicking the exe) and gets
  // silently ignored by the foreground-lock heuristic: the window looks
  // active, but never actually receives real input focus, so the very first
  // click into a field does nothing until the user switches to another
  // window and back. Doing this off the 'show' event (fires once the OS has
  // actually shown it) plus a short delay, and briefly toggling alwaysOnTop
  // to force Windows to hand over foreground focus, has proven more reliable
  // than a synchronous focus() call — though as an OS-level race, it's not
  // guaranteed 100% (~10% failure rate observed even with the plain
  // focus()-after-show() version this replaces).
  mainWindow.on('show', () => {
    setTimeout(() => {
      if (mainWindow.isDestroyed()) return
      mainWindow.setAlwaysOnTop(true)
      mainWindow.focus()
      mainWindow.setAlwaysOnTop(false)
      mainWindow.webContents.focus()
    }, 200)
  })

  // Same resync, for whenever the window regains OS focus later (e.g. after
  // alt-tabbing away and back, or after a native dialog closes).
  mainWindow.on('focus', () => {
    mainWindow.webContents.focus()
  })

  // ── Native application menu ─────────────────────────────────────────────────
  const menuTemplate: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Fichier',
      submenu: [
        {
          label: 'Sauvegarder le meet (.smb)…',
          click: () => mainWindow.webContents.send('menu:save-smb'),
        },
        {
          label: 'Restaurer un meet (.smb)…',
          click: () => mainWindow.webContents.send('menu:restore-smb'),
        },
        { type: 'separator' },
        {
          label: 'Sauvegarder les fiches scannées (.scans)…',
          click: () => { void saveScansToFile(mainWindow) },
        },
        {
          label: 'Charger des fiches scannées (.scans)…',
          click: () => { void loadScansFromFile(mainWindow) },
        },
        { type: 'separator' },
        {
          label: 'Connecter à PostgreSQL…',
          click: () => mainWindow.webContents.send('menu:connect-pg'),
        },
        {
          label: 'Déconnecter PostgreSQL',
          click: () => mainWindow.webContents.send('menu:disconnect-pg'),
        },
        { type: 'separator' },
        { label: 'Quitter', role: 'quit' },
      ],
    },
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' },
        { role: 'redo', label: 'Rétablir' },
        { type: 'separator' },
        { role: 'cut', label: 'Couper' },
        { role: 'copy', label: 'Copier' },
        { role: 'paste', label: 'Coller' },
        { role: 'selectAll', label: 'Tout sélectionner' },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        { role: 'resetZoom', label: 'Taille réelle' },
        { role: 'zoomIn', label: 'Zoom avant' },
        { role: 'zoomOut', label: 'Zoom arrière' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' },
      ],
    },
    {
      label: 'Outils',
      submenu: [
        {
          label: 'Clés API Gemini…',
          click: () => mainWindow.webContents.send('menu:configure-gemini'),
        },
        { type: 'separator' },
        {
          label: 'Transférer les Masters vers les finales…',
          click: () => mainWindow.webContents.send('menu:transfer-masters'),
        },
      ],
    },
    {
      label: 'Aide',
      submenu: [
        {
          label: 'Guide — Compétition piscine',
          click: () => mainWindow.webContents.send('menu:open-guide', 'pool'),
        },
        {
          label: 'Guide — Compétition plage',
          click: () => mainWindow.webContents.send('menu:open-guide', 'beach'),
        },
        { type: 'separator' },
        {
          label: `À propos de SauvetageMeet v${app.getVersion()}`,
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'SauvetageMeet',
              message: `SauvetageMeet v${app.getVersion()}`,
              detail: 'Logiciel de gestion de compétitions de sauvetage sportif.\n\n© Société de sauvetage',
            })
          },
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate))

  mainWindow.on('closed', () => {
    quantum?.destroy()
    quantum = null
    omnisport?.destroy()
    omnisport = null
  })

  // F12 opens/closes dev tools in development
  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.code === 'F12') {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools()
      } else {
        mainWindow.webContents.openDevTools({ mode: 'undocked' })
      }
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const parsed = new URL(details.url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(details.url)
      }
    } catch { /* ignore malformed URLs */ }
    return { action: 'deny' }
  })

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    mainWindow.loadURL(rendererUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// ── Timing scan write-back ────────────────────────────────────────────────────

/**
 * Write a scanned lane's chrono times to the entry seeded at event/heat/lane —
 * an individual swimresult, or a relay team (relay events have no swimresult rows).
 */
function _writeScanTimes(
  db: ReturnType<typeof getLocalDb>,
  swimEventId: number, heatNumber: number, lane: number,
  time1: number | null, time2: number | null, avgTime: number | null,
): void {
  const row = db.prepare(`
    SELECT sr.swimresultid
    FROM swimresult sr
    JOIN heat h ON sr.heatid = h.heatid
    WHERE h.swimeventid = ? AND h.heatnumber = ? AND sr.lane = ?
    LIMIT 1
  `).get(swimEventId, heatNumber, lane) as { swimresultid: number } | undefined

  if (row) {
    db.prepare(`
      UPDATE swimresult
      SET backuptime1 = ?, backuptime2 = ?, swimtime = ?
      WHERE swimresultid = ?
    `).run(time1, time2, avgTime, row.swimresultid)
    if (time1 != null || time2 != null || avgTime != null) ensureEventStartTimeEff(db, swimEventId)
    return
  }

  const relay = db.prepare(`
    SELECT r.relayid
    FROM relay r
    JOIN heat h ON r.heatid = h.heatid
    WHERE h.swimeventid = ? AND h.heatnumber = ? AND r.lane = ?
    LIMIT 1
  `).get(swimEventId, heatNumber, lane) as { relayid: number } | undefined

  if (relay) {
    db.prepare(`
      UPDATE relay
      SET backuptime1 = ?, backuptime2 = ?, swimtime = ?
      WHERE relayid = ?
    `).run(time1, time2, avgTime, relay.relayid)
    if (time1 != null || time2 != null || avgTime != null) ensureEventStartTimeEff(db, swimEventId)
  }
}

/**
 * Push start lists to team-app after heat generation.
 * Also pushes event metadata so spectators can see the event list.
 */
function _pushStartListsAfterGeneration(eventId?: number, sessionId?: number): void {
  try {
    const db = getLocalDb()

    // Determine which events to push
    let eventFilter = ''
    const params: unknown[] = []
    if (eventId) {
      eventFilter = 'AND e.swimeventid = ?'
      params.push(eventId)
    } else if (sessionId) {
      eventFilter = 'AND e.swimsessionid = ?'
      params.push(sessionId)
    }

    // Push event metadata
    const events = db.prepare(`
      SELECT e.swimeventid, e.eventnumber, e.gender, e.swimsessionid,
             s.sessionnumber, s.name AS sessionname, s.startdate,
             st.distance, st.name AS stylename,
             e.round, e.daytime,
             (SELECT COUNT(*) FROM heat h WHERE h.swimeventid = e.swimeventid) AS total_heats
      FROM swimevent e
      LEFT JOIN swimsession s ON e.swimsessionid = s.swimsessionid
      LEFT JOIN swimstyle st ON e.swimstyleid = st.swimstyleid
      WHERE e.internalevent != 'T' ${eventFilter}
      ORDER BY s.sessionnumber, e.sortcode
    `).all(...params) as Array<{
      swimeventid: number; eventnumber: number; gender: number; swimsessionid: number
      sessionnumber: number; sessionname: string; startdate: string | null
      distance: number; stylename: string
      round: number; daytime: string | null; total_heats: number
    }>

    if (events.length > 0) {
      const genderMap: Record<number, string> = { 0: 'ALL', 1: 'M', 2: 'F', 3: 'X' }

      const eventsPayload = events.map(e => ({
        event_id: e.swimeventid,
        session_number: e.sessionnumber,
        session_name: e.sessionname || '',
        event_number: e.eventnumber,
        event_name: e.stylename || '',
        session_date: e.startdate ? (parseOleDate(e.startdate) ?? null) : null,
        gender: genderMap[e.gender] || 'X',
        distance: e.distance,
        round: roundToLenex(e.round),
        scheduled_time: e.daytime ? new Date(e.daytime).toTimeString().slice(0, 5) : '',
        total_heats: e.total_heats,
      }))

      livePush.notifyEvents({ events: eventsPayload })
    }

    // Push start list entries
    const startlistRows = db.prepare(`
      SELECT sr.swimeventid AS event_id, h.heatnumber AS heat_number, sr.lane,
             sr.athleteid AS athlete_id, sr.entrytime AS entry_time_ms,
             a.lastname, a.firstname, c.name AS clubname
      FROM swimresult sr
      JOIN heat h ON sr.heatid = h.heatid
      LEFT JOIN athlete a ON sr.athleteid = a.athleteid
      LEFT JOIN club c ON a.clubid = c.clubid
      WHERE sr.heatid IS NOT NULL AND sr.lane IS NOT NULL
        ${eventId ? 'AND sr.swimeventid = ?' : sessionId ? 'AND sr.swimeventid IN (SELECT swimeventid FROM swimevent WHERE swimsessionid = ?)' : ''}
      ORDER BY sr.swimeventid, h.heatnumber, sr.lane
    `).all(...params) as Array<{
      event_id: number; heat_number: number; lane: number
      athlete_id: number | null; entry_time_ms: number | null
      lastname: string; firstname: string; clubname: string
    }>

    if (startlistRows.length > 0) {
      const entries = startlistRows.map(r => ({
        event_id: r.event_id,
        heat_number: r.heat_number,
        lane: r.lane,
        athlete_id: r.athlete_id,
        athlete_name: `${r.lastname || ''}, ${r.firstname || ''}`.replace(/^, |, $/g, ''),
        club_name: r.clubname || '',
        entry_time_ms: r.entry_time_ms,
      }))

      livePush.notifyStartlist({ entries })
    }
  } catch (e) {
    console.error('[LivePush] Error pushing start lists:', e)
  }
}


app.whenReady().then(async () => {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.sauvetagemeet')
  }

  // macOS blocks getUserMedia without this — grant camera permission explicitly
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media')
  })

  // Try to restore saved PG connection (falls back to SQLite silently)
  await restoreSavedConnection()

  // Load encrypted secrets from userData and scrub any legacy plaintext keys from bsglobal
  await initSecretStore(getLocalDb())

  // Start background Gemini OCR processing
  startGeminiBackground()

  // Initialize live push module (reads config from bsglobal)
  livePush.initialize(getLocalDb())

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  livePush.destroy()
  closeLocalDb()
  closeScanDb()
  if (activeOcrEngine) {
    activeOcrEngine.dispose().catch(() => {})
    activeOcrEngine = null
  }
  if (process.platform !== 'darwin') app.quit()
})
