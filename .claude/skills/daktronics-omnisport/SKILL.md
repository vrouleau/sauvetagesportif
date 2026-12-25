---
name: daktronics-omnisport
description: Testing, debugging, and extending meet-app's Daktronics OmniSport 2000 ("SKORLED SWC - V1") integration (src/main/omnisport.ts, src/main/omnisportSim.ts, scripts/omnisport-sim-ui.ts, scripts/omnisport-sim.ts, HeatsPage.tsx) — RS-232 Serial (9600, 8, Even, 2) and UDP (port 5001), Tibbo VSP COM-to-UDP testing, Splash loopback mode (--splash), pool length split expectations, and known serial/framing traps. Use when touching omnisport.ts, omnisportSim*, the Daktronics toolbar in HeatsPage.tsx, or testing against an OmniSport 2000 / Splash.
---

# Daktronics OmniSport 2000 — test & debug

Full wire protocol spec (framing, checksums, lookup tables, all commands `004`/`100..184`/`200..209`/`900..902`) and user setup: **`docs/DAKTRONICS_OMNISPORT_2000_PROTOCOL.md`**.

Verified end-to-end against real Splash Meet Manager 11 (UDP + Tibbo VSP `COM4` → UDP) and SauvetageMeet. Not yet verified on physical OmniSport 2000 hardware.

## How the link works (one paragraph)

Both **RS-232 Serial** (`9600, 8, Even, 2`, DTR/RTS asserted, baud-paced writes) and **UDP** (port `5001`) carry identical `0x16 (SYN)` … `0x17 (ETB)` Windows-1252 frames (`OmnisportStreamFramer` reassembles split serial chunks and 256-byte Tibbo UDP datagrams). On connect, `OmnisportBridge` probes with `cmd=200` → `100`, then fetches console meet files (`207` → `170`). **`↑ Prog.`** uploads **only the active/selected session** (`cmd=206` in batches of 50 events, waiting for `900 "00"` ACK). **`→ Daktronics`** (and inbound `171` status `'1'`) sends a 10-slot heat start list (`cmd=004`). **`← Daktronics`** runs a 3-stage sequential pull: `202` → `101..166` (primary/splits/DQ) → `204` → `167..169` (backup buttons B1–B3) → `209` → `181..184` (reaction times), emitting `{ heatId, results }` to `HeatsPage.tsx`.

## Where things live

| What | Where |
|---|---|
| Protocol codec, `OmnisportStreamFramer`, `OmnisportBridge`, `listSerialPorts` | `packages/meet-app/src/main/omnisport.ts` |
| Emulator engine (UDP, `25m`/`50m` pool, `6`/`8`/`10`/auto lanes) | `packages/meet-app/src/main/omnisportSim.ts` |
| Web Console UI (`http://localhost:5005`, LCD + keypad + schedule + log) | `packages/meet-app/scripts/omnisport-sim-ui.ts` (`npm run sim:omnisport:ui`) |
| Interactive CLI emulator | `packages/meet-app/scripts/omnisport-sim.ts` (`npm run sim:omnisport` / `sim:omnisport:splash`) |
| IPC handlers & preload bridge | `packages/meet-app/src/main/index.ts` (`omnisport:*`), `src/preload/index.ts` |
| Toolbar UI (`QUANTUM` / `DAKTRONICS`, `COM` / `UDP`, meet files, `↑ Prog.`) | `packages/meet-app/src/renderer/src/pages/HeatsPage.tsx` |
| Unit + live UDP bridge↔simulator tests | `packages/meet-app/tests/omnisport.test.ts` |

## Testing without hardware

From `packages/meet-app/`:

1. **SauvetageMeet over UDP (fastest):**
   - Run `npm run sim:omnisport:ui` (listens `127.0.0.1:5002` → replies `127.0.0.1:5001`), open `http://localhost:5005`.
   - In SauvetageMeet (**Séries / Chronométrage**): **`DAKTRONICS` → `UDP` → `127.0.0.1:5002` → Connect**.
2. **Real Splash Meet Manager on the same PC (UDP):**
   - Run `npm run sim:omnisport:ui -- --splash` (binds `127.0.0.2:5001` so Splash can keep `0.0.0.0:5001`).
   - In Splash (**Timing → Daktronics OmniSport 2000**): **`CUSTOM` → IP `127.0.0.2`**.
   - Set **Pool** (`25m` or `50m`) in the emulator UI to match Splash's meet pool length.
3. **RS-232 Serial (`COM`) via Tibbo VSP Manager (`COM` → `UDP`):**
   - Tibbo VSP (free, Windows 11-signed): `COM4`, `Transport: UDP`, `Routing mode: Server/Client` (or `Server`), `On-the-fly commands: Disabled`, `Listening port: 5001`, `Destination: 127.0.0.1:5002`.
   - Run `npm run sim:omnisport:ui` and connect SauvetageMeet (`DAKTRONICS` → `COM` → `COM4`) or Splash (`SERIAL` → `COM4:9600,8,Even,2`).
4. **Automated tests:** `npx vitest run tests/omnisport.test.ts` (from `packages/meet-app`).

## Known traps

- **Serial writes stall or drop multi-packet replies without DTR/RTS + pacing.** Both `sp.set({ dtr: true, rts: true })` on open and baud-rate pacing (`Math.ceil((frame.length * 12_000) / baudRate) + 25` ms) in `writeChain` are required; without them, back-to-back `101`+`102` or `167`+`168`+`169` frames drop on Windows serial drivers.
- **Tibbo VSP splits serial frames into 256-byte UDP datagrams.** `OmnisportSimulator` uses `OmnisportStreamFramer` on UDP too so chunked frames (`256 + 256 + 86 = 598B`) reassemble cleanly.
- **Splash pool length vs split count.** The `SKORLED SWC - V1` protocol never sends pool length (`25m` vs `50m`). SauvetageMeet takes the last `101..166` packet as the final time regardless of pool size, whereas Splash maps `101..10N` against its own pool length (`Temps intermédiaires` `|` = 2 splits expected for 50m in a 25m pool; sending only `101` leaves `Temps final` blank in Splash).
- **Per-session schedule upload.** `↑ Prog.` (`cmd=206`) must send only the active/selected session (`selectedSessionId ?? selectedSession?.id ?? sessions[0]?.id`), matching Splash's single-session model.
- **Positional lane slots in `cmd=004`.** OmniSport maps the 10 `cmd=004` slots positionally (`slot 0` = console lane 1, …), ignoring the printed lane number field.
- **Packaging (`electron-builder`).** `node_modules/@serialport/**/*` must stay in `build.asarUnpack` in `packages/meet-app/package.json`. (`serialport` ships N-API prebuilds, so `scripts/rebuild.js` does not need to rebuild it for Electron.)

## Still unverified on physical hardware

- Live RS-232 USB-to-serial test against a real Daktronics OmniSport 2000 console (`9600, 8, Even, 2`): verify `cmd=206` age-group/stroke codes, `cmd=004` start-list display, and real `101..166` / `167..169` / `181..184` (including relay takeover legs 2–4 and reaction time sign/offset).
