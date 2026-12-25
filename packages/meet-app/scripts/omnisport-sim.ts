// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

/**
 * Interactive Daktronics OmniSport 2000 UDP emulator CLI.
 *
 * Works against BOTH SauvetageMeet AND real Splash Meet Manager on the same PC!
 *
 * Usage (from packages/meet-app):
 *   # Against SauvetageMeet (default: listens on 127.0.0.1:5002, replies to 127.0.0.1:5001):
 *   npm run sim:omnisport
 *
 *   # Against real Splash Meet Manager on the same Windows PC:
 *   # (binds 127.0.0.2:5001 so Splash can keep 0.0.0.0:5001; enter 127.0.0.2 in Splash's IP field!)
 *   npm run sim:omnisport:splash
 *
 *   # Against SauvetageMeet or Splash over RS-232 / com0com virtual COM pair (9600, 8, Even, 2):
 *   npm run sim:omnisport -- --serial COM10
 *
 *   # Custom UDP flags (optional --lanes 6|8|10 fixes physical console lane count):
 *   npm run sim:omnisport -- --host 127.0.0.2 --port 5001 --reply-host 127.0.0.1 --reply-port 5001 --lanes 8 --verbose
 */

import readline from 'node:readline'
import { OmnisportSimulator } from '../src/main/omnisportSim.ts'

const args = process.argv.slice(2)
const hasFlag = (flag: string) => args.includes(flag)
const strArg = (flag: string, fallback: string) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const numArg = (flag: string, fallback: number) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? parseInt(args[i + 1], 10) : fallback
}
const optNumArg = (flag: string): number | undefined => {
  const i = args.indexOf(flag)
  if (i < 0 || !args[i + 1]) return undefined
  const n = parseInt(args[i + 1], 10)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

const splashMode = hasFlag('--splash')
const serialPath = strArg('--serial', '')
const listenHost = strArg('--host', splashMode ? '127.0.0.2' : '127.0.0.1')
const listenPort = numArg('--port', splashMode ? 5001 : 5002)
const replyHost = strArg('--reply-host', '127.0.0.1')
const replyPort = numArg('--reply-port', 5001)
const laneCount = optNumArg('--lanes')
const verbose = hasFlag('--verbose') || splashMode || Boolean(serialPath)

const sim = new OmnisportSimulator({
  serialPath: serialPath || undefined,
  listenHost,
  listenPort,
  replyHost,
  replyPort,
  laneCount,
  verbose,
  onLog: (msg) => console.log(msg),
})

const HELP =
  'Commands: heat <ev> <ht> [FIN|PRE|SEM|TIM] | race <ev> <ht> [FIN|PRE|SEM|TIM] [dqLane] | events | lanes <N|auto> | ping | status | quit'

const ROUND_TOKENS = new Set(['FIN', 'PRE', 'SEM', 'TIM'])

function roundSubFromArg(round?: string): string | undefined {
  if (!round) return undefined
  switch (round.toUpperCase()) {
    case 'FIN': return 'F'
    case 'SEM': return 'S'
    default:    return ' '
  }
}

async function main() {
  const { port } = await sim.start()
  const laneInfo = laneCount ? ` (${laneCount} physical lanes)` : ' (auto 8..10 lanes)'
  if (serialPath) {
    console.log(`OmniSport 2000 Emulator listening on SERIAL ${serialPath} (9600, 8, Even, 2)${laneInfo}`)
    console.log('Connect SauvetageMeet (DAKTRONICS -> COM) or Splash (SERIAL) to the paired COM port.')
  } else {
    console.log(`OmniSport 2000 Emulator listening on UDP ${listenHost}:${port} (replies -> ${replyHost}:${replyPort})${laneInfo}`)
    if (splashMode) {
      console.log('SPLASH MODE: In Splash Meet Manager -> Timing -> Daktronics OmniSport 2000 -> CUSTOM -> IP = ' + listenHost)
    } else {
      console.log(`In SauvetageMeet: choose DAKTRONICS -> UDP, enter ${listenHost}:${port}, click Connect.`)
    }
  }
  console.log(HELP)

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'os2000> ' })
  rl.prompt()
  rl.on('line', async (line) => {
    const parts = line.trim().split(/\s+/)
    const cmd = (parts[0] ?? '').toLowerCase()
    if (cmd === 'quit' || cmd === 'exit') {
      sim.stop()
      rl.close()
      return
    }
    if (cmd === 'status') {
      console.log(sim.getStats())
    } else if (cmd === 'events' || cmd === 'list') {
      const sched = sim.getSchedule()
      const sls = sim.getStartLists()
      console.log(`Uploaded schedule (${sched.length} event(s)):`)
      for (const ev of sched) {
        console.log(`  Event ${ev.eventNumber} [${ev.round}] ${ev.distance}m${ev.isRelay ? ' (relay)' : ''}`)
      }
      console.log(`Received start lists (${sls.length} heat(s)):`)
      for (const sl of sls) {
        const lanes = sl.occupiedSlots.map((s) =>
          s.printedLane != null && s.printedLane !== s.consoleSlot
            ? `slot ${s.consoleSlot}(L${s.printedLane}): ${s.name}`
            : `L${s.consoleSlot}: ${s.name}`,
        )
        console.log(`  ${JSON.stringify(sl.eventKey7)} "${sl.title}" (${sl.distance}m) -> ${lanes.join(', ') || 'empty'}`)
      }
    } else if (cmd === 'lanes' && parts[1]) {
      if (parts[1].toLowerCase() === 'auto') {
        sim.setLaneCount(undefined)
        console.log('Console lane count set to auto (8..10)')
      } else {
        const n = parseInt(parts[1], 10)
        if (Number.isFinite(n) && n > 0 && n <= 10) {
          sim.setLaneCount(n)
          console.log(`Console lane count set to ${n}`)
        } else {
          console.log('Usage: lanes <1..10 | auto>')
        }
      }
    } else if (cmd === 'ping') {
      sim.sendPing()
    } else if (cmd === 'heat' && parts.length >= 3) {
      const ev = parseInt(parts[1], 10)
      const ht = parseInt(parts[2], 10)
      const round = parts[3] ? parts[3].toUpperCase() : undefined
      sim.sendHeatSelect(ev, ht, true, roundSubFromArg(round))
    } else if (cmd === 'race' && parts.length >= 3) {
      const ev = parseInt(parts[1], 10)
      const ht = parseInt(parts[2], 10)
      let round: string | undefined
      let dqLane: number | undefined
      if (parts[3]) {
        if (ROUND_TOKENS.has(parts[3].toUpperCase())) {
          round = parts[3].toUpperCase()
          if (parts[4]) dqLane = parseInt(parts[4], 10)
        } else {
          const parsedDq = parseInt(parts[3], 10)
          if (Number.isFinite(parsedDq)) dqLane = parsedDq
        }
      }
      const data = await sim.runRace(ev, ht, { round, dqLane })
      const slots = Object.keys(data.lanes).map(Number).sort((a, b) => a - b)
      console.log(
        `Generated results for ${JSON.stringify(data.eventKey)} (${slots.length}/${data.laneCount ?? 8} occupied console slot(s): [${slots.join(', ')}])`,
      )
    } else if (cmd) {
      console.log(HELP)
    }
    rl.prompt()
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
