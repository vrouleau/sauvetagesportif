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

/**
 * SERC (Simulated Emergency Response Competition) page.
 * Teams come from relay entries for the SERC event (swimstyle 530).
 *
 * Redesigned:
 * - Setup: user picks descriptive labels for Approach/Rescue/Control (factors hidden)
 *   Landing and Care factors are auto-derived from victim type.
 * - Single scoring grid (no multi-draw concept). One scenario, one grid.
 *   Teams compete in a randomized order.
 * - Tab navigation moves down (next criterion same team), not right.
 * - Data is entered by judges/victims on a per-team column basis.
 */
import { useState, useEffect, useCallback, useRef } from 'react'
import { useLang } from '../i18n'
import { QRCodeSVG } from 'qrcode.react'
import api from '../api'
import { computeSercTotal } from '../sercScoring'

const PRINT_OPTIONS = [
  { value: 'en', labels: { fr: 'Anglais — simple face', en: 'English — single-sided' } },
  { value: 'fr', labels: { fr: 'Français — simple face', en: 'French — single-sided' } },
  { value: 'bilingual', labels: { fr: 'Bilingue — recto-verso', en: 'Bilingual — double-sided' } },
]

function defaultVictimFactor() {
  return { type: 'Non Swimmer', approach: 1.25, rescue: 1.5, control: 1, landing: 1.25, care: 1.25 }
}

function buildConfigPayload(form) {
  const victim_factors = Array.from({ length: form.num_victims }, (_, index) => {
    const victim = form.victim_factors[index] || defaultVictimFactor()
    const derived = LANDING_CARE_MAP[victim.type] || { landing: 1.25, care: 1.25 }
    return { ...victim, landing: derived.landing, care: derived.care }
  })
  return { ...form, num_draws: 1, victim_factors }
}

// ─── Factor Catalog ───────────────────────────────────────────────────────────
// Descriptive labels from the XLSX "Drop Down Info" sheet.
// User picks these; the factor value is hidden.

const APPROACH_OPTIONS = {
  en: [
    { label: 'Victim far from landing i.e. 15m+', factor: 1.5 },
    { label: 'Victim near to landing i.e. 6-10m', factor: 1.25 },
    { label: 'Victim close to landing or on deck i.e. 5m', factor: 1.0 },
  ],
  fr: [
    { label: 'Victime loin du débarquement, c.-à-d. 15m+', factor: 1.5 },
    { label: 'Victime près du débarquement, c.-à-d. 6-10m', factor: 1.25 },
    { label: 'Victime proche du débarquement ou sur le bord, c.-à-d. 5m', factor: 1.0 },
  ],
}

const RESCUE_OPTIONS = {
  en: [
    { label: 'Refuses aid and will not swim in unless clear and concise directions are given', factor: 1.5 },
    { label: 'Accepts aid but will not swim in unless clear and concise directions are given', factor: 1.25 },
    { label: 'Accepts aid and swims in / Unconscious', factor: 1.0 },
  ],
  fr: [
    { label: "Refuse l'aide et ne nagera pas sans directives claires et concises", factor: 1.5 },
    { label: "Accepte l'aide mais ne nagera pas sans directives claires et concises", factor: 1.25 },
    { label: "Accepte l'aide et nage / Inconscient", factor: 1.0 },
  ],
}

const CONTROL_OPTIONS = {
  en: [
    { label: 'Talk or Throw rescue expected', factor: 1.5 },
    { label: 'Reach or Tow rescue expected', factor: 1.25 },
    { label: 'Carry rescue expected', factor: 1.0 },
  ],
  fr: [
    { label: 'Sauvetage verbal ou par lancer attendu', factor: 1.5 },
    { label: 'Sauvetage par extension ou remorquage attendu', factor: 1.25 },
    { label: 'Sauvetage par transport attendu', factor: 1.0 },
  ],
}

// Overall factor options (descriptive labels from Drop Down Info)
const OVERALL_OPTIONS = {
  en: {
    assessment: [
      { label: 'Significant barrier to assess and identify victim priorities', factor: 1.5 },
      { label: 'Moderate barrier to assess and identify victim priorities', factor: 1.25 },
      { label: 'Minor barrier to assess and identify victim priorities', factor: 1.0 },
    ],
    control: [
      { label: 'Significant limitations that provide difficulty for teams to maintain safety', factor: 1.5 },
      { label: 'Moderate environment, equipment, condition limitations to maintain safety', factor: 1.25 },
      { label: 'Minor environment, equipment, condition limitations to maintain safety', factor: 1.0 },
    ],
    communication: [
      { label: 'Significant interference to communication due to size/layout/noise', factor: 1.5 },
      { label: 'Moderate interference to communication due to size/layout/noise', factor: 1.25 },
      { label: 'Minor interference to communication due to size/layout/noise', factor: 1.0 },
    ],
    search: [
      { label: 'Victim is significantly hidden from view and searching', factor: 1.5 },
      { label: 'Victim is moderately hidden from view or searching', factor: 1.25 },
      { label: 'Victim is minimally hidden from view or searching', factor: 1.0 },
    ],
    teamwork: [
      { label: 'Teamwork without bystanders/victim assistance or uncooperative bystanders', factor: 1.5 },
      { label: 'Teamwork with reluctant bystanders/victim assistance', factor: 1.25 },
      { label: 'Teamwork with cooperative bystander/victim assistance', factor: 1.0 },
    ],
  },
  fr: {
    assessment: [
      { label: 'Obstacle important pour évaluer et identifier les priorités des victimes', factor: 1.5 },
      { label: 'Obstacle modéré pour évaluer et identifier les priorités des victimes', factor: 1.25 },
      { label: 'Obstacle mineur pour évaluer et identifier les priorités des victimes', factor: 1.0 },
    ],
    control: [
      { label: "Limitations importantes rendant difficile le maintien de la sécurité", factor: 1.5 },
      { label: "Limitations modérées d'environnement, équipement, conditions pour la sécurité", factor: 1.25 },
      { label: "Limitations mineures d'environnement, équipement, conditions pour la sécurité", factor: 1.0 },
    ],
    communication: [
      { label: 'Interférence importante à la communication due à la taille/disposition/bruit', factor: 1.5 },
      { label: 'Interférence modérée à la communication due à la taille/disposition/bruit', factor: 1.25 },
      { label: 'Interférence mineure à la communication due à la taille/disposition/bruit', factor: 1.0 },
    ],
    search: [
      { label: 'Victime significativement cachée de la vue et de la recherche', factor: 1.5 },
      { label: 'Victime modérément cachée de la vue ou de la recherche', factor: 1.25 },
      { label: 'Victime minimalement cachée de la vue ou de la recherche', factor: 1.0 },
    ],
    teamwork: [
      { label: "Travail d'équipe sans passants/aide des victimes ou passants non coopératifs", factor: 1.5 },
      { label: "Travail d'équipe avec passants/aide des victimes réticents", factor: 1.25 },
      { label: "Travail d'équipe avec passants/aide des victimes coopératifs", factor: 1.0 },
    ],
  },
}

// Landing/Care auto-derived from victim type
const LANDING_CARE_MAP = {
  'Non Swimmer': { landing: 1.25, care: 1.25 },
  'Weak Swimmer': { landing: 1.5, care: 1.0 },
  'Injured Swimmer': { landing: 1.25, care: 1.25 },
  'Unconscious Non-Breathing': { landing: 1.0, care: 1.5 },
}

// Victim type labels (stored value is always English key)
const VICTIM_TYPE_LABELS = {
  en: {
    'Non Swimmer': 'Non Swimmer',
    'Weak Swimmer': 'Weak Swimmer',
    'Injured Swimmer': 'Injured Swimmer',
    'Unconscious Non-Breathing': 'Unconscious Non-Breathing',
  },
  fr: {
    'Non Swimmer': 'Non-nageur',
    'Weak Swimmer': 'Nageur faible',
    'Injured Swimmer': 'Nageur blessé',
    'Unconscious Non-Breathing': 'Inconscient sans respiration',
  },
}

export default function Serc() {
  const { lang } = useLang()
  const [page, setPage] = useState('setup')
  const [config, setConfig] = useState(null)
  const [teams, setTeams] = useState([])
  const [judgeToken, setJudgeToken] = useState('')
  const [loading, setLoading] = useState(true)
  const pendingSaveRef = useRef(null)
  const registerPendingSave = useCallback(fn => { pendingSaveRef.current = fn }, [])

  const loadAll = useCallback(async () => {
    try {
      const [cfgR, teamsR, tokR] = await Promise.all([
        api.get('/serc/config'),
        api.get('/serc/teams'),
        api.get('/serc/judge-token'),
      ])
      setConfig(cfgR.data)
      setTeams(teamsR.data || [])
      setJudgeToken(tokR.data?.token || '')
    } catch { /* first load may have no config */ }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { loadAll() }, [loadAll])

  // Auto-save pending config when navigating away from setup
  async function handleSetPage(newPage) {
    if (page === 'setup' && newPage !== 'setup' && pendingSaveRef.current) {
      const saved = await pendingSaveRef.current()
      if (!saved) return
    }
    setPage(newPage)
  }

  if (loading) return <div className="p-4 text-xs text-gray-500">{lang === 'fr' ? 'Chargement SERC…' : 'Loading SERC…'}</div>

  return (
    <div className="flex h-full">
      {/* Sidebar */}
      <div data-tour="serc-sidebar" className="w-44 bg-gray-800 text-white text-xs flex flex-col shrink-0">
        <div className="px-3 py-2 font-bold border-b border-gray-700">
          SERC
          <div className="text-gray-400 font-normal text-[10px] mt-0.5">{teams.length} {lang === 'fr' ? 'équipes' : 'teams'}</div>
        </div>
        <div className="text-gray-500 text-[10px] uppercase px-3 pt-2">{lang === 'fr' ? 'Configuration' : 'Configuration'}</div>
        <NavItem label={lang === 'fr' ? 'Configuration et facteurs' : 'Setup & Factors'} active={page === 'setup'} onClick={() => handleSetPage('setup')} tourId="serc-nav-setup" />
        <div className="text-gray-500 text-[10px] uppercase px-3 pt-3">{lang === 'fr' ? 'Saisie des pointages' : 'Score Entry'}</div>
        <NavItem label={lang === 'fr' ? 'Pointages' : 'Scoring'} active={page === 'scoring'} onClick={() => handleSetPage('scoring')} tourId="serc-nav-scoring" />
        <div className="text-gray-500 text-[10px] uppercase px-3 pt-3">{lang === 'fr' ? 'Résultats' : 'Output'}</div>
        <NavItem label={lang === 'fr' ? 'Résultats' : 'Results'} active={page === 'results'} onClick={() => handleSetPage('results')} tourId="serc-nav-results" />
        <div data-tour="serc-print-section">
          <div className="text-gray-500 text-[10px] uppercase px-3 pt-3">{lang === 'fr' ? "Feuilles d'impression" : 'Print Sheets'}</div>
          {PRINT_OPTIONS.map(option => (
            <a
              key={option.value}
              className="block px-3 py-1.5 pl-5 text-xs leading-4 text-gray-300 hover:bg-gray-700"
              href={`/api/serc/print/sheets?lang=${option.value}${judgeToken ? `&token=${encodeURIComponent(judgeToken)}` : ''}`}
              target="_blank"
              rel="noreferrer"
            >
              {option.labels[lang]}
            </a>
          ))}
          <div className="text-gray-500 text-[10px] uppercase px-3 pt-3">{lang === 'fr' ? 'Rapport des résultats' : 'Results Report'}</div>
          <a
            className="block px-3 py-1.5 pl-5 text-xs leading-4 text-gray-300 hover:bg-gray-700"
            href={`/api/serc/print/results?lang=${lang}`}
            target="_blank"
            rel="noreferrer"
          >
            {lang === 'fr' ? 'Imprimer les résultats' : 'Print results'}
          </a>
        </div>
      </div>

      {/* Main content */}
      <div data-tour="serc-main" className={`flex-1 min-w-0 min-h-0 p-4 ${page === 'scoring' ? 'overflow-hidden' : 'overflow-auto'}`}>
        {page === 'setup' && <SetupPage config={config} onSave={loadAll} lang={lang} registerSave={registerPendingSave} />}
        {page === 'scoring' && <ScoringPage teams={teams} config={config} judgeToken={judgeToken} lang={lang} />}
        {page === 'results' && <ResultsPage lang={lang} />}
      </div>
    </div>
  )
}

function NavItem({ label, active, onClick, tourId }) {
  return (
    <div
      data-tour={tourId}
      className={`px-3 py-1.5 cursor-pointer text-xs ${active ? 'bg-blue-600 font-bold' : 'hover:bg-gray-700'}`}
      onClick={onClick}
    >
      {label}
    </div>
  )
}

// ─── Setup Page ───────────────────────────────────────────────────────────────

function SetupPage({ config, onSave, lang, registerSave }) {
  const [form, setForm] = useState({
    num_victims: config?.num_victims || 9,
    num_draws: 1, // always 1 — single scoring grid
    has_bystander: config?.has_bystander ?? true,
    overall_factors: config?.overall_factors || { assessment: 1, control: 1, communication: 1.25, search: 1.5, teamwork: 1 },
    bystander_factors: config?.bystander_factors || { approach: 1, info: 1, directions: 1, monitoring: 1, encouragement: 1 },
    victim_factors: config?.victim_factors || [],
  })
  const [saveStatus, setSaveStatus] = useState(config ? 'saved' : 'idle')
  const formRef = useRef(form)
  const dirtyRef = useRef(false)
  const revisionRef = useRef(0)
  const saveTimerRef = useRef(null)
  const saveQueueRef = useRef(Promise.resolve())
  const pendingRequestsRef = useRef(new Map())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  function saveSnapshot(snapshot, revision, refreshParent = true) {
    const existing = pendingRequestsRef.current.get(revision)
    if (existing) return existing

    const request = saveQueueRef.current
      .catch(() => undefined)
      .then(() => api.post('/serc/config', buildConfigPayload(snapshot)))
    saveQueueRef.current = request.then(() => undefined, () => undefined)

    const completion = request.then(async () => {
      if (revision === revisionRef.current) {
        dirtyRef.current = false
        if (mountedRef.current) setSaveStatus('saved')
        if (refreshParent && mountedRef.current) await onSave()
      }
      return true
    }).catch(error => {
      console.error('Failed to save SERC configuration', error)
      if (revision === revisionRef.current && mountedRef.current) setSaveStatus('error')
      return false
    }).finally(() => pendingRequestsRef.current.delete(revision))

    pendingRequestsRef.current.set(revision, completion)
    if (mountedRef.current) setSaveStatus('saving')
    return completion
  }

  function updateForm(updater) {
    const nextForm = updater(formRef.current)
    formRef.current = nextForm
    setForm(nextForm)
    dirtyRef.current = true
    const revision = ++revisionRef.current
    setSaveStatus('saving')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null
      void saveSnapshot(nextForm, revision)
    }, 400)
  }

  function flushSave() {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (!dirtyRef.current && config) return Promise.resolve(true)
    if (!dirtyRef.current) {
      dirtyRef.current = true
      revisionRef.current += 1
    }
    return saveSnapshot(formRef.current, revisionRef.current)
  }

  const flushSaveRef = useRef(flushSave)
  flushSaveRef.current = flushSave
  useEffect(() => {
    if (registerSave) registerSave(() => flushSaveRef.current())
    return () => {
      if (registerSave) registerSave(null)
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (dirtyRef.current) {
        void saveSnapshot(formRef.current, revisionRef.current, false)
      }
    }
  }, [registerSave])

  const victimTypes = ['Non Swimmer', 'Weak Swimmer', 'Injured Swimmer', 'Unconscious Non-Breathing']
  const victimFactors = Array.from(
    { length: form.num_victims },
    (_, index) => form.victim_factors[index] || defaultVictimFactor()
  )

  function updateVictim(index, field, value) {
    const nv = [...formRef.current.victim_factors]
    while (nv.length < formRef.current.num_victims) nv.push(defaultVictimFactor())
    nv[index] = { ...nv[index], [field]: value }
    // Auto-compute landing/care when type changes
    if (field === 'type') {
      const derived = LANDING_CARE_MAP[value] || { landing: 1.25, care: 1.25 }
      nv[index].landing = derived.landing
      nv[index].care = derived.care
    }
    updateForm(f => ({ ...f, victim_factors: nv }))
  }

  function getApproachLabel(factor) {
    return APPROACH_OPTIONS[lang].find(o => o.factor === factor)?.label || APPROACH_OPTIONS[lang][2].label
  }
  function getRescueLabel(factor) {
    return RESCUE_OPTIONS[lang].find(o => o.factor === factor)?.label || RESCUE_OPTIONS[lang][2].label
  }
  function getControlLabel(factor) {
    return CONTROL_OPTIONS[lang].find(o => o.factor === factor)?.label || CONTROL_OPTIONS[lang][2].label
  }

  const overallOptions = OVERALL_OPTIONS[lang]
  const victimTypeLabels = VICTIM_TYPE_LABELS[lang]

  return (
    <div className="space-y-4 max-w-6xl">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-gray-800">{lang === 'fr' ? 'SERC — Configuration et facteurs' : 'SERC Setup & Factors'}</h2>
        {saveStatus === 'saving' && (
          <span className="text-xs text-gray-400 italic">{lang === 'fr' ? 'Enregistrement...' : 'Saving...'}</span>
        )}
        {saveStatus === 'saved' && (
          <span className="text-xs text-gray-400 italic">{lang === 'fr' ? 'Enregistré' : 'Saved'}</span>
        )}
        {saveStatus === 'error' && (
          <span className="text-xs text-red-600" role="alert">
            {lang === 'fr' ? "Échec de l'enregistrement." : 'Could not save changes.'}{' '}
            <button
              className="underline font-semibold"
              onClick={() => void saveSnapshot(formRef.current, revisionRef.current)}
            >
              {lang === 'fr' ? 'Réessayer' : 'Retry'}
            </button>
          </span>
        )}
      </div>

      <div className="bg-white border border-gray-300 rounded p-4 space-y-3">
        <h3 className="text-sm font-bold text-gray-700 border-b pb-1">{lang === 'fr' ? 'Paramètres de la compétition' : 'Competition Settings'}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[10px] text-gray-500 block mb-0.5">{lang === 'fr' ? 'Nombre de victimes (1–16)' : 'Number of Victims (1–16)'}</label>
            <input type="number" min={1} max={16} className="w-full border border-gray-300 rounded px-2 py-1 text-xs"
              value={form.num_victims} onChange={e => updateForm(f => ({ ...f, num_victims: Math.min(16, Math.max(1, +e.target.value)) }))} />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 block mb-0.5">{lang === 'fr' ? 'Passant' : 'Bystander'}</label>
            <select className="w-full border border-gray-300 rounded px-2 py-1 text-xs" value={form.has_bystander ? '1' : '0'}
              onChange={e => updateForm(f => ({ ...f, has_bystander: e.target.value === '1' }))}>
              <option value="1">{lang === 'fr' ? 'Oui — Passant présent' : 'Yes — Bystander present'}</option>
              <option value="0">{lang === 'fr' ? 'Non — Pas de passant' : 'No — No bystander'}</option>
            </select>
          </div>
        </div>
      </div>

      <div className="bg-white border border-gray-300 rounded p-4">
        <h3 className="text-sm font-bold text-gray-700 border-b pb-1 mb-2">{lang === 'fr' ? 'Global (Juge en chef)' : 'Overall (Chief Judge)'}</h3>
        <div className="space-y-2">
          {Object.entries(overallOptions).map(([key, options]) => {
            const overallKeyLabels = lang === 'fr'
              ? { assessment: 'Évaluation', control: 'Contrôle', communication: 'Communication', search: 'Recherche', teamwork: "Travail d'équipe" }
              : { assessment: 'Assessment', control: 'Control', communication: 'Communication', search: 'Search', teamwork: 'Teamwork' }
            return (
            <div key={key} className="flex items-center gap-2">
              <label className="text-xs font-medium text-gray-600 w-28">{overallKeyLabels[key] || key}</label>
              <select className="flex-1 border border-gray-300 rounded px-2 py-1 text-xs"
                value={form.overall_factors[key] || 1}
                onChange={e => updateForm(f => ({ ...f, overall_factors: { ...f.overall_factors, [key]: +e.target.value } }))}>
                {options.map(o => <option key={o.factor} value={o.factor}>{o.label}</option>)}
              </select>
            </div>
            )
          })}
        </div>
      </div>

      <div className="bg-white border border-gray-300 rounded p-4">
        <h3 className="text-sm font-bold text-gray-700 border-b pb-1 mb-2">{lang === 'fr' ? 'Configuration des victimes' : 'Victim Configuration'}</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-gray-800 text-white">
                <th className="px-2 py-1 text-left w-8">#</th>
                <th className="px-2 py-1 text-left w-36">{lang === 'fr' ? 'Type' : 'Type'}</th>
                <th className="px-2 py-1 text-left">{lang === 'fr' ? 'Reconnaissance / Approche' : 'Victim Recognition / Approach'}</th>
                <th className="px-2 py-1 text-left">{lang === 'fr' ? 'Sauvetage' : 'Rescue'}</th>
                <th className="px-2 py-1 text-left">{lang === 'fr' ? 'Contrôle de la victime' : 'Control of Victim'}</th>
                <th className="px-2 py-1 text-center w-20">{lang === 'fr' ? 'Débarq.' : 'Landing'}</th>
                <th className="px-2 py-1 text-center w-20">{lang === 'fr' ? 'Soins' : 'Care'}</th>
              </tr>
            </thead>
            <tbody>
              {victimFactors.map((vf, i) => {
                const derived = LANDING_CARE_MAP[vf.type] || { landing: 1.25, care: 1.25 }
                return (
                  <tr key={i} className="border-b border-gray-100">
                    <td className="px-2 py-1 font-bold">{i + 1}</td>
                    <td className="px-2 py-1">
                      <select className="border border-gray-300 rounded px-1 py-0.5 text-xs w-full" value={vf.type}
                        onChange={e => updateVictim(i, 'type', e.target.value)}>
                        {victimTypes.map(t => <option key={t} value={t}>{victimTypeLabels[t]}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1">
                      <select className="border border-gray-300 rounded px-1 py-0.5 text-xs w-full" value={vf.approach}
                        onChange={e => updateVictim(i, 'approach', +e.target.value)}>
                        {APPROACH_OPTIONS[lang].map(o => <option key={o.factor} value={o.factor}>{o.label}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1">
                      <select className="border border-gray-300 rounded px-1 py-0.5 text-xs w-full" value={vf.rescue}
                        onChange={e => updateVictim(i, 'rescue', +e.target.value)}>
                        {RESCUE_OPTIONS[lang].map(o => <option key={o.factor} value={o.factor}>{o.label}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1">
                      <select className="border border-gray-300 rounded px-1 py-0.5 text-xs w-full" value={vf.control}
                        onChange={e => updateVictim(i, 'control', +e.target.value)}>
                        {CONTROL_OPTIONS[lang].map(o => <option key={o.factor} value={o.factor}>{o.label}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1 text-center text-gray-500 italic text-[10px]">
                      {derived.landing}
                    </td>
                    <td className="px-2 py-1 text-center text-gray-500 italic text-[10px]">
                      {derived.care}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[10px] text-gray-400 mt-1">{lang === 'fr' ? 'Les facteurs Débarquement et Soins sont dérivés du type de victime.' : 'Landing and Care factors are derived from the victim type.'}</p>
      </div>

    </div>
  )
}

// ─── Scoring Page (Single Grid) ───────────────────────────────────────────────

function ScoringPage({ teams, config, judgeToken, lang }) {
  const [scores, setScores] = useState({})
  const [order, setOrder] = useState([])
  const [drawExists, setDrawExists] = useState(false)
  const [drawDataLoaded, setDrawDataLoaded] = useState(false)
  const [drawDataError, setDrawDataError] = useState(false)
  const [drawError, setDrawError] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [showQR, setShowQR] = useState(false)
  const [dsqCodes, setDsqCodes] = useState([])
  const [dsq, setDsq] = useState({}) // { [relay_team_id]: dsqCode }
  const gridRef = useRef(null)

  useEffect(() => {
    let active = true
    setDrawDataLoaded(false)
    setDrawDataError(false)
    Promise.all([
      api.get('/serc/scores/1'),
      api.get('/serc/draw-order/1'),
      api.get('/serc/disqualifications'),
    ]).then(([scoresResponse, orderResponse, disqualificationsResponse]) => {
      if (!active) return
      const currentScores = scoresResponse.data || {}
      const currentOrder = (orderResponse.data || []).map(item => item.relay_team_id)
      const currentDsq = {}
      for (const item of disqualificationsResponse.data || []) {
        if (item.draw === 1) currentDsq[item.relay_team_id] = item.code
      }
      setScores(currentScores)
      setOrder(currentOrder.length ? currentOrder : teams.map(t => t.relay_team_id))
      setDrawExists(currentOrder.length > 0)
      setDsq(currentDsq)
    }).catch(error => {
      console.error('Failed to load SERC draw data', error)
      if (active) setDrawDataError(true)
    }).finally(() => {
      if (active) setDrawDataLoaded(true)
    })
    return () => { active = false }
  }, [teams])

  useEffect(() => {
    api.get(`/serc/dsq-codes?lang=${lang}`).then(r => setDsqCodes(r.data || [])).catch(() => {})
  }, [lang])

  async function setTeamDsq(teamId, code) {
    await api.put('/serc/disqualification', { draw: 1, relay_team_id: teamId, code: code || null })
    setDsq(prev => {
      const copy = { ...prev }
      if (code) copy[teamId] = code
      else delete copy[teamId]
      return copy
    })
  }

  async function randomize() {
    if (!drawDataLoaded || drawDataError || drawing) return
    const hasExistingDraw = drawExists || Object.keys(scores).length > 0 || Object.keys(dsq).length > 0
    if (hasExistingDraw && !window.confirm(lang === 'fr'
      ? 'Tous les pointages et disqualifications seront supprimés et un nouveau tirage sera effectué. Continuer ?'
      : 'This will remove all scores and disqualifications and redo the draw. Continue?')) return

    setDrawing(true)
    setDrawError(false)
    try {
      const r = await api.post('/serc/draw-order/1/randomize')
      setOrder(r.data.order)
      setDrawExists(true)
      setScores({})
      setDsq({})
    } catch (error) {
      console.error('Failed to randomize SERC draw', error)
      setDrawError(true)
    } finally {
      setDrawing(false)
    }
  }

  async function saveScore(teamId, section, field, value) {
    await api.put('/serc/score', { draw: 1, relay_team_id: teamId, section, field, value: value === '' ? null : value })
    setScores(prev => {
      const tid = String(teamId)
      const copy = { ...prev }
      if (!copy[tid]) copy[tid] = {}
      if (!copy[tid][section]) copy[tid][section] = {}
      copy[tid][section][field] = value === '' ? null : +value
      return copy
    })
  }

  function getScore(teamId, section, field) {
    return scores[String(teamId)]?.[section]?.[field] ?? ''
  }

  function calcTotal(teamId) {
    const ts = scores[String(teamId)] || {}
    return computeSercTotal(
      ts,
      { overall: config?.overall_factors || {}, bystander: config?.bystander_factors || {}, victims: config?.victim_factors || [] },
      !!config?.has_bystander,
      config?.num_victims || 9
    )
  }

  // Tab navigation: move down within the same column
  function handleKeyDown(e, rowIdx, colIdx) {
    if (e.key === 'Tab') {
      e.preventDefault()
      const inputs = gridRef.current?.querySelectorAll(`input[data-col="${colIdx}"]`)
      if (!inputs) return
      const arr = Array.from(inputs)
      const curIdx = arr.findIndex(el => el === e.target)
      const nextIdx = e.shiftKey ? curIdx - 1 : curIdx + 1
      if (nextIdx >= 0 && nextIdx < arr.length) {
        arr[nextIdx].focus()
        arr[nextIdx].select()
      }
    }
  }

  // Build criteria rows
  const of = config?.overall_factors || {}
  const bf = config?.bystander_factors || {}
  const vfs = config?.victim_factors || []

  const criteria = []
  // Overall
  criteria.push({ header: lang === 'fr' ? 'Global (Juge en chef)' : 'Overall (Chief Judge)' })
  const overallLabels = lang === 'fr'
    ? { assessment: 'Évaluation', control: 'Contrôle', communication: 'Communication', search: 'Recherche', teamwork: "Travail d'équipe" }
    : { assessment: 'Assessment', control: 'Control', communication: 'Communication', search: 'Search', teamwork: 'Teamwork' }
  for (const f of ['assessment', 'control', 'communication', 'search', 'teamwork'])
    criteria.push({ section: 'overall', field: f, label: overallLabels[f], factor: of[f] || 1 })
  criteria.push({ section: 'overall', field: 'rough', label: lang === 'fr' ? 'Manipulation brutale' : 'Rough Handling', factor: 1, isRough: true })
  // Bystander
  if (config?.has_bystander) {
    criteria.push({ header: lang === 'fr' ? 'Passant' : 'Bystander' })
    criteria.push({ section: 'bystander', field: 'approach', label: lang === 'fr' ? 'Reconnaissance / Approche' : 'Victim Recognition/Approach', factor: bf.approach || 1 })
    criteria.push({ section: 'bystander', field: 'info', label: lang === 'fr' ? 'Évalue les informations pertinentes' : 'Assesses relevant information', factor: bf.info || 1 })
    criteria.push({ section: 'bystander', field: 'directions', label: lang === 'fr' ? 'Fournit des directives et instructions' : 'Provides directions and instructions', factor: bf.directions || 1 })
    criteria.push({ section: 'bystander', field: 'monitoring', label: lang === 'fr' ? 'Surveillance des actions du passant' : 'Monitoring bystander actions', factor: bf.monitoring || 1 })
    criteria.push({ section: 'bystander', field: 'encouragement', label: lang === 'fr' ? 'Encouragement continu' : 'Provides ongoing encouragement', factor: bf.encouragement || 1 })
    criteria.push({ section: 'bystander', field: 'rough', label: lang === 'fr' ? 'Manipulation brutale' : 'Rough Handling', factor: 1, isRough: true })
  }
  // Victims
  const victimFieldLabels = lang === 'fr'
    ? { approach: 'Reconnaissance / Approche', rescue: 'Sauvetage', control: 'Contrôle de la victime', landing: 'Débarquement', care: 'Soins et après-soins' }
    : { approach: 'Victim recognition/approach', rescue: 'Rescue', control: 'Control of victim', landing: 'Landing', care: 'Care and aftercare' }
  const victimTypeLabels = VICTIM_TYPE_LABELS[lang]
  for (let i = 0; i < (config?.num_victims || 9); i++) {
    const vf = vfs[i] || {}
    criteria.push({ header: `${lang === 'fr' ? 'Victime' : 'Victim'} ${i + 1} — ${victimTypeLabels[vf.type] || '?'}` })
    criteria.push({ section: `victim_${i}`, field: 'approach', label: victimFieldLabels.approach, factor: vf.approach || 1 })
    criteria.push({ section: `victim_${i}`, field: 'rescue', label: victimFieldLabels.rescue, factor: vf.rescue || 1 })
    criteria.push({ section: `victim_${i}`, field: 'control', label: victimFieldLabels.control, factor: vf.control || 1 })
    criteria.push({ section: `victim_${i}`, field: 'landing', label: victimFieldLabels.landing, factor: vf.landing || 1 })
    criteria.push({ section: `victim_${i}`, field: 'care', label: victimFieldLabels.care, factor: vf.care || 1 })
    criteria.push({ section: `victim_${i}`, field: 'rough', label: lang === 'fr' ? 'Manipulation brutale' : 'Rough Handling', factor: 1, isRough: true })
  }

  const orderedTeams = order.map(id => teams.find(t => t.relay_team_id === id)).filter(Boolean)
  const scoreGridWidth = 176 + 44 + orderedTeams.length * 132

  // Assign row indices (only for input rows, not headers)
  let inputRowIdx = 0
  const criteriaWithIdx = criteria.map(row => {
    if (row.header) return { ...row, rowIdx: -1 }
    return { ...row, rowIdx: inputRowIdx++ }
  })

  return (
    <div className="h-full min-h-0 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap shrink-0">
        <h2 className="text-lg font-bold text-gray-800">{lang === 'fr' ? 'Pointages' : 'Scoring'}</h2>
        <button
          className="px-3 py-1 text-xs rounded bg-purple-600 text-white disabled:opacity-50"
          onClick={randomize}
          disabled={!drawDataLoaded || drawDataError || drawing}
        >
          🎲 {drawing
            ? (lang === 'fr' ? 'Tirage...' : 'Drawing...')
            : (lang === 'fr' ? 'Tirage aléatoire' : 'Random Draw')}
        </button>
        {PRINT_OPTIONS.map(option => (
          <a
            key={option.value}
            className="px-3 py-1 bg-gray-600 text-white text-xs rounded hover:bg-gray-700"
            href={`/api/serc/print/sheets?lang=${option.value}${judgeToken ? `&token=${encodeURIComponent(judgeToken)}` : ''}`}
            target="_blank"
            rel="noreferrer"
          >
            🖨 {option.labels[lang]}
          </a>
        ))}
        <span className="text-xs text-gray-500">{orderedTeams.length} {lang === 'fr' ? 'équipes' : 'teams'}</span>
        {drawDataError && (
          <span className="text-xs text-red-600" role="alert">
            {lang === 'fr' ? 'Impossible de charger le tirage et les pointages. Actualisez la page.' : 'Could not load draw and scores. Refresh the page.'}
          </span>
        )}
        {drawError && (
          <span className="text-xs text-red-600" role="alert">
            {lang === 'fr' ? 'Échec du tirage; les pointages existants sont conservés.' : 'Draw failed; existing scores have been kept.'}
          </span>
        )}
        <button className="px-3 py-1 bg-indigo-600 text-white text-xs rounded hover:bg-indigo-700"
          onClick={() => setShowQR(true)}>📱 {lang === 'fr' ? 'Codes QR juges' : 'Judge QR Codes'}</button>
      </div>

      {/* QR Code Modal */}
      {showQR && <QRModal config={config} judgeToken={judgeToken} onClose={() => setShowQR(false)} lang={lang} />}

      {/* Scoring Grid */}
      <div className="flex-1 min-h-0 w-full min-w-0 max-w-full overflow-auto overscroll-contain border border-gray-300 rounded bg-white" ref={gridRef}>
        <table className="text-[10px] border-collapse table-fixed" style={{ width: scoreGridWidth }}>
          <colgroup>
            <col style={{ width: 176 }} />
            <col style={{ width: 44 }} />
            {orderedTeams.map(t => <col key={t.relay_team_id} style={{ width: 132 }} />)}
          </colgroup>
          <thead>
            <tr className="bg-gray-800 text-white">
              <th className="px-2 py-1 text-left sticky left-0 bg-gray-800 z-10">{lang === 'fr' ? 'Critère' : 'Criteria'}</th>
              <th className="px-1 py-1 text-center">{lang === 'fr' ? 'Fact.' : 'Fact.'}</th>
              {orderedTeams.map((t, i) => (
                <th key={t.relay_team_id} className={`px-1 py-1 text-center truncate ${dsq[t.relay_team_id] ? 'bg-red-900' : ''}`} title={t.name}>
                  {i + 1}. {t.name || t.club}
                </th>
              ))}
            </tr>
            {/* Total row */}
            <tr className="bg-blue-900 text-white font-bold">
              <td className="px-2 py-1 sticky left-0 bg-blue-900 z-10">TOTAL</td>
              <td></td>
              {orderedTeams.map(t => (
                <td key={t.relay_team_id} className={`px-1 py-1 text-center ${dsq[t.relay_team_id] ? 'bg-red-900' : ''}`}>
                  {dsq[t.relay_team_id] ? 'DSQ' : calcTotal(t.relay_team_id).toFixed(1)}
                </td>
              ))}
            </tr>
            {/* Disqualification row */}
            <tr className="bg-red-50">
              <td className="px-2 py-1 sticky left-0 bg-red-50 z-10 font-bold text-red-700">{lang === 'fr' ? 'DISQUALIFICATION' : 'DISQUALIFICATION'}</td>
              <td></td>
              {orderedTeams.map(t => (
                <td key={t.relay_team_id} className="px-1 py-0.5 text-center">
                  <select
                    className={`w-full min-w-0 text-center border rounded px-0.5 py-0.5 text-[10px] ${dsq[t.relay_team_id] ? 'border-red-500 text-red-700 font-bold bg-red-100' : 'border-gray-200 text-gray-500'}`}
                    value={dsq[t.relay_team_id] || ''}
                    onChange={e => setTeamDsq(t.relay_team_id, e.target.value)}
                    title={lang === 'fr' ? "Règlements Québec, §5.14.5 / Annexe 3" : 'Règlements Québec, §5.14.5 / Annexe 3'}
                  >
                    <option value="">—</option>
                    {dsqCodes.map(c => (
                      <option key={c.code} value={c.code}>DQ{c.code} — {c.name}</option>
                    ))}
                  </select>
                </td>
              ))}
            </tr>
          </thead>
          <tbody>
            {criteriaWithIdx.map((row, idx) => {
              if (row.header) {
                return (
                  <tr key={idx} className="bg-gray-200">
                    <td colSpan={2 + orderedTeams.length} className="px-2 py-1 font-bold text-gray-700">{row.header}</td>
                  </tr>
                )
              }
              return (
                <tr key={idx} className={`border-b border-gray-50 ${row.isRough ? 'bg-red-50' : 'hover:bg-blue-50'}`}>
                  <td className="px-2 py-0.5 sticky left-0 bg-white z-10 border-r border-gray-200">{row.label}</td>
                  <td className="px-1 py-0.5 text-center text-blue-600 font-bold border-r border-gray-100">{row.factor}</td>
                  {orderedTeams.map((t, colIdx) => (
                    <td key={t.relay_team_id} className="px-0.5 py-0.5 text-center">
                      {row.isRough ? (
                        <select
                          data-col={colIdx}
                          className="w-full min-w-0 text-center border border-red-200 text-red-600 rounded px-0.5 py-0 text-[10px]"
                          value={getScore(t.relay_team_id, row.section, row.field) === '' ? '' : getScore(t.relay_team_id, row.section, row.field)}
                          onChange={e => saveScore(t.relay_team_id, row.section, row.field, e.target.value)}
                          onKeyDown={e => handleKeyDown(e, row.rowIdx, colIdx)}
                        >
                          <option value="">—</option>
                          <option value="0">0</option>
                          <option value="-10">-10</option>
                        </select>
                      ) : (
                        <input
                          type="number" step="0.5" min="0" max="10"
                          data-col={colIdx}
                          className="w-full min-w-0 text-center border border-gray-200 rounded px-0.5 py-0 text-[10px]"
                          value={getScore(t.relay_team_id, row.section, row.field)}
                          onChange={e => saveScore(t.relay_team_id, row.section, row.field, e.target.value)}
                          onKeyDown={e => handleKeyDown(e, row.rowIdx, colIdx)}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Results Page ─────────────────────────────────────────────────────────────

function ResultsPage({ lang }) {
  const [results, setResults] = useState(null)
  const [dsqCodes, setDsqCodes] = useState([])

  useEffect(() => {
    api.get('/serc/results').then(r => setResults(r.data)).catch(() => {})
  }, [])

  useEffect(() => {
    api.get(`/serc/dsq-codes?lang=${lang}`).then(r => setDsqCodes(r.data || [])).catch(() => {})
  }, [lang])

  if (!results) return <div className="text-xs text-gray-500">{lang === 'fr' ? 'Chargement des résultats…' : 'Loading results…'}</div>

  const ranked = results.overall || []
  const dsqLabel = code => dsqCodes.find(c => c.code === code)?.name || ''

  return (
    <div className="max-w-4xl space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-lg font-bold text-gray-800">{lang === 'fr' ? 'Résultats SERC' : 'SERC Results'}</h2>
        <a
          className="px-3 py-1 bg-gray-600 text-white text-xs rounded hover:bg-gray-700"
          href={`/api/serc/print/results?lang=${lang}`}
          target="_blank"
          rel="noreferrer"
        >
          🖨 {lang === 'fr' ? 'Imprimer les résultats' : 'Print results'}
        </a>
      </div>

      <table className="w-full text-xs border-collapse bg-white border border-gray-300 rounded">
        <thead>
          <tr className="bg-gray-800 text-white">
            <th className="px-3 py-2 text-left w-12">{lang === 'fr' ? 'Rang' : 'Rank'}</th>
            <th className="px-3 py-2 text-left">{lang === 'fr' ? 'Équipe' : 'Team'}</th>
            <th className="px-3 py-2 text-left">{lang === 'fr' ? 'Club' : 'Club'}</th>
            <th className="px-3 py-2 text-right">{lang === 'fr' ? 'Total' : 'Total'}</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map(r => (
            <tr key={r.relay_team_id} className={`border-b border-gray-100 hover:bg-blue-50 ${r.disqualified ? 'bg-red-50' : ''}`}>
              <td className="px-3 py-1.5">
                {r.disqualified ? (
                  <span className="inline-flex px-1.5 h-6 items-center justify-center rounded-full text-white font-bold text-[9px] bg-red-700">DSQ</span>
                ) : (
                  <span className={`inline-flex w-6 h-6 items-center justify-center rounded-full text-white font-bold text-[10px] ${r.rank === 1 ? 'bg-amber-500' : r.rank === 2 ? 'bg-gray-400' : r.rank === 3 ? 'bg-amber-800' : 'bg-gray-700'}`}>
                    {r.rank}
                  </span>
                )}
              </td>
              <td className="px-3 py-1.5 font-bold">
                {r.name}
                {r.disqualified && (
                  <div className="text-[10px] font-normal text-red-700">DQ{r.dsq_code} — {dsqLabel(r.dsq_code)}</div>
                )}
              </td>
              <td className="px-3 py-1.5 text-gray-600">{r.club}</td>
              <td className="px-3 py-1.5 text-right font-bold text-lg">{r.disqualified ? 'DSQ' : r.total.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}


// ─── QR Code Modal ────────────────────────────────────────────────────────────

function QRModal({ config, judgeToken, onClose, lang }) {
  const baseUrl = window.location.origin
  const tokenQuery = judgeToken ? `?token=${encodeURIComponent(judgeToken)}` : ''

  const sections = [
    { path: '/serc/judge/overall', label: lang === 'fr' ? 'Global (Juge en chef)' : 'Overall (Chief Judge)' },
  ]
  if (config?.has_bystander) {
    sections.push({ path: '/serc/judge/bystander', label: lang === 'fr' ? 'Passant' : 'Bystander' })
  }
  const victimTypeLabels = VICTIM_TYPE_LABELS[lang]
  for (let i = 0; i < (config?.num_victims || 9); i++) {
    const vf = (config?.victim_factors || [])[i] || {}
    sections.push({ path: `/serc/judge/victim/${i + 1}`, label: `${lang === 'fr' ? 'Victime' : 'Victim'} ${i + 1} — ${victimTypeLabels[vf.type] || '?'}` })
  }

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-auto p-6" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-gray-800">📱 {lang === 'fr' ? 'Codes QR juges' : 'Judge QR Codes'}</h2>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-xl">✕</button>
        </div>
        <p className="text-xs text-gray-500 mb-4">
          {lang === 'fr'
            ? 'Chaque juge scanne le code QR de sa section assignée. Ouvre un formulaire mobile — aucune connexion requise.'
            : 'Each judge scans the QR code for their assigned section. Opens a mobile-friendly scoring form — no login needed.'}
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {sections.map(s => (
            <div key={s.path} className="border border-gray-200 rounded p-3 text-center">
              <QRCodeSVG value={`${baseUrl}${s.path}${tokenQuery}`} size={120} className="mx-auto mb-2" />
              <div className="text-[10px] font-bold text-gray-700">{s.label}</div>
              <div className="text-[8px] text-gray-400 break-all mt-1">{baseUrl}{s.path}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}