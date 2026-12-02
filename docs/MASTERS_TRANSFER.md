# Masters: from registration to medals

How Masters swimmers are registered, swum and ranked, end to end: meet setup, registration in team-app,
the entries file, the prelims in Splash, the transfer script, the finals. For the users' side, see the in-app
guides (organizer: *Masters Events*, coach: *Masters Category*); for the code, the `masters` skill and
`packages/team-app/backend/app/masters.py`.

## 1. Why (Canadian championships)

Masters want to swim in the same **prelim heats** as Open/15-18 (to fill heats and share the timing-pad
session), but they get their **own finals and medals**. Splash runs those meets (touchpads), and Splash cannot
enter one athlete in two events: a Masters event is a separate event (`swimevent.masters='T'`).

So Masters are entered in the shared **prelim**, swim it, and are then **moved into a Masters Finale directe**
(their 5-year age groups) by `scripts/splash/masters_transfer.vbs`, which deletes them from the prelim.

Until 2026 this was done with ebimport (before team-app): prelims at 15-18 / 19+ only and an X set by hand on each
Masters athlete. From now on the coach just picks the **Masters** category in team-app, and the prelim carries the
Masters age groups. team-app doesn't reproduce the old set-up.

## 2. The flow at a glance

1. **Meet setup** (team-app or meet-app editor, §3): for each individual race, either Masters swim with Open
   (shared event with 15-18, 19+ and the Masters groups; a Prelim also gets its Open final and a Masters final), or a
   Masters-only event.
2. **Registration** (team-app, §4): the coach picks **Masters** in the category dropdown. The entry goes into the
   shared event (or the Masters-only event), in the athlete's 5-year group.
3. **Entries file** (Organizer → Télécharger LXF): each Masters swimmer gets `<HANDICAP exception="X"/>` (the X printed on
   start lists), each Masters event `type="MASTERS"`.
4. **Splash**: import the entries, generate heats, swim the prelims (touchpads).
5. **Transfer** (§4, §5): on a backup of `meet.mdb`, run the script. It moves every X athlete's prelim swim (time and
   status) into the Masters final of the same race and gender, in their age group.
6. **Finals**: the Masters finals are complete (everyone ranked on their one swim, per age group); then seed and swim the
   Open finals, which no longer include the Masters.
7. **Results**: export the results and import them in team-app as for any meet.

## 3. Meet setup

Per individual race and gender:

| Set-up | Event | "Nages Maîtres" flag | Age groups | Who registers |
|---|---|---|---|---|
| **Masters swim with Open** | Shared event (Prelim or Finale directe) | **off** | 15-18, 19+, 25-29 … 70-74, 75-99 | everyone; Masters as "Masters" |
| | Open Final (only after a Prelim, `preveventid` → prelim) | off | 15-18, 19+ **only** | nobody (qualification) |
| | Masters final (only after a Prelim): Finale directe, numbered after the program | **on** | 25-29 … 70-74, 75-99 | nobody (filled by the transfer; team-app doesn't offer it) |
| **Masters-only** | Masters event, Finale directe | **on** | 25-29 … 70-74, 75-99 | Masters, directly (the Open event keeps 15-18, 19+) |

A shared Finale directe needs no transfer: Masters are ranked in their own age groups in it.

Rules:
- Never tick "Nages Maîtres" on the shared event: team-app would then offer only Masters there, an imported entry
  there would become Masters, and the script would not take it as a prelim.
- The prelim's **event** gender must equal its Masters final's (M or F), not 0 (All): the script pairs on swimstyle +
  event gender (see the appendix: the 2026 V9 `.smb` had gender-0 prelims).
- Masters relays (age by sum, groups 100-139 … 260+) and line-throw pairs can be set up the same way. team-app's
  Masters category covers individual events only; the script moves a relay team only when **all** its members have the X
  (from their individual Masters registrations, or remembered from a previous meet).
- The meet-level "Nages Maîtres" (MEETVALUES `MASTERS`) changes nothing about the events.

## 4. Registration in team-app, and running the transfer in Splash

**team-app** (rules in `backend/app/masters.py`):
- An Open-aged athlete (25+ for the Masters groups) can be put in the **Masters** category. Per race, the entry goes into the
  shared event that has Masters groups, else into the Masters-only event; the Masters final of a shared Prelim is refused
  (422).
- **One category per meet, Masters included**: Open + Masters is refused (409 `mixed_age_codes`). The X marks the
  athlete for the whole meet, so a mixed athlete would lose their Open swims to the transfer.
- The X (`members.handicapex`) follows the category and is remembered: in the athlete's next meet the dropdown starts at
  Masters. There is no Exception checkbox in team-app (meet-app keeps one).
- The entries LXF writes the X from the meet's Masters entries and puts each one in the athlete's 5-year group.

**Splash, on the day:**
1. Import the entries, generate heats, swim the prelims (touchpads write `SWIMTIME`).
2. Back up `meet.mdb`, put `scripts/splash/masters_transfer.vbs` + `.bat` beside it (the `.bat` expects `meet.mdb` in its
   own folder), run the `.bat`.
3. Check the per-event counts, open the Masters finals, seed/print. Do this **before** seeding the Open finals: until
   then Masters are in the prelim results and can take Open final places.

Pre-flight checks (see §6): bump the array sizes, run on a throwaway copy with simulated results
(`simulate_results.vbs` in the ebimport repo), confirm every prelim has its Masters final with the same gender, test relays.
Test data for team-app: `npm run gen:team-backup -- --clubs 8 --athletes 600 --type pool --masters 30 --output team.db`
(more athletes or fewer `--lanes` = more Prelims, so more Masters finals).

## 5. What the script does (`masters_transfer.vbs`)

Runs on Windows against Splash's Access file (`meet.mdb`) via ACE OLEDB
(Microsoft Access Database Engine 2016 Redistributable, matching bitness of `cscript`).
`masters_transfer.bat meet.mdb` wraps `cscript //nologo masters_transfer.vbs <mdb>`.
Run **after** the prelims have times.

Steps:

1. `BSUIDTABLE.LASTUID` (`BS_GLOBAL_UID`) is the id allocator; new ids are `LASTUID+1…`, written back at the end.
2. Reads `LANEMIN/LANEMAX` from `SWIMSESSION`, `AGEDATE` from `BSGLOBAL.MEETVALUES` (`AGEDATE=D;YYYYMMDD…`, default 2026-12-31).
3. **Marks Masters**: every `ATHLETE` with `HANDICAPEX='X'` gets all their `SWIMRESULT.BONUSENTRY='T'`.
   (`HANDICAPEX='X'` comes from LENEX `<HANDICAP exception="X"/>`, which team-app writes for every Masters registration, §4.)
   Relays: a `RELAY` is marked `BONUSENTRY='T'` when **all** its `RELAYPOSITION` members are `X`.
   If nothing is marked → fallback: treat everyone aged ≥ 25 at `AGEDATE` as Masters.
4. **Pairs events** by key `SWIMSTYLEID_GENDER`:
   prelims = `SWIMEVENT WHERE ROUND=2 AND MASTERS='F'`, finals = `ROUND=1 AND MASTERS='T'` (Timed Final).
   Round codes are the Splash ones (same as `meet-app/src/main/rounds.ts`: 1 TIM, 2 PRE).
5. **Individuals**, per paired prelim: for each marked `SWIMRESULT` with `SWIMTIME>0`:
   compute age at `AGEDATE`, pick the Masters final's age group (`AGEMIN` 25…99, `AGEMAX<0` = open-ended),
   create `HEAT` rows after the final's current max heat (fills `LANEMIN..LANEMAX`, 1 new heat per lane-full),
   insert a `SWIMRESULT` on the final (**keeps `SWIMTIME`, `ENTRYTIME`, `REACTIONTIME`, `RESULTSTATUS`**, `ENTRYCOURSE=0`),
   then **delete the prelim `SWIMRESULT`**.
6. **Relays** (prelim events with `RELAYCOUNT>1`): same pairing; target age group by **sum of ages**
   if the final's groups start ≥ 100, else by youngest member's age (`RELAY.AGEMIN`); copies `RELAY` + `RELAYPOSITION`, deletes the originals.
7. Prints per-event counts.

Sister scripts in that repo (not copied; copy if needed): `simulate_results.vbs` (random times ±5 % of entry time, for testing),
`populate_relay_finals.vbs` (fills empty relay finals from their `PREVEVENTID` prelim by NAME+CLUBID).

## 6. Known weak spots (review before championships)

| Issue | Detail |
|---|---|
| `BONUSENTRY` is overloaded as the "is Masters" marker | Real bonus entries (`seedbonuslast`) on those rows are lost/overwritten; the final row is written without it. Re-running is idempotent only because moved rows are deleted. |
| Fixed VBScript array sizes | `srIds(500)`, `pEids(100)`, `fagIds(50)`, relays `500`: an event with > 500 Masters, or > 100 prelim events, overflows. Raise or use `Dictionary`/`ArrayList`. |
| ~~Only entries with `SWIMTIME > 0` move~~ | Fixed: all marked rows move with their status (see Decisions). |
| No `MASTERS='T'` final found for a style/gender → silently skipped | Add a warning line. |
| Age-group missing for an age (< 25, or hole) → silently skipped, and **not deleted** | Fine, but log it. |
| Deletes the Masters' prelim result | Prelim ranking/qualification for Open no longer shows them (probably wanted). A "copy, don't delete" mode is an option. |
| `ROUND=1` only | A Masters final built as `FIN` (9) would not be found. |
| Columns not carried over | e.g. `LATEENTRY`, `INFOCODE`, `LANE` fixed by heat order (not by time), `RANK`/points. Splash recomputes ranks in Results. |
| Their doc says `EXCEPTIONNAGEUR`, the script uses `HANDICAPEX` | Script is right for the `.mdb` we tested; the ebimport doc is stale. |

## 7. Decisions (owner, 2026-11-29)

1. **DNS/DNF/DSQ Masters move too**, from the big (Open) prelim to the Masters final, keeping their `resultstatus`
   (and `dsqitemid` for DSQ). So the move condition becomes `swimtime>0 OR resultstatus>0` (NT with no status: still move, it is a Masters entry).
2. **Prelim rows are removed** after the move (no "keep both" mode needed).

Implications:
- `scripts/splash/masters_transfer.vbs` is **patched** for decision 1: the `SWIMTIME > 0` gate is gone (individuals and relays), a NULL time becomes 0,
  and `DSQITEMID` is selected and copied to the final (`NULL` when empty). **Untested** (no Splash/Access here): run it on a copy of an `.mdb` first, and confirm
  `SWIMRESULT.DSQITEMID` / `RELAY.DSQITEMID` exist in the Access file (they do in the Postgres schema).
- The transitory prelim is only a vehicle to build Masters finals (no reports printed from it); the moved status rows also answer "why isn't X in the final?" (they show DNS/DNF/DSQ there).
- meet-app design above: set `includeStatuses` default to true and drop the `deletePrelim` option (always delete).

3. **Masters final is always a Timed Final** (round 1, everyone ranked on their one swim). Not a `FIN` after a Masters-only prelim with A/B qualification, so
   meet-app's existing qualification flow does not apply.

## 8. Doing the same in meet-app (SauvetageMeet) — proposal, not implemented

meet-app already has every ingredient; there is no UI/backend for the move.

| Ingredient | Where it lives today |
|---|---|
| Masters flag on event | `swimevent.masters` ('T'/'F'): `db.ts` ~793/2630, editor checkbox `shared-ui/src/pages/EventsPage.tsx:1986` (`t.events.eventPanel.mastersSwim`), LENEX `type="MASTERS"` (`lenex.ts:1641`) |
| Masters flag on athlete | `athlete.handicapex` ('X'): imported from LENEX `HANDICAP exception` (`lenex.ts:776-788`), written by team-app (`export.py:457`, `api.py:2367`) |
| Round codes | `rounds.ts`: TIM 1, PRE 2, FIN 9 — identical to Splash |
| Prelim → Final machinery | `db.ts`: `getFinalCandidates` (~2965), `setQualification`, `autoQualify` (~3310), `seedFinals` (~3389); linked by `swimevent.preveventid` |
| Heat generation | `generateHeats(eventId?, sessionId?)`, IPC `db:generate-heats`; seeding by `entrytime` / `swimtime` |
| Relay equivalents | `relay`, `relayposition`, `getFinalCandidatesRelay` |

Important difference: meet-app's Prelim→Final is a **qualification** flow (top N per age group, A/B finals,
`preveventid` link, prelim age groups get `useformedals/useforscoring='F'`). The Masters case is a
**different** relationship: Masters final is a separate *Timed Final* event (`masters='T'`) with **no** `preveventid`
to the Open prelim. Don't reuse `preveventid`/qualcode for it, or the prelim's medal flags get flipped off for everyone.

### Proposed design

**Backend (`packages/meet-app/src/main/db.ts`)** — new `transferMastersToFinals(opts, db?)` returning per-event counts + skipped list:

1. Pair `swimevent` rows: prelim (`round=PRE`, `masters='F'`) ↔ Masters final (`round=TIM`, `masters='T'`) by `swimstyleid` + `gender`
   (relay: same, `relaycount>1`). Same logic as the VBS.
2. Select Masters: `athlete.handicapex='X'` (individual); all members `'X'` (relay). Drop the "age ≥ 25" fallback or make it an explicit option.
   Do **not** use `bonusentry` as a marker — pass ids in memory.
3. Move rows with times (`swimtime>0`) — optionally also DNS/DNF/DSQ via a `includeStatuses` flag; compute age with the existing matching-age rule
   (`db:get-matching-age` / `config/age-group-rules.json`), not a raw `AGEDATE` year diff; choose the Masters final's age group.
4. Insert a `swimresult` on the final (keep `swimtime`, `entrytime`, `reactiontime`, `resultstatus`, `entrycourse`) and assign `heatid`/`lane`.
   These rows **already have swim times**, so the heats are a record of the prelim swim, not seeding for a race: keep the VBS behaviour
   (new heats after the final's max heat, lanes filled in order) rather than calling `generateHeats`, which would re-seed them.
   Relay: copy `relay` + `relayposition` (age group by age-sum when final groups have `agemin ≥ 100`).
5. Delete (or keep, per option) the prelim rows. Run in a **single transaction**; must work in both SQLite and shared PG (`describe.each(['sqlite','pg'])`, ids via `nextId`, `smb.ts` global ids).
6. Idempotent: skip if the athlete already has a row on the final.
7. Dry-run mode returning the plan so the UI can show "N athletes, M relays, K skipped (reason)" before committing.

**IPC**: `db:transfer-masters` (`{ eventId?: number; dryRun: boolean; deletePrelim: boolean; includeStatuses: boolean }`), preload `window.api.db.transferMasters`, adapter in `meetApiElectron.ts`, i18n FR/EN (`shared-ui/src/i18n.ts`). No `shared-ui` change needed unless the button moves there (see below); team-app doesn't need it.

**Where to put the button** (ranked):

1. **Finals tab toolbar** — `packages/meet-app/src/renderer/src/pages/FinalsPage.tsx` ~line 377, next to *Auto-qualifier / Effacer séries / Générer séries finales*.
   New button **"Transférer les Masters"** (FR) / "Transfer Masters" (EN). Shows for the selected prelim event, plus an "all events" option via a confirm dialog.
   Best fit: the Finals tab is where prelim → final work already happens, it is meet-app-only (no shared-ui change), and `alert/confirm` must go through the existing `nativeDialogs.ts`.
   Caveat: that page lists events with a `preveventid` link; Masters finals aren't linked, so the page needs a "Masters" group/section or the button must live outside the event list (toolbar level, acting on all or on the selected prelim).
2. **Menu Outils** — `src/main/index.ts` ~2346 (`label: 'Outils'`, currently only *Clés API Gemini…*): add **"Transférer les Masters vers les finales…"** that sends `menu:transfer-masters`; `App.tsx` listens (with the cleanup rule from CLAUDE.md) and calls the IPC after a confirm. Good for a one-shot, whole-meet action; low discoverability. Keep both entry points calling the same IPC.
3. **Heats tab** (`HeatsPage.tsx`) — after prelims are scored, but that page is the runner/timing screen; weaker fit.

Recommendation: implement (1) with (2) as a menu shortcut, same backend call.

**Tests**: new `tests/masters-transfer.test.ts` (individual + relay, age-group routing, idempotency, unmatched event warning, dry-run, rollback on error), both backends.

**Team-app / LXF**: nothing needed for meet-app flow — `handicapex='X'` already travels team-app → LXF → meet-app. Open questions: should results export (`exportResultsLenex`) emit both the Open prelim and the Masters final for team-app history? Check it handles a `masters='T'` TIM event next to a PRE event with the same event number.

## Appendix — Audit of the Canadian championships 2026 (Laval, May 2026)

Read-only analysis of `Championnats canadiens 2026 V9.smb` (structure only) and `CanadienMai2026.mdb` (the meet after the
transfer, with results), 2026-12-02.

**Structure** (`.mdb`): per race and gender, a Prelim (round 2, flag off, `[15-18]`, `[19-99]`, no medals), an Open Final
(round 9, `preveventid` → prelim, `[15-18]`, `[19-99]`, 2 heats = A/B) and a Masters Finale directe (round 1, flag on, numbered
100-113, `25-29 … 70-74`, `75-99`; mixed relays by age sum `100-139 … 260+`). The 100 m obstacles Masters events (#5, #7) use
another style than the 200 m prelim: Masters-only, entered directly. 31 athletes had the X, all aged 26-72.

**Transfer result** (`.mdb`): it worked. Every row in a Masters final is an X athlete (149 individual swims, all with a time,
all in the right 5-year group); Masters relays and line-throw pairs are all-X teams in the right group; no X athlete is in an
Open final. Left over:
- 3 X athletes still in prelims (#1, #18, #19), no time, status 6 (WDR/forfeit): the version used then only moved swims with a
  time. The 2026-11-29 patch moves them too.
- 1 all-X line-throw pair (#25, Oakes/Oakes, status 13, no time) still in the prelim, same reason.
- #107 (M line throw, Masters) has Schouten/Yeh **twice** (team numbers 0 and 1, same time 21.65): a duplicate to check
  (entered directly and also transferred, or copied twice).

**V9 `.smb`**: all prelims have event gender 0 (All) and event number 0, with M- or F-only age groups. With that file the script
would pair **only** the mixed portage relay (#110): `1105_0` never matches `1105_1`/`1105_2`. The `.mdb` has the genders and
numbers set, so it was fixed before the transfer. Check this before reusing V9.
