# Config — Shared Configuration Files

## Age Group Rules (`age-group-rules.json`)

One constant, `yearEndDate` (Dec 31): every category uses the age on Dec 31 of the competition's year (rulebook §1.1), pool and beach alike. Read by meet-app `src/main/ageGroupRules.ts` and team-app `backend/app/age_group_rules.py` (independent implementations, keep in sync). AGEDATE / season year, categories, up-categorization → **`age-groups` skill**.

## Combined Events (`combined-events-config.json`)

Single source of truth for cumulative point standings, consumed by meet-app (TypeScript `src/main/combinedEvents.ts`). Defines 10 categories for Canadian lifesaving with points scales and age/gender matching rules. **Editable at runtime without rebuild.** team-app had a Python port (`combined_events.py`) at one point; it was replaced (2026-06-16) and the replacement removed as dead code (2026-08-03) — see `packages/team-app/AGENTS.md`'s "Combined Events" section. team-app has no implementation of this today.

### Event filtering (what gets included)
- Individual events only (`relaycount = 1`)
- Pool events only (`distance >= 25` — excludes throwing events like "Lancer de précision")
- No admin/internal events (`internalevent != 'T'`)
- No finals linked to prelims (`preveventid < 1` — excludes separate final rounds)
- Must have an event number (`eventnumber IS NOT NULL`)

### Category matching
An event matches a category when its age group has:
- Same `agemin` as the category
- Same `agemax` (with -1 meaning no upper limit)
- Same gender (or event gender=0 for a combined/open category, e.g. "10 and under - girls and boys" — an individual event's gender=0 means ALL/unrestricted; gender=3, Mixed, is also matched here for backward compatibility with pre-ALL meets, since Mixed was the only non-M/F choice available for an individual event before ALL existed as an option)

## DSQ Codes (`dsq-codes.json` → `dsq.xml`)

`dsq-codes.json` is the single source of truth for disqualification codes, organized by meet type (`pool`, `beach`) plus a `serc` list. Each entry has a code, French/English names, and applicable options (`INDIVIDUAL`, `RELAY`).

`dsq.xml` is the generated Splash Meet Manager import file (Windows-1252, `<DSQITEMS>` format), built from the `pool`/`beach` lists only. Regenerate it with:

```bash
python scripts/generate_dsq_xml.py [--lang fr|en] [--type pool|beach] [--output FILE]
```

The `pool` list runs 1–56: 1–52 follow the Québec annex, 53–56 (Pool Lifesaver / Rescue Tow Relay) are ILS-only additions (#165 A6).

The `serc` list (4 codes, Règlements Québec Annexe 3 — §5.14.5) uses the **Québec numbering 1–4**, which are ILS S5-4 codes 7–10 (decision on #165 A5: keep Québec numbers; codes stay valid for stored rows). It is a separate, fixed set never fed into `dsq.xml`: SERC is a team-app-only judged event with no Splash/meet-app path at all. It's read at runtime by team-app's `backend/app/routers/serc.py` (`GET /api/serc/dsq-codes`) the same way `age-group-rules.json` is read by `age_group_rules.py` — see that file's `_config_path()`-style loader — and backs `PUT /api/serc/disqualification`, which lets the organizer/chief-judge flag a team DQ'd for a given SERC draw. A DQ'd (draw, team) contributes 0 to that draw's total and is excluded from that draw's ranking (rank omitted, not just last), per §2.4's "no rank or time" rule; the team's overall total simply doesn't include that draw's contribution.

## Swim style names (`swimstyle-names.json`)

English/French name per swimstyleid (pool 500-531, beach 601-624; ids with no entry fall back to the LENEX name). `name_fr` mirrors `SWIMSTYLE@name` in the templates; LENEX files keep the French name (Splash expects it). Both apps fill the event `nameEn` from it and the shared UI shows it via `eventDisplayName(event, lang)` (`shared-ui/src/logic/eventName.ts`). English names are drafts from `docs/ILS_COMPETITION_REFERENCE.md`, to be reviewed.
- **meet-app**: `src/main/swimstyleNames.ts` (packaged via `extraResources`)
- **team-app**: `backend/app/swimstyle_names.py` (Docker: `COPY config/swimstyle-names.json .`)

## Meet editor fields in LXF (`lenex-meet-fields.json`)

Single source of truth for where each meet editor field (MEETVALUES key) travels in LENEX, so a meet set up in either app arrives whole in the other (team-app → create meet → entries → export → meet-app → heats). Every field LENEX has a place for uses Splash's own place and format (checked against a real Splash export, `packages/team-app/tests/fixtures/meet_template.lxf`): MEET attributes (`name.en`, `city`, `state`, `nation`, `course`, `deadline`, `reservecount`, `startmethod`, `timing="AUTOMATIC"`, `touchpad="ONESIDE"`, `masters`, `organizer(.url)`, `hostclub`, `result.url`, `number`, `type`), `POOL` (lanes, name), `FACILITY` (name, street, city, state, nation), `QUALIFY` (from/until), `CONTACT`, `FEES/FEE` (cents). `dotfileKeys` are the Meet Manager settings LENEX has no place for (seeding, combine age groups, min per heat, fast heats, seed-last options, lane order…): they travel in the hidden `.meetvalues` zip entry (`{KEY: "TYPE;value"}`, Splash ignores dotfiles). AGEDATE is not in the map — both apps keep their own `<AGEDATE>` logic.

Read by both apps for every LXF they write and read — add a field here, not in code:
- **team-app**: `backend/app/lenex_meet_fields.py` — `export._add_meet_element` (both exports), `meet_parser.parse_meet_lxf` → `ParsedMeet.meetvalues`, applied by `_replace_current_meet_structure` (upload) and `_init_meet_from_template`. Docker: `COPY config/lenex-meet-fields.json .`
- **meet-app**: `src/main/lenexMeetFields.ts` — `importLenex` (`applyMeetLevelFields`: structure import takes all, entries import fills only empty fields), `exportMeetLenex` (+ `.meetvalues`), `exportLenexResults`. Packaged via `extraResources`.
- Tests: `packages/team-app/tests/unit/test_meet_course_roundtrip.py` (`TestExportMeetHeader`, `TestSplashFile`), `packages/meet-app/tests/lenex.test.ts` ("meet-level fields").

## Meet templates

| File | Type | swimstyleid range |
|---|---|---|
| `template_pool.lxf` | Pool (winter) | 500-531 |
| `template_beach.lxf` | Beach (summer) | 601-624 |

## Swimstyle ID ranges (`swimstyle-ranges.json`)

The known id series above, as data (`POOL`/`BEACH` → `{min, max}`, inclusive). **Widen a range here when a template gains a new style** — otherwise every import of that template warns. LXF imports in both apps check incoming `SWIMSTYLE` ids against it:
- **team-app** (`backend/app/swimstyle_check.py`): `find_new_swimstyles` flags ids outside both series (`reason: "out_of_range"`, even on an empty catalog or when a polluted catalog already has the id) alongside ids not in the catalog (`reason: "not_in_catalog"`). All LXF uploads (meet, entries, historical, results) → 409 `new_swimstyles`, `?force=true` overrides. A meet structure mixing pool and beach ids → 400 `mixed_swimstyles`, not overridable (`_replace_current_meet_structure`, checked before any write).
- **meet-app** (`src/main/swimstyleRanges.ts` + `checkLenexSwimstyles` in `lenex.ts`): the `file:import-lenex` handler pre-scans the file **before** it wipes the database — mixed pool/beach → refused; out-of-range ids → "Import anyway?" dialog. Packaged via `extraResources` in `package.json`.
- Tests: `packages/team-app/tests/unit/test_swimstyle_check.py`, `packages/meet-app/tests/swimstyle-ranges.test.ts` (includes "both shipped templates pass cleanly").
- Note: the team-app integration fixture `tests/fixtures/meet_template.lxf` is an older meet with relays at 538-540 — it's always uploaded with `?force=true`.

Templates are the single source of truth for event structure. They are loaded at meet creation
and reloaded (empty meet, no registrations) after a meet reset or result import:
- **meet-app**: File → Nouveau meet
- **team-app**: Admin → New Meet (pool/beach button), env vars `MEET_TEMPLATE_POOL` / `MEET_TEMPLATE_BEACH`
- **team-app reset**: After result import or admin flush, pool template is reloaded automatically
