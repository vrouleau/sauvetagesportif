// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

/**
 * Web UI for the Swiss Timing Quantum AQ simulator (DH Splash File + TCP/UDP).
 *
 * Usage (from packages/meet-app):
 *   npm run sim:quantum:ui
 *   npm run sim:quantum:ui -- --ui-port 5006 --folder C:\quantum --pool 50 --lanes 8
 *   npm run sim:quantum:ui -- --no-file   (TCP/UDP only)
 *   npm run sim:quantum:ui -- --no-tcp    (File only)
 */

import http from 'node:http'
import { QuantumSimulator } from '../src/main/quantumSim.ts'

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

const uiPort = numArg('--ui-port', 5006)
const folder = strArg('--folder', 'C:\\quantum')
const tcpPort = numArg('--tcp-port', 2608)
const udpListenPort = numArg('--udp-port', 2606)
const poolLength = numArg('--pool', 50) === 25 ? 25 : 50
const laneCount = Math.max(4, Math.min(10, numArg('--lanes', 8)))
const enableFile = !hasFlag('--no-file')
const enableTcp = !hasFlag('--no-tcp')

interface LogEntry {
  ts: string
  dir: 'TX' | 'RX' | 'SYS'
  msg: string
}

const logs: LogEntry[] = []
const sseClients = new Set<http.ServerResponse>()

function broadcast(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of sseClients) {
    res.write(payload)
  }
}

const sim = new QuantumSimulator({
  enableFile,
  folder,
  enableTcp,
  tcpPort,
  udpListenPort,
  poolLength,
  laneCount,
  onLog: (dir, msg) => {
    const entry: LogEntry = { ts: new Date().toLocaleTimeString(), dir, msg }
    logs.push(entry)
    if (logs.length > 300) logs.shift()
    console.log(`[${entry.ts}] [${dir}] ${msg}`)
    broadcast('log', entry)
  },
  onChange: () => {
    broadcast('state', sim.getSnapshot())
  },
})

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      if (!body.trim()) return resolve({})
      try { resolve(JSON.parse(body)) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Quantum AQ Simulator</title>
<style>
  :root {
    --bg: #d4d4d4;
    --panel: #ececec;
    --border-red: #b51f24;
    --border-gray: #9a9a9a;
    --btn-bg: #f4f4f4;
    --yellow-sel: #ffff00;
    --cyan-row: #d9ffff;
    --green-ok: #7ff07f;
    --green-badge: #1e9e2e;
    --red-lane: #e31919;
    --text: #111;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%;
    font-family: "Segoe UI", Tahoma, Arial, sans-serif;
    font-size: 13px;
    background: var(--bg);
    color: var(--text);
    overflow: hidden;
  }
  .app {
    display: flex; flex-direction: column; height: 100vh;
  }
  /* ── Header ─────────────────────────────────────────────── */
  .topbar {
    background: #dcdcdc;
    border-bottom: 1px solid #999;
    padding: 4px 10px 0 10px;
    display: flex; justify-content: space-between; align-items: flex-start;
  }
  .topbar-left { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .race-title {
    font-size: 26px; font-weight: 400; letter-spacing: -0.3px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .tabs { display: flex; gap: 18px; align-items: flex-end; margin-top: 2px; }
  .tab {
    font-size: 20px; color: #555; padding: 4px 10px 6px;
    cursor: pointer; border: 1px solid transparent; border-bottom: none;
    background: transparent; user-select: none;
  }
  .tab:hover { color: #111; }
  .tab.active {
    background: #f5f5f5; color: #111;
    border-color: #bbb; border-top-left-radius: 3px; border-top-right-radius: 3px;
  }
  .topbar-right { display: flex; align-items: center; gap: 10px; padding-top: 4px; }
  .status-pill {
    width: 68px; height: 32px; border-radius: 8px;
    background: #a5a5a5; border: 2px solid #888;
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 700; color: #fff;
  }
  .status-pill.live { background: #1e9e2e; border-color: #14701f; }
  .clock-badge {
    min-width: 96px; height: 32px; border-radius: 8px;
    background: #dc0000; border: 2px solid #900;
    color: #fff; font-family: Consolas, monospace;
    font-size: 14px; font-weight: 700;
    display: flex; align-items: center; justify-content: center; padding: 0 8px;
  }
  .home-btn {
    width: 38px; height: 38px; border-radius: 50%;
    background: #fff; border: 2px solid #b51f24;
    color: #b51f24; font-size: 18px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  /* ── Main Layout ────────────────────────────────────────── */
  .content { flex: 1; display: none; overflow: hidden; padding: 4px; gap: 6px; }
  .content.active { display: flex; }
  .left-col { flex: 1.55; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .right-col { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 320px; }
  .frame {
    border: 2px solid var(--border-red);
    background: #f5f5f5;
    display: flex; flex-direction: column;
    overflow: hidden;
  }
  /* ── DH2 Bar & Start Bar ────────────────────────────────── */
  .dh-row {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    padding: 2px 6px; background: #d4d4d4;
  }
  .dh-badge {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 1px 16px; border: 1px solid #444;
    background: #e57373; color: #111; font-weight: 600; font-size: 13px;
    border-radius: 2px;
  }
  .dh-badge.ok { background: #8cf08c; }
  .start-bar {
    display: grid; grid-template-columns: 110px 1fr 220px 150px 80px;
    align-items: center; gap: 8px;
    background: #d0d0d0;
    border: 2px solid #ffd400;
    padding: 4px 8px;
  }
  .start-state-box {
    background: #fff; border: 1px solid #b51f24; color: #c00;
    text-align: center; font-weight: 700; padding: 2px 6px; font-size: 13px;
  }
  .start-state-box.running { color: #0a7d1e; border-color: #0a7d1e; }
  .ha-label { font-size: 12px; font-weight: 700; color: #1c7d2c; cursor: pointer; margin-top: 2px; }
  .running-clock {
    font-size: 28px; font-weight: 700; font-family: Consolas, monospace;
    text-align: center;
  }
  .q-btn {
    background: #f5f5f5; border: 1px solid #777; padding: 3px 8px;
    cursor: pointer; font-size: 12px; font-weight: 600; border-radius: 2px;
    display: inline-flex; align-items: center; gap: 4px; justify-content: center;
  }
  .q-btn:hover { background: #e6e6e6; }
  .q-btn.armed { background: #b8f5b8; border-color: #1c7d2c; }
  .q-btn.primary { background: #1e7e34; color: #fff; border-color: #145523; }
  .q-btn.primary:hover { background: #19692c; }
  .q-btn.danger { background: #c62828; color: #fff; border-color: #8e0000; }
  .q-btn.warn { background: #f9a825; color: #111; border-color: #c17900; }
  .rec-box {
    font-size: 13px; font-weight: 600; color: #333; text-align: center;
    border-left: 1px solid #999; border-right: 1px solid #999; padding: 0 6px;
  }
  /* ── Pool Diagram ───────────────────────────────────────── */
  .pool-wrap { flex: 1.25; background: #fff; display: flex; flex-direction: column; }
  .pool-toolbar {
    display: flex; align-items: center; justify-content: space-between;
    padding: 3px 12px; background: #ececec; border-bottom: 1px solid #ccc; font-size: 12px;
  }
  .blind-box {
    background: #fff; border: 1px solid #b51f24; padding: 1px 10px;
    font-weight: 700; color: #222;
  }
  .pool-lanes {
    flex: 1; display: flex; flex-direction: column; justify-content: space-evenly;
    padding: 4px 10px; background: linear-gradient(90deg, #fff 0%, #fff 97%, #7ef27e 97%, #7ef27e 100%);
    overflow-y: auto;
  }
  .lane-row {
    display: grid; grid-template-columns: 30px 1fr 30px; align-items: center; gap: 6px;
    height: 28px; padding: 0 2px; border-bottom: 1px solid #d5e5e5;
  }
  .lane-row.alt { background: var(--cyan-row); }
  .lane-row.inactive { opacity: 0.45; }
  .lane-num {
    background: var(--red-lane); color: #fff; font-weight: 700;
    border: 1px solid #700; height: 24px; line-height: 22px; text-align: center;
    cursor: pointer; user-select: none;
  }
  .lane-num:hover { background: #ff3b3b; }
  .lane-mid {
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 10px; font-size: 12px; gap: 8px;
  }
  .lane-dots { display: flex; align-items: center; gap: 6px; font-family: Consolas, monospace; }
  .dot {
    width: 8px; height: 8px; border-radius: 50%; background: #222; display: inline-block;
  }
  .dot.hit { background: #1e9e2e; }
  .dot.late { background: #f57c00; }
  .dot.err { background: #d32f2f; }
  .lane-name-inline { font-weight: 600; color: #111; }
  .lane-time-inline { font-family: Consolas, monospace; font-weight: 700; color: #0a58ca; }
  .lane-time-inline.dns { color: #b71c1c; }
  .lane-time-inline.dsq { color: #b71c1c; }
  .lane-time-inline.late { color: #e65100; }
  /* ── Tables ─────────────────────────────────────────────── */
  .ath-wrap { flex: 1; }
  .tb {
    display: flex; align-items: center; gap: 4px; padding: 3px 6px;
    background: #e3e3e3; border-bottom: 1px solid #bbb; flex-wrap: wrap;
  }
  .grid-scroll { flex: 1; overflow: auto; background: #fff; }
  table.qgrid {
    width: 100%; border-collapse: collapse; font-size: 12px;
  }
  table.qgrid th {
    position: sticky; top: 0; background: #e8e8e8; border: 1px solid #ccc;
    padding: 3px 6px; text-align: left; font-weight: 600; z-index: 1;
  }
  table.qgrid td {
    border: 1px solid #eee; padding: 2px 6px; white-space: nowrap;
  }
  table.qgrid tr:nth-child(even) td { background: var(--cyan-row); }
  table.qgrid tr.selected td { background: var(--yellow-sel) !important; font-weight: 700; }
  table.qgrid tr:hover td { background: #fff3a0; cursor: pointer; }
  .right-events { flex: 1.25; }
  .right-heats { flex: 0.7; }
  .right-bottom { flex: 0.95; }
  .subtabs {
    display: flex; border-top: 1px solid #aaa; background: #dcdcdc;
  }
  .subtab {
    padding: 4px 12px; cursor: pointer; border-right: 1px solid #bbb; font-size: 12px;
  }
  .subtab.active { background: #fff; font-weight: 700; }
  .log-box {
    flex: 1; background: #14171a; color: #d0d7de;
    font-family: Consolas, monospace; font-size: 11px;
    padding: 6px 8px; overflow: auto; white-space: pre-wrap;
  }
  .log-TX { color: #79c0ff; }
  .log-RX { color: #7ee787; }
  .log-SYS { color: #f2cc60; }
  /* ── Config Pages ───────────────────────────────────────── */
  .page-card {
    background: #f5f5f5; border: 2px solid #999; padding: 16px;
    flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 14px;
  }
  .cfg-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px;
  }
  .cfg-box {
    background: #fff; border: 1px solid #bbb; padding: 12px; border-radius: 3px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .cfg-box h3 { margin: 0 0 4px; font-size: 14px; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  .field { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .field input[type="number"], .field input[type="text"], .field select {
    padding: 3px 6px; border: 1px solid #999; font-size: 13px; width: 150px;
  }
  textarea.xml-in {
    width: 100%; height: 180px; font-family: Consolas, monospace; font-size: 12px;
    border: 1px solid #999; padding: 6px;
  }
</style>
</head>
<body>
<div class="app">
  <!-- TOP BAR -->
  <div class="topbar">
    <div class="topbar-left">
      <div class="race-title" id="race-title">Quantum AQ Simulator — Waiting for start list</div>
      <div class="tabs">
        <div class="tab" data-tab="settings">Settings</div>
        <div class="tab" data-tab="ios">I/Os</div>
        <div class="tab" data-tab="poolcfg">Pool config.</div>
        <div class="tab" data-tab="pooltest">Pool test</div>
        <div class="tab active" data-tab="timing">Timing</div>
      </div>
    </div>
    <div class="topbar-right">
      <div class="status-pill" id="conn-pill">OFFLINE</div>
      <div class="clock-badge" id="tod-clock">--:--:--</div>
      <button class="home-btn" title="Timing view" onclick="switchTab('timing')">&#8962;</button>
    </div>
  </div>

  <!-- TIMING TAB -->
  <div class="content active" id="tab-timing">
    <div class="left-col">
      <div class="dh-row">
        <span class="dh-badge" id="dh-badge">DH2</span>
        <span style="font-size:12px;color:#444;" id="dh-detail">File + TCP ready</span>
      </div>
      <div class="start-bar">
        <div>
          <div class="start-state-box" id="start-state">READY</div>
          <div class="ha-label" id="ha-toggle" onclick="toggleHa()">HA OFF</div>
        </div>
        <div class="running-clock" id="run-clock">0.0</div>
        <div style="display:flex;flex-direction:column;gap:3px;">
          <button class="q-btn" id="arm-btn" onclick="post('/api/arm')">&#10003; Start armed</button>
          <button class="q-btn primary" onclick="post('/api/start-live')">&#9654; Start Live Race</button>
        </div>
        <div class="rec-box" id="rec-box">NO REC</div>
        <button class="q-btn" style="flex-direction:column;height:100%;" onclick="post('/api/next-heat')">
          <span style="font-size:10px;">NEXT</span><span>&#10145;</span>
        </button>
      </div>

      <!-- POOL LANES -->
      <div class="frame pool-wrap">
        <div class="pool-toolbar">
          <span id="pool-info">Pool: 50 m · 8 lanes</span>
          <span class="blind-box" id="blind-box">18s(8s)</span>
          <span style="cursor:pointer;" onclick="toggleEnd()">End: <b id="active-end">START</b> &#8644;</span>
        </div>
        <div class="pool-lanes" id="pool-lanes"></div>
      </div>

      <!-- ATHLETE RESULTS TABLE -->
      <div class="frame ath-wrap">
        <div class="tb">
          <button class="q-btn primary" onclick="post('/api/generate')">&#9889; Gen. Race</button>
          <button class="q-btn warn" onclick="post('/api/official')">&#10003; Official</button>
          <button class="q-btn" onclick="post('/api/clear')">Clear</button>
          <span style="margin-left:8px;font-size:11px;color:#555;" id="ath-summary"></span>
          <span style="flex:1;"></span>
          <button class="q-btn" onclick="toggleSel('DNS')" title="Toggle DNS on selected lane">DNS</button>
          <button class="q-btn" onclick="toggleSel('DSQ')" title="Toggle DSQ on selected lane">DSQ</button>
          <button class="q-btn" onclick="pressBtnSel(0)" title="Simulate manual button B1">B1</button>
          <button class="q-btn" onclick="pressBtnSel(1)" title="Simulate manual button B2">B2</button>
          <button class="q-btn" onclick="pressBtnSel(2)" title="Simulate manual button B3">B3</button>
        </div>
        <div class="grid-scroll">
          <table class="qgrid">
            <thead>
              <tr>
                <th>!</th><th>Lane</th><th>R. Time</th><th>Final</th>
                <th>B1</th><th>B2</th><th>B3</th><th>Splits</th><th>Name</th><th>Nat</th>
              </tr>
            </thead>
            <tbody id="ath-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- RIGHT SIDEBAR -->
    <div class="right-col">
      <div class="frame right-events">
        <div class="tb">
          <button class="q-btn primary" onclick="post('/api/ask-names')">&#8635; Refresh Meet</button>
          <button class="q-btn" onclick="switchTab('ios')">Upload XML</button>
          <button class="q-btn" onclick="post('/api/generate-all')">Gen. All Heats</button>
        </div>
        <div class="grid-scroll">
          <table class="qgrid">
            <thead>
              <tr><th>Evt</th><th>Hts</th><th>Rnd</th><th>Dist</th><th>Cat</th><th>Style</th><th>Hrs</th><th>Ord</th></tr>
            </thead>
            <tbody id="events-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="frame right-heats">
        <div class="tb">
          <button class="q-btn" onclick="post('/api/ask-heat')">Open / Reload</button>
          <button class="q-btn warn" onclick="post('/api/official')">Mark Official</button>
        </div>
        <div class="grid-scroll">
          <table class="qgrid">
            <thead>
              <tr><th>Heat</th><th>Nb swimmers</th><th>Status</th><th>Order</th></tr>
            </thead>
            <tbody id="heats-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="frame right-bottom">
        <div class="grid-scroll" id="rbot-schedule" style="display:flex;flex-direction:column;">
          <table class="qgrid">
            <thead><tr><th>Lane</th><th>Athlete</th><th>Club</th></tr></thead>
            <tbody id="sched-tbody"></tbody>
          </table>
        </div>
        <div class="log-box" id="rbot-printer" style="display:none;"></div>
        <div id="rbot-events" style="display:none;padding:10px;overflow:auto;">
          <p style="margin:0 0 8px;">Quick meet actions:</p>
          <button class="q-btn primary" onclick="post('/api/generate-all')">Generate random results for ALL heats</button>
        </div>
        <div class="subtabs">
          <div class="subtab" data-rbot="printer">Printer</div>
          <div class="subtab" data-rbot="events">Events</div>
          <div class="subtab active" data-rbot="schedule">Schedule</div>
        </div>
      </div>
    </div>
  </div>

  <!-- SETTINGS TAB -->
  <div class="content" id="tab-settings">
    <div class="page-card">
      <div class="cfg-grid">
        <div class="cfg-box">
          <h3>Result Generation</h3>
          <div class="field"><label>DNS probability (%)</label><input id="cfg-dns" type="number" min="0" max="100" step="1" /></div>
          <div class="field"><label>DSQ probability (%)</label><input id="cfg-dsq" type="number" min="0" max="100" step="1" /></div>
          <div class="field"><label>Late touchpad rate (%)</label><input id="cfg-late" type="number" min="0" max="100" step="1" /></div>
          <div class="field"><label>Manual backup buttons</label>
            <select id="cfg-btns"><option value="0">0</option><option value="1">1</option><option value="2">2</option><option value="3">3</option></select>
          </div>
          <div class="field"><label>Include reaction times</label><input id="cfg-rt" type="checkbox" /></div>
          <div class="field"><label>Pace variance (±%)</label><input id="cfg-var" type="number" min="0" max="25" step="0.5" /></div>
          <div class="field"><label>Button jitter (±s)</label><input id="cfg-jit" type="number" min="0" max="1" step="0.02" /></div>
          <button class="q-btn primary" onclick="saveGenConfig()">Save Settings</button>
        </div>
        <div class="cfg-box">
          <h3>Bulk Simulation</h3>
          <p style="margin:0;color:#444;">Generate realistic times, splits, manual buttons (B1–B3), reaction times, DNS, DSQ, and late-pad anomalies for every heat in the loaded meet.</p>
          <button class="q-btn primary" onclick="post('/api/generate-all')">Generate All Heats</button>
          <button class="q-btn" onclick="post('/api/clear-all')">Clear All Results</button>
        </div>
      </div>
    </div>
  </div>

  <!-- I/Os TAB -->
  <div class="content" id="tab-ios">
    <div class="page-card">
      <div class="cfg-grid">
        <div class="cfg-box">
          <h3>DH Splash (File)</h3>
          <div class="field"><label>Enabled</label><input id="io-file-en" type="checkbox" /></div>
          <div class="field"><label>Exchange folder</label><input id="io-file-dir" type="text" style="width:200px;" /></div>
          <div style="display:flex;gap:6px;">
            <button class="q-btn primary" onclick="saveIoConfig()">Apply</button>
            <button class="q-btn" onclick="post('/api/ask-names')">Refresh Meet</button>
            <button class="q-btn" onclick="post('/api/ask-heat')">Refresh Heat</button>
          </div>
        </div>
        <div class="cfg-box">
          <h3>DH Splash TCP</h3>
          <div class="field"><label>Enabled</label><input id="io-tcp-en" type="checkbox" /></div>
          <div class="field"><label>TCP Port</label><input id="io-tcp-port" type="number" /></div>
          <div class="field"><label>UDP KeepAlive Port</label><input id="io-udp-port" type="number" /></div>
          <div style="display:flex;gap:6px;">
            <button class="q-btn primary" onclick="saveIoConfig()">Apply</button>
            <button class="q-btn" onclick="post('/api/ask-names')">Ask Schedule+Names</button>
            <button class="q-btn" onclick="post('/api/ask-records')">Ask Records</button>
          </div>
        </div>
      </div>
      <div class="cfg-box">
        <h3>Upload / Paste Meet Structure XML (&lt;STARTLIST&gt; or &lt;MEET&gt; or &lt;RECORDLISTS&gt;)</h3>
        <input type="file" accept=".xml,.txt" id="xml-file" onchange="loadXmlFile(this)" />
        <textarea class="xml-in" id="xml-paste" placeholder="Paste <STARTLIST>...</STARTLIST> or <MEET>...</MEET> XML here..."></textarea>
        <div><button class="q-btn primary" onclick="uploadXml()">Import XML</button></div>
      </div>
    </div>
  </div>

  <!-- POOL CONFIG TAB -->
  <div class="content" id="tab-poolcfg">
    <div class="page-card">
      <div class="cfg-box" style="max-width:420px;">
        <h3>Pool Configuration</h3>
        <div class="field"><label>Pool length (m)</label>
          <select id="pc-len"><option value="25">25 m</option><option value="50">50 m</option></select>
        </div>
        <div class="field"><label>Active lanes</label>
          <select id="pc-lanes"><option value="6">6 lanes</option><option value="8">8 lanes</option><option value="10">10 lanes</option></select>
        </div>
        <button class="q-btn primary" onclick="savePoolConfig()">Apply Pool Config</button>
      </div>
    </div>
  </div>

  <!-- POOL TEST TAB -->
  <div class="content" id="tab-pooltest">
    <div class="page-card">
      <div class="cfg-box">
        <h3>Pulse Test (Active Heat)</h3>
        <p style="margin:0;color:#444;">Trigger a manual touchpad or backup button pulse on any lane during a live race (or simulate B1–B3 jitter after generating a race).</p>
        <div id="pooltest-lanes" style="display:flex;flex-direction:column;gap:6px;margin-top:8px;"></div>
      </div>
    </div>
  </div>
</div>

<script>
let state = null;
let selectedLane = null;
let clockBaseMs = 0;
let clockBaseElapsed = 0;

function switchTab(id) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === id));
  document.querySelectorAll('.content').forEach(c => c.classList.toggle('active', c.id === 'tab-' + id));
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

document.querySelectorAll('.subtab').forEach(st => st.addEventListener('click', () => {
  const k = st.dataset.rbot;
  document.querySelectorAll('.subtab').forEach(x => x.classList.toggle('active', x.dataset.rbot === k));
  document.getElementById('rbot-schedule').style.display = k === 'schedule' ? 'flex' : 'none';
  document.getElementById('rbot-printer').style.display = k === 'printer' ? 'block' : 'none';
  document.getElementById('rbot-events').style.display = k === 'events' ? 'block' : 'none';
}));

async function post(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

function fmtShort(secs) {
  if (secs == null) return '';
  const cs = Math.round(secs * 100);
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return m > 0 ? m + ':' + String(s).padStart(2,'0') + '.' + String(c).padStart(2,'0') : s + '.' + String(c).padStart(2,'0');
}

function fmtQuantumClock(secs) {
  if (!secs || secs <= 0) return '0.0';
  const m = Math.floor(secs / 60);
  const r = secs % 60;
  return m > 0 ? m + ':' + r.toFixed(1).padStart(4, '0') : r.toFixed(1);
}

function toggleHa() { post('/api/ha', { enabled: !state?.haEnabled }); }
function toggleEnd() { post('/api/end', { end: state?.activeEnd === 'start' ? 'turn' : 'start' }); }
function toggleSel(status) { if (selectedLane != null) post('/api/lane-status', { lane: selectedLane, status }); }
function pressBtnSel(idx) { if (selectedLane != null) post('/api/button', { lane: selectedLane, button: idx }); }

function saveGenConfig() {
  post('/api/config/gen', {
    dnsRate: Number(document.getElementById('cfg-dns').value) / 100,
    dsqRate: Number(document.getElementById('cfg-dsq').value) / 100,
    latePadRate: Number(document.getElementById('cfg-late').value) / 100,
    buttonCount: Number(document.getElementById('cfg-btns').value),
    includeReaction: document.getElementById('cfg-rt').checked,
    paceVariancePct: Number(document.getElementById('cfg-var').value),
    buttonJitterSecs: Number(document.getElementById('cfg-jit').value),
  });
}

function saveIoConfig() {
  post('/api/config/io', {
    enableFile: document.getElementById('io-file-en').checked,
    folder: document.getElementById('io-file-dir').value,
    enableTcp: document.getElementById('io-tcp-en').checked,
    tcpPort: Number(document.getElementById('io-tcp-port').value),
    udpListenPort: Number(document.getElementById('io-udp-port').value),
  });
}

function savePoolConfig() {
  post('/api/config/pool', {
    poolLength: Number(document.getElementById('pc-len').value),
    laneCount: Number(document.getElementById('pc-lanes').value),
  });
}

function loadXmlFile(input) {
  const f = input.files?.[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    const bytes = new Uint8Array(r.result);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('windows-1252').decode(bytes); }
    document.getElementById('xml-paste').value = text;
  };
  r.readAsArrayBuffer(f);
}

async function uploadXml() {
  const xml = document.getElementById('xml-paste').value;
  if (!xml.trim()) return;
  const res = await post('/api/import-xml', { xml });
  alert('Imported ' + res.type + ' (' + res.count + ')');
  switchTab('timing');
}

function render(s) {
  state = s;
  clockBaseMs = Date.now();
  clockBaseElapsed = s.elapsedSecs || 0;

  const ev = s.activeEvent;
  const h = s.activeHeat;
  const hr = s.activeResults;

  // Title
  if (ev && h) {
    const rndLabel = ev.round === 'FIN' ? 'Final' : ev.round === 'PRE' ? 'Prelim' : ev.round === 'TIM' ? 'Timed Final' : ev.round === 'SEM' ? 'Semi' : ev.round;
    const distLabel = ev.relayCount > 1 ? ev.relayCount + 'x' + ev.distance + ' m' : ev.distance + ' m';
    document.getElementById('race-title').textContent =
      ev.eventNumber + '-' + h.heatNumber + '/' + ev.heats.length + ': ' +
      ev.gender + ' - ' + distLabel + ' ' + ev.swimstyleCode + ' - ' + rndLabel;
  } else {
    document.getElementById('race-title').textContent = 'Quantum AQ Simulator — Waiting for start list';
  }

  // Connection badge
  const connected = s.transports.fileHostConnected || s.transports.tcpClients > 0;
  const dh = document.getElementById('dh-badge');
  dh.classList.toggle('ok', connected);
  const pill = document.getElementById('conn-pill');
  pill.classList.toggle('live', connected);
  pill.textContent = connected ? 'LINK OK' : 'IDLE';
  document.getElementById('dh-detail').textContent =
    (s.transports.enableFile ? 'File: ' + s.transports.folder + (s.transports.fileHostConnected ? ' (OK)' : '') : '') +
    (s.transports.enableFile && s.transports.enableTcp ? '  |  ' : '') +
    (s.transports.enableTcp ? 'TCP :' + s.transports.tcpPort + ' (' + s.transports.tcpClients + ' client)' : '');

  // Start bar
  const sb = document.getElementById('start-state');
  sb.textContent = s.raceRunning ? 'RUNNING' : (h?.status === 'O' ? 'OFFICIAL' : (s.startArmed ? 'ARMED' : 'STOPPED'));
  sb.classList.toggle('running', s.raceRunning);
  document.getElementById('arm-btn').classList.toggle('armed', s.startArmed);
  document.getElementById('ha-toggle').textContent = s.haEnabled ? 'HA ON' : 'HA OFF';
  document.getElementById('rec-box').textContent = s.matchedRecord ? 'REC ' + fmtShort(s.matchedRecord.swimtimeSecs) : 'NO REC';
  document.getElementById('pool-info').textContent = 'Pool: ' + s.poolLength + ' m · ' + s.laneCount + ' lanes';
  document.getElementById('active-end').textContent = s.activeEnd.toUpperCase();

  // Pool lanes 0..9
  const lanesEl = document.getElementById('pool-lanes');
  const entryMap = {};
  if (h) for (const e of h.entries) entryMap[e.lane] = e;
  let laneHtml = '';
  for (let lane = 0; lane <= 9; lane++) {
    const ent = entryMap[lane];
    const lr = hr?.results?.[lane];
    const alt = lane >= 4 && lane <= 7 ? ' alt' : '';
    const inactive = !ent ? ' inactive' : '';
    const btnDots = [0,1,2].map(i => '<span class="dot ' + (lr?.backuptimes?.[i] ? 'hit' : '') + '"></span>').join('');
    let tHtml = '';
    if (lr) {
      if (lr.status === 'DNS') tHtml = '<span class="lane-time-inline dns">DNS</span>';
      else if (lr.status === 'DSQ') tHtml = '<span class="lane-time-inline dsq">DSQ ' + fmtShort(lr.swimtimeSecs) + '</span>';
      else if (lr.swimtimeSecs != null) tHtml = '<span class="lane-time-inline' + (lr.latePad ? ' late' : '') + '">' + fmtShort(lr.swimtimeSecs) + (lr.latePad ? ' (!)' : '') + '</span>';
    }
    const nameStr = ent ? (ent.firstName ? ent.firstName + ' ' : '') + ent.lastName + ' (' + ent.clubCode + ')' : '';
    laneHtml += '<div class="lane-row' + alt + inactive + '">' +
      '<div class="lane-num" onclick="post(\\'/api/touch\\',{lane:' + lane + '})" title="Trigger touchpad L' + lane + '">' + lane + '</div>' +
      '<div class="lane-mid">' +
        '<span class="lane-dots">' + (lr?.splits?.length || 0) + ' ' + btnDots + '</span>' +
        '<span class="lane-name-inline">' + nameStr + '</span>' +
        '<span>' + tHtml + '</span>' +
      '</div>' +
      '<div class="lane-num" onclick="post(\\'/api/touch\\',{lane:' + lane + '})">' + lane + '</div>' +
    '</div>';
  }
  lanesEl.innerHTML = laneHtml;

  // Athletes table
  const athBody = document.getElementById('ath-tbody');
  if (!h || !h.entries.length) {
    athBody.innerHTML = '<tr><td colspan="10" style="color:#666;padding:8px;">No athletes in active heat. Connect Meet/Splash or upload XML.</td></tr>';
  } else {
    athBody.innerHTML = h.entries.map(e => {
      const lr = hr?.results?.[e.lane];
      const sel = selectedLane === e.lane ? ' class="selected"' : '';
      const flag = lr?.status || (lr?.latePad ? '!' : '');
      const rt = lr?.reactionSecs != null ? (lr.reactionSecs >= 0 ? '+' : '') + lr.reactionSecs.toFixed(2) : '--';
      const fin = lr?.status === 'DNS' ? 'DNS' : (lr?.swimtimeSecs != null ? fmtShort(lr.swimtimeSecs) : '--');
      const b1 = lr?.backupSecs?.[0] != null ? fmtShort(lr.backupSecs[0]) : '';
      const b2 = lr?.backupSecs?.[1] != null ? fmtShort(lr.backupSecs[1]) : '';
      const b3 = lr?.backupSecs?.[2] != null ? fmtShort(lr.backupSecs[2]) : '';
      const sps = lr?.splits?.map(sp => sp.distance + ':' + fmtShort(sp.secs)).join(' ') || '';
      const nm = (e.firstName ? e.firstName + ' ' : '') + e.lastName;
      return '<tr' + sel + ' onclick="selectedLane=' + e.lane + ';render(state)">' +
        '<td>' + flag + '</td><td>' + e.lane + '</td><td>' + rt + '</td><td><b>' + fin + '</b></td>' +
        '<td>' + b1 + '</td><td>' + b2 + '</td><td>' + b3 + '</td><td>' + sps + '</td>' +
        '<td>' + nm + '</td><td>' + e.clubCode + '</td></tr>';
    }).join('');
  }
  document.getElementById('ath-summary').textContent = h ? h.entries.length + ' athletes · Status: ' + h.status : '';

  // Events table
  document.getElementById('events-tbody').innerHTML = s.events.map(e => {
    const sel = e.eventId === s.activeEventId ? ' class="selected"' : '';
    const firstHeat = e.heats[0]?.heatId ?? 0;
    const distLabel = e.relayCount > 1 ? e.relayCount + 'x' + e.distance + ' m' : e.distance + ' m';
    return '<tr' + sel + ' onclick="post(\\'/api/select\\',{eventId:' + e.eventId + ',heatId:' + firstHeat + '})">' +
      '<td>' + e.eventNumber + '</td><td>' + e.heats.length + '</td><td>' + e.round + '</td>' +
      '<td>' + distLabel + '</td><td>' + e.gender + '</td><td>' + e.swimstyleCode + '</td>' +
      '<td>' + (e.daytime || '') + '</td><td>' + e.order + '</td></tr>';
  }).join('');

  // Heats table
  document.getElementById('heats-tbody').innerHTML = (ev?.heats || []).map(x => {
    const sel = x.heatId === s.activeHeatId ? ' class="selected"' : '';
    const nb = x.entryCount ?? x.entries?.length ?? 0;
    return '<tr' + sel + ' onclick="post(\\'/api/select\\',{eventId:' + ev.eventId + ',heatId:' + x.heatId + '})">' +
      '<td>' + x.heatNumber + '</td><td>' + nb + ' Swimmers</td><td>' + x.status + '</td><td>' + x.order + '</td></tr>';
  }).join('');

  // Schedule preview
  let scHtml = '';
  for (let lane = 0; lane <= 9; lane++) {
    const ent = entryMap[lane];
    scHtml += '<tr><td>' + lane + '</td><td>' + (ent ? (ent.firstName ? ent.firstName + ' ' : '') + ent.lastName : '') + '</td><td>' + (ent?.clubCode || '') + '</td></tr>';
  }
  document.getElementById('sched-tbody').innerHTML = scHtml;

  // Populate config inputs only if not focused
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
  const setChk = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.checked = v; };
  setVal('cfg-dns', Math.round(s.genConfig.dnsRate * 100));
  setVal('cfg-dsq', Math.round(s.genConfig.dsqRate * 100));
  setVal('cfg-late', Math.round(s.genConfig.latePadRate * 100));
  setVal('cfg-btns', String(s.genConfig.buttonCount));
  setChk('cfg-rt', !!s.genConfig.includeReaction);
  setVal('cfg-var', s.genConfig.paceVariancePct);
  setVal('cfg-jit', s.genConfig.buttonJitterSecs);
  setChk('io-file-en', !!s.transports.enableFile);
  setVal('io-file-dir', s.transports.folder);
  setChk('io-tcp-en', !!s.transports.enableTcp);
  setVal('io-tcp-port', s.transports.tcpPort);
  setVal('io-udp-port', s.transports.udpListenPort);
  setVal('pc-len', String(s.poolLength));
  setVal('pc-lanes', String(s.laneCount));

  // Pool test buttons
  const ptEl = document.getElementById('pooltest-lanes');
  ptEl.innerHTML = (h?.entries || []).map(e =>
    '<div style="display:flex;align-items:center;gap:6px;">' +
    '<b style="width:60px;">Lane ' + e.lane + '</b>' +
    '<button class="q-btn" onclick="post(\\'/api/touch\\',{lane:' + e.lane + '})">Touchpad</button>' +
    '<button class="q-btn" onclick="post(\\'/api/button\\',{lane:' + e.lane + ',button:0})">B1</button>' +
    '<button class="q-btn" onclick="post(\\'/api/button\\',{lane:' + e.lane + ',button:1})">B2</button>' +
    '<button class="q-btn" onclick="post(\\'/api/button\\',{lane:' + e.lane + ',button:2})">B3</button>' +
    '</div>'
  ).join('') || '<span style="color:#666;">Load a heat first.</span>';
}

function appendLog(entry) {
  const box = document.getElementById('rbot-printer');
  const div = document.createElement('div');
  div.className = 'log-' + entry.dir;
  div.textContent = '[' + entry.ts + '] [' + entry.dir + '] ' + entry.msg;
  box.appendChild(div);
  while (box.children.length > 250) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

setInterval(() => {
  document.getElementById('tod-clock').textContent = new Date().toLocaleTimeString();
  if (state?.raceRunning) {
    const secs = clockBaseElapsed + (Date.now() - clockBaseMs) / 1000;
    document.getElementById('run-clock').textContent = fmtQuantumClock(secs);
  }
}, 100);

const es = new EventSource('/api/events');
es.addEventListener('state', (e) => render(JSON.parse(e.data)));
es.addEventListener('log', (e) => appendLog(JSON.parse(e.data)));
fetch('/api/state').then(r => r.json()).then(render);
</script>
</body>
</html>`

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${uiPort}`)

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(HTML)
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(sim.getSnapshot()))
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    sseClients.add(res)
    for (const entry of logs.slice(-80)) {
      res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`)
    }
    res.write(`event: state\ndata: ${JSON.stringify(sim.getSnapshot())}\n\n`)
    req.on('close', () => sseClients.delete(res))
    return
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req)
    const json = (obj: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(obj))
    }

    switch (url.pathname) {
      case '/api/select':
        sim.selectHeat(Number(body.eventId), Number(body.heatId))
        return json({ ok: true })
      case '/api/next-heat':
        sim.nextHeat()
        return json({ ok: true })
      case '/api/arm':
        sim.armStart()
        return json({ ok: true })
      case '/api/ha':
        sim.setHaEnabled(Boolean(body.enabled))
        return json({ ok: true })
      case '/api/end':
        sim.setActiveEnd(body.end === 'turn' ? 'turn' : 'start')
        return json({ ok: true })
      case '/api/start-live':
        sim.startLiveRace()
        return json({ ok: true })
      case '/api/touch':
        sim.triggerLaneTouch(Number(body.lane))
        return json({ ok: true })
      case '/api/button':
        sim.triggerBackupButton(Number(body.lane), Math.max(0, Math.min(2, Number(body.button))) as 0 | 1 | 2)
        return json({ ok: true })
      case '/api/lane-status':
        sim.toggleLaneStatus(Number(body.lane), String(body.status || '') as '' | 'DNS' | 'DNF' | 'DSQ')
        return json({ ok: true })
      case '/api/generate':
        return json({ ok: true, data: sim.generateResultsForHeat() })
      case '/api/generate-all': {
        let count = 0
        for (const ev of sim.getEvents()) {
          for (const h of ev.heats) {
            sim.generateResultsForHeat(ev.eventId, h.heatId)
            count++
          }
        }
        return json({ ok: true, count })
      }
      case '/api/clear':
        sim.clearHeatResults()
        return json({ ok: true })
      case '/api/clear-all':
        for (const ev of sim.getEvents()) {
          for (const h of ev.heats) sim.clearHeatResults(h.heatId)
        }
        return json({ ok: true })
      case '/api/official':
        sim.markOfficial()
        return json({ ok: true })
      case '/api/ask-names':
        sim.requestFullStartList()
        return json({ ok: true })
      case '/api/ask-heat':
        sim.requestHeatStartList()
        return json({ ok: true })
      case '/api/ask-records':
        sim.requestRecords()
        return json({ ok: true })
      case '/api/import-xml':
        return json({ ok: true, ...sim.importXml(String(body.xml || '')) })
      case '/api/config/gen':
        sim.setGenConfig(body)
        return json({ ok: true })
      case '/api/config/pool':
        sim.setPoolLength(Number(body.poolLength) === 25 ? 25 : 50)
        sim.setLaneCount(Number(body.laneCount) || 8)
        return json({ ok: true })
      case '/api/config/io':
        await sim.reconfigure({
          enableFile: body.enableFile !== undefined ? Boolean(body.enableFile) : undefined,
          folder: body.folder !== undefined ? String(body.folder) : undefined,
          enableTcp: body.enableTcp !== undefined ? Boolean(body.enableTcp) : undefined,
          tcpPort: body.tcpPort !== undefined ? Number(body.tcpPort) : undefined,
          udpListenPort: body.udpListenPort !== undefined ? Number(body.udpListenPort) : undefined,
        })
        return json({ ok: true })
    }
  }

  res.writeHead(404)
  res.end('Not found')
})

async function main() {
  await sim.start()
  server.listen(uiPort, '0.0.0.0', () => {
    console.log(`Quantum AQ Simulator Web UI: http://0.0.0.0:${uiPort} (http://localhost:${uiPort})`)
    if (enableFile) console.log(`  DH Splash File: ${folder}`)
    if (enableTcp)  console.log(`  DH Splash TCP:  :${tcpPort}  (UDP KEEPALIVE :${udpListenPort})`)
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
