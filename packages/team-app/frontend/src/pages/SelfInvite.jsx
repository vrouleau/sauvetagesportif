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

import { useState, useEffect, useRef, useCallback } from 'react'
import { Link } from 'react-router'
import { useLang } from '../i18n'

const TURNSTILE_SITE_KEY = window.__TURNSTILE_SITE_KEY__ || ''

// Meet chosen on the login screen (/self-invite?meet=ID). Sent as X-Meet-Id so
// meet-info and the invite target that meet once several can be open at once.
function meetHeaders() {
  const id = new URLSearchParams(window.location.search).get('meet')
  return id && /^\d+$/.test(id) ? { 'X-Meet-Id': id } : {}
}

export default function SelfInvite() {
  const { t, lang, toggle } = useLang()
  const [clubs, setClubs] = useState([])
  const [meetName, setMeetName] = useState('')
  const [closed, setClosed] = useState(false)
  const [noMeet, setNoMeet] = useState(false)
  const [selectedClubId, setSelectedClubId] = useState('')
  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [organizerEmail, setOrganizerEmail] = useState('')
  const [captchaToken, setCaptchaToken] = useState('')
  const turnstileRef = useRef(null)
  const widgetId = useRef(null)
  const meetHdr = useRef(meetHeaders())

  useEffect(() => {
    fetch('/api/self-invite/clubs')
      .then(r => r.json())
      .then(data => setClubs(data))
      .catch(() => setError('Failed to load clubs'))
    // A stale ?meet= (meet no longer open → 404) falls back to the default meet.
    fetch('/api/meet-info', { headers: meetHdr.current })
      .then(r => {
        if (r.ok) return r
        meetHdr.current = {} // stale meet id: the invite must not target it either
        return fetch('/api/meet-info')
      })
      .then(r => r.json())
      .then(data => {
        setMeetName(data.meet_name || '')
        if (!data.meet_name && data.events === 0) setNoMeet(true)
        // A date-only string ("2026-11-22") parses as midnight UTC, which closed the page
        // the evening before the deadline in Quebec. Compare against the end of the deadline
        // day in local time, same as Organizer.jsx.
        if (data.closure_date && new Date() > new Date(data.closure_date + 'T23:59:59')) setClosed(true)
      })
      .catch(() => {})
  }, [])

  // Load Turnstile script
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return
    if (document.getElementById('cf-turnstile-script')) return
    const s = document.createElement('script')
    s.id = 'cf-turnstile-script'
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    s.async = true
    document.head.appendChild(s)
  }, [])

  // Render widget once script is loaded and container is mounted
  const renderWidget = useCallback(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileRef.current) return
    if (widgetId.current != null) return
    if (!window.turnstile) {
      setTimeout(renderWidget, 200)
      return
    }
    widgetId.current = window.turnstile.render(turnstileRef.current, {
      sitekey: TURNSTILE_SITE_KEY,
      callback: token => setCaptchaToken(token),
      'expired-callback': () => setCaptchaToken(''),
    })
  }, [])

  useEffect(() => {
    if (TURNSTILE_SITE_KEY) renderWidget()
  }, [renderWidget, clubs])

  async function handleSend() {
    if (!selectedClubId || !email.trim()) return
    setSending(true)
    setMsg('')
    setError('')
    setOrganizerEmail('')
    try {
      const res = await fetch('/api/self-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...meetHdr.current },
        body: JSON.stringify({ club_id: Number(selectedClubId), email: email.trim(), lang, captcha_token: captchaToken }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const detail = data.detail || ''
        if (detail === 'email_mismatch' || detail.startsWith('email_mismatch|')) {
          const orgEmail = detail.includes('|') ? detail.split('|')[1] || '' : ''
          setOrganizerEmail(orgEmail)
          setError(t.self_invite_email_mismatch)
        } else {
          throw new Error(detail || `Error ${res.status}`)
        }
        return
      }
      setMsg(t.self_invite_sent)
    } catch (e) {
      setError(e.message || 'Error')
    } finally {
      setSending(false)
      if (TURNSTILE_SITE_KEY && window.turnstile && widgetId.current != null) {
        window.turnstile.reset(widgetId.current)
        setCaptchaToken('')
      }
    }
  }

  return (
    <div className="min-h-screen bg-gray-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-lg shadow-md p-6 w-full max-w-sm">
        <div className="flex justify-between items-center mb-4">
          <h1 className="text-xl font-bold text-balance">{t.self_invite_title}</h1>
          <button onClick={toggle} className="text-xs bg-gray-200 px-2 py-1 rounded hover:bg-gray-300">
            {lang === 'fr' ? 'EN' : 'FR'}
          </button>
        </div>
        {meetName && <p className="text-sm text-gray-600 mb-4 font-medium text-pretty">{meetName}</p>}

        {closed && (
          <p className="text-red-600 text-sm font-medium">{t.self_invite_closed}</p>
        )}

        {noMeet && !closed && (
          <p className="text-gray-600 text-sm font-medium">
            {lang === 'fr'
              ? "Désolé, aucune compétition n'est prévue pour le moment."
              : 'Sorry, there is no meet planned at this time.'}
          </p>
        )}

        {!closed && !noMeet && clubs.length === 0 && !error && (
          <p className="text-gray-500 text-sm">{t.self_invite_no_clubs}</p>
        )}

        {!closed && !noMeet && clubs.length > 0 && (
          <>
            <div className="mb-3">
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {t.self_invite_select_club}
              </label>
              <select
                value={selectedClubId}
                onChange={e => { setSelectedClubId(e.target.value); setMsg(''); setError(''); setOrganizerEmail('') }}
                className="w-full border rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              >
                <option value="">—</option>
                {clubs.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {t.self_invite_email_label}
              </label>
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder={t.self_invite_email_placeholder}
                className="w-full border rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>

            <button
              onClick={handleSend}
              disabled={!selectedClubId || !email.trim() || sending || (TURNSTILE_SITE_KEY && !captchaToken)}
              className="w-full bg-blue-600 text-white py-2 rounded hover:bg-blue-600/85 disabled:opacity-50 text-sm font-medium"
            >
              {sending ? '…' : t.self_invite_send_btn}
            </button>

            {TURNSTILE_SITE_KEY && <div ref={turnstileRef} className="mt-3 flex justify-center" />}
          </>
        )}

        {msg && <p className="mt-3 text-green-700 text-sm">{msg}</p>}
        {error && (
          <div className="mt-3">
            <p className="text-red-600 text-sm">{error}</p>
            {organizerEmail && (
              <p className="text-sm text-gray-700 mt-1">
                {t.self_invite_contact_organizer}{' '}
                <a href={`mailto:${organizerEmail}`} className="text-blue-600 underline">{organizerEmail}</a>
              </p>
            )}
          </div>
        )}

        <div className="mt-4 text-center">
          <Link to="/" className="text-xs text-gray-500 hover:underline">{t.self_invite_back}</Link>
        </div>
      </div>
    </div>
  )
}