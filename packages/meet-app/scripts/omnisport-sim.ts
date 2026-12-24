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
 *   # Custom UDP flags:
 *   npm run sim:omnisport -- --host 127.0.0.2 --port 5001 --reply-host 127.0.0.1 --reply-port 5001 --verbose
 */

import readline from 'node:readline'
import { OmnisportSimulator } from '../src/main/omnisportSim.ts'
import { buildEventKey } from '../src/main/omnisport.ts'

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

const splashMode = hasFlag('--splash')
const serialPath = strArg('--serial', '')
const listenHost = strArg('--host', splashMode ? '127.0.0.2' : '127.0.0.1')
const listenPort = numArg('--port', splashMode ? 5001 : 5002)
const replyHost = strArg('--reply-host', '127.0.0.1')
const replyPort = numArg('--reply-port', 5001)
const verbose = hasFlag('--verbose') || splashMode || Boolean(serialPath)

const sim = new OmnisportSimulator({
  serialPath: serialPath || undefined,
  listenHost,
  listenPort,
  replyHost,
  replyPort,
  verbose,
  onLog: (msg) => console.log(msg),
})

async function main() {
  const { port } = await sim.start()
  if (serialPath) {
    console.log(`OmniSport 2000 Emulator listening on SERIAL ${serialPath} (9600, 8, Even, 2)`)
    console.log('Connect SauvetageMeet (DAKTRONICS -> COM) or Splash (SERIAL) to the paired COM port.')
  } else {
    console.log(`OmniSport 2000 Emulator listening on UDP ${listenHost}:${port} (replies -> ${replyHost}:${replyPort})`)
    if (splashMode) {
      console.log('SPLASH MODE: In Splash Meet Manager -> Timing -> Daktronics OmniSport 2000 -> CUSTOM -> IP = ' + listenHost)
    } else {
      console.log(`In SauvetageMeet: choose DAKTRONICS -> UDP, enter ${listenHost}:${port}, click Connect.`)
    }
  }
  console.log('Commands: heat <ev> <ht> [FIN|PRE|TIM] | race <ev> <ht> [FIN|PRE|TIM] [dqLane] | ping | status | quit')

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'os2000> ' })
  rl.prompt()
  rl.on('line', (line) => {
    const parts = line.trim().split(/\s+/)
    const cmd = (parts[0] ?? '').toLowerCase()
    if (cmd === 'quit' || cmd === 'exit') {
      sim.stop()
      rl.close()
      return
    }
    if (cmd === 'status') {
      console.log(sim.getStats())
    } else if (cmd === 'ping') {
      sim.sendPing()
    } else if (cmd === 'heat' && parts.length >= 3) {
      const ev = parseInt(parts[1], 10)
      const ht = parseInt(parts[2], 10)
      const round = (parts[3] ?? 'FIN').toUpperCase()
      const roundSub = round === 'FIN' ? 'F' : ' '
      sim.sendHeatSelect(ev, ht, true, roundSub)
    } else if (cmd === 'race' && parts.length >= 3) {
      const ev = parseInt(parts[1], 10)
      const ht = parseInt(parts[2], 10)
      const round = (parts[3] ?? 'FIN').toUpperCase()
      const dqLane = parts[4] ? parseInt(parts[4], 10) : undefined
      const key = buildEventKey(ev, round, ht)
      const data = sim.generateHeatResults(key, [1, 2, 3, 4, 5, 6, 7, 8], { withSplits: true, dqLane })
      console.log(`Generated results for ${JSON.stringify(key)}:`, Object.keys(data.lanes).length, 'lanes')
    } else if (cmd) {
      console.log('Commands: heat <ev> <ht> [FIN|PRE|TIM] | race <ev> <ht> [FIN|PRE|TIM] [dqLane] | ping | status | quit')
    }
    rl.prompt()
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
