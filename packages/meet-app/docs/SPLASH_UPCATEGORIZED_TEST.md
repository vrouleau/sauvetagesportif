# Splash test session — up-categorized athletes (issue #150)

**Goal:** decide whether meet-app can fix up-categorized (surclassé) swims for Splash by
**widening the age group in the exported `.smb`** (lower `agemin` / raise `agemax`, keep the
printed name), instead of faking birthdates. Background: `UPCATEGORIZED_VS_SPLASH.md`.

Target flow: team-app → LXF → meet-app → `.smb` → **Splash (meet day, printed reports, results
LXF)** → team-app. Everything that matters happens inside Splash, so this session decides the fix.

Time needed: about 1 h 30. Fill in the **Results sheet** at the end as you go.

---

## 0. Preparation

| Item | Detail |
|---|---|
| Splash | Same version as the audit (geologix `11.85099`) if possible. Write down the exact version. |
| Input file | `meet_e2_e6_e7_scanfix.smb`, the meet-app export used in the audit (events 2, 6, 7; groups 15–18 and 19+; `AGEDATE` 2026-12-31; 8 athletes born 2012). |
| Database | Restore into a **new, empty** Splash database each time a step says "fresh restore". Never use the real meet database. |
| team-app | A **dev/local** instance (`docker compose up -d`, PIN 314159), not production, for step 6. |
| Capture | Screenshots or "print to PDF" for every report, plus the files listed in section 8. |

Splash's age for every check below = **age on the meet's age-calculation date (2026-12-31)**.
First check that this date is still 2026-12-31 in the meet settings. If it is different, recompute the
birthdates below before starting.

---

## 1. Baseline — when does Splash drop the swims? (T0)

1. Fresh restore of `meet_e2_e6_e7_scanfix.smb`.
2. **Right after the restore**, before clicking anything else, open event 2 and look at the 8
   athletes born 2012. Are they under **15–18**, or under "???"/"EXB"/no group?
3. If they still have their group: open results, run the ranking/places calculation, then print
   the event 2 results. Note the **first action** after which they lose their group.
4. Save, close Splash, reopen the database. Look again.

> **Why:** if the swims are already dropped at load, only a `.smb` that is **already widened**
> gives a real answer to steps 2–4 (editing the group in Splash after the drop may not bring them
> back). In that case, go straight to **1b**.

## 1b. Pre-widened file (T0b) — use when T0 shows the swims are dropped at load

`scripts/widen_smb_agegroups.ts` writes a copy of the `.smb` that already has the widening the
export fix would do. Nothing else in the file changes (birthdates, results and ids are copied byte for byte).

```powershell
cd packages\meet-app
npx tsx scripts\widen_smb_agegroups.ts C:\path\meet_e2_e6_e7_scanfix.smb --dry-run   # report only
npx tsx scripts\widen_smb_agegroups.ts C:\path\meet_e2_e6_e7_scanfix.smb             # writes ...-widened.smb
```

What it does, per individual age group:
- Lowers `agemin` to the youngest entrant's age on AGEDATE (up-categorized athletes).
- Raises `agemax` by **at most 1 year** (a "10-" athlete who is 11 on AGEDATE). An athlete who is
  older than that is listed as an entry to fix, not widened.
- Writes the natural label (`15-18`, `10-`, `19+`) into `NAME` when the group has none. A group
  that already has a name keeps it. `--no-name` skips naming (to compare what Splash prints).
- Leaves relay groups alone, and warns if swims already have no group (a file that went through Splash).
- Prints each overlap with another group of the same gender in the event: those are the T2 cases.

Expected on the audit file: event 2, 6 and 7's 15–18 groups → 14–18 named "15-18", 8 swims each.

Then:
1. Fresh restore of `meet_e2_e6_e7_scanfix-widened.smb`. **Do not edit any age group.**
2. Run the T1 checks (step 2, item 4) on this database.
3. For T2 and T3, add the extra groups and test athletes by hand as described, but set the
   widened values yourself (15–18 is already at 14; make the "10-" group 0–11 named `10-`).
4. In the Results sheet, add "(pre-widened)" next to each answer.

## 2. Widen + name (T1)

1. Fresh restore.
2. **Before any other action**, open event 2's age group 15–18 in Splash's editor:
   - Min age **15 → 14**, max stays 18.
   - Name/label field (if the editor has one): **`15-18`**. Write down the field's exact label.
3. Do the same for events 6 and 7.
4. Check, for event 2:
   - [ ] The 8 born-2012 athletes are in 15–18 (not "???").
   - [ ] After the ranking calculation they have a **place** and points, mixed in with the born-2011
     athletes by time.
   - [ ] Print the event results: the group header reads **15-18**, not 14-18.
   - [ ] If the editor has no name field, or the name is ignored, write down what prints.
5. If T0 showed that the swims are dropped at load and they did **not** come back here, try
   Splash's own re-assign or recalculation commands (if any), and note which one brings them back.

## 3. Overlap with a younger group (T2) — the step everything else depends on

Same database as T1 (15–18 already widened to 14).

1. In **event 6**, add a real **13–14** age group (same gender as the event). Note where Splash puts it
   in the group order (before or after 15–18).
2. Add a test athlete **"TEST Treize"**, born **2012-06-15** (14 on the age date), and enter them
   in event 6, **13–14**. Enter a time for them.
3. Check:
   - [ ] The 8 up-categorized athletes **stay in 15–18**.
   - [ ] TEST Treize stays in **13–14**.
   - [ ] Each swim is ranked **once only**: none appears in both groups' results.
4. Simulate meet-day edits on one up-categorized athlete in event 6:
   - [ ] Change their time and confirm it. Still in 15–18?
   - [ ] Set DSQ, then clear it. Still in 15–18?
   - [ ] Remove them from their heat and put them back (or re-seed the heat). Still in 15–18?
   - [ ] Run any Splash re-assign, re-sort or recalculation commands. Still in 15–18?
5. Save, close, reopen. Recheck the boxes above.

## 4. Under-13: season start vs age date (T3)

Our 10-and-under and 11–12 brackets use age at **season start (2026-09-01)**. Splash uses
2026-12-31. This checks the `agemax` direction of the same fix.

1. In **event 7**, add two age groups: **0–11 named `10-`** (natural 0–10, already widened by
   one) and **11–12**.
2. Add **"TEST Dix"**, born **2015-10-15** (10 on Sept 1, 11 on the age date). Enter them in event 7,
   group **10-**, with a time.
3. Add **"TEST Onze"**, born **2015-03-01** (11 on both dates). Enter them in event 7, group **11–12**,
   with a time.
4. Check:
   - [ ] TEST Dix stays in **10-** and is ranked there.
   - [ ] TEST Onze stays in **11–12**.
   - [ ] Neither is ranked twice.
   - [ ] Printed header reads **10-** (or whatever the name field shows).

## 5. Printed reports (T4)

Print to PDF, from the same database:
- [ ] Results of events 2, 6, 7 (all groups)
- [ ] Medal / podium report, if you use one on meet day
- [ ] Club points / standings, if you use one on meet day

Check that the headers show the names (15-18, 10-) and that every widened swim has a place.

## 6. Results LXF out of Splash → team-app (T5)

1. Export the results LXF from Splash (the export you normally use after a meet).
2. Open the LXF in a text editor and find event 2:
   - [ ] The `AGEGROUP` shows `agemin="14"` and which `name`? Write it down.
   - [ ] The 8 born-2012 athletes have a `RESULT` **and** a `RANKING` with a place.
3. In **dev** team-app: Organizer → Importer résultats → that LXF.
   - [ ] Import succeeds with no error or warning about age groups.
   - [ ] One born-2012 athlete's history shows the event 2/6/7 results with the right times.
   - [ ] Their best time was updated, if the time is better.

## 7. Fallback check — DOB shift (T6, only if T2 fails)

1. Fresh restore. Do **not** widen anything.
2. Change one born-2012 athlete's birthdate to **2011-12-31**.
3. Check that this athlete keeps their 15–18 group and is ranked (should match the old manual
   workaround).
4. Export the results LXF and import it into dev team-app. Check that the result attaches to the
   **existing** team-app athlete (not a new duplicate), even with the wrong birthdate.

---

## 8. Bring back

- The Splash database after all the tests (`.mdb`, or a Splash `.smb` backup of it)
- The results LXF from step 6
- The PDFs from step 5
- The completed Results sheet below
- Screenshots of the age-group editor (to see which fields exist: name, min/max, min2/max2, …)

## Results sheet

| # | Question | Result | Notes |
|---|---|---|---|
| | Splash version / age date | | |
| T0 | When are the born-2012 swims dropped? (at load / after action ___ / never) | | |
| T0b | Pre-widened file: born-2012 swims keep their group after load | yes / no / not run | |
| T1 | Widened 14–18 keeps them in the group and ranks them | yes / no | |
| T1 | Name field exists (label) and prints instead of 14-18 | yes / no | |
| T2 | Up-categorized stay in 15–18 next to a real 13–14 | yes / no | |
| T2 | No double ranking | yes / no | |
| T2 | Survive time edit / DSQ / re-seed / recalculation / reopen | yes / no (which failed) | |
| T3 | 0–11 "10-" group keeps TEST Dix next to 11–12 | yes / no | |
| T4 | Reports correct (headers + places) | yes / no | |
| T5 | Splash LXF has widened AGEGROUP + rankings | yes / no | |
| T5 | team-app imports it correctly | yes / no | |
| T6 | DOB shift works and team-app matches the athlete | yes / no / not run | |

## What each outcome means

| Outcome | Implementation |
|---|---|
| T1 + T2 + T3 pass | **Export-time widening** in the `.smb` writer only (`smb.ts`, `agegroup` table): widen to the Splash ages of the actual entrants, write the natural name. No change to the meet-app DB. |
| T1 passes, T2/T3 fail on overlap | Widen only where no other group of the event covers that age. Otherwise **DOB shift at export** for those athletes (T6). |
| T1 fails (widening ignored or swims not kept) | DOB shift at export for every up-categorized athlete (T6). |
| Name field missing or ignored | Same plan, but the printed header will read 14-18. Decide whether that is acceptable. |
| T0: dropped at load, T0b passes | Export-time widening works; the drop only happens if the file isn't already widened. |
| T0: dropped at load, T0b fails too | Widening doesn't help at all: DOB shift at export (T6). |

## Planned implementation (only if the tests pass — nothing written yet)

**Widening at `.smb` export, recorded in `BSGLOBAL`, undone at `.smb` restore.**

Decisions (2026-11-29):
- **Up-categorization is one year at most** (règlement). So `agemin` is lowered by **at most 1**
  (15-18 → 14–18, 13-14 → 12–14, 19+ → 18+), and "10-" gets `agemax` + 1 (→ 0–11) for the
  season-start case. Only the groups that actually hold such an athlete are changed: a meet
  without up-categorized athletes reaches Splash unchanged. An athlete two or more years younger
  than the group is an entry error and is not widened for.
- **The meet always goes through meet-app** (swimstyle checks, combined points, club points), so
  the Splash hand-off is always meet-app's `.smb` export. A meet created in Splash that imports its
  entries straight from team-app is a side case and keeps today's behaviour (team-app's "Splash
  rejects the entry" warning).
- A static −1 on every age group everywhere (team-app, LXF, meet-app) was considered and
  rejected: it changes what an age group means in both apps (entry placement, up-categorized
  marker, category codes, report titles, combined events, templates, past meets) and puts
  overlapping ranges in every meet.

1. **Export (`saveSMB`).** The meet-app database keeps the real ranges, always. At export, compute
   the widening from the current entries (rule in `src/main/splashAgeWidening.ts`, the same one the
   test tool uses) and write the widened `agemin`/`agemax` (plus the natural name) only in the
   exported `AGEGROUP` rows. Computed fresh on every export, so there is nothing to keep up to date
   when entries, moves or birthdates change.
2. **Record in `BSGLOBAL`.** The same export writes one meet-app key in `BSGLOBAL` (for example
   `SAUVETAGE_AGEGROUP_WIDENING`, memo `DATA`) listing each widened group: its id, real
   `agemin`/`agemax`, widened `agemin`/`agemax`, and whether the name was added by us. A stale
   key from an earlier export is replaced; no key is written when nothing was widened.
3. **Restore (`restoreSMB`).** If the key is present, put each listed group back to its real range,
   and clear the name we added. Only touch a group whose range still equals the widened range we
   recorded: if someone changed the group in Splash, leave it as it is. Then delete the key, so it
   is never exported stale.
4. **Survives the Splash round trip.** `BSGLOBAL` is carried over by Splash: a `.smb` that went
   through Splash (restored, run on meet day, saved again) still has the key, so restoring that
   file into meet-app brings back the real age groups too. *Confirm on the first real export:
   Splash `.smb` → meet-app restore → groups read 15–18 again.*
5. **Silent for the user.** No message in the export or restore dialogs: the adaptation is an
   internal detail of the Splash hand-off.

Not covered, and not in the target flow: a shared PostgreSQL database (Splash reads our rows
directly, so there is no export step to widen in).
