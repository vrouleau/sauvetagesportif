---
name: beach-meet
description: How beach (ranked, not timed) meets differ from pool meets — beach numbers/bibs, MEET_TYPE flag, position entry, heat seeding, ID ranges. Use when touching beachNumber.ts, heat generation, results entry, finals qualification, best times, or anything branching on POOL vs BEACH.
---

# Beach Meets

Beach events are **ranked** (1st, 2nd, 3rd) instead of **timed**. Positions are stored as integer ms (position 1 = 1000 ms, 2 = 2000 ms).

## Meet type flag
- `bsglobal` key `MEET_TYPE` = `POOL` | `BEACH` (default `POOL` if missing).
- Set at creation via "Create Pool" / "Create Beach".
- Auto-detected on LXF import if any `swimstyleid >= 600` → `BEACH` (only when `MEET_TYPE` not already set).
- One meet type per database at a time. Mixed pool/beach swimstyle ids in a structure are refused (see `config/swimstyle-ranges.json`).

## Pool vs beach
| Aspect | Pool | Beach |
|--------|------|-------|
| Results | Time in ms | Position integer (×1000 ms) |
| Lanes | Center-out assignment | No lanes (sequential numbering) |
| Heat capacity | `session.lanemax - lanemin + 1` | One heat per event; `swimevent.maxentries` (else `distance`, else 16) = number of places (position limit) |
| Heat seeding | By entry time (circle/pyramid/straight) | Random assignment |
| Prelims | In the app | Run on the beach; only the final is entered |
| Timing input | `M:SS.cc` | Integer position |
| Scanner/OCR tabs | Visible | Hidden |
| Best times | Stored and displayed | Skipped |
| Inscription | Checkbox + best time + entry time | Checkbox only |

## ID ranges (no overlap)
| Entity | Pool | Beach |
|--------|------|-------|
| swimstyleid | 500-531 | 601-624 |
| eventid | 1065-1234 | 6001-6105 |
| agegroupid | 1066-1236 | 6002-6106 |

Templates: `config/template_pool.lxf`, `config/template_beach.lxf`.

## Beach numbers
Each athlete gets a unique bib in `athlete.nameprefix`: **Letter + 3 chars** (e.g. `C201`, or `C A01` for Masters — no space, 4 chars total).

- **Letter (A-Z)**: club identifier (from club code characters, fallback first unused letter).
- **Category char**: a **fixed global code** per (age bracket, sex), not per club. Bracket order (`AGE_CODE_ORDER` in `shared-ui/src/logic/ageGroupCode.ts`): 10-, 11-12, 13-14, 15-18, Open, Masters; each has a female slot then a male slot:
  `10-F=0, 10-M=1, 11-12F=2, 11-12M=3, 13-14F=4, 13-14M=5, 15-18F=6, 15-18M=7, OpenF=8, OpenM=9, MastersF=A, MastersM=B`.
  Bracket comes from the athlete's age group (`agemin`/`agemax`/`name`); sex comes from the athlete's own `gender` (not the age group's, which can be mixed for X relays).
- **Last 2 chars (01-99)**: sequence within category, alphabetical by lastname/firstname.

Source: `packages/meet-app/src/main/beachNumber.ts`
- `generateBeachNumbers(db)` — full idempotent regeneration (clears all, recomputes).
- `assignLateBeachNumber(db, athleteId)` — next available number for one athlete.

Triggers: `importLenex` (when `MEET_TYPE='BEACH'`) → `generateBeachNumbers`; `registerForEvent` (late entry) → `assignLateBeachNumber`; `generateHeats` → `assignLateBeachNumber` for any athlete missing a number.

Constraints: 26 clubs max, 12 categories, 99 athletes per category per club. Properties: deterministic, unique, idempotent, stable (late arrivals don't change existing numbers).

Display: HeatsPage, "Identifiants plage" PDF report.

Concurrency note: beach-number assignment uses `SELECT MAX+1` without locking; safe only because a single station changes event structure per meet.

## Position entry UX (HeatsPage)
- Click empty cell → pre-fills next available position, text selected for override (blank once the limit is reached).
- Duplicate position → **swaps** the two athletes' positions.
- Gap prevention: can't enter a position > total athletes with positions.
- **Place limit**: can't enter a position > the event limit (`maxentries`, else `distance`, else 16; 0 = none). UI (`HeatsPage.saveEdit`, also refuses a cascade past it) and backend (`saveResult`, `assertBeachPositionAllowed`). The heat list exposes it as `positionLimit`.
- Rank column hidden (position IS the result). Rows show every entry even when a heat holds more than the limit (the extra rows are amber, see below). The placeholder lane column is hidden; the identifier leads.

## Places in the heat (marshalling workflow)
A beach event is one heat holding **everybody registered**, even past the limit; nothing is marked DNS automatically. Marshalling decides:
- Not marshalled → **"Retirer de la série"** (the entry stays registered, just out of the heat; it is not in the results export).
- Marshalled but did not show → **DNS**.
- Late arrival / put back → **"Ajouter"** (late-entry popup, searchable by beach number). `addLateEntry` reuses the athlete's existing unseeded entry — no duplicate row.
- HeatsPage shows "N / M places" (N = entries in the heat not DNS/WDR); while N > M the counter and the rows past the Mth in the displayed (bib) order are amber. Taking entries out makes them go away.
- Guards: `validateHeat/Event/Session` refuse while N > M (`assertBeachHeatsWithinLimit`); a position above M is refused; un-marking a DNS into a full heat is refused (UI `setStatus`, backend `assertBeachRoomToReturn`). Other edits are never blocked.

## Beach reports (Reports tab)
- **Fiches positions** (`positionSheets.ts`): one sheet per event, rows = entries + 4, capped at the limit, pages of 16 rows. IPC `timing:generate-position-sheets(eventIds, lang)`.
- **Présences marshalling** (`marshallingSheets.ts`): one page per event, tick box per registered athlete/team, built from registrations. IPC `timing:generate-marshalling-sheets(eventIds, lang)`.
- **Identifiants plage**: the bib list.

Test data: `gen:team-backup --type beach` (roster carry-over works), `gen:results` on a beach DB makes ~10 % no-show DNS then trims to the limit (`test-data-generators` skill).

More: `meet-app-details.md` (original beach number notes, tests).
