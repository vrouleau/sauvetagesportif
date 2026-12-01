# Beach meets: final-only results entry — plan

Branch: `feature/beach-final-only-entry`

**Status: implemented** (commits 1-7 on the branch). This file is the design record; the living docs are the `beach-meet` and `heat-generation` skills and `packages/meet-app/docs/HEAT_GENERATION_RULES.md`.

## Goal
Beach prelims are run on the beach with no meet-app involvement. The app only handles the
**final**: one series per event, positions 1..`maxentries` (A final = 1-8, B final = 9-16).
Marshalling confirms who is present (paper sheet), absent athletes are marked DNS, so the
number of non-DNS entries ends up ≤ `maxentries`.

## Current state (what the code does today)
| Piece | Where | Today |
|---|---|---|
| Heat cap | `generateHeats` beach branch, `beachHeatCap()` — `db.ts` ~2263, ~2327 | `maxentries ?? swimstyle.distance ?? 16`; `0` = one heat; otherwise entries are split into ceil(n/cap) heats |
| Final capacity | `seedFinals` (`db.ts` ~3708), `finalCapacity` (~3196) | same cap, `|| 16` |
| Template | `config/template_beach.lxf` | Flags 601 and Sprint 602 `distance="0"` (602 reset to 0 in commit 0cdf911) |
| "Fiches positions" | button in `HeatsPage.tsx` ~1272 → `handlePrintPositionSheets` → `window.api.generatePositionSheets` → IPC `timing:generate-position-sheets` (`index.ts` ~2161) → `positionSheets.ts` | one page per heat, rows = heat entries + 4, **hard cap 16 rows** (`MAX_ROWS_PER_PAGE`), fixed row height |
| Position entry | `HeatsPage.tsx` `saveEdit` ~553 | rejects only `pos > number of athletes with a position` (no `maxentries` check); empty-cell edits cascade-shift a run of positions |
| Reports tab | `ReportPage.tsx` (`ReportType`, `NO_SELECTION_REPORTS`, `REPORT_LABELS`, generate handler ~1541) | has `timingSheets`, `beachNumbers`, etc.; no position or presence sheet |

## Changes

### 1. Template maxentries back to 16
- `config/template_beach.lxf`: Flags 601 and Sprint 602 `distance` 0 → 16. Edit via a small
  script (the .lxf is a zip) rather than by hand; keep the other styles untouched.
- Check `config/swimstyle-ranges.json`, `lxf-roundtrip` field map and team-app
  (`models.py` / `api.py` maxentries) for any assumption that 601/602 = 0, plus tests that pin it
  (`beach-number.test.ts`, `event-fields.test.ts`, team-app integration).

### 2. Heat generation: one series per beach event
- `generateHeats` beach branch: **never split**. All entries go in a single heat (heat 1), even
  when `entries > maxentries` ("still generate the fill heat"). `beachHeatCap()` stops being a
  heat size and becomes a *position limit* (`maxentries ?? distance ?? 16`; `0`/unset keeps the
  old meaning = no limit).
- The empty-event shell heat is created for every beach event, not just cap 0.
- Heat-row `lane` stays a sequential placeholder (it is not a position).
- Decision needed (see open questions): applies to **all** beach events, including relays
  (604, `distance=10`) and course/swim events (`distance` 32/40).
- `seedFinals` / `finalCapacity` (prelim→final path): leave alone, since beach prelims no longer
  go through the app; add a comment. Revisit only if someone still converts a beach event to Prelim+Final.

### 3. Position entry limited to `maxentries`
- Expose the event's position limit on the heat DTO (`maxentries` is already selected in
  `getHeatListSessions`, ~line 455; add `maxPosition` to the type and thread it to `HeatsPage`).
- `HeatsPage.saveEdit`: reject `pos > maxPosition` (in addition to the existing no-gap rule);
  the empty-cell cascade must not push a position past the limit (refuse the edit instead).
  Also cap the pre-filled "next position" suggestion.
- Backend guard (so scans/IPC can't bypass the UI): same check where a beach result is written
  (`validate heat` / set-result path in `db.ts`).
- Heat validation **blocks** when the number of entries not marked DNS/WDR exceeds `maxentries`
  ("N athletes for M places — mark the absentees DNS"). Needs a French/English string.

### 4. Move "Fiches positions" into Reports
- Add `ReportType` `positionSheets` ("Fiches positions" / "Position sheets") to `ReportPage.tsx`,
  selected by event (like `timingSheets`; beach meets only).
- Reuse IPC `timing:generate-position-sheets` but take `eventIds` instead of `sessionId`
  (rename to a `reports:` channel only if cheap); update preload and `MeetAPI` typings.
- Remove the button and `handlePrintPositionSheets` from `HeatsPage.tsx`.
- `positionSheets.ts`: rows = **registered athletes + 4** (the existing `EXTRA_ROWS`), drop the
  16-row cap, and size rows from the row count so a page always fits (shrink row height past ~16,
  keep fixed `in` heights, not `vh`, per the existing comment about Electron's print path).
  Rows are capped at `maxentries` (no greyed extras): a heat can never physically hold more.
  One page per event (single heat).

### 5. New report: marshalling presence sheet
- New `marshallingSheets.ts` + IPC `reports:generate-marshalling-sheets(eventIds)` + preload,
  `ReportType` `marshallingSheets` ("Présences marshalling" / "Marshalling check-in").
- One event per page, `page-break-after`, event title, `maxentries` shown ("16 places").
- Rows: beach number, name, club, age group, a "Présent" checkbox column; relays show team
  and its members' bib numbers. Sorted by beach number, athletes first-come on the paper.
- Source: registered entries per event (not heats), so it can be printed before heat generation.
- Workflow: athletes tick themselves in → operator marks presence in the app (section 5b) →
  absent = DNS, so non-DNS count ≤ maxentries (invariant in 5b, block in section 3).

### 5b. "Present" = not DNS (data model)

> **Superseded** by the final design: no "Présent" column and no automatic DNS. The heat holds everybody registered; the marshal uses "Retirer de la série", DNS and "Ajouter"; the page shows "N / M places" and flags the extra rows. See the `beach-meet` skill, "Places in the heat". The text below is the original proposal.
`swimresult`/`relay` have no presence column and Splash reads them directly, so no new column or
status. Instead presence is derived: **present = `resultstatus` is not DNS (3)**; absent = DNS.
Invariant: entries not DNS/WDR <= `maxentries` per beach event.
- `generateHeats` (beach): after building the single heat, if non-DNS entries > `maxentries`,
  randomly set the overflow to DNS. Never touch DSQ, EXH/HC or an existing DNS; regeneration keeps
  earlier toggles and only tops up the random DNS if still over.
- Late entry (`registerForEvent`) into a full event: created as DNS. Verify how it lands in the
  single heat after generation.
- HeatsPage (beach only): a "Présent" checkbox per entry bound to DNS. Checking = clear DNS,
  refused with a message when the event is full (mark someone absent first); unchecking = DNS.
- Backend enforces the invariant in the toggle / status-set path (not only the UI), and the
  validate-heat block from section 3 stays as the safety net.
- No `bsglobal` keys, no new tables, nothing for Splash to ignore.
- Marshalling sheet (section 5) lists all registered athletes, including the ones auto-DNS'd,
  so they can still claim a spot when they check in.
- Side effect: athletes dropped only for capacity are DNS in results/exports.

### 6. Docs, tests, housekeeping
- Tests: update `heat-generation.test.ts` beach cases (single heat, overflow > maxentries,
  empty shell heat); new tests for the position limit (backend guard) and for the
  position/marshalling HTML generators (row counts, per-event page breaks, no 16 cap).
- Update skills `beach-meet`, `heat-generation`, `docs/HEAT_GENERATION_RULES.md`, in-app guides
  `meet-beach_fr.md` / `meet-beach_en.md`, `packages/meet-app/CLAUDE.md` if channels change,
  `CHANGELOG.md`, `i18n` strings.
- Run `/meet-tests` (and `/team-tests` if the template change touches team-app).

### 7. Beach support in `gen:team-backup` (the roster regenerator)
`--type beach` exists, but the roster carry-over added in c2047ef (`--from-backup`, `--meets N`,
`--turnover PCT`) has only been exercised for pool. Make the same chain work for beach:
- Run `--type beach --meets 3 --turnover 10` and `--from-backup <beach.db>`; fix whatever breaks
  (beach numbers, up-categorized athletes, relay teams for the beach relays 604/621/622/624,
  `--serc` stays pool-only).
- `scripts/generate_entries_lxf.py` (`BEACH_EVENTS`, copied from the template) must follow the
  template change: Flags 601 and Sprint 602 distance 0 → 16. Add a test that the generator's
  beach catalog matches `config/template_beach.lxf`, so it cannot drift again.
- Prelim+Final split rule (`--lanes`): beach has no prelims in the app any more, so for
  `--type beach` it must never create split events; entries may exceed `maxentries`
  (the app then DNS's the overflow at heat generation).
- `gen:results` for beach (no longer optional): ~10% of registered athletes become DNS up front
  (no-shows), then the remaining ones are trimmed to `maxentries` (extra DNS, chosen at random),
  and the survivors get positions 1..n. This matches what the app does at heat generation.
- Update the `test-data-generators` skill and the CLAUDE.md script blurbs.

## Suggested commit order
1. Template 601/602 → 16 (+ test fixes)
2. `generateHeats` single beach heat + tests
3. Position limit (UI + backend + validate warning) + tests
4. Position sheet → Reports (remove button, N+4 rows)
5. Marshalling presence sheet
6. Beach support in the team-backup generator (+ entries generator catalog)
7. Docs/skills/CHANGELOG

## Decisions
1. One series applies to **all** beach events.
2. Sheet rows are capped at `maxentries`, no greyed extras.
3. Presence = not DNS; random DNS beyond `maxentries` at generation; toggled as sheets come back (5b).
4. Over `maxentries` at validation **blocks**.
