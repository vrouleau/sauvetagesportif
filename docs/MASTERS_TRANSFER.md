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
5. **Transfer** (§4, §5): on a backup of `meet.mdb`, run the script (in meet-app: **Outils → Transférer les Masters vers les finales…**, §8). It moves every X athlete's prelim swim (time and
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

`scripts/splash/populate_relay_finals.vbs` (copied from the ebimport repo): for a meet run in Splash, fills the empty relay finals
(Splash creates `RELAY` rows with no `RELAYPOSITION`) from their `PREVEVENTID` prelim by NAME+CLUBID. Run it after the finals are
created, before the Masters transfer if relays are involved. **`.mdb` only** (ACE provider, `cscript populate_relay_finals.vbs meet.mdb`);
meet-app needs nothing equivalent, `setQualificationRelay` copies the roster itself.

Sister script in that repo (not copied; copy if needed): `simulate_results.vbs` (random times ±5 % of entry time, for testing).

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

## 8. In meet-app (SauvetageMeet): "Transférer les Masters"

meet-app does the transfer itself, no script: **Outils → Transférer les Masters vers les finales…** (a menu item
only: it's a championship corner case, not something for the Finales tab).

1. A dry run lists what will move, per Masters final (`#prelim → #final : n`), the swims with no time and no status
   yet (prelim not finished?) and the Masters swims that will stay in the prelim, with the reason (no Masters final
   for that race, no age group for their age, no birthdate).
2. After confirmation, everything moves in one transaction. Then validate the Masters finals, print their results,
   and auto-qualify / seed the Open finals.

Same rules as the script (pairing on swimstyle + event gender; X athletes; relays when every member is X, by age sum
when the final's groups start at 100, else the youngest member; new heats after the final's last one, filled in
order), with these differences:
- **The row moves** (`swimeventid`, `agegroupid`, `heatid`, `lane` updated in place): time, status, DSQ code, reaction
  time, splits and relay members go along, nothing is copied or deleted. No `BONUSENTRY` marker, no age-25 fallback,
  no array limits.
- **A gender-0 prelim pairs by the swimmer's gender** (the 2026 V9 `.smb` case).
- The age is the meet's matching age (age on Dec 31 of the season year, `athleteMatchingAge`), like everywhere else
  in meet-app; heats of the final are ordered by age group, then time.
- Nothing is skipped silently; running it again moves only what's left.
- It works the same on SQLite and on a shared Postgres (ids from `nextId`).

Code: `packages/meet-app/src/main/mastersTransfer.ts` (`transferMastersToFinals({ dryRun })`), IPC
`db:transfer-masters`, renderer `src/renderer/src/mastersTransfer.ts` (the dialogs, called from `App.tsx` on `menu:transfer-masters`),
tests `tests/masters-transfer.test.ts` (both backends).

Run it **before** auto-qualifying: meet-app's qualification matches a prelim age group to the final's by ages and
falls back to the final's first group, so a Masters group left in the prelim (25-29, …) would qualify into 15-18.
The Masters final must not be linked to the prelim (`preveventid`): that link is the Open final's, and it turns the
prelim's medals off.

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
