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

import { contextBridge, ipcRenderer } from 'electron'

const api = {
  menu: {
    onImportLenex: (cb: () => void) => {
      ipcRenderer.on('menu:import-lenex', cb)
      return () => { ipcRenderer.removeListener('menu:import-lenex', cb) }
    },
    onSaveSMB: (cb: () => void) => {
      ipcRenderer.on('menu:save-smb', cb)
      return () => { ipcRenderer.removeListener('menu:save-smb', cb) }
    },
    onRestoreSMB: (cb: () => void) => {
      ipcRenderer.on('menu:restore-smb', cb)
      return () => { ipcRenderer.removeListener('menu:restore-smb', cb) }
    },
    onConfigureGemini: (cb: () => void) => {
      ipcRenderer.on('menu:configure-gemini', cb)
      return () => { ipcRenderer.removeListener('menu:configure-gemini', cb) }
    },
    onTransferMasters: (cb: () => void) => {
      ipcRenderer.on('menu:transfer-masters', cb)
      return () => { ipcRenderer.removeListener('menu:transfer-masters', cb) }
    },
    onOpenGuide: (cb: (guideType: string) => void) => {
      const handler = (_e: unknown, guideType: string) => cb(guideType)
      ipcRenderer.on('menu:open-guide', handler)
      return () => { ipcRenderer.removeListener('menu:open-guide', handler) }
    },
  },
  quantum: {
    configure: (folderOrConfig: string | {
      transport: 'file' | 'tcp'
      folder?: string
      host?: string
      tcpPort?: number
      udpSendPort?: number
      udpListenPort?: number
    }) =>
      ipcRenderer.invoke('quantum:configure', folderOrConfig),
    sendSchedule: () =>
      ipcRenderer.invoke('quantum:send-schedule'),
    stop: () =>
      ipcRenderer.invoke('quantum:stop'),
    activateHeat: (data: unknown) =>
      ipcRenderer.invoke('quantum:activate-heat', data),
    setSchedule: (events: unknown) =>
      ipcRenderer.invoke('quantum:set-schedule', events),
    askResults: (eventId: number, heatId: number) =>
      ipcRenderer.invoke('quantum:ask-results', eventId, heatId),
    getStatus: () =>
      ipcRenderer.invoke('quantum:get-status'),
    setSession: (session: { id: number; number: number; name: string } | null) =>
      ipcRenderer.invoke('quantum:set-session', session),
    onResultsNotFound: (cb: (info: unknown) => void) => {
      const handler = (_e: unknown, r: unknown) => cb(r)
      ipcRenderer.on('quantum:results-not-found', handler)
      return () => { ipcRenderer.removeListener('quantum:results-not-found', handler) }
    },
    onConnected: (cb: (version: string) => void) => {
      const handler = (_e: unknown, v: string) => cb(v)
      ipcRenderer.on('quantum:connected', handler)
      return () => { ipcRenderer.removeListener('quantum:connected', handler) }
    },
    onDisconnected: (cb: () => void) => {
      const handler = () => cb()
      ipcRenderer.on('quantum:disconnected', handler)
      return () => { ipcRenderer.removeListener('quantum:disconnected', handler) }
    },
    onResult: (cb: (result: unknown) => void) => {
      const handler = (_e: unknown, r: unknown) => cb(r)
      ipcRenderer.on('quantum:result', handler)
      return () => { ipcRenderer.removeListener('quantum:result', handler) }
    },
    onHeatStatus: (cb: (info: { eventId: string; heatId: string; status: string }) => void) => {
      const handler = (_e: unknown, info: { eventId: string; heatId: string; status: string }) => cb(info)
      ipcRenderer.on('quantum:heat-status', handler)
      return () => { ipcRenderer.removeListener('quantum:heat-status', handler) }
    },
    onActivity: (cb: (info: { direction: 'tx' | 'rx' }) => void) => {
      const handler = (_e: unknown, info: { direction: 'tx' | 'rx' }) => cb(info)
      ipcRenderer.on('quantum:activity', handler)
      return () => { ipcRenderer.removeListener('quantum:activity', handler) }
    },
    removeAllListeners: (channel: string) =>
      ipcRenderer.removeAllListeners(channel),
  },
  omnisport: {
    listSerialPorts: () =>
      ipcRenderer.invoke('omnisport:list-serial-ports'),
    configure: (opts: {
      transport?: 'serial' | 'udp'
      serialPath?: string
      baudRate?: number
      host?: string
      port?: number
      listenPort?: number
      meetFile?: string
      uppercase?: boolean
      firstLane?: number
      autoPoll?: boolean
      pollIntervalMs?: number
    }) =>
      ipcRenderer.invoke('omnisport:configure', opts),
    stop: () =>
      ipcRenderer.invoke('omnisport:stop'),
    setMeetFile: (meetFile: string) =>
      ipcRenderer.invoke('omnisport:set-meet-file', meetFile),
    setFirstLane: (firstLane: number) =>
      ipcRenderer.invoke('omnisport:set-first-lane', firstLane),
    setAutoPoll: (enabled: boolean) =>
      ipcRenderer.invoke('omnisport:set-auto-poll', enabled),
    refreshMeetFiles: () =>
      ipcRenderer.invoke('omnisport:refresh-meet-files'),
    activateHeat: (data: unknown) =>
      ipcRenderer.invoke('omnisport:activate-heat', data),
    setSchedule: (events: unknown) =>
      ipcRenderer.invoke('omnisport:set-schedule', events),
    uploadSchedule: (events?: unknown) =>
      ipcRenderer.invoke('omnisport:upload-schedule', events),
    askResults: (eventId: number, heatId: number) =>
      ipcRenderer.invoke('omnisport:ask-results', eventId, heatId),
    getStatus: () =>
      ipcRenderer.invoke('omnisport:get-status'),
    setSession: (session: { id: number; number: number; name: string } | null) =>
      ipcRenderer.invoke('omnisport:set-session', session),
    onConnected: (cb: (title: string) => void) => {
      const handler = (_e: unknown, title: string) => cb(title)
      ipcRenderer.on('omnisport:connected', handler)
      return () => { ipcRenderer.removeListener('omnisport:connected', handler) }
    },
    onMeetFiles: (cb: (files: Array<{ raw: string; label: string }>) => void) => {
      const handler = (_e: unknown, files: Array<{ raw: string; label: string }>) => cb(files)
      ipcRenderer.on('omnisport:meet-files', handler)
      return () => { ipcRenderer.removeListener('omnisport:meet-files', handler) }
    },
    onResult: (cb: (result: unknown) => void) => {
      const handler = (_e: unknown, r: unknown) => cb(r)
      ipcRenderer.on('omnisport:result', handler)
      return () => { ipcRenderer.removeListener('omnisport:result', handler) }
    },
    onResultsNotFound: (cb: (info: { heatId?: number; reason?: string }) => void) => {
      const handler = (_e: unknown, info: { heatId?: number; reason?: string }) => cb(info)
      ipcRenderer.on('omnisport:results-not-found', handler)
      return () => { ipcRenderer.removeListener('omnisport:results-not-found', handler) }
    },
    onHeatStatus: (cb: (info: { eventId: string; heatId: string; status: string }) => void) => {
      const handler = (_e: unknown, info: { eventId: string; heatId: string; status: string }) => cb(info)
      ipcRenderer.on('omnisport:heat-status', handler)
      return () => { ipcRenderer.removeListener('omnisport:heat-status', handler) }
    },
    onActivity: (cb: (info: { direction: 'tx' | 'rx' }) => void) => {
      const handler = (_e: unknown, info: { direction: 'tx' | 'rx' }) => cb(info)
      ipcRenderer.on('omnisport:activity', handler)
      return () => { ipcRenderer.removeListener('omnisport:activity', handler) }
    },
    removeAllListeners: (channel: string) =>
      ipcRenderer.removeAllListeners(channel),
  },
  db: {
    getHeatListSessions: () =>
      ipcRenderer.invoke('db:heat-list-sessions'),
    getSessions: () =>
      ipcRenderer.invoke('db:sessions'),
    getAthletes: () =>
      ipcRenderer.invoke('db:athletes'),
    saveResult: (
      swimresultId: number,
      finalTime: string | undefined,
      reactionTimeSecs: number | null,
      status: string | null,
      splits: Record<number, string> | undefined,
      dsqItemId?: number | null,
    ) => ipcRenderer.invoke('db:save-result', swimresultId, finalTime, reactionTimeSecs, status, splits, dsqItemId),
    saveRelayResult: (
      relayId: number,
      finalTime: string | undefined,
      reactionTimeSecs: number | null,
      status: string | null,
      splits: Record<number, string> | undefined,
      dsqItemId?: number | null,
    ) => ipcRenderer.invoke('db:save-relay-result', relayId, finalTime, reactionTimeSecs, status, splits, dsqItemId),
    saveBackupTimes: (kind: 'swimresult' | 'relay', id: number, times: Array<string | null | undefined>, padTime?: string | null) =>
      ipcRenderer.invoke('db:save-backup-times', kind, id, times, padTime),
    createSession: (name: string, number: number) =>
      ipcRenderer.invoke('db:create-session', name, number),
    updateSession: (sessionId: number, data: unknown) =>
      ipcRenderer.invoke('db:update-session', sessionId, data),
    deleteSession: (sessionId: number) =>
      ipcRenderer.invoke('db:delete-session', sessionId),
    createEvent: (
      sessionId: number, number: number,
      gender: string, distance: number,
      phase: string, styleName: string,
    ) => ipcRenderer.invoke('db:create-event', sessionId, number, gender, distance, phase, styleName),
    createBreak: (sessionId: number, number: number, name: string) =>
      ipcRenderer.invoke('db:create-break', sessionId, number, name),
    deleteEvent: (eventId: number) =>
      ipcRenderer.invoke('db:delete-event', eventId),
    duplicateEvent: (sourceEventId: number, targetSessionId: number) =>
      ipcRenderer.invoke('db:duplicate-event', sourceEventId, targetSessionId),
    updateEvent: (eventId: number, data: unknown) =>
      ipcRenderer.invoke('db:update-event', eventId, data),
    setEventStartTimeEff: (eventId: number, time: string | null) =>
      ipcRenderer.invoke('db:set-event-start-time-eff', eventId, time),
    createAgeGroup: (
      eventId: number, name: string,
      minAge: number, maxAge: number | null, gender: string,
    ) => ipcRenderer.invoke('db:create-age-group', eventId, name, minAge, maxAge, gender),
    deleteAgeGroup: (agegroupId: number) =>
      ipcRenderer.invoke('db:delete-age-group', agegroupId),
    updateAgeGroup: (agegroupId: number, data: unknown) =>
      ipcRenderer.invoke('db:update-age-group', agegroupId, data),
    moveAgeGroup: (agegroupId: number, targetEventId: number) =>
      ipcRenderer.invoke('db:move-age-group', agegroupId, targetEventId),
    getMeetConfig: () =>
      ipcRenderer.invoke('db:get-meet-config'),
    setMeetConfig: (entries: Record<string, { type: string; value: string }>) =>
      ipcRenderer.invoke('db:set-meet-config', entries),
    listOffCategoryEntries: () =>
      ipcRenderer.invoke('db:list-off-category-entries'),
    getSwimStyles: () =>
      ipcRenderer.invoke('db:get-swim-styles'),
    getMeetType: () =>
      ipcRenderer.invoke('db:get-meet-type'),
    getMatchingAge: (birthDate: string) =>
      ipcRenderer.invoke('db:get-matching-age', birthDate),
    getDsqItems: () =>
      ipcRenderer.invoke('db:get-dsq-items'),
    register: (data: { athlete_id: number; event_id: number; entry_time_ms: number | null; age_code: string; is_hc?: boolean }) =>
      ipcRenderer.invoke('db:register', data),
    unregister: (athleteId: number, eventId: number) =>
      ipcRenderer.invoke('db:unregister', athleteId, eventId),
    // Relay team management (new team-centric API)
    getClubsReal: () =>
      ipcRenderer.invoke('db:get-clubs'),
    getRelayPageData: (clubId?: number) =>
      ipcRenderer.invoke('db:get-relay-page-data', clubId),
    createRelayTeam: (eventId: number, ageCode: string, clubId?: number) =>
      ipcRenderer.invoke('db:create-relay-team', eventId, ageCode, clubId),
    deleteRelayTeam: (teamId: number) =>
      ipcRenderer.invoke('db:delete-relay-team', teamId),
    setRelayTeamMember: (teamId: number, position: number, athleteId: number | null) =>
      ipcRenderer.invoke('db:set-relay-team-member', teamId, position, athleteId),
    setRelayTeamName: (teamId: number, name: string | null) =>
      ipcRenderer.invoke('db:set-relay-team-name', teamId, name),
    setRelayTeamHC: (teamId: number, isHC: boolean) =>
      ipcRenderer.invoke('db:set-relay-team-hc', teamId, isHC),
    setRelayTeamEntryTime: (teamId: number, entryTimeMs: number | null) =>
      ipcRenderer.invoke('db:set-relay-team-entry-time', teamId, entryTimeMs),
    reorderEvents: (updates: Array<{ eventId: number; sessionId: number; sortcode: number }>) =>
      ipcRenderer.invoke('db:reorder-events', updates),
    renumberEvents: (updates: Array<{ eventId: number; eventnumber: number }>) =>
      ipcRenderer.invoke('db:renumber-events', updates),
    generateHeats: (eventId?: number, sessionId?: number) =>
      ipcRenderer.invoke('db:generate-heats', eventId, sessionId),
    validateEvent: (eventId: number) =>
      ipcRenderer.invoke('db:validate-event', eventId),
    invalidateEvent: (eventId: number) =>
      ipcRenderer.invoke('db:invalidate-event', eventId),
    validateHeat: (heatId: number) =>
      ipcRenderer.invoke('db:validate-heat', heatId),
    invalidateHeat: (heatId: number) =>
      ipcRenderer.invoke('db:invalidate-heat', heatId),
    validateSession: (sessionId: number) =>
      ipcRenderer.invoke('db:validate-session', sessionId),
    invalidateSession: (sessionId: number) =>
      ipcRenderer.invoke('db:invalidate-session', sessionId),
    removeFromHeat: (swimresultId: number) =>
      ipcRenderer.invoke('db:remove-from-heat', swimresultId),
    assignToHeatLane: (swimresultId: number, heatId: number, lane: number) =>
      ipcRenderer.invoke('db:assign-to-heat-lane', swimresultId, heatId, lane),
    swapLanes: (resultIdA: number, heatIdA: number, laneA: number, resultIdB: number, heatIdB: number, laneB: number) =>
      ipcRenderer.invoke('db:swap-lanes', resultIdA, heatIdA, laneA, resultIdB, heatIdB, laneB),
    removeRelayFromHeat: (relayId: number) =>
      ipcRenderer.invoke('db:remove-relay-from-heat', relayId),
    assignRelayToHeatLane: (relayId: number, heatId: number, lane: number) =>
      ipcRenderer.invoke('db:assign-relay-to-heat-lane', relayId, heatId, lane),
    swapRelayLanes: (relayIdA: number, heatIdA: number, laneA: number, relayIdB: number, heatIdB: number, laneB: number) =>
      ipcRenderer.invoke('db:swap-relay-lanes', relayIdA, heatIdA, laneA, relayIdB, heatIdB, laneB),
    addLateEntry: (athleteId: number, eventId: number, heatId: number, lane: number, entryTime: number | null) =>
      ipcRenderer.invoke('db:add-late-entry', athleteId, eventId, heatId, lane, entryTime),
    getAvailableAthletesForEvent: (eventId: number) =>
      ipcRenderer.invoke('db:available-athletes-for-event', eventId),
    getAvailableRelayTeamsForEvent: (eventId: number) =>
      ipcRenderer.invoke('db:available-relay-teams-for-event', eventId),
    saveAthlete: (athlete: unknown) =>
      ipcRenderer.invoke('db:save-athlete', athlete),
    setAthleteClub: (athleteId: number, clubId: number) =>
      ipcRenderer.invoke('db:set-athlete-club', athleteId, clubId),
    deleteAthlete: (athleteId: number) =>
      ipcRenderer.invoke('db:delete-athlete', athleteId),
    flushMeet: () =>
      ipcRenderer.invoke('db:flush-meet'),
    getMeetInfo: () =>
      ipcRenderer.invoke('db:get-meet-info'),
    getCombinedResults: (selectedEventIds: number[]) =>
      ipcRenderer.invoke('db:get-combined-results', selectedEventIds),
    getBeachNumberReport: () =>
      ipcRenderer.invoke('db:get-beach-number-report'),
    getEntriesByEvent: (selectedEventIds: number[]) =>
      ipcRenderer.invoke('db:get-entries-by-event', selectedEventIds),
    getPointStandings: (selectedEventIds: number[]) =>
      ipcRenderer.invoke('db:get-point-standings', selectedEventIds),
    getResultsList: (selectedEventIds: number[]) =>
      ipcRenderer.invoke('db:get-results-list', selectedEventIds),
    getBrokenRecords: (eventId: number) =>
      ipcRenderer.invoke('db:get-broken-records', eventId),
    getBrokenRecordsReport: (eventIds: number[]) =>
      ipcRenderer.invoke('db:get-broken-records-report', eventIds),
    // Finals
    getFinalEvents: () =>
      ipcRenderer.invoke('db:get-final-events'),
    getFinalCandidates: (finalEventId: number) =>
      ipcRenderer.invoke('db:get-final-candidates', finalEventId),
    setQualification: (finalEventId: number, athleteId: number, qualCode: string | null, noAdvance: boolean) =>
      ipcRenderer.invoke('db:set-qualification', finalEventId, athleteId, qualCode, noAdvance),
    autoQualify: (finalEventId: number, ageGroupId?: number | null) =>
      ipcRenderer.invoke('db:auto-qualify', finalEventId, ageGroupId),
    clearFinalSeeding: (finalEventId: number, ageGroupId?: number | null) =>
      ipcRenderer.invoke('db:clear-final-seeding', finalEventId, ageGroupId),
    seedFinals: (finalEventId: number, ageGroupId?: number | null) =>
      ipcRenderer.invoke('db:seed-finals', finalEventId, ageGroupId),
    transferMasters: (dryRun: boolean) =>
      ipcRenderer.invoke('db:transfer-masters', dryRun),
  },
  pg: {
    connect: (config: { host: string; port: number; database: string; user: string; password: string }) =>
      ipcRenderer.invoke('pg:connect', config),
    disconnect: () =>
      ipcRenderer.invoke('pg:disconnect'),
    status: () =>
      ipcRenderer.invoke('pg:status'),
    fingerprint: () =>
      ipcRenderer.invoke('db:fingerprint'),
    onConnectPg: (cb: () => void) => {
      ipcRenderer.on('menu:connect-pg', cb)
      return () => { ipcRenderer.removeListener('menu:connect-pg', cb) }
    },
    onDisconnectPg: (cb: () => void) => {
      ipcRenderer.on('menu:disconnect-pg', cb)
      return () => { ipcRenderer.removeListener('menu:disconnect-pg', cb) }
    },
  },
  report: {
    previewPdf: (html: string, headerInfo: unknown) =>
      ipcRenderer.invoke('report:preview-pdf', html, headerInfo),
    saveHtml: (html: string, fileName?: string) =>
      ipcRenderer.invoke('report:save-html', html, fileName),
    savePdf: (html: string, headerInfo: unknown, fileName?: string) =>
      ipcRenderer.invoke('report:save-pdf', html, headerInfo, fileName),
    print: (html: string, headerInfo: unknown) =>
      ipcRenderer.invoke('report:print', html, headerInfo),
  },
  timing: {
    saveScan: (data: {
      eventNumber: number; swimEventId: number; heatNumber: number; lane: number;
      barcodeRaw: string; imageBase64: string
    }) => ipcRenderer.invoke('timing:save-scan', data),
    getScanSummary: () =>
      ipcRenderer.invoke('timing:get-scan-summary'),
    getScansForProcessing: (filter: string) =>
      ipcRenderer.invoke('timing:get-scans-for-processing', filter),
    runOcr: (scanId: number, engine: string) =>
      ipcRenderer.invoke('timing:run-ocr', scanId, engine),
    validateScan: (
      scanId: number, time1: string, timeMs1: number | null, time2: string, timeMs2: number | null,
      target?: { eventNumber: number; swimEventId: number; heatNumber: number; lane: number },
      flag?: { status: 'DNS' | 'DNF' | 'DSQ'; dsqCode?: string | null },
    ) => ipcRenderer.invoke('timing:validate-scan', scanId, time1, timeMs1, time2, timeMs2, target, flag),
    findBlankTargets: (eventNumber: number, heatNumber: number, lane: number) =>
      ipcRenderer.invoke('timing:find-blank-targets', eventNumber, heatNumber, lane),
    findBlankAlternatives: (eventNumber: number, heatNumber: number, lane: number) =>
      ipcRenderer.invoke('timing:find-blank-alternatives', eventNumber, heatNumber, lane),
    getEventLabels: () => ipcRenderer.invoke('timing:get-event-labels'),
    generateBlankSheets: (pageCount?: number) =>
      ipcRenderer.invoke('timing:generate-blank-sheets', pageCount),
    markError: (scanId: number, notes: string) =>
      ipcRenderer.invoke('timing:mark-error', scanId, notes),
    generateSheets: (eventIds: number[], lang?: string) =>
      ipcRenderer.invoke('timing:generate-sheets', eventIds, lang),
    generatePositionSheets: (eventIds: number[], lang?: string) =>
      ipcRenderer.invoke('timing:generate-position-sheets', eventIds, lang),
    generateMarshallingSheets: (eventIds: number[], lang?: string) =>
      ipcRenderer.invoke('timing:generate-marshalling-sheets', eventIds, lang),
    getGeminiKey: () =>
      ipcRenderer.invoke('timing:get-gemini-key'),
    setGeminiKey: (freeKey: string | null, paidKey: string | null) =>
      ipcRenderer.invoke('timing:set-gemini-key', freeKey, paidKey),
    clearAllScans: () =>
      ipcRenderer.invoke('timing:clear-all-scans'),
    setGeminiBackground: (enabled: boolean) =>
      ipcRenderer.invoke('timing:set-gemini-background', enabled),
    getGeminiBackground: () =>
      ipcRenderer.invoke('timing:get-gemini-background'),
  },
  file: {
    openLxfDialog: () =>
      ipcRenderer.invoke('file:open-lenex-dialog'),
    importLenex: (path: string, lang?: string) =>
      ipcRenderer.invoke('file:import-lenex', path, lang),
    exportMeetLenex: () =>
      ipcRenderer.invoke('file:export-meet-lenex'),
    exportLenexResults: () =>
      ipcRenderer.invoke('file:export-lenex-results'),
    saveSMB: () =>
      ipcRenderer.invoke('file:save-smb'),
    restoreSMB: () =>
      ipcRenderer.invoke('file:restore-smb'),
    newMeet: (meetType?: string, lang?: string) =>
      ipcRenderer.invoke('file:new-meet', meetType, lang),
    onMeetTypeChanged: (cb: (meetType: string) => void) => {
      const handler = (_e: unknown, meetType: string) => cb(meetType)
      ipcRenderer.on('file:meet-type-changed', handler)
      return () => { ipcRenderer.removeListener('file:meet-type-changed', handler) }
    },
  },
  dialogs: {
    // Synchronous on purpose: they stand in for window.alert/confirm, which
    // block. See 'dialog:*-sync' in main/index.ts for why they exist.
    alert: (message: string): boolean =>
      ipcRenderer.sendSync('dialog:alert-sync', message),
    confirm: (message: string, okLabel: string, cancelLabel: string): boolean =>
      ipcRenderer.sendSync('dialog:confirm-sync', message, okLabel, cancelLabel),
  },
  live: {
    getStatus: () =>
      ipcRenderer.invoke('live:get-status'),
    announce: (payload: { type: 'call_to_marshall' | 'call_to_scratch'; event_id: number; event_number: number; event_name: string; gender: string }) =>
      ipcRenderer.invoke('live:announce', payload),
  },
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore
  window.api = api
}
