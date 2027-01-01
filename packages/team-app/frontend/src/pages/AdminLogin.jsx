// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router'
import { useLang } from '../i18n'
import api from '../api'
import { selectMeet } from '../authMeet'
import { getPasskeyAssertion, webauthnSupported } from '../webauthn'

export default function AdminLogin({ onLogin }) {
  const { lang, toggle } = useLang()
  const navigate = useNavigate()
  const fr = lang === 'fr'

  const [status, setStatus] = useState(null)
  const [setupToken, setSetupToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [mode, setMode] = useState('password') // password | recovery
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.get('/admin/auth/status')
      .then(r => {
        setStatus(r.data)
        if (r.data.passkey_only && !r.data.needs_setup) {
          setMode('recovery')
        }
      })
      .catch(() => setStatus({ needs_setup: false, passkey_only: false, has_passkeys: false }))
  }, [])

  function finishLogin(data) {
    localStorage.removeItem('pin')
    localStorage.setItem('role', 'admin')
    localStorage.setItem('club_id', '')
    localStorage.setItem('club_name', data.club_name || 'Admin')
    localStorage.setItem('meets', JSON.stringify(data.meets || []))
    const meetId = data.meets?.[0]?.meet_id ?? ''
    selectMeet(meetId)
    onLogin({ ...data, role: 'admin', club_id: null, club_name: data.club_name || 'Admin', meet_id: meetId })
    navigate('/admin')
  }

  async function handleSetup(e) {
    e.preventDefault()
    setError('')
    if (password.length < 12) {
      setError(fr ? 'Le mot de passe doit contenir au moins 12 caractères.' : 'Password must be at least 12 characters.')
      return
    }
    if (password !== confirmPassword) {
      setError(fr ? 'Les mots de passe ne correspondent pas.' : 'Passwords do not match.')
      return
    }
    setBusy(true)
    try {
      const r = await api.post('/admin/auth/setup', { setup_token: setupToken.trim(), password })
      finishLogin(r.data)
    } catch (err) {
      setError(err.detail || (fr ? 'Jeton invalide ou expiré.' : 'Invalid or expired setup token.'))
    } finally {
      setBusy(false)
    }
  }

  async function handlePasswordOrRecovery(e) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const payload = mode === 'recovery'
        ? { recovery_code: recoveryCode.trim() }
        : { password }
      const r = await api.post('/admin/auth/login', payload)
      finishLogin(r.data)
    } catch (err) {
      if (err.detail === 'passkey_only_enabled') {
        setError(fr ? 'La connexion par mot de passe est désactivée. Utilisez une clé d\'accès ou un code de récupération.' : 'Password login is disabled. Use a passkey or recovery code.')
      } else if (err.status === 429) {
        setError(err.detail || (fr ? 'Trop de tentatives.' : 'Too many attempts.'))
      } else {
        setError(fr ? 'Identifiants invalides.' : 'Invalid credentials.')
      }
    } finally {
      setBusy(false)
    }
  }

  async function handlePasskeyLogin() {
    setError('')
    setBusy(true)
    try {
      const optRes = await api.post('/admin/passkeys/login/options', {})
      const assertion = await getPasskeyAssertion(optRes.data.options)
      const verifyRes = await api.post('/admin/passkeys/login/verify', {
        challenge_id: optRes.data.challenge_id,
        credential: assertion,
      })
      finishLogin(verifyRes.data)
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        setError(fr ? 'Authentification annulée.' : 'Authentication cancelled.')
      } else {
        setError(err.detail || (fr ? 'Échec de la clé d\'accès.' : 'Passkey authentication failed.'))
      }
    } finally {
      setBusy(false)
    }
  }

  const needsSetup = status?.needs_setup
  const canPasskey = webauthnSupported() && status?.has_passkeys && !needsSetup

  return (
    <div className="flex items-center justify-center min-h-screen bg-gray-100">
      <div className="bg-white border border-gray-400 shadow-xl w-[380px] text-xs">
        <div className="flex items-center justify-between bg-gray-800 text-white px-3 py-2">
          <span className="font-semibold text-sm">
            {fr ? 'Administration — SauvetageTeam' : 'Admin — SauvetageTeam'}
          </span>
          <button
            type="button"
            onClick={toggle}
            className="px-2 py-0.5 rounded text-xs font-medium border border-gray-500 text-gray-300 hover:text-white hover:border-gray-300"
          >
            {fr ? 'EN' : 'FR'}
          </button>
        </div>

        <div className="p-6">
          {!status ? (
            <p className="text-center text-gray-500">{fr ? 'Chargement...' : 'Loading...'}</p>
          ) : needsSetup ? (
            <form onSubmit={handleSetup} className="space-y-3">
              <p className="text-gray-700 text-sm text-center font-medium">
                {fr ? 'Configuration initiale administrateur' : 'Initial admin setup'}
              </p>
              <p className="text-gray-500 text-center">
                {fr
                  ? 'Entrez le jeton unique affiché dans les journaux du serveur et choisissez un mot de passe.'
                  : 'Enter the one-time setup token from the server logs and choose a password.'}
              </p>
              <div>
                <label className="block text-gray-600 mb-1">{fr ? 'Jeton de configuration' : 'Setup token'}</label>
                <input
                  type="text"
                  value={setupToken}
                  onChange={e => setSetupToken(e.target.value)}
                  className="border border-gray-300 p-2 rounded w-full font-mono"
                  required
                  autoFocus
                />
              </div>
              <div>
                <label className="block text-gray-600 mb-1">{fr ? 'Mot de passe (12+ caractères)' : 'Password (12+ characters)'}</label>
                <input
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  className="border border-gray-300 p-2 rounded w-full"
                  autoComplete="new-password"
                  required
                />
              </div>
              <div>
                <label className="block text-gray-600 mb-1">{fr ? 'Confirmer le mot de passe' : 'Confirm password'}</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  className="border border-gray-300 p-2 rounded w-full"
                  autoComplete="new-password"
                  required
                />
              </div>
              {error && <p className="text-red-600 text-xs">{error}</p>}
              <button
                type="submit"
                disabled={busy}
                className="w-full px-4 py-2 bg-gray-800 text-white text-sm font-medium hover:bg-gray-900 rounded disabled:opacity-50"
              >
                {fr ? 'Configurer et se connecter' : 'Configure & Sign In'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {canPasskey && (
                <button
                  type="button"
                  onClick={handlePasskeyLogin}
                  disabled={busy}
                  className="w-full px-4 py-2.5 bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 rounded disabled:opacity-50"
                >
                  {fr ? 'Se connecter avec une clé d\'accès' : 'Sign in with a passkey'}
                </button>
              )}

              {canPasskey && (
                <div className="relative flex py-1 items-center">
                  <div className="flex-grow border-t border-gray-200" />
                  <span className="flex-shrink mx-3 text-gray-400">{fr ? 'ou' : 'or'}</span>
                  <div className="flex-grow border-t border-gray-200" />
                </div>
              )}

              <form onSubmit={handlePasswordOrRecovery} className="space-y-3">
                {mode === 'recovery' ? (
                  <div>
                    <label className="block text-gray-600 mb-1">
                      {fr ? 'Code de récupération' : 'Recovery code'}
                    </label>
                    <input
                      type="text"
                      value={recoveryCode}
                      onChange={e => setRecoveryCode(e.target.value)}
                      placeholder="XXXX-XXXX-XXXX"
                      className="border border-gray-300 p-2 rounded w-full font-mono uppercase tracking-wider"
                      required
                      autoFocus={!canPasskey}
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-gray-600 mb-1">
                      {fr ? 'Mot de passe administrateur' : 'Admin password'}
                    </label>
                    <input
                      type="password"
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="border border-gray-300 p-2 rounded w-full"
                      autoComplete="current-password"
                      required
                      autoFocus={!canPasskey}
                    />
                  </div>
                )}

                {error && <p className="text-red-600 text-xs">{error}</p>}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full px-4 py-2 bg-gray-800 text-white text-sm font-medium hover:bg-gray-900 rounded disabled:opacity-50"
                >
                  {fr ? 'Connexion' : 'Sign In'}
                </button>
              </form>

              {!status.passkey_only && (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => { setMode(m => m === 'password' ? 'recovery' : 'password'); setError('') }}
                    className="text-blue-600 hover:underline"
                  >
                    {mode === 'password'
                      ? (fr ? 'Utiliser un code de récupération' : 'Use a recovery code')
                      : (fr ? 'Utiliser un mot de passe' : 'Use a password')}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="mt-5 pt-3 border-t border-gray-200 text-center">
            <Link to="/" className="text-gray-500 hover:underline">
              {fr ? '← Retour à la connexion club (NIP)' : '← Back to club PIN login'}
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}
