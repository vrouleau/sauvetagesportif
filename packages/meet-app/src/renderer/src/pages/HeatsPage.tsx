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

import React, { useState, useRef, useEffect } from 'react'
import { type HeatListEvent, type HeatListSession, type Heat, type LaneEntry } from '../data/mockData'
import { useLang } from '@shared/context/LangContext'
import { parseSingleTime, parseLooseTimeInput, displayToMs, msToDisplay } from '@shared/logic/timeFormat'
import { eventDisplayName } from '@shared/logic/eventName'
/** Late-entry search: does the typed text match one of these beach numbers? (case and spaces ignored, partial ok) */
function matchesBeachNumber(query: string, numbers: Array<string | undefined>): boolean {
  const q = query.replace(/\s+/g, '').toLowerCase()
  if (!q) return false
  return numbers.some((n) => !!n && n.replace(/\s+/g, '').toLowerCase().includes(q))
}

interface HeatState {
  [heatId: number]: LaneEntry[]
}

interface QuantumResultEntry {
  lane: number
  swimtime: string
  reactiontime: number | null
  status: string
  splits: Array<{ distance: number; swimtime: string }>
  backuptimes?: [string, string, string]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const quantumApi = () => (window as any).api?.quantum
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const omnisportApi = () => (window as any).api?.omnisport
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dbApi = () => (window as any).api?.db

// A relay row shares swimresultId=0 across every team, so lane-diffing code
// that needs a unique key per entry (drag/drop across heats) must use this instead.
function entryKey(e: LaneEntry): string {
  return e.relayId != null ? `r${e.relayId}` : `s${e.swimresultId}`
}

/** "Série 3", or for a final heat "Finale A, 15-18" / "Final A, 15-18" (Splash's naming). */
function heatDisplayName(
  heat: { number: number; finalCode?: string; ageGroupName?: string },
  heatLabel: string,
  lang: string,
): string {
  if (!heat.finalCode) return `${heatLabel} ${heat.number}`
  const word = lang === 'en' ? 'Final' : 'Finale'
  return `${word} ${heat.finalCode}${heat.ageGroupName ? `, ${heat.ageGroupName}` : ''}`
}

// Splash Meet Manager BACKUPMAXDELTA default (300 ms = 0.30 s)
const BACKUP_MAX_DELTA_MS = 300

function isBackupDeltaExceeded(finalMs: number | null, backupTime?: string): boolean {
  if (finalMs == null || finalMs <= 0) return false
  const backupMs = displayToMs(backupTime)
  return backupMs != null && backupMs > 0 && Math.abs(backupMs - finalMs) > BACKUP_MAX_DELTA_MS
}

function hasBackupTimeGap(finalTime?: string, backupTimes?: (string | undefined)[]): boolean {
  const finalMs = displayToMs(finalTime)
  if (finalMs == null || finalMs <= 0 || !backupTimes?.length) return false
  return backupTimes.some((b) => isBackupDeltaExceeded(finalMs, b))
}

/** Rows of the split table: each interim split, then the final time at the event distance. */
function buildSplitRows(
  entry: LaneEntry | undefined,
  eventDistance: number | undefined,
): Array<{ distance: number; time: string; delta?: string; isFinal: boolean }> {
  if (!entry) return []
  const rows: Array<{ distance: number; time: string; delta?: string; isFinal: boolean }> = []
  let prevMs = 0
  const push = (distance: number, time: string, isFinal: boolean) => {
    const ms = displayToMs(time)
    rows.push({ distance, time, delta: ms != null ? msToDisplay(ms - prevMs) : undefined, isFinal })
    if (ms != null) prevMs = ms
  }
  const splits = Object.entries(entry.splitTimes ?? {})
    .map(([d, t]) => [Number(d), t] as const)
    .sort((a, b) => a[0] - b[0])
  for (const [d, t] of splits) if (!eventDistance || d < eventDistance) push(d, t, false)
  if (entry.finalTime && eventDistance && entry.status !== 'DNS' && entry.status !== 'DNF') push(eventDistance, entry.finalTime, true)
  return rows
}

/** `reactionTimeSecs` undefined = keep the lane's stored reaction time (manual edits);
 *  null = clear it; a number = set it (timing system). */
function saveEntryResult(
  entry: LaneEntry,
  finalTime: string | undefined,
  reactionTimeSecs: number | null | undefined,
  status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null,
  splits: Record<number, string> | undefined,
  dsqItemId?: number | null,
  onFirstResult?: () => void,
) {
  const api = dbApi()
  if (!api) return
  if (reactionTimeSecs === undefined) reactionTimeSecs = entry.reactionTime ? entry.reactionTime / 1000 : null
  const p = entry.relayId
    ? api.saveRelayResult(entry.relayId, finalTime, reactionTimeSecs, status, splits, dsqItemId)
    : entry.swimresultId
      ? api.saveResult(entry.swimresultId, finalTime, reactionTimeSecs, status, splits, dsqItemId)
      : undefined
  if (p) {
    p.then(() => { if (finalTime || status) onFirstResult?.() }).catch(console.error)
  }
}

// ── DSQ Searchable Dropdown ───────────────────────────────────────────────────

function DsqSearchDropdown({ items, value, onChange, disabled, eventType }: {
  items: Array<{ dsqitemid: number; code: string; name: string; options?: string }>
  value: number | null
  onChange: (id: number | null) => void
  disabled: boolean
  eventType?: 'INDIVIDUAL' | 'RELAY'
}) {
  const [search, setSearch] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const [openUpward, setOpenUpward] = useState(false)
  const [highlightIndex, setHighlightIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const dsqInputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  const isDisabled = disabled || !items || items.length === 0

  // Filter items by event type (INDIVIDUAL or RELAY). `options` here is our dsqitem.appliesto tag
  // ("I"/"R"/"IR", see src/main/dsqCodes.ts); empty (e.g. codes from a Splash backup) = all events.
  const typeFiltered = !isDisabled && eventType
    ? items.filter(d => !d.options || d.options.includes(eventType) || d.options.includes(eventType.charAt(0)))
    : (items || [])

  // Further filter by keyboard search
  const filteredItems = search.trim()
    ? typeFiltered.filter(d => {
        const q = search.toLowerCase()
        return d.code.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)
      })
    : typeFiltered

  const selectedItem = items?.find(d => d.dsqitemid === value)
  const displayValue = selectedItem ? `${selectedItem.code} — ${selectedItem.name}` : ''

  // Close dropdown on outside click
  useEffect(() => {
    if (isDisabled) return
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false)
        setSearch('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isDisabled])

  // Scroll highlighted item into view
  useEffect(() => {
    if (isOpen && listRef.current) {
      const el = listRef.current.children[highlightIndex] as HTMLElement | undefined
      el?.scrollIntoView({ block: 'nearest' })
    }
  }, [highlightIndex, isOpen])

  if (isDisabled) {
    return <input className="flex-1 border border-gray-300 px-1 py-0.5 bg-gray-100 text-xs rounded h-6" disabled />
  }

  function handleSelect(id: number | null) {
    onChange(id)
    setIsOpen(false)
    setSearch('')
  }

  // Dropdown is ~max-h-48 (192px) + margin; open upward if there isn't room below
  // the input but there is above, so the list doesn't run off the bottom of the window.
  const DROPDOWN_HEIGHT_ESTIMATE = 200
  function openDropdown() {
    const rect = containerRef.current?.getBoundingClientRect()
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom
      const spaceAbove = rect.top
      setOpenUpward(spaceBelow < DROPDOWN_HEIGHT_ESTIMATE && spaceAbove > spaceBelow)
    }
    setIsOpen(true)
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        openDropdown()
        setHighlightIndex(0)
      }
      return
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlightIndex(i => Math.min(i + 1, filteredItems.length - 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightIndex(i => Math.max(i - 1, 0))
        break
      case 'Enter':
        e.preventDefault()
        if (filteredItems[highlightIndex]) {
          handleSelect(filteredItems[highlightIndex].dsqitemid)
        }
        break
      case 'Escape':
        e.preventDefault()
        setIsOpen(false)
        setSearch('')
        break
    }
  }

  return (
    <div ref={containerRef} className="flex-1 relative">
      <input
        ref={dsqInputRef}
        type="text"
        className="w-full border border-gray-300 px-1 py-0.5 bg-white text-xs rounded h-6"
        placeholder={displayValue || '— Sélectionner un code DQ —'}
        value={isOpen ? search : displayValue}
        onFocus={() => { openDropdown(); setSearch(''); setHighlightIndex(0) }}
        onChange={(e) => { setSearch(e.target.value); setHighlightIndex(0) }}
        onKeyDown={handleKeyDown}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-autocomplete="list"
        role="combobox"
      />
      {value && !isOpen && (
        <button
          className="absolute right-1 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs leading-none"
          onClick={(e) => { e.stopPropagation(); handleSelect(null) }}
          aria-label="Clear selection"
        >
          ✕
        </button>
      )}
      {isOpen && (
        <ul
          ref={listRef}
          role="listbox"
          className={`absolute z-50 left-0 right-0 max-h-48 overflow-y-auto bg-white border border-gray-300 rounded shadow-lg text-xs ${
            openUpward ? 'bottom-full mb-0.5' : 'top-full mt-0.5'
          }`}
        >
          {filteredItems.length === 0 ? (
            <li className="px-2 py-1 text-gray-400 italic">Aucun résultat</li>
          ) : (
            filteredItems.map((d, i) => (
              <li
                key={d.dsqitemid}
                role="option"
                aria-selected={d.dsqitemid === value}
                className={`px-2 py-1 cursor-pointer truncate ${
                  i === highlightIndex ? 'bg-blue-100 text-blue-900' : ''
                } ${d.dsqitemid === value ? 'font-semibold' : ''}`}
                onMouseEnter={() => setHighlightIndex(i)}
                onClick={() => handleSelect(d.dsqitemid)}
              >
                {d.code} — {d.name.length > 80 ? d.name.slice(0, 80) + '…' : d.name}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}

// ── HeatsPage ─────────────────────────────────────────────────────────────────

// Cascade position survives leaving and re-entering the tab (the page unmounts on tab switch)
const savedNav: {
  sessions: Set<number>
  events: Set<number>
  heatId: number | null
  eventId: number | null
  sessionId: number | null
  lane: number | null
} = { sessions: new Set(), events: new Set(), heatId: null, eventId: null, sessionId: null, lane: null }

export default function HeatsPage({
  refreshKey = 0,
  meetType = 'POOL',
  onExportResults,
  onTimingStatusChange,
}: {
  refreshKey?: number
  meetType?: string
  onExportResults?: () => void
  onTimingStatusChange?: (connected: boolean, label: string, active: boolean) => void
}) {
  const { t, lang } = useLang()
  const isBeach = meetType === 'BEACH'

  const [sessions, setSessions] = useState<HeatListSession[]>([])
  const [heatData, setHeatData] = useState<HeatState>({})
  const [loading, setLoading] = useState(true)
  const [effEditEventId, setEffEditEventId] = useState<number | null>(null)
  const [effEditValue, setEffEditValue] = useState('')

  const [expandedSessions, setExpandedSessions] = useState<Set<number>>(() => new Set(savedNav.sessions))
  const [expandedEvents, setExpandedEvents] = useState<Set<number>>(() => new Set(savedNav.events))
  const [selectedHeatId, setSelectedHeatId] = useState<number | null>(savedNav.heatId)
  const [selectedEventId, setSelectedEventId] = useState<number | null>(savedNav.eventId)
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(savedNav.sessionId)
  const [editingLane, setEditingLane] = useState<number | null>(null)
  const [editValue, setEditValue] = useState('')
  const [selectedLane, setSelectedLane] = useState<number | null>(savedNav.lane)
  useEffect(() => {
    savedNav.sessions = expandedSessions
    savedNav.events = expandedEvents
    savedNav.heatId = selectedHeatId
    savedNav.eventId = selectedEventId
    savedNav.sessionId = selectedSessionId
    savedNav.lane = selectedLane
  }, [expandedSessions, expandedEvents, selectedHeatId, selectedEventId, selectedSessionId, selectedLane])
  const [, setDsqCode] = useState('')
  const [dsqReason, setDsqReason] = useState('')
  const [dsqItems, setDsqItems] = useState<Array<{ dsqitemid: number; code: string; name: string; options?: string }>>([])
  const [dsqOverrideId, setDsqOverrideId] = useState<number | null>(null)
  const [dsqOverrideLane, setDsqOverrideLane] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Timing console state (Swiss Timing Quantum or Daktronics OmniSport 2000)
  const [timingConsole, setTimingConsole] = useState<'quantum' | 'daktronics'>(() =>
    localStorage.getItem('timing-console-type') === 'daktronics' ? 'daktronics' : 'quantum',
  )
  const [quantumTransport, setQuantumTransport] = useState<'file' | 'tcp'>(() =>
    localStorage.getItem('quantum-transport') === 'tcp' ? 'tcp' : 'file',
  )
  const [quantumFolder, setQuantumFolder] = useState(() => localStorage.getItem('quantum-folder') || 'C:\\quantum')
  const [quantumHost, setQuantumHost] = useState(() => localStorage.getItem('quantum-host') || '')
  const [omnisportTransport, setOmnisportTransport] = useState<'serial' | 'udp'>(() =>
    localStorage.getItem('omnisport-transport') === 'udp' ? 'udp' : 'serial',
  )
  const [omnisportSerialPath, setOmnisportSerialPath] = useState(() => localStorage.getItem('omnisport-serial-path') || 'COM1')
  const [serialPorts, setSerialPorts] = useState<Array<{ path: string; friendlyName?: string; manufacturer?: string }>>([])
  const [omnisportHost, setOmnisportHost] = useState(() => localStorage.getItem('omnisport-host') || '127.0.0.1:5002')
  const [omnisportMeetFiles, setOmnisportMeetFiles] = useState<Array<{ raw: string; label: string }>>([])
  const [omnisportMeetFile, setOmnisportMeetFile] = useState('')
  const [omnisportFirstLane, setOmnisportFirstLane] = useState<0 | 1>(() =>
    localStorage.getItem('omnisport-first-lane') === '0' ? 0 : 1,
  )
  const [uploadScheduleState, setUploadScheduleState] = useState<'idle' | 'uploading' | 'ok' | 'err'>('idle')
  const [quantumConnected, setQuantumConnected] = useState(false)
  const [timingActive, setTimingActive] = useState(false)
  const [quantumVersion, setQuantumVersion] = useState('')
  const [quantumSession, setQuantumSession] = useState<{ id: number; number: number; name: string } | null>(null)
  const timingStatusHydratedRef = useRef(false)
  const onTimingStatusChangeRef = useRef(onTimingStatusChange)
  onTimingStatusChangeRef.current = onTimingStatusChange

  useEffect(() => {
    if (!timingStatusHydratedRef.current) return
    onTimingStatusChangeRef.current?.(quantumConnected, quantumVersion, timingActive)
  }, [quantumConnected, quantumVersion, timingActive])
  const [sendQuantumState, setSendQuantumState] = useState<'idle' | 'sent'>('idle')
  const [fetchQuantumState, setFetchQuantumState] = useState<'idle' | 'pending' | 'changed' | 'unchanged' | 'none'>('idle')
  const [autoFollowQuantum, setAutoFollowQuantum] = useState(false)
  const autoFollowQuantumRef = useRef(false)
  const [autoPollOmnisport, setAutoPollOmnisport] = useState(false)
  const fetchPendingRef = useRef(false)
  const quantumFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [generating, setGenerating] = useState(false)
  const selectedHeatIdRef = useRef(selectedHeatId)
  const validatedHeatIdsRef = useRef<Set<number>>(new Set())

  const stampEffectiveTimeForHeat = (heatId: number) => {
    const now = new Date()
    const hhmm = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`
    setSessions((prev) => {
      let changed = false
      const next = prev.map((s) => ({
        ...s,
        events: s.events.map((ev) => {
          if (ev.effectiveTime || !ev.heats.some((h) => h.id === heatId)) return ev
          changed = true
          return { ...ev, effectiveTime: hhmm }
        }),
      }))
      return changed ? next : prev
    })
  }

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; lane: number; entry: LaneEntry | null } | null>(null)

  // Late entry dialog state
  const [lateEntryDialog, setLateEntryDialog] = useState<{ lane: number } | null>(null)
  const [lateSearchQuery, setLateSearchQuery] = useState('')
  const [athletes, setAthletes] = useState<Array<{ id: number; lastName: string; firstName: string; clubCode: string; clubName: string; nation: string; entryTime: string | undefined; beachNumber?: string }>>([])
  const [relayTeams, setRelayTeams] = useState<Array<{
    id: number; teamName: string; clubCode: string; clubName: string; category: string; entryTime: string | undefined
    members: Array<{ position: number; lastName: string; beachNumber?: string }>
  }>>([])

  // Drag state
  const [dragSource, setDragSource] = useState<{ heatId: number; lane: number; entry: LaneEntry } | null>(null)
  const [dragOverLane, setDragOverLane] = useState<number | null>(null)
  const dragHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Resizable splitter state
  const [topPanelHeight, setTopPanelHeight] = useState<number | null>(null) // px, null = use default 38%
  const [bottomPanelHeight, setBottomPanelHeight] = useState<number | null>(null) // px, null = use default 80px
  const mainContainerRef = useRef<HTMLDivElement>(null)
  const heatSectionRef = useRef<HTMLDivElement>(null)
  const splitterDrag = useRef<{ type: 'top' | 'bottom'; startY: number; startSize: number } | null>(null)

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!splitterDrag.current) return
      const delta = e.clientY - splitterDrag.current.startY
      if (splitterDrag.current.type === 'top') {
        const newHeight = Math.max(80, splitterDrag.current.startSize + delta)
        setTopPanelHeight(newHeight)
      } else {
        // bottom splitter: dragging up increases bottom panel height
        const newHeight = Math.max(60, splitterDrag.current.startSize - delta)
        setBottomPanelHeight(newHeight)
      }
    }
    function onMouseUp() {
      if (splitterDrag.current) {
        splitterDrag.current = null
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  function startTopSplitterDrag(e: React.MouseEvent) {
    e.preventDefault()
    const el = mainContainerRef.current?.querySelector('[data-panel="top"]') as HTMLElement | null
    if (!el) return
    splitterDrag.current = { type: 'top', startY: e.clientY, startSize: el.getBoundingClientRect().height }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  function startBottomSplitterDrag(e: React.MouseEvent) {
    e.preventDefault()
    const el = mainContainerRef.current?.querySelector('[data-panel="bottom"]') as HTMLElement | null
    if (!el) return
    splitterDrag.current = { type: 'bottom', startY: e.clientY, startSize: el.getBoundingClientRect().height }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  // Derived flat list of all events (for Quantum schedule)
  const heatListEvents: HeatListEvent[] = sessions.flatMap(s => s.events)

  // ── Load data from DB ──────────────────────────────────────────────────────

  useEffect(() => {
    setLoading(true)
    const api = dbApi()
    if (!api) { setLoading(false); return }
    api.getHeatListSessions().then((sess: HeatListSession[]) => {
      setSessions(sess)
      const state: HeatState = {}
      sess.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => { state[h.id] = h.entries.map((e) => ({ ...e })) })))
      setHeatData(state)
      // Keep the restored cascade (expanded nodes + selection) — only drop ids that no longer exist
      const sessionIds = new Set(sess.map((s) => s.id))
      const eventIds = new Set(sess.flatMap((s) => s.events.map((ev) => ev.id)))
      setExpandedSessions((prev) => new Set([...prev].filter((id) => sessionIds.has(id))))
      setExpandedEvents((prev) => new Set([...prev].filter((id) => eventIds.has(id))))
      setLoading(false)
    }).catch(() => setLoading(false))
    // Load DSQ catalog
    api.getDsqItems?.().then((items: any[]) => setDsqItems(items || [])).catch(() => {})
  }, [refreshKey])

  // ── Refs sync ──────────────────────────────────────────────────────────────

  useEffect(() => { if (editingLane !== null && inputRef.current) { inputRef.current.focus(); inputRef.current.select() } }, [editingLane])
  useEffect(() => { selectedHeatIdRef.current = selectedHeatId }, [selectedHeatId])
  useEffect(() => {
    const ids = new Set<number>()
    for (const s of sessions) {
      for (const ev of s.events) {
        for (const h of ev.heats) {
          if (h.status === 'validated') ids.add(h.id)
        }
      }
    }
    validatedHeatIdsRef.current = ids
  }, [sessions])

  // ── Timing console events (Quantum & Daktronics OmniSport 2000) ───────────

  useEffect(() => {
    const qApi = quantumApi()
    const oApi = omnisportApi()

    const applyTimingResult = (result: { heatId: number; results: QuantumResultEntry[]; persisted?: boolean; changed?: boolean }) => {
      const hid = result.heatId || selectedHeatIdRef.current
      if (!hid) return
      if (validatedHeatIdsRef.current.has(hid)) {
        if (fetchPendingRef.current) {
          fetchPendingRef.current = false
          setFetchQuantumState('unchanged')
        }
        return
      }
      let anyChanged = false
      let anyStamped = false
      setHeatData((prev) => {
        const lanes = (prev[hid] ?? []).map((e) => {
          const r = result.results.find((x) => x.lane === e.lane)
          if (!r) return e
          // Console sends HH:MM:SS.cc ("00:00:31.25") → our M:SS.cc / SS.cc
          const fmt = (t: string) => msToDisplay(displayToMs(t) ?? 0)
          const splitTimes: Record<number, string> = {}
          r.splits.forEach((s) => { const v = fmt(s.swimtime); if (v) splitTimes[s.distance] = v })
          // Backup buttons 1-3 → "Tps doublage"; original console swimtime → "Temps de plaque"
          const padTime = fmt(r.swimtime) || undefined
          const backupTimes = (r.backuptimes ?? ['', '', '']).map((t) => (t ? fmt(t) : undefined))
          const updated: LaneEntry = {
            ...e,
            finalTime: padTime,
            padTime,
            status: (r.status || null) as LaneEntry['status'],
            splitTimes,
            backupTimes: backupTimes.some(Boolean) ? backupTimes : undefined,
            reactionTime: r.reactiontime != null ? Math.round(r.reactiontime * 1000) : undefined,
          }
          if (
            updated.finalTime !== e.finalTime ||
            updated.padTime !== e.padTime ||
            updated.status !== e.status ||
            updated.reactionTime !== e.reactionTime ||
            JSON.stringify(updated.splitTimes) !== JSON.stringify(e.splitTimes ?? {}) ||
            JSON.stringify(updated.backupTimes) !== JSON.stringify(e.backupTimes)
          ) {
            anyChanged = true
          }
          if (updated.finalTime || updated.status) anyStamped = true
          if (!result.persisted) {
            // Fallback for older/non-persisted payloads: save from renderer
            saveEntryResult(e, updated.finalTime, r.reactiontime, updated.status ?? null, updated.splitTimes, undefined, () => stampEffectiveTimeForHeat(hid))
            const db = dbApi()
            if (db?.saveBackupTimes) {
              if (e.relayId) db.saveBackupTimes('relay', e.relayId, backupTimes, padTime ?? null).catch(console.error)
              else if (e.swimresultId) db.saveBackupTimes('swimresult', e.swimresultId, backupTimes, padTime ?? null).catch(console.error)
            }
          }
          return updated
        })
        if (result.persisted && anyStamped) {
          stampEffectiveTimeForHeat(hid)
        }
        if (fetchPendingRef.current) {
          fetchPendingRef.current = false
          const didChange = result.changed !== undefined ? result.changed : anyChanged
          setFetchQuantumState(didChange ? 'changed' : 'unchanged')
          if (quantumFeedbackTimerRef.current) clearTimeout(quantumFeedbackTimerRef.current)
          quantumFeedbackTimerRef.current = setTimeout(() => setFetchQuantumState('idle'), 2500)
        }
        return { ...prev, [hid]: lanes }
      })
    }

    const applyResultsNotFound = (label: string, reason?: string) => {
      if (fetchPendingRef.current) {
        fetchPendingRef.current = false
        setFetchQuantumState('none')
        if (quantumFeedbackTimerRef.current) clearTimeout(quantumFeedbackTimerRef.current)
        quantumFeedbackTimerRef.current = setTimeout(() => setFetchQuantumState('idle'), 2500)
      }
      alert(`${label} : aucun résultat pour cette série${reason ? ` (${reason})` : ' (pas encore chronométrée ?)'}.`)
    }

    const applyHeatStatus = ({ heatId }: { eventId: string; heatId: string; status: string }) => {
      if (!autoFollowQuantumRef.current) return
      const hid = Number(heatId)
      if (hid > 0 && hid !== selectedHeatIdRef.current) {
        const match = allHeatsRef.current.find((p) => p.heat.id === hid)
        if (match) {
          setExpandedSessions((prev) => new Set(prev).add(match.session.id))
          setExpandedEvents((prev) => new Set(prev).add(match.event.id))
        }
        setSelectedHeatId(hid)
        setSelectedEventId(null)
        setSelectedSessionId(null)
        setEditingLane(null)
      }
    }

    const cleanups: Array<() => void> = []
    if (qApi) {
      qApi.onConnected((version: string) => {
        setQuantumConnected(true)
        setQuantumVersion(version.replace('VERSION;', ''))
      })
      if (qApi.onDisconnected) {
        cleanups.push(
          qApi.onDisconnected(() => {
            setQuantumConnected(false)
            setQuantumVersion('')
          }),
        )
      }
      qApi.onResult(applyTimingResult)
      qApi.onResultsNotFound?.(() => applyResultsNotFound('Quantum'))
      qApi.onHeatStatus?.(applyHeatStatus)
    }

    if (oApi) {
      cleanups.push(
        oApi.onConnected((title: string) => {
          setQuantumConnected(true)
          setQuantumVersion(title)
        }),
        oApi.onMeetFiles((files: Array<{ raw: string; label: string }>) => {
          setOmnisportMeetFiles(files)
        }),
        oApi.onResult(applyTimingResult),
        oApi.onResultsNotFound((info: { reason?: string }) => applyResultsNotFound('Daktronics', info?.reason)),
        oApi.onHeatStatus(applyHeatStatus),
      )
    }

    let cancelled = false
    Promise.all([
      qApi?.getStatus?.() ?? Promise.resolve(null),
      oApi?.getStatus?.() ?? Promise.resolve(null),
    ]).then(([qStatus, oStatus]) => {
      if (cancelled) return
      if (oStatus?.connected || oStatus?.active) {
        setTimingConsole('daktronics')
        setTimingActive(true)
        setQuantumConnected(Boolean(oStatus.connected))
        setQuantumVersion(oStatus.connected ? (oStatus.version || 'OmniSport 2000') : '')
        setQuantumSession(oStatus.session ?? null)
        if (oStatus.meetFiles?.length) setOmnisportMeetFiles(oStatus.meetFiles)
        if (oStatus.meetFile) setOmnisportMeetFile(oStatus.meetFile)
        setAutoPollOmnisport(Boolean(oStatus.autoPoll))
      } else if (qStatus?.connected || qStatus?.active) {
        setTimingConsole('quantum')
        setTimingActive(true)
        setQuantumConnected(Boolean(qStatus.connected))
        setQuantumVersion(qStatus.connected ? (qStatus.version || '').replace('VERSION;', '') : '')
        setQuantumSession(qStatus.session ?? null)
      }
      timingStatusHydratedRef.current = true
    }).catch(() => { timingStatusHydratedRef.current = true })

    return () => {
      cancelled = true
      if (qApi) {
        qApi.removeAllListeners('quantum:connected')
        qApi.removeAllListeners('quantum:result')
        qApi.removeAllListeners('quantum:results-not-found')
        qApi.removeAllListeners('quantum:heat-status')
      }
      cleanups.forEach((fn) => fn())
    }
  }, [])

  // Scan USB-to-serial COM ports when Daktronics Serial mode is active
  const refreshSerialPorts = () => {
    omnisportApi()?.listSerialPorts?.().then((ports: Array<{ path: string; friendlyName?: string; manufacturer?: string }>) => {
      setSerialPorts(ports || [])
      if (ports?.length && !ports.some((p) => p.path === omnisportSerialPath)) {
        setOmnisportSerialPath(ports[0].path)
      }
    }).catch(() => {})
  }

  useEffect(() => {
    if (timingConsole === 'daktronics' && omnisportTransport === 'serial') {
      refreshSerialPorts()
    }
  }, [timingConsole, omnisportTransport])

  // ── Derived state ──────────────────────────────────────────────────────────

  const allHeats: { event: HeatListEvent; heat: Heat; session: HeatListSession }[] = []
  sessions.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => allHeats.push({ event: ev, heat: h, session: s }))))
  const allHeatsRef = useRef(allHeats)
  allHeatsRef.current = allHeats
  const selectedPair = allHeats.find((p) => p.heat.id === selectedHeatId)
  const selectedEvent = selectedPair?.event
  const selectedSession = selectedPair?.session
  const [brokenRecords, setBrokenRecords] = useState<
    Record<number, Array<{ code: string; listName: string; previousTime: number; holderName: string; meetDate: string | null }>>
  >({})
  useEffect(() => {
    const evId = selectedEvent?.id ?? selectedEventId
    if (!evId || isBeach) {
      setBrokenRecords({})
      return
    }
    const timer = setTimeout(() => {
      dbApi()?.getBrokenRecords?.(evId).then((m) => setBrokenRecords(m ?? {})).catch(() => {})
    }, 150)
    return () => clearTimeout(timer)
  }, [selectedEvent?.id, selectedEventId, isBeach, heatData])
  const entries = selectedHeatId !== null ? (heatData[selectedHeatId] ?? []) : []

  // Build full lane list (laneMin to laneMax) with entries or empty slots.
  // Always expand to include any seeded entries so narrowing session laneMin/laneMax
  // (or moving an entry to an outer lane) never silently hides a swimmer.
  const entryLanes = entries.map((e) => e.lane).filter((l) => Number.isFinite(l) && l >= 0)
  const sessionLaneMin = selectedSession?.laneMin ?? 1
  const sessionLaneMax = selectedSession?.laneMax ?? 8
  const laneMin = isBeach
    ? 1
    : (entryLanes.length > 0 ? Math.min(sessionLaneMin, ...entryLanes) : sessionLaneMin)
  // Beach: one row per placeholder number — at least the position limit, and every entry even
  // when a heat holds more than that (the overflow is DNS, but must stay visible to toggle)
  const positionLimit = isBeach ? (selectedEvent?.positionLimit ?? 0) : 0
  // Entries in the heat(s) of this event that are still in the running (not DNS/WDR)
  const placesInRunning = (selectedEvent?.heats ?? [])
    .flatMap((h) => heatData[h.id] ?? [])
    .filter((e) => e.status !== 'DNS' && e.status !== 'WDR').length
  const laneMax = isBeach
    ? Math.max(positionLimit, ...entryLanes, 0)
    : (entryLanes.length > 0 ? Math.max(sessionLaneMax, ...entryLanes) : sessionLaneMax)
  const allLanes: Array<{ lane: number; entry: LaneEntry | null }> = []
  for (let l = laneMin; l <= laneMax; l++) {
    const entry = entries.find((e) => e.lane === l) ?? null
    allLanes.push({ lane: l, entry })
  }

  // Beach identifier used to sort/display a lane row (lowest team member number for relays)
  const beachIdOf = (entry: LaneEntry | null): string | null => {
    if (!entry) return null
    if (entry.relayMembers && entry.relayMembers.length > 0) {
      const nums = entry.relayMembers.filter((m) => m.lastName && m.beachNumber).map((m) => m.beachNumber!)
      return nums.length > 0 ? nums.sort()[0] : null
    }
    return entry.beachNumber ?? null
  }

  // Beach heats have no meaningful lane order — sort by identifier so athletes are easy to find during the meet
  const displayLanes = isBeach
    ? [...allLanes].sort((a, b) => {
        const idA = beachIdOf(a.entry)
        const idB = beachIdOf(b.entry)
        if (idA === null && idB === null) return a.lane - b.lane
        if (idA === null) return 1
        if (idB === null) return -1
        return idA.localeCompare(idB)
      })
    : allLanes

  // Beach: the heat holds everybody registered; the rows past the last place (in the order shown,
  // DNS/WDR ones don't count) are flagged as extra until enough are taken out with "Retirer de la série"
  const extraLanes = new Set<number>()
  if (isBeach && positionLimit > 0) {
    let inRunning = 0
    for (const { lane, entry } of displayLanes) {
      if (!entry || entry.status === 'DNS' || entry.status === 'WDR') continue
      inRunning++
      if (inRunning > positionLimit) extraLanes.add(lane)
    }
  }

  const ranked = [...entries]
    .filter((e) => e.finalTime && e.status !== 'DNS' && e.status !== 'DNF' && e.status !== 'WDR' && e.status !== 'DSQ' && e.status !== 'EXH')
    .sort((a, b) => parseTimeSecs(a.finalTime!) - parseTimeSecs(b.finalTime!))
  const rankOf = (lane: number) => {
    const idx = ranked.findIndex((e) => e.lane === lane)
    return idx >= 0 ? idx + 1 : null
  }

  function parseTimeSecs(t: string): number {
    if (!t) return Infinity
    const parts = t.split(':')
    if (parts.length === 3) return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2])
    if (parts.length === 2) return parseFloat(parts[0]) * 60 + parseFloat(parts[1])
    return parseFloat(parts[0])
  }

  function formatTimeDisplay(time: string | undefined, status?: string | null): string {
    if (status === 'DNS') return t.heats.resultStatus.DNS
    if (status === 'WDR') return t.heats.resultStatus.WDR
    if (status === 'DNF') return t.heats.resultStatus.DNF
    // Pool: DSQ keeps its recorded time visible and the DSQ label goes in the rank (Position) column,
    // like Splash. Beach: the position cell is the time cell, so the label goes there.
    if (status === 'DSQ') return isBeach ? t.heats.resultStatus.DSQ : (time || t.heats.resultStatus.DSQ)
    // EXH: pool keeps showing the real time; beach shows the localized "EXH" label in place of
    // the position number (the underlying value stays on entry.finalTime either way, still editable).
    if (status === 'EXH') return isBeach ? t.heats.resultStatus.EXH : (time || '')
    if (!time) return ''
    return time
  }

  // ── Time parsing ────────────────────────────────────────────────────────────
  // parseSingleTime/parseLooseTimeInput (imported) live in shared-ui/src/logic/timeFormat.ts.
  // Beach mode (integer position, not a time) is page-specific and handled here.

  function parseTimeInput(raw: string): string | null {
    const trimmed = raw.trim()
    if (!trimmed) return null

    // Beach mode: validate as integer position (1, 2, 3, ...)
    if (isBeach) {
      const n = parseInt(trimmed, 10)
      if (isNaN(n) || n < 1 || String(n) !== trimmed) return null
      return String(n)
    }

    return parseLooseTimeInput(trimmed)
  }

  // ── Edit handlers ──────────────────────────────────────────────────────────

  function startEdit(lane: number) {
    if (isSelectedHeatValidated) return
    const entry = entries.find((e) => e.lane === lane)
    if (!entry) return
    setSelectedLane(lane)
    setEditingLane(lane)

    if (isBeach) {
      // Pre-fill with next available position if cell is empty
      if (!entry.finalTime) {
        const usedPositions = entries
          .filter(e => e.finalTime && !e.status)
          .map(e => parseInt(e.finalTime!, 10))
          .filter(n => !isNaN(n))
        const nextPos = usedPositions.length > 0 ? Math.max(...usedPositions) + 1 : 1
        setEditValue(positionLimit > 0 && nextPos > positionLimit ? '' : String(nextPos))
      } else {
        setEditValue(entry.finalTime)
      }
    } else {
      setEditValue(entry.finalTime ?? '')
    }
  }

  function saveEdit(lane: number) {
    const parsed = parseTimeInput(editValue)

    // Beach validation: swap on duplicate, no gaps in final sequence
    if (isBeach && parsed) {
      const pos = parseInt(parsed, 10)
      const otherEntries = entries.filter(e => e.lane !== lane && e.finalTime && !e.status)
      const otherPositions = otherEntries.map(e => ({ lane: e.lane, pos: parseInt(e.finalTime!, 10) })).filter(p => !isNaN(p.pos))

      // Max allowed = number of athletes that will have a position after this edit
      const totalWithPosition = otherPositions.length + 1 // others + this one
      if (pos > totalWithPosition) {
        setEditingLane(null)
        return
      }
      // A final holds at most `positionLimit` places (maxentries): no position beyond it
      if (positionLimit > 0 && pos > positionLimit) {
        alert(t.heats.positionOverLimit(positionLimit))
        setEditingLane(null)
        return
      }

      // Duplicate? Overwriting a filled cell swaps the two positions; filling a
      // previously empty cell instead cascades the contiguous run of positions
      // from `pos` onward up by one, so inserting a missed result doesn't
      // clobber whoever already held that number.
      const conflict = otherPositions.find(p => p.pos === pos)
      if (conflict) {
        const currentEntry = entries.find(e => e.lane === lane)
        const currentPos = currentEntry?.finalTime ?? null

        if (currentPos !== null) {
          // Swap: give the conflicting athlete our old position
          setHeatData((prev) => {
            if (selectedHeatId === null) return prev
            const updated = (prev[selectedHeatId] ?? []).map((e) => {
              if (e.lane === lane) {
                const next: LaneEntry = { ...e, finalTime: parsed || undefined, status: null }
                saveEntryResult(next, next.finalTime, undefined, null, next.splitTimes, undefined, () => stampEffectiveTimeForHeat(selectedHeatId))
                return next
              }
              if (e.lane === conflict.lane) {
                const next: LaneEntry = { ...e, finalTime: currentPos || undefined, status: null }
                saveEntryResult(next, next.finalTime, undefined, null, next.splitTimes, undefined, () => stampEffectiveTimeForHeat(selectedHeatId))
                return next
              }
              return e
            })
            return { ...prev, [selectedHeatId]: updated }
          })
        } else {
          // Cascade: shift the unbroken run of occupied positions starting at
          // `pos` each up by one, stopping at the first gap or the end.
          const shifts = new Map<number, number>()
          let p = pos
          while (true) {
            const holder = otherPositions.find(op => op.pos === p)
            if (!holder) break
            shifts.set(holder.lane, p + 1)
            p++
          }
          // The shifted run must not push anybody past the last place
          if (positionLimit > 0 && p > positionLimit) {
            alert(t.heats.positionOverLimit(positionLimit))
            setEditingLane(null)
            return
          }
          setHeatData((prev) => {
            if (selectedHeatId === null) return prev
            const updated = (prev[selectedHeatId] ?? []).map((e) => {
              if (e.lane === lane) {
                const next: LaneEntry = { ...e, finalTime: parsed || undefined, status: null }
                saveEntryResult(next, next.finalTime, undefined, null, next.splitTimes, undefined, () => stampEffectiveTimeForHeat(selectedHeatId))
                return next
              }
              if (shifts.has(e.lane)) {
                const next: LaneEntry = { ...e, finalTime: String(shifts.get(e.lane)), status: null }
                saveEntryResult(next, next.finalTime, undefined, null, next.splitTimes, undefined, () => stampEffectiveTimeForHeat(selectedHeatId))
                return next
              }
              return e
            })
            return { ...prev, [selectedHeatId]: updated }
          })
        }
        setEditingLane(null)
        return
      }
    }

    let manualBackupTimes: (string | undefined)[] | undefined
    if (!isBeach) {
      const parts = editValue.trim().split(/[\s,]+/).filter(Boolean)
      if (parts.length >= 2) {
        const parsedParts = parts.map(p => parseSingleTime(p)).filter((t): t is string => t !== null)
        if (parsedParts.length >= 2) {
          manualBackupTimes = [parsedParts[0], parsedParts[1], parsedParts[2]]
        }
      }
    }

    setHeatData((prev) => {
      if (selectedHeatId === null) return prev
      const updated = (prev[selectedHeatId] ?? []).map((e) => {
        if (e.lane !== lane) return e
        const next: LaneEntry = {
          ...e,
          finalTime: parsed || undefined,
          status: null,
          ...(manualBackupTimes ? { backupTimes: manualBackupTimes } : {}),
        }
        // Persist to DB
        saveEntryResult(next, next.finalTime, undefined, null, next.splitTimes, undefined, () => stampEffectiveTimeForHeat(selectedHeatId))
        if (manualBackupTimes) {
          const db = dbApi()
          if (db?.saveBackupTimes) {
            if (e.relayId) db.saveBackupTimes('relay', e.relayId, manualBackupTimes).catch(console.error)
            else if (e.swimresultId) db.saveBackupTimes('swimresult', e.swimresultId, manualBackupTimes).catch(console.error)
          }
        }
        return next
      })
      return { ...prev, [selectedHeatId]: updated }
    })
    setEditingLane(null)
  }

  function handleKeyDown(e: React.KeyboardEvent, lane: number, maxLane: number) {
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      saveEdit(lane) // also closes the editor
      // Move on to the next lane that has an athlete. On the last one, just
      // stay closed: re-opening the same lane here put the stale pre-save
      // value ('' for a new time) back in the input, and the next blur saved
      // that over the time just entered.
      const nextEntry = entries
        .filter((en) => en.lane > lane && en.lane <= maxLane)
        .sort((a, b) => a.lane - b.lane)[0]
      if (!nextEntry) return
      setSelectedLane(nextEntry.lane)
      setEditingLane(nextEntry.lane)
      setEditValue(nextEntry.finalTime ?? '')
    }
    if (e.key === 'Escape') setEditingLane(null)
  }

  function setStatus(lane: number, status: 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | null) {
    if (isSelectedHeatValidated) return
    // Beach: a heat holds at most positionLimit entries in the running (not DNS/WDR) — un-marking a
    // DNS when the heat already has all its places is refused (the backend enforces it too)
    if (isBeach && positionLimit > 0 && status !== 'DNS' && status !== 'WDR') {
      const cur = entries.find((e) => e.lane === lane)
      if (cur && (cur.status === 'DNS' || cur.status === 'WDR')) {
        const present = (selectedEvent?.heats ?? [])
          .flatMap((h) => heatData[h.id] ?? [])
          .filter((e) => e.status !== 'DNS' && e.status !== 'WDR').length
        if (present >= positionLimit) {
          alert(t.heats.eventFull(positionLimit))
          return
        }
      }
    }
    setHeatData((prev) => {
      if (selectedHeatId === null) return prev
      const updated = (prev[selectedHeatId] ?? []).map((e) => {
        if (e.lane !== lane) return e
        // EXH and DSQ keep the recorded time (a DSQ time is hidden, not erased, so clearing a
        // mistaken DSQ restores it) — only DNS/DNF clear it.
        const next: LaneEntry = { ...e, status, finalTime: (status === 'DNS' || status === 'DNF' || status === 'WDR') ? undefined : e.finalTime }
        const dsqId = status === 'DSQ' ? selectedDsqItemId : null
        saveEntryResult(next, next.finalTime, undefined, next.status ?? null, next.splitTimes, dsqId, () => stampEffectiveTimeForHeat(selectedHeatId))
        return next
      })
      return { ...prev, [selectedHeatId]: updated }
    })
  }

  function toggleSession(id: number) {
    setExpandedSessions((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  function toggleEvent(id: number) {
    setExpandedEvents((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  // ── Context menu handlers ──────────────────────────────────────────────────

  function handleContextMenu(e: React.MouseEvent, lane: number, entry: LaneEntry | null) {
    if (isSelectedHeatValidated) return
    e.preventDefault()
    setContextMenu({ x: e.clientX, y: e.clientY, lane, entry })
  }

  function closeContextMenu() {
    setContextMenu(null)
  }

  async function handleRemoveFromHeat() {
    const entry = contextMenu?.entry
    if (!entry || (!entry.swimresultId && !entry.relayId) || selectedHeatId === null) return
    const api = dbApi()
    if (!api) return
    if (entry.relayId) {
      await api.removeRelayFromHeat(entry.relayId)
    } else {
      await api.removeFromHeat(entry.swimresultId)
    }
    // Update local state: remove entry from this lane
    setHeatData((prev) => {
      const updated = (prev[selectedHeatId] ?? []).filter((e) => e.lane !== contextMenu.lane)
      return { ...prev, [selectedHeatId]: updated }
    })
    closeContextMenu()
  }

  function handleAddLateEntry() {
    if (!contextMenu || selectedHeatId === null || !selectedEvent) return
    setLateEntryDialog({ lane: contextMenu.lane })
    if ((selectedEvent.relaycount ?? 1) > 1) {
      // Load relay teams created but not yet assigned to a heat
      dbApi()?.getAvailableRelayTeamsForEvent(selectedEvent.id).then((teams: typeof relayTeams) => setRelayTeams(teams ?? []))
    } else {
      // Load athletes not already seeded in this event
      dbApi()?.getAvailableAthletesForEvent(selectedEvent.id).then((aths: typeof athletes) => setAthletes(aths ?? []))
    }
    closeContextMenu()
  }

  /** Re-read sessions, heats and entries from the database (after a change made in the main process). */
  async function reloadHeatList() {
    const api = dbApi()
    if (!api) return
    const sess = await api.getHeatListSessions() as HeatListSession[]
    setSessions(sess)
    const state: HeatState = {}
    sess.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => { state[h.id] = h.entries.map((e) => ({ ...e })) })))
    setHeatData(state)
  }

  async function confirmLateEntry(id: number) {
    if (!lateEntryDialog || selectedHeatId === null || !selectedEvent) return
    const api = dbApi()
    if (!api) return

    if ((selectedEvent.relaycount ?? 1) > 1) {
      const team = relayTeams.find((t) => t.id === id)
      if (!team) return
      try {
        await api.assignRelayToHeatLane(id, selectedHeatId, lateEntryDialog.lane)
      } catch (e) {
        alert(e instanceof Error ? e.message : String(e))
        return
      }
      // Reload from the database: it knows whether the team started absent (beach, event full)
      await reloadHeatList()
    } else {
      const result = await api.addLateEntry(id, selectedEvent.id, selectedHeatId, lateEntryDialog.lane, null)
      if (!result?.ok) {
        // Refused (e.g. no admissible age category): tell the user, keep the dialog open to pick someone else
        alert(result?.error ?? 'Inscription tardive refusée')
        return
      }
      // Reload from the database: it knows the real category and birth year, and (beach) whether
      // the entry started absent because the event is already full
      await reloadHeatList()
    }
    setLateEntryDialog(null)
    setLateSearchQuery('')
  }

  // ── Drag-and-drop handlers ─────────────────────────────────────────────────

  function handleDragStart(e: React.DragEvent, heatId: number, lane: number, entry: LaneEntry) {
    if (isSelectedHeatValidated) return
    setDragSource({ heatId, lane, entry })
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', `${heatId}:${lane}`)
  }

  function handleDragOver(e: React.DragEvent, lane: number) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOverLane(lane)
  }

  function handleDragLeave() {
    setDragOverLane(null)
  }

  const dragHoverHeatRef = useRef<number | null>(null)

  function handleHeatRowDragOver(e: React.DragEvent, heatId: number) {
    if (!dragSource) return
    if (dragSource.heatId === heatId) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    // Only start timer if this is a new heat we're hovering
    if (dragHoverHeatRef.current !== heatId) {
      dragHoverHeatRef.current = heatId
      if (dragHoverTimerRef.current) clearTimeout(dragHoverTimerRef.current)
      dragHoverTimerRef.current = setTimeout(() => {
        setSelectedHeatId(heatId)
        setSelectedEventId(null)
        setSelectedSessionId(null)
        setEditingLane(null)
      }, 500)
    }
  }

  function handleHeatRowDragLeave(e: React.DragEvent, heatId: number) {
    // Only cancel if we truly left the row (not entering a child element)
    const related = e.relatedTarget as HTMLElement | null
    const current = e.currentTarget as HTMLElement
    if (related && current.contains(related)) return
    if (dragHoverHeatRef.current === heatId) {
      dragHoverHeatRef.current = null
      if (dragHoverTimerRef.current) clearTimeout(dragHoverTimerRef.current)
    }
  }

  async function handleDrop(e: React.DragEvent, targetHeatId: number, targetLane: number, targetEntry: LaneEntry | null) {
    e.preventDefault()
    setDragOverLane(null)
    if (!dragSource) return
    const api = dbApi()
    if (!api) return

    const { heatId: srcHeatId, lane: srcLane, entry: srcEntry } = dragSource

    // Don't drop on self
    if (srcHeatId === targetHeatId && srcLane === targetLane) {
      setDragSource(null)
      return
    }

    if (targetEntry) {
      // Swap two entries
      if (srcEntry.relayId || targetEntry.relayId) {
        await api.swapRelayLanes(
          srcEntry.relayId!, srcHeatId, srcLane,
          targetEntry.relayId!, targetHeatId, targetLane
        )
      } else {
        await api.swapLanes(
          srcEntry.swimresultId, srcHeatId, srcLane,
          targetEntry.swimresultId, targetHeatId, targetLane
        )
      }
      // Update local state
      const srcKey = entryKey(srcEntry)
      const targetKey = entryKey(targetEntry)
      setHeatData((prev) => {
        const next = { ...prev }
        // Update source heat
        next[srcHeatId] = (next[srcHeatId] ?? []).map((e) =>
          entryKey(e) === srcKey ? { ...targetEntry, lane: srcLane } : e
        )
        // Update target heat
        if (srcHeatId === targetHeatId) {
          next[targetHeatId] = next[targetHeatId].map((e) =>
            entryKey(e) === targetKey ? { ...srcEntry, lane: targetLane } : e
          )
        } else {
          next[targetHeatId] = (next[targetHeatId] ?? []).map((e) =>
            entryKey(e) === targetKey ? { ...srcEntry, lane: targetLane } : e
          )
        }
        return next
      })
    } else {
      // Move to empty lane
      if (srcEntry.relayId) {
        await api.assignRelayToHeatLane(srcEntry.relayId, targetHeatId, targetLane)
      } else {
        await api.assignToHeatLane(srcEntry.swimresultId, targetHeatId, targetLane)
      }
      const srcKey = entryKey(srcEntry)
      setHeatData((prev) => {
        const next = { ...prev }
        // Remove from source heat
        next[srcHeatId] = (next[srcHeatId] ?? []).filter((e) => entryKey(e) !== srcKey)
        // Add to target heat
        next[targetHeatId] = [...(next[targetHeatId] ?? []), { ...srcEntry, lane: targetLane }]
        return next
      })
    }
    setDragSource(null)
  }

  function handleDragEnd() {
    setDragSource(null)
    setDragOverLane(null)
    dragHoverHeatRef.current = null
    if (dragHoverTimerRef.current) clearTimeout(dragHoverTimerRef.current)
  }

  // ── Generate heats handler ──────────────────────────────────────────────────

  const [generateMenuOpen, setGenerateMenuOpen] = useState(false)

  async function handleGenerateHeats(scope: 'all' | 'session' | 'event') {
    setGenerateMenuOpen(false)
    let confirmMsg = t.heats.generateHeatsConfirm
    let eventId: number | undefined
    let sessionId: number | undefined

    if (scope === 'event') {
      const evId = selectedEventId || selectedEvent?.id
      if (!evId) return
      eventId = evId
    } else if (scope === 'session') {
      const sessId = selectedSessionId || selectedSession?.id
      if (!sessId) return
      sessionId = sessId
    }

    if (!window.confirm(confirmMsg)) return
    setGenerating(true)
    try {
      const api = dbApi()
      if (!api) return
      const result = await api.generateHeats(eventId, sessionId)
      // Reload heat data
      const sess = await api.getHeatListSessions() as HeatListSession[]
      setSessions(sess)
      const state: HeatState = {}
      sess.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => { state[h.id] = h.entries.map((e) => ({ ...e })) })))
      setHeatData(state)
      setSelectedHeatId(null)
      window.alert(t.heats.generateHeatsSuccess(result.heatsCreated, result.entriesAssigned))
    } catch (e) {
      console.error('Generate heats failed:', e)
    } finally {
      setGenerating(false)
    }
  }

  // Timing sheets (barcoded and blank) are now reports: Rapports tab → "Fiches chrono" / "Fiches chrono vierges"

  // Position sheets (beach) are a report too: Rapports tab → "Fiches positions"

  // ── Timing console handlers (Quantum / Daktronics OmniSport 2000) ──────────

  /** Start time of an event for the timing console start list (event time, else session time). */
  function quantumDaytime(ev: HeatListEvent): string | undefined {
    const session = sessions.find((s) => s.events.some((e) => e.id === ev.id))
    return ev.scheduledTime || session?.time
  }

  function buildTimingSchedule(sessionId?: number | null) {
    const targetEvents = sessionId != null
      ? (sessions.find((s) => s.id === sessionId)?.events ?? [])
      : heatListEvents
    return targetEvents
      .filter((ev) => !ev.isAdmin)
      .map((ev, i) => ({
        eventId: ev.id,
        eventNumber: ev.number,
        gender: ev.gender,
        distance: ev.distance,
        order: i + 1,
        round: ev.phase === 'Eliminatoire' ? 'PRE' : ev.phase === 'Finale directe' ? 'TIM' : 'FIN',
        status: ev.heats.length > 0 ? 'SEEDED' : undefined,
        daytime: quantumDaytime(ev),
        swimstyleName: ev.nameEn,
        swimstyleId: ev.swimstyleId ?? undefined,
        swimstyleCode: ev.quantumCode,
        relayCount: ev.relaycount,
        heats: ev.heats.map((h, hi) => ({
          heatId: h.id,
          heatNumber: h.number,
          heatName: heatDisplayName(h, 'Série', 'fr'),
          heatOrder: hi + 1,
          entries: (heatData[h.id] ?? h.entries).map((e) => ({
            lane: e.lane,
            athleteId: e.athleteId || e.relayId || 0,
            lastName: e.lastName,
            firstName: e.firstName,
            birthdate: e.birthYear > 0 ? `${e.birthYear}-01-01` : undefined,
            gender: ev.gender,
            nation: e.nation,
            clubCode: e.clubCode,
            clubName: e.clubName,
            entryTime: e.entryTime,
            relayMembers: e.relayMembers,
          })),
        })),
      }))
  }

  function handleSelectTimingConsole(next: 'quantum' | 'daktronics') {
    if (next === timingConsole) return
    quantumApi()?.stop?.()
    omnisportApi()?.stop?.()
    setTimingActive(false)
    setQuantumConnected(false)
    setQuantumVersion('')
    setQuantumSession(null)
    setOmnisportMeetFiles([])
    setOmnisportMeetFile('')
    setTimingConsole(next)
    localStorage.setItem('timing-console-type', next)
  }

  function handleDisconnectTimingConsole() {
    quantumApi()?.stop?.()
    omnisportApi()?.stop?.()
    setTimingActive(false)
    setQuantumConnected(false)
    setQuantumVersion('')
    setQuantumSession(null)
    setOmnisportMeetFiles([])
    setOmnisportMeetFile('')
  }

  async function handleConnectTimingConsole() {
    // Both real Splash Quantum and Daktronics operate on one active session at a time.
    const activeSessionId = selectedSessionId ?? selectedSession?.id ?? sessions[0]?.id ?? null
    const activeSession = activeSessionId != null ? sessions.find((s) => s.id === activeSessionId) ?? null : null
    const schedule = buildTimingSchedule(activeSessionId)
    if (timingConsole === 'quantum') {
      const api = quantumApi()
      if (!api) return
      setQuantumConnected(false)
      setQuantumVersion('')
      const nextSession = activeSession ? { id: activeSession.id, number: activeSession.number, name: activeSession.name } : null
      setQuantumSession(nextSession)
      if (quantumTransport === 'tcp') {
        const spec = quantumHost.trim()
        localStorage.setItem('quantum-host', spec)
        const m = spec.match(/^([^:]+):(\d+)$/)
        const host = m ? m[1] : spec
        const tcpPort = m ? parseInt(m[2], 10) : 2608
        setTimingActive(true)
        api.setSchedule(schedule)
        api.configure({ transport: 'tcp', host, tcpPort })
        api.setSession?.(nextSession)
      } else {
        if (!quantumFolder.trim()) return
        localStorage.setItem('quantum-folder', quantumFolder.trim())
        setTimingActive(true)
        api.setSchedule(schedule)
        api.configure({ transport: 'file', folder: quantumFolder.trim() })
        api.setSession?.(nextSession)
      }
    } else {
      const api = omnisportApi()
      if (!api) return
      setQuantumConnected(false)
      setQuantumVersion('')
      setQuantumSession(null)
      let res: { ok?: boolean; error?: string } | undefined
      if (omnisportTransport === 'serial') {
        const serialPath = omnisportSerialPath.trim()
        if (!serialPath) return
        localStorage.setItem('omnisport-serial-path', serialPath)
        setTimingActive(true)
        res = await api.configure({
          transport: 'serial',
          serialPath,
          baudRate: 9600,
          meetFile: omnisportMeetFile,
          firstLane: omnisportFirstLane,
          autoPoll: autoPollOmnisport,
        })
      } else {
        const spec = omnisportHost.trim()
        if (!spec) return
        localStorage.setItem('omnisport-host', spec)
        const m = spec.match(/^([^:]+):(\d+)$/)
        const host = m ? m[1] : spec
        const port = m ? parseInt(m[2], 10) : 5001
        setTimingActive(true)
        res = await api.configure({
          transport: 'udp',
          host,
          port,
          listenPort: 5001,
          meetFile: omnisportMeetFile,
          firstLane: omnisportFirstLane,
          autoPoll: autoPollOmnisport,
        })
      }
      if (res && res.ok === false) {
        alert(`Daktronics : ${res.error ?? 'erreur de connexion'}`)
        return
      }
      api.setSchedule(schedule)
      const nextSession = activeSession ? { id: activeSession.id, number: activeSession.number, name: activeSession.name } : null
      setQuantumSession(nextSession)
      api.setSession?.(nextSession)
    }
  }

  async function handleUploadOmnisportSchedule() {
    const api = omnisportApi()
    if (!api) return
    const activeSessionId = selectedSessionId ?? selectedSession?.id ?? sessions[0]?.id ?? null
    const activeSession = activeSessionId != null ? sessions.find((s) => s.id === activeSessionId) ?? null : null
    setUploadScheduleState('uploading')
    const res = await api.uploadSchedule(buildTimingSchedule(activeSessionId))
    setUploadScheduleState(res?.ok ? 'ok' : 'err')
    if (res?.ok && activeSession) {
      const nextSession = { id: activeSession.id, number: activeSession.number, name: activeSession.name }
      setQuantumSession(nextSession)
      api.setSession?.(nextSession)
    }
    if (!res?.ok) alert(`Daktronics : échec de l'envoi du programme (${res?.error ?? 'erreur'})`)
    setTimeout(() => setUploadScheduleState('idle'), 2500)
  }

  function handleSendToQuantum() {
    if (!selectedPair || !selectedEvent) return
    const api = timingConsole === 'daktronics' ? omnisportApi() : quantumApi()
    if (!api) return
    const currentEntries = (heatData[selectedHeatId!] ?? []).map((e) => ({
      lane: e.lane,
      athleteId: e.athleteId || e.relayId || 0,
      lastName: e.lastName,
      firstName: e.firstName,
      birthdate: e.birthYear > 0 ? `${e.birthYear}-01-01` : undefined,
      gender: selectedEvent.gender,
      nation: e.nation,
      clubCode: e.clubCode,
      clubName: e.clubName,
      entryTime: e.entryTime,
      relayMembers: e.relayMembers,
    }))
    api.activateHeat({
      eventId: selectedEvent.id,
      eventNumber: selectedEvent.number,
      heatId: selectedPair.heat.id,
      heatNumber: selectedPair.heat.number,
      gender: selectedEvent.gender,
      distance: selectedEvent.distance,
      round: selectedEvent.phase === 'Eliminatoire' ? 'PRE' : selectedEvent.phase === 'Finale directe' ? 'TIM' : 'FIN',
      daytime: quantumDaytime(selectedEvent),
      swimstyleName: selectedEvent.nameEn,
      swimstyleId: selectedEvent.swimstyleId ?? undefined,
      swimstyleCode: selectedEvent.quantumCode,
      relayCount: selectedEvent.relaycount,
      entries: currentEntries,
    })
    setSendQuantumState('sent')
    setTimeout(() => setSendQuantumState('idle'), 2000)
  }

  function handleFetchFromQuantum() {
    if (!selectedPair || !selectedEvent) return
    fetchPendingRef.current = true
    setFetchQuantumState('pending')
    const api = timingConsole === 'daktronics' ? omnisportApi() : quantumApi()
    api?.askResults(selectedEvent.id, selectedPair.heat.id)
  }

  const heatStatus = () => {
    const hasAll = entries.every((e) => e.finalTime || e.status)
    if (hasAll && entries.length > 0) return t.heats.statusLabel.completed
    const hasAny = entries.some((e) => e.finalTime)
    return hasAny ? t.heats.statusLabel.inProgress : t.heats.statusLabel.assigned
  }

  const selectedEntry = entries.find((e) => e.lane === selectedLane)
  const maxLane = laneMax

  // Derive DSQ item ID from entry data (or user override for current lane)
  const selectedDsqItemId = (dsqOverrideLane === selectedLane && dsqOverrideId !== null)
    ? dsqOverrideId
    : (selectedEntry?.dsqItemId ?? null)

  // ── Validation helpers ─────────────────────────────────────────────────────

  // Determine if the currently selected heat is validated (locked)
  const isSelectedHeatValidated = selectedPair?.heat.status === 'validated'

  async function handleValidate() {
    const api = dbApi()
    if (!api) return
    let res: { ok?: boolean; error?: string } | undefined
    if (selectedHeatId) {
      res = await api.validateHeat(selectedHeatId)
    } else if (selectedEventId || selectedEvent?.id) {
      res = await api.validateEvent(selectedEventId || selectedEvent!.id)
    } else if (selectedSessionId) {
      res = await api.validateSession(selectedSessionId)
    } else {
      return
    }
    // The backend refuses (e.g. beach: more entries than places) — tell the user and stop
    if (res && res.ok === false) {
      alert(res.error ?? 'Validation refused')
      return
    }
    // Reload
    const sess = await api.getHeatListSessions() as HeatListSession[]
    setSessions(sess)
    const state: HeatState = {}
    sess.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => { state[h.id] = h.entries.map((e) => ({ ...e })) })))
    setHeatData(state)
  }

  async function handleInvalidate() {
    const api = dbApi()
    if (!api) return
    if (selectedHeatId) {
      await api.invalidateHeat(selectedHeatId)
    } else if (selectedEventId || selectedEvent?.id) {
      await api.invalidateEvent(selectedEventId || selectedEvent!.id)
    } else if (selectedSessionId) {
      await api.invalidateSession(selectedSessionId)
    } else {
      return
    }
    // Reload
    const sess = await api.getHeatListSessions() as HeatListSession[]
    setSessions(sess)
    const state: HeatState = {}
    sess.forEach((s) => s.events.forEach((ev) => ev.heats.forEach((h) => { state[h.id] = h.entries.map((e) => ({ ...e })) })))
    setHeatData(state)
  }

  // ── Announcement helpers (Call to Marshall / Call to Scratch) ────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const liveApi = () => (window as any).api?.live

  // Call to Marshall: event selected, has heats with entries, no times recorded, not validated
  const canCallToMarshall = (() => {
    if (!selectedEvent) return false
    const eventHeats = selectedEvent.heats
    if (eventHeats.length === 0) return false
    // Must have entries (athletes assigned)
    const hasEntries = eventHeats.some(h => h.entries.length > 0)
    if (!hasEntries) return false
    // No times recorded yet
    const hasAnyTime = eventHeats.some(h => h.entries.some(e => e.finalTime))
    if (hasAnyTime) return false
    // Not validated
    const allValidated = eventHeats.every(h => h.status === 'validated')
    if (allValidated) return false
    return true
  })()

  // Call to Scratch: event is a Finale, heats are empty (not generated yet)
  const canCallToScratch = (() => {
    if (!selectedEvent) return false
    if (selectedEvent.phase !== 'Finale') return false
    // Heats not generated (no heats or all heats are empty)
    const hasHeatsWithEntries = selectedEvent.heats.some(h => h.entries.length > 0)
    if (hasHeatsWithEntries) return false
    return true
  })()

  function handleCallToMarshall() {
    const api = liveApi()
    if (!api || !selectedEvent) return
    const eventName = lang === 'fr' ? selectedEvent.nameFr : selectedEvent.nameEn
    api.announce({
      type: 'call_to_marshall',
      event_id: selectedEvent.id,
      event_number: selectedEvent.number,
      event_name: eventName || selectedEvent.nameFr,
      gender: selectedEvent.gender,
    })
  }

  function handleCallToScratch() {
    const api = liveApi()
    if (!api || !selectedEvent) return
    const eventName = lang === 'fr' ? selectedEvent.nameFr : selectedEvent.nameEn
    api.announce({
      type: 'call_to_scratch',
      event_id: selectedEvent.id,
      event_number: selectedEvent.number,
      event_name: eventName || selectedEvent.nameFr,
      gender: selectedEvent.gender,
    })
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div ref={mainContainerRef} className="flex flex-col h-full text-xs">
      {/* ── Top toolbar ── */}
      <div className="flex items-center h-8 bg-gray-100 border-b border-gray-300 px-2 gap-3 shrink-0">
        <label className="flex items-center gap-1 text-gray-600">
          {t.heats.eventNo}:
          <input
            type="number"
            className="w-14 border border-gray-400 px-1 py-0.5 text-center bg-white"
            value={selectedEventId ?? ''}
            onChange={(e) => setSelectedEventId(Number(e.target.value))}
          />
          <button className="border border-gray-400 px-1 bg-white hover:bg-gray-50">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
        </label>
        <label className="flex items-center gap-1 text-gray-600">
          {t.heats.heatNo}:
          <input
            type="number"
            className="w-14 border border-gray-400 px-1 py-0.5 text-center bg-white"
            value={selectedPair ? selectedPair.heat.number : ''}
            readOnly
          />
        </label>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={handleValidate}
            disabled={!selectedHeatId && !selectedEventId && !selectedSessionId}
            className="border border-gray-400 bg-white hover:bg-green-50 disabled:opacity-50 disabled:cursor-default px-2 py-0.5 text-xs font-medium text-green-700"
            title="Valider"
          >
            <svg className="w-3 h-3 inline mr-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
            Valider
          </button>
          <button
            onClick={handleInvalidate}
            disabled={!selectedHeatId && !selectedEventId && !selectedSessionId}
            className="border border-gray-400 bg-white hover:bg-yellow-50 disabled:opacity-50 disabled:cursor-default px-2 py-0.5 text-xs font-medium text-yellow-700"
            title="Invalider"
          >
            <svg className="w-3 h-3 inline mr-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Invalider
          </button>
          {onExportResults && (
            <button
              onClick={onExportResults}
              className="border border-gray-400 bg-white hover:bg-gray-50 px-2 py-0.5 text-xs font-medium"
              title={lang === 'fr' ? 'Exporter les résultats (.lxf) pour SauvetageTeam' : 'Export results (.lxf) for SauvetageTeam'}
            >
              {lang === 'fr' ? 'Exporter résultats' : 'Export results'}
            </button>
          )}
          <div className="w-px h-4 bg-gray-300" />
          <div className="relative">
            <button
              onClick={() => setGenerateMenuOpen(!generateMenuOpen)}
              disabled={generating}
              className="border border-gray-400 bg-white hover:bg-blue-50 disabled:opacity-50 disabled:cursor-default px-2 py-0.5 text-xs font-medium text-blue-700"
            >
              {generating ? '…' : t.heats.generateHeats} ▾
            </button>
            {generateMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setGenerateMenuOpen(false)} />
                <div className="absolute top-full left-0 mt-0.5 bg-white border border-gray-300 shadow-lg z-50 text-xs w-48">
                  <button
                    onClick={() => handleGenerateHeats('all')}
                    className="w-full text-left px-3 py-1.5 hover:bg-blue-50"
                  >
                    {lang === 'fr' ? 'Toutes les épreuves' : 'All events'}
                  </button>
                  <button
                    onClick={() => handleGenerateHeats('session')}
                    disabled={!selectedSessionId && !selectedSession}
                    className="w-full text-left px-3 py-1.5 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-default"
                  >
                    {lang === 'fr' ? 'Session sélectionnée' : 'Selected session'}
                  </button>
                  <button
                    onClick={() => handleGenerateHeats('event')}
                    disabled={!selectedEventId && !selectedEvent}
                    className="w-full text-left px-3 py-1.5 hover:bg-blue-50 disabled:opacity-40 disabled:cursor-default"
                  >
                    {lang === 'fr' ? 'Épreuve sélectionnée' : 'Selected event'}
                  </button>
                </div>
              </>
            )}
          </div>
          {/* Call to Marshall — event selected, no times, not validated */}
          {selectedEvent && canCallToMarshall && (
            <button
              onClick={handleCallToMarshall}
              className="border border-orange-400 bg-orange-50 hover:bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700"
              title={lang === 'fr' ? 'Envoyer un appel au maréchal aux entraîneurs' : 'Send call to marshall to coaches'}
            >
              📢 {lang === 'fr' ? 'Maréchal' : 'Marshall'}
            </button>
          )}
          {/* Call to Scratch — final event, prelims done, heats not generated */}
          {selectedEvent && canCallToScratch && (
            <button
              onClick={handleCallToScratch}
              className="border border-pink-400 bg-pink-50 hover:bg-pink-100 px-2 py-0.5 text-xs font-medium text-pink-700"
              title={lang === 'fr' ? 'Envoyer un appel aux scratches aux entraîneurs' : 'Send call to scratch to coaches'}
            >
              ✂️ {lang === 'fr' ? 'Scratches' : 'Scratches'}
            </button>
          )}
        </div>
      </div>

      {/* ── Timing console toolbar (Quantum / Daktronics OmniSport 2000) ── */}
      <div className="flex items-center h-7 bg-blue-950 border-b border-blue-900 px-2 gap-2 shrink-0 text-blue-100">
        <select
          value={timingConsole}
          onChange={(e) => handleSelectTimingConsole(e.target.value as 'quantum' | 'daktronics')}
          aria-label="Timing console"
          className="border border-blue-700 bg-blue-900 text-blue-200 font-mono text-2xs tracking-wider px-1 py-0 uppercase cursor-pointer"
        >
          <option value="quantum">QUANTUM</option>
          <option value="daktronics">DAKTRONICS</option>
        </select>
        {timingConsole === 'quantum' ? (
          <>
            <select
              value={quantumTransport}
              onChange={(e) => {
                const next = e.target.value as 'file' | 'tcp'
                quantumApi()?.stop?.()
                setTimingActive(false)
                setQuantumConnected(false)
                setQuantumVersion('')
                setQuantumSession(null)
                setQuantumTransport(next)
                localStorage.setItem('quantum-transport', next)
              }}
              aria-label="Quantum transport"
              title="DH Splash (dossier partagé) ou DH Splash TCP (port 2608 + UDP 2606/2607)"
              className="border border-blue-700 bg-blue-900 text-blue-200 font-mono text-2xs px-1 py-0 cursor-pointer"
            >
              <option value="file">FILE</option>
              <option value="tcp">TCP</option>
            </select>
            {quantumTransport === 'file' ? (
              <input
                className="border border-blue-700 bg-blue-900 text-blue-100 placeholder-blue-500 px-1 py-0 text-xs w-48 font-mono"
                value={quantumFolder}
                onChange={(e) => setQuantumFolder(e.target.value)}
                placeholder="Quantum folder path…"
                onKeyDown={(e) => { if (e.key === 'Enter') handleConnectTimingConsole() }}
              />
            ) : (
              <input
                className="border border-blue-700 bg-blue-900 text-blue-100 placeholder-blue-500 px-1 py-0 text-xs w-48 font-mono"
                value={quantumHost}
                onChange={(e) => setQuantumHost(e.target.value)}
                placeholder="Auto (LAN) ou IP:2608"
                title="Laisser vide pour découverte automatique UDP sur le LAN, ou entrer l'IP de Quantum (ex. 127.0.0.1 ou 192.168.1.50:2608)"
                onKeyDown={(e) => { if (e.key === 'Enter') handleConnectTimingConsole() }}
              />
            )}
          </>
        ) : (
          <>
            <select
              value={omnisportTransport}
              onChange={(e) => {
                const next = e.target.value as 'serial' | 'udp'
                omnisportApi()?.stop?.()
                setTimingActive(false)
                setQuantumConnected(false)
                setQuantumVersion('')
                setQuantumSession(null)
                setOmnisportTransport(next)
                localStorage.setItem('omnisport-transport', next)
              }}
              aria-label="Daktronics transport"
              title="RS-232 / USB-série (9600, 8, Even, 2) ou UDP (port 5001)"
              className="border border-blue-700 bg-blue-900 text-blue-200 font-mono text-2xs px-1 py-0 cursor-pointer"
            >
              <option value="serial">COM</option>
              <option value="udp">UDP</option>
            </select>
            {omnisportTransport === 'serial' ? (
              <>
                {serialPorts.length > 0 ? (
                  <select
                    value={omnisportSerialPath}
                    onChange={(e) => setOmnisportSerialPath(e.target.value)}
                    title="Port série USB-RS232 (9600, 8, Even, 2)"
                    className="border border-blue-700 bg-blue-900 text-blue-100 px-1 py-0 text-xs font-mono max-w-48"
                  >
                    {serialPorts.map((p) => (
                      <option key={p.path} value={p.path}>
                        {p.friendlyName ? `${p.path} — ${p.friendlyName}` : p.path}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="border border-blue-700 bg-blue-900 text-blue-100 placeholder-blue-500 px-1 py-0 text-xs w-24 font-mono"
                    value={omnisportSerialPath}
                    onChange={(e) => setOmnisportSerialPath(e.target.value)}
                    placeholder="COM3"
                    title="Port série (9600, 8, Even, 2)"
                    onKeyDown={(e) => { if (e.key === 'Enter') handleConnectTimingConsole() }}
                  />
                )}
                <button
                  onClick={refreshSerialPorts}
                  title="Actualiser la liste des ports COM"
                  className="border border-blue-700 bg-blue-900 hover:bg-blue-800 px-1 py-0 text-xs"
                >
                  ↻
                </button>
              </>
            ) : (
              <input
                className="border border-blue-700 bg-blue-900 text-blue-100 placeholder-blue-500 px-1 py-0 text-xs w-36 font-mono"
                value={omnisportHost}
                onChange={(e) => setOmnisportHost(e.target.value)}
                placeholder="192.168.0.55"
                title="Adresse IP de l'OmniSport 2000 (port UDP 5001 par défaut, ou IP:port pour le simulateur)"
                onKeyDown={(e) => { if (e.key === 'Enter') handleConnectTimingConsole() }}
              />
            )}
            <select
              value={omnisportFirstLane}
              onChange={(e) => {
                const next: 0 | 1 = e.target.value === '0' ? 0 : 1
                setOmnisportFirstLane(next)
                localStorage.setItem('omnisport-first-lane', String(next))
                omnisportApi()?.setFirstLane?.(next)
              }}
              aria-label="Daktronics first lane"
              title="1er couloir physique de la console OmniSport (L1 = bassin 1–8 / 1–10, L0 = bassin 0–9). Indépendant des couloirs utilisés pour générer les séries (ex. 2–7)."
              className="border border-blue-700 bg-blue-900 text-blue-200 font-mono text-2xs px-1 py-0 cursor-pointer"
            >
              <option value={1}>L1</option>
              <option value={0}>L0</option>
            </select>
          </>
        )}
        <button
          onClick={quantumConnected ? handleDisconnectTimingConsole : handleConnectTimingConsole}
          className={`border px-2 py-0 text-xs ${
            quantumConnected
              ? 'border-red-600 bg-red-800 hover:bg-red-700 text-white'
              : 'border-blue-600 bg-blue-800 hover:bg-blue-700'
          }`}
        >
          {quantumConnected ? 'Disconnect' : 'Connect'}
        </button>
        {timingConsole === 'daktronics' && omnisportMeetFiles.length > 0 && (
          <select
            value={omnisportMeetFile}
            onChange={(e) => {
              setOmnisportMeetFile(e.target.value)
              omnisportApi()?.setMeetFile(e.target.value)
            }}
            title="Fichier de compétition actif sur l'OmniSport 2000"
            className="border border-blue-700 bg-blue-900 text-blue-100 px-1 py-0 text-xs font-mono"
          >
            <option value="">CURRFILE</option>
            {omnisportMeetFiles.map((f) => (
              <option key={f.raw} value={f.raw}>{f.label}</option>
            ))}
          </select>
        )}
        <div className="w-px h-4 bg-blue-700 mx-1" />
        {timingConsole === 'daktronics' && (
          <button
            onClick={handleUploadOmnisportSchedule}
            disabled={!quantumConnected || uploadScheduleState === 'uploading'}
            title="Envoyer la liste complète des épreuves à l'OmniSport 2000 (cmd 206)"
            className={`border px-2 py-0 text-xs font-medium disabled:opacity-40 disabled:cursor-default transition-colors ${
              uploadScheduleState === 'ok'
                ? 'border-green-500 bg-green-700 text-white'
                : uploadScheduleState === 'err'
                  ? 'border-red-500 bg-red-700 text-white'
                  : 'border-blue-600 bg-blue-800 hover:bg-blue-700'
            }`}
          >
            {uploadScheduleState === 'uploading' ? '…' : '↑ Prog.'}
          </button>
        )}
        <button
          onClick={handleSendToQuantum}
          disabled={!selectedPair || !quantumConnected || isSelectedHeatValidated}
          title={timingConsole === 'daktronics'
            ? "Envoyer la liste de départ de cette série à l'OmniSport 2000 (cmd 004)"
            : "Envoyer/activer cette série dans Quantum (utile après avoir modifié les couloirs/athlètes ou pour sauter directement à cette série)"}
          className={`border px-2 py-0 text-xs font-medium disabled:opacity-40 disabled:cursor-default transition-colors ${
            sendQuantumState === 'sent'
              ? 'border-green-500 bg-green-700 text-white'
              : 'border-blue-600 bg-blue-800 hover:bg-blue-700'
          }`}
        >
          → {timingConsole === 'daktronics' ? 'Daktronics' : 'Quantum'}
        </button>
        <button
          onClick={handleFetchFromQuantum}
          disabled={!selectedPair || !quantumConnected || isSelectedHeatValidated}
          title={timingConsole === 'daktronics'
            ? "Récupérer les temps, temps de passage, doublages et réactions de cette série depuis l'OmniSport 2000"
            : "Récupérer les résultats de cette série dans Quantum (aussi automatique quand la série devient officielle dans Quantum)"}
          className={`border px-2 py-0 text-xs font-medium disabled:opacity-40 disabled:cursor-default transition-colors ${
            fetchQuantumState === 'changed'
              ? 'border-green-500 bg-green-700 text-white'
              : fetchQuantumState === 'unchanged'
                ? 'border-slate-400 bg-slate-600 text-white'
                : fetchQuantumState === 'none'
                  ? 'border-amber-500 bg-amber-700 text-white'
                  : fetchQuantumState === 'pending'
                    ? 'border-blue-400 bg-blue-600 text-white'
                    : 'border-blue-600 bg-blue-800 hover:bg-blue-700'
          }`}
        >
          ← {timingConsole === 'daktronics' ? 'Daktronics' : 'Quantum'}
        </button>
        <label
          className="flex items-center gap-1 text-xs text-blue-200 cursor-pointer select-none ml-1"
          title={timingConsole === 'daktronics'
            ? "Ouvrir automatiquement la série sélectionnée sur l'OmniSport 2000 (cmd 171)"
            : "Ouvrir automatiquement la série chargée dans Quantum"}
        >
          <input
            type="checkbox"
            checked={autoFollowQuantum}
            onChange={(e) => {
              setAutoFollowQuantum(e.target.checked)
              autoFollowQuantumRef.current = e.target.checked
            }}
            className="accent-blue-500"
          />
          Auto-follow
        </label>
        {timingConsole === 'daktronics' && (
          <label
            className="flex items-center gap-1 text-xs text-blue-200 cursor-pointer select-none ml-1"
            title="Interroger automatiquement la série active toutes les 7 s (cmd 202 uniquement; 204/209 seulement si des temps existent). Arrête dès réception des résultats."
          >
            <input
              type="checkbox"
              checked={autoPollOmnisport}
              onChange={(e) => {
                const next = e.target.checked
                setAutoPollOmnisport(next)
                omnisportApi()?.setAutoPoll?.(next)
              }}
              className="accent-blue-500"
            />
            Auto-poll
          </label>
        )}
        {quantumConnected && (
          <span
            className="text-blue-400 text-2xs ml-1 truncate"
            title={quantumSession ? `${quantumVersion} — Session ${quantumSession.number}${quantumSession.name ? ` - ${quantumSession.name}` : ''}` : quantumVersion}
          >
            {quantumVersion}{quantumSession ? ` · Session ${quantumSession.number}` : ''}
          </span>
        )}
      </div>

      {/* ── Session + Event + heat list (top ~40%) ── */}
      <div data-panel="top" className="overflow-y-auto bg-white" style={{ height: topPanelHeight ?? '38%', flexShrink: 0 }}>
        {loading ? (
          <div className="flex items-center justify-center h-full text-gray-400 py-8">Loading…</div>
        ) : (
          <table className="w-full border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-gray-100 border-b border-gray-300">
                <th className="text-left px-2 py-0.5 font-medium text-gray-600 w-6" />
                <th className="text-left px-2 py-0.5 font-medium text-gray-600">{t.heats.listColumns.event}</th>
                <th className="text-left px-2 py-0.5 font-medium text-gray-600 w-16">{t.heats.listColumns.heatNum}</th>
                <th className="text-left px-2 py-0.5 font-medium text-gray-600 w-28">{t.heats.listColumns.datePhase}</th>
                <th className="text-center px-1 py-0.5 font-medium text-gray-600 w-6">✓</th>
                <th className="text-right px-2 py-0.5 font-medium text-gray-600 w-16">{t.heats.listColumns.effectiveTime}</th>
                <th className="text-right px-2 py-0.5 font-medium text-gray-600 w-16">{t.heats.listColumns.officialAt}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => {
                const sessExpanded = expandedSessions.has(session.id)
                const isTimingSession = quantumConnected && quantumSession?.id === session.id
                return (
                  <React.Fragment key={`s-${session.id}`}>
                    {/* Session row */}
                    <tr
                      className={`border-b cursor-pointer select-none font-semibold ${
                        isTimingSession
                          ? 'bg-blue-200 hover:bg-blue-200 border-blue-300 text-blue-950'
                          : 'bg-slate-200 hover:bg-slate-300 border-slate-300 text-slate-800'
                      }`}
                      title={isTimingSession ? `${timingConsole === 'daktronics' ? 'Daktronics' : 'Quantum'} — Session ${session.number}` : undefined}
                      onClick={() => { setSelectedSessionId(session.id); setSelectedEventId(null); toggleSession(session.id) }}
                    >
                      <td className="px-2 py-0.5">
                        <span className={isTimingSession ? 'text-blue-700' : 'text-slate-600'}>{sessExpanded ? '▼' : '▶'}</span>
                      </td>
                      <td className="px-2 py-0.5" colSpan={2}>
                        <span className={`${isTimingSession ? 'text-blue-600' : 'text-slate-500'} mr-1`}>
                          <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
                            <rect x="3" y="4" width="14" height="13" rx="1" />
                            <path d="M7 2v4M13 2v4M3 9h14" stroke="white" strokeWidth="1.5" fill="none" />
                          </svg>
                        </span>
                        {session.number} - {session.name}
                      </td>
                      <td className="px-2 py-0.5" />
                      <td className="px-1 py-0.5 text-center">
                        {session.events.filter((e) => !e.isAdmin).length > 0 &&
                         session.events.filter((e) => !e.isAdmin).every((e) => e.heats.length > 0 && e.heats.every((h) => h.status === 'validated')) && (
                          <span className="text-green-600" title="Session validée">✓</span>
                        )}
                        {session.events.filter((e) => !e.isAdmin).length > 0 &&
                         !session.events.filter((e) => !e.isAdmin).every((e) => e.heats.length > 0 && e.heats.every((h) => h.status === 'validated')) &&
                         session.events.filter((e) => !e.isAdmin).some((e) => e.heats.some((h) => h.status === 'validated' || h.status === 'completed' || (heatData[h.id] ?? []).some((en) => en.finalTime || en.status))) && (
                          <span className="text-yellow-500" title="En cours">📌</span>
                        )}
                      </td>
                      <td />
                      <td />
                    </tr>

                    {/* Events under session */}
                    {sessExpanded && session.events.map((ev) => {
                      const isEvExpanded = expandedEvents.has(ev.id)
                      return (
                        <React.Fragment key={`e-${ev.id}`}>
                          <tr
                            className={`border-b border-gray-100 cursor-pointer select-none ${
                              ev.isAdmin ? 'text-gray-500 italic' : 'hover:bg-blue-50'
                            } ${selectedEventId === ev.id && !ev.isAdmin ? 'bg-blue-50 font-medium' : ''}`}
                            onClick={() => {
                              if (!ev.isAdmin) {
                                setSelectedEventId(ev.id)
                                setSelectedSessionId(null)
                                setSelectedHeatId(null)
                                if (ev.heats.length > 0) toggleEvent(ev.id)
                              }
                            }}
                          >
                            <td className="px-2 py-0.5 pl-6">
                              {!ev.isAdmin && ev.heats.length > 0 && (
                                <span className="text-gray-400">{isEvExpanded ? '▼' : '▶'}</span>
                              )}
                            </td>
                            <td className="px-2 py-0.5 pl-4">
                              {ev.isAdmin ? (
                                <span>
                                  <svg className="w-3 h-3 inline mr-1 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
                                    <path d="M10 2a8 8 0 100 16A8 8 0 0010 2zm0 3v5l3 3-1.5 1.5L8 11V5h2z" />
                                  </svg>
                                  {ev.nameFr}
                                </span>
                              ) : (
                                <span>
                                  <span className="font-medium">{ev.number}.</span>{' '}
                                  {t.heats.genderLabel(ev.gender ?? '')},{' '}
                                  {eventDisplayName(ev, lang)}
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-0.5" />
                            <td className="px-2 py-0.5 text-gray-500">
                              {ev.isAdmin ? 'Pause' : ev.phase}
                            </td>
                            <td className="px-1 py-0.5 text-center">
                              {!ev.isAdmin && ev.heats.length > 0 && ev.heats.every((h) => h.status === 'validated') && (
                                <span className="text-green-600" title="Validé">✓</span>
                              )}
                              {!ev.isAdmin && ev.heats.length > 0 && !ev.heats.every((h) => h.status === 'validated') && ev.heats.some((h) => h.status === 'completed' || (heatData[h.id] ?? []).some((e) => e.finalTime || e.status)) && (
                                <span className="text-yellow-500" title="En attente de validation">📌</span>
                              )}
                            </td>
                            <td
                              className="px-2 py-0.5 text-right text-gray-600 relative"
                              onClick={(e) => {
                                if (ev.isAdmin || ev.officialAt) return
                                e.stopPropagation()
                                setEffEditEventId(ev.id)
                                setEffEditValue(ev.effectiveTime ?? '')
                              }}
                              title={ev.isAdmin || ev.officialAt ? undefined : (lang === 'en' ? 'Click to edit or clear effective time' : 'Cliquer pour modifier ou effacer l\'heure eff.')}
                            >
                              {effEditEventId === ev.id ? (
                                <div
                                  className="inline-flex items-center gap-1"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <input
                                    type="text"
                                    value={effEditValue}
                                    onChange={(e) => setEffEditValue(e.target.value)}
                                    placeholder="HH:MM"
                                    autoFocus
                                    className="w-12 border border-blue-400 px-1 text-right text-xs bg-white"
                                    onKeyDown={async (e) => {
                                      if (e.key === 'Escape') {
                                        setEffEditEventId(null)
                                      } else if (e.key === 'Enter') {
                                        const val = effEditValue.trim() || null
                                        try {
                                          await (window.api.db as any).setEventStartTimeEff(ev.id, val)
                                          setSessions((prev) => prev.map((s) => ({
                                            ...s,
                                            events: s.events.map((item) => item.id === ev.id ? { ...item, effectiveTime: val ?? undefined } : item),
                                          })))
                                          setEffEditEventId(null)
                                        } catch (err) {
                                          console.error('setEventStartTimeEff failed:', err)
                                        }
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="px-1 text-xs text-red-600 hover:bg-red-50 border border-gray-300 bg-white"
                                    title={lang === 'en' ? 'Clear' : 'Effacer'}
                                    onClick={async (e) => {
                                      e.stopPropagation()
                                      try {
                                        await (window.api.db as any).setEventStartTimeEff(ev.id, null)
                                        setSessions((prev) => prev.map((s) => ({
                                          ...s,
                                          events: s.events.map((item) => item.id === ev.id ? { ...item, effectiveTime: undefined } : item),
                                        })))
                                        setEffEditEventId(null)
                                      } catch (err) {
                                        console.error('setEventStartTimeEff clear failed:', err)
                                      }
                                    }}
                                  >
                                    ×
                                  </button>
                                </div>
                              ) : (
                                <span className={!ev.isAdmin && !ev.officialAt ? 'cursor-pointer hover:underline' : ''}>{ev.effectiveTime ?? ''}</span>
                              )}
                            </td>
                            <td className="px-2 py-0.5 text-right text-gray-600">{ev.officialAt ?? ''}</td>
                          </tr>

                          {/* Heats under event */}
                          {isEvExpanded && ev.heats.map((heat) => {
                            const isHeatSelected = heat.id === selectedHeatId
                            const heatEntries = heatData[heat.id] ?? []
                            const done = heatEntries.filter((e) => e.finalTime || e.status).length
                            return (
                              <tr
                                key={`h-${heat.id}`}
                                className={`border-b border-gray-100 cursor-pointer select-none ${
                                  isHeatSelected ? 'bg-blue-600 text-white' : dragSource && dragSource.heatId !== heat.id ? 'bg-gray-50 hover:bg-green-100' : 'bg-gray-50 hover:bg-blue-100'
                                }`}
                                onClick={() => { setSelectedHeatId(heat.id); setSelectedEventId(null); setSelectedSessionId(null); setEditingLane(null) }}
                                onDragOver={(e) => handleHeatRowDragOver(e, heat.id)}
                                onDragLeave={(e) => handleHeatRowDragLeave(e, heat.id)}
                              >
                                <td className="px-2 py-0.5 pl-10">
                                  <svg className="w-3 h-3 inline text-gray-400" fill="currentColor" viewBox="0 0 20 20">
                                    <rect x="4" y="4" width="12" height="12" rx="1" />
                                  </svg>
                                </td>
                                <td className="px-2 py-0.5 pl-8">{heatDisplayName(heat, t.heats.heatLabel, lang)}</td>
                                <td className="px-2 py-0.5 text-center">
                                  <span className={isHeatSelected ? 'text-blue-100' : 'text-gray-500'}>{heat.number}</span>
                                </td>
                                <td className="px-2 py-0.5">
                                  {done > 0 && (
                                    <span className={`text-2xs ${isHeatSelected ? 'text-blue-200' : 'text-gray-400'}`}>
                                      {done}/{heatEntries.length}
                                    </span>
                                  )}
                                </td>
                                <td className="px-1 py-0.5 text-center">
                                  {heat.status === 'validated' && (
                                    <span className={isHeatSelected ? 'text-green-200' : 'text-green-600'} title="Validé">✓</span>
                                  )}
                                  {heat.status !== 'validated' && done > 0 && (
                                    <span className={isHeatSelected ? 'text-yellow-200' : 'text-yellow-500'} title="Complété">📌</span>
                                  )}
                                </td>
                                <td />
                                <td />
                              </tr>
                            )
                          })}
                        </React.Fragment>
                      )
                    })}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Draggable splitter between event tree and heat detail ── */}
      <div
        className="h-1.5 bg-gray-300 hover:bg-blue-400 cursor-row-resize shrink-0 flex items-center justify-center"
        onMouseDown={startTopSplitterDrag}
      >
        <div className="w-8 h-0.5 bg-gray-500 rounded" />
      </div>

      {/* ── Heat detail (bottom ~60%) ── */}
      <div ref={heatSectionRef} className="flex flex-col" style={{ flex: '1 1 0', minHeight: 0 }}>
        {selectedPair ? (
          <>
            {/* Heat header */}
            <div className="flex items-center justify-between px-3 py-1 bg-gray-50 border-b border-gray-300 shrink-0">
              <div>
                <span className="font-semibold text-gray-800">
                  {selectedEvent!.number}. {t.heats.genderLabel(selectedEvent!.gender ?? '')},{' '}
                  {eventDisplayName(selectedEvent!, lang)},{' '}
                  {selectedEvent!.phase}
                </span>
                <span className="ml-3 text-gray-500">
                  {heatDisplayName(selectedPair.heat, t.heats.heatLabel, lang)}. {heatStatus()}
                  {isBeach && positionLimit > 0 && (
                    <span className={`ml-2 px-1.5 rounded font-medium ${placesInRunning > positionLimit ? 'bg-amber-200 text-amber-900' : 'text-gray-600'}`}>
                      {t.heats.placesCount(placesInRunning, positionLimit)}
                    </span>
                  )}
                </span>
                {isSelectedHeatValidated && (
                  <span className="ml-2 px-1.5 py-0.5 bg-green-100 text-green-700 border border-green-300 rounded text-2xs font-medium">
                    🔒 Validé
                  </span>
                )}
              </div>
              <span className="text-gray-400">{t.heats.sessionLabel} 1</span>
            </div>

            {/* Athlete grid */}
            <div className="overflow-auto flex-1">
              <table className="w-full border-collapse heat-table">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-gray-100 border-b border-gray-400 text-gray-600">
                    {/* Beach: the lane is only an internal placeholder number — hidden, the identifier leads */}
                    {!isBeach && <th className="px-2 py-0.5 text-center w-8 font-medium border-r border-gray-300">{t.heats.columns.lane}</th>}
                    {isBeach && <th className="px-2 py-0.5 text-center w-20 font-medium border-r border-gray-300">{t.heats.columns.identifier}</th>}
                    <th className="px-2 py-0.5 text-left font-medium border-r border-gray-300 min-w-[160px]">{t.heats.columns.name}</th>
                    <th className="px-2 py-0.5 text-center w-10 font-medium border-r border-gray-300">{t.heats.columns.nation}</th>
                    <th className="px-2 py-0.5 text-center w-14 font-medium border-r border-gray-300">{t.heats.columns.clubCode}</th>
                    <th className="px-2 py-0.5 text-left font-medium border-r border-gray-300 min-w-[150px]">{t.heats.columns.clubName}</th>
                    <th className="px-2 py-0.5 text-center w-14 font-medium border-r border-gray-300">{t.heats.columns.category}</th>
                    {!isBeach && <th className="px-2 py-0.5 text-center w-20 font-medium border-r border-gray-300">{selectedEvent?.phase === 'Finale' ? t.heats.columns.prelimTime : t.heats.columns.seedTime}</th>}
                    {!isBeach && <th className="px-2 py-0.5 text-center w-24 font-medium border-r border-gray-300">{t.heats.columns.splitTime}</th>}
                    <th className="px-2 py-0.5 text-center w-24 font-medium border-r border-gray-300 bg-blue-50">{isBeach ? 'Position' : t.heats.columns.finalTime}</th>
                    {!isBeach && <th className="px-2 py-0.5 text-center w-8 font-medium border-r border-gray-300">{t.heats.columns.rank}</th>}
                    <th className="px-2 py-0.5 text-center w-16 font-medium">{t.heats.columns.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {displayLanes.map(({ lane, entry }) => {
                    const isSelected = lane === selectedLane
                    const isEmpty = !entry
                    const isDragOver = dragOverLane === lane

                    if (isEmpty) {
                      return (
                        <tr
                          key={lane}
                          className={`border-b border-gray-200 cursor-pointer select-none ${isDragOver ? 'bg-blue-200 ring-2 ring-blue-400 ring-inset' : isSelected ? 'bg-blue-100' : 'bg-gray-50 hover:bg-blue-50'}`}
                          onClick={() => setSelectedLane(lane)}
                          onContextMenu={(e) => handleContextMenu(e, lane, null)}
                          onDragOver={(e) => handleDragOver(e, lane)}
                          onDragLeave={handleDragLeave}
                          onDrop={(e) => handleDrop(e, selectedHeatId!, lane, null)}
                        >
                          {!isBeach && (
                            <td className={`px-2 text-center font-mono font-bold border-r border-gray-200 ${isSelected ? 'text-blue-700' : 'text-gray-300'}`}>
                              {lane}
                            </td>
                          )}
                          {/* Non-breaking space keeps the row at full height now that beach rows have no lane-number cell */}
                          <td className="px-2 border-r border-gray-200 text-gray-300 italic" colSpan={10}>
                            {' '}
                          </td>
                        </tr>
                      )
                    }

                    const isEditing = lane === editingLane
                    const isDsq = entry.status === 'DSQ'
                    const isDns = entry.status === 'DNS' || entry.status === 'WDR'
                    const isDnf = entry.status === 'DNF'
                    const hasTime = !!entry.finalTime && !entry.status
                    const hasBackupGap = !isBeach && hasTime && hasBackupTimeGap(entry.finalTime, entry.backupTimes)
                    const rank = rankOf(lane)

                    const isExtra = extraLanes.has(lane)
                    const rowBg = isDragOver
                      ? 'bg-blue-200 ring-2 ring-blue-400 ring-inset'
                      : isExtra
                      ? 'bg-amber-100 hover:bg-amber-200 text-amber-900'
                      : isDsq
                      ? 'bg-red-50'
                      : isDns
                      ? 'bg-gray-50 text-gray-400'
                      : isSelected
                      ? 'bg-blue-100'
                      : hasTime
                      ? 'bg-green-50'
                      : 'bg-white hover:bg-blue-50'

                    return (
                      <tr
                        key={lane}
                        className={`border-b border-gray-200 cursor-pointer select-none ${rowBg}`}
                        draggable
                        onClick={() => setSelectedLane(lane)}
                        onDoubleClick={() => startEdit(lane)}
                        onContextMenu={(e) => handleContextMenu(e, lane, entry)}
                        onDragStart={(e) => handleDragStart(e, selectedHeatId!, lane, entry)}
                        onDragEnd={handleDragEnd}
                        onDragOver={(e) => handleDragOver(e, lane)}
                        onDragLeave={handleDragLeave}
                        onDrop={(e) => handleDrop(e, selectedHeatId!, lane, entry)}
                      >
                        {!isBeach && (
                          <td className={`px-2 text-center font-mono font-bold border-r border-gray-200 ${isSelected ? 'text-blue-700' : 'text-gray-500'}`}>
                            {lane}
                          </td>
                        )}
                        {isBeach && (
                          <td className={`px-2 text-center font-mono border-r border-gray-200 ${isSelected ? 'text-gray-600' : 'text-gray-500'}`}>
                            {entry.relayMembers && entry.relayMembers.length > 0
                              ? entry.relayMembers.filter(m => m.lastName).map(m => m.beachNumber || '??').join('/')
                              : entry.beachNumber ?? ''}
                          </td>
                        )}
                        <td className="px-2 border-r border-gray-200 font-medium">
                          {(() => {
                            if (entry.relayMembers && entry.relayMembers.length > 0) {
                              // Relay team: custom team name or members' last names joined by "/"
                              const occupiedMembers = entry.relayMembers.filter(m => m.lastName)
                              return entry.relayTeamName || occupiedMembers.map(m => m.lastName).join('/')
                            }
                            // Individual event
                            return `${entry.lastName}, ${entry.firstName}`
                          })()}
                        </td>
                        <td className={`px-2 text-center border-r border-gray-200 ${isSelected ? 'text-gray-600' : 'text-gray-500'}`}>
                          {String(entry.birthYear).slice(-2)}
                        </td>
                        <td className={`px-2 text-center border-r border-gray-200 font-mono ${isSelected ? 'text-gray-600' : 'text-gray-500'}`}>
                          {entry.clubCode}
                        </td>
                        <td className="px-2 border-r border-gray-200">{entry.clubName}</td>
                        <td className={`px-2 text-center border-r border-gray-200 ${isSelected ? 'text-gray-700' : 'text-gray-600'}`}>
                          {entry.category}
                        </td>
                        {!isBeach && (
                          <td className={`px-2 text-center font-mono border-r border-gray-200 ${isSelected ? 'text-gray-600' : 'text-gray-500'}`}>
                            {entry.entryTime ?? 'NT'}
                          </td>
                        )}
                        {!isBeach && (
                          <td className={`px-2 text-center font-mono border-r border-gray-200 ${isSelected ? 'text-gray-500' : 'text-gray-400'}`}>
                            {entry.splitTimes ? Object.values(entry.splitTimes)[0] ?? '—' : '—'}
                          </td>
                        )}
                        {/* Final time / Position — editable */}
                        <td
                          className={`px-1 text-center font-mono border-r border-gray-200 ${
                            hasBackupGap && !isEditing
                              ? 'bg-red-200 ring-1 ring-inset ring-red-400'
                              : isSelected && !isEditing
                              ? 'bg-blue-200'
                              : 'bg-blue-50'
                          }`}
                          title={hasBackupGap ? `${t.heats.backupTimes}: Δ > 0.30s` : undefined}
                          onClick={(e) => { e.stopPropagation(); startEdit(lane) }}
                        >
                          {isEditing ? (
                            <input
                              ref={inputRef}
                              className="time-input w-20"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => handleKeyDown(e, lane, maxLane)}
                              onBlur={() => saveEdit(lane)}
                              placeholder={isBeach ? '#' : 'M:SS.hh'}
                            />
                          ) : (
                            <>
                              <span
                                className={
                                  hasBackupGap
                                    ? 'text-red-900 font-semibold'
                                    : hasTime
                                    ? 'text-green-700 font-semibold'
                                    : isDsq
                                    ? 'text-red-600 font-semibold'
                                    : isDns || isDnf
                                    ? 'text-gray-500'
                                    : ''
                                }
                              >
                                {formatTimeDisplay(entry.finalTime, entry.status) || (isSelected ? '|' : '')}
                              </span>
                              {(() => {
                                const recKey = entry.relayId ?? entry.swimresultId
                                const badges = recKey ? brokenRecords[recKey] : undefined
                                if (!badges || badges.length === 0) return null
                                return badges.map((b, idx) => (
                                  <span
                                    key={`${b.code}-${idx}`}
                                    title={`${b.listName}: ${msToDisplay(b.previousTime)}${b.holderName ? ` (${b.holderName})` : ''}`}
                                    className="ml-1 inline-block px-1 py-0 bg-amber-100 text-amber-900 border border-amber-300 rounded text-[10px] font-bold leading-tight"
                                  >
                                    {b.code}
                                  </span>
                                ))
                              })()}
                            </>
                          )}
                        </td>
                        {!isBeach && (
                          <td className={`px-2 text-center font-bold border-r border-gray-200 ${rank === 1 ? 'text-yellow-600' : 'text-gray-600'}`}>
                            {isDsq ? <span className="text-red-600">{t.heats.resultStatus.DSQ}</span> : (rank ?? '')}
                          </td>
                        )}
                        <td className="px-1 text-center">
                          <select
                            className={`text-xs border border-gray-300 rounded px-1 ${isSelected ? 'bg-blue-100 border-blue-300' : 'bg-white'}`}
                            value={entry.status ?? ''}
                            disabled={isSelectedHeatValidated}
                            onChange={(e) => {
                              const val = e.target.value as 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH' | ''
                              setSelectedLane(lane)
                              setStatus(lane, val || null)
                            }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <option value=""></option>
                            <option value="WDR">{t.heats.resultStatus.WDR}</option>
                            <option value="DNS">{t.heats.resultStatus.DNS}</option>
                            <option value="DNF">{t.heats.resultStatus.DNF}</option>
                            <option value="DSQ">{t.heats.resultStatus.DSQ}</option>
                            <option value="EXH">{t.heats.resultStatus.EXH}</option>
                          </select>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Draggable splitter between heat grid and DSQ panel ── */}
            <div
              className="h-1.5 bg-gray-300 hover:bg-blue-400 cursor-row-resize shrink-0 flex items-center justify-center"
              onMouseDown={startBottomSplitterDrag}
            >
              <div className="w-8 h-0.5 bg-gray-500 rounded" />
            </div>

            {/* ── Bottom bar: splits | DSQ | touchpad + backup timers ── */}
            <div data-panel="bottom" className="bg-gray-50 shrink-0 flex" style={{ height: bottomPanelHeight ?? 120 }}>
              {/* Splits (Quantum interim times) */}
              {!isBeach && (
                <div className="w-52 shrink-0 border-r border-gray-300 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-blue-700 text-right">
                        <th className="px-2 py-0.5 font-normal">{t.heats.splitCols.distance}</th>
                        <th className="px-2 py-0.5 font-normal">{t.heats.splitCols.time}</th>
                        <th className="px-2 py-0.5 font-normal">{t.heats.splitCols.delta}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* swimstyle.distance is per leg on relays (4x50 = 50), so scale by relaycount */}
                      {buildSplitRows(selectedEntry, selectedEvent ? selectedEvent.distance * Math.max(1, selectedEvent.relaycount ?? 1) : undefined).map((r) => (
                        <tr key={r.distance} className={`text-right tabular-nums ${r.isFinal ? 'font-semibold' : ''}`}>
                          <td className="px-2 py-0.5">{r.distance}m</td>
                          <td className="px-2 py-0.5">{r.time}</td>
                          <td className="px-2 py-0.5">{r.delta ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* DSQ */}
              {/* No overflow clipping here: the DSQ dropdown list is absolutely positioned */}
              <div className="flex-1 min-w-0 p-2">
                <div className="grid grid-cols-1 gap-y-1">
                  <div className="flex items-center gap-2">
                    <label className="text-gray-600 w-24 shrink-0">{t.heats.dsq.reason}:</label>
                    <DsqSearchDropdown
                      items={dsqItems}
                      value={selectedDsqItemId}
                      onChange={(id) => {
                        setDsqOverrideId(id)
                        setDsqOverrideLane(selectedLane)
                        const item = dsqItems.find(d => d.dsqitemid === id)
                        setDsqCode(item?.code || '')
                        setDsqReason(item?.name || '')
                      }}
                      disabled={selectedEntry?.status !== 'DSQ'}
                      eventType={(selectedEvent?.relaycount ?? 1) > 1 ? 'RELAY' : 'INDIVIDUAL'}
                    />
                  </div>
                  {(() => {
                    const reason = dsqItems.find(d => d.dsqitemid === selectedDsqItemId)?.name || dsqReason
                    return reason ? (
                      <div className="ml-26 pl-24 text-xs text-gray-600 leading-tight max-h-12 overflow-y-auto">
                        {reason}
                      </div>
                    ) : null
                  })()}
                </div>
              </div>

              {/* Touchpad + backup timers (1-judge scan sheets, Quantum) */}
              {!isBeach && (
                <div className="w-52 shrink-0 border-l border-gray-300 p-2 text-xs overflow-y-auto">
                  {(() => {
                    const finalMs = displayToMs(selectedEntry?.finalTime)
                    const diff = (value?: string): string => {
                      const ms = displayToMs(value)
                      if (ms == null || finalMs == null || ms === finalMs) return ''
                      const d = ms - finalMs
                      return `${d > 0 ? '+' : '-'}${(Math.abs(d) / 1000).toFixed(2)}`
                    }
                    const row = (label: string, value?: string, highlightDiscrepancy = false) => {
                      const discrepant = highlightDiscrepancy && isBackupDeltaExceeded(finalMs, value)
                      return (
                        <div key={label} className="flex items-center gap-2 py-0.5">
                          <span className="text-gray-600 w-20 shrink-0">{label}</span>
                          <span
                            className={`w-14 text-right tabular-nums px-1 rounded ${
                              discrepant ? 'bg-red-200 text-red-900 font-semibold ring-1 ring-inset ring-red-400' : ''
                            }`}
                          >
                            {value ?? '—'}
                          </span>
                          <span className={`tabular-nums ${discrepant ? 'text-red-600 font-semibold' : 'text-gray-400'}`}>
                            {diff(value)}
                          </span>
                        </div>
                      )
                    }
                    const rt = selectedEntry?.reactionTime
                    return (
                      <>
                        <div className="flex items-center gap-2 py-0.5">
                          <span className="text-gray-600 w-20 shrink-0">{t.heats.reactionTime}</span>
                          <span
                            className={`w-14 text-right tabular-nums ${rt != null && rt < 0 ? 'text-red-600 font-semibold' : ''}`}
                            title={rt != null && rt < 0 ? t.heats.falseStart : undefined}
                          >
                            {rt ? `${rt < 0 ? '-' : ''}${(Math.abs(rt) / 1000).toFixed(2)}` : '—'}
                          </span>
                          {rt != null && rt < 0 && <span className="text-red-600">{t.heats.falseStart}</span>}
                        </div>
                        {row(t.heats.padTime, selectedEntry?.padTime)}
                        <div className="text-gray-600 font-medium pt-1">{t.heats.backupTimes}</div>
                        {[0, 1, 2].map((i) => row(`${i + 1}:`, selectedEntry?.backupTimes?.[i], true))}
                      </>
                    )
                  })()}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex items-center justify-center h-full text-gray-400">
            {loading ? 'Loading…' : t.heats.noHeatSelected}
          </div>
        )}
      </div>

      {/* ── Context menu ── */}
      {contextMenu && (
        <div
          className="fixed inset-0 z-50"
          onClick={closeContextMenu}
          onContextMenu={(e) => { e.preventDefault(); closeContextMenu() }}
        >
          <div
            className="absolute bg-white border border-gray-300 shadow-lg rounded py-1 text-xs min-w-[160px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            {contextMenu.entry ? (
              <button
                className="w-full text-left px-3 py-1 hover:bg-red-50 text-red-700"
                onClick={handleRemoveFromHeat}
              >
                Retirer de la série
              </button>
            ) : (
              <button
                className="w-full text-left px-3 py-1 hover:bg-blue-50 text-blue-700"
                onClick={handleAddLateEntry}
              >
                Ajouter inscription tardive…
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Late entry dialog ── */}
      {lateEntryDialog && (() => {
        const isRelayLateEntry = (selectedEvent?.relaycount ?? 1) > 1
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="bg-white rounded shadow-xl w-96 max-h-[400px] flex flex-col">
            <div className="px-4 py-2 border-b border-gray-200 font-medium text-sm">
              {isRelayLateEntry ? 'Ajouter une équipe tardive' : 'Ajouter inscription tardive'}{isBeach ? '' : ` — DC ${lateEntryDialog.lane}`}
            </div>
            <div className="px-4 py-2">
              <input
                autoFocus
                className="w-full border border-gray-300 rounded px-2 py-1 text-sm"
                placeholder={isBeach
                  ? (isRelayLateEntry ? 'Rechercher une équipe ou un # plage…' : 'Rechercher un athlète ou un # plage…')
                  : (isRelayLateEntry ? 'Rechercher une équipe…' : 'Rechercher un athlète…')}
                value={lateSearchQuery}
                onChange={(e) => setLateSearchQuery(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-y-auto px-2 pb-2">
              {isRelayLateEntry
                ? relayTeams
                    .filter((team) => {
                      if (!lateSearchQuery) return true
                      const q = lateSearchQuery.toLowerCase()
                      return team.teamName.toLowerCase().includes(q) || (team.clubCode ?? '').toLowerCase().includes(q) || (team.clubName ?? '').toLowerCase().includes(q)
                        || (isBeach && matchesBeachNumber(lateSearchQuery, team.members.map((m) => m.beachNumber)))
                    })
                    .slice(0, 50)
                    .map((team) => (
                      <button
                        key={team.id}
                        className="w-full text-left px-2 py-1 text-xs hover:bg-blue-50 rounded flex justify-between"
                        onClick={() => confirmLateEntry(team.id)}
                      >
                        <span className="font-medium">
                          {isBeach && <span className="font-mono text-gray-500 mr-2">{team.members.filter((m) => m.lastName && m.beachNumber).map((m) => m.beachNumber).join('/')}</span>}
                          {team.teamName}
                        </span>
                        <span className="text-gray-400">{team.clubName || team.clubCode} {team.entryTime ?? 'NT'}</span>
                      </button>
                    ))
                : athletes
                    .filter((a) => {
                      if (!lateSearchQuery) return true
                      const q = lateSearchQuery.toLowerCase()
                      return a.lastName.toLowerCase().includes(q) || a.firstName.toLowerCase().includes(q) || (a.clubCode ?? '').toLowerCase().includes(q) || (a.clubName ?? '').toLowerCase().includes(q)
                        || (isBeach && matchesBeachNumber(lateSearchQuery, [a.beachNumber]))
                    })
                    .slice(0, 50)
                    .map((a) => (
                      <button
                        key={a.id}
                        className="w-full text-left px-2 py-1 text-xs hover:bg-blue-50 rounded flex justify-between"
                        onClick={() => confirmLateEntry(a.id)}
                      >
                        <span className="font-medium">
                          {isBeach && <span className="font-mono text-gray-500 mr-2 inline-block w-12">{a.beachNumber ?? ''}</span>}
                          {a.lastName}, {a.firstName}
                        </span>
                        <span className="text-gray-400">{a.clubName || a.clubCode} {a.entryTime ?? 'NT'}</span>
                      </button>
                    ))}
            </div>
            <div className="px-4 py-2 border-t border-gray-200 text-right">
              <button
                className="text-xs px-3 py-1 border border-gray-300 rounded hover:bg-gray-100"
                onClick={() => { setLateEntryDialog(null); setLateSearchQuery('') }}
              >
                Annuler
              </button>
            </div>
          </div>
        </div>
        )
      })()}
    </div>
  )
}
