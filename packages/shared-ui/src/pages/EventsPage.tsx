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

import { useState, useEffect, useMemo, useCallback, useRef, useContext, createContext, type ReactNode, type CSSProperties, type MouseEvent } from 'react'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { getNationOptions, getRegionOptions } from '../data/nationsRegions'
import type { Session, CompetitionEvent, AgeGroup, SwimStyle } from '../data/api'
import { ALLOW_UP_CATEGORY_KEY, isUpCategoryAllowed } from '../logic/ageGroupCode'
import HelpTip from '../components/HelpTip'
import { useApi } from '../context/ApiContext'
import { useLang } from '../context/LangContext'
import { eventDisplayName } from '../logic/eventName'
import { buildEventGroups, findEventGroup, sameShape, findSiblingAgeGroup, planEventNumberChange } from '../logic/eventGroups'
import { toDateInput, toSplashDate, normalizeDuration, toTimeInput } from '../logic/dateFormat'

type SelectedItem =
  | { type: 'competition' }
  | { type: 'session'; session: Session }
  | { type: 'event'; event: CompetitionEvent; session: Session }
  | { type: 'agegroup'; group: AgeGroup; event: CompetitionEvent }

// Selected tree node survives leaving and re-entering the tab (the page unmounts on tab switch).
// Stored as ids and rehydrated from freshly loaded sessions.
let savedSelection: { type: SelectedItem['type']; sessionId?: number; eventId?: number; groupId?: number } = { type: 'competition' }

function selectionToSaved(s: SelectedItem): typeof savedSelection {
  switch (s.type) {
    case 'session': return { type: 'session', sessionId: s.session.id }
    case 'event': return { type: 'event', sessionId: s.session.id, eventId: s.event.id }
    case 'agegroup': return { type: 'agegroup', eventId: s.event.id, groupId: s.group.id }
    default: return { type: 'competition' }
  }
}

function restoreSelection(saved: typeof savedSelection, sessions: Session[]): SelectedItem | null {
  if (saved.type === 'competition') return null
  for (const session of sessions) {
    if (saved.type === 'session' && session.id === saved.sessionId) return { type: 'session', session }
    for (const event of session.events) {
      if (event.id !== saved.eventId) continue
      if (saved.type === 'event') return { type: 'event', event, session }
      const group = event.ageGroups?.find((g) => g.id === saved.groupId)
      if (saved.type === 'agegroup' && group) return { type: 'agegroup', group, event }
    }
  }
  return null
}

interface ContextMenuState {
  x: number
  y: number
  target: SelectedItem
}

// ─── Inline Prompt Dialog (replaces window.prompt which is broken in Electron) ─

interface PromptState {
  title: string
  defaultValue: string
  resolve: (value: string | null) => void
}

function usePromptDialog() {
  const [state, setState] = useState<PromptState | null>(null)

  const prompt = useCallback((title: string, defaultValue = ''): Promise<string | null> => {
    return new Promise((resolve) => {
      setState((prev) => {
        prev?.resolve(null)
        return { title, defaultValue, resolve }
      })
    })
  }, [])

  const handleConfirm = useCallback((value: string) => {
    state?.resolve(value)
    setState(null)
  }, [state])

  const handleCancel = useCallback(() => {
    state?.resolve(null)
    setState(null)
  }, [state])

  return { prompt, promptState: state, handleConfirm, handleCancel }
}

function PromptDialog({
  state,
  onConfirm,
  onCancel,
}: {
  state: PromptState
  onConfirm: (value: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(state.defaultValue)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setValue(state.defaultValue)
    setTimeout(() => inputRef.current?.select(), 0)
  }, [state])

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/30">
      <div className="bg-white rounded shadow-xl border border-gray-300 p-4 min-w-[320px]">
        <p className="text-sm font-medium mb-3">{state.title}</p>
        <input
          ref={inputRef}
          type="text"
          className="w-full border border-gray-300 rounded px-2 py-1 text-sm mb-3 focus:outline-none focus:border-blue-500"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onConfirm(value)
            if (e.key === 'Escape') onCancel()
          }}
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <button
            className="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50"
            onClick={onCancel}
          >
            Annuler
          </button>
          <button
            className="px-3 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700"
            onClick={() => onConfirm(value)}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  )
}

export default function EventsPage({ refreshKey = 0 }: { refreshKey?: number }) {
  const { t } = useLang()
  const api = useApi()
  const [localSessions, setLocalSessions] = useState<Session[]>([])
  const [loading, setLoading] = useState(true)
  const [expandedSessions, setExpandedSessions] = useState<Set<number>>(new Set())
  const [expandedEvents, setExpandedEvents] = useState<Set<number>>(new Set())
  const [selected, setSelected] = useState<SelectedItem>({ type: 'competition' })
  useEffect(() => { savedSelection = selectionToSaved(selected) }, [selected])
  const [multiSelectedGroups, setMultiSelectedGroups] = useState<Set<number>>(new Set())

  // Clear multi-selection when selecting non-agegroup items
  useEffect(() => {
    if (selected.type !== 'agegroup') setMultiSelectedGroups(new Set())
  }, [selected.type])

  const lastClickedGroupRef = useRef<{ eventId: number; groupId: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [meetName, setMeetName] = useState<string>('')
  const [poolSize, setPoolSize] = useState<number>(50)
  const [configVersion, setConfigVersion] = useState(0)
  // Beach swim styles use IDs >= 600 (see lenex.ts auto-detect convention); one meet type per database,
  // so any beach event on the tree means the whole meet is a beach meet and the Pool column is irrelevant.
  const isBeachMeet = useMemo(
    () => localSessions.some((s) => s.events.some((e) => (e.swimstyleId ?? 0) >= 600)),
    [localSessions]
  )
  const { prompt, promptState, handleConfirm, handleCancel } = usePromptDialog()

  // Resizable left panel
  const [leftPanelWidth, setLeftPanelWidth] = useState(480)
  const draggingPanel = useRef(false)

  useEffect(() => {
    function onMouseMove(e: globalThis.MouseEvent) {
      if (!draggingPanel.current) return
      setLeftPanelWidth(Math.max(300, Math.min(900, e.clientX)))
    }
    function onMouseUp() {
      draggingPanel.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  function startPanelDrag() {
    draggingPanel.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  )

  // ── Drag-over session expansion (hover 500ms to expand collapsed session) ──
  const dragOverSessionRef = useRef<number | null>(null)
  const dragOverSessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  function handleDragOver(event: DragOverEvent) {
    const { over } = event
    if (!over) {
      // Left all droppables — cancel timer
      if (dragOverSessionTimerRef.current) clearTimeout(dragOverSessionTimerRef.current)
      dragOverSessionRef.current = null
      return
    }

    const overId = String(over.id)
    // Check if hovering over a session droppable
    if (overId.startsWith('session-')) {
      const sessionId = Number(overId.replace('session-', ''))
      if (dragOverSessionRef.current !== sessionId) {
        dragOverSessionRef.current = sessionId
        if (dragOverSessionTimerRef.current) clearTimeout(dragOverSessionTimerRef.current)
        dragOverSessionTimerRef.current = setTimeout(() => {
          setExpandedSessions((prev) => {
            const next = new Set(prev)
            next.add(sessionId)
            sessionStorage.setItem('eventsPage_expandedSessions', JSON.stringify([...next]))
            return next
          })
        }, 500)
      }
    } else {
      // Over an event item — cancel session timer
      if (dragOverSessionTimerRef.current) clearTimeout(dragOverSessionTimerRef.current)
      dragOverSessionRef.current = null
    }
  }

  function handleDragEndWrapper(event: DragEndEvent) {
    // Clean up hover timer
    if (dragOverSessionTimerRef.current) clearTimeout(dragOverSessionTimerRef.current)
    dragOverSessionRef.current = null
    handleDragEnd(event)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const activeId = Number(String(active.id).replace('event-', ''))
    const overId = Number(String(over.id).replace('event-', ''))

    // Find which session contains each event
    let sourceSession: Session | undefined
    let targetSession: Session | undefined
    for (const s of localSessions) {
      if (s.events.some(e => e.id === activeId)) sourceSession = s
      if (s.events.some(e => e.id === overId)) targetSession = s
    }
    if (!sourceSession || !targetSession) return

    // Reorder within the target session
    const targetEvents = [...targetSession.events]
    const sourceEvents = sourceSession.id === targetSession.id ? targetEvents : [...sourceSession.events]

    const activeIdx = sourceEvents.findIndex(e => e.id === activeId)
    const overIdx = targetEvents.findIndex(e => e.id === overId)
    if (activeIdx < 0 || overIdx < 0) return

    // Remove from source
    const [moved] = sourceEvents.splice(activeIdx, 1)

    // Insert into target
    if (sourceSession.id === targetSession.id) {
      // Same session: already removed, insert at new position
      const insertIdx = overIdx > activeIdx ? overIdx - 1 : overIdx
      sourceEvents.splice(insertIdx < 0 ? 0 : insertIdx, 0, moved)
      // Update sortcodes
      const updates = sourceEvents.map((e, i) => ({ eventId: e.id, sessionId: sourceSession!.id, sortcode: i + 1 }))
      setLocalSessions(prev => prev.map(s => s.id === sourceSession!.id ? { ...s, events: sourceEvents } : s))
      api.reorderEvents(updates)
    } else {
      // Cross-session move
      targetEvents.splice(overIdx, 0, moved)
      const srcUpdates = sourceEvents.map((e, i) => ({ eventId: e.id, sessionId: sourceSession!.id, sortcode: i + 1 }))
      const tgtUpdates = targetEvents.map((e, i) => ({ eventId: e.id, sessionId: targetSession!.id, sortcode: i + 1 }))
      setLocalSessions(prev => prev.map(s => {
        if (s.id === sourceSession!.id) return { ...s, events: sourceEvents }
        if (s.id === targetSession!.id) return { ...s, events: targetEvents }
        return s
      }))
      api.reorderEvents([...srcUpdates, ...tgtUpdates])
    }
  }

  useEffect(() => {
    setLoading(true)
    api.getSessions().then((sessions) => {
      setLocalSessions(sessions)

      // Restore the selected node (kept across tab switches / refreshes)
      const restored = restoreSelection(savedSelection, sessions)
      if (restored) setSelected(restored)

      // Restore expanded state from sessionStorage, or start collapsed on first load
      const storedSessions = sessionStorage.getItem('eventsPage_expandedSessions')
      const storedEvents = sessionStorage.getItem('eventsPage_expandedEvents')

      if (storedSessions && storedEvents) {
        setExpandedSessions(new Set(JSON.parse(storedSessions)))
        setExpandedEvents(new Set(JSON.parse(storedEvents)))
      } else {
        // Start with all sessions/events collapsed by default
        setExpandedSessions(new Set())
        setExpandedEvents(new Set())
      }

      setLoading(false)
    }).catch(() => setLoading(false))
    // Load meet name from config
    api.getMeetConfig().then((cfg) => {
      setMeetName(cfg?.NAME ?? '')
      // Derive pool size from COURSE config
      const course = cfg?.COURSE
      if (course === 'SCM' || course === 'SCY') setPoolSize(25)
      else setPoolSize(50)
    }).catch(() => {})
  }, [refreshKey])

  // Close context menu on any outside click
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [contextMenu])

  // 'd' keyboard shortcut for delete
  const handleDeleteRef = useRef(handleDelete)
  useEffect(() => { handleDeleteRef.current = handleDelete })
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'd') return
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return
      handleDeleteRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  function toggleSession(id: number) {
    setExpandedSessions((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      sessionStorage.setItem('eventsPage_expandedSessions', JSON.stringify([...next]))
      return next
    })
  }

  function toggleEvent(id: number) {
    setExpandedEvents((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      sessionStorage.setItem('eventsPage_expandedEvents', JSON.stringify([...next]))
      return next
    })
  }

  function openContextMenu(e: MouseEvent, target: SelectedItem) {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY, target })
    setSelected(target)
  }

  // ── Toolbar action handlers ──────────────────────────────────────────────────

  async function handleAddSession() {
    const name = await prompt(t.events.toolbar.addSession, 'Nouvelle session')
    if (name === null) return
    const newNum = Math.max(...localSessions.map((s) => s.number), 0) + 1
    let realId: number
    try {
      const result = await api.createSession(name, newNum)
      realId = result.id
    } catch {
      window.alert('Erreur lors de la création de la session')
      return
    }
    const updatedSessions = await api.getSessions()
    const created = updatedSessions.find((s) => s.id === realId) ?? {
      id: realId,
      number: newNum,
      name,
      poolSize,
      events: [],
    }
    setLocalSessions(updatedSessions)
    setSelected({ type: 'session', session: created })
    setExpandedSessions((prev) => new Set([...prev, created.id]))
  }

  async function handleRenumberEvents() {
    if (!window.confirm(t.events.menu.renumberEventsConfirm)) return
    let nextNum = 1
    const toUpdate: Array<{ eventId: number; eventnumber: number }> = []
    let maxExisting = 0
    for (const session of localSessions) {
      for (const ev of session.events) {
        if (ev.number > maxExisting) maxExisting = ev.number
        if (ev.isAdmin) continue
        if (ev.number !== nextNum) {
          toUpdate.push({ eventId: ev.id, eventnumber: nextNum })
        }
        nextNum++
      }
    }
    if (toUpdate.length === 0) return
    try {
      if (api.renumberEvents) {
        await api.renumberEvents(toUpdate)
      } else {
        const tempBase = Math.max(10000, maxExisting + 1000)
        for (let i = 0; i < toUpdate.length; i++) {
          await api.updateEvent(toUpdate[i].eventId, { eventnumber: tempBase + i + 1 })
        }
        for (const item of toUpdate) {
          await api.updateEvent(item.eventId, { eventnumber: item.eventnumber })
        }
      }
    } finally {
      const updatedSessions = await api.getSessions()
      setLocalSessions(updatedSessions)
    }
  }

  async function handleAddBreak() {
    const targetSession =
      selected.type === 'session'
        ? selected.session
        : selected.type === 'event'
        ? selected.session
        : null
    if (!targetSession) {
      return
    }
    const name = await prompt('Nom de la pause / Break name', 'Pause')
    if (name === null) return

    const allNums = localSessions.flatMap((s) => s.events.map((e) => e.number))
    const newNum = Math.max(...allNums, 0) + 1
    let realId: number
    try {
      const result = await api.createBreak(targetSession.id, newNum, name)
      realId = result.id
    } catch {
      window.alert('Erreur lors de la création de la pause')
      return
    }
    const newEvent: CompetitionEvent = {
      id: realId,
      sessionId: targetSession.id,
      number: newNum,
      nameFr: name,
      nameEn: name,
      gender: 'X',
      distance: 0,
      phase: 'Finale directe',
      isAdmin: true,
      ageGroups: [],
    }
    await insertEventAfterSelected(newEvent, targetSession)
    setSelected({ type: 'event', event: newEvent, session: targetSession })
    setExpandedSessions((prev) => new Set([...prev, targetSession.id]))
  }

  async function insertEventAfterSelected(newEvent: CompetitionEvent, targetSession: Session) {
    let updatedEvents: CompetitionEvent[] = []
    setLocalSessions((prev) =>
      prev.map((s) => {
        if (s.id !== targetSession.id) return s
        const events = [...s.events]
        const idx =
          selected.type === 'event'
            ? events.findIndex((e) => e.id === selected.event.id)
            : -1
        events.splice(idx + 1, 0, newEvent)
        updatedEvents = events
        return { ...s, events }
      })
    )
    if (updatedEvents.length > 0) {
      await api.reorderEvents(
        updatedEvents.map((e, i) => ({ eventId: e.id, sessionId: targetSession.id, sortcode: i + 1 }))
      )
    }
  }

  async function handleAddEventWithPhase(phase: 'Finale directe' | 'Eliminatoire' | 'Finale') {
    const targetSession =
      selected.type === 'session'
        ? selected.session
        : selected.type === 'event'
        ? selected.session
        : null
    if (!targetSession) return

    let realId: number

    // If a real event (not a pause/break/award marker) is selected, duplicate it (including age groups)
    if (selected.type === 'event' && !selected.event.isAdmin && api.duplicateEvent) {
      try {
        const result = await api.duplicateEvent(selected.event.id, targetSession.id)
        realId = result.id
      } catch {
        window.alert("Erreur lors de la duplication de l'épreuve")
        return
      }
    } else {
      // No event selected (session selected) — create a blank event
      const allNums = localSessions.flatMap((s) => s.events.map((e) => e.number))
      const newNum = Math.max(...allNums, 0) + 1
      try {
        // 'ALL' is a safe default even if this event turns out to be a relay once a
        // style is picked — EventPropertiesPanel's style-select handler clamps an
        // invalid gender ('ALL' isn't a valid relay value) to 'X' at that point.
        const result = await api.createEvent(targetSession.id, newNum, 'ALL', 0, phase, '')
        realId = result.id
      } catch {
        window.alert("Erreur lors de la création de l'épreuve")
        return
      }
    }

    // Reload sessions to get the full event data (name from swimstyle)
    const updatedSessions = await api.getSessions()
    setLocalSessions(updatedSessions)
    // Find the newly created event and select it
    for (const s of updatedSessions) {
      const ev = s.events.find((e: CompetitionEvent) => e.id === realId)
      if (ev) {
        setSelected({ type: 'event', event: ev, session: s })
        setExpandedSessions((prev) => new Set([...prev, s.id]))
        break
      }
    }
  }

  async function handleConvertToFinal() {
    // Convert the selected TIM event to Prelim + Final pair
    if (selected.type !== 'event') return
    const event = selected.event
    const session = selected.session
    if (event.phase !== 'Finale directe') {
      window.alert('Only Timed Final events can be converted to Prelim + Final')
      return
    }

    try {
      // 1. Convert original event: TIM → PRE (Eliminatoire)
      // LENEX name: each backend stores its own code (meet-app: Splash's 2, team-app: 1)
      await api.updateEvent(event.id, { round: 'PRE' })

      // 2. Create the Final event in the same session, keeping the prelim's event
      // number (Splash convention: prelim and final share the same event number,
      // differentiated by round — not by a new number).
      const result = await api.createEvent(
        session.id,
        event.number,
        event.gender,
        event.distance,
        'Finale',
        event.nameFr,
      )

      // 3. Link the final to the prelim via preveventid
      await api.updateEvent(result.id, { preveventid: event.id, swimstyleid: event.swimstyleId })

      // 3b. createEvent starts the final with no age groups — copy the prelim's
      // over so the final keeps the same categories (e.g. 15-18).
      for (const ag of event.ageGroups) {
        await api.createAgeGroup(result.id, ag.name, ag.minAge, ag.maxAge, ag.gender)
      }

      // 4. Position the final directly under the prelim (createEvent appends it
      // at the end of the session, so it needs to be moved into place).
      const ids = session.events.map(e => e.id)
      const idx = ids.indexOf(event.id)
      ids.splice(idx + 1, 0, result.id)
      await api.reorderEvents(ids.map((id, i) => ({ eventId: id, sessionId: session.id, sortcode: i + 1 })))

      // 5. Reload
      const updatedSessions = await api.getSessions()
      setLocalSessions(updatedSessions)

      // Select the new final event
      for (const s of updatedSessions) {
        const ev = s.events.find((e: CompetitionEvent) => e.id === result.id)
        if (ev) {
          setSelected({ type: 'event', event: ev, session: s })
          setExpandedSessions(prev => new Set([...prev, s.id]))
          break
        }
      }
    } catch {
      window.alert('Failed to convert to Prelim + Final')
    }
  }

  async function handleAddAward() {
    const targetSession =
      selected.type === 'session'
        ? selected.session
        : selected.type === 'event'
        ? selected.session
        : null
    if (!targetSession) return
    const allNums = localSessions.flatMap((s) => s.events.map((e) => e.number))
    const newNum = Math.max(...allNums, 0) + 1
    let realId: number
    try {
      const result = await api.createBreak(targetSession.id, newNum, 'Remise des prix')
      realId = result.id
    } catch {
      window.alert('Erreur lors de la création de la remise de prix')
      return
    }
    const newEvent: CompetitionEvent = {
      id: realId,
      sessionId: targetSession.id,
      number: newNum,
      nameFr: 'Remise des prix',
      nameEn: 'Award ceremony',
      gender: 'X',
      distance: 0,
      phase: 'Finale directe',
      isAdmin: true,
      ageGroups: [],
    }
    await insertEventAfterSelected(newEvent, targetSession)
    setSelected({ type: 'event', event: newEvent, session: targetSession })
    setExpandedSessions((prev) => new Set([...prev, targetSession.id]))
  }

  async function handleAddCategoryPresets(presets: Array<{ name: string; minAge: number; maxAge: number | null }>) {
    const targetEvent =
      selected.type === 'event'
        ? selected.event
        : selected.type === 'agegroup'
        ? selected.event
        : null
    if (!targetEvent) return

    // Skip presets that already exist (same minAge, maxAge, gender)
    const toAdd = presets.filter(
      (p) =>
        !targetEvent.ageGroups.some(
          (g) => g.minAge === p.minAge && g.maxAge === p.maxAge && g.gender === targetEvent.gender
        )
    )
    if (toAdd.length === 0) return

    const newGroups: AgeGroup[] = []
    let baseNum = Math.max(...targetEvent.ageGroups.map((g) => g.number), 0)
    for (const { name, minAge, maxAge } of toAdd) {
      let realId: number
      try {
        const result = await api.createAgeGroup(targetEvent.id, name, minAge, maxAge, targetEvent.gender)
        realId = result.id
      } catch {
        window.alert('Erreur lors de la création de la catégorie')
        return
      }
      baseNum++
      newGroups.push({
        id: realId,
        number: baseNum,
        name,
        minAge,
        maxAge,
        gender: targetEvent.gender,
        numHeats: targetEvent.phase === 'Finale' ? 2 : 1,
        ranking: t.events.defaultRanking,
        countForMedalStats: true,
        usedForCombined: false,
        alwaysSwimPrelims: true,
        advanceByTime: false,
        laneOrderInFinals: t.events.defaultRanking,
      })
    }

    const updatedEvent = { ...targetEvent, ageGroups: [...targetEvent.ageGroups, ...newGroups] }
    setLocalSessions((prev) =>
      prev.map((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === targetEvent.id ? updatedEvent : e)),
      }))
    )
    setSelected({ type: 'agegroup', group: newGroups[newGroups.length - 1], event: updatedEvent })
    setExpandedEvents((prev) => new Set([...prev, targetEvent.id]))
  }

  async function handleAddCategory1518() {
    await handleAddCategoryPresets([{ name: '15-18', minAge: 15, maxAge: 18 }])
  }

  async function handleAddCategory1518Open() {
    await handleAddCategoryPresets([
      { name: '15-18', minAge: 15, maxAge: 18 },
      { name: '19+', minAge: 19, maxAge: null },
    ])
  }

  async function handleAddCategoryOpen() {
    await handleAddCategoryPresets([{ name: 'Open', minAge: 19, maxAge: null }])
  }

  async function handleAddCategoryMaster() {
    await handleAddCategoryPresets([
      { name: '25-29', minAge: 25, maxAge: 29 },
      { name: '30-34', minAge: 30, maxAge: 34 },
      { name: '35-39', minAge: 35, maxAge: 39 },
      { name: '40-44', minAge: 40, maxAge: 44 },
      { name: '45-49', minAge: 45, maxAge: 49 },
      { name: '50-54', minAge: 50, maxAge: 54 },
      { name: '55-59', minAge: 55, maxAge: 59 },
      { name: '60-64', minAge: 60, maxAge: 64 },
      { name: '65-69', minAge: 65, maxAge: 69 },
      { name: '70-74', minAge: 70, maxAge: 74 },
      { name: '75+', minAge: 75, maxAge: null },
    ])
  }

  async function handleDelete() {
    if (selected.type === 'competition') return

    // Multi-delete age groups
    if (multiSelectedGroups.size > 0 && selected.type === 'agegroup') {
      const count = multiSelectedGroups.size
      if (!window.confirm(`${t.events.toolbar.delete} (${count})?`)) return
      try {
        const { event } = selected
        for (const groupId of multiSelectedGroups) {
          await api.deleteAgeGroup(groupId)
        }
        const updatedEvent = { ...event, ageGroups: event.ageGroups.filter((g) => !multiSelectedGroups.has(g.id)) }
        setLocalSessions((prev) =>
          prev.map((s) => ({
            ...s,
            events: s.events.map((e) => (e.id === event.id ? updatedEvent : e)),
          }))
        )
        setMultiSelectedGroups(new Set())
        const parentSession = localSessions.find((s) => s.events.some((e) => e.id === event.id))
        if (parentSession) setSelected({ type: 'event', event: updatedEvent, session: parentSession })
      } catch {
        window.alert('Erreur lors de la suppression')
      }
      return
    }

    const hasPairedFinal =
      selected.type === 'event' &&
      localSessions.some((s) => s.events.some((e) => e.prevEventId === selected.event.id))
    const confirmMsg = hasPairedFinal ? t.events.eventPanel.deletePrelimConfirm : t.events.toolbar.delete + '?'
    if (!window.confirm(confirmMsg)) return
    try {
      if (selected.type === 'session') {
        await api.deleteSession(selected.session.id)
        setLocalSessions((prev) => prev.filter((s) => s.id !== selected.session.id))
        setSelected({ type: 'competition' })
      } else if (selected.type === 'event') {
        const { session, event } = selected
        await api.deleteEvent(event.id)
        const convertPrelim =
          event.phase === 'Finale' &&
          event.prevEventId != null &&
          localSessions.some((s) => s.events.some((e) => e.id === event.prevEventId)) &&
          window.confirm(t.events.eventPanel.convertPrelimToTimedFinalConfirm)
        if (convertPrelim && event.prevEventId != null) {
          await api.updateEvent(event.prevEventId, { round: 'TIM' })  // LENEX name, see convert above
        }
        setLocalSessions((prev) =>
          prev.map((s) => ({
            ...s,
            events: s.events
              .filter((e) => e.id !== event.id && e.prevEventId !== event.id)
              .map((e) => (convertPrelim && e.id === event.prevEventId ? { ...e, phase: 'Finale directe' } : e)),
          }))
        )
        setSelected({ type: 'session', session })
      } else if (selected.type === 'agegroup') {
        const { event, group } = selected
        await api.deleteAgeGroup(group.id)
        const updatedEvent = { ...event, ageGroups: event.ageGroups.filter((g) => g.id !== group.id) }
        setLocalSessions((prev) =>
          prev.map((s) => ({
            ...s,
            events: s.events.map((e) => (e.id === event.id ? updatedEvent : e)),
          }))
        )
        const parentSession = localSessions.find((s) => s.events.some((e) => e.id === event.id))
        if (parentSession) setSelected({ type: 'event', event: updatedEvent, session: parentSession })
      }
    } catch {
      window.alert('Erreur lors de la suppression')
    }
  }

  async function handleImportMeet() {
    if (!api.importMeet) return
    const result = await api.importMeet()
    if (result.ok) {
      // Trigger reload by re-fetching sessions
      setLoading(true)
      api.getSessions().then((sessions) => {
        setLocalSessions(sessions)
        setLoading(false)
      }).catch(() => setLoading(false))
      api.getMeetConfig().then((cfg) => {
        setMeetName(cfg?.NAME ?? '')
        const course = cfg?.COURSE
        if (course === 'SCM' || course === 'SCY') setPoolSize(25)
        else setPoolSize(50)
      }).catch(() => {})
      setConfigVersion(v => v + 1)
    } else if (result.error) {
      window.alert(result.error)
    }
  }

  async function handleExportMeet() {
    if (!api.exportMeet) return
    const result = await api.exportMeet()
    if (!result.ok && result.error) {
      window.alert(result.error)
    }
  }

  async function handleNewMeet(meetType: 'pool' | 'beach') {
    if (!api.createMeet) return
    if (!window.confirm(t.events.toolbar.confirmNewMeet)) return
    setLoading(true)
    try {
      const result = await api.createMeet(meetType)
      if (!result.ok) {
        if (result.error) window.alert(result.error)
        setLoading(false)
        return
      }
      const [sessions, cfg] = await Promise.all([api.getSessions(), api.getMeetConfig()])
      setLocalSessions(sessions)
      setSelected({ type: 'competition' })
      setExpandedSessions(new Set())
      setExpandedEvents(new Set())
      sessionStorage.removeItem('eventsPage_expandedSessions')
      sessionStorage.removeItem('eventsPage_expandedEvents')
      savedSelection = { type: 'competition' }
      setMeetName(cfg?.NAME ?? '')
      const course = cfg?.COURSE
      setPoolSize((course === 'SCM' || course === 'SCY') ? 25 : 50)
      setConfigVersion(v => v + 1)
    } catch {
      window.alert('Erreur lors de la création du meet')
    } finally {
      setLoading(false)
    }
  }

  async function handleUpdateSession(sessionId: number, data: Record<string, unknown>) {
    try {
      await api.updateSession(sessionId, data)
      // Map DB field names to local Session property names for state update
      const localUpdate: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(data)) {
        if (key === 'daytime') localUpdate.time = val as string | undefined
        else if (key === 'endtime') localUpdate.endTime = val as string | undefined
        else if (key === 'warmupfrom') localUpdate.warmupFrom = val as string | undefined
        else if (key === 'warmupuntil') localUpdate.warmupUntil = val as string | undefined
        else if (key === 'officialmeeting') localUpdate.officialMeeting = val as string | undefined
        else if (key === 'remarks') localUpdate.remarks = val as string | undefined
        else if (key === 'remarksjury') localUpdate.remarksJury = val as string | undefined
        else if (key === 'sessionnumber') localUpdate.number = val as number
        else if (key === 'startdate') localUpdate.date = val as string | undefined
        else if (key === 'course') {
          const c = val as 'LCM' | 'SCM' | 'SCY'
          localUpdate.course = c
          localUpdate.poolSize = c === 'LCM' ? 50 : 25
        }
        else if (key === 'lanemin') localUpdate.laneMin = val as number | undefined
        else if (key === 'lanemax') localUpdate.laneMax = val as number | undefined
        else if (key === 'maxentriesathlete') localUpdate.maxEntriesAthlete = val as number | undefined
        else if (key === 'maxentriesrelay') localUpdate.maxEntriesRelay = val as number | undefined
        else if (key === 'feeathlete') localUpdate.feeAthlete = val as number | undefined
        else if (key === 'timing') localUpdate.timing = val as number | undefined
        else if (key === 'touchpadmode') localUpdate.touchpadMode = val as number | undefined
        else if (key === 'roundtotenths') localUpdate.roundToTenths = val as boolean
        else localUpdate[key] = val
      }
      // Update local state
      setLocalSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, ...localUpdate } : s))
      )
      // Update selected if it's the same session
      if (selected.type === 'session' && selected.session.id === sessionId) {
        setSelected({ type: 'session', session: { ...selected.session, ...localUpdate } as Session })
      }
    } catch {
      // silently fail
    }
  }

  async function handleUpdateEvent(eventId: number, sessionId: number, data: Record<string, unknown>): Promise<boolean> {
    if ('eventnumber' in data) {
      const newNum = data.eventnumber as number
      const plan = planEventNumberChange(localSessions, eventId, newNum)
      if (!plan.ok) {
        window.alert(t.events.eventPanel.duplicateNumberError(newNum))
        return false
      }
    }

    try {
      await api.updateEvent(eventId, data)
      // Map DB field names to local CompetitionEvent property names
      const localUpdate: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(data)) {
        if (key === 'daytime') localUpdate.scheduledTime = val as string | undefined
        else if (key === 'duration') localUpdate.duration = val as string | undefined
        else if (key === 'roundname') { localUpdate.nameFr = val as string; localUpdate.nameEn = val as string }
        else if (key === 'comment') { localUpdate.nameFr = val as string; localUpdate.nameEn = val as string }
        else if (key === 'eventnumber') localUpdate.number = val as number
        else if (key === 'finalorder') localUpdate.finalOrder = val as number | null
        else if (key === 'swimstyleid') localUpdate.swimstyleId = val as number | null
        else if (key === 'maxentries') localUpdate.maxEntries = val as number | null
        else if (key === 'gender') {
          const g = val as number | string
          localUpdate.gender = typeof g === 'number' ? (g === 0 ? 'ALL' : g === 1 ? 'M' : g === 2 ? 'F' : 'X') : g
        }
      }

      // If swimstyle changed, reload to get the new event name from the DB
      if ('swimstyleid' in data) {
        // Update the local event with the new swimstyle info
        const updatedSessions = await api.getSessions()
        setLocalSessions(updatedSessions)
        // Find and re-select the updated event
        for (const s of updatedSessions) {
          const ev = s.events.find((e: CompetitionEvent) => e.id === eventId)
          if (ev) {
            setSelected({ type: 'event', event: ev, session: s })
            break
          }
        }
        return true
      }

      // Update local state — an age group's gender always mirrors its parent event's
      // (the backend cascades this too), so a gender change must update every age
      // group under this event, not just the event row itself.
      function applyUpdate(e: CompetitionEvent): CompetitionEvent {
        const updated = { ...e, ...localUpdate } as CompetitionEvent
        if ('gender' in localUpdate) {
          updated.ageGroups = e.ageGroups.map((g) => ({ ...g, gender: localUpdate.gender as string }))
        }
        return updated
      }
      setLocalSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s
          return {
            ...s,
            events: s.events.map((e) => (e.id === eventId ? applyUpdate(e) : e)),
          }
        })
      )
      // Update selected if it's the same event
      if (selected.type === 'event' && selected.event.id === eventId) {
        setSelected({ type: 'event', event: applyUpdate(selected.event), session: selected.session })
      }
      // If the selected age group belongs to this event, refresh its parent event / gender too
      if (selected.type === 'agegroup' && selected.event.id === eventId && ('gender' in localUpdate || 'eventnumber' in localUpdate)) {
        setSelected({
          type: 'agegroup',
          group: 'gender' in localUpdate ? { ...selected.group, gender: localUpdate.gender as string } : selected.group,
          event: applyUpdate(selected.event),
        })
      }
      return true
    } catch {
      // silently fail
      return false
    }
  }

  // Persist an age-group edit, then mirror it into the tree and the selection so the
  // properties panel never shows (or later re-saves) a stale value.
  async function handleUpdateAgeGroup(groupId: number, eventId: number, data: Record<string, unknown>, local: Partial<AgeGroup>) {
    try {
      await api.updateAgeGroup(groupId, data)
    } catch (err) {
      console.error('[EventsPage] updateAgeGroup failed', groupId, data, err)
      window.alert('Erreur lors de la mise à jour de la catégorie')
      return
    }
    setLocalSessions((prev) =>
      prev.map((s) => ({
        ...s,
        events: s.events.map((e) => e.id === eventId
          ? { ...e, ageGroups: e.ageGroups.map((g) => g.id === groupId ? { ...g, ...local } : g) }
          : e),
      }))
    )
    if (selected.type === 'agegroup' && selected.group.id === groupId) {
      setSelected({
        type: 'agegroup',
        group: { ...selected.group, ...local },
        event: { ...selected.event, ageGroups: selected.event.ageGroups.map((g) => g.id === groupId ? { ...g, ...local } : g) },
      })
    }
  }

  // Moves an age group between two "event groups" of the same swim style — a
  // plain Finale directe is a group of one, a Prelim+Final split is a group of
  // two (see logic/eventGroups.ts). When the source is split, its Prelim and
  // Final each carry their own agegroup row for the same bracket, so both need
  // to move together into the matching phase on the target side.
  async function handleMoveAgeGroup(group: AgeGroup, sourceEvent: CompetitionEvent, targetRootEventId: number) {
    if (!api.moveAgeGroup) return

    const groups = buildEventGroups(localSessions)
    const sourceGroup = findEventGroup(groups, sourceEvent.id)
    const targetGroup = groups.find((g) => g.rootEvent.id === targetRootEventId)
    if (!sourceGroup || !targetGroup) return

    // Resolve the full move plan up front — if any phase can't be matched, bail
    // out before touching anything rather than leaving a half-moved bracket.
    const plan: { agegroupId: number; fromEventId: number; targetEventId: number }[] = []
    for (const srcEvent of sourceGroup.events) {
      const targetEvent = targetGroup.events.find((e) => e.phase === srcEvent.phase)
      if (!targetEvent) {
        window.alert('Target event is missing a matching Prelim/Final phase for this age group.')
        return
      }
      const ag = srcEvent.id === sourceEvent.id ? group : findSiblingAgeGroup(srcEvent, group)
      if (!ag) {
        window.alert('Could not find the matching age group bracket on the linked Prelim/Final event.')
        return
      }
      plan.push({ agegroupId: ag.id, fromEventId: srcEvent.id, targetEventId: targetEvent.id })
    }

    const completed: typeof plan = []
    try {
      for (const step of plan) {
        await api.moveAgeGroup(step.agegroupId, step.targetEventId)
        completed.push(step)
      }
    } catch (err) {
      // Best-effort rollback of whatever already moved, so a mid-plan failure
      // (e.g. validated heats on the second half) doesn't strand the bracket
      // split across two different events.
      for (const step of completed.reverse()) {
        try { await api.moveAgeGroup(step.agegroupId, step.fromEventId) } catch { /* rollback is best-effort */ }
      }
      window.alert(err instanceof Error ? err.message : String(err))
      return
    }

    const updatedSessions = await api.getSessions()
    setLocalSessions(updatedSessions)
    // Re-select the moved age group under its new event (the half matching sourceEvent's own phase)
    const primaryMove = plan.find((step) => step.fromEventId === sourceEvent.id)
    if (primaryMove) {
      for (const s of updatedSessions) {
        const ev = s.events.find((e: CompetitionEvent) => e.id === primaryMove.targetEventId)
        if (ev) {
          const grp = ev.ageGroups.find((g: AgeGroup) => g.id === primaryMove.agegroupId)
          if (grp) setSelected({ type: 'agegroup', group: grp, event: ev })
          break
        }
      }
    }
  }

  // Contextual toolbar button enable logic
  const canAddSession = selected.type === 'competition' || selected.type === 'session'
  const canAddEvent = selected.type === 'session' || selected.type === 'event'
  const canAddBreak = selected.type === 'session' || selected.type === 'event'
  const canDelete = selected.type !== 'competition'

  return (
    <div className="flex flex-col h-full">
      {/* ── Contextual toolbar ── */}
      <div data-tour="events-toolbar" className="flex items-center h-7 bg-gray-100 border-b border-gray-300 px-2 gap-1 shrink-0 text-xs select-none">
        <ToolbarBtn
          label={t.events.toolbar.addSession}
          enabled={canAddSession}
          onClick={handleAddSession}
        />
        <ToolbarBtn
          label={t.events.toolbar.addEvent}
          enabled={canAddEvent}
          onClick={() => handleAddEventWithPhase('Finale directe')}
        />
        <ToolbarBtn
          label={t.events.toolbar.addBreak}
          enabled={canAddBreak}
          onClick={handleAddBreak}
        />
        <div className="w-px h-4 bg-gray-300 mx-1" />
        <ToolbarBtn
          label={t.events.toolbar.delete}
          enabled={canDelete}
          danger
          onClick={handleDelete}
        />
        {(api.importMeet || api.exportMeet) && (
          <>
            <div className="w-px h-4 bg-gray-300 mx-1" />
            {api.importMeet && (
              <ToolbarBtn
                label={t.events.toolbar.importMeet}
                enabled={true}
                onClick={handleImportMeet}
              />
            )}
            {api.exportMeet && (
              <ToolbarBtn
                label={t.events.toolbar.exportMeet}
                enabled={localSessions.length > 0}
                onClick={handleExportMeet}
              />
            )}
          </>
        )}
        {api.createMeet && (
          <>
            <div className="w-px h-4 bg-gray-300 mx-1" />
            <ToolbarBtn
              label={t.events.toolbar.newPoolMeet}
              enabled={true}
              danger
              onClick={() => handleNewMeet('pool')}
            />
            <ToolbarBtn
              label={t.events.toolbar.newBeachMeet}
              enabled={true}
              danger
              onClick={() => handleNewMeet('beach')}
            />
          </>
        )}
      </div>

      <div className="flex flex-1 min-h-0">
        {/* ── Left: tree ── */}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEndWrapper} onDragOver={handleDragOver}>
        <div data-tour="events-tree" style={{ width: leftPanelWidth }} className="shrink-0 border-r border-gray-300 overflow-y-auto bg-white select-none text-xs">
          {/* Column headers */}
          <div className="flex items-center h-6 bg-gray-100 border-b border-gray-300 text-gray-500 font-medium px-2 sticky top-0 z-10">
            <span className="flex-1">{t.events.columns.name}</span>
            <span className="w-28 text-center">{t.events.columns.datePhase}</span>
            <span className="w-14 text-center">{t.events.columns.time}</span>
            {!isBeachMeet && <span className="w-14 text-center">{t.events.columns.pool}</span>}
          </div>

          {/* Competition root */}
          <div
            data-tour="events-comp-root"
            className={`flex items-center h-6 px-1 cursor-pointer tree-node ${selected.type === 'competition' ? 'bg-blue-600 text-white' : ''}`}
            onClick={() => setSelected({ type: 'competition' })}
            onContextMenu={(e) => openContextMenu(e, { type: 'competition' })}
          >
            <span className="w-4 text-center text-gray-400 mr-1">
              <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
                <path d="M3 4a1 1 0 011-1h12a1 1 0 011 1v2a1 1 0 01-.293.707L13 10.414V17a1 1 0 01-.553.894l-4 2A1 1 0 017 19v-8.586L3.293 6.707A1 1 0 013 6V4z" />
              </svg>
            </span>
            <span className="flex-1 font-semibold truncate">{meetName}</span>
            <span className="w-28" />
            <span className="w-14" />
            {!isBeachMeet && <span className="w-14 text-center">{t.events.poolUnit(poolSize)}</span>}
          </div>

          {loading && (
            <div className="px-4 py-3 text-gray-400 text-xs italic">Chargement…</div>
          )}

          {/* Sessions */}
          <SortableContext items={localSessions.flatMap(s => expandedSessions.has(s.id) ? s.events.map(e => `event-${e.id}`) : [])} strategy={verticalListSortingStrategy}>
          {localSessions.map((session) => {
            const expanded = expandedSessions.has(session.id)
            const isSessionSelected = selected.type === 'session' && selected.session.id === session.id
            return (
              <div key={session.id}>
                <DroppableSessionRow
                  session={session}
                  isSelected={isSessionSelected}
                  expanded={expanded}
                  onClick={() => {
                    setSelected({ type: 'session', session })
                    if (session.events.length > 0) toggleSession(session.id)
                  }}
                  onContextMenu={(e) => openContextMenu(e, { type: 'session', session })}
                >
                  {session.events.length > 0 ? (
                    <span className="w-4 text-center mr-1 text-gray-500">{expanded ? '▼' : '▶'}</span>
                  ) : (
                    <span className="w-4 mr-1" />
                  )}
                  <span className="w-4 mr-1 text-blue-400">
                    <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
                      <rect x="3" y="4" width="14" height="13" rx="1" />
                      <path d="M7 2v4M13 2v4M3 9h14" stroke="white" strokeWidth="1.5" fill="none" />
                    </svg>
                  </span>
                  <span className="flex-1 truncate">
                    <span className="font-medium">{session.number}</span> - Session {session.number}{' '}
                    {session.name}
                  </span>
                  <span className="w-28" />
                  <span className="w-14 text-center">{session.time ?? ''}</span>
                  {!isBeachMeet && <span className="w-14 text-center">{t.events.poolUnit(session.poolSize)}</span>}
                </DroppableSessionRow>

                {/* Events (sortable) */}
                {expanded && (
                    session.events.map((event) => (
                      <SortableEventItem
                        key={event.id}
                        event={event}
                        session={session}
                        isSelected={selected.type === 'event' && selected.event.id === event.id}
                        isExpanded={expandedEvents.has(event.id)}
                        selected={selected}
                        multiSelectedGroups={multiSelectedGroups}
                        onSelect={() => setSelected({ type: 'event', event, session })}
                        onToggle={() => { if (event.ageGroups.length > 0) toggleEvent(event.id) }}
                        onContextMenu={(e) => openContextMenu(e, { type: 'event', event, session })}
                        onSelectGroup={(group, e) => {
                          if (e.shiftKey && lastClickedGroupRef.current && lastClickedGroupRef.current.eventId === event.id) {
                            // Range select within the same event
                            const groups = event.ageGroups
                            const lastIdx = groups.findIndex(g => g.id === lastClickedGroupRef.current!.groupId)
                            const curIdx = groups.findIndex(g => g.id === group.id)
                            if (lastIdx >= 0 && curIdx >= 0) {
                              const from = Math.min(lastIdx, curIdx)
                              const to = Math.max(lastIdx, curIdx)
                              const rangeIds = groups.slice(from, to + 1).map(g => g.id)
                              setMultiSelectedGroups(new Set(rangeIds))
                              setSelected({ type: 'agegroup', group, event })
                            }
                          } else if (e.ctrlKey || e.metaKey) {
                            // Multi-select: toggle this group in the set
                            setMultiSelectedGroups((prev) => {
                              const next = new Set(prev)
                              if (next.has(group.id)) next.delete(group.id)
                              else next.add(group.id)
                              return next
                            })
                            setSelected({ type: 'agegroup', group, event })
                            lastClickedGroupRef.current = { eventId: event.id, groupId: group.id }
                          } else {
                            // Single select: clear multi-selection
                            setMultiSelectedGroups(new Set())
                            setSelected({ type: 'agegroup', group, event })
                            lastClickedGroupRef.current = { eventId: event.id, groupId: group.id }
                          }
                        }}
                        onContextMenuGroup={(e, group) => openContextMenu(e, { type: 'agegroup', group, event })}
                        t={t}
                      />
                    ))
                )}
              </div>
            )
          })}
          </SortableContext>
        </div>
        </DndContext>

        {/* Resizable divider */}
        <div
          onMouseDown={startPanelDrag}
          className="w-1.5 cursor-col-resize bg-gray-200 hover:bg-blue-400 active:bg-blue-500 transition-colors shrink-0"
        />

        {/* ── Right: properties panel ── */}
        <div data-tour="events-properties" className="flex-1 overflow-y-auto bg-white">
          <PropertiesPanel selected={selected} sessions={localSessions} onUpdateSession={handleUpdateSession} onUpdateEvent={handleUpdateEvent} onMoveAgeGroup={handleMoveAgeGroup} onUpdateAgeGroup={handleUpdateAgeGroup} onMeetNameChange={setMeetName} configVersion={configVersion} isBeachMeet={isBeachMeet} />
        </div>
      </div>

      {/* ── Context menu ── */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          target={contextMenu.target}
          onClose={() => setContextMenu(null)}
          onAction={(action) => {
            setContextMenu(null)
            if (action === 'addSession') handleAddSession()
            else if (action === 'renumberEvents') handleRenumberEvents()
            else if (action === 'addDirectFinal') handleAddEventWithPhase('Finale directe')
            else if (action === 'addFinal') handleConvertToFinal()
            else if (action === 'addAward') handleAddAward()
            else if (action === 'addBreak') handleAddBreak()
            else if (action === 'addCategory10') handleAddCategoryPresets([{ name: '10-', minAge: 0, maxAge: 10 }])
            else if (action === 'addCategory1112') handleAddCategoryPresets([{ name: '11-12', minAge: 11, maxAge: 12 }])
            else if (action === 'addCategory1314') handleAddCategoryPresets([{ name: '13-14', minAge: 13, maxAge: 14 }])
            else if (action === 'addCategory1518') handleAddCategory1518()
            else if (action === 'addCategory1518Open') handleAddCategory1518Open()
            else if (action === 'addCategoryOpen') handleAddCategoryOpen()
            else if (action === 'addCategoryMaster') handleAddCategoryMaster()
            else if (action === 'delete') handleDelete()
          }}
        />
      )}

      {/* ── Prompt dialog ── */}
      {promptState && (
        <PromptDialog state={promptState} onConfirm={handleConfirm} onCancel={handleCancel} />
      )}
    </div>
  )
}

// ─── Droppable Session Row (for drag-hover-to-expand) ─────────────────────────

function DroppableSessionRow({
  session,
  isSelected,
  expanded: _expanded,
  onClick,
  onContextMenu,
  children,
}: {
  session: Session
  isSelected: boolean
  expanded: boolean
  onClick: () => void
  onContextMenu: (e: MouseEvent) => void
  children: ReactNode
}) {
  const { setNodeRef } = useDroppable({ id: `session-${session.id}` })

  return (
    <div
      ref={setNodeRef}
      className={`flex items-center h-6 pl-4 cursor-pointer tree-node ${isSelected ? 'bg-blue-600 text-white' : ''}`}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {children}
    </div>
  )
}

// ─── Sortable Event Item ──────────────────────────────────────────────────────

function SortableEventItem({
  event, session: _session, isSelected, isExpanded, selected, multiSelectedGroups, onSelect, onToggle, onContextMenu,
  onSelectGroup, onContextMenuGroup, t,
}: {
  event: CompetitionEvent
  session: Session
  isSelected: boolean
  isExpanded: boolean
  selected: SelectedItem
  multiSelectedGroups: Set<number>
  onSelect: () => void
  onToggle: () => void
  onContextMenu: (e: MouseEvent) => void
  onSelectGroup: (group: AgeGroup, e: MouseEvent) => void
  onContextMenuGroup: (e: MouseEvent, group: AgeGroup) => void
  t: ReturnType<typeof useLang>['t']
}) {
  const { lang } = useLang()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `event-${event.id}`,
  })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  if (event.isAdmin) {
    return (
      <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
        <div
          className={`flex items-center h-6 pl-10 cursor-grab tree-node ${isSelected ? 'bg-blue-600 text-white' : 'text-gray-500'}`}
          onClick={onSelect}
          onContextMenu={onContextMenu}
        >
          <span className="w-4 mr-1" />
          <span className="w-4 mr-1 text-gray-400">
            <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
              <path d="M10 2a8 8 0 100 16A8 8 0 0010 2zm0 3v5l3 3-1.5 1.5L8 11V5h2z" />
            </svg>
          </span>
          <span className="flex-1 truncate italic">{event.nameFr}</span>
          <span className="w-28 text-center text-xs">Pause</span>
          <span className="w-14 text-center">{event.scheduledTime ?? ''}</span>
          <span className="w-14" />
        </div>
      </div>
    )
  }

  return (
    <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
      <div
        className={`flex items-center h-6 pl-10 cursor-grab tree-node ${isSelected ? 'bg-blue-600 text-white' : ''}`}
        onClick={() => { onSelect(); onToggle() }}
        onContextMenu={onContextMenu}
      >
        {event.ageGroups.length > 0 ? (
          <span className="w-4 text-center mr-1 text-gray-400">
            {isExpanded ? '▼' : '▶'}
          </span>
        ) : (
          <span className="w-4 mr-1" />
        )}
        <span className={`w-4 mr-1 ${
          event.phase === 'Finale' ? 'text-amber-500' :
          event.phase === 'Eliminatoire' ? 'text-blue-500' :
          'text-green-500'
        }`}>
          <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
            <circle cx="10" cy="10" r="7" />
          </svg>
        </span>
        <span className="flex-1 truncate">
          {event.number}. {
            event.ageGroups.length > 0 && event.ageGroups.every((g) => isYouthCategory(g.maxAge))
              ? t.events.youthGenderLabel(event.gender)
              : t.events.genderLabel(event.gender)
          },{' '}
          {eventDisplayName(event, lang)}
          {event.maxEntries != null && (
            <span className="ml-1 text-orange-600 text-[10px]">[max:{event.maxEntries}]</span>
          )}
        </span>
        <span className="w-28 text-center text-gray-600">
          {t.events.phaseLabel(event.phase)}
        </span>
        <span className="w-14 text-center">{event.scheduledTime ?? ''}</span>
        <span className="w-14" />
      </div>

      {/* Age groups */}
      {isExpanded &&
        event.ageGroups.map((group) => {
          const isGroupSelected = (selected.type === 'agegroup' && selected.group.id === group.id) || multiSelectedGroups.has(group.id)
          return (
            <div
              key={group.id}
              className={`flex items-center h-6 pl-16 cursor-pointer tree-node ${isGroupSelected ? 'bg-blue-600 text-white' : ''}`}
              onClick={(e) => onSelectGroup(group, e)}
              onContextMenu={(e) => onContextMenuGroup(e, group)}
            >
              <span className="w-4 mr-1" />
              <span className="w-4 mr-1 text-gray-400">
                <svg className="w-3 h-3 inline" fill="currentColor" viewBox="0 0 20 20">
                  <rect x="4" y="4" width="12" height="12" rx="1" />
                </svg>
              </span>
              <span className="flex-1 truncate">
                {/* No gender suffix here — the event row directly above already shows it,
                    and repeating it on every age group under an expanded event is redundant. */}
                {group.number}. {ageRangeLabel(t, group.minAge, group.maxAge, '')}
              </span>
              <span className="w-28" />
              <span className="w-14" />
              <span className="w-14" />
            </div>
          )
        })}
    </div>
  )
}

// ─── Toolbar Button ────────────────────────────────────────────────────────────

function ToolbarBtn({
  label,
  enabled,
  danger,
  onClick,
}: {
  label: string
  enabled: boolean
  danger?: boolean
  onClick?: () => void
}) {
  return (
    <button
      disabled={!enabled}
      onClick={onClick}
      className={`px-2 py-0.5 border rounded text-xs transition-colors ${
        enabled
          ? danger
            ? 'border-red-300 text-red-600 bg-white hover:bg-red-50'
            : 'border-gray-300 text-gray-700 bg-white hover:bg-gray-50'
          : 'border-gray-200 text-gray-300 bg-white cursor-not-allowed'
      }`}
    >
      {label}
    </button>
  )
}

// ─── Context Menu ──────────────────────────────────────────────────────────────

type MenuAction =
  | 'addSession'
  | 'renumberEvents'
  | 'addDirectFinal' | 'addFinal' | 'addAward'
  | 'addBreak'
  | 'addCategory10' | 'addCategory1112'
  | 'addCategory1314' | 'addCategory1518' | 'addCategory1518Open' | 'addCategoryOpen' | 'addCategoryMaster'
  | 'delete'

function ContextMenu({
  x,
  y,
  target,
  onClose,
  onAction,
}: {
  x: number
  y: number
  target: SelectedItem
  onClose: () => void
  onAction: (action: MenuAction) => void
}) {
  const { t } = useLang()
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y, visible: false })

  useEffect(() => {
    const el = menuRef.current
    if (!el) return
    const { offsetWidth: w, offsetHeight: h } = el
    const margin = 4
    const left = x + w > window.innerWidth - margin ? Math.max(margin, window.innerWidth - margin - w) : x
    const top = y + h > window.innerHeight - margin ? Math.max(margin, y - h) : y
    setPos({ left, top, visible: true })
  }, [x, y])

  const style: CSSProperties = {
    position: 'fixed',
    left: pos.left,
    top: pos.top,
    visibility: pos.visible ? 'visible' : 'hidden',
    zIndex: 1000,
  }

  function item(label: string, disabled: boolean, action?: MenuAction): ReactNode {
    return (
      <button
        disabled={disabled}
        className={`w-full text-left px-4 py-1 text-xs whitespace-nowrap transition-colors ${
          disabled
            ? 'text-gray-300 cursor-default'
            : 'text-gray-700 hover:bg-blue-600 hover:text-white'
        }`}
        onClick={(e) => {
          e.stopPropagation()
          if (action) onAction(action)
          else onClose()
        }}
      >
        {label}
      </button>
    )
  }

  const isCompetition = target.type === 'competition'
  const isSession = target.type === 'session'
  const isEvent = target.type === 'event'
  const isAgeGroup = target.type === 'agegroup'

  const canAddEvent = isSession || isEvent
  const canAddCategory = isEvent || isAgeGroup
  // handleConvertToFinal only acts on a selected Timed Final event — it's a silent no-op
  // otherwise (see EventsPage.tsx), so disable rather than show an item that does nothing
  // when a session (or any non-Timed-Final event) is right-clicked.
  const canConvertToFinal = isEvent && target.event.phase === 'Finale directe'

  return (
    <div
      ref={menuRef}
      style={style}
      className="bg-white border border-gray-300 shadow-xl py-1 min-w-[280px]"
      onClick={(e) => e.stopPropagation()}
    >
      {item(t.events.menu.addSession, !isCompetition && !isSession, 'addSession')}
      {item(t.events.menu.renumberEvents, !isCompetition, 'renumberEvents')}
      <div className="my-1 border-t border-gray-200" />
      {item(t.events.menu.addDirectFinal, !canAddEvent, 'addDirectFinal')}
      {item(t.events.menu.addFinal, !canConvertToFinal, 'addFinal')}
      {item(t.events.menu.addAward, !canAddEvent, 'addAward')}
      {item(t.events.menu.addBreak, !canAddEvent, 'addBreak')}
      <div className="my-1 border-t border-gray-200" />
      {item(t.events.menu.addCategory10, !canAddCategory, 'addCategory10')}
      {item(t.events.menu.addCategory1112, !canAddCategory, 'addCategory1112')}
      {item(t.events.menu.addCategory1314, !canAddCategory, 'addCategory1314')}
      {item(t.events.menu.addCategory1518, !canAddCategory, 'addCategory1518')}
      {item(t.events.menu.addCategory1518Open, !canAddCategory, 'addCategory1518Open')}
      {item(t.events.menu.addCategoryOpen, !canAddCategory, 'addCategoryOpen')}
      {item(t.events.menu.addCategoryMaster, !canAddCategory, 'addCategoryMaster')}
      <div className="my-1 border-t border-gray-200" />
      {item(t.events.menu.delete, isCompetition, 'delete')}
    </div>
  )
}

// ─── Properties Panel ─────────────────────────────────────────────────────────

function PropertiesPanel({ selected, sessions, onUpdateSession, onUpdateEvent, onMoveAgeGroup, onUpdateAgeGroup, onMeetNameChange, configVersion, isBeachMeet }: { selected: SelectedItem; sessions: Session[]; onUpdateSession: (sessionId: number, data: Record<string, unknown>) => void; onUpdateEvent: (eventId: number, sessionId: number, data: Record<string, unknown>) => Promise<boolean> | void; onMoveAgeGroup: (group: AgeGroup, sourceEvent: CompetitionEvent, targetRootEventId: number) => void; onUpdateAgeGroup: (groupId: number, eventId: number, data: Record<string, unknown>, local: Partial<AgeGroup>) => void; onMeetNameChange: (name: string) => void; configVersion: number; isBeachMeet: boolean }) {
  if (selected.type === 'competition') {
    return <CompetitionPropertiesPanel key={configVersion} sessions={sessions} onMeetNameChange={onMeetNameChange} isBeachMeet={isBeachMeet} />
  }

  if (selected.type === 'session') {
    const s = selected.session
    return <SessionPropertiesPanel key={s.id} session={s} onUpdate={(data) => onUpdateSession(s.id, data)} isBeachMeet={isBeachMeet} />
  }

  if (selected.type === 'event') {
    if (selected.event.isAdmin) {
      return <PausePropertiesPanel key={selected.event.id} event={selected.event} onUpdate={(data) => onUpdateEvent(selected.event.id, selected.event.sessionId, data)} />
    }
    return <EventPropertiesPanel key={selected.event.id} event={selected.event} onUpdate={(data) => onUpdateEvent(selected.event.id, selected.event.sessionId, data)} />
  }

  // Age group
  const { group, event } = selected as { group: AgeGroup; event: CompetitionEvent }
  return <AgeGroupPropertiesPanel group={group} event={event} sessions={sessions} onMoveAgeGroup={onMoveAgeGroup} onUpdateAgeGroup={onUpdateAgeGroup} />
}

// ─── Age Group Properties Panel (editable) ───────────────────────────────────

function AgeGroupPropertiesPanel({ group, event, sessions, onMoveAgeGroup, onUpdateAgeGroup }: { group: AgeGroup; event: CompetitionEvent; sessions: Session[]; onMoveAgeGroup: (group: AgeGroup, sourceEvent: CompetitionEvent, targetRootEventId: number) => void; onUpdateAgeGroup: (groupId: number, eventId: number, data: Record<string, unknown>, local: Partial<AgeGroup>) => void }) {
  const { t, lang } = useLang()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [numHeats, setNumHeats] = useState(group.numHeats)
  const [moveTargetId, setMoveTargetId] = useState<number | ''>('')

  useEffect(() => {
    setNumHeats(group.numHeats)
    setMoveTargetId('')
  }, [group.id, group.numHeats])

  // Other "event groups" (a Prelim+Final split moves as a pair) of the same
  // swim style and same phase shape — valid move targets for this age group.
  // A plain Finale directe can only be combined with another plain Finale
  // directe; a Prelim+Final pair only with another Prelim+Final pair, so both
  // halves of the bracket always land on a matching phase on the other side.
  const eventGroups = buildEventGroups(sessions)
  const sourceGroup = findEventGroup(eventGroups, event.id)
  const moveCandidates = sourceGroup
    ? eventGroups.filter((g) =>
        g !== sourceGroup &&
        g.rootEvent.swimstyleId != null &&
        g.rootEvent.swimstyleId === event.swimstyleId &&
        sameShape(g, sourceGroup)
      )
    : []

  function handleMoveClick() {
    if (!moveTargetId) return
    const target = moveCandidates.find((g) => g.rootEvent.id === moveTargetId)
    if (!target) return
    const groupLabel = group.name || ageRangeLabel(t, group.minAge, group.maxAge, t.events.genderLabel(group.gender))
    const eventLabel = `${target.rootEvent.number}. ${eventDisplayName(target.rootEvent, lang)}` +
      (target.events.length > 1 ? ` (${target.events.map((e) => t.events.phaseLabel(e.phase)).join(' + ')})` : '')
    if (!window.confirm(t.events.props.moveConfirm(groupLabel, eventLabel))) return
    onMoveAgeGroup(group, event, moveTargetId)
  }

  function toggleSection(title: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(title) ? next.delete(title) : next.add(title)
      return next
    })
  }

  const gLabel = t.events.genderLabel(event.gender)
  const headerTitle = `${t.events.props.general} - ${event.number}. ${gLabel}, ${eventDisplayName(event, lang)}, ${t.events.phaseLabel(event.phase)}`

  function SectionHeader({ title }: { title: string }) {
    const isCollapsed = collapsed.has(title)
    return (
      <tr className="cursor-pointer select-none" onClick={() => toggleSection(title)}>
        <td colSpan={2} className="bg-gray-100 border-b border-gray-200 font-semibold text-xs px-2 py-1">
          <span className="mr-1 text-gray-500">{isCollapsed ? '▶' : '▼'}</span>
          {title}
        </td>
      </tr>
    )
  }

  return (
    <div className="text-xs">
      <div className="flex items-center h-7 bg-gray-50 border-b border-gray-200 px-3 font-semibold text-gray-700 sticky top-0">
        <svg className="w-4 h-4 mr-2 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
          <rect x="4" y="4" width="12" height="12" rx="1" />
        </svg>
        {headerTitle}
      </div>

      <div className="flex border-b border-gray-200 bg-gray-50">
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.props.designation}</div>
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.props.value}</div>
      </div>

      <table className="w-full border-collapse">
        <tbody>
          {/* Général — only real, editable settings: move-to-event (when there's
              somewhere to move to), heat count, and final seed type. Everything
              else this panel used to show (ranking, medal/combined flags, lane
              order, nationality/level filters, name/abbreviation/comment) was
              always a static placeholder, never backed by real or editable data. */}
          <SectionHeader title={t.events.props.general} />
          {!collapsed.has(t.events.props.general) && (
            <>
              {moveCandidates.length > 0 && (
                <tr className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.props.moveToEvent}</td>
                  <td className="px-2 py-0.5 flex items-center gap-1">
                    <select
                      className="border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                      value={moveTargetId}
                      onChange={(e) => setMoveTargetId(e.target.value ? Number(e.target.value) : '')}
                    >
                      <option value="">{t.events.props.moveNoTarget}</option>
                      {moveCandidates.map(({ rootEvent, sessionNumber, events }) => (
                        <option key={rootEvent.id} value={rootEvent.id}>
                          {sessionNumber}.{rootEvent.number} — {eventDisplayName(rootEvent, lang)}
                          {events.length > 1 ? ` (${events.map((e) => t.events.phaseLabel(e.phase)).join(' + ')})` : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!moveTargetId}
                      onClick={handleMoveClick}
                      className="px-2 py-0 border border-gray-300 rounded text-xs bg-white hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {t.events.props.moveButton}
                    </button>
                  </td>
                </tr>
              )}
              {/* Number of finals (A, B, C…) — only meaningful on a Final; Splash hides it on
                  prelims and direct finals. Seeding method is meet-level, not per age group. */}
              {event.phase === 'Finale' && (
                <tr className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.props.numHeats}</td>
                  <td className="px-2 py-0.5">
                    <input
                      type="number"
                      min={1}
                      max={26}
                      className="w-16 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                      value={numHeats}
                      onChange={(e) => setNumHeats(Math.max(1, Math.min(26, parseInt(e.target.value, 10) || 1)))}
                      onBlur={() => {
                        if (numHeats !== group.numHeats) {
                          onUpdateAgeGroup(group.id, event.id, { heatcount: numHeats }, { numHeats })
                        }
                      }}
                    />
                  </td>
                </tr>
              )}
            </>
          )}

        </tbody>
      </table>
    </div>
  )
}

// A group is "adult" (Men/Women) if it reaches age 19 or older, including
// open-ended groups (maxAge === null, e.g. "19+"/"Open"). Otherwise it's
// a youth group (Boys/Girls).
function isYouthCategory(maxAge: number | null): boolean {
  return maxAge !== null && maxAge < 19
}

function ageRangeLabel(t: ReturnType<typeof useLang>['t'], minAge: number, maxAge: number | null, genderLabel: string): string {
  const lower = minAge < 0 ? null : minAge
  const upper = maxAge == null || maxAge < 0 ? null : maxAge
  return t.events.ageRangeLabel(lower, upper, genderLabel)
}

/**
 * Duration entry as HH:MM of ELAPSED time (not a wall-clock time of day).
 * A native <input type="time"> is wrong here: it's a clock picker capped at
 * 23:59 and reads as a time of day, whereas a duration is an interval (e.g.
 * "1:30" = 1h30m, and may exceed 24h). This is a text field that accepts loose
 * input ("90", "1:30", "1h30", "45m") and normalizes to "H:MM" on blur, keeping
 * the exact same H:MM wire format the DB/LXF layers already use.
 */
function DurationInput({ value, onChange, onSave }: { value: string; onChange: (v: string) => void; onSave: (v: string) => void }) {
  return (
    <input
      type="text"
      inputMode="numeric"
      placeholder="h:mm"
      className="w-28 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onSave(normalizeDuration(value))}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
    />
  )
}

// ─── Pause Properties Panel (simplified: name, time, duration) ────────────────

function PausePropertiesPanel({ event, onUpdate }: { event: CompetitionEvent; onUpdate: (data: Record<string, unknown>) => void }) {
  const { t } = useLang()
  const [pauseName, setPauseName] = useState(event.nameFr)
  const [scheduledTime, setScheduledTime] = useState(toTimeInput(event.scheduledTime))
  const [duration, setDuration] = useState(event.duration ?? '')

  useEffect(() => {
    setPauseName(event.nameFr)
    setScheduledTime(toTimeInput(event.scheduledTime))
    setDuration(event.duration ?? '')
  }, [event.id, event.nameFr, event.scheduledTime, event.duration])

  function save(data: Record<string, unknown>) {
    onUpdate(data)
  }

  return (
    <div className="text-xs">
      <div className="flex items-center h-7 bg-gray-50 border-b border-gray-200 px-3 font-semibold text-gray-700 sticky top-0">
        <svg className="w-4 h-4 mr-2 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
          <path d="M10 2a8 8 0 100 16A8 8 0 0010 2zm0 3v5l3 3-1.5 1.5L8 11V5h2z" />
        </svg>
        Pause
      </div>

      <div className="flex border-b border-gray-200 bg-gray-50">
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.designationCol}</div>
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.valueCol}</div>
      </div>

      <table className="w-full border-collapse">
        <tbody>
          <tr className="border-b border-gray-100 hover:bg-gray-50">
            <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.name}</td>
            <td className="px-2 py-0.5">
              <input
                type="text"
                className="w-full border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                value={pauseName}
                onChange={(e) => setPauseName(e.target.value)}
                onBlur={() => save({ comment: pauseName })}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
              />
            </td>
          </tr>
          <tr className="border-b border-gray-100 hover:bg-gray-50">
            <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.startTime}</td>
            <td className="px-2 py-0.5">
              <input
                type="time"
                className="w-28 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
                onBlur={() => save({ daytime: scheduledTime || null })}
              />
            </td>
          </tr>
          <tr className="border-b border-gray-100 hover:bg-gray-50">
            <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.duration}</td>
            <td className="px-2 py-0.5">
              <DurationInput
                value={duration}
                onChange={setDuration}
                onSave={(v) => { setDuration(v); save({ duration: v || null }) }}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

// ─── Event Properties Panel (editable, Splash-style) ──────────────────────────

function EventPropertiesPanel({ event, onUpdate }: { event: CompetitionEvent; onUpdate: (data: Record<string, unknown>) => Promise<boolean> | void }) {
  const { t, lang } = useLang()
  const api = useApi()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [evNumber, setEvNumber] = useState(event.number)
  const [, setRoundName] = useState(event.nameFr)
  const [evGender, setEvGender] = useState(event.gender)
  const [masters, setMasters] = useState(false)
  const [scheduledTime, setScheduledTime] = useState(toTimeInput(event.scheduledTime))
  const [duration, setDuration] = useState(event.duration ?? '')
  const [swimStyles, setSwimStyles] = useState<SwimStyle[]>([])
  const [selectedStyleId, setSelectedStyleId] = useState<number | null>(null)
  const [finalOrder, setFinalOrder] = useState<number>(event.finalOrder ?? 2)
  // Beach swim styles use IDs >= 600 (see lenex.ts auto-detect convention); event.swimstyleId
  // is always available synchronously, unlike the MEETTYPE key which is never written to MEETVALUES.
  const isBeach = (event.swimstyleId ?? 0) >= 600

  useEffect(() => {
    setEvNumber(event.number)
    setRoundName(event.nameFr)
    setEvGender(event.gender)
    setScheduledTime(toTimeInput(event.scheduledTime))
    setDuration(event.duration ?? '')
    setSelectedStyleId(event.swimstyleId ?? null)
    setFinalOrder(event.finalOrder ?? 2)
    setMasters(event.masters ?? false)
    // Load swim styles
    api.getSwimStyles().then((styles) => {
      setSwimStyles(styles || [])
      // Ensure selectedStyleId is valid; if not, use the event's value
      const evStyleId = event.swimstyleId
      if (evStyleId && styles && styles.some((s: SwimStyle) => s.id === evStyleId)) {
        setSelectedStyleId(evStyleId)
      }
    }).catch(() => setSwimStyles([]))
  }, [event.id])

  useEffect(() => {
    setEvNumber(event.number)
  }, [event.number])

  function save(data: Record<string, unknown>) {
    return onUpdate(data)
  }

  function toggleSection(title: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(title) ? next.delete(title) : next.add(title)
      return next
    })
  }

  function SectionHeader({ title }: { title: string }) {
    const isCollapsed = collapsed.has(title)
    return (
      <tr className="cursor-pointer select-none" onClick={() => toggleSection(title)}>
        <td colSpan={2} className="bg-gray-100 border-b border-gray-200 font-semibold text-xs px-2 py-1">
          <span className="mr-1 text-gray-500">{isCollapsed ? '▶' : '▼'}</span>
          {title}
        </td>
      </tr>
    )
  }

  // Individual events: All/M/F. Relay events: Mixed(X)/M/F — Mixed only ever means
  // "this relay team must be 2M+2F", it's not a valid individual-event sex.
  const isRelay = (swimStyles.find((s) => s.id === selectedStyleId)?.relaycount ?? 1) > 1
  const genderValuesFor = (relay: boolean) => (relay ? ['X', 'M', 'F'] : ['ALL', 'M', 'F'])
  const genderOptions = genderValuesFor(isRelay).map((v) => ({ value: v, label: t.events.genderOptionLabel(v) }))
  const encodeGender = (v: string) => (v === 'ALL' ? 0 : v === 'M' ? 1 : v === 'F' ? 2 : 3)

  const gLabel = t.events.genderLabel(event.gender)
  const headerTitle = `${event.number}. ${gLabel}, ${eventDisplayName(event, lang)}`

  return (
    <div className="text-xs">
      <div className="flex items-center h-7 bg-gray-50 border-b border-gray-200 px-3 font-semibold text-gray-700 sticky top-0">
        <svg className="w-4 h-4 mr-2 text-blue-400" fill="currentColor" viewBox="0 0 20 20">
          <path d="M3 3h14v14H3z" />
        </svg>
        {headerTitle}
      </div>

      <div className="flex border-b border-gray-200 bg-gray-50">
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.designationCol}</div>
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.valueCol}</div>
      </div>

      <table className="w-full border-collapse">
        <tbody>
          {/* Général */}
          <SectionHeader title={t.events.eventPanel.general} />
          {!collapsed.has(t.events.eventPanel.general) && (
            <>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.number}</td>
                <td className="px-2 py-0.5">
                  <input
                    type="number"
                    className="w-16 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                    value={evNumber}
                    onChange={(e) => setEvNumber(Number(e.target.value) || 0)}
                    onBlur={async () => {
                      if (evNumber === event.number) return
                      const ok = await save({ eventnumber: evNumber })
                      if (ok === false) setEvNumber(event.number)
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                  />
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.designation}</td>
                <td className="px-2 py-0.5">
                  <select
                    className="w-full border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                    value={String(selectedStyleId || '')}
                    onChange={(e) => {
                      const id = e.target.value ? Number(e.target.value) : null
                      setSelectedStyleId(id)
                      if (id) {
                        const data: Record<string, unknown> = { swimstyleid: id }
                        const newIsRelay = (swimStyles.find((s) => s.id === id)?.relaycount ?? 1) > 1
                        if (!genderValuesFor(newIsRelay).includes(evGender)) {
                          const clamped = newIsRelay ? 'X' : 'ALL'
                          setEvGender(clamped)
                          data.gender = encodeGender(clamped)
                        }
                        save(data)
                      }
                    }}
                  >
                    {swimStyles.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {lang === 'en' ? (s.nameEn || s.name) : s.name}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.gender}</td>
                <td className="px-2 py-0.5">
                  <select
                    className="border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                    value={evGender}
                    onChange={(e) => {
                      const v = e.target.value as 'ALL' | 'M' | 'F' | 'X'
                      setEvGender(v)
                      save({ gender: encodeGender(v) })
                    }}
                  >
                    {genderOptions.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.mastersSwim}</td>
                <td className="px-2 py-0.5">
                  <input
                    type="checkbox"
                    className="w-4 h-4"
                    checked={masters}
                    onChange={(e) => { setMasters(e.target.checked); save({ masters: e.target.checked }) }}
                  />
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">Frais par inscription ($)</td>
                <td className="px-2 py-0.5">
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    className="w-20 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                    defaultValue={event.fee ?? ''}
                    placeholder="0.00"
                    onBlur={(e) => {
                      // Store an explicit 0 for a blank/unset fee rather than null.
                      // A null fee is ambiguous ("not configured") and the invoice
                      // builder treats null and 0 the same (no charge), so persisting
                      // 0 keeps the stored value unambiguous and self-documenting.
                      const raw = e.target.value.trim()
                      const parsed = raw ? parseFloat(raw) : 0
                      const v = Number.isFinite(parsed) ? parsed : 0
                      save({ fee: v })
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                  />
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.externalId}</td>
                <td className="px-2 py-0.5 text-gray-500">{event.id}</td>
              </tr>
            </>
          )}

          {/* Horaire */}
          <SectionHeader title={t.events.eventPanel.schedule} />
          {!collapsed.has(t.events.eventPanel.schedule) && (
            <>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.startTime}</td>
                <td className="px-2 py-0.5">
                  <input
                    type="time"
                    className="w-28 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                    value={scheduledTime}
                    onChange={(e) => setScheduledTime(e.target.value)}
                    onBlur={() => save({ daytime: scheduledTime || null })}
                  />
                </td>
              </tr>
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">{t.events.eventPanel.duration}</td>
                <td className="px-2 py-0.5">
                  <DurationInput
                    value={duration}
                    onChange={setDuration}
                    onSave={(v) => { setDuration(v); save({ duration: v || null }) }}
                  />
                </td>
              </tr>
              {event.phase === 'Finale' && (
                <tr className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="px-4 py-0.5 text-gray-600 w-64">Ordre des finales</td>
                  <td className="px-2 py-0.5">
                    <select
                      className="border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
                      value={finalOrder}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10)
                        setFinalOrder(v)
                        save({ finalorder: v })
                      }}
                    >
                      <option value={2}>Lent en premier (A dernier)</option>
                      <option value={1}>Rapide en premier (A premier)</option>
                    </select>
                  </td>
                </tr>
              )}
              {isBeach && (
              <tr className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-0.5 text-gray-600 w-64">Max participants / vague</td>
                <td className="px-2 py-0.5">
                  <input
                    type="number"
                    min={1}
                    className="border border-gray-200 rounded px-1 py-0 text-xs w-16 focus:border-blue-400 focus:outline-none"
                    defaultValue={event.maxEntries ?? ''}
                    placeholder={String(event.distance)}
                    onBlur={(e) => {
                      const v = e.target.value ? parseInt(e.target.value, 10) : null
                      save({ maxentries: v })
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                  />
                  <span className="ml-1 text-gray-400 text-[10px]">(défaut: {event.distance})</span>
                </td>
              </tr>
              )}
            </>
          )}
        </tbody>
      </table>
    </div>
  )
}

// ─── Competition Properties Panel (editable, Splash-style) ───────────────────
//
// Field row components below are defined at module scope (not nested inside
// CompetitionPropertiesPanel) so their component identity stays stable across
// re-renders. A component defined inside another component's render body is a
// *new* function reference every render; if the parent re-renders for any
// reason while a field is mid-edit, React treats the nested component as a
// different type and remounts it, wiping whatever the user was typing.

const MeetConfigContext = createContext<{
  meetValues: Record<string, string>
  saveField: (key: string, value: string, type?: string) => void
}>({ meetValues: {}, saveField: () => {} })

function TextFieldRow({ label, fieldKey }: { label: string; fieldKey: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const [val, setVal] = useState(meetValues[fieldKey] ?? '')
  useEffect(() => { setVal(meetValues[fieldKey] ?? '') }, [meetValues[fieldKey]])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="text"
          className="w-full border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => saveField(fieldKey, val)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </td>
    </tr>
  )
}

function NumberFieldRow({ label, fieldKey }: { label: string; fieldKey: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const [val, setVal] = useState(meetValues[fieldKey] ?? '')
  useEffect(() => { setVal(meetValues[fieldKey] ?? '') }, [meetValues[fieldKey]])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="number"
          className="w-20 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => saveField(fieldKey, val, 'I')}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </td>
    </tr>
  )
}

function FeeFieldRow({ label, fieldKey }: { label: string; fieldKey: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const [val, setVal] = useState(meetValues[fieldKey] ?? '')
  useEffect(() => { setVal(meetValues[fieldKey] ?? '') }, [meetValues[fieldKey]])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="number"
          step="0.01"
          min={0}
          className="w-20 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => saveField(fieldKey, val, 'F')}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          placeholder="0.00"
        />
      </td>
    </tr>
  )
}

function DateFieldRow({ label, fieldKey }: { label: string; fieldKey: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  // Meet-config dates persist in Splash's packed YYYYMMDDHHMMSSMMM format;
  // normalize to YYYY-MM-DD for the input and back for saving (see dateFormat.ts).
  const [val, setVal] = useState(toDateInput(meetValues[fieldKey]))
  useEffect(() => { setVal(toDateInput(meetValues[fieldKey] ?? '')) }, [meetValues[fieldKey]])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="date"
          className="w-40 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => saveField(fieldKey, toSplashDate(val), 'D')}
        />
      </td>
    </tr>
  )
}

/**
 * Rulebook §1.1: age is taken on a day of the competition's year (default Dec
 * 31, #157). Only the month-day is the organizer's choice: the year is the first
 * session's year (this year while none is dated), shown here and applied by the
 * backends whenever a session date changes.
 */
function AgeDateRow({ label, sessions }: { label: string; sessions: Session[] }) {
  const { t } = useLang()
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const firstDate = sessions.map((s) => s.date).filter((d): d is string => !!d).sort()[0]
  const year = firstDate?.slice(0, 4) || String(new Date().getFullYear())
  const stored = toDateInput(meetValues.AGEDATE ?? '')
  const mmdd = /^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored.slice(5) : '12-31'
  const [val, setVal] = useState(`${year}-${mmdd}`)
  useEffect(() => { setVal(`${year}-${mmdd}`) }, [year, mmdd])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="date"
          className="w-40 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          min={`${year}-01-01`}
          max={`${year}-12-31`}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => {
            // keep the competition year whatever was typed; only month-day counts
            const md = /^\d{4}-(\d{2}-\d{2})$/.exec(val)?.[1]
            if (md && md !== mmdd) saveField('AGEDATE', toSplashDate(`${year}-${md}`), 'D')
            else setVal(`${year}-${mmdd}`)
          }}
        />
        <span className="ml-2 text-gray-500">{t.events.meetPanel.ageDateYearNote.replace('{year}', year)}</span>
      </td>
    </tr>
  )
}

function CheckFieldRow({ label, fieldKey }: { label: string; fieldKey: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const checked = meetValues[fieldKey] === 'T' || meetValues[fieldKey] === '1'
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="checkbox"
          className="w-4 h-4"
          checked={checked}
          onChange={(e) => saveField(fieldKey, e.target.checked ? 'T' : 'F', 'B')}
        />
      </td>
    </tr>
  )
}

/**
 * "Allow up-categorization" (rulebook §1.4), on unless the key says 'F'. Turning it
 * off first lists the registrations already outside the athlete's own category:
 * nothing changes them automatically, the organizer fixes them by hand.
 */
function UpCategoryFieldRow() {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  const { t } = useLang()
  const api = useApi()
  const p = t.events.meetPanel
  const checked = isUpCategoryAllowed(meetValues)

  async function onChange(next: boolean) {
    if (!next && api.listOffCategoryEntries) {
      let entries: Awaited<ReturnType<NonNullable<typeof api.listOffCategoryEntries>>> = []
      try { entries = await api.listOffCategoryEntries() } catch { entries = [] }
      if (entries.length > 0) {
        const shown = entries.slice(0, 15).map(e => `• ${e.athlete} (${e.club}) — ${e.event}: ${e.category} (${p.ownCategory} ${e.own})${e.mixed ? ` ⚠ ${p.mixedCategories}` : ''}`)
        if (entries.length > shown.length) shown.push(p.andMore.replace('{n}', String(entries.length - shown.length)))
        const msg = `${p.upCategoryOffWarning.replace('{n}', String(entries.length))}\n\n${shown.join('\n')}`
        if (!window.confirm(msg)) return
      }
    }
    saveField(ALLOW_UP_CATEGORY_KEY, next ? 'T' : 'F', 'B')
  }

  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">
        <span className="inline-flex items-center gap-1">
          {p.allowUpCategory}
          <HelpTip ariaLabel={p.allowUpCategory}>{p.allowUpCategoryHelp}</HelpTip>
        </span>
      </td>
      <td className="px-2 py-0.5">
        <input type="checkbox" className="w-4 h-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      </td>
    </tr>
  )
}

function SelectFieldRow({ label, fieldKey, options, type, defaultValue }: { label: string; fieldKey: string; options: { value: string; label: string }[]; type?: string; defaultValue?: string }) {
  const { meetValues, saveField } = useContext(MeetConfigContext)
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <select
          className="border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={meetValues[fieldKey] ?? defaultValue ?? ''}
          onChange={(e) => saveField(fieldKey, e.target.value, type ?? 'I')}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </td>
    </tr>
  )
}

function CompetitionPropertiesPanel({ sessions, onMeetNameChange, isBeachMeet }: { sessions: Session[]; onMeetNameChange: (name: string) => void; isBeachMeet: boolean }) {
  const { t, lang } = useLang()
  const api = useApi()
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [meetValues, setMeetValues] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.getMeetConfig().then((cfg) => {
      setMeetValues(cfg ?? {})
      setLoading(false)
    }).catch(() => setLoading(false))
  }, [])

  function toggleSection(title: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(title) ? next.delete(title) : next.add(title)
      return next
    })
  }

  const saveField = useCallback((key: string, value: string, type: string = 'S') => {
    api.setMeetConfig({ [key]: { type, value } })
    setMeetValues((prev) => ({ ...prev, [key]: value }))
    if (key === 'NAME') onMeetNameChange(value)
  }, [api, onMeetNameChange])

  function SectionHeader({ title }: { title: string }) {
    const isCollapsed = collapsed.has(title)
    return (
      <tr className="cursor-pointer select-none" onClick={() => toggleSection(title)}>
        <td colSpan={2} className="bg-gray-100 border-b border-gray-200 font-semibold text-xs px-2 py-1">
          <span className="mr-1 text-gray-500">{isCollapsed ? '▶' : '▼'}</span>
          {title}
        </td>
      </tr>
    )
  }

  if (loading) {
    return <div className="p-4 text-xs text-gray-400">Chargement…</div>
  }

  const courseOptions = [
    // LENEX names — each backend stores its own number (meet-app uses Splash's)
    { value: 'LCM', label: t.events.meetPanel.pool50m },
    { value: 'SCY', label: t.events.meetPanel.pool25y },
    { value: 'SCM', label: t.events.meetPanel.pool25m },
  ]
  const timingOptions = [
    { value: '0', label: t.events.meetPanel.timingManual },
    { value: '1', label: t.events.meetPanel.timingSemiAuto },
    { value: '2', label: t.events.meetPanel.timingAutomatic },
  ]
  const touchpadOptions = [
    { value: '0', label: t.events.meetPanel.touchNone },
    { value: '1', label: t.events.meetPanel.touchOneSide },
    { value: '2', label: t.events.meetPanel.touchBothSides },
  ]
  const ageCalcOptions = [
    { value: '0', label: t.events.meetPanel.ageByBirthYear },
    { value: '1', label: t.events.meetPanel.ageByExactDate },
  ]
  const meetLevelOptions = [
    { value: '', label: t.events.meetPanel.meetLevelNone },
    { value: 'REGIONAL', label: t.events.meetPanel.meetLevelRegional },
    { value: 'PROVINCIAL', label: t.events.meetPanel.meetLevelProvincial },
    { value: 'NATIONAL', label: t.events.meetPanel.meetLevelNational },
  ]
  const baseNations = getNationOptions(lang)
  const curNation = meetValues['NATION'] ?? ''
  const nationOptions = [
    { value: '', label: '—' },
    ...baseNations,
    ...(curNation && !baseNations.some(n => n.value === curNation) ? [{ value: curNation, label: curNation }] : []),
  ]
  const baseRegions = getRegionOptions(curNation, lang)
  const curState = meetValues['STATE'] ?? ''
  const stateOptions = [
    { value: '', label: '—' },
    ...baseRegions,
    ...(curState && !baseRegions.some(r => r.value === curState) ? [{ value: curState, label: curState }] : []),
  ]

  return (
    <MeetConfigContext.Provider value={{ meetValues, saveField }}>
    <div className="text-xs">
      <div className="flex items-center h-7 bg-gray-50 border-b border-gray-200 px-3 font-semibold text-gray-700 sticky top-0 z-10">
        <svg className="w-4 h-4 mr-2 text-blue-400" fill="currentColor" viewBox="0 0 20 20">
          <path d="M3 4a1 1 0 011-1h12a1 1 0 011 1v2a1 1 0 01-.293.707L13 10.414V17a1 1 0 01-.553.894l-4 2A1 1 0 017 19v-8.586L3.293 6.707A1 1 0 013 6V4z" />
        </svg>
        {t.events.meetPanel.title}
      </div>

      <div className="flex border-b border-gray-200 bg-gray-50">
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.designationCol}</div>
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.valueCol}</div>
      </div>

      <table className="w-full border-collapse">
        <tbody>
          {/* Général */}
          <SectionHeader title={t.events.meetPanel.general} />
          {!collapsed.has(t.events.meetPanel.general) && (
            <>
              <TextFieldRow label={t.events.meetPanel.name} fieldKey="NAME" />
              <NumberFieldRow label={t.events.meetPanel.number} fieldKey="MEETNUMBER" />
              <TextFieldRow label={t.events.meetPanel.meetType} fieldKey="MEETTYPE" />
              <SelectFieldRow label={t.events.meetPanel.meetLevel} fieldKey="MEETLEVEL" type="S" options={meetLevelOptions} />
              <CheckFieldRow label={t.events.meetPanel.masters} fieldKey="MASTERS" />
            </>
          )}

          {/* Installation */}
          <SectionHeader title={t.events.meetPanel.installation} />
          {!collapsed.has(t.events.meetPanel.installation) && (
            <>
              <TextFieldRow label={t.events.meetPanel.poolName} fieldKey="FACILITYNAME" />
              <TextFieldRow label={t.events.meetPanel.street} fieldKey="FACILITYSTREET" />
              <TextFieldRow label={t.events.meetPanel.city} fieldKey="CITY" />
              <SelectFieldRow label={t.events.meetPanel.state} fieldKey="STATE" type="S" options={stateOptions} />
              <SelectFieldRow label={t.events.meetPanel.nation} fieldKey="NATION" type="S" options={nationOptions} />
            </>
          )}

          {/* International */}
          <SectionHeader title={t.events.meetPanel.international} />
          {!collapsed.has(t.events.meetPanel.international) && (
            <>
              <TextFieldRow label={t.events.meetPanel.nameEn} fieldKey="NAMEEN" />
              <TextFieldRow label={t.events.meetPanel.cityEn} fieldKey="CITYEN" />
            </>
          )}

          {/* Calcul et affichage de l'âge */}
          <SectionHeader title={t.events.meetPanel.ageCalc} />
          {!collapsed.has(t.events.meetPanel.ageCalc) && (
            <>
              <SelectFieldRow label={t.events.meetPanel.ageCalcType} fieldKey="AGECALCTYPE" options={ageCalcOptions} />
              <AgeDateRow label={t.events.meetPanel.ageDate} sessions={sessions} />
              <TextFieldRow label={t.events.meetPanel.ageDisplay} fieldKey="AGEDISPLAY" />
              <UpCategoryFieldRow />
            </>
          )}

          {/* Affichage et ordre des noms */}
          <SectionHeader title={t.events.meetPanel.nameDisplay} />
          {!collapsed.has(t.events.meetPanel.nameDisplay) && (
            <>
              <TextFieldRow label={t.events.meetPanel.nameOrder} fieldKey="NAMEOPTIONS" />
            </>
          )}

          {/* Installation compétition et chronométrage */}
          <SectionHeader title={t.events.meetPanel.timing} />
          {!collapsed.has(t.events.meetPanel.timing) && (
            <>
              <SelectFieldRow label={t.events.meetPanel.poolLength} fieldKey="COURSE" options={courseOptions} />
              <NumberFieldRow label={t.events.meetPanel.laneMin} fieldKey="LANEMIN" />
              <NumberFieldRow label={t.events.meetPanel.laneMax} fieldKey="LANEMAX" />
              {!isBeachMeet && <SelectFieldRow label={t.events.meetPanel.timingSystem} fieldKey="TIMING" options={timingOptions} />}
              {!isBeachMeet && <SelectFieldRow label={t.events.meetPanel.touchpads} fieldKey="TOUCHPADMODE" options={touchpadOptions} />}
              <CheckFieldRow label={t.events.meetPanel.roundToTenths} fieldKey="ROUNDTOTENTHS" />
            </>
          )}

          {/* Autres */}
          <SectionHeader title={t.events.meetPanel.others} />
          {!collapsed.has(t.events.meetPanel.others) && (
            <>
              <TextFieldRow label={t.events.meetPanel.startMethod} fieldKey="STARTMETHOD" />
              <NumberFieldRow label={t.events.meetPanel.reserveCount} fieldKey="RESERVECOUNT" />
              <DateFieldRow label={t.events.meetPanel.deadline} fieldKey="DEADLINE" />
            </>
          )}

          {/* Période de qualification */}
          <SectionHeader title={t.events.meetPanel.qualification} />
          {!collapsed.has(t.events.meetPanel.qualification) && (
            <>
              <TextFieldRow label={t.events.meetPanel.qualiFrom} fieldKey="QUALIFROM" />
              <TextFieldRow label={t.events.meetPanel.qualiTo} fieldKey="QUALITO" />
              <SelectFieldRow label={t.events.meetPanel.qualiCourse} fieldKey="QUALICOURSE" options={[
                { value: '0', label: t.events.meetPanel.qualiCourseAll },
                { value: '1', label: t.events.meetPanel.qualiCourseSame },
              ]} />
            </>
          )}

          {/* Répartition des séries */}
          <SectionHeader title={t.events.meetPanel.seeding} />
          {!collapsed.has(t.events.meetPanel.seeding) && (
            <>
              <SelectFieldRow label={t.events.meetPanel.seedingMethod} fieldKey="SEEDMETHOD" defaultValue="1" options={[
                { value: '0', label: t.events.meetPanel.seedingCircle },
                { value: '1', label: t.events.meetPanel.seedingPyramid },
                { value: '2', label: t.events.meetPanel.seedingStraight },
              ]} />
              <NumberFieldRow label={t.events.meetPanel.fastHeatCount} fieldKey="FASTHEATCOUNT" />
              <CheckFieldRow label={t.events.meetPanel.seedBonusLast} fieldKey="SEEDBONUSLAST" />
              <CheckFieldRow label={t.events.meetPanel.seedExhLast} fieldKey="SEEDEXHLAST" />
              <CheckFieldRow label={t.events.meetPanel.seedLateLast} fieldKey="SEEDLATELAST" />
              <CheckFieldRow label={t.events.meetPanel.combineAgeGroups} fieldKey="COMBINEAGEGROUPS" />
              <NumberFieldRow label={t.events.meetPanel.minPerHeat} fieldKey="MINPERHEAT" />
              <SelectFieldRow label={t.events.meetPanel.lanesOrder} fieldKey="LANESORDER" options={[
                { value: '0', label: t.events.meetPanel.lanesOrderDefault },
                { value: '1', label: t.events.meetPanel.lanesOrderCustom },
              ]} />
            </>
          )}

          {/* Organisateur */}
          <SectionHeader title={t.events.meetPanel.organizer} />
          {!collapsed.has(t.events.meetPanel.organizer) && (
            <>
              <TextFieldRow label={t.events.meetPanel.organizerName} fieldKey="ORGANIZER" />
              <TextFieldRow label={t.events.meetPanel.hostClub} fieldKey="HOSTCLUB" />
              <TextFieldRow label={t.events.meetPanel.website} fieldKey="ORGANIZERURL" />
              <TextFieldRow label={t.events.meetPanel.resultUrl} fieldKey="RESULTURL" />
            </>
          )}

          {/* Lieu de contact */}
          <SectionHeader title={t.events.meetPanel.contact} />
          {!collapsed.has(t.events.meetPanel.contact) && (
            <>
              <TextFieldRow label={t.events.meetPanel.contactName} fieldKey="CONTACTNAME" />
              <TextFieldRow label={t.events.meetPanel.contactEmail} fieldKey="CONTACTEMAIL" />
              <TextFieldRow label={t.events.meetPanel.contactInternet} fieldKey="CONTACTINTERNET" />
            </>
          )}
          {/* Frais d'inscription */}
          <SectionHeader title="Frais d'inscription" />
          {!collapsed.has("Frais d'inscription") && (
            <>
              <FeeFieldRow label="Frais par club ($)" fieldKey="FEECLUB" />
              <FeeFieldRow label="Frais par athlète ($)" fieldKey="FEEPERSON" />
              <FeeFieldRow label="Frais par relais ($)" fieldKey="FEERELAY" />
              <FeeFieldRow label="Frais inscription tardive ($)" fieldKey="FEELATEINDIVIDUAL" />
            </>
          )}

        </tbody>
      </table>
    </div>
    </MeetConfigContext.Provider>
  )
}

// Field row components are module-scoped (see the note above CompetitionPropertiesPanel's
// field rows) so in-progress edits survive re-renders of SessionPropertiesPanel — e.g. when
// `session` prop object gets replaced by a fresh fetch while the user is still typing.
const SessionUpdateContext = createContext<(data: Record<string, unknown>) => void>(() => {})

function TextRow({ label, value, field }: { label: string; value: string; field: string }) {
  const onUpdate = useContext(SessionUpdateContext)
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="text"
          className="w-full border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          defaultValue={value}
          onBlur={(e) => {
            if (e.target.value !== value) onUpdate({ [field]: e.target.value || null })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </td>
    </tr>
  )
}

function DateRow({ label, value, field }: { label: string; value: string | undefined; field: string }) {
  const onUpdate = useContext(SessionUpdateContext)
  // Controlled input so the field re-syncs when `session.date` changes (e.g. after a
  // save, a fresh fetch, or an external update). A plain uncontrolled defaultValue is
  // only honored on mount and the panel isn't remounted when the same session's date
  // changes (it's keyed on session id), so the field would otherwise show a stale date.
  //
  // An <input type="date"> only renders a value in strict YYYY-MM-DD form; a datetime
  // string like "2026-11-28T00:00:00" (which some backends return for a DATE column)
  // is silently rejected and shows blank. toDateInput() normalizes it (see dateFormat.ts).
  const [val, setVal] = useState(toDateInput(value))
  useEffect(() => { setVal(toDateInput(value)) }, [value])
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="date"
          className="w-full border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={(e) => {
            if (e.target.value !== toDateInput(value)) onUpdate({ [field]: e.target.value || null })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </td>
    </tr>
  )
}

function NumberRow({ label, value, field }: { label: string; value: number | undefined; field: string }) {
  const onUpdate = useContext(SessionUpdateContext)
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="number"
          className="w-24 border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          defaultValue={value ?? ''}
          onBlur={(e) => {
            const v = e.target.value ? Number(e.target.value) : null
            onUpdate({ [field]: v })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </td>
    </tr>
  )
}

function CheckRow({ label, value, field }: { label: string; value: boolean; field: string }) {
  const onUpdate = useContext(SessionUpdateContext)
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <input
          type="checkbox"
          className="w-4 h-4"
          checked={value}
          onChange={(e) => onUpdate({ [field]: e.target.checked })}
        />
      </td>
    </tr>
  )
}

function SelectRow({ label, value, field, options }: { label: string; value: string | number | undefined; field: string; options: { value: string | number; label: string }[] }) {
  const onUpdate = useContext(SessionUpdateContext)
  return (
    <tr className="border-b border-gray-100 hover:bg-gray-50">
      <td className="px-4 py-0.5 text-gray-600 w-64">{label}</td>
      <td className="px-2 py-0.5">
        <select
          className="border border-gray-200 rounded px-1 py-0 text-xs focus:border-blue-400 focus:outline-none"
          value={value ?? ''}
          onChange={(e) => {
            const v = e.target.value === '' ? null : isNaN(Number(e.target.value)) ? e.target.value : Number(e.target.value)
            onUpdate({ [field]: v })
          }}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
          </select>
        </td>
      </tr>
    )
  }

function SessionPropertiesPanel({
  session,
  onUpdate,
  isBeachMeet,
}: {
  session: Session
  onUpdate: (data: Record<string, unknown>) => void
  isBeachMeet: boolean
}) {
  const { t } = useLang()
  const mp = t.events.meetPanel
  const sp = t.events.sessionPanel
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  function toggleSection(title: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(title) ? next.delete(title) : next.add(title)
      return next
    })
  }

  function SectionHeader({ title }: { title: string }) {
    const isCollapsed = collapsed.has(title)
    return (
      <tr className="cursor-pointer select-none" onClick={() => toggleSection(title)}>
        <td colSpan={2} className="bg-gray-100 border-b border-gray-200 font-semibold text-xs px-2 py-1">
          <span className="mr-1 text-gray-500">{isCollapsed ? '▶' : '▼'}</span>
          {title}
        </td>
      </tr>
    )
  }

  // LENEX course names, same as the meet-level COURSE — each backend stores its own number
  const poolOptions = [
    { value: 'LCM', label: mp.pool50m },
    { value: 'SCM', label: mp.pool25m },
    { value: 'SCY', label: mp.pool25y },
  ]
  const timingOptions = [
    { value: '', label: '—' },
    { value: 0, label: mp.timingManual },
    { value: 1, label: mp.timingSemiAuto },
    { value: 2, label: mp.timingAutomatic },
  ]
  const touchpadOptions = [
    { value: '', label: '—' },
    { value: 0, label: mp.touchNone },
    { value: 1, label: mp.touchOneSide },
    { value: 2, label: mp.touchBothSides },
  ]

  const courseValue = session.course ?? (session.poolSize === 50 ? 'LCM' : 'SCM')

  return (
    <SessionUpdateContext.Provider value={onUpdate}>
    <div className="text-xs">
      {/* Header */}
      <div className="flex items-center h-7 bg-gray-50 border-b border-gray-200 px-3 font-semibold text-gray-700 sticky top-0 z-10">
        <svg className="w-4 h-4 mr-2 text-blue-400" fill="currentColor" viewBox="0 0 20 20">
          <rect x="3" y="4" width="14" height="13" rx="1" />
          <path d="M7 2v4M13 2v4M3 9h14" stroke="white" strokeWidth="1.5" fill="none" />
        </svg>
        {sp.title}
      </div>

      <div className="flex border-b border-gray-200 bg-gray-50">
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.designationCol}</div>
        <div className="flex-1 px-3 py-0.5 font-semibold text-gray-500">{t.events.eventPanel.valueCol}</div>
      </div>

      <table className="w-full border-collapse">
        <tbody>
          {/* General */}
          <SectionHeader title={mp.general} />
          {!collapsed.has(mp.general) && (
            <>
              <NumberRow label={mp.number} value={session.number} field="sessionnumber" />
              <DateRow label={sp.date} value={session.date} field="startdate" />
              <TextRow label={mp.name} value={session.name} field="name" />
            </>
          )}

          {/* Pool and timing */}
          <SectionHeader title={sp.poolTiming} />
          {!collapsed.has(sp.poolTiming) && (
            <>
              <SelectRow label={mp.poolLength} value={courseValue} field="course" options={poolOptions} />
              <NumberRow label={mp.laneMin} value={session.laneMin} field="lanemin" />
              <NumberRow label={mp.laneMax} value={session.laneMax} field="lanemax" />
              {!isBeachMeet && <SelectRow label={mp.timingSystem} value={session.timing} field="timing" options={timingOptions} />}
              {!isBeachMeet && <SelectRow label={mp.touchpads} value={session.touchpadMode} field="touchpadmode" options={touchpadOptions} />}
              <CheckRow label={mp.roundToTenths} value={session.roundToTenths ?? false} field="roundtotenths" />
            </>
          )}
        </tbody>
      </table>
    </div>
    </SessionUpdateContext.Provider>
  )
}
