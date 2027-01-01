// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useNavigate, useLocation } from 'react-router'
import { useLang } from '../i18n'
import { TOURS } from '../tours/tourSteps'

const PAD = 6
const CARD_WIDTH = 360
const GAP = 14

function computeCardPosition(rect, preferredPlacement, measuredHeight) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const estHeight = measuredHeight || 230

  if (!rect || preferredPlacement === 'center') {
    return {
      top: Math.max(24, (vh - estHeight) / 2),
      left: Math.max(16, (vw - Math.min(CARD_WIDTH, vw - 32)) / 2),
      width: Math.min(CARD_WIDTH, vw - 32),
      centered: true,
    }
  }

  const width = Math.min(CARD_WIDTH, vw - 32)
  let top = 0
  let left = rect.left + rect.width / 2 - width / 2

  const spaceBottom = vh - (rect.bottom + PAD)
  const spaceTop = rect.top - PAD

  let placement = preferredPlacement || 'bottom'
  if (placement === 'bottom' && spaceBottom < estHeight && spaceTop > spaceBottom) {
    placement = 'top'
  } else if (placement === 'top' && spaceTop < estHeight && spaceBottom > spaceTop) {
    placement = 'bottom'
  }

  if (placement === 'bottom') {
    top = rect.bottom + PAD + GAP
  } else if (placement === 'top') {
    top = rect.top - PAD - GAP - estHeight
  } else if (placement === 'right') {
    left = rect.right + PAD + GAP
    top = rect.top + rect.height / 2 - estHeight / 2
  } else if (placement === 'left') {
    left = rect.left - PAD - GAP - width
    top = rect.top + rect.height / 2 - estHeight / 2
  }

  // Clamp inside viewport
  left = Math.max(16, Math.min(left, vw - width - 16))
  top = Math.max(16, Math.min(top, vh - estHeight - 16))

  return { top, left, width, centered: false }
}

/**
 * Interactive guided tour overlay (zero external dependencies).
 * Highlights target DOM elements with an SVG cutout mask, auto-navigates
 * between routes, and supports FR/EN live switching + keyboard navigation.
 */
export default function GuidedTour({ tourKey, meetType = 'POOL', onClose, onComplete }) {
  const { lang } = useLang()
  const navigate = useNavigate()
  const location = useLocation()
  const steps = tourKey ? (TOURS[tourKey] || []) : []
  const isBeach = (meetType || 'POOL').toUpperCase() === 'BEACH'

  const [stepIndex, setStepIndex] = useState(0)
  const [targetRect, setTargetRect] = useState(null)
  const [cardHeight, setCardHeight] = useState(230)
  const cardRef = useRef(null)

  const step = steps[stepIndex]

  // Reset to step 0 when opening a new tour
  useEffect(() => {
    setStepIndex(0)
  }, [tourKey])

  // Navigate to step's route if specified
  useEffect(() => {
    if (!step || !step.route) return
    if (location.pathname !== step.route) {
      navigate(step.route)
    }
  }, [step, location.pathname, navigate])

  // Optional step actions (e.g. expand the club tree and select a sample athlete
  // so coaches see real profile fields, category dropdown, and event checkboxes)
  useEffect(() => {
    if (!step || !step.action) return
    let cancelled = false
    const timers = []

    function expandClub() {
      const clubRow = document.querySelector('[data-tour="ind-club-row"]')
      if (clubRow && clubRow.getAttribute('data-expanded') !== 'true') {
        clubRow.click()
      }
    }

    function selectFirstAthlete() {
      const alreadySelected = document.querySelector('[data-tour="ind-athlete-row"][data-selected="true"]')
      if (alreadySelected) return
      const firstAthlete = document.querySelector('[data-tour="ind-athlete-row"]')
      if (firstAthlete) firstAthlete.click()
    }

    if (step.action === 'expand-club') {
      timers.push(setTimeout(() => { if (!cancelled) expandClub() }, 120))
    } else if (step.action === 'expand-club-select-athlete') {
      timers.push(setTimeout(() => { if (!cancelled) expandClub() }, 120))
      timers.push(setTimeout(() => { if (!cancelled) selectFirstAthlete() }, 260))
    } else if (step.action === 'select-competition-root') {
      timers.push(setTimeout(() => {
        if (cancelled) return
        const root = document.querySelector('[data-tour="events-comp-root"]')
        if (root) root.click()
      }, 120))
    } else if (step.action === 'serc-setup') {
      timers.push(setTimeout(() => {
        if (cancelled) return
        const el = document.querySelector('[data-tour="serc-nav-setup"]')
        if (el) el.click()
      }, 120))
    } else if (step.action === 'serc-scoring') {
      timers.push(setTimeout(() => {
        if (cancelled) return
        const el = document.querySelector('[data-tour="serc-nav-scoring"]')
        if (el) el.click()
      }, 120))
    } else if (step.action === 'serc-results') {
      timers.push(setTimeout(() => {
        if (cancelled) return
        const el = document.querySelector('[data-tour="serc-nav-results"]')
        if (el) el.click()
      }, 120))
    }

    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
    }
  }, [step, location.pathname])

  const measureTarget = useCallback(() => {
    if (!step || !step.selector) {
      setTargetRect(null)
      return
    }
    const el = document.querySelector(step.selector)
    if (!el) {
      setTargetRect(null)
      return
    }
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) {
      setTargetRect(null)
      return
    }
    setTargetRect({
      top: r.top,
      left: r.left,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    })
  }, [step])

  // Measure immediately, after route transition/actions settle, and on resize/scroll
  useLayoutEffect(() => {
    if (!step) return
    measureTarget()
    const t1 = setTimeout(measureTarget, 80)
    const t2 = setTimeout(measureTarget, 260)
    const t3 = setTimeout(measureTarget, 480)
    const t4 = setTimeout(measureTarget, 800)
    window.addEventListener('resize', measureTarget)
    window.addEventListener('scroll', measureTarget, true)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
      clearTimeout(t3)
      clearTimeout(t4)
      window.removeEventListener('resize', measureTarget)
      window.removeEventListener('scroll', measureTarget, true)
    }
  }, [step, location.pathname, measureTarget])

  const finish = useCallback(() => {
    if (onComplete) onComplete(tourKey)
    if (onClose) onClose()
  }, [onComplete, onClose, tourKey])

  const goNext = useCallback(() => {
    if (stepIndex < steps.length - 1) setStepIndex(i => i + 1)
    else finish()
  }, [stepIndex, steps.length, finish])

  const goPrev = useCallback(() => {
    if (stepIndex > 0) setStepIndex(i => i - 1)
  }, [stepIndex])

  // Keyboard shortcuts: Escape, ArrowLeft, ArrowRight
  useEffect(() => {
    if (!tourKey) return
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (onClose) onClose()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        goNext()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goPrev()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tourKey, goNext, goPrev, onClose])

  // Measure the real rendered popover height so long paragraphs never clip near the bottom
  useLayoutEffect(() => {
    if (!step || !cardRef.current) return
    const h = cardRef.current.offsetHeight
    if (h > 0 && Math.abs(h - cardHeight) > 2) {
      setCardHeight(h)
    }
  }, [step, lang, isBeach, targetRect, cardHeight])

  if (!tourKey || !step) return null

  const titleObj = (isBeach && step.titleBeach) ? step.titleBeach : step.title
  const bodyObj = (isBeach && step.bodyBeach) ? step.bodyBeach : step.body
  const tipObj = (isBeach && step.tipBeach) ? step.tipBeach : step.tip
  const isTargetMissing = !!(step.selector && !targetRect)
  const cardPos = computeCardPosition(targetRect, step.placement, cardHeight)
  const isFirst = stepIndex === 0
  const isLast = stepIndex === steps.length - 1
  const roleLabel = tourKey === 'organizer'
    ? (lang === 'fr' ? 'Guide organisateur' : 'Organizer Tour')
    : (lang === 'fr' ? 'Guide entraîneur' : 'Coach Tour')

  const holeX = targetRect ? Math.max(0, targetRect.left - PAD) : 0
  const holeY = targetRect ? Math.max(0, targetRect.top - PAD) : 0
  const holeW = targetRect ? targetRect.width + PAD * 2 : 0
  const holeH = targetRect ? targetRect.height + PAD * 2 : 0

  return (
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label={titleObj[lang] || titleObj.en}
    >
      {/* Dimmed backdrop with SVG spotlight cutout */}
      <svg className="fixed inset-0 w-full h-full pointer-events-auto" onClick={onClose}>
        <defs>
          <mask id="guided-tour-spotlight-mask">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {targetRect && !cardPos.centered && (
              <rect
                x={holeX}
                y={holeY}
                width={holeW}
                height={holeH}
                rx="6"
                ry="6"
                fill="black"
                style={{ transition: 'all 220ms ease-out' }}
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill="rgba(17, 24, 39, 0.58)"
          mask="url(#guided-tour-spotlight-mask)"
        />
      </svg>

      {/* Highlight ring around target element */}
      {targetRect && !cardPos.centered && (
        <div
          className="fixed pointer-events-none rounded-md border-2 border-blue-400 shadow-[0_0_0_4px_rgba(59,130,246,0.28)]"
          style={{
            top: holeY,
            left: holeX,
            width: holeW,
            height: holeH,
            transition: 'all 220ms ease-out',
          }}
        />
      )}

      {/* Popover card */}
      <div
        ref={cardRef}
        className="fixed bg-white rounded-lg shadow-2xl border border-gray-200 p-4 text-gray-800 pointer-events-auto"
        style={{
          top: cardPos.top,
          left: cardPos.left,
          width: cardPos.width,
          transition: 'top 220ms ease-out, left 220ms ease-out',
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-blue-50 text-blue-700 border border-blue-200">
            {roleLabel} · {stepIndex + 1}/{steps.length}
          </span>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 text-sm leading-none px-1"
            title={lang === 'fr' ? 'Fermer (Échap)' : 'Close (Esc)'}
            aria-label={lang === 'fr' ? 'Fermer' : 'Close'}
          >
            ✕
          </button>
        </div>

        {/* Title & Body */}
        <h3 className="text-sm font-semibold text-gray-900 mb-1.5">
          {titleObj[lang] || titleObj.en}
        </h3>
        <p className="text-xs leading-relaxed text-gray-600">
          {bodyObj[lang] || bodyObj.en}
        </p>

        {/* Note when a target element isn't rendered yet (e.g. no relay team created) */}
        {isTargetMissing && step.missingNote && (
          <div className="mt-2.5 px-2.5 py-1.5 rounded bg-blue-50 border border-blue-200 text-[11px] text-blue-800 leading-snug">
            {step.missingNote[lang] || step.missingNote.en}
          </div>
        )}

        {/* Optional tip */}
        {tipObj && (
          <div className="mt-2.5 px-2.5 py-1.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-800 leading-snug">
            {tipObj[lang] || tipObj.en}
          </div>
        )}

        {/* Progress dots */}
        <div className="flex items-center justify-center gap-1.5 mt-3.5 mb-2">
          {steps.map((s, i) => (
            <button
              key={s.id}
              onClick={() => setStepIndex(i)}
              className={`h-1.5 rounded-full transition-all ${
                i === stepIndex
                  ? 'w-4 bg-blue-600'
                  : i < stepIndex
                    ? 'w-1.5 bg-blue-300 hover:bg-blue-400'
                    : 'w-1.5 bg-gray-200 hover:bg-gray-300'
              }`}
              aria-label={`${i + 1} / ${steps.length}`}
            />
          ))}
        </div>

        {/* Footer buttons */}
        <div className="flex items-center justify-between pt-2 border-t border-gray-100">
          <button
            onClick={onClose}
            className="text-xs text-gray-500 hover:text-gray-700"
          >
            {lang === 'fr' ? 'Passer' : 'Skip'}
          </button>
          <div className="flex items-center gap-2">
            {!isFirst && (
              <button
                onClick={goPrev}
                className="px-2.5 py-1 text-xs rounded border border-gray-300 text-gray-700 hover:bg-gray-50"
              >
                {lang === 'fr' ? '← Précédent' : '← Back'}
              </button>
            )}
            <button
              onClick={goNext}
              className="px-3 py-1 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700"
            >
              {isLast
                ? (lang === 'fr' ? 'Terminer' : 'Finish')
                : (lang === 'fr' ? 'Suivant →' : 'Next →')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
