// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { useState, useEffect } from 'react'
import { useLang } from '../i18n'
import api from '../api'
import { createPasskey, getPasskeyAssertion, webauthnSupported } from '../webauthn'

export default function AdminSecuritySection({ onMessage }) {
  const { lang } = useLang()
  const fr = lang === 'fr'

  const [authInfo, setAuthInfo] = useState(null)
  const [passkeys, setPasskeys] = useState([])
  const [newPassword, setNewPassword] = useState('')
  const [newPasskeyName, setNewPasskeyName] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState(null)
  const [reauthOpen, setReauthOpen] = useState(false)
  const [reauthAction, setReauthAction] = useState(null)
  const [reauthPassword, setReauthPassword] = useState('')
  const [reauthRecovery, setReauthRecovery] = useState('')
  const [reauthMode, setReauthMode] = useState('password')
  const [reauthError, setReauthError] = useState('')

  async function loadSecurity() {
    try {
      const [me, pks] = await Promise.all([
        api.get('/admin/auth/me'),
        api.get('/admin/passkeys'),
      ])
      setAuthInfo(me.data)
      setPasskeys(pks.data)
    } catch { /* ignore */ }
  }

  useEffect(() => { loadSecurity() }, [])

  function notify(text) {
    if (onMessage) onMessage(text)
  }

  async function withReauth(fn) {
    try {
      return await fn()
    } catch (err) {
      if (err.detail === 'reauth_required') {
        setReauthError('')
        setReauthPassword('')
        setReauthRecovery('')
        setReauthMode(authInfo?.passkey_only ? 'recovery' : 'password')
        setReauthAction(() => fn)
        setReauthOpen(true)
        return undefined
      }
      throw err
    }
  }

  async function submitReauth(e) {
    e.preventDefault()
    setReauthError('')
    try {
      const payload = reauthMode === 'recovery'
        ? { recovery_code: reauthRecovery.trim() }
        : { password: reauthPassword }
      await api.post('/admin/auth/reauth', payload)
      setReauthOpen(false)
      const fn = reauthAction
      setReauthAction(null)
      await loadSecurity()
      if (fn) await fn()
    } catch (err) {
      setReauthError(err.detail || (fr ? 'Vérification échouée.' : 'Verification failed.'))
    }
  }

  async function reauthWithPasskey() {
    setReauthError('')
    try {
      const optRes = await api.post('/admin/passkeys/reauth/options', {})
      const assertion = await getPasskeyAssertion(optRes.data.options)
      await api.post('/admin/passkeys/reauth/verify', {
        challenge_id: optRes.data.challenge_id,
        credential: assertion,
      })
      setReauthOpen(false)
      const fn = reauthAction
      setReauthAction(null)
      await loadSecurity()
      if (fn) await fn()
    } catch (err) {
      setReauthError(err.detail || (fr ? 'Échec de la clé d\'accès.' : 'Passkey verification failed.'))
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault()
    if (newPassword.length < 12) {
      notify(fr ? 'Le mot de passe doit contenir au moins 12 caractères.' : 'Password must be at least 12 characters.')
      return
    }
    try {
      const res = await withReauth(() => api.post('/admin/change-password', { new_password: newPassword }))
      if (res) {
        setNewPassword('')
        notify(fr
          ? `Mot de passe mis à jour (${res.data.revoked_sessions} autre(s) session(s) révoquée(s)).`
          : `Password updated (${res.data.revoked_sessions} other session(s) revoked).`)
        loadSecurity()
      }
    } catch (err) {
      notify(err.detail || err.message)
    }
  }

  async function handleAddPasskey(e) {
    e.preventDefault()
    if (!webauthnSupported()) {
      notify(fr ? 'Les clés d\'accès ne sont pas prises en charge par ce navigateur.' : 'Passkeys are not supported in this browser.')
      return
    }
    const label = newPasskeyName.trim() || (fr ? 'Clé d\'accès' : 'Passkey')
    try {
      const res = await withReauth(async () => {
        const optRes = await api.post('/admin/passkeys/register/options', { name: label })
        const credential = await createPasskey(optRes.data.options)
        return api.post('/admin/passkeys/register/verify', {
          challenge_id: optRes.data.challenge_id,
          credential,
          name: label,
        })
      })
      if (res) {
        setNewPasskeyName('')
        notify(fr ? 'Clé d\'accès ajoutée.' : 'Passkey added.')
        loadSecurity()
      }
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        notify(fr ? 'Enregistrement annulé.' : 'Registration cancelled.')
      } else {
        notify(err.detail || err.message)
      }
    }
  }

  async function handleDeletePasskey(pk) {
    if (!confirm(fr ? `Supprimer la clé « ${pk.name} » ?` : `Delete passkey "${pk.name}"?`)) return
    try {
      const res = await withReauth(() => api.delete(`/admin/passkeys/${pk.id}`))
      if (res) {
        notify(fr ? 'Clé d\'accès supprimée.' : 'Passkey deleted.')
        loadSecurity()
      }
    } catch (err) {
      notify(err.detail || err.message)
    }
  }

  async function handleTogglePasskeyOnly() {
    const next = !authInfo?.passkey_only
    if (next && passkeys.length < 2) {
      notify(fr
        ? 'Enregistrez au moins 2 clés d\'accès avant de désactiver le mot de passe.'
        : 'Register at least 2 passkeys before disabling password login.')
      return
    }
    const promptMsg = next
      ? (fr ? 'Désactiver la connexion par mot de passe ? Des codes de récupération seront générés.' : 'Disable password login? Recovery codes will be generated.')
      : (fr ? 'Réactiver la connexion par mot de passe ?' : 'Re-enable password login?')
    if (!confirm(promptMsg)) return
    try {
      const res = await withReauth(() => api.put('/admin/passkey-only', { enabled: next }))
      if (res) {
        if (res.data.recovery_codes?.length) {
          setRecoveryCodes(res.data.recovery_codes)
        }
        notify(next
          ? (fr ? 'Mode clé d\'accès uniquement activé.' : 'Passkey-only mode enabled.')
          : (fr ? 'Connexion par mot de passe réactivée.' : 'Password login re-enabled.'))
        loadSecurity()
      }
    } catch (err) {
      notify(err.detail || err.message)
    }
  }

  async function handleRegenerateCodes() {
    if (!confirm(fr ? 'Remplacer tous les codes de récupération existants ?' : 'Replace all existing recovery codes?')) return
    try {
      const res = await withReauth(() => api.post('/admin/recovery-codes/regenerate', {}))
      if (res) {
        setRecoveryCodes(res.data.recovery_codes)
        notify(fr ? 'Nouveaux codes de récupération générés. Enregistrez-les maintenant.' : 'New recovery codes generated. Save them now.')
        loadSecurity()
      }
    } catch (err) {
      notify(err.detail || err.message)
    }
  }

  async function handleRevokeOthers() {
    try {
      const res = await withReauth(() => api.post('/admin/sessions/revoke-all', { include_current: false }))
      if (res) {
        notify(fr
          ? `${res.data.revoked} autre(s) session(s) révoquée(s).`
          : `${res.data.revoked} other session(s) revoked.`)
        loadSecurity()
      }
    } catch (err) {
      notify(err.detail || err.message)
    }
  }

  function copyRecoveryCodes() {
    if (!recoveryCodes) return
    navigator.clipboard?.writeText(recoveryCodes.join('\n')).catch(() => {})
    notify(fr ? 'Codes copiés dans le presse-papiers.' : 'Codes copied to clipboard.')
  }

  return (
    <div className="border border-gray-300 bg-white rounded">
      <div className="bg-gray-100 border-b border-gray-300 px-3 py-1.5 font-semibold text-xs text-gray-800">
        {fr ? 'Sécurité administrateur' : 'Admin Security'}
      </div>
      <div className="p-3 space-y-4 text-xs">
        {authInfo && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="border border-gray-200 rounded p-2">
              <div className="text-gray-500">{fr ? 'Clés d\'accès' : 'Passkeys'}</div>
              <div className="font-semibold text-sm">{authInfo.passkey_count}</div>
            </div>
            <div className="border border-gray-200 rounded p-2">
              <div className="text-gray-500">{fr ? 'Mode' : 'Mode'}</div>
              <div className="font-semibold text-sm">
                {authInfo.passkey_only
                  ? (fr ? 'Clé seulement' : 'Passkey only')
                  : (fr ? 'Mot de passe + clé' : 'Password + key')}
              </div>
            </div>
            <div className="border border-gray-200 rounded p-2">
              <div className="text-gray-500">{fr ? 'Codes récup.' : 'Recovery codes'}</div>
              <div className="font-semibold text-sm">{authInfo.recovery_codes_remaining}</div>
            </div>
            <div className="border border-gray-200 rounded p-2">
              <div className="text-gray-500">{fr ? 'Sessions actives' : 'Active sessions'}</div>
              <div className="font-semibold text-sm">{authInfo.active_sessions}</div>
            </div>
          </div>
        )}

        {/* Password change */}
        <div className="border-t border-gray-200 pt-3">
          <div className="font-medium text-gray-700 mb-1">
            {fr ? 'Changer le mot de passe administrateur' : 'Change Admin Password'}
          </div>
          <form onSubmit={handleChangePassword} className="flex flex-wrap gap-2 items-center">
            <input
              type="password"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              placeholder={fr ? 'Nouveau mot de passe (12+ car.)' : 'New password (12+ chars)'}
              autoComplete="new-password"
              className="border border-gray-300 px-2 py-1 rounded text-xs w-64"
              required
            />
            <button type="submit" className="px-3 py-1 bg-gray-700 text-white text-xs rounded hover:bg-gray-800">
              {fr ? 'Mettre à jour' : 'Update'}
            </button>
          </form>
        </div>

        {/* Passkeys */}
        <div className="border-t border-gray-200 pt-3">
          <div className="font-medium text-gray-700 mb-1">
            {fr ? 'Clés d\'accès (Passkeys / WebAuthn)' : 'Passkeys (WebAuthn)'}
          </div>
          {passkeys.length > 0 ? (
            <ul className="divide-y divide-gray-200 border border-gray-200 rounded mb-2">
              {passkeys.map(pk => (
                <li key={pk.id} className="flex items-center justify-between px-2.5 py-1.5">
                  <div>
                    <span className="font-medium">{pk.name}</span>
                    <span className="text-gray-400 ml-2">
                      {pk.last_used_at
                        ? `${fr ? 'Dernière utilisation' : 'Last used'}: ${pk.last_used_at.slice(0, 10)}`
                        : (fr ? 'Jamais utilisée' : 'Never used')}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeletePasskey(pk)}
                    className="text-red-600 hover:underline text-xs"
                  >
                    {fr ? 'Supprimer' : 'Delete'}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-gray-500 mb-2">
              {fr ? 'Aucune clé d\'accès enregistrée.' : 'No passkeys registered yet.'}
            </p>
          )}
          <form onSubmit={handleAddPasskey} className="flex flex-wrap gap-2 items-center">
            <input
              type="text"
              value={newPasskeyName}
              onChange={e => setNewPasskeyName(e.target.value)}
              placeholder={fr ? 'Nom (ex. MacBook Touch ID, YubiKey)' : 'Label (e.g. MacBook Touch ID, YubiKey)'}
              className="border border-gray-300 px-2 py-1 rounded text-xs w-64"
            />
            <button type="submit" className="px-3 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700">
              {fr ? 'Ajouter une clé d\'accès' : 'Add Passkey'}
            </button>
          </form>
        </div>

        {/* Passkey-only toggle & recovery codes */}
        <div className="border-t border-gray-200 pt-3 flex flex-wrap gap-2 items-center justify-between">
          <div className="space-y-0.5">
            <div className="font-medium text-gray-700">
              {fr ? 'Mode clé d\'accès uniquement' : 'Passkey-only mode'}
            </div>
            <div className="text-gray-500">
              {fr
                ? 'Désactive la connexion par mot de passe (requiert au moins 2 clés d\'accès).'
                : 'Disables password login (requires at least 2 passkeys).'}
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleTogglePasskeyOnly}
              className={`px-3 py-1 text-xs rounded border ${
                authInfo?.passkey_only
                  ? 'bg-green-700 text-white border-green-800 hover:bg-green-800'
                  : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
              }`}
            >
              {authInfo?.passkey_only
                ? (fr ? 'Activé (désactiver)' : 'Enabled (disable)')
                : (fr ? 'Activer' : 'Enable')}
            </button>
            <button
              type="button"
              onClick={handleRegenerateCodes}
              className="px-3 py-1 bg-white text-gray-700 border border-gray-300 text-xs rounded hover:bg-gray-50"
            >
              {fr ? 'Nouveaux codes de récupération' : 'Regenerate recovery codes'}
            </button>
            <button
              type="button"
              onClick={handleRevokeOthers}
              className="px-3 py-1 bg-white text-red-700 border border-red-300 text-xs rounded hover:bg-red-50"
            >
              {fr ? 'Révoquer autres sessions' : 'Revoke other sessions'}
            </button>
          </div>
        </div>

        {/* One-time recovery codes reveal */}
        {recoveryCodes && (
          <div className="border border-amber-400 bg-amber-50 rounded p-3 space-y-2">
            <div className="font-semibold text-amber-900">
              {fr
                ? 'Codes de récupération (affichés une seule fois)'
                : 'Recovery codes (shown once)'}
            </div>
            <p className="text-amber-800">
              {fr
                ? 'Conservez ces codes dans un gestionnaire de mots de passe. Chaque code ne fonctionne qu\'une fois.'
                : 'Save these codes in a password manager. Each code works only once.'}
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 font-mono text-xs bg-white border border-amber-300 rounded p-2">
              {recoveryCodes.map(code => (
                <div key={code} className="text-center py-0.5">{code}</div>
              ))}
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={copyRecoveryCodes} className="px-3 py-1 bg-amber-700 text-white rounded text-xs">
                {fr ? 'Copier' : 'Copy'}
              </button>
              <button type="button" onClick={() => setRecoveryCodes(null)} className="px-3 py-1 bg-white border border-gray-300 rounded text-xs">
                {fr ? 'J\'ai enregistré ces codes' : 'I saved these codes'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Re-auth modal */}
      {reauthOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white border border-gray-400 shadow-xl w-[360px] rounded overflow-hidden text-xs">
            <div className="bg-gray-800 text-white px-3 py-2 font-semibold">
              {fr ? 'Confirmer votre identité' : 'Confirm your identity'}
            </div>
            <div className="p-4 space-y-3">
              <p className="text-gray-600">
                {fr
                  ? 'Cette action sensible nécessite une vérification récente.'
                  : 'This sensitive action requires recent verification.'}
              </p>
              {webauthnSupported() && passkeys.length > 0 && (
                <button
                  type="button"
                  onClick={reauthWithPasskey}
                  className="w-full px-3 py-2 bg-blue-600 text-white rounded font-medium hover:bg-blue-700"
                >
                  {fr ? 'Vérifier avec une clé d\'accès' : 'Verify with passkey'}
                </button>
              )}
              <form onSubmit={submitReauth} className="space-y-2">
                {reauthMode === 'recovery' ? (
                  <input
                    type="text"
                    value={reauthRecovery}
                    onChange={e => setReauthRecovery(e.target.value)}
                    placeholder="XXXX-XXXX-XXXX"
                    className="border border-gray-300 p-2 rounded w-full font-mono uppercase"
                    required
                  />
                ) : (
                  <input
                    type="password"
                    value={reauthPassword}
                    onChange={e => setReauthPassword(e.target.value)}
                    placeholder={fr ? 'Mot de passe administrateur' : 'Admin password'}
                    className="border border-gray-300 p-2 rounded w-full"
                    required
                  />
                )}
                {reauthError && <p className="text-red-600">{reauthError}</p>}
                <div className="flex justify-between items-center pt-1">
                  {!authInfo?.passkey_only && (
                    <button
                      type="button"
                      onClick={() => setReauthMode(m => m === 'password' ? 'recovery' : 'password')}
                      className="text-blue-600 hover:underline"
                    >
                      {reauthMode === 'password'
                        ? (fr ? 'Code de récupération' : 'Recovery code')
                        : (fr ? 'Mot de passe' : 'Password')}
                    </button>
                  )}
                  <div className="flex gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => { setReauthOpen(false); setReauthAction(null) }}
                      className="px-3 py-1 border border-gray-300 rounded"
                    >
                      {fr ? 'Annuler' : 'Cancel'}
                    </button>
                    <button type="submit" className="px-3 py-1 bg-gray-800 text-white rounded">
                      {fr ? 'Confirmer' : 'Confirm'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
