---
name: masters
description: How Masters athletes and events are tagged and shown in team-app, meet-app and Splash — the Masters registration category (the source of truth in team-app), the athlete flag it produces (handicapex='X', LENEX <HANDICAP exception="X"/>), the event flag (swimevent.masters, <EVENT type="MASTERS">), which event a Masters registration goes to (masters.py), the championship setup where Masters swim the prelims with Open and get their own final (Splash masters_transfer script), and the generator's --masters option. Use when touching handicapex, swimevent.masters, the "Exception" checkbox, the Masters age code, masters.py, MEETVALUES MASTERS, or docs/MASTERS_TRANSFER.md / scripts/splash/masters_transfer.vbs.
---

# Masters

Background, the Canadian championships 2026 audit and the meet-app transfer: `docs/MASTERS_TRANSFER.md`. Line numbers drift, so grep.

Three separate flags. Keep them apart:

| Flag | Where it's stored | Values | LENEX |
|---|---|---|---|
| **Athlete** is a Masters swimmer | `athlete.handicapex` (meet-app, Splash `ATHLETE.HANDICAPEX`), `members.handicapex` (team-app) | `'X'` or NULL/empty | `<ATHLETE><HANDICAP exception="X"/></ATHLETE>` (a child element) |
| **Event** is a Masters event | `swimevent.masters` (both apps, Splash `SWIMEVENT.MASTERS`) | CHAR(1) `'T'`/`'F'`, default `'F'` | `<EVENT type="MASTERS">` |
| **Meet** has Masters | team-app config `meet_masters`, MEETVALUES | `MASTERS=B;T` | meet-level field (`config/lenex-meet-fields.json`) — changes nothing about events |

`handicapex` is a Splash column also used for Para/disability codes (`lxf-normalize` skill). `'X'` means Masters; team-app never touches another code.

## team-app: the category is the truth

A coach makes an athlete Masters by choosing **Masters** in the category dropdown (Individual entries). That's all.

- **The X follows the category** (`_update_exception`, `routers/api.py`): a Masters registration sets `members.handicapex='X'`; a registration in another category of that meet clears it; no registration at all leaves it. So the X is the athlete's **remembered choice**: in their next meet the dropdown starts at Masters (`preferred_age_code` in `GET /athletes/{id}/registration`, used by `RegistrationPanel.tsx`; only for Open-aged athletes).
- **The entries LXF writes the X from the category** (`export.py` `_exception_code`): X when the athlete has a Masters entry in that meet; a stale X with only non-Masters entries is not written; an athlete with no individual entry keeps the stored X (relay-only Masters). Other codes are written as stored.
- **No Exception checkbox in team-app**: the API sends `masters_from_category: true` and `IndividualEntryPage` hides it (`AthleteDetailPanel` `showException`). meet-app keeps the checkbox (it has no category to derive it from).
- **One category per meet, Masters included** (`_individual_age_codes(..., include_masters=True)`, 409 `mixed_age_codes`): an X marks the athlete for the whole meet, so Open + Masters can't be mixed. `/off-category-entries` `mixed` counts Masters too. Masters still doesn't count as up-categorization (`up_category_year_shift`, `RegistrationPanel` "↑", meet-app `db.ts` off-category list).
- Only athletes whose own category is **Open** may choose Masters (`allowed_age_codes` / `allowedAgeCodes`). Masters age groups start at 25.
- **Entries import** (`seed.py`): an entry on a Masters event, or in a 25+ age group, or of an X athlete in a shared event (one with Masters groups), is a Masters registration.

## Which event a Masters registration goes to (`backend/app/masters.py`)

Per swimstyle (and gender), the Masters category points to:
1. **A shared event** (not flagged Masters) where Masters swim with Open: one that **has Masters age groups** (agemin 25 … <100) next to 15-18 / 19+. A Finale directe ranks Masters in their groups; a Prelim's Masters are moved to its Masters final.
2. Otherwise **a Masters-only event** (`masters='T'`), entered directly.

That's the setup from 2027 on. In 2026 (ebimport, before team-app) the prelims had only 15-18 / 19+ and Masters were entered at 19+ with a hand-set X; team-app does **not** reproduce that: a Masters event next to an Open prelim without Masters groups is a Masters-only event. Age groups of the other gender are skipped (Splash prelims can be gender 0 with M- or F-only groups).

A Masters event replaced by a shared event (it's the destination of the transfer) is not offered, and a Masters registration into it is refused (422). Same for a Masters registration into an event that offers no Masters.

**Export age group** (`_agegroup_for_code`): a Masters entry goes into the athlete's 5-year group (age on AGEDATE); with no matching group, the first group of a Masters event, else the Open group.

## meet-app

- `handicapex` comes only from the entries LXF (`lenex.ts`, written when non-empty) or the Exception checkbox. Not derived from anything; meet-app's own exports don't write `<HANDICAP>`.
- `swimevent.masters` is only stored, edited ("Nages Maîtres" checkbox in the event panel, `EventsPage.tsx`) and passed through LXF. Heats, reports, results and medals ignore it. Results rank each swimmer in the one age group on their entry.
- meet-app's `ageGroupCode.ts` reads any unnamed group with agemin ≥ 19 as "Open" (a 25-29 group too); only a name containing "master" gives "Masters". Matters for beach bibs (MastersF=`A`, MastersM=`B`, from the age group, not the X).
- Heat sheets print `handicapex` in the first column (bold italic X), like Splash.
- **Outils → Transférer les Masters vers les finales…** (menu only, on purpose; `mastersTransfer.ts`, IPC `db:transfer-masters`): meet-app's version of the Splash script. Dry run + confirm, then moves the rows in place (same pairing; a gender-0 prelim pairs by the swimmer's gender; skipped swims are listed with a reason). Run it before auto-qualifying: `lookupFinalAgeGroup` falls back to the final's first group, so a Masters group left in a prelim would qualify into 15-18.

## Splash, and the championship setup

Splash reads `ATHLETE.HANDICAPEX` from `<HANDICAP exception>` and prints it; `SWIMEVENT.MASTERS` marks Masters events. On shared Postgres it reads our columns directly, so exactly `'X'` and `'T'/'F'`. The old ebimport doc's `EXCEPTIONNAGEUR` is stale.

**Why the script exists**: at the Canadian championships Masters wanted to swim the prelims with Open (Splash runs the touchpads) but have their own finals and medals. Splash can't enter one athlete in two events, so they're entered in the prelim and moved to their Masters final after it (`scripts/splash/masters_transfer.vbs`, on a **backup** of `meet.mdb`).

Setup per individual race and gender (what `--masters` generates):

| Event | Flag | Age groups | Who registers |
|---|---|---|---|
| Prelim | off | 15-18, 19+, 25-29 … 70-74, 75-99 | everyone; Masters as "Masters" |
| Open Final (`preveventid` → prelim) | off | 15-18, 19+ only (never the Masters groups) | nobody (qualification) |
| Masters final, Finale directe, numbered after the program | **on** | 25-29 … 70-74, 75-99 | nobody (team-app doesn't offer it) |

Script (pairs prelim `ROUND=2 AND MASTERS='F'` with final `ROUND=1 AND MASTERS='T'` by **swimstyle + event gender**): marks X athletes with `SWIMRESULT.BONUSENTRY='T'` (overloaded; a relay only if all members are X; nobody marked → falls back to age ≥ 25), moves them into the final's age group (relays: by age sum when the final's groups start ≥ 100, else youngest member) in new heats after the final's last, keeps time/status/DSQ, deletes the prelim rows. Run it **before** seeding the Open finals. Never link the Masters final with `preveventid`.

Weak spots: fixed arrays (500 Masters / 100 prelims); unmatched events and athletes skipped **silently**; only `ROUND=1` finals; **event gender 0 never matches** a M/F final (the 2026 V9 `.smb` has gender-0 prelims; the meet's `.mdb` had them fixed). The pre-2026-11-29 version only moved swims with a time: in 2026, 3 DNS/withdrawn Masters and 1 Masters line-throw pair stayed in the prelims. The current version moves statuses too but is untested.

## Generator (`--masters PCT`, pool only)

`npm run gen:team-backup -- ... --masters 30` / `gen:entries ... --masters 30`: PCT of the Open athletes become Masters (newly drawn ones get ages 25-75), and X athletes of a `--from-backup` / `--meets` roster stay Masters. Every individual race with an Open group gets one of the two set-ups, so all three paths are covered: ~70 % the shared event (Masters groups; a Prelim also gets a Masters final, numbered after the program), ~30 % (at least one) a Masters-only event entered directly, numbered after the program. Default 0 = no change. More athletes = more Prelims. Tests: `tests/unit/test_generate_team_backup.py`, `tests/unit/test_masters_category.py`.

## Pitfalls
- Don't confuse the athlete flag with the event flag: an X athlete swims a non-Masters event (the shared prelim); a Masters event can exist without X athletes.
- Flagging the shared event "Masters" breaks everything: team-app then offers only Masters on it, an imported entry there becomes Masters, and the script won't take it as the prelim.
- `''` vs NULL: meet-app stores `a.handicapex || null`; Splash checks `HANDICAPEX='X'`.
