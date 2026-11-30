# Sauvetage Sportif — Monorepo

Competition management software for lifesaving sport (sauvetage sportif). Replaces Splash Meet Manager (Delphi) with modern cross-platform tools while maintaining full schema compatibility with the original.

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

```bash
cd packages/team-app
cp .env_template .env   # edit SECRET_KEY
docker compose up -d    # runs on http://localhost:8001
```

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

### DSQ codes XML (Splash import)

Generate the disqualification codes XML file for Splash Meet Manager from the shared `config/dsq-codes.json`:

```bash
# Default: French, pool → config/dsq.xml
python scripts/generate_dsq_xml.py

# English, beach, custom output
python scripts/generate_dsq_xml.py --lang en --type beach --output config/dsq_beach.xml
```

Options:
- `--lang fr|en` — Language for DSQ code names (default: `fr`)
- `--type pool|beach` — Meet type (default: `pool`)
- `--output FILE` — Output path (default: `config/dsq.xml`)

The output is Windows-1252 encoded XML matching Splash's `<DSQITEMS>` import format.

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

## Architecture

### Shared UI (`packages/shared-ui`)

Contains React components shared between both apps:
- `EventsPage` — sessions/events tree with drag-and-drop reordering, meet properties panel, event/age group editors
- `IndividualEntryPage` — individual event entry (relaycount=1)
- `RelayEntryPage` — relay team management (flat event list, team CRUD, member assignment dropdowns)
- `LangContext` — FR/EN language toggle
- `ApiContext` — dependency injection for the data layer
- `MeetAPI` interface — abstract API that each app implements differently

### Meet App (`packages/meet-app`)

Electron desktop app for running competitions at the venue.

- **Local SQLite** (better-sqlite3) — self-contained, works offline
- **SMB save/restore** — Splash Meet Backup format (cross-platform)
- **LENEX import**: entries .lxf (clubs, athletes, registrations) from team-app
- **LENEX export**: meet structure .lxf (events/sessions/agegroups, no athletes) for team-app invitation setup; results .lxf (full athletes + times) for team-app historical archival
- **Swiss Timing Quantum** — file-based protocol bridge for live timing
- **Heat generation** — FINA/World Aquatics-compliant seeding (circle, pyramid, straight) with qualification period, entry priority, and configurable lane order
- **Timing sheet OCR** — camera barcode scanning + Gemini vision for handwritten time recognition
- **Data adapter**: `meetApiElectron.ts` wraps `window.api.db.*` (Electron IPC → SQLite)

### Team App (`packages/team-app`)

Web app for team registration before the competition.

- **FastAPI backend** (Python) + SQLite (Docker)
- **React frontend** with shared EventsPage from `shared-ui`
- **Unified schema**: Team Manager tables (clubs, members, meets, results) + Meet Manager tables (swimresult.athleteid → members.membersid directly, no separate athlete/club tables)
- **Features**: athlete registration, relay assignment, best times (from historical results), invoices (Stripe), email invitations, backup/restore (SQLite snapshots with auto-scheduler)
- **Historical meets**: import from results .lxf (from meet-app); best times computed across all results (18-month expiry); meets deduplicated by name on re-import
- **Close-meet flow**: organizer imports results .lxf → archived as historical meet → current meet reset → all club PINs regenerated → organizer cleared → admin invites next organizer
- **Data adapter**: `meetApi.js` wraps HTTP `fetch('/api/...')` → FastAPI backend

#### Payments & Invoicing

Clubs are billed for registrations in one of two ways, chosen per event by cost and scale:

**Tier 1 — PDF invoice + Interac e-Transfer (default for most events).**
The organizer downloads the selected clubs' PDF invoices as a ZIP (`/api/invoices/pdf-zip`), or has the platform email it (**Send PDF** → `/api/clubs/{id}/send-invoice-email`, via Resend): an HTML invoice with the PDF attached and Interac instructions — pay to the organizer club's email, invoice number in the memo, Reply-To the organizer. After a batch, the organizer gets one summary email (`/api/invoices/notify-organizer`); when the admin sends, the contact/Reply-To and the summary use `SUPPORT_EMAIL` instead. Payment goes to the organizer's email — or to `SUPPORT_EMAIL` when the meet has no organizer (the admin acts as organizer). Invoice numbers are deterministic — `YEAR-MEET-CLUB`, with an `-R2`, `-R3`… suffix when a club's total changes after a send — and shared by the PDF, the email and Stripe. Clubs pay by e-Transfer settled outside the app. **No Stripe account, no onboarding, near-zero fees.** This is the right fit for the smaller Québec events, where the ~3% card cost and Stripe's mandatory KYC onboarding (business URL, phone, bank account, identity) aren't worth it.

**Tier 2 — Stripe card payments (reserved for the national event).**
Used only for the yearly Canadian championship managed by the Société de sauvetage (~350 athletes, ~20 clubs). Invoices are issued and paid by credit card through Stripe.

- **Single central account.** The Société de sauvetage is the one onboarded Stripe merchant; invoices to all Canadian clubs are issued from that account (the platform `STRIPE_API_KEY`). Clubs are simply invoice **customers** — they do **not** create Stripe accounts, so there is **no per-club onboarding**.
- **Fees.** Stripe's ~2.9% + CA$0.30 per domestic card charge is all-inclusive — card-network/interchange fees are already bundled, not added on top. Foreign cards add ~1% plus currency conversion.
- **Invoice rendering.** The invoice header title comes from the Stripe account's business name/website (set during that account's onboarding) and **cannot** be overridden per invoice; line items use `price_data` (unit_amount × quantity) so quantities render correctly.

> **On Stripe Connect (historical note).** Earlier work explored per-club Stripe **Connect** accounts (one connected account per organizer club, created via `stripe.Account.create` + hosted `AccountLink` onboarding, with prefill from the club record). This was set aside: the platform's Stripe risk configuration requires Stripe to be the losses collector, which rules out the lighter **Express**/Custom dashboards (verified against the Connect API — only **Standard** is available), and Standard onboarding's KYC requirements are too heavy for volunteer-run clubs. The central-account model above avoids per-club onboarding entirely. The `clubs.stripe_account_id` column and the `/api/stripe/*` connect endpoints remain from that exploration.

### Code Sharing Pattern

Both apps render the same `EventsPage` component. Each provides its own `MeetAPI` implementation via React Context:

```
shared-ui/EventsPage.tsx
    ↓ useApi()
    ├── meet-app: meetApiElectron.ts → Electron IPC → SQLite
    └── team-app: meetApi.js → HTTP fetch → FastAPI → SQLite
```

## Database Schema

### Meet-app (SQLite)
Uses the **Splash Meet Manager schema** — identical table names, column names, and data encoding. The Delphi Splash app can connect to this database without issues.

Key tables: `swimstyle`, `club`, `swimsession`, `athlete`, `swimevent`, `agegroup`, `heat`, `swimresult`, `split`, `relay`, `relayposition`, `relaysplit`, `bsglobal`

### Team-app (SQLite)

**Team Manager tables** (authoritative for clubs, athletes, historical data):
- `clubs`, `members`, `meets`, `sessions`, `events`, `results`, `membersmeets`, `relays`, `relayspos`
- Supports multi-meet (historical + current), best times computed from results

**Meet Manager tables** (current meet operations — registration, export, heats):
- `swimstyle`, `swimsession`, `swimevent`, `agegroup`, `swimresult`, `heat`, `split`
- `swimresult.athleteid` → references `members.membersid` directly (no separate `athlete`/`club` tables)

**Shared**: `bsglobal`, `secret_links`

### bsglobal (key-value store)

Meet-level configuration is stored in `bsglobal` using the Splash `MEETVALUES` format (`KEY=TYPE;VALUE\r\n`). App-specific data (admin PIN, closure date, current meet ID, Gemini keys) also lives here as separate keys.

### Team-app extra columns

Team-specific fields (`pin`, `email`, `invite_send_count`, `stripe_account_id`) live on the `clubs` and `members` tables. The `swimresult.athleteid` column references `members.membersid` directly.

## Encoding Conventions

| Field | Encoding |
|-------|----------|
| Gender | 0=All (individual events), 1=Male, 2=Female, 3=Mixed (relay events) |
| Round | 1=Prelims, 2=Semis, 4=Finals, 5=Direct Finals |
| Course | 1=50m LCM, 2=25yd SCY, 3=25m SCM |
| Boolean | CHAR(1): 'T'/'F' |
| Times | INTEGER milliseconds |
| Stroke | 1=Free, 2=Back, 3=Breast, 4=Fly, 5=IM, 6=Relay |

## Timing Sheet OCR Scanning

Replaces manual time entry from handwritten timing sheets with a camera-based workflow.

### How it works
1. **Print** timing sheets from HeatsPage — portrait, 3 strips/page, full-width Code128 barcode per lane
2. **Scan** sheets in batch (Scanner tab) — camera reads barcode, captures image, hands-free
3. **Process** (Traitement tab) — Gemini 2.5 Flash Lite reads handwritten times (~1.4s/scan), operator validates
4. **Accept** → writes `backuptime1`, `backuptime2`, averaged `swimtime` to `swimresult`

### Gemini API key management
- Two keys: free tier (15 req/min, 1500/day) + paid tier (fallback on rate limit)
- Keys stored in `bsglobal` as `GEMINI_KEY_FREE` / `GEMINI_KEY_PAID`
- Admin sets keys in team-app (Admin page → "Clés API Gemini")
- Keys travel to meet-app via `.lxf` export (embedded as `.keys` dotfile)
- Auto-fallback: free → paid on 429 → back to free after 60s
- Background processing runs in main process (works on any page)
- Toggle ON/OFF in Traitement page header

### Sheet format
- Barcode: `E{eventNumber}-H{heatNumber}-L{lane}` (Code128, full-width SVG)
- Two time rows: "Chrono 1" / "Chrono 2" (5 digit boxes each: M:SS.HH)
- Athlete name + club code for timer reference

### Timing scan storage
Separate SQLite file (`%APPDATA%/@meetmgr/meet-app/timing_scans.sqlite`) stores scanned images and processing state. Cleared via "Vider les scans" button or `npm run clean`.

### Dependencies (timing/OCR)

Barcode scanning uses `@ericblade/quagga2` (a regular meet-app dependency, installed by the root `npm install` — no separate install step). Handwritten-time recognition is done server-side by the Gemini vision API (see above), not a bundled OCR engine.

## Combined Events (Cumulative Point Standings)

The `COMBINEDEVENTS` row in `bsglobal` stores an XML definition that tells Splash how to compute cumulative point standings across multiple events per age group/gender category. This is auto-generated by both apps whenever events or age groups change.

## Heat Generation

The meet-app implements FINA/World Aquatics SW 3.1-compliant heat seeding. Full documentation: [`packages/meet-app/docs/HEAT_GENERATION_RULES.md`](packages/meet-app/docs/HEAT_GENERATION_RULES.md).

### Pool meets (timed events)

### Seeding methods
- **Circle seeding** (default) — round-robin distribution for balanced prelim heats
- **Pyramid seeding** — fastest swimmers in last heat (timed finals)
- **Straight seeding** — fastest in heat 1, sequential fill

### Key features
- FINA "last N heats" rule (`fastheatcount`)
- Qualification period filtering (date range + course type)
- Entry priority ordering (bonus/exhibition/late entries seeded last)
- Combine age groups option
- Minimum swimmers per heat enforcement
- Center-out lane assignment with custom override (`lanesbyplace`)

### Configuration
Meet-level seeding config is stored in `MEETVALUES` (bsglobal):
- `SEEDMETHOD`, `FASTHEATCOUNT`, `MINPERHEAT`
- `SEEDBONUSLAST`, `SEEDEXHLAST`, `SEEDLATELAST`, `COMBINEAGEGROUPS`
- `QUALIFROM`, `QUALITO`, `QUALICOURSE`

Per-age-group overrides: `agegroup.finalseedtype`, `agegroup.fastheatcount`

### Beach meets (ranked events)

Beach events use positions (1st, 2nd, 3rd) instead of times. Heat generation works differently:
- **No lanes** — athletes are assigned sequentially, not center-out
- **Random seeding** — athletes shuffled randomly into heats
- **Max participants** from `swimevent.maxentries` (override) or `swimstyle.distance` (template default)
- **Finals** qualify by best position from prelims (lowest value = best)

Meet type is stored in `bsglobal` as `MEET_TYPE` (`POOL` or `BEACH`). Templates:
- `config/template_pool.lxf` — swimstyleids 500-531
- `config/template_beach.lxf` — swimstyleids 601-624

### Beach numbers (athlete identifiers)

In beach competitions, athletes wear numbered jerseys/bibs instead of being identified by lane. The meet-app generates deterministic beach numbers stored in `athlete.nameprefix`.

**Format:** `Letter + 3 chars` (e.g., `C201`, or `C A01` for Masters — 4 chars total, no space)
- **Letter (A-Z):** Club identifier, derived from the first available character in the club code (fallback: first unused letter A-Z)
- **Category char:** A **fixed global code** per (age bracket, sex) — the same everywhere, not assigned dynamically per club. Age brackets follow the canonical order (`10-, 11-12, 13-14, 15-18, Open, Masters`), each with a female slot then a male slot: `10-F=0, 10-M=1, 11-12F=2, 11-12M=3, 13-14F=4, 13-14M=5, 15-18F=6, 15-18M=7, OpenF=8, OpenM=9, MastersF=A, MastersM=B`. Digits `0-9` cover the first 5 brackets; Masters overflows into letters. The bracket comes from the athlete's age group; the sex comes from the athlete's own `gender` (not the age group's, which can be mixed).
- **Last 2 chars (01-99):** Sequential athlete number within the category, sorted alphabetically by last name then first name

**When generated:**
| Trigger | Behavior |
|---------|----------|
| LXF import (beach meet) | Full regeneration for all registered athletes |
| Late entry registration | Assigns next available number in the athlete's category |
| Heat generation | Auto-assigns to any athlete with entries but no beach number |

**Constraints:** Max 26 clubs (one letter each), 12 categories (6 age brackets × 2 sexes), 99 athletes per category per club.

**Properties:** Deterministic (same input → same output), unique, idempotent (re-running produces identical results), stable (late arrivals don't change existing numbers).

**Display:** Shown on HeatsPage and in the "Identifiants plage" PDF report.

**Implementation:** `packages/meet-app/src/main/beachNumber.ts` (`generateBeachNumbers`, `assignLateBeachNumber`)

### Configuration

`config/combined-events-config.json` — single source of truth shared by both apps. Defines:
- **Categories**: one per age group/gender combination (9 for Canadian lifesaving: a single all-gender `10 and under`, plus M and F each for `11-12`, `13-14`, `15-18`, and `Open`)
- **Points scales**: comma-separated points per rank (e.g. `"20,18,16,14,13,12,11,10,8,7,6,5,4,3,2,1"`)
- **Flags**: `sortbyresfirst`, `finalusetype`, `isSpecialNoEvents`

This file is editable at runtime (meet-app copies it to userData on first launch; team-app mounts it in the Docker container). Modify it to adjust points scales or categories for a specific meet without rebuilding.

### How it works

1. Query all individual pool events (relaycount=1, distance≥25m, no finals linked to prelims, no admin events)
2. For each category in the config, find events whose age groups match the category's age range and gender
3. Build the XML with event IDs sorted ascending, points scale from config
4. Upsert into `bsglobal` row `name='COMBINEDEVENTS'`

### When it regenerates

| App | Trigger |
|-----|---------|
| meet-app | `createEvent`, `deleteEvent`, `updateEvent` (gender/style), `createAgeGroup`, `deleteAgeGroup`, `updateAgeGroup` (age/gender) |
| team-app | `upload_meet` (LXF upload that loads event structure) |

### XML format (produced)

```xml
<?xml version="1.0" encoding="UTF-16"?>
<COMBINEDEVENTDEFINITION>
  <COMBINEDEVENTS>
    <COMBINEDEVENT combinedeventid="1077" name="Cumulatif 10 ans et moins - filles et garçons"
      titleforprints="..." sumtype="2" pointsforplaces="20,18,16,..." maxresults="100"
      sortbyresfirst="F" penalty="10" inpercent="T" completedsq="F" finalusetype="2"
      agegroupeventid="1077">
      <EVENTS>
        <EVENT eventid="1077" mandatory="F" />
        <EVENT eventid="1095" mandatory="F" />
      </EVENTS>
    </COMBINEDEVENT>
  </COMBINEDEVENTS>
</COMBINEDEVENTDEFINITION>
```
