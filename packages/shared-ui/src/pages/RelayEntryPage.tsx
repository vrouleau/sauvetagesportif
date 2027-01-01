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

import { useState, useEffect, useCallback, useMemo } from 'react'
import { useLang } from '../context/LangContext'
import { eventDisplayName } from '../logic/eventName'
import { useRegistrationApi } from '../context/RegistrationApiContext'
import type { RelayPageData, RelayEventGroup, RelayTeam, EligibleAthlete, Club } from '../data/api'
import { isAgeCodeAllowedOnTeam, wouldMissNativeAnchor } from '../logic/relayRules'
import { entryTimeAfterMemberChange, relayEntryTimeStatus, suggestRelayEntryTime } from '../logic/relayEntryTime'
import { formatEntryTime, parseEntryTime } from '../logic/timeFormat'
import TimeInput from '../components/TimeInput'
import HelpTip from '../components/HelpTip'

// ─── Types ────────────────────────────────────────────────────────────────────

interface RelayEntryPageProps {
  role: 'admin' | 'coach' | 'organizer'
  clubId?: number
  refreshKey?: number
  onPrint?: () => void   // Callback to open the printable entries report (team-app)
}

interface DeleteConfirmState {
  open: boolean
  teamId: number
  teamNumber: string
}

interface ErrorToast {
  message: string
  type: 'conflict' | 'error'
}

// ─── FlatRelayEvent: merged event + age info for flat display ─────────────────

interface FlatRelayEvent {
  eventId: number
  eventName: string
  eventNameEn?: string
  swimstyleId: number
  relaycount: number
  gender: 'M' | 'F' | 'X'
  eventNumber: number
  ageCodes: string[]  // all age codes for this event
}

const SERC_STYLE_ID = 530

function findTeam(data: RelayPageData, teamId: number): RelayTeam | undefined {
  for (const teams of Object.values(data.teamsByEvent)) {
    const found = teams.find(team => team.id === teamId)
    if (found) return found
  }
  return undefined
}

// A team is complete once every position (1..relaycount) has an assigned athlete.
function isTeamComplete(team: RelayTeam, relaycount: number): boolean {
  const filledPositionCount = new Set(
    team.members.filter(m => m.athleteId != null).map(m => m.position)
  ).size
  return filledPositionCount >= relaycount
}

// ─── RelayEventCard ───────────────────────────────────────────────────────────

// isAgeCodeAllowedOnTeam / wouldMissNativeAnchor (imported above, shared with meet-app's
// src/main/index.ts) implement the age-composition rule: a team is anchored to the event's
// own age category (`nativeCode`, e.g. "Open" for an Open relay event) — members must be from
// that exact category, or the single adjacent-younger category (swim-up), and at least half
// the team must be real (not up-categorized) members of the exact category (#159).

function RelayEventCard({
  event,
  teams,
  eligibleAthletes,
  ageCategoryOrder,
  isDisabled,
  onMemberChange,
  onNameChange,
  onSetHC,
  onEntryTimeChange,
  onCreateTeam,
  onDeleteTeam,
}: {
  event: FlatRelayEvent
  teams: RelayTeam[]
  eligibleAthletes: EligibleAthlete[]
  ageCategoryOrder: string[]
  isDisabled: boolean
  onMemberChange: (teamId: number, position: number, athleteId: number | null) => void
  onNameChange: (teamId: number, name: string | null) => void
  onSetHC?: (teamId: number, isHC: boolean) => void
  /** Present only when this event takes an entry time (pool, not SERC). */
  onEntryTimeChange?: (teamId: number, entryTimeMs: number | null) => void
  onCreateTeam: (eventId: number) => void
  onDeleteTeam: (team: RelayTeam) => void
}) {
  const { t, lang } = useLang()
  const [creating, setCreating] = useState(false)

  const handleAddTeam = useCallback(async () => {
    setCreating(true)
    try {
      onCreateTeam(event.eventId)
    } finally {
      setCreating(false)
    }
  }, [event.eventId, onCreateTeam])

  const maxTeamsReached = teams.length >= 26

  return (
    <div data-tour="relay-event-card" className="border border-gray-300 rounded p-3 bg-white">
      {/* Event header */}
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-sm font-medium text-gray-800">
          #{event.eventNumber} — {eventDisplayName({ nameFr: event.eventName, nameEn: event.eventNameEn }, lang)}
          {event.ageCodes.length > 0 && (
            <span className="text-gray-500 font-normal"> ({event.ageCodes.join(', ')})</span>
          )}
        </h4>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-500">
            {event.relaycount}x | {t.events.genderOptionLabel(event.gender)}
          </span>
          <button
            type="button"
            onClick={handleAddTeam}
            disabled={isDisabled || maxTeamsReached || creating}
            className="px-2 py-0.5 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed"
          >
            {t.relay.addTeam}
          </button>
        </div>
      </div>

      {/* Teams list */}
      {teams.length === 0 ? (
        <p className="text-xs text-gray-400 italic">{t.relay.emptyPosition}</p>
      ) : (
        <div className="space-y-2">
          {teams.map(team => (
            <RelayTeamRow
              key={team.id}
              team={team}
              event={event}
              ageCode=""
              eligibleAthletes={eligibleAthletes}
              ageCategoryOrder={ageCategoryOrder}
              allTeamsForEvent={teams}
              isDisabled={isDisabled}
              onMemberChange={onMemberChange}
              onNameChange={onNameChange}
              onSetHC={onSetHC}
              onEntryTimeChange={onEntryTimeChange}
              onDeleteTeam={onDeleteTeam}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ─── RelayTeamRow ─────────────────────────────────────────────────────────────
// Full interactive team row with member dropdowns and editable team name

function RelayTeamRow({
  team,
  event,
  eligibleAthletes,
  ageCategoryOrder,
  allTeamsForEvent,
  isDisabled,
  onMemberChange,
  onNameChange,
  onSetHC,
  onEntryTimeChange,
  onDeleteTeam,
}: {
  team: RelayTeam
  event: RelayEventGroup | FlatRelayEvent
  ageCode: string
  eligibleAthletes: EligibleAthlete[]
  ageCategoryOrder: string[]
  allTeamsForEvent: RelayTeam[]
  isDisabled: boolean
  onMemberChange: (teamId: number, position: number, athleteId: number | null) => void
  onNameChange: (teamId: number, name: string | null) => void
  onSetHC?: (teamId: number, isHC: boolean) => void
  onEntryTimeChange?: (teamId: number, entryTimeMs: number | null) => void
  onDeleteTeam: (team: RelayTeam) => void
}) {
  const { t } = useLang()

  // Generate default display name:
  // - If no custom name + at least one member assigned: hyphenated last names
  // - If no custom name + no members: team number letter
  const defaultGeneratedName = useMemo(() => {
    const assignedMembers = team.members.filter(m => m.athleteName)
    if (assignedMembers.length > 0) {
      return assignedMembers.map(m => m.athleteName!.split(',')[0].trim()).join('/')
    }
    return team.teamNumber
  }, [team.members, team.teamNumber])

  // Compute athletes assigned to OTHER teams for the same event/ageCode (cross-team filter)
  const crossTeamAssignedIds = useMemo(() => {
    const ids = new Set<number>()
    for (const otherTeam of allTeamsForEvent) {
      if (otherTeam.id === team.id) continue
      for (const member of otherTeam.members) {
        if (member.athleteId != null) {
          ids.add(member.athleteId)
        }
      }
    }
    return ids
  }, [allTeamsForEvent, team.id])

  // Compute athletes assigned to THIS team (intra-team filter)
  const intraTeamAssignedIds = useMemo(() => {
    const ids = new Set<number>()
    for (const member of team.members) {
      if (member.athleteId != null) {
        ids.add(member.athleteId)
      }
    }
    return ids
  }, [team.members])

  // Local draft for team name — save on blur/Enter instead of firing a PUT per keystroke
  const [nameDraft, setNameDraft] = useState(team.teamName ?? '')
  useEffect(() => {
    setNameDraft(team.teamName ?? '')
  }, [team.teamName])

  const commitName = useCallback(() => {
    const normalized = nameDraft.length === 0 ? null : nameDraft
    if (normalized === (team.teamName ?? null)) return
    onNameChange(team.id, normalized)
  }, [nameDraft, team.id, team.teamName, onNameChange])

  const handleNameKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.currentTarget.blur()
    } else if (e.key === 'Escape') {
      setNameDraft(team.teamName ?? '')
      e.currentTarget.blur()
    }
  }, [team.teamName])

  // Handle member dropdown change
  const handleMemberSelect = useCallback((position: number, value: string) => {
    const athleteId = value === '' ? null : Number(value)
    onMemberChange(team.id, position, athleteId)
  }, [team.id, onMemberChange])

  // Highlighted so coaches can spot missing members at a glance.
  const isComplete = useMemo(() => isTeamComplete(team, event.relaycount), [team, event.relaycount])

  return (
    <div
      data-tour="relay-team-row"
      className={`border rounded px-3 py-2 ${isComplete ? 'bg-gray-50 border-gray-200' : 'bg-amber-50 border-amber-300'}`}
      title={isComplete ? undefined : t.relay.incompleteTeam}
    >
      {/* Team header with team number, editable name, and delete button.
          No age-group label here — it's redundant with the event card's own
          age category shown in the header (a team always anchors to that). */}
      <div data-tour="relay-team-controls" className="flex items-center gap-2 mb-2">
        <span className="text-xs font-semibold text-blue-700 shrink-0">
          {team.teamNumber}
        </span>
        <input
          type="text"
          value={nameDraft}
          onChange={e => setNameDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={handleNameKeyDown}
          placeholder={defaultGeneratedName}
          maxLength={50}
          disabled={isDisabled}
          aria-label={t.relay.teamName}
          className="flex-1 text-xs border border-gray-300 rounded px-2 py-1 bg-white disabled:bg-gray-100 disabled:text-gray-500 min-w-0"
        />
        {onEntryTimeChange && (
          <label className="flex items-center gap-1 text-xs text-gray-600 shrink-0">
            {t.relay.entryTime}
            <TimeInput
              key={`${team.id}-${team.entryTimeMs ?? ''}`}
              defaultValue={formatEntryTime(team.entryTimeMs)}
              disabled={isDisabled}
              title={t.relay.entryTimeTitle}
              onSave={v => {
                const ms = parseEntryTime(v)
                if (ms === undefined) return
                if ((ms ?? null) === (team.entryTimeMs || null)) return
                onEntryTimeChange(team.id, ms)
              }}
            />
            <RelayEntryTimeHelp team={team} />
          </label>
        )}
        {onSetHC && (
          <label className="flex items-center gap-1 text-xs text-gray-600 shrink-0" title={t.relay.hcTitle}>
            <input
              type="checkbox"
              checked={!!team.hc}
              disabled={isDisabled}
              className="w-3.5 h-3.5"
              onChange={(e) => onSetHC(team.id, e.target.checked)}
            />
            {t.relay.hc}
          </label>
        )}
        <button
          type="button"
          onClick={() => onDeleteTeam(team)}
          disabled={isDisabled}
          className="text-red-500 hover:text-red-700 disabled:text-gray-300 disabled:cursor-not-allowed text-sm leading-none shrink-0"
          aria-label={`Delete team ${team.teamNumber}`}
        >
          ×
        </button>
      </div>

      {/* Member position dropdowns */}
      <div data-tour="relay-team-positions" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: event.relaycount }, (_, i) => {
          const position = i + 1
          const currentMember = team.members.find(m => m.position === position)
          const currentAthleteId = currentMember?.athleteId ?? null

          // Filter eligible athletes for this position:
          // - Exclude athletes assigned to OTHER positions on THIS team (intra-team)
          // - Exclude athletes assigned to OTHER teams for same event/ageCode (cross-team)
          // - For mixed (X) events: enforce N/2 men + N/2 women balance
          // - For age groups: exclude athletes that would make a valid majority impossible
          // - BUT keep the currently selected athlete for this position in the list

          // For mixed events, compute gender counts on this team (excluding current position)
          // SERC events (swimstyle 530) have no restrictions, neither does an HC (exhibition) team —
          // it's frequently an ad-hoc pickup team that couldn't validly compose otherwise.
          const isSERC = event.swimstyleId === 530
          const isHC = !!team.hc
          let allowedGender: 'M' | 'F' | null = null
          if (!isSERC && !isHC && event.gender === 'X') {
            const maxPerGender = event.relaycount / 2
            let mCount = 0
            let fCount = 0
            for (const m of team.members) {
              if (m.position === position || m.athleteId == null) continue
              const assigned = eligibleAthletes.find(a => a.id === m.athleteId)
              if (assigned?.gender === 'M') mCount++
              else if (assigned?.gender === 'F') fCount++
            }
            if (mCount >= maxPerGender) allowedGender = 'F'
            else if (fCount >= maxPerGender) allowedGender = 'M'
          }

          // For age group filtering: compute current age groups on this team (excluding
          // current position), and how many other positions are still unfilled after this one.
          // The event's own age category (nativeCode) is only well-defined when the event
          // card represents exactly one category — the common case. Otherwise skip the
          // anchor rule (permissive) rather than guess which category is "native".
          const nativeCode = 'ageCodes' in event && event.ageCodes.length === 1 ? event.ageCodes[0] : null
          const currentAgeGroups: string[] = []
          let filledCount = 0
          for (const m of team.members) {
            if (m.position === position || m.athleteId == null) continue
            filledCount++
            const assigned = eligibleAthletes.find(a => a.id === m.athleteId)
            const assignedReal = assigned?.realAgeGroup ?? assigned?.ageGroup
            if (assignedReal) currentAgeGroups.push(assignedReal)
          }
          const remainingAfterThis = event.relaycount - filledCount - 1

          const filteredAthletes = eligibleAthletes.filter(athlete => {
            // Always show the currently assigned athlete for this position
            if (athlete.id === currentAthleteId) return true
            // Exclude if assigned elsewhere on this team
            if (intraTeamAssignedIds.has(athlete.id) && athlete.id !== currentAthleteId) return false
            // Exclude if assigned to another team for same event
            if (crossTeamAssignedIds.has(athlete.id)) return false
            // For M/F events: hard-filter by event gender
            if (!isSERC && !isHC && event.gender !== 'X' && athlete.gender !== event.gender) return false
            // For mixed events: exclude gender that has reached its quota
            if (!isSERC && !isHC && allowedGender != null && athlete.gender !== allowedGender) return false
            // Age group check: a team is anchored to the event's own category — members
            // must be from that exact category or the single adjacent-younger one, by both
            // their registration and their real category, and at least half the team must
            // be REAL members of the exact category (#159) — an up-categorized athlete counts
            // as their real, younger category. Only blocks once it can no longer be reached.
            if (!isSERC && !isHC && athlete.ageGroup && nativeCode) {
              const real = athlete.realAgeGroup ?? athlete.ageGroup
              if (!isAgeCodeAllowedOnTeam(athlete.ageGroup, nativeCode, ageCategoryOrder)) return false
              if (!isAgeCodeAllowedOnTeam(real, nativeCode, ageCategoryOrder)) return false
              if (wouldMissNativeAnchor(currentAgeGroups, real, nativeCode, remainingAfterThis, event.relaycount)) return false
            }
            return true
          })

          // If current athlete is assigned but not in the eligible list, add them so they appear in the dropdown
          if (currentAthleteId != null && !filteredAthletes.some(a => a.id === currentAthleteId)) {
            const memberName = currentMember?.athleteName ?? `Athlete #${currentAthleteId}`
            filteredAthletes.unshift({ id: currentAthleteId, name: memberName, beachNumber: currentMember?.beachNumber, gender: 'M' as const })
          }

          // Beach meets (meet-app): the bib comes first in each option and the list is in bib order —
          // last-minute exhibition teams are called out by beach number, and typing a bib in the
          // dropdown jumps straight to it. Athletes without a bib go last, by name.
          if (filteredAthletes.some(a => a.beachNumber)) {
            filteredAthletes.sort((a, b) => {
              if (!a.beachNumber !== !b.beachNumber) return a.beachNumber ? -1 : 1
              return (a.beachNumber ?? '').localeCompare(b.beachNumber ?? '') || a.name.localeCompare(b.name)
            })
          }

          const hasOptions = filteredAthletes.length > 0 || currentAthleteId != null

          return (
            <div key={position} className="flex flex-col">
              <label className="text-xs text-gray-400 mb-0.5">
                {t.relay.positionLabel(position)}
              </label>
              {hasOptions ? (
                <select
                  value={currentAthleteId?.toString() ?? ''}
                  onChange={(e) => handleMemberSelect(position, e.target.value)}
                  disabled={isDisabled}
                  className="text-xs border border-gray-300 rounded px-2 py-1 bg-white disabled:bg-gray-100 disabled:text-gray-500"
                >
                  <option value="">{t.relay.emptyPosition}</option>
                  {filteredAthletes.map(athlete => (
                    <option key={athlete.id} value={athlete.id}>
                      {athlete.beachNumber ? `${athlete.beachNumber}  ` : ''}{athlete.name}{athlete.realAgeGroup && athlete.realAgeGroup !== athlete.ageGroup ? ' ↑' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-gray-400 italic py-1">
                  {t.relay.noEligibleAthletes}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─── RelayEntryPage Component ─────────────────────────────────────────────────

export default function RelayEntryPage({ role, clubId, refreshKey, onPrint }: RelayEntryPageProps) {
  const { t } = useLang()
  const api = useRegistrationApi()

  const [pageData, setPageData] = useState<RelayPageData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Admin club filter state — clubs with real DB IDs for relay filtering
  const [clubs, setClubs] = useState<Club[]>([])
  const [selectedClubId, setSelectedClubId] = useState<number | undefined>(clubId)

  // Load clubs for admin/organizer filter
  useEffect(() => {
    if (role === 'admin' || role === 'organizer') {
      // Try Electron IPC first (meet-app has real DB club IDs via dedicated handler)
      const ipcDb = (window as unknown as { api?: { db?: Record<string, (...args: unknown[]) => Promise<unknown>> } }).api?.db
      const clubsPromise = ipcDb?.getClubsReal
        ? (ipcDb.getClubsReal() as Promise<Club[]>)
        : api.getClubs()

      clubsPromise.then(loadedClubs => {
        setClubs(loadedClubs)
        if (!selectedClubId && loadedClubs.length > 0) {
          setSelectedClubId(loadedClubs[0].id)
        }
      }).catch(() => {})
    }
  }, [role, api])

  // Load relay page data — for admin/organizer, loads when a club is selected; for coach, loads immediately
  const loadData = useCallback(async (): Promise<RelayPageData | null> => {
    if ((role === 'admin' || role === 'organizer') && !selectedClubId) return null
    setLoading(true)
    setError(null)
    try {
      const data = await api.getRelayPageData(selectedClubId)
      setPageData(data)
      return data
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load relay data')
      return null
    } finally {
      setLoading(false)
    }
  }, [api, selectedClubId, role])

  useEffect(() => {
    loadData()
  }, [loadData, refreshKey])

  // Handle admin club filter change
  const handleClubFilterChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedClubId(Number(e.target.value))
  }, [])

  // Determine if controls should be disabled (closure enforcement for coach)
  const isClosed = pageData?.isClosed ?? false
  const isDisabled = isClosed && role === 'coach'

  // ─── Error toast state (auto-dismissing) ─────────────────────────────────────
  const [errorToast, setErrorToast] = useState<ErrorToast | null>(null)

  useEffect(() => {
    if (!errorToast) return
    const timer = setTimeout(() => setErrorToast(null), 5000)
    return () => clearTimeout(timer)
  }, [errorToast])

  const dismissToast = useCallback(() => setErrorToast(null), [])

  // ─── Member assignment handler ──────────────────────────────────────────────
  const handleMemberChange = useCallback(async (teamId: number, position: number, athleteId: number | null) => {
    const before = pageData ? findTeam(pageData, teamId) : undefined
    try {
      await api.setRelayTeamMember(teamId, position, athleteId)
      // Reload data to reflect changes across all teams/dropdowns
      const fresh = await loadData()
      // Pool relays: keep the suggested entry time (average of members' relay best
      // times) in step with the members, unless the coach typed a time.
      const after = fresh ? findTeam(fresh, teamId) : undefined
      if (before && after && api.setRelayTeamEntryTime && fresh?.meetType !== 'BEACH') {
        const next = entryTimeAfterMemberChange(before.members, before.entryTimeMs, after.members)
        if (next !== undefined) {
          await api.setRelayTeamEntryTime(teamId, next)
          await loadData()
        }
      }
    } catch (err: unknown) {
      // Detect 409 Conflict: HTTP adapter sets err.status = 409 + err.detail,
      // IPC adapter throws plain Error with message containing conflict info
      const status = (err as { status?: number }).status
      const detail = (err as { detail?: string }).detail

      if (status === 409) {
        // 409 Conflict from HTTP adapter — use server detail message
        setErrorToast({
          message: detail || 'Athlete is already assigned to another team for this event',
          type: 'conflict',
        })
      } else if (
        err instanceof Error &&
        (err.message.includes('already assigned') || err.message.includes('uniqueness'))
      ) {
        // IPC adapter throws plain Error with conflict description
        setErrorToast({ message: err.message, type: 'conflict' })
      } else {
        // Generic error
        setErrorToast({
          message: err instanceof Error ? err.message : 'Failed to update member',
          type: 'error',
        })
      }
      // Do NOT modify local state — dropdown reverts on next render since loadData is not called
    }
  }, [api, loadData, pageData])

  // ─── Team name change handler ───────────────────────────────────────────────
  const handleNameChange = useCallback(async (teamId: number, name: string | null) => {
    try {
      await api.setRelayTeamName(teamId, name)
      // Update local state functionally so concurrent edits never overwrite each other
      setPageData(prev => {
        if (!prev) return prev
        const teamsByEvent = { ...prev.teamsByEvent }
        for (const key of Object.keys(teamsByEvent)) {
          teamsByEvent[key] = teamsByEvent[key].map(team =>
            team.id === teamId ? { ...team, teamName: name } : team
          )
        }
        return { ...prev, teamsByEvent }
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update team name')
    }
  }, [api])

  // ─── HC (hors concours / exhibition) toggle handler ─────────────────────────
  const handleSetHC = useCallback(async (teamId: number, isHC: boolean) => {
    try {
      await api.setRelayTeamHC?.(teamId, isHC)
      setPageData(prev => {
        if (!prev) return prev
        const teamsByEvent = { ...prev.teamsByEvent }
        for (const key of Object.keys(teamsByEvent)) {
          teamsByEvent[key] = teamsByEvent[key].map(team =>
            team.id === teamId ? { ...team, hc: isHC } : team
          )
        }
        return { ...prev, teamsByEvent }
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update HC status')
    }
  }, [api])

  // ─── Entry time handler (pool relays) ───────────────────────────────────────
  const handleEntryTimeChange = useCallback(async (teamId: number, entryTimeMs: number | null) => {
    try {
      await api.setRelayTeamEntryTime?.(teamId, entryTimeMs)
      setPageData(prev => {
        if (!prev) return prev
        const teamsByEvent = { ...prev.teamsByEvent }
        for (const key of Object.keys(teamsByEvent)) {
          teamsByEvent[key] = teamsByEvent[key].map(team =>
            team.id === teamId ? { ...team, entryTimeMs } : team
          )
        }
        return { ...prev, teamsByEvent }
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update entry time')
    }
  }, [api])

  // Entry times apply to pool relays only — beach relays are ranked, SERC is judged.
  const isBeachMeet = pageData?.meetType === 'BEACH'

  // ─── Team creation handler ──────────────────────────────────────────────────
  const [creatingTeam, setCreatingTeam] = useState(false)

  const handleCreateTeam = useCallback(async (eventId: number) => {
    if (creatingTeam) return
    setCreatingTeam(true)
    setError(null)
    try {
      // Pass empty ageCode — age group is determined by members, not pre-assigned
      await api.createRelayTeam(eventId, '', selectedClubId)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create team')
    } finally {
      setCreatingTeam(false)
    }
  }, [api, selectedClubId, loadData, creatingTeam])

  // ─── Team deletion handler ──────────────────────────────────────────────────
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState>({ open: false, teamId: 0, teamNumber: '' })
  const [deletingTeam, setDeletingTeam] = useState(false)

  const performDeleteTeam = useCallback(async (teamId: number) => {
    if (deletingTeam) return
    setDeletingTeam(true)
    setError(null)
    try {
      await api.deleteRelayTeam(teamId)
      await loadData()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete team')
    } finally {
      setDeletingTeam(false)
      setDeleteConfirm({ open: false, teamId: 0, teamNumber: '' })
    }
  }, [api, loadData, deletingTeam])

  const handleDeleteTeam = useCallback((team: RelayTeam) => {
    // Check if any members are assigned
    const hasMembers = team.members.some(m => m.athleteId != null)
    if (!hasMembers) {
      // No members — delete immediately without confirmation
      performDeleteTeam(team.id)
    } else {
      // Has members — show confirmation dialog
      setDeleteConfirm({ open: true, teamId: team.id, teamNumber: team.teamNumber })
    }
  }, [performDeleteTeam])

  const confirmDeleteTeam = useCallback(() => {
    performDeleteTeam(deleteConfirm.teamId)
  }, [performDeleteTeam, deleteConfirm.teamId])

  const cancelDeleteTeam = useCallback(() => {
    setDeleteConfirm({ open: false, teamId: 0, teamNumber: '' })
  }, [])

  // Flatten all events from all age categories into a single list, sorted by event number
  // NOTE: Must be above early returns to satisfy React hooks rules
  // Each event appears ONCE, with all its age codes collected
  const flatEvents: FlatRelayEvent[] = useMemo(() => {
    if (!pageData || !pageData.ageCategories) return []
    const eventMap = new Map<number, FlatRelayEvent>()
    for (const cat of pageData.ageCategories) {
      if (!cat.events) continue
      for (const ev of cat.events) {
        if (!eventMap.has(ev.eventId)) {
          eventMap.set(ev.eventId, {
            eventId: ev.eventId,
            eventName: ev.eventName,
            eventNameEn: ev.eventNameEn,
            swimstyleId: ev.swimstyleId,
            relaycount: ev.relaycount,
            gender: ev.gender,
            eventNumber: ev.eventNumber,
            ageCodes: [cat.ageCode],
          })
        } else {
          const existing = eventMap.get(ev.eventId)!
          if (!existing.ageCodes.includes(cat.ageCode)) {
            existing.ageCodes.push(cat.ageCode)
          }
        }
      }
    }
    const events = Array.from(eventMap.values())
    events.sort((a, b) => a.eventNumber - b.eventNumber)
    return events
  }, [pageData])

  // Age category codes sorted youngest → oldest, used to check that a team's
  // members span at most 2 adjacent age categories (see wouldBreakAgeGroupComposition)
  const ageCategoryOrder: string[] = useMemo(() => {
    if (!pageData || !pageData.ageCategories) return []
    return [...pageData.ageCategories].sort((a, b) => a.ageMin - b.ageMin).map(c => c.ageCode)
  }, [pageData])

  // Whether any team across any event is missing a member — surfaced next to the
  // page title so coaches don't have to scroll through every event to notice.
  const hasIncompleteTeams: boolean = useMemo(() => {
    if (!pageData) return false
    for (const event of flatEvents) {
      for (const ac of event.ageCodes) {
        const teams = pageData.teamsByEvent[`${event.eventId}-${ac}`] || []
        if (teams.some(team => !isTeamComplete(team, event.relaycount))) return true
      }
    }
    return false
  }, [pageData, flatEvents])

  // Total team count across every event/age category currently visible
  // (same scope as hasIncompleteTeams — respects the admin/organizer club filter).
  const totalTeamsCount: number = useMemo(() => {
    if (!pageData) return 0
    let count = 0
    for (const event of flatEvents) {
      for (const ac of event.ageCodes) {
        count += (pageData.teamsByEvent[`${event.eventId}-${ac}`] || []).length
      }
    }
    return count
  }, [pageData, flatEvents])

  // ─── Loading state ──────────────────────────────────────────────────────────
  if (loading && !pageData) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-gray-500 text-xs">{t.registration.loading}</p>
      </div>
    )
  }

  // ─── Error state ────────────────────────────────────────────────────────────
  if (error && !pageData) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <p className="text-red-600 text-sm">{error}</p>
        <button
          onClick={loadData}
          className="px-4 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700"
        >
          Retry
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div data-tour="relay-header" className="px-4 py-3 bg-white border-b border-gray-300 shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-gray-800">{t.relay.pageTitle}</h2>
          <span className="text-xs text-gray-500 bg-white border border-gray-300 rounded px-2 py-0.5">
            {t.relay.teamsCount(totalTeamsCount)}
          </span>
          {hasIncompleteTeams && (
            <span className="text-xs font-medium text-amber-700 bg-amber-100 border border-amber-300 rounded px-2 py-0.5">
              {t.relay.incompleteTeamsWarning}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Admin/organizer club filter */}
          {(role === 'admin' || role === 'organizer') && clubs.length > 0 && (
            <select
              value={selectedClubId ?? ''}
              onChange={handleClubFilterChange}
              className="border border-gray-300 px-2 py-1 rounded text-xs"
            >
              {clubs.map(club => (
                <option key={club.id} value={club.id}>
                  {club.name}
                </option>
              ))}
            </select>
          )}
          {onPrint && (
            <button
              data-tour="relay-print"
              onClick={onPrint}
              className="px-3 py-1 bg-gray-600 text-white text-xs rounded hover:bg-gray-700"
            >
              {t.relay.printEntries}
            </button>
          )}
        </div>
      </div>

      {/* Closure message */}
      {isClosed && role === 'coach' && (
        <div className="px-4 py-2 bg-red-50 border-b border-red-200">
          <p className="text-xs text-red-600 font-medium">{t.relay.closureMessage}</p>
        </div>
      )}

      {/* Content — flat list of events */}
      <div className="flex-1 overflow-auto p-4">
        {flatEvents.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-gray-500 italic">{t.relay.noRelayEvents}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {flatEvents.map(event => {
              // Merge all teams and eligible athletes across all age codes for this event
              const allTeams: RelayTeam[] = []
              const allEligible: EligibleAthlete[] = []
              const seenEligibleIds = new Set<number>()
              for (const ac of event.ageCodes) {
                const key = `${event.eventId}-${ac}`
                const teams = pageData?.teamsByEvent[key] || []
                allTeams.push(...teams)
                for (const ath of (pageData?.eligibleAthletes[key] || [])) {
                  if (!seenEligibleIds.has(ath.id)) {
                    seenEligibleIds.add(ath.id)
                    allEligible.push(ath)
                  }
                }
              }
              return (
                <RelayEventCard
                  key={event.eventId}
                  event={event}
                  teams={allTeams}
                  eligibleAthletes={allEligible}
                  ageCategoryOrder={ageCategoryOrder}
                  isDisabled={isDisabled}
                  onMemberChange={handleMemberChange}
                  onNameChange={handleNameChange}
                  onSetHC={api.setRelayTeamHC ? handleSetHC : undefined}
                  onEntryTimeChange={
                    api.setRelayTeamEntryTime && !isBeachMeet && event.swimstyleId !== SERC_STYLE_ID
                      ? handleEntryTimeChange
                      : undefined
                  }
                  onCreateTeam={handleCreateTeam}
                  onDeleteTeam={handleDeleteTeam}
                />
              )
            })}
          </div>
        )}
      </div>

      {/* Error toast (auto-dismisses after 5 seconds) */}
      {errorToast && (
        <div
          className={`absolute bottom-4 right-4 text-xs px-3 py-2 rounded shadow flex items-center gap-2 max-w-sm ${
            errorToast.type === 'conflict'
              ? 'bg-amber-100 border border-amber-400 text-amber-800'
              : 'bg-red-100 border border-red-300 text-red-700'
          }`}
          role="alert"
        >
          <span className="flex-1">{errorToast.message}</span>
          <button
            type="button"
            onClick={dismissToast}
            className={`shrink-0 text-sm leading-none font-bold ${
              errorToast.type === 'conflict'
                ? 'text-amber-600 hover:text-amber-800'
                : 'text-red-500 hover:text-red-700'
            }`}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}

      {/* Persistent error banner (when data is loaded but a non-toast operation fails) */}
      {error && pageData && !errorToast && (
        <div className="absolute bottom-4 right-4 bg-red-100 border border-red-300 text-red-700 text-xs px-3 py-2 rounded shadow">
          {error}
        </div>
      )}

      {/* Delete Team Confirmation Dialog */}
      {deleteConfirm.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white border border-gray-400 shadow-xl w-[360px] text-xs">
            <div className="flex items-center justify-between bg-gray-700 text-white px-3 py-2">
              <span className="font-semibold">{t.events.menu.delete}</span>
              <button onClick={cancelDeleteTeam} className="hover:text-gray-300 text-lg leading-none">×</button>
            </div>
            <div className="p-5">
              <p className="text-sm text-gray-700">
                {t.relay.deleteConfirmation}
              </p>
            </div>
            <div className="flex items-center justify-end px-5 py-3 border-t border-gray-200 bg-gray-50 gap-2">
              <button
                onClick={cancelDeleteTeam}
                className="px-4 py-1 border border-gray-400 bg-white hover:bg-gray-100 text-gray-700"
              >
                {t.athletes.dialog.cancel}
              </button>
              <button
                onClick={confirmDeleteTeam}
                disabled={deletingTeam}
                className="px-4 py-1 bg-red-600 text-white hover:bg-red-700 border border-red-700 disabled:bg-red-300"
              >
                {t.events.menu.delete}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * "?" bubble next to a team's entry time: how the suggestion is computed, this
 * team's members with their relay best times and the average, and whether the
 * stored time still follows the suggestion or was typed by the coach (and is
 * therefore kept — see entryTimeAfterMemberChange).
 */
function RelayEntryTimeHelp({ team }: { team: RelayTeam }) {
  const { t } = useLang()
  const h = t.relay.entryTimeHelp
  const assigned = team.members
    .filter(m => m.athleteId != null)
    .sort((a, b) => a.position - b.position)
  // Only team-app knows relay history; meet-app leaves relayBestTimeMs undefined
  // (null = known to have none), so it gets the rule without a breakdown.
  const hasHistory = assigned.some(m => m.relayBestTimeMs !== undefined)
  const suggested = suggestRelayEntryTime(team.members)
  const contributing = assigned.filter(m => (m.relayBestTimeMs ?? 0) > 0).length
  const status = relayEntryTimeStatus(team.members, team.entryTimeMs)

  return (
    <HelpTip ariaLabel={h.ariaLabel}>
      <p className="font-semibold text-gray-800">{h.title}</p>
      <p>{h.bestTime}</p>
      <p>{h.rule}</p>
      {hasHistory && (
        <>
          <table className="w-full">
            <tbody>
              {assigned.map(m => (
                <tr key={m.position}>
                  <td className="pr-2 truncate max-w-[11rem]">{m.athleteName}</td>
                  <td className={`text-right font-mono ${(m.relayBestTimeMs ?? 0) > 0 ? '' : 'text-gray-400 italic'}`}>
                    {(m.relayBestTimeMs ?? 0) > 0 ? formatEntryTime(m.relayBestTimeMs) : h.noTime}
                  </td>
                </tr>
              ))}
              {suggested != null && (
                <tr className="border-t border-gray-200 font-semibold">
                  <td className="pr-2 pt-1">{h.average(contributing)}</td>
                  <td className="text-right font-mono pt-1">{formatEntryTime(suggested)}</td>
                </tr>
              )}
            </tbody>
          </table>
          {status === 'none' && <p className="text-gray-600">{h.noneHaveTime}</p>}
          {status === 'following' && <p className="text-gray-600">{h.following}</p>}
          {status === 'typed' && <p className="text-amber-700">{h.typed(formatEntryTime(suggested))}</p>}
        </>
      )}
    </HelpTip>
  )
}
