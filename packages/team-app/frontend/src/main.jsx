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

import React, { useState, useEffect, useRef } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Routes, Route, Link, useLocation, useNavigate } from 'react-router'
import './index.css'
import { LangProvider, useLang } from './i18n'
import Login from './pages/Login'
import AdminLogin from './pages/AdminLogin'
import EventsPageShared from '@shared/pages/EventsPage'
import IndividualEntryPageShared from '@shared/pages/IndividualEntryPage'
import RelayEntryPageShared from '@shared/pages/RelayEntryPage'
import { ApiProvider } from '@shared/context/ApiContext'
import { LangProvider as SharedLangProvider } from '@shared/context/LangContext'
import { RegistrationApiProvider } from '@shared/context/RegistrationApiContext'
import { meetApiHttp } from './meetApi'
import { registrationApiHttp } from './registrationApi'
import api, { headers } from './api'
import { openPrintEntries } from './printEntries'
import { selectMeet } from './authMeet'
import Admin from './pages/Admin'
import Organizer from './pages/Organizer'
import SercPage from './pages/Serc'
import SercJudgePage from './pages/SercJudge'
import Secret from './pages/Secret'
import SelfInvite from './pages/SelfInvite'
import ResultsPage from './pages/ResultsPage'
import Workflow from './pages/Workflow'
import Footer from './Footer'
import GuidedTour from './components/GuidedTour'
import logoSrc from '@shared/assets/icon.png'

// Wrap the shared EventsPage with its required providers
function EventsPage() {
  const { lang } = useLang()
  return (
    <SharedLangProvider initialLang={lang}>
      <ApiProvider api={meetApiHttp}>
        <EventsPageShared />
      </ApiProvider>
    </SharedLangProvider>
  )
}

// Wrap the shared IndividualEntryPage
function IndividualEntryPage({ role, clubId }) {
  const { lang, t } = useLang()
  const importRef = useRef(null)

  async function handleImportLxf() {
    if (importRef.current) importRef.current.click()
  }

  async function handleImportFile(e) {
    const file = e.target.files[0]
    if (!file) return
    const fdPreview = new FormData()
    fdPreview.append('file', file)
    let preview
    try {
      const r = await api.post('/upload/preview', fdPreview)
      preview = r.data
    } catch (err) {
      alert('Cannot read file: ' + (err.detail || err.message))
      e.target.value = ''
      return
    }
    const prompt = t.confirm_upload_lenex
      .replace('%clubs_total%', preview.clubs_in_file)
      .replace('%athletes_total%', preview.athletes_in_file)
      .replace('%clubs%', preview.clubs_new)
      .replace('%athletes%', preview.athletes_new)
    if (!confirm(prompt)) { e.target.value = ''; return }
    const fd = new FormData()
    fd.append('file', file)
    try {
      await api.post('/upload/entries', fd)
    } catch (err) {
      alert(err.message || 'Import failed')
    }
    e.target.value = ''
  }

  async function handleExportLxf() {
    try {
      const res = await fetch('/api/export/registrations-lxf', {
        headers: headers()
      })
      if (!res.ok) throw new Error(`${res.status}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = 'inscriptions.lxf'; a.click()
      URL.revokeObjectURL(url)
    } catch (e) { alert(e.message || 'Export failed') }
  }

  async function handlePrint() {
    try { await openPrintEntries(lang, 'individual') } catch (e) { alert(e.message || 'Error') }
  }

  // Only show import/export for admin and organizer roles
  const showImportExport = role === 'admin' || role === 'organizer'

  return (
    <SharedLangProvider initialLang={lang}>
      <RegistrationApiProvider api={registrationApiHttp}>
        <IndividualEntryPageShared
          role={role}
          clubId={clubId}
          onImportLxf={showImportExport ? handleImportLxf : undefined}
          onExportLxf={showImportExport ? handleExportLxf : undefined}
          onPrint={handlePrint}
        />
        {showImportExport && (
          <input ref={importRef} type="file" accept=".lxf" className="hidden" onChange={handleImportFile} />
        )}
      </RegistrationApiProvider>
    </SharedLangProvider>
  )
}

// Wrap the shared RelayEntryPage
function RelayEntryPage({ role, clubId }) {
  const { lang } = useLang()
  async function handlePrint() {
    try { await openPrintEntries(lang, 'relays') } catch (e) { alert(e.message || 'Error') }
  }
  return (
    <SharedLangProvider initialLang={lang}>
      <RegistrationApiProvider api={registrationApiHttp}>
        <RelayEntryPageShared
          role={role}
          clubId={clubId ? parseInt(clubId) : undefined}
          onPrint={handlePrint}
        />
      </RegistrationApiProvider>
    </SharedLangProvider>
  )
}

function AuthLayout({ children, canOrganizer, canAdmin, meetName, meetType, organizerName, toggle, lang, logout, auth, setAuth, t }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [activeTour, setActiveTour] = useState(null)
  const defaultTourKey = canOrganizer ? 'organizer' : 'coach'
  const [showWelcomePrompt, setShowWelcomePrompt] = useState(() => {
    if (canAdmin) return false
    try { return !localStorage.getItem(`tour_dismissed_${defaultTourKey}`) } catch { return false }
  })

  useEffect(() => {
    if (canAdmin) {
      setShowWelcomePrompt(false)
      return
    }
    setShowWelcomePrompt(() => {
      try { return !localStorage.getItem(`tour_dismissed_${defaultTourKey}`) } catch { return false }
    })
  }, [defaultTourKey, canAdmin])

  function dismissWelcome(key) {
    try { localStorage.setItem(`tour_dismissed_${key}`, '1') } catch {}
    setShowWelcomePrompt(false)
  }

  function startTour(key) {
    setShowWelcomePrompt(false)
    setActiveTour(key)
  }

  const standalone = location.pathname === '/results'
  if (standalone) return children

  function onMeetSwitch(meetId) {
    const meet = selectMeet(meetId)
    const role = meet ? meet.role : ''
    setAuth(a => ({ ...a, meet_id: meetId, role }))
    const organizerOnlyRoutes = ['/meet', '/invitation', '/serc']
    const stillOrganizer = role === 'admin' || role === 'organizer'
    if (organizerOnlyRoutes.includes(location.pathname) && !stillOrganizer) navigate('/')
    if (location.pathname === '/admin' && role !== 'admin') navigate('/')
    window.dispatchEvent(new Event('meet-changed'))
  }

  const tabs = [
    { to: '/meet', label: t.tab_meet || 'Compétition', show: canOrganizer, tourId: 'tab-meet' },
    { to: '/invitation', label: t.tab_invitation || 'Invitation', show: canOrganizer, tourId: 'tab-invitation' },
    { to: '/', label: t.tab_individual_entries || 'Individual Entries', show: true, tourId: 'tab-individual' },
    { to: '/relay-entries', label: t.tab_relay_entries || 'Relay Entries', show: true, tourId: 'tab-relay' },
    { to: '/serc', label: 'SERC', show: canOrganizer, tourId: 'tab-serc' },
    { to: '/admin', label: t.admin, show: canAdmin, tourId: 'tab-admin' },
  ]

  return (
    <div className="flex flex-col h-screen bg-gray-100">
      {/* Title bar */}
      <div className="flex items-center h-8 bg-gray-800 text-white text-xs select-none shrink-0">
        <img src={logoSrc} alt="Logo" className="h-5 w-5 ml-2 mr-1" />
        <span className="px-1 font-semibold text-gray-300">SauvetageTeam</span>
        <span className="text-gray-500 mr-1">|</span>
        <span className="text-gray-300 truncate mr-4">
          {lang === 'fr' ? 'Gestion des inscriptions' : 'Registration Management'}{meetName ? ` — ${meetName}` : ''}
          {organizerName && (
            <span className="text-gray-400">
              {' '}({lang === 'fr' ? 'organisé par' : 'hosted by'} {organizerName})
            </span>
          )}
        </span>
        <div data-tour="titlebar-controls" className="ml-auto flex items-center gap-2 pr-3">
          {auth.meets && auth.meets.length > 1 && (
            <select
              value={auth.meet_id}
              onChange={e => onMeetSwitch(e.target.value)}
              className="bg-gray-700 text-gray-200 text-xs border border-gray-600 rounded px-1 py-0.5"
            >
              {auth.meets.map(m => (
                <option key={m.meet_id} value={m.meet_id}>{m.name}</option>
              ))}
            </select>
          )}
          <span className="text-gray-400 text-xs">{auth.club_name}</span>
          <button
            onClick={() => { const next = lang === 'fr' ? 'en' : 'fr'; toggle() }}
            className={`px-2 py-0.5 rounded text-xs font-medium border transition-colors ${
              lang === 'fr'
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'border-gray-600 text-gray-400 hover:text-gray-200 hover:border-gray-400'
            }`}
          >
            {lang === 'fr' ? 'FR' : 'EN'}
          </button>
          <button onClick={logout} className="text-red-400 hover:text-red-300 text-xs">{t.logout}</button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="flex h-8 bg-gray-700 shrink-0 border-b border-gray-900">
        {tabs.filter(tab => tab.show).map((tab) => {
          const active = location.pathname === tab.to ||
            (tab.to === '/' && location.pathname.startsWith('/athletes'))
          return (
            <Link
              key={tab.to}
              to={tab.to}
              data-tour={tab.tourId}
              className={`px-5 h-full flex items-center text-xs font-medium border-r border-gray-600 transition-colors ${
                active
                  ? 'bg-white text-gray-900 shadow-inner'
                  : 'text-gray-300 hover:bg-gray-600 hover:text-white'
              }`}
            >
              {tab.label}
            </Link>
          )
        })}
      </div>

      {/* Page content */}
      <div data-tour="page-content" className="flex-1 overflow-hidden">
        {children}
      </div>

      {/* First-visit tour banner */}
      {showWelcomePrompt && !activeTour && (
        <div className="fixed bottom-12 right-4 z-40 max-w-sm bg-white border border-blue-200 rounded-lg shadow-xl p-3 flex items-start gap-3">
          <div className="shrink-0 w-7 h-7 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center text-sm font-bold">
            ?
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-gray-900">
              {lang === 'fr' ? 'Nouveau sur SauvetageTeam ?' : 'New to SauvetageTeam?'}
            </div>
            <p className="text-[11px] text-gray-600 mt-0.5 leading-snug">
              {canOrganizer
                ? (lang === 'fr'
                    ? 'Suivez la visite guidée pour découvrir le cycle complet (épreuves, invitations, export et résultats).'
                    : 'Take a quick guided tour of the full lifecycle (events, invites, export, and results).')
                : (lang === 'fr'
                    ? 'Suivez la visite guidée pour apprendre à inscrire vos athlètes et vos relais.'
                    : 'Take a quick guided tour to learn how to register athletes and relays.')}
            </p>
            <div className="flex items-center gap-2 mt-2">
              <button
                onClick={() => startTour(defaultTourKey)}
                className="px-2.5 py-1 bg-blue-600 text-white text-[11px] font-medium rounded hover:bg-blue-700"
              >
                {lang === 'fr' ? 'Démarrer la visite' : 'Start tour'}
              </button>
              <button
                onClick={() => dismissWelcome(defaultTourKey)}
                className="px-2 py-1 text-[11px] text-gray-500 hover:text-gray-700"
              >
                {lang === 'fr' ? 'Plus tard' : 'Not now'}
              </button>
            </div>
          </div>
        </div>
      )}

      <GuidedTour
        tourKey={activeTour}
        meetType={meetType}
        onClose={() => setActiveTour(null)}
        onComplete={(key) => dismissWelcome(key)}
      />

      <Footer showUsage={true} onStartTour={startTour} canPreviewCoachTour={canOrganizer} />
    </div>
  )
}

function AppInner() {
  const [auth, setAuth] = useState(null)
  const [meetName, setMeetName] = useState('')
  const [meetType, setMeetType] = useState('POOL')
  const [organizerName, setOrganizerName] = useState('')
  const { t, lang, toggle } = useLang()

  useEffect(() => {
    const pin = localStorage.getItem('pin')
    const role = localStorage.getItem('role')
    if (pin && role && role !== 'admin') {
      const meets = JSON.parse(localStorage.getItem('meets') || '[]')
      setAuth({
        role, club_id: localStorage.getItem('club_id'), club_name: localStorage.getItem('club_name'),
        meets, meet_id: localStorage.getItem('meet_id') || '',
      })
    } else if (role === 'admin') {
      api.get('/admin/auth/me').then(r => {
        const meets = r.data.meets || []
        const savedMeetId = localStorage.getItem('meet_id') || ''
        const meetId = meets.some(m => String(m.meet_id) === String(savedMeetId))
          ? savedMeetId
          : (meets[0]?.meet_id ?? '')
        localStorage.setItem('meets', JSON.stringify(meets))
        if (meetId) localStorage.setItem('meet_id', String(meetId))
        setAuth({
          role: 'admin', club_id: null, club_name: 'Admin',
          meets, meet_id: String(meetId),
        })
      }).catch(() => {
        localStorage.removeItem('role')
        localStorage.removeItem('club_id')
        localStorage.removeItem('club_name')
        localStorage.removeItem('meets')
        localStorage.removeItem('meet_id')
      })
    }
    loadMeetInfo()
  }, [])

  function loadMeetInfo() {
    import('./api').then(m => m.default.get('/meet-info').then(r => {
      setMeetName(r.data.meet_name || '')
      setMeetType((r.data.meet_type || 'POOL').toUpperCase())
      setOrganizerName(r.data.organizer_club_name || '')
    }).catch(() => {}))
  }

  // Refresh title bar meet name when a new meet is loaded anywhere in the app
  useEffect(() => {
    function onMeetChanged() { loadMeetInfo() }
    window.addEventListener('meet-changed', onMeetChanged)
    return () => window.removeEventListener('meet-changed', onMeetChanged)
  }, [])

  // Refresh auth.meets/meet_id/role after the admin dashboard creates a
  // meet (refreshAuth() in authMeet.js re-fetches meets[] without a fresh
  // login and dispatches this).
  useEffect(() => {
    function onAuthChanged() {
      const meets = JSON.parse(localStorage.getItem('meets') || '[]')
      setAuth(a => a && ({
        ...a, meets,
        meet_id: localStorage.getItem('meet_id') || '',
        role: localStorage.getItem('role') || '',
      }))
    }
    window.addEventListener('auth-changed', onAuthChanged)
    return () => window.removeEventListener('auth-changed', onAuthChanged)
  }, [])

  function logout() {
    if (auth?.role === 'admin') {
      api.post('/admin/auth/logout', {}).catch(() => {})
    }
    localStorage.removeItem('pin')
    localStorage.removeItem('role')
    localStorage.removeItem('club_id')
    localStorage.removeItem('club_name')
    localStorage.removeItem('meets')
    localStorage.removeItem('meet_id')
    window.dispatchEvent(new Event('auth-changed'))
    setAuth(null)
  }

  if (!auth) return (
    <BrowserRouter>
      <Routes>
        <Route path="/admin/login" element={<AdminLogin onLogin={setAuth} />} />
        <Route path="/secret/:token" element={<Secret />} />
        <Route path="/self-invite" element={<SelfInvite />} />
        <Route path="/results" element={<ResultsPage />} />
        <Route path="/usage" element={<Workflow />} />
        <Route path="/serc/judge/:section" element={<SercJudgePage />} />
        <Route path="/serc/judge/:section/:num" element={<SercJudgePage />} />
        <Route path="*" element={<Login onLogin={setAuth} />} />
      </Routes>
      <Footer />
    </BrowserRouter>
  )

  const canOrganizer = auth.role === 'admin' || auth.role === 'organizer'
  const canAdmin = auth.role === 'admin'

  return (
    <BrowserRouter>
      <AuthLayout canOrganizer={canOrganizer} canAdmin={canAdmin} meetName={meetName} meetType={meetType} organizerName={organizerName} toggle={toggle} lang={lang} logout={logout} auth={auth} setAuth={setAuth} t={t}>
        {/* Keyed on meet_id: pages like EventsPage/Organizer fetch their data
            once on mount (empty-deps useEffect) and have no reason to know
            about meet switching — remounting the whole routed subtree when
            the selected meet changes is what makes them refetch, instead of
            silently showing stale data from the previously selected meet
            until a manual page reload. */}
        <Routes key={auth.meet_id}>
          <Route path="/" element={<IndividualEntryPage role={auth.role} clubId={auth.club_id} />} />
          <Route path="/relay-entries" element={<RelayEntryPage role={auth.role} clubId={auth.club_id} />} />
          {canOrganizer && <Route path="/meet" element={<EventsPage />} />}
          {canOrganizer && <Route path="/invitation" element={<Organizer />} />}
          {canOrganizer && <Route path="/serc" element={<SercPage />} />}
          {canAdmin && <Route path="/admin" element={<Admin />} />}
          <Route path="/secret/:token" element={<Secret />} />
          <Route path="/results" element={<ResultsPage />} />
          <Route path="/usage" element={<Workflow />} />
          <Route path="/serc/judge/:section" element={<SercJudgePage />} />
          <Route path="/serc/judge/:section/:num" element={<SercJudgePage />} />
        </Routes>
      </AuthLayout>
    </BrowserRouter>
  )
}

function App() {
  return (
    <LangProvider>
      <AppInner />
    </LangProvider>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />)