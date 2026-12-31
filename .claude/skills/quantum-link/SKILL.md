---
name: quantum-link
description: Testing and debugging meet-app's Swiss Timing Quantum link (DH Splash file protocol, src/main/quantum.ts) — where the logs are (quantum.log, Quantum TimerLog, DRC .drclog), running a test race with Quantum's keyboard, feeding a Quantum-format reply without Quantum, checking results/splits/backup/reaction times in the DB, decompiling QuantumSW.exe to see what Quantum reads or writes, and the known traps (stale heat ids, ignored attributes, Windows-1252, script simulator). Use when touching quantum.ts or the Quantum toolbar in HeatsPage.tsx, when Quantum shows wrong/missing data, or when results do not come back.
---

# Quantum link — test & debug

Protocol facts (commands, result XML, ids, encoding, what Quantum reads): **`docs/TIMING_CONSOLE_INTEGRATION.md`** → "DH Splash file protocol". This skill is the how-to. Decompiling Quantum: **`decompile.md`**.

Verified against Quantum-AQ 6.1.21.0 (Dec 2026). Code: `src/main/quantum.ts` (bridge + `parseQuantumResults`), `src/main/quantumSim.ts` (simulator engine), `scripts/quantum-sim-ui.ts` (Web UI simulator), `HeatsPage.tsx` (toolbar, `onResult`), tests `tests/quantum-results.test.ts` and `tests/quantum-sim.test.ts`.

## Web UI simulator (recommended without hardware)

Instead of running Quantum AQ without hardware (or using Quantum's broken script simulator), run the standalone Quantum AQ Web UI simulator from `packages/meet-app`:

```bash
npm run sim:quantum:ui                                          # http://localhost:5006 (File C:\quantum + TCP :2608 / UDP :2606)
npm run sim:quantum:ui -- --pool 25 --lanes 8 --folder C:\quantum
npm run sim:quantum:ui -- --no-file                             # TCP/UDP only
npm run sim:quantum:ui -- --no-tcp                              # DH Splash File only
```

Features:
- Accepts meet structure from **SauvetageMeet**, **real Splash Meet Manager** (both DH Splash File and DH Splash TCP), or direct XML upload (`<STARTLIST>`, `<MEET>`, `<RECORDLISTS>`).
- Generates realistic times from seed times (or lifesaving baselines), pool-length-accurate splits (`25m`/`50m`), manual backup buttons (`B1`–`B3` with configurable jitter), reaction times, random **DNS**, **DSQ**, and late touchpad anomalies.
- Supports both instant race generation (single heat or all heats) and live running-clock manual touchpad/button pulses.
- Marking a heat **Official** sends `STATUS;...;OFFICIAL` (File) or updates UDP `<KEEPALIVE>` status (TCP), automatically triggering `ASK RESULTS` from SauvetageMeet or Splash.

## How the link works (one paragraph)

Two transports are supported in `src/main/quantum.ts`:
- **DH Splash (File)**: Exchange folder (default `C:\quantum`, must equal Quantum's I/Os → **DH Splash** path). meet-app writes `splash_send.txt` (Windows-1252; one message at a time, waits for Quantum to delete it), reads and empties `splash_receive.txt` every 150 ms, sends `VERSION` every 6 s. Quantum asks for start lists (`ASK NAMES`), reports `STATUS;…;READY|START|OFFICIAL`, and **only answers results when asked** (`ASK RESULTS`, sent automatically on OFFICIAL and by the **← Quantum** button).
- **DH Splash TCP**: Quantum's I/Os → **DH Splash TCP** (`IODH_SplashTCP`). Quantum is the TCP server on port `2608` (framed `0x01` + UTF-8 XML without `<?xml?>` prolog + `0x04`) and answers UDP `<KEEPALIVE />` polls (send to `:2606`, reply to `:2607`) with `<KEEPALIVE …><STATUS eventid heatid status="READY|START|OFFICIAL"/><IPADDRESS ip mask port="2608"/></KEEPALIVE>`. Supports auto-discovery when host is blank, `<ASKSCHEDULE />` → `<MEET>`, `<ASKNAMES>` → `<STARTLIST>`, and `<ASKRESULTS>` → `<HEATRESULTS><HEAT>…</HEAT></HEATRESULTS>`.

The bridge only runs after **Connect** (also after every meet-app restart).

## Where to look

| What | Where |
|---|---|
| Everything exchanged except heartbeats (SENT / RECEIVED) | `C:\quantum\quantum.log` (written by meet-app) |
| Quantum side: arming, pulses (`Simu ArmedInputPulse` = counted, `Simu TimeStampInputPulse … False` = ignored), Official, heat changes | `C:\SwissTiming\DRC64App\Quantum\Swimming\Log\TimerLog_Swimming_YYYYMMDD.txt` (local time) |
| Quantum errors/exceptions (missing files, script errors) | `C:\SwissTiming\DRC64Data\DRC\Log\*.drclog` — binary; extract ASCII runs (`python -I`, regex `[\x20-\x7e]{10,}`, grep error/exception) |
| Quantum meet data | `C:\SwissTiming\DRC64Data\Quantum\Swimming\Data\<meet>\` (`Races.d2` saved on timed runs, `RawPulses\Evt-*`) |
| meet-app DB (dev) | `%APPDATA%\SauvetageMeet-Dev\meet.db` |

`quantum.log` is UTC (`Z`), TimerLog is local time. To see Quantum's reaction to a message, match timestamps across both.

DB check (from `packages/meet-app`, read-only):
```bash
node -e "const D=require('better-sqlite3');const db=new D(process.env.APPDATA+'/SauvetageMeet-Dev/meet.db',{readonly:true});
for (const r of db.prepare(\"select r.lane,r.swimtime,r.reactiontime rt,r.backuptime1 b1,r.backuptime2 b2,r.backuptime3 b3,(select group_concat(s.distance||':'||s.swimtime) from split s where s.swimresultid=r.swimresultid) sp from swimresult r where r.heatid=? order by r.lane\").all(HEATID)) console.log(JSON.stringify(r))"
```
Heat ids: `select h.heatid,h.heatnumber from heat h where h.swimeventid=?`. Times in ms; reaction time ms (negative = false start).

## Test a race with Quantum (keyboard)

The script simulator does **not** work for this (see traps); the keyboard does. Keys from `…\Quantum\Swimming\Keyb\Keyb.English`.

1. meet-app: Séries / Chronométrage → **Connect**. Quantum: reload the **whole meet** start list (I/Os → DH Splash, Refresh meet) → `quantum.log` shows `RECEIVED ASK NAMES` / `SENT SEND NAMES;START`.
2. Select the heat in both apps (meet-app **→ Quantum**). Use a heat never timed before.
3. Quantum, focus in the timing area: **Alt+S** (arm start) → **Ctrl+Q** (arm lanes) → **Ctrl+Shift+S** (start, clock runs) → **Ctrl+Shift+1…8** (touch per lane) → **F11** (Official).
4. Splits: 100 m in a 50 m pool; first touch of a lane = 50 m split (**Space** toggles the active end if needed).
5. Expect in `quantum.log`: `STATUS…START`, `STATUS…OFFICIAL`, `SENT ASK RESULTS…`, `RECEIVED SEND RESULTS;START`. Then check the DB.

Keyboard races give no reaction times and no backup buttons. Times typed into Quantum's result list ("E 4.00") are **never exported** — only timed runs.

## Test without Quantum (fake reply)

For parsing/saving/display (reaction times, backup buttons, statuses), write a reply in Quantum's exact format into `splash_receive.txt`; meet-app consumes it within 150 ms once connected (Quantum may be closed). Select the heat in meet-app first (results are applied to loaded heat data). Format from QuantumSW.exe (`SplashOneWriteElem.FillInfo`):

```python
# python -I; writes Windows-1252, CRLF, like Quantum
lanes = {2: ('00:01:05.42', '00:00:31.10', ['00:01:05.38', '00:01:05.47', None], '+65')}  # final, split50, buttons, reaction
out = ['SEND RESULTS;START', '', '<HEAT heatid="4066" order="0">', '  <RESULTS>']
for lane, (fin, sp, b, rt) in lanes.items():
    a = f'lane="{lane}" swimtime="{fin}"' + ''.join(f' backuptime{i+1}="{t}"' for i, t in enumerate(b) if t) + (f' reactiontime="{rt}"' if rt else '')
    out += [f'    <RESULT {a}>', '      <SPLITS>', f'        <SPLIT distance="50" swimtime="{sp}" />', '      </SPLITS>', '    </RESULT>']
out += ['  </RESULTS>', '</HEAT>', 'SEND RESULTS;END', '']
open('C:/quantum/splash_receive.txt', 'w', encoding='cp1252', newline='\r\n').write('\n'.join(out))
```
If the file is not emptied, meet-app is not connected (restart → click **Connect**). Times `HH:mm:ss.dc`; `reactiontime` signed hundredths; absent values = attribute omitted. It writes test times into that heat.

## Known traps

- **Heat shows another heat's times / wrong heat id.** Quantum keeps the id it was given and looks heats up by the first match; an old meet-app answered a single-heat `ASK NAMES` with the last heat sent. Fixed in code; existing Quantum meets keep bad ids until the **whole meet** start list is reloaded (or a new Quantum meet is made). Check: TimerLog `Prm:Official Heat:1-1/3` at the same second as `STATUS;…;HEATID=<other heat>`.
- **Nothing comes back after OFFICIAL.** Not connected (Connect after every restart); a stale `splash_send.txt` (handled: overwritten after 3 s if it is ours); Quantum waiting for an `ASK NAMES` answer queues all replies — check the log for an unanswered `ASK NAMES` / `(no reply: heat … unknown)`.
- **Same old times on every ASK RESULTS.** Quantum exports the last *timed* run; re-entering times by hand changes nothing.
- **Mojibake names in Quantum** ("LÃ©a"): both files are Windows-1252 (`encodeCp1252`/`decodeCp1252`).
- **Data Quantum ignores.** Unknown XML attributes are dropped silently: EVENT has no `date`/`name`, SWIMSTYLE has no `name` (only `code`). No date or print/scoreboard title can be sent. Before adding an attribute, check the `SplashXml*` class (`decompile.md`).
- **Reaction time 65 s instead of 0.65 s** = parsed as seconds; it is signed hundredths.
- **Temps de plaque empty for Quantum heats** — by design: Quantum sends no separate touchpad time.
- **Script simulator (Simu tab)** — don't spend time on it. Tab appears only with `Enable_Simulator=True` (internal settings grid). Play only produces `TimeStampInputPulse … False` (ignored), never the start, on a standard Pool config (pulses go to inputs not enabled; player's ForceEnable is hardcoded off). Test scripts need a `…\Swimming\TestScript` folder and race files named `50 m.txt` (with a space); "Generate for current schedule" makes a script that marks **every heat Official** — never play it on a real meet.
- **DH Splash TCP UDP auto-discovery fails over Wi-Fi (both real Splash and SauvetageMeet).** Tested Dec 2026: real Splash + simulator on Ubuntu (`beelink`) worked immediately on the same **wired Ethernet switch**, while failing between Ethernet PC and Wi-Fi laptop (even when direct TCP `IP:2608` worked). Check: (1) put both machines on the same wired Ethernet switch (many Wi-Fi routers drop UDP broadcasts between Ethernet and Wi-Fi), (2) Windows network profile **Private** (not Public), (3) inbound **UDP 2606 / TCP 2608** on the Quantum/simulator PC and **UDP 2607** on the meet-manager laptop. Real Splash has no IP override field and relies 100% on UDP discovery; SauvetageMeet sends directed IPv4 subnet broadcasts (`getUdpBroadcastTargets()`), prefers the packet's `remoteAddress` over `<IPADDRESS ip="…">`, and supports manual `IP:2608`. Note: `STATUS="OFFICIAL"` still rides on UDP `<KEEPALIVE>` replies even when TCP is connected by IP.
- **Simulator on Ubuntu/Debian Node 22 (`ERR_UNKNOWN_FILE_EXTENSION` / `ERR_NO_TYPESCRIPT`).** Packaged Node 22.22.1 on Ubuntu is compiled without TypeScript strip-types; run `npx tsx scripts/quantum-sim-ui.ts --no-file` instead of `npm run sim:quantum:ui`.
- **Unit tests rebuild the native module for Node**: after `npm rebuild better-sqlite3` + tests, run `npm run rebuild` before `npm run dev`.

## Still unverified on real hardware

Reaction times and backup buttons were checked only with fake replies (format from Quantum's code). Verify at a real meet: keep `quantum.log`, expect reaction times ≈ 0.6–0.8 s.

## Installing custom swim styles in Quantum

Copy `config/LSTSTYLE.en-UK` (**Windows-1252 encoded**, not UTF-8 — otherwise `é` becomes `Ã©` and breaks record matching) to `C:\SwissTiming\DRC64App\Quantum\Swimming\Defaults\LSTSTYLE.en-UK` (the same `Defaults\` folder that holds `LSTCAT.en-UK`). Restart Quantum if it is running. Quantum matches `SWIMSTYLE@code` (from `config/swimstyle-names.json`) against `StyleAbrév` and displays the 32-character `Style` name on the scoreboard.

## Record lists (`<ASKRECORDS />`)

- Quantum's `SplashXmlRecordLists` only reads `RECORDLIST@gender`, `RECORD@swimtime`, `SWIMSTYLE@{distance,relaycount,stroke,code}`, and optional `SPLITS` — it ignores `name`, `code`, `type`, `course`, `<AGEGROUP>`, `<ATHLETE>`, `<RELAY>`, `<CLUB>`, and `<MEETINFO>`.
- `SplashReadtcp.ProcessXmlInfo` compares `SWIMSTYLE@stroke` against the **full `Style` column** (`"Obstacle"`, `"Portage Mannequin/Manikin Carry"`, etc.), not `StyleAbrév` (`"OBS"`).
- `ProcessXmlInfo` calls `MvvmRecords.get_Item(...)` to update **existing** `R1`/`R2`/`R3` rows — in Quantum's **Settings → Tables → Records**, click the green **`+`** button first to pre-create the slots before refreshing.
