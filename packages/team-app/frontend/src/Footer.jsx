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

import { useState, useEffect, useRef } from 'react'
import { useLang } from './i18n'

export default function Footer({ showUsage = false, onStartTour, canPreviewCoachTour = false }) {
  const { t, lang } = useLang()
  const email = window.__SUPPORT_EMAIL__ || ''
  const [showTourMenu, setShowTourMenu] = useState(false)
  const tourMenuRef = useRef(null)

  useEffect(() => {
    if (!showTourMenu) return
    function onDocClick(e) {
      if (tourMenuRef.current && !tourMenuRef.current.contains(e.target)) {
        setShowTourMenu(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [showTourMenu])

  return (
    <footer data-tour="footer" className="text-center text-sm text-gray-500 py-4 px-4 border-t mt-8">
      <a href="/results" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">
        {t.results_link}
      </a>
      {email && (
        <span>
          <span className="mx-2">·</span>
          <a href={`mailto:${email}`} className="text-blue-500 hover:underline">
            {t.footer_get_help}
          </a>
        </span>
      )}
      {showUsage && (
        <span>
          <span className="mx-2">·</span>
          <a href="/usage" target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">
            {t.footer_usage}
          </a>
        </span>
      )}
      {onStartTour && (
        <span className="relative inline-block" ref={tourMenuRef}>
          <span className="mx-2">·</span>
          <button
            type="button"
            onClick={() => canPreviewCoachTour ? setShowTourMenu(v => !v) : onStartTour('coach')}
            className="text-blue-500 hover:underline cursor-pointer"
          >
            {lang === 'fr' ? 'Visite guidée' : 'Guided tour'}
          </button>
          {canPreviewCoachTour && showTourMenu && (
            <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-48 bg-white text-gray-800 rounded-md shadow-lg border border-gray-200 py-1 z-50 text-left">
              <button
                type="button"
                onClick={() => { setShowTourMenu(false); onStartTour('organizer') }}
                className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-50 hover:text-blue-700"
              >
                {lang === 'fr' ? 'Guide organisateur' : 'Organizer Tour'}
              </button>
              <button
                type="button"
                onClick={() => { setShowTourMenu(false); onStartTour('coach') }}
                className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-50 hover:text-blue-700"
              >
                {lang === 'fr' ? 'Guide entraîneur (aperçu)' : 'Coach Tour (preview)'}
              </button>
            </div>
          )}
        </span>
      )}
    </footer>
  )
}