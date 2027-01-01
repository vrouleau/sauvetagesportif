---
name: test-data-generators
description: The synthetic test-data generators (npm run gen:team-backup / gen:entries / gen:results) — team-app SQLite backup, LENEX entries file, results or hand-filled timing-sheet PDFs. Options, what each writes, the rules they follow (age categories, up-categorization, SERC, Prelim/Final by heat count) and the pitfalls. Use when you need test data, touch scripts/generate_*.py, generate_results.py or render-timing-sheets.mjs, or when a generator's output looks wrong.
---

# Test-data generators

Run from the **repo root**; `scripts/run-python.js` picks `python3` / `python` / `py -3`. Each takes `--help`. Never invent test data by hand-editing a DB when one of these fits. The end-to-end procedure (entries → heats → results → finals) is the `roundtrip-test` skill; this one is about the generators themselves.

| Need | Command | Script |
|---|---|---|
| A whole team-app meet (clubs, athletes, registrations, relays, SERC) | `npm run gen:team-backup -- --clubs 8 --athletes 150 --type pool --output team.db` | `scripts/generate_team_backup.py` (built on the entries generator + the team-app backend) |
| A LENEX entries file for meet-app | `npm run gen:entries -- --clubs 12 --athletes 300 --type pool --output entries.lxf` | `scripts/generate_entries_lxf.py` |
| Results in a meet-app DB | `npm run gen:results -- [meet.db] [--dsq-pct 5 --dns-pct 2 --dnf-pct 1 --seed N]` | `packages/meet-app/scripts/generate_results.py` |
| Hand-filled timing sheets (to test scan → OCR → validate) | `npm run gen:results -- [meet.db] --sheets-pdf sheets.pdf` | same + `packages/meet-app/scripts/render-timing-sheets.mjs` |

`--seed N` makes every generator reproducible. The meet-app `.smb` fixture generator no longer exists; to get data into meet-app use team-app (Restore DB → Télécharger LXF → File → Importer LENEX) or `gen:entries` directly.

## Team backup (`gen:team-backup`)
- `--type pool|beach` (`--from-backup` / `--meets N` / `--turnover PCT` roster carry-over works for beach too), `--season-year`, `--seed`, `--lanes N`, `--force` (otherwise it refuses to overwrite).
- `--allow-upcat on|off` = "Permettre le surclassement" (MEETVALUES `ALLOWUPCATEGORY`, always written explicitly). On: ~20 % of eligible athletes are entered one category up; up-categorized athletes are not drawn into relay teams, but one per team is swapped in afterwards (same gender) on relays of the category they're entered in, never their own lower one, keeping >= 2 real members of the relay's category (`age-groups`, `relay-entry` skills). The run aborts if any entry would be refused by the app.
- `--serc none|setup|scored` (pool only): SERC relay teams (swimstyle 530), config, draw order, scores, disqualifications.
- `--masters PCT` (pool only, default 0; also on `gen:entries`): PCT of the Open athletes are entered in the **Masters** category, with the X. Each individual race with an Open group gets, at random (~70 / 30, at least one of each), either Masters swimming with Open (`masters` skill: Masters groups 25-29 … 70-74, 75-99 in the event; a Prelim also gets a Masters Finale directe, flag on, numbered after the program, and its Open Final keeps 15-18 / 19+) or a Masters-only event entered directly. X athletes of a carried-over roster stay Masters.
- `--from-backup FILE.db` takes clubs + athletes (ids, names, birthdates, licenses, club PINs/emails) from an existing backup instead of drawing them (`--clubs/--athletes` not allowed); categories are recomputed for `--season-year`, skill / no-entry-time stay stable per athlete. `--turnover PCT` replaces that share by new young athletes. `--meets N` simulates successive meets: writes `<stem>-1.db … -N.db`, meet k+1 built from meet k's roster one season later; entries/relays/SERC are redrawn each time, results and best times are not carried over.
- Restore with Admin → Restore DB. Existing admin credentials (password hash, passkeys, recovery codes, and active sessions) are preserved across restores so you aren't locked out; club PINs in the fixture are random 6 digits (`select code, name, pin from clubs`), club 1 is the organizer.
- It uses the real backend (`_load_from_parsed`, models), so a schema change is picked up automatically; the restore runs `upgrade_schema`.

## Structure rules shared by `gen:entries` and `gen:team-backup`
- Events and their age groups come from the rulebook table `POOL_EVENT_BRACKETS` / `BEACH_EVENT_BRACKETS` in `generate_entries_lxf.py`: **fix that table when a rule changes** (e.g. 100m Portage mannequin plein + palmes and 200m Sauveteur d'acier are 15-18 / 19+ only). Entries only go to age groups the event has.
- **Age brackets never mix across Junior events**: 10-, 11-12 and 13-14 are always disjoint (`BRACKET_GROUPS`) — a style open to several of them gets one event per bracket (10- open/ALL, the others split M/F), and only 15-18 + Open (19+) share an event. Relays follow the same split; SERC (530) is the only unrestricted event. `test_junior_age_brackets_never_share_an_event` guards it.
- **Prelim → Final by heat count**: an individual event needing more than 6 heats (`ceil(entries / --lanes)`, `MAX_TIMED_FINAL_HEATS`, lanes default 8) becomes a Prelim + Final; otherwise a Finale directe. Relays are never split, and **beach events never are**: beach prelims are run on the beach, the app only handles the final (one heat, `maxentries` places). The beach event catalog (`BEACH_EVENTS`) is a copy of `config/template_beach.lxf`; `test_beach_event_catalog_matches_the_shipped_template` fails when they drift.
- Age = age on Dec 31 of the competition year (`age-groups` skill).

## Results (`gen:results`)
- Fills rows that have a heat and no result; idempotent. Pool: time = entry ± 5 %, reaction time, splits (50 m for 100 m+, one per relay leg). Beach: one heat of at most `maxentries` places (event `maxentries`, else `swimstyle.distance`, else 16; 0 = none) — `--noshow-pct` (default 10) of the athletes still in the running become DNS first, then random extras are trimmed to DNS down to `maxentries`, and the rest get sequential gap-free positions × 1000 (1..`maxentries`).
- **Status encoding is Splash's** (`resultStatus.ts`): DSQ = 2 (keeps its time + `dsqitemid`), DNS = 3, DNF = 5, EXH/HC = 4. Rows already carrying a status, and validated heats (`racestatus` 5), are never touched. (An earlier version wrote DSQ as 3 = DNS — don't reintroduce.)
- Exit meet-app first (the DB is written directly). Default DB: dev `%APPDATA%\SauvetageMeet-Dev\meet.db` vs packaged `%APPDATA%\SauvetageMeet\meet.db`; both present → it refuses, pass the path.
- `--sheets-pdf` (pool only, DB read-only, works with the app open): a random sample of the unresulted seeded lanes — at most `--max-pages` pages of 3 strips (default 5, `0` = all; same `--seed` = same draw) — `--blank-pct` (default 10) of them printed as hand-identified "Fiche vierge" strips (own `FV-…` barcode, Épreuve/Série/Couloir and swimmer written by hand, `"blank": true` in the truth file) — each with simulated handwriting (two chrono times differing by up to 50 ms, initials, ticked DNS/DNF, DSQ + 2-digit code); writes `<pdf>.truth.json` with what was "written". **The layout is not duplicated**: `render-timing-sheets.mjs` calls `generateTimingSheetsHtml` (`src/main/timingSheets.ts`, optional `handwriting` per strip) and prints it with headless Edge/Chrome (`BROWSER=<path>` to choose). Change the sheet format in `timingSheets.ts` and the PDF follows. No scanner noise is simulated.

## Tests
`packages/team-app/tests/unit/test_generate_team_backup.py` (up-categorization on/off, SERC, determinism, Prelim/Final, senior-only events, Masters incl. the entries export) and `test_generate_results.py` (statuses, idempotence, splits, sheets PDF; needs `node`, skips without a browser). Run: `cd packages/team-app && python -m pytest tests/unit/test_generate_team_backup.py tests/unit/test_generate_results.py -q`. Sheet layout: `npx vitest run tests/blank-timing-sheet.test.ts tests/scan-result-flag.test.ts` in `packages/meet-app`.
