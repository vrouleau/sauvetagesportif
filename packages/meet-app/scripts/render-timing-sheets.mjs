// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// Renders timing-sheet strips (JSON) to a PDF with the app's own sheet layout
// (src/main/timingSheets.ts), so the layout lives in one place. Strips may carry
// simulated hand-written content (`handwriting`). Used by
// `npm run gen:results -- --sheets-pdf FILE.pdf`; works without Electron by printing
// the HTML with a headless Edge/Chrome (set BROWSER=<path> to choose one).
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/render-timing-sheets.mjs strips.json out.pdf [--keep-html]
//   (the flag silences Node's notice that src/main/*.ts has no "type" in package.json; adding "type": "module"
//   there would break the Electron (CommonJS) build)

import { register } from 'node:module'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// src/main imports its siblings without an extension (bundler style); Node needs ".ts".
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context) } catch (e) {
      if (specifier.startsWith('.') && !specifier.split('/').pop().includes('.')) return next(specifier + '.ts', context)
      throw e
    }
  }`))

const [jsonPath, pdfPath, ...flags] = process.argv.slice(2)
if (!jsonPath || !pdfPath) {
  console.error('usage: node scripts/render-timing-sheets.mjs strips.json out.pdf [--keep-html]')
  process.exit(2)
}

const { generateTimingSheetsHtml } = await import('../src/main/timingSheets.ts')
const { strips } = JSON.parse(readFileSync(jsonPath, 'utf8'))
const pages = []
for (let i = 0; i < strips.length; i += 3) pages.push({ strips: strips.slice(i, i + 3) })
const html = generateTimingSheetsHtml(pages)

const candidates = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean)
const browser = candidates.find((c) => existsSync(c))
if (!browser) {
  console.error('No Edge/Chrome found; set BROWSER=<path to msedge/chrome>.')
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'timing-sheets-'))
const htmlPath = join(dir, 'sheets.html')
writeFileSync(htmlPath, html, 'utf8')
const out = resolve(pdfPath)
const run = spawnSync(browser, [
  '--headless=new', '--disable-gpu', '--no-pdf-header-footer',
  `--user-data-dir=${join(dir, 'profile')}`, `--print-to-pdf=${out}`, pathToFileURL(htmlPath).href,
], { stdio: 'ignore' })
if (flags.includes('--keep-html')) writeFileSync(out.replace(/\.pdf$/i, '') + '.html', html, 'utf8')
rmSync(dir, { recursive: true, force: true })
if (run.status !== 0 || !existsSync(out)) {
  console.error(`${browser} failed to print the PDF (exit ${run.status}).`)
  process.exit(1)
}
console.log(`${pages.length} page(s), ${strips.length} strip(s) -> ${out}`)
