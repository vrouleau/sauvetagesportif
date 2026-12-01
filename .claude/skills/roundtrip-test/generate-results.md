## Generate Results (test script — relay + beach + DSQ codes)

Fills realistic random results into all `swimresult`/`relay` rows that have a heat assigned and no result yet. Useful for end-to-end testing of the results export / finals flow without running a real competition. Handles **individual + relay** results (`relay`/`relayposition`), uses **sequential beach positions** per heat instead of pool times when `MEET_TYPE=BEACH` (positions only 1..`maxentries`: `--noshow-pct`, default 10, makes that share of the athletes DNS first, then random extras are trimmed to DNS down to `maxentries`), assigns a real `dsqitemid` reason code (from the meet's own seeded `dsqitem` table, filtered individual-vs-relay via `dsqitem.options`), and takes the DSQ rate as an argument (default 5%). Pairs with the top-level `scripts/generate_entries_lxf.py` (see root `CLAUDE.md`) as the second half of an end-to-end synthetic-meet testing pipeline. (This replaced the older `simulate_results.py`/`.bat`, a pool-times-only subset, removed 2026-11 — `generate_results.py` is a strict superset.)

- **Script**: `npm run gen:results -- [db_path] [options]` (root or `packages/meet-app`; runs `packages/meet-app/scripts/generate_results.py` via `scripts/run-python.js`)
- **Statuses** (Splash encoding, `resultStatus.ts`): DSQ = 2 (the time is kept, plus a `dsqitemid`), DNS = 3, DNF = 5, exhibition/HC = 4 (keeps its status, gets a time). Rates: `--dsq-pct` 5, `--dns-pct` 2, `--dnf-pct` 1. Rows that already carry DNS/DNF/WDR/DSQ and validated heats are never touched. Pool: reaction time (individual), splits every 50m for 100m+ swims and one per relay leg.
- **Default DB**: auto-detects `%APPDATA%\SauvetageMeet-Dev\meet.db` (unpackaged, i.e. `npm run dev` — matches `app.setName()` in `src/main/index.ts`) vs. `%APPDATA%\SauvetageMeet\meet.db` (packaged build). **If both exist, the script refuses to guess and asks for an explicit path** — silently running against the wrong one used to look identical to a real "0 results, nothing to simulate" run (bit us for real once: `npm run dev` writes to `-Dev`, but an old hardcoded default pointed at the non-`-Dev` path).
- **Hand-filled sheets instead of DB results**: `npm run gen:results -- [db_path] --sheets-pdf sheets.pdf [--dsq-pct/--dns-pct/--dnf-pct/--seed]` (pool only; the DB is opened read-only). Prints a random sample of the seeded lanes that have no result (`--max-pages N`, default 5 pages of 3 strips; `0` = all) as timing-sheet strips (`--blank-pct N`, default 10 %, of them as hand-identified "Fiche vierge" strips) with simulated handwriting (pen font, jittered): two chrono times + initials, a ticked DNS/DNF box, or DSQ with a 2-digit code from the meet's `dsqitem`. Print/scan or photograph the PDF to test scan → OCR → validate; `sheets.truth.json` lists what was "written" on each strip. The layout is **not duplicated**: `scripts/render-timing-sheets.mjs` calls `generateTimingSheetsHtml` (`src/main/timingSheets.ts`, optional `handwriting` per strip) and prints it with a headless Edge/Chrome (`BROWSER=<path>` to choose). Change the sheet format in `timingSheets.ts` and the generated PDF follows. No scanner noise is simulated.
- **Side effect**: marks affected heats as official (`racestatus=5`).
- **Idempotent**: only fills rows where the result is still NULL/0 — safe to re-run after generating finals.
- **Scope**: does *not* generate heats or seed Finals from qualifiers (that logic — `generateHeats`, `autoQualify`, `seedFinals` — is TypeScript-only, no CLI equivalent). It only fills rows that already have a real `heatid` and no result yet, matching the standard two-pass workflow: generate prelim/timed-final heats in-app → run this script → qualify + generate Final heats in-app → re-run this script.

```bash
# Default path, default rates
npm run gen:results

# Custom path, DSQ rate (percent), reproducible
npm run gen:results -- "C:\path\to\meet.db" --dsq-pct 15 --seed 7
```

End-to-end synthetic meet, from nothing (full step-by-step procedure in the root `README.md`, "End-to-end test with a large meet"):
```bash
python scripts/generate_entries_lxf.py --clubs 8 --athletes 120 --type pool --output entries.lxf
# meet-app: File -> Importer LENEX (entries.lxf), then "Générer séries", then exit
npm run gen:results
# meet-app: qualify + generate heats for any Finals, then exit
npm run gen:results
```

## Fixture data

- Generator: `npm run gen:team-backup -- --clubs N --athletes N --type pool|beach --output team.db [--allow-upcat on|off] [--serc none|setup|scored] [--seed N]` (`scripts/generate_team_backup.py`; the meet-app `.smb` fixture generator was removed)
- Output: a team-app SQLite backup (structure, clubs, athletes, registrations, relays, optional SERC) — Admin → Restore DB
- To get it into meet-app: Organizer → Télécharger LXF, then File → Importer LENEX (or `scripts/generate_entries_lxf.py` for an LXF directly)
