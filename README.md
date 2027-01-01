# Sauvetage Sportif — Monorepo

Competition management software for lifesaving sport (sauvetage sportif). Replaces Splash Meet Manager (Delphi) with modern cross-platform tools while maintaining full schema compatibility with the original.

![SauvetageTeam — entry page (Inscription): clubs, athletes and their events with entry times](packages/team-app/frontend/public/docs/assets/team-coach.png)

*SauvetageTeam — the Inscription (entries) tab: clubs and athletes on top, the selected athlete's events and entry times below.*

## Structure

```
config/                 — Shared configuration files (used by both apps)
packages/
  shared-ui/      — Shared React components (EventsPage, i18n, contexts)
  meet-app/       — Electron desktop app (SauvetageMeet — replaces SplashMeet)
  team-app/       — Web app (SauvetageTeam — team registration, entries, invoices)
```

## Quick Start

### Electron app (meet-app)

**Prerequisites (one-time):**

- **Node.js 22** (matches the version used by CI). Check with `node -v`.
- Native-module compiler toolchain:
  - **Windows:**
    ```bash
    winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
    ```
  - **macOS:**
    ```bash
    xcode-select --install
    ```

**Setup & run:**

This is an npm **workspaces** monorepo, so dependencies install from the repo **root** into a single hoisted `node_modules`. Do not run `npm install` inside `packages/meet-app` — run it at the root.

```bash
# 1. From the repo root — installs all packages and runs the postinstall
#    native rebuild (better-sqlite3 compiled for Electron's ABI).
npm install

# 2. Start the dev app (hot-reload main + renderer). Run this one from the package.
cd packages/meet-app
npm run dev
```

> **Why the root install?** `electron-vite`, `electron-builder`, and every other tool live in the root `node_modules`. If you install inside `packages/meet-app` instead, the build fails with `'electron-vite' is not recognized`.

> **Native rebuild.** `npm install` triggers `postinstall` → `scripts/rebuild.js`, which downloads the Electron binary and recompiles `better-sqlite3` for Electron's Node ABI. If you ever need to redo it manually (e.g. after an Electron version change), run `npm run rebuild` from `packages/meet-app`. The Electron version's ABI must be known to `node-abi` — if a rebuild fails with `Could not detect abi for version <X>`, bump the `node-abi` override in the root `package.json`.

> **Switching between `npm run dev` and `npm test`.** They compile `better-sqlite3` for different Node ABIs (Electron vs. system Node). Before `npm run dev` run `npm run rebuild`; before `npm test` run `npm rebuild better-sqlite3`.

> **Troubleshooting a failing `npm run dev` / build.** Almost always it's a stale or missing install. From the repo root: `npm install` (re-syncs to the committed `package-lock.json`), then retry. After a `git pull` that changed any `package.json` / `package-lock.json`, re-run the root `npm install`.

### Web app (team-app)

**Prerequisites:** Docker + Docker Compose (on Windows, run from a **WSL** terminal).

```bash
cd packages/team-app
cp .env_template .env
# Edit .env:
#   - SECRET_KEY=<random string>            (required — backend refuses the default)
#   - ADMIN_PASSWORD=<12+ char password>    (optional, first-boot seed only)
docker compose up --build -d
```

- **App URL:** `http://localhost:8001`
- **Admin login:** `http://localhost:8001/admin/login` (password, WebAuthn passkey, or recovery code — there is no default admin PIN).
  - If `ADMIN_PASSWORD` is set in `.env` on **first boot**, it is hashed into the DB and ignored on later restarts (remove it from `.env` afterward).
  - If `ADMIN_PASSWORD` is omitted on first boot, check the logs for the one-time setup token:
    ```bash
    docker compose logs backend | grep -A 5 "INITIAL ADMIN SETUP"
    ```
  - **Passkeys work locally** on `http://localhost:8001` out of the box (browsers treat `localhost` as a secure context — no HTTPS or bypass flag needed).
  - **Lockout recovery:** `docker compose exec backend python -m app.cli reset-admin`
- **Coaches & organizers:** log in at `http://localhost:8001` with their 6-digit club PIN (NIP).
- **Useful commands** (always run from `packages/team-app/`):
  - `docker compose logs -f backend` — tail logs
  - `docker compose restart backend` — restart after backend changes
  - `docker compose down` — stop (keeps data volume)
  - `docker compose down -v` — stop and wipe local dev DB volume

### Integration tests (team-app)

```bash
# Requires Docker (WSL on Windows, or native on Linux/macOS)
cd packages/team-app
cp .env_template .env   # edit SECRET_KEY
# Full suite (starts/stops Docker stack automatically):
python -m pytest tests/ -v
# Against already-running stack:
MEETMGR_SKIP_STACK=1 MEETMGR_URL=http://127.0.0.1:8001 python -m pytest tests/ -v
```

### Unit tests (meet-app)

```bash
cd packages/meet-app
npm test
```

> Note: `npm test` automatically rebuilds `better-sqlite3` for system Node before running vitest. If you then want to run the Electron app, use `npm run rebuild` to recompile for Electron's ABI.

### Clean build (meet-app)

```bash
cd packages/meet-app
npm run clean   # wipes out/, rebuilds native modules for Electron, runs full Vite build
```

### Sample data (team-app backup)

Generate a complete SauvetageTeam test meet — random structure, clubs, athletes, registrations, relay teams and optionally SERC data — as a SQLite backup:

```bash
npm run gen:team-backup -- --clubs 8 --athletes 150 --type pool --allow-upcat off --serc scored --output team.db
```

- `--type pool|beach`, `--seed N` (reproducible), `--season-year Y`
- `--allow-upcat on|off` — "Permettre le surclassement" (`ALLOWUPCATEGORY`); *on* (default) enters about 20 % of the athletes who may be up-categorized one category up
- `--serc none|setup|scored` — SERC teams, draws and judges' scores (pool only)
- `--lanes N` — an individual event needing more than 6 heats (`ceil(entries / lanes)`) is a Prelim → Final, otherwise a Finale directe

To load it: Admin → *Restore DB* in SauvetageTeam. To get it into SauvetageMeet, use the normal round trip: Organizer → *Télécharger LXF*, then File → *Importer LENEX* in the meet app (needs the Python packages of `packages/team-app/backend/requirements.txt`).

All three generators run from the repo root through npm (`scripts/run-python.js` picks `python3` / `python` / `py -3`), and each takes `--help`:

| Command | Produces |
|---|---|
| `npm run gen:team-backup -- …` | team-app SQLite backup (restore via Admin) |
| `npm run gen:entries -- …` | LENEX entries file for meet-app (File → Importer LENEX) |
| `npm run gen:results -- …` | results in the meet-app DB, or `--sheets-pdf` hand-filled timing sheets |

Agent-facing details and pitfalls: the `test-data-generators` skill.

### End-to-end test with a large meet (entries → heats → results → finals)

Manually exercise the full competition flow — importing a big synthetic meet, generating heats, and filling realistic random results — without running a real competition. This is the standard way to test the results export / heat / finals logic end-to-end.

Two scripts cooperate:
- `npm run gen:entries` (`scripts/generate_entries_lxf.py`) — builds a synthetic LENEX entries file (clubs, athletes across age brackets, individual entries, compliant relay teams).
- `npm run gen:results` (`packages/meet-app/scripts/generate_results.py`) — fills realistic random results into the meet-app SQLite DB (individual + relay, pool times with splits or beach positions, configurable DSQ/DNS/DNF rates; run it with `npm run gen:results -- [db]`). It only fills rows that already have a heat assigned and no result yet, and it's **idempotent** (re-running only touches still-empty rows).

> **Why exit the app before running `generate_results.py`?** The script writes directly to the meet-app SQLite file. meet-app must be closed first, otherwise the DB is locked (and the app wouldn't see the external changes until it reloads anyway). `--sheets-pdf` only reads the DB, so it can run while the app is open.

> **Database path.** `generate_results.py` auto-detects the dev DB (`%APPDATA%\SauvetageMeet-Dev\meet.db`, used by `npm run dev`) vs. the packaged DB (`%APPDATA%\SauvetageMeet\meet.db`). If **both** exist it refuses to guess — pass the path explicitly as the first argument.

**Procedure:**

```bash
# ── 1. Generate a large synthetic entries file (from the repo root) ──
#     Bump --clubs / --athletes for a bigger meet. --type pool|beach.
npm run gen:entries -- --clubs 12 --athletes 300 --type pool --output entries.lxf
```

2. **Launch meet-app** (`cd packages/meet-app && npm run dev`) and create a meet of the matching type (*File → Nouveau meet*, pool/beach).
3. **Import the entries:** *File → Importer LENEX* → select `entries.lxf`. This loads clubs, athletes, and registrations.
4. **Generate heats:** *Générer séries* — seeds prelim and timed-final heats from the entries.
5. **Exit meet-app** (close it fully so the SQLite file is unlocked).

```bash
# ── 6. Fill results into every heat that now exists ──
#     --dsq-pct sets the DSQ rate (default 5). --seed for reproducible output.
npm run gen:results -- --dsq-pct 5
#     Or, to test the scan/OCR flow instead: hand-filled timing sheets, DB untouched
#     (random sample, 5 pages by default: --max-pages N, 0 = every lane;
#      --blank-pct N = share printed as "Fiche vierge", default 10)
#     npm run gen:results -- --sheets-pdf sheets.pdf
#     If both dev and packaged DBs exist, pass the path explicitly:
#     npm run gen:results -- "%APPDATA%\SauvetageMeet-Dev\meet.db"
```

7. **Relaunch meet-app**, then **qualify + generate heats for any Finals** (qualify from prelim times, then *Générer séries* for the Final rounds).
8. **Exit meet-app** again.

```bash
# ── 9. Re-run to fill the new Final heats ──
#     Idempotent: only the still-empty Final rows get results this time.
npm run gen:results -- --dsq-pct 5
```

10. **Relaunch meet-app** and verify results/standings, or test *File → Exporter résultats* for the results LXF round-trip into team-app.

> **Beach meets:** pass `--type beach` in step 1. `generate_results.py` auto-detects `MEET_TYPE=BEACH` from the DB and writes sequential gap-free positions per heat instead of times — no flag change needed in steps 6/9.

### Timing console simulators (meet-app)

Test meet-app's timing console integrations without physical hardware. Both simulators run from `packages/meet-app`:

#### Daktronics OmniSport 2000e (UDP)

```bash
cd packages/meet-app

# Web UI (default: http://localhost:5005, UDP 127.0.0.1:5002 -> replies 127.0.0.1:5001)
npm run sim:omnisport:ui

# Web UI in Splash loopback mode (binds 127.0.0.2:5001 for real Splash Meet Manager)
npm run sim:omnisport:ui -- --splash

# CLI mode (interactive prompt)
npm run sim:omnisport
npm run sim:omnisport:splash
```

Common flags: `--ui-port N`, `--host IP`, `--port N`, `--reply-host IP`, `--reply-port N`, `--lanes 6|8|10`, `--verbose`.

In SauvetageMeet: choose **Daktronics → UDP**, enter `127.0.0.1:5002` (or your custom `--host:--port`), and click **Connect**.

#### Swiss Timing Quantum AQ (DH Splash File + TCP/UDP)

```bash
cd packages/meet-app

# Web UI (default: http://localhost:5006, folder C:\quantum, TCP 2608, UDP 2606)
npm run sim:quantum:ui

# Custom options
npm run sim:quantum:ui -- --ui-port 5006 --folder C:\quantum --pool 50 --lanes 8
npm run sim:quantum:ui -- --no-file   # TCP/UDP only
npm run sim:quantum:ui -- --no-tcp    # File mode only
```

Common flags: `--ui-port N`, `--folder PATH`, `--tcp-port N`, `--udp-port N`, `--pool 25|50`, `--lanes 4..10`, `--no-file`, `--no-tcp`.

### Dry-run the meet-app package (before releasing)

Build and package the installer **locally** to validate it before tagging a real release. This runs the exact same steps the Release CI runs (`npm run build` + `electron-builder`), just without creating a tag or GitHub release, so nothing is published. Artifacts land in `packages/meet-app/dist/` (gitignored).

```bash
# From the repo root — make sure deps are installed and native module is built:
npm install

cd packages/meet-app

# Option A — compile only (fast; verifies the Vite build of main/preload/renderer):
npm run build          # output → packages/meet-app/out/

# Option B — full package into a real installer (what CI produces):
npm run build:win      # Windows → packages/meet-app/dist/*.exe
# macOS equivalent:
npx electron-vite build && npx electron-builder --mac   # → packages/meet-app/dist/*.dmg
```

Then install/run the produced `.exe` (or `.dmg`) and smoke-test the app before cutting a release. Because this mirrors the CI build exactly, a clean dry-run is a strong signal the Release CI will succeed.

> Tip: for a from-scratch dry-run that also wipes stale build output and recompiles the native module, use `npm run clean` (removes `out/`, rebuilds `better-sqlite3` for Electron, runs the full Vite build) before `npm run build:win`.

### Releasing

All packages share a single version. Once the dry-run above looks good, create a release:

```bash
npm run release minor    # 0.1.0 → 0.2.0
npm run release patch    # 0.1.0 → 0.1.1
npm run release 1.0.0    # explicit version
```

This bumps the version in all `package.json` files, updates `package-lock.json`, generates release notes, commits (`release: vX.Y.Z`), and creates a git tag. It does **not** push. Review the commit and tag, then push:

```bash
git push && git push --tags
```

Pushing the tag triggers the [Release CI](.github/workflows/release.yml) which builds and publishes:
- Windows installer (`.exe`) via electron-builder
- macOS DMG
- Docker images pushed to `ghcr.io`
- A GitHub Release with auto-generated notes (grouped by conventional-commit type: `feat`, `fix`, `docs`, other)

## Knowledge topics

| Topic | Document |
|---|---|
| Architecture (shared UI, meet-app, team-app, code sharing pattern) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Payments & invoicing (PDF + Interac, Stripe) | [docs/PAYMENTS_INVOICING.md](docs/PAYMENTS_INVOICING.md) |
| Database schema (meet-app, team-app, bsglobal) | [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) |
| Encoding conventions (gender, round, course, times, booleans) | [docs/ENCODING_CONVENTIONS.md](docs/ENCODING_CONVENTIONS.md) |
| DSQ codes XML for Splash | [docs/DSQ_CODES.md](docs/DSQ_CODES.md) |
| Timing sheet OCR scanning | [docs/TIMING_SHEET_OCR.md](docs/TIMING_SHEET_OCR.md) |
| Combined events (cumulative point standings, configuration) | [docs/COMBINED_EVENTS.md](docs/COMBINED_EVENTS.md) |
| Heat generation (pool seeding, beach meets, configuration) | [packages/meet-app/docs/HEAT_GENERATION_RULES.md](packages/meet-app/docs/HEAT_GENERATION_RULES.md) |
| Beach numbers (bibs) | [docs/BEACH_NUMBERS.md](docs/BEACH_NUMBERS.md) |
| Deployment | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| LENEX export matrix | [docs/LENEX_EXPORT_MATRIX.md](docs/LENEX_EXPORT_MATRIX.md) |
| Meet reset behavior | [docs/MEET_RESET_BEHAVIOR.md](docs/MEET_RESET_BEHAVIOR.md) |
| Relay team rules | [docs/RELAY_TEAM_RULES.md](docs/RELAY_TEAM_RULES.md) |
| Masters transfer (Splash script) | [docs/MASTERS_TRANSFER.md](docs/MASTERS_TRANSFER.md) |
| ILS competition reference | [docs/ILS_COMPETITION_REFERENCE.md](docs/ILS_COMPETITION_REFERENCE.md) |
| Timing console integration | [docs/TIMING_CONSOLE_INTEGRATION.md](docs/TIMING_CONSOLE_INTEGRATION.md) |
| Shared config files | [config/AGENTS.md](config/AGENTS.md) |
