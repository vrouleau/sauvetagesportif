# Timing Console Integration — Research Notes & Strategy

## Question investigated

Whether to build a native (TCP or serial) integration with electronic touchpad
timing consoles — specifically Swiss Timing Quantum and Daktronics OmniSport
2000 — as an alternative/complement to the existing Splash-file-protocol
bridge (`packages/meet-app/src/main/quantum.ts`) and the manual/OCR timing
workflow.

## Findings

### Swiss Timing Quantum

### Installing custom swim styles in Quantum

To display bilingual lifesaving event names on the Quantum scoreboard, copy `config/LSTSTYLE.en-UK` to `C:\SwissTiming\DRC64App\Quantum\Swimming\Defaults\LSTSTYLE.en-UK` and restart Quantum if it is running. Quantum matches `SWIMSTYLE@code` (from `config/swimstyle-names.json`) against `StyleAbrév` and displays the 32-character `Style` name.

- No public SDK or API. Swiss Timing only publishes user/installation manuals
  (swisstiming.com/download), not developer documentation.
- **Software downloads**: Quantum Swimming installers and updates are hosted on
  the IC Control Media & Sport Helpdesk:
  `https://support.iccmediasport.com/en-US/downloads/swiss-timing-swimming`
  (full package e.g. `APP3480.640_Quantum_full_v6_1_24163.zip` + incremental
  `.msi` updates e.g. `QuantumSwimming-6.1.26043.0.msi`). Note that the
  package filenames use a `YYDDD` date code (e.g. `26043` = 2026 day 43),
  while `QuantumSW.exe` itself reports a sequential build (e.g. `6.1.24.0`).
- The interface this repo already implements (`splash_send.txt` /
  `splash_receive.txt`, polled every 150ms, XML payloads framed by
  `SEND NAMES;START…END` / `ASK NAMES` / `STATUS;` / `SEND RESULTS;START…END`)
  is Quantum's **"DH Splash protocol"** — a vendor-specific option baked into
  Quantum's own software, named after Splash Meet Manager. Quantum ships
  similar named variants for other meet-manager vendors (e.g. "DH OSM6" for
  Swimify, over serial RS-422).
- No public spec exists for this file protocol. It was not derived from
  documentation — it matches this project's established pattern of deriving
  behavior by observing a real Splash/Quantum pairing directly (same approach
  used to capture the real Splash Postgres schema for
  `splash-schema-contract.test.ts`).
- Splash's own release notes mention a newer **"Swiss Timing Quantum
  Interface 2.0"** (Nov 2020) that replaced the shared-file exchange with
  UDP/TCP. That protocol is not publicly documented either — Splash is the
  only side that speaks it.
- Conclusion: any native Quantum integration (file-based or TCP) requires
  either reverse-engineering a live Quantum console (not available to us) or
  a Swiss Timing/Splash partnership. Not worth pursuing further.

### DH Splash file protocol — verified against Quantum-AQ 6.1.21.0 (Dec 2026)

Tested end to end with Quantum's simulator (final times, splits, backup
buttons); command handling read from QuantumSW.exe (`LSTSplashRead.AddOneElem`).

- **Quantum never pushes results.** The meet manager writes
  `ASK RESULTS;EVENTID=<id>;HEATID=<id>` (split on `;`, text after `=` of fields
  1 and 2) and Quantum answers `SEND RESULTS;START … SEND RESULTS;END` or
  `SEND RESULTS;NOT FOUND`. Commands Quantum accepts in `splash_send.txt`:
  `VERSION`, `ASK RESULTS`, `DOWNLOAD EVENT`, `SEND NAMES`, `DEBUG`.
- Quantum sends `STATUS;EVENTID=;HEATID=;READY|START|OFFICIAL`; meet-app asks
  for the results on `OFFICIAL`.
- Ids are the ones meet-app put in the start list (swimeventid / heatid).
  Quantum looks a heat up by the first heat carrying that id, so an
  `ASK NAMES;EVENTID=;HEATID=` must be answered with **that** heat — answering
  with another one labels Quantum's heat N with heat M's id for good (fix: reload
  the whole meet's start list in Quantum).
- Result XML: `<HEAT heatid><RESULTS><RESULT lane swimtime reactiontime status
  backuptime1..3><SPLITS><SPLIT distance swimtime reactiontime backuptime1..3/>`,
  times `HH:MM:SS.cc` (backup times = buttons B1-B3); `reactiontime` is signed
  hundredths (`+65` = 0.65 s, `-3` = false start); absent attributes are omitted.
  Only timed races are exported; times typed into Quantum's list ("E" prefix)
  are not.
- Both exchange files are **Windows-1252** (UTF-8 names showed up as
  "LÃ©a Fournier" in Quantum).
- Quantum notices `splash_send.txt` through a file watcher and deletes it after
  reading: write only once it is gone, but overwrite our own file if it stays
  unread (written while Quantum was closed).
- While Quantum waits for an answer to its own `ASK NAMES`, it queues every
  reply (state 4 in `WriteNextSplashWrite`).
- Custom swim styles: every lifesaving event is `stroke="UNKNOWN"`; Quantum
  picks the custom style whose short code equals `SWIMSTYLE@code` (verified
  with Quantum-AQ: event shows "100 m · OBS100" instead of UNKNOWN). The codes
  are `quantum_code` in `config/swimstyle-names.json` (empty = not sent); the
  same codes must be defined as custom styles in Quantum. Pool only: beach
  styles carry no code (beach is not timed with Quantum). Distance is a
  separate Quantum field, taken from `SWIMSTYLE@distance`.
- Event date / time / print title: Quantum's reader (`SplashXmlEvent`) knows
  only `eventid number order round gender daytime` + `SWIMSTYLE` (`distance
  relaycount stroke code`); anything else is silently ignored. `daytime="HH:MM"`
  (event time, else session time) goes to the schedule entry's `Time`. There is
  **no way to send the date or the print/scoreboard title**: the `<MEET><SESSIONS>
  <SESSION date>` form exists but `SESSION@date` is never read, and
  `TitlePrint` / `TitleScb` are not filled by the Splash import (set by hand in
  Quantum; the event dialog's Date/Time shows 01/01/0001 00:00:00).
- Simulator: the "Simu" tab exists only when the meet setting `Enable_Simulator`
  is on; race scripts are in `…\Quantum\Swimming\Simu\` (A/B/C = backup buttons,
  T = touchpad, P = platform). Manual touches: Ctrl+Shift+lane; Official: F11.

### DH Splash TCP protocol — reverse-engineered from QuantumSW.exe 6.1.21.0 (Dec 2026)

Implemented by `QuantumSW.IOs.IODH_SplashTCP`, `SplashReadtcp`, and
`IODH_SplashTCPParams` ("Swiss Timing Quantum Interface 2.0"). Reuses the same
`SplashXml*` classes as the file protocol, with UTF-8 over framed TCP + UDP.

- **Ports & roles**:
  - **TCP** (`TCPServerConnector`): Quantum listens on port **`2608`**
    (`TCPListenPort`, configurable). Meet manager connects as TCP client.
  - **UDP** (`UDPConnector`): Quantum listens on port **`2606`**
    (`UDPListenPort`) and replies to port **`2607`** (`UDPSendPort`) at the
    sender's IP address.
- **Framing & encoding (both TCP and UDP)**:
  - `MainMessageInterpreter` with `StartByte = 0x01` (SOH) and
    `EndByte = 0x04` (EOT), no checksum, no length prefix:
    `0x01 <UTF-8 XML> 0x04`.
  - UTF-8 (unlike the file protocol's Windows-1252).
  - Outgoing XML from the meet manager **must omit** the `<?xml …?>`
    declaration and leading whitespace: `SplashReadtcp.ProcessXml` routes on
    `xml.StartsWith("<ASKRESULT" | "<MEET" | "<STARTLIST" | "<RECORDLISTS" | "<ASKEVENTS")`
    and prepends `<?xml version="1.0" encoding="utf-8"?>` itself before
    deserializing.
- **UDP keepalive, discovery & race status**:
  - Quantum never pushes status on a timer or on race events (`OnRaceEvent`
    only updates `m_keepAlive.RaceStatus`). Meet manager polls UDP `:2606`
    (unicast or LAN broadcast) with `<KEEPALIVE />`.
  - Quantum replies to `<sender IP>:2607` with:
    `<KEEPALIVE name="Quantum" version="6.1.21.0" role="Primary|Secondary|" isactiv="true|false"><STATUS eventid="…" heatid="…" status="READY|START|OFFICIAL|"/><IPADDRESS ip="…" mask="…" port="2608"/></KEEPALIVE>`.
  - **Networking / meet-day pitfall (verified Dec 2026)**: real Splash Meet
    Manager has no IP field for Quantum and relies 100% on UDP auto-discovery.
    In testing, discovery failed between an Ethernet PC and a Wi-Fi laptop
    (while direct TCP `IP:2608` worked), and succeeded immediately when both
    hosts were on the **same wired Ethernet switch**. For reliable discovery
    (and automatic `OFFICIAL` status detection, which also rides on UDP
    `<KEEPALIVE>` replies), use a wired switch, set Windows network profiles
    to **Private**, and allow inbound **UDP 2606 / TCP 2608** on the Quantum
    host and **UDP 2607** on the meet-manager host. SauvetageMeet additionally
    sends directed IPv4 subnet broadcasts per active interface (not just
    `255.255.255.255`), prefers the UDP packet source IP over
    `<IPADDRESS ip="…">`, and allows entering `IP:2608` manually as a fallback.
- **TCP messages (Quantum → Meet Manager)**:
  - `<ASKSCHEDULE />` — requests full meet schedule (`<MEET>`), immediately
    followed by `<ASKRECORDS />`.
  - `<ASKRECORDS />` — requests record lists (`<RECORDLISTS>`).
  - `<ASKNAMES eventid="…" heatid="…" />` — requests `<STARTLIST>` for one
    heat (`eventid` + `heatid`), one event (`eventid` only), or whole meet
    (Quantum queues events and sends the next `<ASKNAMES>` after each
    `<STARTLIST>`).
  - `<SENDEVENTS><EVENTS><EVENT …><SWIMSTYLE …/><HEATS><HEAT heatid number status/></HEATS></EVENT></EVENTS></SENDEVENTS>`
    — reply to `<ASKEVENTS />`.
  - `<HEATRESULTS><HEAT heatid="…"><RESULTS><RESULT …><SPLITS><SPLIT …/></SPLITS></RESULT></RESULTS></HEAT></HEATRESULTS>`
    — reply to `<ASKRESULTS />` (`SplashOneWriteElem.FillInfo(TCPmode: true)`).
- **TCP messages (Meet Manager → Quantum)**:
  - `<MEET><SESSIONS><SESSION date number><ROUNDS>…</ROUNDS><EVENTS>…</EVENTS></SESSION></SESSIONS></MEET>`
    — Note: `SplashReadtcp.ProcessXmlInfo` resets `FirstHeatOffset = 0` and
    clears rounds, while `CreateHeatFromXmlHeat` subtracts 1 from
    `HEAT@number` (`n = number - 1`) to index into the round's heat label map.
    Include `<ROUNDS><ROUND round="…" roundtitle="…" roundone="…" heats="1 2 3 …"/></ROUNDS>`
    so Quantum displays 1-based heat numbers (`1, 2, 3…`) instead of `0, 1, 2…`.
  - `<STARTLIST><EVENTS><EVENT …><HEATS><HEAT heatid="…"><ENTRIES><ENTRY …><ATHLETE …/></ENTRY></ENTRIES></HEAT></HEATS></EVENT></EVENTS></STARTLIST>`
  - `<RECORDLISTS>…</RECORDLISTS>`
  - `<ASKEVENTS />`
  - `<ASKRESULTS eventid="…" heatid="…" />` (no reply if heat is not found).

### Daktronics OmniSport 2000

- Connects over genuine RS-232 serial (J5 RTD PORT / J6 RESULTS PORT), not
  USB or TCP natively. A USB-to-serial adapter cable bridges to a modern
  laptop (this is the "serial-to-USB cable" workflow used with Splash).
- Port/protocol selection (bidirectional "OmniSport 2000/6000" vs.
  unidirectional "CTS") is documented in Daktronics' public Operation Manual
  PDFs — more open than Quantum, since Daktronics wants third-party
  scoreboards/displays to integrate against it.
- Full byte-level framing is not fully self-explanatory from the manuals:
  hobbyists have published "decoding" writeups to work out the actual wire
  format, implying the public docs cover configuration but not a complete
  low-level spec.
- **Protocol spec**: The wire protocol (`SKORLED SWC - V1`,
  both RS-232 `9600,8,Even,2` and UDP port `5001`, framing, checksum, and
  all commands `004`/`100..184`/`200..209`/`900..902`) is documented in
  `docs/DAKTRONICS_OMNISPORT_2000_PROTOCOL.md` (pending live console verification).
- Conclusion: more tractable than Quantum if ever needed, but still not a
  clean public API — same "not worth building against" call for now.

## Decision

No value in investing further time reverse-engineering or building native
TCP/serial integrations for either console. Two supported paths cover the
real cases:

1. **Meets with a Daktronics/Omega or Swiss Timing Quantum console present**
   (touchpad timing available): use the existing meet-app ↔ Splash
   interworking — run real Splash Meet Manager against the console using its
   already-supported (if undocumented) interfaces, then move data between
   Splash and meet-app/team-app via the existing LXF round-trip (see root
   `CLAUDE.md` — meet setup / entries / results LXF exchange).

2. **Pool meets with no touchpads** (the common case for this app): use
   meet-app's own manual timing workflow — lane judges write down times,
   entered/averaged in meet-app, with the printed-sheet + camera photo-scan
   + OCR pipeline (`.claude/skills/ocr-scanning`, formerly "Timing Sheet OCR
   Scanning") handling capture and validation instead of a live console feed.

No code changes result from this — this is a scope decision, documented here
so the Quantum/OmniSport research isn't repeated later.
