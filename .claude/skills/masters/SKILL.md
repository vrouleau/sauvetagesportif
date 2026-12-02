---
name: masters
description: How Masters athletes and events are tagged and shown in team-app, meet-app and Splash — the athlete flag (handicapex='X', LENEX <HANDICAP exception="X"/>), the event flag (swimevent.masters, <EVENT type="MASTERS">), the Masters registration category, how the X shows on heat sheets and bibs, and the Splash masters_transfer script (Masters swim in the Open prelim, own Timed Final). Use when touching handicapex, swimevent.masters, the "Exception" checkbox, the Masters age code, MEETVALUES MASTERS, or docs/MASTERS_TRANSFER.md / scripts/splash/masters_transfer.vbs.
---

# Masters

Full background and the meet-app design proposal: `docs/MASTERS_TRANSFER.md`. Line numbers below drift, so grep for them.

Masters status uses three separate flags. Keep them apart:

| Flag | Where it's stored | Values | LENEX |
|---|---|---|---|
| **Athlete** is a Masters swimmer | `athlete.handicapex` (meet-app, Splash `ATHLETE.HANDICAPEX`), `members.handicapex` (team-app) | `'X'` or NULL/empty | `<ATHLETE><HANDICAP exception="X"/></ATHLETE>` (a child element, not an attribute) |
| **Event** is a Masters event | `swimevent.masters` (both apps, Splash `SWIMEVENT.MASTERS`) | CHAR(1) `'T'`/`'F'`, default `'F'` | `<EVENT type="MASTERS">` |
| **Meet** is a Masters meet | team-app config `meet_masters`, meet-app MEETVALUES | `MASTERS=B;T` | meet-level field (`config/lenex-meet-fields.json`, key `MASTERS`, attr `masters`) |

`handicapex` is a Splash column that is also used for Para/disability exception codes (see the `lxf-normalize` skill). In this project `'X'` means Masters.

## How an athlete gets tagged

### team-app (where tagging normally happens)
- **Automatically from registrations.** `_update_exception` (`routers/api.py`) runs after every registration create, update or delete. It sets `member.handicapex = 'X'` when the athlete has at least one `SwimResult.age_code == 'Masters'`, and NULL when they have none. Removing the last Masters registration therefore clears the flag, including an X typed in by hand.
- **By hand.** The "Exception" checkbox in the athlete detail panel (`shared-ui/src/components/AthleteDetailPanel.tsx`, `ExceptionCheckbox`, i18n `exception`) saves `handicapex` `'X'` or `''`. In team-app, `''` is stored as NULL (`member.handicapex = data.handicapex or None`).
- **On LXF import** (`lxf_to_team.py`, `seed.py`): the value is read from `<HANDICAP exception>`. Existing members are only backfilled (a non-null value is never overwritten). In `seed.py`, an entry on a `masters='T'` event gets `age_code = "Masters"`.

### Masters registration category
- `AGE_CODE_ORDER = 10-, 11-12, 13-14, 15-18, Open, Masters` (`shared-ui/src/logic/ageGroupCode.ts`, `routers/api.py`).
- `Masters` maps to bounds `(25, None)` (`age_codes.py`). Any age group whose name contains "master" (case-insensitive) is read as Masters (`ageGroupCode.ts`).
- Only athletes whose own category is **Open** may register as Masters: `allowed_age_codes` in `age_group_rules.py`, mirrored by `allowedAgeCodes` in TypeScript. Masters is an adult's choice, not up-categorization (surclassement), so:
  - it is ignored by the "one category per athlete per meet" check (`_individual_age_codes`, the 409 `mixed_age_codes` error) and by the relay age check;
  - it is not shown as "up-categorized" in `RegistrationPanel.tsx`;
  - it is kept when an organizer turns off up-categorization (meet-app `db.ts`, `own === 'Open' && category === 'Masters'`).
- A Masters registration is only accepted on an event with `masters='T'`; otherwise the API returns 422 "Event does not accept Masters category". The registration grid offers only the `Masters` code on Masters events.

### meet-app
- `handicapex` comes **only** from the entries LXF (`lenex.ts`, import of `<HANDICAP exception>`; written only when non-empty, so an import never clears it). The same Exception checkbox in the shared athlete panel edits it (`db.ts` athlete upsert).
- meet-app does **not** derive the flag from registrations or age.
- meet-app's own LENEX export (structure or results) does **not** write `<HANDICAP>`. When results are imported back, team-app keeps its member's existing value because the importers only backfill.

## How it shows

- **Heat sheets / start lists (meet-app `ReportPage.tsx`):** the first, narrow column of every heat row and reserve row prints `handicapex` in bold italics, so a Masters swimmer shows an **X** before the lane. This matches Splash's layout, where the same column shows `HANDICAPEX`.
- **Beach bibs (`beachNumber.ts`):** the category character comes from the athlete's age group, not from `handicapex`. MastersF = `A`, MastersM = `B` (for example `CA01`), so an athlete only gets a Masters bib when entered in a Masters age group.
- **Event editor (`shared-ui/src/pages/EventsPage.tsx`):** a per-event checkbox (`t.events.eventPanel.mastersSwim`) saves `masters`. The meet panel has a `MASTERS` check field (`t.events.meetPanel.masters`). Both travel both ways in the LXF round trip.
- **team-app entries export (`export.py`):** writes `<HANDICAP exception>` for every athlete with `handicapex`. For an entry on a `masters='T'` event, `_agegroup_for_code` takes the event's **first** age group (there is no per-age matching for the 5-year groups; the meet manager reassigns them).

## Splash

- Splash has no "Masters athlete" concept apart from `ATHLETE.HANDICAPEX`, which it imports from `<HANDICAP exception>` and prints in the heat-sheet exception column. A Masters event is `SWIMEVENT.MASTERS='T'`, usually a **Timed Final** (round 1) with 5-year groups 25-29 … 95-99.
- On a shared Postgres database (`splash-interop` skill) Splash reads meet-app's `athlete.handicapex` and `swimevent.masters` directly, so the encoding must be exactly `'X'` and `'T'/'F'`.
- Splash's GBIN/`.smb` field lists include `HANDICAPEX` (S,20) on ATHLETE and `MASTERS` (S,1) on SWIMEVENT (`smb.ts`).
- The old ebimport doc calls the column `EXCEPTIONNAGEUR`. That name is stale; it is `HANDICAPEX`.

### Masters swim in the Open prelim, have their own final (championships)

Splash can't enter one athlete in two events, so we use a workaround (`scripts/splash/masters_transfer.bat` / `.vbs`, run on a **backup** of `meet.mdb` after the prelims have times):
1. In team-app, Masters (`X`) are entered in the Open prelim (age group `[19-99]`).
2. The script pairs events by swimstyle + gender: the prelim is `ROUND=2 AND MASTERS='F'`, the final is `ROUND=1 AND MASTERS='T'`.
3. It marks X athletes by setting `SWIMRESULT.BONUSENTRY='T'`. This overloads the column, so real bonus entries are lost. A relay is marked only if **all** its members are X. If nobody is marked, it falls back to "age ≥ 25 at AGEDATE".
4. It moves their rows into the Masters final's age group (by age; for relays, by age sum when the final's groups start at ≥ 100, otherwise by the youngest member). New heats are added after the final's last heat, and time, status and DSQ item are kept. Then it deletes the prelim rows. DNS/DNF/DSQ move too (owner decision, 2026-11-29).
5. The Masters final is always a Timed Final. Never link it with `preveventid` or the qualification flow: that turns off the prelim's medal flags for everyone.

Weak spots: fixed array sizes (500 Masters / 100 prelim events). An event with no matching final, or an athlete with no matching age group, is skipped **without a warning**. Only `ROUND=1` finals are found. The DSQ patch is untested.

## meet-app transfer (not implemented)

There is no meet-app equivalent yet. `docs/MASTERS_TRANSFER.md` §3 proposes `transferMastersToFinals` in `db.ts`, IPC `db:transfer-masters`, and a "Transférer les Masters" button on `FinalsPage.tsx`. If you build it, select athletes by `handicapex='X'` in memory and do **not** use `bonusentry` as the marker. It must work on SQLite and on shared PG, and it must be idempotent.

## Pitfalls
- Don't confuse the athlete flag with the event flag: an X athlete can swim non-Masters events (the Open prelim), and a Masters event can be imported without any X athletes.
- In team-app, the X follows Masters registrations, so editing a registration can silently reset a hand-set X.
- `''` vs NULL: meet-app stores `a.handicapex || null`, and the report prints nothing for both. Splash's check is `HANDICAPEX='X'`, so don't store other values for Masters.
- Masters registrations don't count as up-categorization anywhere. Keep that exception when you change category rules (`age-groups` skill).
