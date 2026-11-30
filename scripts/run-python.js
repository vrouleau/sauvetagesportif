#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// Runs a Python script with whichever interpreter is installed (python3, python,
// or the Windows launcher `py -3`), forwarding the remaining arguments. Lets npm
// scripts call the repo's Python tools on Windows, WSL and macOS alike.
//
//   node scripts/run-python.js scripts/generate_team_backup.py --clubs 8 ...

const { spawnSync } = require('child_process')

const [script, ...args] = process.argv.slice(2)
if (!script) {
  console.error('usage: node scripts/run-python.js <script.py> [args...]')
  process.exit(2)
}

const candidates = [['python3'], ['python'], ['py', '-3']]
for (const [cmd, ...pre] of candidates) {
  const probe = spawnSync(cmd, [...pre, '--version'], { stdio: 'ignore' })
  if (probe.error || probe.status !== 0) continue
  const run = spawnSync(cmd, [...pre, script, ...args], { stdio: 'inherit' })
  process.exit(run.status ?? 1)
}
console.error('No Python 3 interpreter found (tried python3, python, py -3).')
process.exit(1)
