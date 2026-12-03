# Architecture

See also [Database schema](DATABASE_SCHEMA.md) and [Encoding conventions](ENCODING_CONVENTIONS.md).

## Shared UI (`packages/shared-ui`)

Contains React components shared between both apps:
- `EventsPage` — sessions/events tree with drag-and-drop reordering, meet properties panel, event/age group editors
- `IndividualEntryPage` — individual event entry (relaycount=1)
- `RelayEntryPage` — relay team management (flat event list, team CRUD, member assignment dropdowns)
- `LangContext` — FR/EN language toggle
- `ApiContext` — dependency injection for the data layer
- `MeetAPI` interface — abstract API that each app implements differently

## Meet App (`packages/meet-app`)

Electron desktop app for running competitions at the venue.

- **Local SQLite** (better-sqlite3) — self-contained, works offline
- **SMB save/restore** — Splash Meet Backup format (cross-platform)
- **LENEX import**: entries .lxf (clubs, athletes, registrations) from team-app
- **LENEX export**: meet structure .lxf (events/sessions/agegroups, no athletes) for team-app invitation setup; results .lxf (full athletes + times) for team-app historical archival
- **Swiss Timing Quantum** — file-based protocol bridge for live timing
- **Heat generation** — FINA/World Aquatics-compliant seeding (circle, pyramid, straight) with qualification period, entry priority, and configurable lane order
- **Timing sheet OCR** — camera barcode scanning + Gemini vision for handwritten time recognition
- **Data adapter**: `meetApiElectron.ts` wraps `window.api.db.*` (Electron IPC → SQLite)

## Team App (`packages/team-app`)

Web app for team registration before the competition.

- **FastAPI backend** (Python) + SQLite (Docker)
- **React frontend** with shared EventsPage from `shared-ui`
- **Unified schema**: Team Manager tables (clubs, members, meets, results) + Meet Manager tables (swimresult.athleteid → members.membersid directly, no separate athlete/club tables)
- **Features**: athlete registration, relay assignment, best times (from historical results), invoices (Stripe), email invitations, backup/restore (SQLite snapshots with auto-scheduler)
- **Historical meets**: import from results .lxf (from meet-app); best times computed across all results (18-month expiry); meets deduplicated by name on re-import
- **Close-meet flow**: organizer imports results .lxf → archived as historical meet → current meet reset → all club PINs regenerated → organizer cleared → admin invites next organizer
- **Data adapter**: `meetApi.js` wraps HTTP `fetch('/api/...')` → FastAPI backend

Billing details: [Payments & Invoicing](PAYMENTS_INVOICING.md).

## Code Sharing Pattern

Both apps render the same `EventsPage` component. Each provides its own `MeetAPI` implementation via React Context:

```
shared-ui/EventsPage.tsx
    ↓ useApi()
    ├── meet-app: meetApiElectron.ts → Electron IPC → SQLite
    └── team-app: meetApi.js → HTTP fetch → FastAPI → SQLite
```
