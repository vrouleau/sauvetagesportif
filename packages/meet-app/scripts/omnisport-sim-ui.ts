// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

/**
 * Web UI for the Daktronics OmniSport 2000e UDP/Serial emulator.
 *
 * Usage (from packages/meet-app):
 *   npm run sim:omnisport:ui
 *   npm run sim:omnisport:ui -- --splash
 *   npm run sim:omnisport:ui -- --ui-port 5005 --lanes 8
 */

import http from 'node:http'
import { OmnisportSimulator, type SimHeatData } from '../src/main/omnisportSim.ts'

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
const uiPort = numArg('--ui-port', 5005)
const verbose = hasFlag('--verbose') || splashMode || Boolean(serialPath)

const logs: string[] = []
const sseClients = new Set<http.ServerResponse>()

let currentEvent = 1
let currentHeat = 1
let currentRound = 'FIN'
let lastHeatData: SimHeatData | null = null

function broadcast(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of sseClients) {
    res.write(payload)
  }
}

const sim = new OmnisportSimulator({
  serialPath: serialPath || undefined,
  listenHost,
  listenPort,
  replyHost,
  replyPort,
  laneCount,
  verbose,
  onLog: (msg) => {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`
    logs.push(line)
    if (logs.length > 200) logs.shift()
    console.log(msg)
    broadcast('log', line)
    broadcastState()
  },
})

function roundSubFromArg(round?: string): string | undefined {
  if (!round) return undefined
  switch (round.toUpperCase()) {
    case 'FIN': return 'F'
    case 'SEM': return 'S'
    default:    return ' '
  }
}

function getState() {
  return {
    currentEvent,
    currentHeat,
    currentRound,
    lastHeatData,
    stats: sim.getStats(),
    schedule: sim.getSchedule(),
    startLists: sim.getStartLists(),
    connection: {
      mode: serialPath ? `SERIAL ${serialPath}` : `UDP ${listenHost}:${listenPort}`,
      reply: serialPath ? '' : `${replyHost}:${replyPort}`,
      splashMode,
    },
  }
}

function broadcastState() {
  broadcast('state', getState())
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      if (!body.trim()) return resolve({})
      try {
        resolve(JSON.parse(body))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>OmniSport 2000e Timing Console Simulator</title>
<style>
  :root {
    --alu-light: #e5e8ec;
    --alu-mid: #cfd5dc;
    --alu-dark: #9aa3ae;
    --bezel: #22262b;
    --lcd-bg: #79b82a;
    --lcd-fg: #132205;
    --lcd-dim: #4c7816;
    --key-bg: #f4f6f8;
    --key-border: #8b95a1;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #181c22;
    color: #e6edf3;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 20px;
  }
  .console-wrap {
    width: 100%;
    max-width: 1060px;
    background: linear-gradient(180deg, var(--alu-light) 0%, var(--alu-mid) 45%, var(--alu-dark) 100%);
    border-radius: 12px;
    padding: 14px 18px 20px;
    box-shadow: 0 20px 50px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.8);
    border: 2px solid #59616b;
    color: #1c2026;
  }
  .top-bezel {
    background: var(--bezel);
    border-radius: 8px;
    padding: 12px 14px;
    display: grid;
    grid-template-columns: 1fr 1fr 1.15fr 200px;
    gap: 12px;
    align-items: stretch;
    box-shadow: inset 0 2px 6px rgba(0,0,0,0.7);
  }
  .lcd-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .lane-nums {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    color: #d0d7de;
    font-size: 11px;
    font-weight: 700;
    text-align: center;
    letter-spacing: 0.5px;
  }
  .lcd {
    background: var(--lcd-bg);
    color: var(--lcd-fg);
    font-family: "Courier New", Courier, monospace;
    font-weight: 700;
    border-radius: 4px;
    padding: 8px 10px;
    border: 2px solid #101316;
    box-shadow: inset 0 2px 6px rgba(0,0,0,0.35);
    min-height: 62px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .lcd-lanes {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    column-gap: 8px;
    text-align: center;
    font-size: 13px;
    line-height: 1.35;
  }
  .lcd-main {
    font-size: 15px;
    line-height: 1.4;
    white-space: pre;
  }
  .brand-panel {
    background: linear-gradient(180deg, #d7dce2 0%, #b7bfc9 100%);
    border-radius: 6px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    text-align: center;
    border: 1px solid #444b54;
  }
  .brand-title {
    font-weight: 900;
    font-size: 14px;
    letter-spacing: 0.6px;
    line-height: 1.1;
  }
  .brand-sub {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 1px;
    margin-top: 3px;
    color: #2f363d;
  }
  .deck {
    margin-top: 14px;
    display: grid;
    grid-template-columns: 1.3fr 1fr 190px;
    gap: 14px;
    align-items: stretch;
  }
  .keypad-panel {
    background: #d9dee4;
    border: 1px solid #8a939e;
    border-radius: 8px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .panel-label {
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: #49525c;
  }
  .btn-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
  }
  .btn-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  button.key {
    background: linear-gradient(180deg, #ffffff 0%, #e1e6ec 100%);
    border: 1px solid var(--key-border);
    border-bottom-width: 3px;
    border-radius: 5px;
    padding: 9px 6px;
    font-size: 11px;
    font-weight: 800;
    color: #1f2328;
    cursor: pointer;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    transition: transform 0.05s;
  }
  button.key:active {
    transform: translateY(1px);
    border-bottom-width: 2px;
  }
  button.key.green {
    background: linear-gradient(180deg, #34c759 0%, #1e8e3e 100%);
    color: #fff;
    border-color: #146c2e;
  }
  button.key.yellow {
    background: linear-gradient(180deg, #ffd60a 0%, #e0a800 100%);
    color: #1c2026;
    border-color: #9e7600;
  }
  button.key.red {
    background: linear-gradient(180deg, #ff453a 0%, #c92a2a 100%);
    color: #fff;
    border-color: #8f1d1d;
  }
  button.key.blue {
    background: linear-gradient(180deg, #3b82f6 0%, #1d4ed8 100%);
    color: #fff;
    border-color: #1e3a8a;
  }
  .dak-side {
    background: linear-gradient(180deg, #cfd5dc 0%, #aeb7c2 100%);
    border: 1px solid #7f8894;
    border-radius: 8px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: center;
    text-align: center;
  }
  .dak-logo {
    font-size: 38px;
    font-weight: 900;
    font-style: italic;
    color: #1c2026;
    line-height: 1;
  }
  .conn-badge {
    font-size: 11px;
    font-weight: 700;
    background: #22262b;
    color: #79b82a;
    padding: 6px 8px;
    border-radius: 4px;
    width: 100%;
    word-break: break-all;
  }
  .controls-row {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    font-size: 12px;
    font-weight: 700;
  }
  .controls-row select, .controls-row input {
    padding: 4px 6px;
    border-radius: 4px;
    border: 1px solid #8b95a1;
    font-size: 12px;
    font-weight: 700;
    background: #fff;
    color: #1c2026;
  }
  .lower-panels {
    width: 100%;
    max-width: 1060px;
    display: grid;
    grid-template-columns: 1.2fr 1fr;
    gap: 16px;
  }
  .card {
    background: #22272e;
    border: 1px solid #373e47;
    border-radius: 8px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card h3 {
    margin: 0;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.7px;
    color: #8b949e;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
  }
  th, td {
    text-align: left;
    padding: 6px 8px;
    border-bottom: 1px solid #30363d;
  }
  th { color: #8b949e; font-size: 11px; text-transform: uppercase; }
  .log-box {
    background: #0d1117;
    border: 1px solid #30363d;
    border-radius: 6px;
    padding: 10px;
    font-family: "Courier New", Courier, monospace;
    font-size: 12px;
    height: 260px;
    overflow-y: auto;
    color: #7ee787;
    white-space: pre-wrap;
  }
  .sched-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sched-chip {
    background: #2d333b;
    border: 1px solid #444c56;
    color: #adbac7;
    border-radius: 4px;
    padding: 4px 8px;
    font-size: 12px;
    cursor: pointer;
  }
  .sched-chip.active {
    background: #1f6feb;
    border-color: #388bfd;
    color: #fff;
  }
  @media (max-width: 900px) {
    .top-bezel, .deck, .lower-panels { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>

<div class="console-wrap">
  <div class="top-bezel">
    <div class="lcd-group">
      <div class="lane-nums"><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span></div>
      <div class="lcd"><div class="lcd-lanes" id="lcd-1-5"></div></div>
    </div>
    <div class="lcd-group">
      <div class="lane-nums"><span>6</span><span>7</span><span>8</span><span>9</span><span>10</span></div>
      <div class="lcd"><div class="lcd-lanes" id="lcd-6-10"></div></div>
    </div>
    <div class="lcd-group">
      <div class="lane-nums" style="grid-template-columns:1fr;text-align:left;"><span>CONSOLE STATUS</span></div>
      <div class="lcd"><div class="lcd-main" id="lcd-main">OMNI1  RT:00:00.0\nE:001  H:01  FIN</div></div>
    </div>
    <div class="brand-panel">
      <div class="brand-title">OMNISPORT<br/>2000e</div>
      <div class="brand-sub">TIMING CONSOLE</div>
    </div>
  </div>

  <div class="deck">
    <div class="keypad-panel">
      <div class="panel-label">Event / Heat &amp; Race Control</div>
      <div class="btn-grid">
        <button class="key" onclick="stepEvent(-1)">Prev Event</button>
        <button class="key" onclick="stepEvent(1)">Next Event</button>
        <button class="key" onclick="stepHeat(-1)">Prev Heat</button>
        <button class="key" onclick="stepHeat(1)">Next Heat</button>
      </div>
      <div class="btn-grid">
        <button class="key green" onclick="runRace()">Generate Results</button>
        <button class="key yellow" onclick="selectHeat()">Store / Send Heat</button>
        <button class="key blue" onclick="sendPing()">Ping</button>
        <button class="key red" onclick="resetDisplay()">Reset</button>
      </div>
      <div class="controls-row">
        <label>Ev <input type="number" id="ev-input" min="1" value="1" style="width:56px" onchange="jumpToInputs()" /></label>
        <label>Ht <input type="number" id="ht-input" min="1" value="1" style="width:56px" onchange="jumpToInputs()" /></label>
        <label>Round
          <select id="round-select" onchange="jumpToInputs()">
            <option value="FIN">FIN</option>
            <option value="PRE">PRE</option>
            <option value="SEM">SEM</option>
            <option value="TIM">TIM</option>
          </select>
        </label>
        <label>DQ Lane
          <select id="dq-select">
            <option value="">None</option>
            <option value="1">L1</option><option value="2">L2</option><option value="3">L3</option>
            <option value="4">L4</option><option value="5">L5</option><option value="6">L6</option>
            <option value="7">L7</option><option value="8">L8</option><option value="9">L9</option>
            <option value="10">L10</option>
          </select>
        </label>
        <label>Lanes
          <select id="lanes-select" onchange="setLanes(this.value)">
            <option value="auto">Auto (8-10)</option>
            <option value="6">6</option>
            <option value="8">8</option>
            <option value="10">10</option>
          </select>
        </label>
        <label>Pool
          <select id="pool-select" onchange="setPool(this.value)">
            <option value="50">50m</option>
            <option value="25">25m</option>
          </select>
        </label>
      </div>
    </div>

    <div class="keypad-panel">
      <div class="panel-label">Uploaded Schedule (Click to Select)</div>
      <div class="sched-list" id="sched-list">
        <span style="font-size:12px;color:#57606a;">Waiting for schedule from SauvetageMeet / Splash...</span>
      </div>
    </div>

    <div class="dak-side">
      <div>
        <div class="dak-logo">D</div>
        <div style="font-size:11px;font-weight:800;letter-spacing:1px;">DAKTRONICS</div>
      </div>
      <div class="conn-badge" id="conn-badge">Starting...</div>
    </div>
  </div>
</div>

<div class="lower-panels">
  <div class="card">
    <h3>
      <span>Current Heat Lanes</span>
      <span id="heat-title" style="color:#58a6ff;font-weight:600;"></span>
    </h3>
    <table>
      <thead>
        <tr><th>Lane</th><th>Swimmer / Team</th><th>Seed</th><th>Result</th></tr>
      </thead>
      <tbody id="lanes-tbody">
        <tr><td colspan="4" style="color:#8b949e;">No start list received for this event/heat yet.</td></tr>
      </tbody>
    </table>
  </div>
  <div class="card">
    <h3><span>Console &amp; Protocol Log</span></h3>
    <div class="log-box" id="log-box"></div>
  </div>
</div>

<script>
let state = null;

async function api(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

function stepEvent(delta) {
  const ev = Math.max(1, (state?.currentEvent || 1) + delta);
  api('/api/select', { event: ev, heat: 1, round: document.getElementById('round-select').value });
}
function stepHeat(delta) {
  const ht = Math.max(1, (state?.currentHeat || 1) + delta);
  api('/api/select', { event: state?.currentEvent || 1, heat: ht, round: document.getElementById('round-select').value });
}
function jumpToInputs() {
  const ev = Math.max(1, parseInt(document.getElementById('ev-input').value || '1', 10));
  const ht = Math.max(1, parseInt(document.getElementById('ht-input').value || '1', 10));
  const round = document.getElementById('round-select').value;
  api('/api/select', { event: ev, heat: ht, round });
}
function selectHeat() { jumpToInputs(); }
function runRace() {
  const dq = document.getElementById('dq-select').value;
  api('/api/race', {
    event: state?.currentEvent || 1,
    heat: state?.currentHeat || 1,
    round: document.getElementById('round-select').value,
    dqLane: dq ? parseInt(dq, 10) : undefined,
  });
}
function sendPing() { api('/api/ping'); }
function resetDisplay() { api('/api/reset'); }
function setLanes(val) { api('/api/lanes', { lanes: val }); }
function setPool(val) { api('/api/pool', { poolLength: Number(val) }); }
function pickEvent(ev, round) {
  document.getElementById('round-select').value = round || 'FIN';
  api('/api/select', { event: ev, heat: 1, round: round || 'FIN' });
}

function render(s) {
  state = s;
  document.getElementById('ev-input').value = s.currentEvent;
  document.getElementById('ht-input').value = s.currentHeat;
  document.getElementById('round-select').value = s.currentRound;
  document.getElementById('pool-select').value = String(s.stats?.poolLength || 50);
  document.getElementById('conn-badge').textContent = s.connection.mode + (s.connection.reply ? ' -> ' + s.connection.reply : '');

  const evStr = String(s.currentEvent).padStart(3, '0');
  const htStr = String(s.currentHeat).padStart(2, '0');
  const sl = (s.startLists || []).find(x => x.eventNumber === s.currentEvent && x.heatNumber === s.currentHeat);
  const laneCount = s.stats?.laneCount || 8;
  const lastTime = s.lastHeatData ? 'FINISHED' : 'READY   ';
  document.getElementById('lcd-main').textContent =
    \`OMNI1  \${lastTime}\\nE:\${evStr}  H:\${htStr} \${s.currentRound} L:\${String(laneCount).padStart(2, '0')}\`;

  // Render lane LCDs 1-5 and 6-10
  const renderLcdGroup = (elId, start, end) => {
    let top = '';
    let bot = '';
    for (let l = start; l <= end; l++) {
      const occ = sl?.occupiedSlots?.find(o => o.consoleSlot === l);
      const res = s.lastHeatData?.lanes?.[l];
      const topChar = res ? (res.dq ? 'DQ' : '*') : (occ ? '-' : ' ');
      const botChar = res ? (res.splits?.[res.splits.length - 1] || '0').slice(-5) : (occ ? '0' : ' ');
      top += \`<span>\${topChar}</span>\`;
      bot += \`<span>\${botChar}</span>\`;
    }
    document.getElementById(elId).innerHTML = top + bot;
  };
  renderLcdGroup('lcd-1-5', 1, 5);
  renderLcdGroup('lcd-6-10', 6, 10);

  // Schedule chips
  const schedEl = document.getElementById('sched-list');
  if (s.schedule && s.schedule.length > 0) {
    schedEl.innerHTML = s.schedule.map(ev =>
      \`<button class="sched-chip \${ev.eventNumber === s.currentEvent ? 'active' : ''}" onclick="pickEvent(\${ev.eventNumber}, '\${ev.round}')">E\${ev.eventNumber} \${ev.round} \${ev.distance}m</button>\`
    ).join('');
  }

  // Lanes table
  const tbody = document.getElementById('lanes-tbody');
  document.getElementById('heat-title').textContent = sl ? \`\${sl.title} (\${sl.distance}m)\` : '';
  if (!sl || !sl.occupiedSlots?.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="color:#8b949e;">No start list received for this event/heat yet.</td></tr>';
  } else {
    tbody.innerHTML = sl.occupiedSlots.map(slot => {
      const res = s.lastHeatData?.lanes?.[slot.consoleSlot];
      const resText = res
        ? (res.dq ? '<span style="color:#f85149;font-weight:700;">DQ</span>' : \`<span style="color:#3fb950;font-weight:700;">\${res.splits[res.splits.length - 1]}</span>\`)
        : '—';
      const laneLabel = slot.printedLane != null && slot.printedLane !== slot.consoleSlot
        ? \`Slot \${slot.consoleSlot} (L\${slot.printedLane})\`
        : \`Lane \${slot.consoleSlot}\`;
      const seedText = slot.seedTimeSecs != null
        ? \`\${String(Math.floor(slot.seedTimeSecs / 60)).padStart(2, '0')}:\${(slot.seedTimeSecs % 60).toFixed(2).padStart(5, '0')}\`
        : 'NT';
      return \`<tr><td>\${laneLabel}</td><td>\${slot.name} <span style="color:#8b949e;">(\${slot.teamCode})</span></td><td>\${seedText}</td><td>\${resText}</td></tr>\`;
    }).join('');
  }
}

function appendLog(line) {
  const box = document.getElementById('log-box');
  box.textContent += line + '\\n';
  box.scrollTop = box.scrollHeight;
}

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
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(getState()))
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    sseClients.add(res)
    for (const line of logs.slice(-50)) {
      res.write(`event: log\ndata: ${JSON.stringify(line)}\n\n`)
    }
    res.write(`event: state\ndata: ${JSON.stringify(getState())}\n\n`)
    req.on('close', () => sseClients.delete(res))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/select') {
    const body = await readJsonBody(req)
    currentEvent = Math.max(1, Number(body.event) || 1)
    currentHeat = Math.max(1, Number(body.heat) || 1)
    currentRound = String(body.round || currentRound || 'FIN').toUpperCase()
    lastHeatData = null
    sim.sendHeatSelect(currentEvent, currentHeat, true, roundSubFromArg(currentRound))
    broadcastState()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/race') {
    const body = await readJsonBody(req)
    currentEvent = Math.max(1, Number(body.event) || currentEvent)
    currentHeat = Math.max(1, Number(body.heat) || currentHeat)
    currentRound = String(body.round || currentRound || 'FIN').toUpperCase()
    const dqLane = body.dqLane ? Number(body.dqLane) : undefined
    lastHeatData = await sim.runRace(currentEvent, currentHeat, { round: currentRound, dqLane })
    broadcastState()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, data: lastHeatData }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/ping') {
    sim.sendPing()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/reset') {
    lastHeatData = null
    broadcastState()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/lanes') {
    const body = await readJsonBody(req)
    const val = String(body.lanes || 'auto')
    sim.setLaneCount(val === 'auto' ? undefined : parseInt(val, 10))
    broadcastState()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/api/pool') {
    const body = await readJsonBody(req)
    const len = Number(body.poolLength) === 25 ? 25 : 50
    sim.setPoolLength(len)
    broadcastState()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    return
  }

  res.writeHead(404)
  res.end('Not found')
})

async function main() {
  const { port } = await sim.start()
  server.listen(uiPort, '127.0.0.1', () => {
    console.log(`OmniSport 2000e Console UI: http://localhost:${uiPort}`)
    console.log(`Simulator listening on ${serialPath ? `SERIAL ${serialPath}` : `UDP ${listenHost}:${port} -> ${replyHost}:${replyPort}`}`)
  })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
