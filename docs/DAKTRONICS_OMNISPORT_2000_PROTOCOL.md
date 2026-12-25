# Daktronics OmniSport 2000 Protocol Specification

Reverse-engineered from Splash Meet Manager (`Meet.exe`, Delphi unit `timingSystemDaktronics`, `VA 0x240020c–0x2404fb0`).
Daktronics' internal identifier for this protocol is **`SKORLED SWC - V1`** (Swimming Controller V1).

> [!NOTE]
> Derived statically from `Meet.exe` disassembly (`TTOmnisport2000Messages`, `TTOmnisport2000MessagesCom`, `TTOmnisport2000MessagesUdp`, `TTimingSystemOmnisport2000`) and **verified end-to-end against real Splash Meet Manager** over UDP using `npm run sim:omnisport:splash` (`200`→`100`, `207`→`170`, `206`→`900`, `171`→`004`, `202`→`101..102`, `204`→`167..169`, `209`→`181`). Not yet tested against a physical OmniSport 2000 console.

---

## 1. Transport Layer

Both transports carry the **exact same framed packet** (`0x16` … `0x17`).

| Transport | Class in Splash | Configuration |
|---|---|---|
| **RS-232 Serial (COM)** | `TTOmnisport2000MessagesCom` | Default **`9600, 8, Even, 2`** (`COM1:9600,8,Even,2`). Frame read timeout: **600 ms** (`0x258`). |
| **UDP** | `TTOmnisport2000MessagesUdp` | Destination IP = console IP, destination port = **UDP `5001`** (`0x1389`), local listen port = **UDP `5001`**. One complete `SYN`…`ETB` frame per datagram. |

Polling / queue flush loop (`TTOmnisport2000Messages`):
- Background worker runs every **200 ms** (`0xc8`): flushes all queued outbound packets, then checks for incoming packets (every **200 ms** while receiving, backing off to **1000 ms** when idle).
- Synchronous request timeout (`WaitForResponse` at `0x240484c`): **25 seconds** (`0x19`).

---

## 2. Wire Frame Format

Every packet in both directions uses single-byte ASCII/Windows-1252 encoding:

```text
+------+------+-----------+------+-------+---------+------+----------+------+
| 0x16 | dir  | "0000000" | 0x01 |  cmd  | payload | 0x04 | checksum | 0x17 |
| SYN  | 1 B  |    7 B    | SOH  |  3 B  |   N B   | EOT  |   2 B    | ETB  |
+------+------+-----------+------+-------+---------+------+----------+------+
```

| Field | Bytes | Details |
|---|---|---|
| `SYN` | 1 | `0x16` — frame start delimiter |
| `dir` | 1 | `'0'` (no ACK requested) or `'1'` (ACK requested). When Meet Manager receives any frame with `dir != '0'`, it immediately replies with ACK `090000`. |
| Address | 7 | Literal `"0000000"` |
| `SOH` | 1 | `0x01` — always at 0-based index 8 after stripping `SYN` |
| `cmd` | 3 | Zero-padded decimal command ID (`%.3d`) |
| `payload` | N | Command-specific ASCII payload (may be empty) |
| `EOT` | 1 | `0x04` — end of payload |
| `checksum` | 2 | `(sum of all bytes from dir through EOT, inclusive) & 0xFF`, formatted as **2 uppercase ASCII hex digits** (e.g. `"A3"`). |
| `ETB` | 1 | `0x17` — frame end delimiter |

Validation on receive (`0x2401564`):
1. Strip leading `SYN` (`0x16`) and trailing `ETB` (`0x17`).
2. Require length ≥ 15 bytes and `buf[8] == 0x01` (`SOH`).
3. Verify last 2 bytes equal `CalcChecksum(buf[0..len-2])`; drop frame on mismatch.
4. Remove `buf[1..8]` (`"0000000\x01"`) and trailing `0x04` (`EOT`), leaving `<dir:1><cmd:3><payload>`.

### Example: Ping Reply (`cmd = 902`, empty payload)
- Inner body (`dir`..`EOT`): `"0" + "0000000" + "\x01" + "902" + "\x04"`
- Byte sum: `0x30*8 + 0x01 + 0x39 + 0x30 + 0x32 + 0x04 = 0x220` → `& 0xFF = 0x20` → `"20"`
- Wire bytes: `16 30 30 30 30 30 30 30 30 01 39 30 32 04 32 30 17`

---

## 3. Outbound Commands (Meet Manager → OmniSport 2000)

| `dir` | `cmd` | Payload | Purpose |
|---|---|---|---|
| `'0'` | **`004`** | Heat start-list packet (§5.2) | Send active heat header & 10 lane entries (sent when console sends `171` with status `'1'`) |
| `'0'` | **`200`** | *(empty)* | Initial query on connect (`DoOpen`); console replies with `100` |
| `'0'` | **`201`** | `<file:10><race:4>` | Request **primary times / splits / DQ** by 4-digit race number (`%.4d`) |
| `'0'` | **`202`** | `<file:10><eventKey:7>` | Request **primary times / splits / DQ** by event/heat key (`%.3d%s%.2d%s`) |
| `'0'` | **`203`** | `<file:10><race:4>` | Request **backup button times (B1–B3)** by race number |
| `'0'` | **`204`** | `<file:10><eventKey:7>` | Request **backup button times (B1–B3)** by event/heat key |
| `'1'` | **`206`** | `<startIdx:3><count:3><recs...>` | Upload **event schedule** in batches of up to **50** events (§5.1); waits for `900` ACK |
| `'0'` | **`207`** | *(empty)* | Request list of **meet files** stored on console; console replies with `170` |
| `'0'` | **`208`** | `<file:10><race:4>` | Request **reaction / relay takeover times** by race number |
| `'0'` | **`209`** | `<file:10><eventKey:7>` | Request **reaction / relay takeover times** by event/heat key |
| `'0'` | **`900`** | `"00"` | ACK sent automatically whenever an inbound frame has `dir != '0'` |
| `'0'` | **`902`** | *(empty)* | Keepalive reply to inbound `901` |

### Meet Filename (`<file:10>`) & Event/Heat Key (`<eventKey:7>`)
- **`<file:10>`**: Either a 10-char filename returned by `170` (format `MMddyyHHmm`), or `"CURRFILE  "` (10 chars with 2 trailing spaces) for the active meet file.
- **`<eventKey:7>`**: `Format('%.3d%s%.2d%s', [eventNum, roundSub, clamp(heatNum, 0, 99), roundChar])` (see lookup tables in §6).

### Result Fetch Sequence (`GetResults` at `0x2402bf0`)
When pulling results for a heat (or race number), Splash executes three sequential request/wait cycles (25 s timeout each), stopping early on error/timeout:
1. Send **`201`** (race) or **`202`** (event/heat) → wait for `101..166` packets (or `900` error `"04"` / `"05"`).
2. Send **`203`** (race) or **`204`** (event/heat) → wait for `167..169` packets.
3. Send **`208`** (race) or **`209`** (event/heat) → wait for `181..184` packets.

---

## 4. Inbound Commands (OmniSport 2000 → Meet Manager)

All character positions below are **1-based** into `payload` (after stripping `<dir:1><cmd:3>`).

| `cmd` | Meaning | Payload Layout |
|---|---|---|
| **`100`** | Console status / active meet | `payload[3..42]` (40 chars, trimmed). On first receipt after connect, Splash sends `207` to fetch meet filenames. |
| **`101..166`** | **Primary touchpad / split times & DQ** (`splitIdx = cmd - 100`, 1..66) | **24-char header** + `N` × **10-char lane records** (`N = (len - 24) / 10`):<br>• `payload[1..3]`: final `cmd` number in this series (when `int(payload[1..3]) == cmd`, transfer is complete → `"OK"`).<br>• `payload[14..17]` (4 chars): race number.<br>• `payload[18..24]` (7 chars): event/heat key.<br>• Lane `i = 1..N` starts at `15 + 10*i` (lane 1 at char 25):<br>  – `[0..7]` (8 chars): time (`MM:SS.cc` / `SS.cc`)<br>  – `[8]` (1 char): separator/unused<br>  – `[9]` (1 char, pos `24 + 10*i`): `'D'` = DQ, anything else = normal. |
| **`167..169`** | **Backup button times** (`btnIdx = cmd - 166`, 1..3 = B1..B3) | **24-char header** (same completion/race/eventKey fields as `101..166`) + `N` × **9-char lane records** (`N = (len - 24) / 9`):<br>• Lane `i = 1..N` starts at `16 + 9*i` (lane 1 at char 25):<br>  – `[0..7]` (8 chars): backup time<br>  – `[8]` (1 char): separator/unused. |
| **`170`** | **Meet filename list** (reply to `207`) | `payload[1..2]`: 2-digit file count `N`.<br>Followed by `N` × **10-char filenames** at `payload[10*i - 7 .. 10*i + 2]` (`i = 1..N`).<br>Filenames are `MMddyyHHmm` (displayed as `YYYY-MM-DD - HH:MM`); `"CURRFILE"` is ignored. |
| **`171`** | **Active heat / start-list request** | `payload[1..4]`: event key (4 chars), `payload[5..6]`: heat number (2 chars), `payload[8]`: status char. When `payload[8] == '1'`, Meet Manager responds with command **`004`** (heat start list). |
| **`181..184`** | **Reaction / relay takeover times** (`legIdx = cmd - 180`, 1..4) | **24-char header** (same completion/race/eventKey fields as `101..166`) + `N` × **12-char lane records** (`N = (len - 24) / 12`):<br>• Lane `i = 1..N` starts at `13 + 12*i` (lane 1 at char 25):<br>  – `payload[15 + 12*i]` (1 char, offset +2): sign (`'+'` / `'-'` / `' '`)<br>  – `payload[20 + 12*i .. 23 + 12*i]` (4 chars, offset +7..+10): time digits (concatenated with sign). |
| **`900`** | **ACK / Error** | `payload[1..2]` (2-digit status):<br>• `"00"` = OK<br>• `"04"` = `MEET FILE NOT FOUND`<br>• `"05"` = `HEAT NOT FOUND`<br>• other (during `206`) = `BUSY`. |
| **`901`** | **Keepalive / Poll** | Meet Manager immediately replies with **`902`** (empty payload). |

---

## 5. Outbound Payload Formats

### 5.1 Event Schedule Upload — Command `206` (`0x2403ac0`, `0x24037b4`)

Sent with `dir = '1'`, `cmd = 206` in batches of up to **50 events** (`0x32`):
```text
<firstEventIndex:3 (1-based)><batchCount:3><eventRec_1><eventRec_2>...
```

Each event record is **30 chars** (`"%.3d%s%s%.4d%s%s%s00%s0"`):

| Offset | Len | Format | Field |
|---|---|---|---|
| 0 | 3 | `%.3d` | Event number |
| 3 | 1 | `%s` | Round sub-code (§6.1) |
| 4 | 1 | `%s` | Round char: `'P'`, `'S'`, `'F'`, or `' '` (§6.1) |
| 5 | 4 | `%.4d` | Distance (meters/yards, e.g. `0100`) |
| 9 | 2 | `%s` | Gender code (§6.2) |
| 11 | 6 | `%s` | Age group: `"03    "` if open, else `"14" + minAge(2) + maxAge(2)` where minAge is `%.2d` (1..99) or `"+U"`, and maxAge is `%.2d` (1..98) or `"+O"` |
| 17 | 2 | `%s` | Stroke / relay code (§6.3) |
| 19 | 2 | `"00"` | Literal `"00"` |
| 21 | 8 | `"MM:SS.cc"` | Record time (default `"00:00.00"`) |
| 29 | 1 | `"0"` | Literal `"0"` |

### 5.2 Heat Start List — Command `004` (`0x2404174`)

Sent with `dir = '0'`, `cmd = 004` in response to inbound `171` (`payload[8] == '1'`). All text fields are right-padded/truncated with ASCII spaces (and optionally uppercased).

| Section | Len | Content |
|---|---|---|
| Header prefix | 8 | `"0100009\x02"` (`0x02` = `STX`) |
| Title line 1 | 30 | Event short name / title |
| Title line 2 | 30 | Event secondary title / age group |
| Title line 3 | 30 | `"%s, %s, %s"` (event description) |
| Event / heat key | 6 | `Format('%.3d%s%.2d', [eventNum, roundSub, clamp(heatNum, 0, 99)])` |
| Heat label | 20 | Heat description |
| Round marker | 5 | `<roundChar:1> + "    "` |
| Reserved / blank | 92 | 4 × 23 ASCII spaces |
| **10 lane slots** | 10 × 36 (34 if out-of-range) | Loop `slot = 0..9` (`lane = firstLane + slot`):<br>• **Occupied lane (36 chars):** `<name:15><teamCode:5><"%2d   ":5><seedTime:8><"   ":3>`<br>• **Empty lane in pool (36 chars):** `<20 spaces><"%2d":2><14 spaces>`<br>• **Slot beyond pool lane count (34 chars):** `<34 spaces>` |

### 5.3 Lane Numbering, Empty Outer Lanes & the Splash / Gatineau Quirk

> [!IMPORTANT]
> **Always configure the OmniSport 2000 console with the pool's real physical lane count** (e.g. `8` for an 8-lane pool, never `6` even if only 6 lanes are swum). If the console is configured for 6 lanes in an 8-lane pool, slots 7 and above are silently ignored.

OmniSport 2000 maps lanes **strictly by positional slot index**, not by the lane-number string embedded in `cmd 004`:
- In `cmd 004`, `slot 0` always feeds console lane 1, `slot 1` feeds console lane 2, …, `slot N-1` feeds console lane `N` (slots beyond the console's configured lane count are ignored).
- In result packets (`101..166`, `167..169`, `181..184`), record `0` is always console lane 1, record `1` is console lane 2, etc.

**Historical note (Gatineau meet — Splash + Daktronics quirk):**
At the Gatineau competition running Splash Meet Manager with an OmniSport 2000 in an 8-lane pool, leaving outer lanes 1 and 8 empty by setting Splash's *First lane = 2* / *Last lane = 7* caused every swimmer to shift down by one lane on the Daktronics console (Splash lane 2 → Daktronics lane 1, lane 3 → lane 2, …, as if the pool only had 6 lanes). This happens because Splash overloads `lanemin`/`lanemax` for both heat seeding *and* the `cmd 004` / result slot offset (`firstLane = lanemin`, `laneCount = lanemax - lanemin + 1`), forcing Splash operators to seed with `2..7` and then manually revert *First lane = 1* / *Last lane = 8* (globally and on every session override) before pushing to Daktronics.

**How SauvetageMeet handles this:**
- `OmnisportConfig.firstLane` (selected via the **`L1` / `L0`** control in the Daktronics toolbar) represents **only the console's physical first lane** (`1` for 1–8 / 1–10 pools, `0` for 0–9 pools) and is **intentionally never tied to `session.lanemin`**.
- `buildHeatStartList` always emits all 10 positional 36-char slots starting at `firstLane`. When a session is seeded with `lanemin = 2, lanemax = 7`, `slot 0` emits an empty lane 1, `slot 1..6` carry lanes 2..7, and `slot 7` emits an empty lane 8 — so every swimmer lands in the right physical lane on OmniSport with no `lanemin`/`lanemax` toggling required.

---

## 6. Code Lookup Tables (from `Meet.exe` `.data`)

### 6.1 Round Codes (`0x2c1da2c` & `0x2c1da78`)

| Splash Round Index | `roundSub` (1 char) | `roundChar` (1 char) | Typical Meaning |
|---|---|---|---|
| 0, 1 | `' '` | `' '` | Timed final / none |
| 2 | `' '` | `'P'` | Prelim |
| 3 | `'X'` | `' '` | Swim-off / extra |
| 4 | `'Q'` | `' '` | Quarterfinal |
| 5 | `'Z'` | `' '` | Swim-off |
| 6 | `'S'` | `'S'` | Semifinal |
| 7 | `'Y'` | `' '` | Swim-off |
| 8 | `'A'` | `' '` | Final A |
| 9 | `'F'` | `'F'` | Final |
| 10 | `'M'` | `' '` | Final |
| 11 | `'B'` | `' '` | Final B |
| 12..18 | `' '` | `' '` | Other |

### 6.2 Gender Codes (`0x2c1dac4`)

| Splash Gender | Code |
|---|---|
| 0 (All / Unknown) | `"00"` |
| 1 (Male) | `"04"` |
| 2 (Female) | `"03"` |
| 3 (Mixed) | `"05"` |

### 6.3 Stroke / Relay Codes (`0x2c1dad4`)

| Splash Stroke | Individual (`relay=0`) | Relay (`relay=1`) |
|---|---|---|
| 0 (Unknown) | `"00"` | `"00"` |
| 1 (Freestyle) | `"01"` | `"06"` |
| 2 (Backstroke) | `"02"` | `"08"` |
| 3 (Breaststroke) | `"03"` | `"09"` |
| 4 (Butterfly) | `"04"` | `"10"` |
| 5 (Medley / IM) | `"05"` | `"07"` |
| Other (lifesaving / custom) | `"01"` | `"01"` |

---

## 7. Splash Built-in Debug Log

Splash reads the setting `Geologix` → `Omnisport2000LogFile` (`0x2402b74` / `0x2402b94`) and logs every exchanged message (stripped of `SYN`/`0000000`/`SOH`/`EOT`/checksum/`ETB`) prefixed with `"OS2000 %s"` (inbound) and `"SPLASH %s"` (outbound). This can be used at a meet with a real OmniSport 2000 console to capture ground-truth traces against this spec.

---

## 8. Testing with the Built-in Emulator (No Hardware Needed)

Two runners are included in `packages/meet-app/scripts/` (all commands run from `packages/meet-app/`):
- **Web Console UI** (`npm run sim:omnisport:ui`) — OmniSport 2000e-style LCD & keypad UI at **http://localhost:5005** with **Lanes** (`Auto`/`6`/`8`/`10`), **Pool** (`50m`/`25m`), uploaded schedule chips, live lane table, and protocol log.
- **Interactive CLI** (`npm run sim:omnisport`) — terminal interface with the same protocol engine.

### A. Test against SauvetageMeet (UDP — quickest, no extra driver)

1. Start the emulator (Web UI or CLI):
   ```powershell
   npm run sim:omnisport:ui   # opens http://localhost:5005
   # or: npm run sim:omnisport
   ```
   *(Listens on `127.0.0.1:5002`, sends replies to `127.0.0.1:5001`.)*
2. Start SauvetageMeet (`npm run rebuild; npm run dev`) and open **Séries / Chronométrage**.
3. In the blue timing toolbar:
   - Choose **`DAKTRONICS`** → **`UDP`**
   - Enter **`127.0.0.1:5002`** and click **Connect**
   - The status dot turns green, `OMNISPORT 2000 SIMULATOR` appears, and the meet-file dropdown populates (`CURRFILE`, `2026-12-24 - 09:00`, …).
4. Try the full workflow:
   - Select a session in the tree and click **`↑ Prog.`** to upload that session's event schedule (`cmd 206` → `900 "00"`).
   - Select any seeded heat and click **`→ Daktronics`** (`cmd 004` — the emulator auto-generates realistic times, splits, backup buttons B1–B3, and reaction times for all occupied lanes).
   - Click **`← Daktronics`** (`202` → `204` → `209`) to pull the results into SauvetageMeet.
   - Check **Auto-follow**, then click **`STORE / SEND HEAT`** in the Web UI (or type `heat 1 1 FIN` in CLI) to jump SauvetageMeet to that heat (`cmd 171` → `004`).

### B. Test against real Splash Meet Manager (UDP on the same PC)

1. Start the emulator in Splash mode:
   ```powershell
   npm run sim:omnisport:ui -- --splash
   # or: npm run sim:omnisport:splash
   ```
   *(Binds `127.0.0.2:5001` so Splash can keep `0.0.0.0:5001`, and logs every decoded packet.)*
2. Open **Splash Meet Manager** → **Installation système de chronométrage** → **Daktronics Omnisport 2000**:
   - **Type de connexion:** `CUSTOM`
   - **IP:** `127.0.0.2`
   - Click the **plug icon** to connect (`200`→`100`, `207`→`170`).
3. Set **Pool** (`25m` or `50m`) in the emulator UI to match Splash's meet pool length so Splash receives the expected number of splits (`101..10N`) for **Temps final**.
4. Send the event schedule from Splash (`cmd 206`), click **`STORE / SEND HEAT`** (or type `heat 1 1 PRE`) to request a start list (`171`→`004`), click **`GENERATE RESULTS`** (or `race 1 1 PRE 3`), and click **Get results** in Splash (`202`→`101..10N`, `204`→`167..169`, `209`→`181`).

### C. Test over RS-232 Serial (`COM`, `9600, 8, Even, 2`)

#### Option 1: Tibbo VSP Manager (`COM` → `UDP`, recommended on Windows 11)

**Tibbo VSP** (https://tibbo.com/support/downloads/vsp.html) is free, Windows 11-signed, and bridges a virtual `COM` port directly to our UDP emulator (which automatically reassembles Tibbo's 256-byte UDP chunks via `OmnisportStreamFramer`):

1. Create a virtual port (e.g. `COM4`) in **Tibbo VSP Manager** with:
   - **Transport protocol:** `UDP`
   - **Routing mode:** `Server/Client` (or `Server`)
   - **On-the-fly commands:** `Disabled`
   - **Listening port:** `5001`
   - **Destination IP-address:** `127.0.0.1` : `5002`
2. Start the emulator in normal UDP mode:
   ```powershell
   npm run sim:omnisport:ui
   ```
3. Connect **SauvetageMeet** (`DAKTRONICS` → `COM` → `COM4`) or **Splash** (`SERIAL` → `COM4:9600,8,Even,2`).

#### Option 2: Direct COM-to-COM pair (Eltima VSP / `com0com` / null-modem cable)

Use a virtual null-modem pair (e.g. `COM2 ↔ COM3`) or two USB-to-serial adapters linked by a null-modem cable *(note: older `com0com` builds may hit Code 52 under Windows 11 Secure Boot)*:

1. Start the emulator on one port:
   ```powershell
   npm run sim:omnisport:ui -- --serial COM3
   ```
2. Connect **SauvetageMeet** (`DAKTRONICS` → `COM` → `COM2` → Connect) or **Splash** (`SERIAL` → `COM2:9600,8,Even,2`) to the paired port.

### Interactive Emulator Commands

The emulator parses uploaded `cmd 206` schedules (rounds & distances) and `cmd 004` start lists (positional console slots, names, and seed times), generating times **only for the lanes that are actually occupied**. Pass `--lanes <N>` (e.g. `npm run sim:omnisport -- --lanes 6`) to lock the simulated console's physical lane count (default auto `8..10`).

| Command | Effect |
|---|---|
| `heat <ev> <ht> [FIN\|PRE\|SEM\|TIM]` | Sends `cmd 171` (round inferred from uploaded `cmd 206` schedule when omitted; selects heat in Auto-follow & requests `cmd 004` start list) |
| `race <ev> <ht> [FIN\|PRE\|SEM\|TIM] [dqLane]` | Generates realistic times (distance-based splits, seed-based times, backups B1–B3, reaction times, optional DQ on `dqLane`) **strictly for occupied lanes** — automatically sends `cmd 171` to fetch `cmd 004` if not yet received |
| `events` | Lists uploaded schedule events (`cmd 206`) and received start lists (`cmd 004`) with their occupied lanes |
| `lanes <1..10\|auto>` | Sets the simulated console's physical lane count on the fly (slots beyond `N` are ignored, matching real hardware) |
| `ping` | Sends `cmd 901` keepalive (expects `cmd 902` reply) |
| `status` | Prints console lane count, uploaded events, known start lists, and stored heats |
| `quit` | Stops the emulator and exits |

### Automated Tests

```powershell
cd packages/meet-app
npx vitest run tests/omnisport.test.ts
```
Runs unit tests for wire framing, checksums, builders/parsers, RS-232 stream reassembly, and a live localhost UDP integration test between `OmnisportBridge` and `OmnisportSimulator`.

