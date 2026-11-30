---
name: age-groups
description: Age categories and up-categorization (surclassement) in both apps — rulebook §1.1-§1.4, age on Dec 31 of the competition year, AGEDATE / age_base_date and the season year, category codes, which categories an athlete may enter, the ALLOWUPCATEGORY toggle, off-category entries, the shifted birth year in the entries LXF, and how up-categorized athletes count on relays. Use when touching age_group_rules.py, ageGroupRules.ts, ageGroupCode.ts, age_codes.py, pickAgeGroupForAthlete, registration categories, AGEDATE, or anything that decides an athlete's category.
---

# Age groups and up-categorization

Source: *Règlements des compétitions de sauvetage sportif au Québec*, Édition octobre 2026 — `docs/Reglements-Competitions-Sauvetage-Sportif-Quebec-Edition-Octobre-2026.pdf` (impact analysis vs the 2025 edition: `docs/RULEBOOK_2026_IMPACT.md`). Quote the rulebook before changing a rule; when it is silent, say what the organizer confirmed and where (issue).

## Categories (§1.1-§1.3)

| Code | Age on Dec 31 of the competition year |
|---|---|
| `10-` | 10 and under |
| `11-12` | 11-12 |
| `13-14` | 13-14 |
| `15-18` | 15-18 |
| `Open` (Senior) | 19+ |
| `Masters` | 30+, a Senior athlete's choice — not an up-categorization |

Order youngest → oldest: `AGE_CODE_ORDER` (shared-ui `logic/ageGroupCode.ts`) = `_AGE_CODE_ORDER` (team-app `routers/api.py`). meet-app builds codes from agegroup bounds (`buildAgeCode`: `15-18`, `19+`) and orders them per meet (`getRelayAgeCategoryOrder`). team-app maps bounds ↔ codes in `age_codes.py` (`age_group_code` strict, `relay_age_code` lenient, `age_code_to_range`). `agemax` `-1`/`99` = Open (`splash-encoding` skill).

## The age (§1.1)

**Every** category uses the age on **Dec 31 of the competition's year**; pool and beach are identical. The 2025 edition's Sept 1 / May 1 dates and its "bumped to 13-14" exception are gone.

- Constant: `config/age-group-rules.json` → `yearEndDate` `{month: 12, day: 31}`. Not a rules engine.
- Implemented twice (TS/Python can't share code), same worked examples in both test files:
  - meet-app `src/main/ageGroupRules.ts` — `resolveMatchingAge()`, season year from `bsglobal.AGEDATE` (`getSeasonYear()`). Used by `db:register`, `addLateEntry`, `db:get-matching-age`. Tests: `tests/age-group-rules.test.ts`.
  - team-app `backend/app/age_group_rules.py` — `resolve_matching_age()`, `code_for_age()`, `natural_age_code()`; season year from config key `age_base_date` (kept in sync with the meet editor's `AGEDATE` by `set_meet_config`). `_member_matching_age` in `routers/api.py` is the usual entry point. Tests: `tests/unit/test_age_group_rules.py`, `test_meet_config_sync.py`.
- **AGEDATE (#157):** only its month-day is the organizer's (default Dec 31); its year is always the first session's year (this year until a session has a date) and is rewritten whenever a session date changes or is deleted. The meet editor shows the year read-only (date input limited to it). team-app `meet_config.py` `competition_year` / `follow_competition_year`; meet-app `db.ts` `competitionYear` / `followCompetitionYear`.
- Consequence, by rule: a season spanning Sept → spring can put an athlete in one category in the fall and the next one up from January.
- AGEDATE is not in `lenex-meet-fields.json`; each app writes its own `<AGEDATE>`. Splash needs it on every export (`splash-interop` skill).

## Up-categorization (surclassement, §1.4, #152)

Rulebook: allowed "comme outil de développement"; **one category up only**; into Senior only from 15-18 (with Étoile de bronze — not checked by the apps); an athlete swims a given event once, whatever the category.

Which categories an athlete may enter (`allowed_age_codes` / shared-ui `allowedAgeCodes`, `upCategoryFor`):
- Own category; Senior athletes also `Masters` (#158 — no 30+ check yet).
- Plus one up when the meet allows it: `10-`→`11-12`, `11-12`→`13-14`, `13-14`→`15-18` **only at 14**, `15-18`→`Open` **only at 18**.
- Unknown birthdate → no restriction.

Toggle: MEETVALUES `ALLOWUPCATEGORY` ("Permettre le surclassement" in the shared meet editor). Absent = allowed; only `F`/`0` turns it off (`up_category_allowed`, `meet_config.py`; `upCategoryAllowed`, meet-app `db.ts`; `isUpCategoryAllowed`, shared-ui). Before it's turned off the editor lists the entries it would break: `GET /api/off-category-entries` / `db:list-off-category-entries` (`listOffCategoryEntries`; Masters entries of Senior athletes don't count).

Enforcement:
- team-app `POST /api/registrations` refuses a category outside `allowed_age_codes`; also 409 `relay_category_conflict` when moving up while on a lower-category relay team (`_check_relay_teams_accept_age_code`).
- team-app: **one category per athlete per meet** for individual events (Masters aside) — 409 `mixed_age_codes` on a new registration in another category (`_individual_age_codes`), since the shifted LXF birthdate can only fit one. Existing registrations stay editable. The shared category dropdown (`RegistrationPanel` `changeCategory`) removes every old registration before adding the new ones, so it never trips it. `off-category-entries` flags such athletes `mixed: true`.
- meet-app registration and late entries: `pickAgeGroupForAthlete` (`db.ts`) — requested group if allowed, else own, else the one up when allowed.
- UI category list: `registrationCategories` (shared-ui) — allowed ones plus the one already registered, so an older rule-breaking registration still shows.
- Printouts flag up-categorized entries with ↑ (team-app `entries_print.py` via `natural_age_code`; meet-app entries report via the real birthdate).
- Out of scope: §3.2.1 — a 14-year-old competing "hors-concours" with 15-18 manikins may not up-categorize into a 15-18 relay (hors-concours isn't modelled).

## Shifted birth year in the entries LXF (#150)

Splash keeps a swim only in the age group that fits the athlete's age on AGEDATE, so team-app's entries export writes an up-categorized athlete's birthdate with the year moved back to the chosen category's minimum age (`up_category_year_shift`, `shift_birth_year`). Only when `ALLOWUPCATEGORY` is on and **all** their individual registrations are in the one category up. meet-app and Splash then see a regular member of that category; team-app keeps the real birthdate, and the results import matches the shifted date back (`is_shifted_birthdate`). meet-app stores the real dates from the hidden `.upcategory` entry in `UPCATEGORY_BIRTHDATES` (`realBirthdateOf`). Details → `lxf-roundtrip` skill.

## Relays (#159)

A relay member counts by their **real** category (birthdate), not the one they're up-categorized into: at least half the team (duo 1, quad 2) must be real members of the relay's category; the rest may come from the category just below, up-categorized or not. Both the registration and the real category must be the relay's or the one below (a real 11-12 up-categorized into 13-14 can't swim on a 15-18 relay); an up-categorized athlete can't swim on their own, lower category's relay. The rulebook only says "Un membre d'une équipe surclassée doit provenir de la catégorie d'âge du relais en question" — the half-the-team minimum is the organizer's.

team-app enforces it with real birthdates (`_real_relay_age_code`, `realAgeGroup` on eligible athletes). meet-app counts by registration age group: the shifted birthdate makes up-categorized athletes look real there, so it only matters for relays built or edited in meet-app. Details → `relay-entry` skill, `docs/RELAY_TEAM_RULES.md`.
