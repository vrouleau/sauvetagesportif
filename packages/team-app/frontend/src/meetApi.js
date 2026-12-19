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
 * MeetAPI adapter for the team-app (HTTP → FastAPI backend).
 * Implements the same MeetAPI interface as the Electron IPC adapter.
 */
import api, { headers } from './api'
import { newSwimstylesDetail, confirmNewSwimstyles } from './newSwimstylesConfirm'

export const meetApiHttp = {
  async getSessions() {
    const r = await api.get('/sessions')
    return r.data || []
  },

  async createSession(name, number) {
    const r = await api.post('/sessions', { name, number })
    return { id: r.data.id }
  },

  async updateSession(sessionId, data) {
    await api.put(`/sessions/${sessionId}`, data)
  },

  async deleteSession(sessionId) {
    await api.delete(`/sessions/${sessionId}`)
  },

  async createEvent(sessionId, number, gender, distance, phase, styleName) {
    const r = await api.post('/events', {
      sessionId,
      number,
      gender,
      phase,
      // Don't pass distance/styleName — backend picks the best available swimstyle
    })
    return { id: r.data.id }
  },

  async createBreak(sessionId, number, name) {
    // Breaks are events with internalevent='T'
    const r = await api.post('/events', {
      sessionId,
      number,
      gender: 'X',
      phase: 'Finale directe',
      isBreak: true,
      breakName: name,
    })
    return { id: r.data.id }
  },

  async deleteEvent(eventId) {
    await api.delete(`/events/${eventId}`)
  },

  async updateEvent(eventId, data) {
    await api.put(`/events/${eventId}`, data)
  },

  async reorderEvents(updates) {
    await api.put('/events/reorder', { updates })
  },

  async renumberEvents(updates) {
    await api.put('/events/renumber', { updates })
  },

  async createAgeGroup(eventId, name, minAge, maxAge, gender) {
    const r = await api.post('/age-groups', { eventId, name, minAge, maxAge, gender })
    return { id: r.data.id }
  },

  async deleteAgeGroup(agegroupId) {
    await api.delete(`/age-groups/${agegroupId}`)
  },

  async updateAgeGroup(agegroupId, data) {
    await api.put(`/age-groups/${agegroupId}`, data)
  },

  async moveAgeGroup(agegroupId, targetEventId) {
    try {
      await api.put(`/age-groups/${agegroupId}/move`, { targetEventId })
    } catch (err) {
      if (err.detail) err.message = err.detail
      throw err
    }
  },

  async getAthletes() {
    const r = await api.get('/athletes', { headers: { 'X-Club-Pin': localStorage.getItem('pin') } })
    return (r.data || []).map(a => ({
      id: a.id,
      lastName: a.last_name || '',
      firstName: a.first_name || '',
      birthDate: a.birthdate || '',
      gender: a.gender === 'F' ? 'F' : 'M',
      nation: '',
      clubCode: '',
      clubName: a.club_name || '',
      entries: [],
    }))
  },
  async saveAthlete(athlete) {},

  async getMeetConfig() {
    try {
      const r = await api.get('/meet-config')
      return r.data || {}
    } catch {
      try {
        const r = await api.get('/meet-info')
        const info = r.data || {}
        return {
          NAME: info.meet_name || '',
          COURSE: info.course || 'LCM',  // LENEX name, like /meet-config
          MASTERS: info.masters ? 'T' : 'F',
        }
      } catch { return {} }
    }
  },

  async setMeetConfig(entries) {
    await api.put('/meet-config', entries)
  },

  // Registrations outside the athlete's own category, listed before the organizer
  // turns "allow up-categorization" off (#152). No warning if the call fails.
  async listOffCategoryEntries() {
    try {
      const r = await api.get('/off-category-entries')
      return r.data || []
    } catch {
      return []
    }
  },

  async getSwimStyles() {
    try {
      const r = await api.get('/swim-styles')
      return r.data || []
    } catch { return [] }
  },

  async generateHeats(eventId, sessionId) {
    return { heatsCreated: 0, entriesAssigned: 0 }
  },

  async importMeet() {
    return new Promise((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.lxf'
      input.onchange = async (e) => {
        const file = e.target.files?.[0]
        if (!file) { resolve({ ok: false }); return }
        const fd = new FormData()
        fd.append('file', file)
        try {
          const r = await api.post('/upload/meet', fd)
          window.dispatchEvent(new Event('meet-changed'))
          resolve({ ok: true, events: r.data.events_loaded })
        } catch (err) {
          const nsw = newSwimstylesDetail(err)
          const lang = localStorage.getItem('lang') || 'fr'
          if (nsw && confirmNewSwimstyles(nsw, lang)) {
            const fd2 = new FormData()
            fd2.append('file', file)
            try {
              const r2 = await api.post('/upload/meet?force=true', fd2)
              window.dispatchEvent(new Event('meet-changed'))
              resolve({ ok: true, events: r2.data.events_loaded })
            } catch (err2) {
              resolve({ ok: false, error: err2.detail?.message || err2.detail || err2.message || 'Error' })
            }
          } else {
            resolve({ ok: false, error: nsw?.message || err.detail?.message || err.detail || err.message || 'Error' })
          }
        }
      }
      input.oncancel = () => resolve({ ok: false })
      input.click()
    })
  },

  async exportMeet() {
    const res = await fetch('/api/export/meet-lxf', {
      headers: headers()
    })
    if (!res.ok) throw new Error(`Export failed: ${res.status}`)
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'meet.lxf'; a.click()
    URL.revokeObjectURL(url)
    return { ok: true }
  },

  async createMeet(meetType) {
    // In-place full flush of the current meet (same meetsid) — distinct from
    // the Admin page's "Open Meets" buttons, which create a brand-new meetsid
    // via /admin/new-meet.
    try {
      const r = await api.post('/meet/reset', { meet_type: meetType })
      window.dispatchEvent(new Event('meet-changed'))
      return { ok: true, meetType: r.data.meet_type }
    } catch (err) {
      return { ok: false, error: err.detail || err.message || 'Error' }
    }
  },
}