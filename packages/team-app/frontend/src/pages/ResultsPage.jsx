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

import { useState, useEffect, useRef, useCallback, Fragment } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useLang } from '../i18n'
import DsqNotifyPanel from '../components/DsqNotifyPanel'
import DsqToast, { useDsqAlerts } from '../components/DsqToast'

function formatTime(ms) {
  if (!ms) return ''
  const min = Math.floor(ms / 60000)
  const sec = Math.floor((ms % 60000) / 1000)
  const cs = Math.floor((ms % 1000) / 10)
  return min > 0
    ? `${min}:${sec.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`
    : `${sec}.${cs.toString().padStart(2, '0')}`
}

/** Beach meets store finish order as position*1000 in the same field pool meets use for real times. */
function formatResultValue(ms, isBeach) {
  if (!ms) return ''
  return isBeach ? String(Math.round(ms / 1000)) : formatTime(ms)
}

function GenderBadge({ gender }) {
  if (!gender) return null
  const colors = { M: 'bg-blue-100 text-blue-700', F: 'bg-pink-100 text-pink-700', X: 'bg-purple-100 text-purple-700' }
  return <span className={`text-xs px-1.5 py-0.5 rounded font-medium ${colors[gender] || ''}`}>{gender}</span>
}

// ── Live View ─────────────────────────────────────────────────────────────────

function LiveView({ status, isBeach }) {
  const { t, lang } = useLang()
  const [events, setEvents] = useState([])
  const [searchParams] = useSearchParams()
  const [selectedEvent, setSelectedEvent] = useState(() => {
    const p = searchParams.get('event')
    return p ? parseInt(p, 10) : null
  })
  const [results, setResults] = useState(null)
  const [loadingResults, setLoadingResults] = useState(false)
  const [finalizing, setFinalizing] = useState(false)
  const [showFinalizeConfirm, setShowFinalizeConfirm] = useState(false)
  const wsRef = useRef(null)
  const [subscribedClub, setSubscribedClub] = useState('')
  const [announcements, setAnnouncements] = useState([])

  // DSQ toast alerts
  const { alerts: dsqAlerts, dismissAlert, processResults } = useDsqAlerts(subscribedClub)

  // Detect if user is organizer/admin (PIN stored in localStorage)
  const pin = localStorage.getItem('pin')
  const role = localStorage.getItem('role')
  const canFinalize = role === 'admin' || role === 'organizer'

  // Track subscribed club name for in-page DSQ alerts
  useEffect(() => {
    setSubscribedClub(localStorage.getItem('dsq_notify_club') || '')
  }, [])

  const fetchResults = useCallback((eventId) => {
    setLoadingResults(true)
    fetch(`/api/live/results/${eventId}`)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(data => { setResults(data); setLoadingResults(false) })
      .catch(() => setLoadingResults(false))
  }, [])

  // Keep latest values in refs so the WebSocket stays open across event clicks
  const selectedEventRef = useRef(selectedEvent)
  selectedEventRef.current = selectedEvent
  const subscribedClubRef = useRef(subscribedClub)
  subscribedClubRef.current = subscribedClub
  const processResultsRef = useRef(processResults)
  processResultsRef.current = processResults
  const fetchResultsRef = useRef(fetchResults)
  fetchResultsRef.current = fetchResults

  // Fetch events list (and load results for deep-linked event)
  useEffect(() => {
    fetch('/api/live/events')
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(data => {
        setEvents(data)
        if (selectedEventRef.current) fetchResultsRef.current(selectedEventRef.current)
      })
      .catch(console.error)
  }, [])

  // WebSocket connection with exponential-backoff reconnection
  useEffect(() => {
    let cancelled = false
    let reconnectTimer = null
    let backoffMs = 3000
    const announcementTimers = new Set()

    function connect() {
      if (cancelled) return
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/live/ws`)
      wsRef.current = ws

      ws.onopen = () => {
        backoffMs = 3000
      }

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)
          if (msg.type === 'result' || msg.type === 'status' || msg.type === 'events_updated' || msg.type === 'startlist') {
            // Refresh events list
            fetch('/api/live/events')
              .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
              .then(setEvents)
              .catch(() => {})
            // Refresh selected event results if affected
            const curEvent = selectedEventRef.current
            if (curEvent && (msg.event_id === curEvent || (msg.events && msg.events.includes(curEvent)))) {
              fetchResultsRef.current(curEvent)
            }
            // In-page DSQ alerts (from broadcast payload)
            if (msg.type === 'result' && msg.dsq && subscribedClubRef.current) {
              processResultsRef.current(msg.dsq)
            }
          }
          if (msg.type === 'meet_finalized') {
            // Reload page to switch to historical view
            window.location.reload()
          }
          if (msg.type === 'announcement') {
            const ann = {
              id: Date.now(),
              type: msg.announcement_type,
              event_number: msg.event_number,
              event_name: msg.event_name,
              gender: msg.gender,
            }
            setAnnouncements(prev => [ann, ...prev.slice(0, 4)])
            // Auto-dismiss after 30 seconds
            const t = setTimeout(() => {
              announcementTimers.delete(t)
              setAnnouncements(prev => prev.filter(a => a.id !== ann.id))
            }, 30000)
            announcementTimers.add(t)
          }
        } catch { /* ignore parse errors */ }
      }

      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null
        if (cancelled) return
        const delay = backoffMs
        backoffMs = Math.min(backoffMs * 2, 30000)
        reconnectTimer = setTimeout(connect, delay)
      }
    }

    connect()

    return () => {
      cancelled = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      announcementTimers.forEach(t => clearTimeout(t))
      announcementTimers.clear()
      if (wsRef.current) {
        wsRef.current.close()
        wsRef.current = null
      }
    }
  }, [])

  function handleSelectEvent(eventId) {
    setSelectedEvent(eventId)
    fetchResults(eventId)
  }

  async function handleFinalize() {
    setFinalizing(true)
    try {
      const res = await fetch('/api/live/finalize', {
        method: 'POST',
        headers: { 'X-Club-Pin': pin || '' },
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        alert(err.detail || `Error ${res.status}`)
      } else {
        const data = await res.json()
        alert(lang === 'fr'
          ? `Meet finalisé — ${data.results_archived} résultats archivés.`
          : `Meet finalized — ${data.results_archived} results archived.`)
        window.location.reload()
      }
    } catch (e) {
      alert(e.message)
    } finally {
      setFinalizing(false)
      setShowFinalizeConfirm(false)
    }
  }

  // Compute stats for finalization dialog
  const totalHeats = events.reduce((sum, ev) => sum + (ev.total_heats || 0), 0)
  const officialHeats = events.reduce((sum, ev) => sum + (ev.official_heats || 0), 0)

  return (
    <div className="flex flex-col md:flex-row h-full">
      {/* DSQ Toast notifications */}
      <DsqToast dsqAlerts={dsqAlerts} onDismiss={dismissAlert} />

      {/* Finalization confirmation dialog */}
      {showFinalizeConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl p-6 max-w-sm w-full">
            <h3 className="text-lg font-bold mb-2">
              {lang === 'fr' ? 'Finaliser le meet ?' : 'Finalize meet?'}
            </h3>
            <p className="text-sm text-gray-600 mb-3">
              {lang === 'fr'
                ? 'Les résultats seront archivés et le meet sera réinitialisé pour le prochain cycle.'
                : 'Results will be archived and the meet will be reset for the next cycle.'}
            </p>
            <div className="text-sm mb-4 bg-gray-50 rounded p-2">
              <p>{lang === 'fr' ? 'Séries officielles' : 'Official heats'}: <b>{officialHeats}/{totalHeats}</b></p>
              {officialHeats < totalHeats && (
                <p className="text-amber-600 text-xs mt-1">
                  ⚠️ {lang === 'fr'
                    ? `${totalHeats - officialHeats} série(s) non officielles`
                    : `${totalHeats - officialHeats} heat(s) not official`}
                </p>
              )}
            </div>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowFinalizeConfirm(false)}
                className="px-3 py-1.5 text-sm rounded border hover:bg-gray-50"
                disabled={finalizing}
              >
                {lang === 'fr' ? 'Annuler' : 'Cancel'}
              </button>
              <button
                onClick={handleFinalize}
                disabled={finalizing}
                className="px-3 py-1.5 text-sm rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
              >
                {finalizing ? '…' : (lang === 'fr' ? 'Finaliser' : 'Finalize')}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Event list (sidebar on desktop, top on mobile) */}
      <div className="md:w-80 md:border-r border-b md:border-b-0 overflow-y-auto bg-white">
        <div className="p-3 border-b bg-green-50">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            <span className="text-sm font-medium text-green-800">
              {lang === 'fr' ? 'En direct' : 'Live'}
            </span>
            {canFinalize && (
              <button
                onClick={() => setShowFinalizeConfirm(true)}
                className="ml-auto text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded hover:bg-red-200"
              >
                {lang === 'fr' ? 'Finaliser' : 'Finalize'}
              </button>
            )}
          </div>
          <p className="text-xs text-green-700 mt-1">{status.meet_name}</p>
          <div className="mt-2">
            <DsqNotifyPanel onClubChange={setSubscribedClub} />
          </div>
        </div>

        <div className="divide-y">
          {/* Announcements banner */}
          {announcements.length > 0 && (
            <div className="divide-y divide-orange-200">
              {announcements.map(ann => (
                <div
                  key={ann.id}
                  className={`px-3 py-2 text-xs flex items-center gap-2 ${
                    ann.type === 'call_to_marshall'
                      ? 'bg-orange-50 text-orange-800'
                      : 'bg-pink-50 text-pink-800'
                  }`}
                >
                  <span>{ann.type === 'call_to_marshall' ? '📢' : '✂️'}</span>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">
                      {ann.type === 'call_to_marshall'
                        ? (lang === 'fr' ? 'Appel au maréchal' : 'Call to Marshall')
                        : (lang === 'fr' ? 'Appel aux scratches' : 'Call to Scratch')}
                    </p>
                    <p className="truncate opacity-80">
                      {lang === 'fr' ? 'Épr.' : 'Ev.'} {ann.event_number} — {ann.event_name}
                    </p>
                  </div>
                  <button
                    onClick={() => setAnnouncements(prev => prev.filter(a => a.id !== ann.id))}
                    className="opacity-50 hover:opacity-100"
                  >✕</button>
                </div>
              ))}
            </div>
          )}
          {events.map(ev => (
            <button
              key={ev.event_id}
              onClick={() => handleSelectEvent(ev.event_id)}
              className={`w-full text-left px-3 py-2 hover:bg-gray-50 transition-colors ${
                selectedEvent === ev.event_id ? 'bg-blue-50 border-l-2 border-blue-500' : ''
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500 w-6">{ev.event_number}.</span>
                <span className="text-sm font-medium flex-1 truncate">{ev.event_name}</span>
                <GenderBadge gender={ev.gender} />
              </div>
              <div className="flex items-center gap-2 mt-1 ml-8">
                <div className="flex-1 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-green-500 rounded-full transition-all"
                    style={{ width: ev.total_heats > 0 ? `${(ev.completed_heats / ev.total_heats) * 100}%` : '0%' }}
                  />
                </div>
                <span className="text-xs text-gray-500">
                  {ev.completed_heats}/{ev.total_heats}
                </span>
                {ev.official_heats === ev.total_heats && ev.total_heats > 0 && (
                  <span className="text-xs text-green-600 font-medium">✓</span>
                )}
              </div>
            </button>
          ))}
          {events.length === 0 && (
            <p className="p-4 text-sm text-gray-500 text-center">
              {lang === 'fr' ? 'En attente des épreuves…' : 'Waiting for events…'}
            </p>
          )}
        </div>
      </div>

      {/* Results panel */}
      <div className="flex-1 overflow-y-auto p-4">
        {!selectedEvent && (
          <div className="flex items-center justify-center h-full text-gray-400 text-sm">
            {lang === 'fr' ? 'Sélectionnez une épreuve' : 'Select an event'}
          </div>
        )}

        {selectedEvent && loadingResults && (
          <div className="flex items-center justify-center h-32">
            <span className="text-sm text-gray-500">…</span>
          </div>
        )}

        {selectedEvent && results && (
          <div>
            {Object.entries(results.heats || {})
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([heatNum, entries]) => (
                <div key={heatNum} className="mb-4">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="text-sm font-medium text-gray-700">
                      {lang === 'fr' ? 'Série' : 'Heat'} {heatNum}
                    </h3>
                    {entries[0]?.is_official ? (
                      <span className="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded">
                        {lang === 'fr' ? 'Officiel' : 'Official'}
                      </span>
                    ) : (
                      <span className="text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
                        {lang === 'fr' ? 'Provisoire' : 'Provisional'}
                      </span>
                    )}
                  </div>
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="text-xs text-gray-500 border-b">
                        <th className="text-left py-1 w-8">#</th>
                        <th className="text-left py-1 w-8">{lang === 'fr' ? 'Coul.' : 'Ln'}</th>
                        <th className="text-left py-1">{lang === 'fr' ? 'Athlète' : 'Athlete'}</th>
                        <th className="text-left py-1">{lang === 'fr' ? 'Club' : 'Club'}</th>
                        <th className="text-right py-1">{isBeach ? 'Position' : (lang === 'fr' ? 'Temps' : 'Time')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry, idx) => (
                        <tr
                          key={`${heatNum}-${entry.lane}`}
                          className={`border-b border-gray-100 ${
                            entry.is_official ? '' : 'italic text-gray-500'
                          }`}
                        >
                          <td className="py-1 text-xs text-gray-400">{idx + 1}</td>
                          <td className="py-1 text-xs">{entry.lane}</td>
                          <td className="py-1 font-medium">{entry.athlete_name}</td>
                          <td className="py-1 text-gray-600">{entry.club_name}</td>
                          <td className="py-1 text-right font-mono">
                            {entry.status
                              ? <span className="text-red-600" title={entry.dsq_reason || ''}>{entry.status}{entry.dsq_reason ? ' ⓘ' : ''}</span>
                              : formatResultValue(entry.swimtime_ms, isBeach)
                            }
                            {' '}
                            <span
                              className={entry.is_official ? 'text-green-600' : 'text-amber-500'}
                              title={entry.is_official
                                ? (lang === 'fr' ? 'Résultat validé' : 'Validated result')
                                : (lang === 'fr' ? 'Résultat provisoire, non validé' : 'Provisional result, not yet validated')}
                            >
                              {entry.is_official ? '✓' : '⏳'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}

            {Object.keys(results.heats || {}).length === 0 && (
              <StartListView eventId={selectedEvent} lang={lang} />
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Start List View (shown when no results yet) ──────────────────────────────

function StartListView({ eventId, lang }) {
  const [startlist, setStartlist] = useState(null)

  useEffect(() => {
    fetch(`/api/live/startlist/${eventId}`)
      .then(r => r.json())
      .then(setStartlist)
      .catch(() => setStartlist(null))
  }, [eventId])

  if (!startlist || Object.keys(startlist.heats || {}).length === 0) {
    return (
      <p className="text-sm text-gray-500 text-center mt-8">
        {lang === 'fr' ? 'En attente des séries…' : 'Waiting for heats…'}
      </p>
    )
  }

  return (
    <div>
      <p className="text-xs text-gray-500 mb-3 uppercase tracking-wide">
        {lang === 'fr' ? 'Liste de départ' : 'Start List'}
      </p>
      {Object.entries(startlist.heats)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([heatNum, entries]) => (
          <div key={heatNum} className="mb-4">
            <h3 className="text-sm font-medium text-gray-700 mb-1">
              {lang === 'fr' ? 'Série' : 'Heat'} {heatNum}
            </h3>
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-xs text-gray-500 border-b">
                  <th className="text-left py-1 w-8">{lang === 'fr' ? 'Coul.' : 'Ln'}</th>
                  <th className="text-left py-1">{lang === 'fr' ? 'Athlète' : 'Athlete'}</th>
                  <th className="text-left py-1">{lang === 'fr' ? 'Club' : 'Club'}</th>
                  <th className="text-right py-1">{lang === 'fr' ? 'Inscr.' : 'Entry'}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(entry => (
                  <tr key={`${heatNum}-${entry.lane}`} className="border-b border-gray-100">
                    <td className="py-1 text-xs">{entry.lane}</td>
                    <td className="py-1 font-medium">{entry.athlete_name}</td>
                    <td className="py-1 text-gray-600">{entry.club_name}</td>
                    <td className="py-1 text-right font-mono text-gray-500">
                      {formatTime(entry.entry_time_ms) || 'NT'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  )
}

// ── Best Times View ──────────────────────────────────────────────────────────

function BestTimesView() {
  const { t, lang } = useLang()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    setLoading(true)
    setError('')
    fetch('/api/results/best-times')
      .then(r => { if (!r.ok) throw new Error(`Error ${r.status}`); return r.json() })
      .then(setData)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  if (loading) {
    return <div className="flex items-center justify-center h-32"><span className="text-sm text-gray-500">…</span></div>
  }

  if (error) {
    return <div className="p-4 text-center text-sm text-red-600">{error}</div>
  }

  if (!data || data.clubs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-8 text-center">
        <p className="text-gray-500 text-sm">
          {lang === 'fr' ? 'Aucun temps disponible.' : 'No times available.'}
        </p>
      </div>
    )
  }

  const { styles, clubs } = data
  // Both courses side by side, like BT 50 / BT 25 in the registration window
  // (this used to show one value per style, silently falling back from the
  // current meet's course to the other, so you couldn't tell which it was).
  const COURSES = [['LCM', '50 m'], ['SCM', '25 m']]

  return (
    <div className="best-times-print p-4 h-full overflow-auto">
      <div className="print:hidden flex justify-between items-center mb-3">
        <p className="text-sm text-gray-600">{t.best_times_course}: 50 m / 25 m</p>
        <button
          onClick={() => window.print()}
          className="text-xs bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700"
        >
          {t.best_times_print}
        </button>
      </div>

      <table className="w-full text-xs border-collapse border border-gray-300">
        <thead>
          <tr>
            <th rowSpan={2} className="border border-gray-300 px-1 py-1 bg-gray-100 text-left sticky left-0">{t.best_times_athlete}</th>
            {styles.map(s => (
              <th key={s.uid} colSpan={2} className="border border-gray-300 px-1 py-1 bg-gray-100">
                <span className="best-times-header">{s.name}</span>
              </th>
            ))}
          </tr>
          <tr>
            {styles.map(s => s.course_free
              // Throws from the deck: the pool's length doesn't matter — one value.
              ? <th key={s.uid} colSpan={2} className="border border-gray-300 px-1 py-0.5 font-normal text-gray-600 whitespace-nowrap bg-gray-100">50/25 m</th>
              : COURSES.map(([c, label]) => (
                <th key={`${s.uid}_${c}`} className={`border border-gray-300 px-1 py-0.5 font-normal text-gray-600 whitespace-nowrap ${c === 'SCM' ? 'bg-gray-50' : 'bg-gray-100'}`}>
                  {label}
                </th>
              )))}
          </tr>
        </thead>
        <tbody>
          {clubs.map(club => (
            <Fragment key={club.name}>
              <tr>
                <td colSpan={styles.length * COURSES.length + 1} className="border border-gray-300 px-1 py-1 bg-blue-50 font-bold">
                  {club.name}
                </td>
              </tr>
              {club.athletes.map((ath, i) => (
                <tr key={`${club.name}-${i}`}>
                  <td className="border border-gray-300 px-1 py-0.5 whitespace-nowrap">{ath.name}</td>
                  {styles.map(s => s.course_free
                    ? <td key={s.uid} colSpan={2} className="border border-gray-300 px-1 py-0.5 text-center font-mono">
                        {formatTime(ath.times[`${s.uid}_LCM`] ?? ath.times[`${s.uid}_SCM`])}
                      </td>
                    : COURSES.map(([c]) => (
                      <td key={`${s.uid}_${c}`} className={`border border-gray-300 px-1 py-0.5 text-center font-mono ${c === 'SCM' ? 'bg-gray-50' : ''}`}>
                        {formatTime(ath.times[`${s.uid}_${c}`])}
                      </td>
                    )))}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Historical View ───────────────────────────────────────────────────────────

function HistoricalView() {
  const { lang } = useLang()
  const [meets, setMeets] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/results/meets')
      .then(r => { if (r.ok) return r.json(); throw new Error('Not found') })
      .then(setMeets)
      .catch(() => setMeets([]))
      .finally(() => setLoading(false))
  }, [])

  if (loading) return <div className="p-4 text-center text-sm text-gray-500">…</div>

  if (meets.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-8 text-center">
        <p className="text-gray-500 text-sm">
          {lang === 'fr'
            ? 'Aucune compétition en cours ou archivée.'
            : 'No active or archived competitions.'}
        </p>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto">
    <div className="p-4 max-w-2xl mx-auto">
      <h2 className="text-lg font-medium mb-4">
        {lang === 'fr' ? 'Compétitions passées' : 'Past Competitions'}
      </h2>
      <div className="space-y-2">
        {meets.map(meet => (
          <div key={meet.id} className="bg-white rounded-lg border p-3">
            <p className="font-medium">{meet.name}</p>
            {meet.place && <p className="text-xs text-gray-500">{meet.place}</p>}
            {meet.date && <p className="text-xs text-gray-400">{meet.date}</p>}
          </div>
        ))}
      </div>
      <NewBestTimesSection />
    </div>
    </div>
  )
}

/** Best times beaten at the most recent archived meet (GET /api/results/new-best-times). */
function NewBestTimesSection() {
  const { lang } = useLang()
  const fr = lang === 'fr'
  const [data, setData] = useState(null)

  useEffect(() => {
    fetch('/api/results/new-best-times')
      .then(r => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => setData(null))
  }, [])

  if (!data?.meet) return null
  const { meet, rows } = data

  return (
    <div className="mt-6">
      <h2 className="text-lg font-medium">
        {fr ? 'Nouveaux meilleurs temps de la dernière compétition' : 'New Best Times from Last Meet'}
      </h2>
      <p className="text-xs text-gray-500 mb-2">
        {meet.name} · {meet.date} · {meet.course === 'SCM' ? '25 m' : '50 m'}
        {' · '}
        {fr ? `${rows.length} meilleurs temps battus` : `${rows.length} best times beaten`}
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">
          {fr ? 'Aucun meilleur temps battu.' : 'No best time was beaten.'}
        </p>
      ) : (
        <div className="bg-white rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="text-left px-2 py-1.5">{fr ? 'Athlète' : 'Athlete'}</th>
                <th className="text-left px-2 py-1.5">Club</th>
                <th className="text-right px-2 py-1.5">{fr ? 'Ancien MT' : 'Previous BT'}</th>
                <th className="text-right px-2 py-1.5">{fr ? 'Nouveau' : 'New'}</th>
                <th className="text-right px-2 py-1.5">{fr ? 'Gain' : 'Gain'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <Fragment key={`${r.style_id}-${r.athlete}`}>
                  {(i === 0 || rows[i - 1].style_id !== r.style_id) && (
                    <tr className="bg-blue-50">
                      <td colSpan={5} className="px-2 py-1 font-medium text-blue-800">{r.style_name}</td>
                    </tr>
                  )}
                  <tr className="border-t">
                    <td className="px-2 py-1">{r.athlete}</td>
                    <td className="px-2 py-1 text-gray-500">{r.club}</td>
                    <td className="px-2 py-1 text-right font-mono">
                      {formatTime(r.previous_ms)}
                      {r.previous_date && <span className="block text-[10px] text-gray-400 font-sans">{r.previous_date}</span>}
                    </td>
                    <td className="px-2 py-1 text-right font-mono font-medium">{formatTime(r.new_ms)}</td>
                    <td className="px-2 py-1 text-right font-mono text-green-700">−{(r.gain_ms / 1000).toFixed(2)}</td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ── Tab button ────────────────────────────────────────────────────────────────

function TabButton({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
        active
          ? 'border-blue-600 text-blue-700'
          : 'border-transparent text-gray-500 hover:text-gray-700'
      }`}
    >
      {children}
    </button>
  )
}

// ── Main Results Page ─────────────────────────────────────────────────────────

export default function ResultsPage() {
  const { t, lang, toggle } = useLang()
  const [liveStatus, setLiveStatus] = useState(null)
  const [meetType, setMeetType] = useState('POOL')
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState(null) // null = default (live if active, else historical)

  useEffect(() => {
    fetch('/api/live/status')
      .then(r => r.json())
      .then(setLiveStatus)
      .catch(() => setLiveStatus({ active: false }))
      .finally(() => setLoading(false))
    fetch('/api/meet-info')
      .then(r => r.json())
      .then(data => setMeetType(data.meet_type || 'POOL'))
      .catch(() => {})
  }, [])

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center"><p className="text-sm text-gray-500">…</p></div>
  }

  const isLive = liveStatus?.active
  const isBeach = meetType === 'BEACH'
  const activeTab = tab || (isLive ? 'live' : 'historical')

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      {/* Header */}
      <div className="bg-white border-b px-4 py-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-bold">
            {lang === 'fr' ? 'Résultats' : 'Results'}
          </h1>
          {isLive && activeTab === 'live' && (
            <span className="flex items-center gap-1 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
              {lang === 'fr' ? 'En direct' : 'Live'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={toggle} className="text-xs bg-gray-200 px-2 py-1 rounded hover:bg-gray-300">
            {lang === 'fr' ? 'EN' : 'FR'}
          </button>
          <Link to="/" className="text-xs bg-gray-200 px-2 py-1 rounded hover:bg-gray-300">
            {lang === 'fr' ? 'Retour' : 'Back'}
          </Link>
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white border-b px-4 flex gap-1 shrink-0 overflow-x-auto">
        {isLive && (
          <TabButton active={activeTab === 'live'} onClick={() => setTab('live')}>
            {t.results_tab_live}
          </TabButton>
        )}
        <TabButton active={activeTab === 'historical'} onClick={() => setTab('historical')}>
          {t.results_tab_historical}
        </TabButton>
        <TabButton active={activeTab === 'best-times'} onClick={() => setTab('best-times')}>
          {t.results_tab_best_times}
        </TabButton>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden">
        {activeTab === 'live' && isLive && <LiveView status={liveStatus} isBeach={isBeach} />}
        {activeTab === 'historical' && <HistoricalView />}
        {activeTab === 'best-times' && <BestTimesView />}
      </div>
    </div>
  )
}