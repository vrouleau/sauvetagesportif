// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOURS } from './tourSteps.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const frontendSrcDir = path.resolve(__dirname, '..')
const sharedUiSrcDir = path.resolve(__dirname, '../../../../shared-ui/src')

function collectSourceFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full))
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      results.push(full)
    }
  }
  return results
}

const allSource = [
  ...collectSourceFiles(frontendSrcDir),
  ...collectSourceFiles(sharedUiSrcDir),
]
  .map(f => fs.readFileSync(f, 'utf8'))
  .join('\n')

describe('Guided tour step definitions', () => {
  for (const [tourName, steps] of Object.entries(TOURS)) {
    it(`${tourName} tour has unique ids and FR/EN text on every step`, () => {
      const seen = new Set()
      for (const step of steps) {
        expect(step.id, 'step.id required').toBeTruthy()
        expect(seen.has(step.id), `duplicate step id: ${step.id}`).toBe(false)
        seen.add(step.id)

        expect(step.title?.fr, `${step.id} missing title.fr`).toBeTruthy()
        expect(step.title?.en, `${step.id} missing title.en`).toBeTruthy()
        expect(step.body?.fr, `${step.id} missing body.fr`).toBeTruthy()
        expect(step.body?.en, `${step.id} missing body.en`).toBeTruthy()

        if (step.titleBeach) {
          expect(step.titleBeach.fr, `${step.id} missing titleBeach.fr`).toBeTruthy()
          expect(step.titleBeach.en, `${step.id} missing titleBeach.en`).toBeTruthy()
        }
        if (step.bodyBeach) {
          expect(step.bodyBeach.fr, `${step.id} missing bodyBeach.fr`).toBeTruthy()
          expect(step.bodyBeach.en, `${step.id} missing bodyBeach.en`).toBeTruthy()
        }
        if (step.tip) {
          expect(step.tip.fr, `${step.id} missing tip.fr`).toBeTruthy()
          expect(step.tip.en, `${step.id} missing tip.en`).toBeTruthy()
        }
        if (step.missingNote) {
          expect(step.missingNote.fr, `${step.id} missing missingNote.fr`).toBeTruthy()
          expect(step.missingNote.en, `${step.id} missing missingNote.en`).toBeTruthy()
        }
      }
    })

    it(`${tourName} tour selectors all exist in frontend/shared-ui source`, () => {
      for (const step of steps) {
        if (!step.selector) continue
        const match = /^\[data-tour="([^"]+)"\]$/.exec(step.selector)
        expect(match, `${step.id} uses unexpected selector format: ${step.selector}`).toBeTruthy()
        const tourId = match[1]
        // Static attributes (data-tour="foo") or tourId config values (tourId: 'foo' / tourId="foo")
        const found =
          allSource.includes(`data-tour="${tourId}"`) ||
          allSource.includes(`tourId: '${tourId}'`) ||
          allSource.includes(`tourId="${tourId}"`)
        expect(found, `${step.id} selector target "${tourId}" not found in source`).toBe(true)
      }
    })
  }
})
