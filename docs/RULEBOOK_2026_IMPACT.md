# Impact of the Octobre 2026 rulebook (17e édition)

**Source**: *Règlements des compétitions de sauvetage sportif au Québec*, Édition octobre 2026 (17e édition) — `docs/Reglements-Competitions-Sauvetage-Sportif-Quebec-Edition-Octobre-2026.pdf`.
**Compared against**: Édition septembre 2025 (16e) — `docs/Reglements-Competitions-Sauvetage-Sportif-Quebec-Edition-Septembre-2025.pdf` (kept for reference).

Method: both PDFs were text-extracted and diffed (ligature noise normalised), then the changed pages were read visually. The new PDF's page footers still read "Édition septembre 2025" (Société's oversight); the cover and copyright page say octobre 2026 / 17e édition.

**Status:** the age-bracket simplification (§2.1) is implemented on this branch; everything else below remains an evaluation.

## 1. What changed in the rulebook

| § (new numbering) | Change | Type |
|---|---|---|
| 1.1 Accréditation | The "1er septembre (piscine) / 1er mai (plage)" season-start age rule is **removed**. The ILS rule now applies to **all** categories: age = age on **31 décembre** of the competition year. | Rule change |
| 1.2 (was 1.2 Juniors + 1.3) | The three Junior admissibility tables (10 ans et moins mixte, 11-12, 13-14) and the "sticky for the whole season" bullets and the worked examples are **replaced by one "Catégorie Junior"**: admissible = 14 ans ou moins au 31 déc. The 15-18 and Senior tables are unchanged. | Rule change |
| 1.2 | Brevet requirement wording: "un ou des brevets" → "un brevet" (Étoile de bronze or higher, ages 15-29). | Wording |
| 1.3 Maîtres (was 1.4) | Text unchanged (30+ at 31 déc., Étoile de bronze). Sections renumbered (1.4→1.3 … 1.7→1.6). | Renumber |
| 1.4 Surclassement | Minimum brevet to up-categorize 15-18 → Senior: "Médaille de bronze à jour" → "**Étoile de bronze**" (had held). | Rule change |
| 3.2.1 Mannequins | Zip ties on the head plugs no longer required to be **black** ("noires" removed). | Equipment |
| 4.4.1 CQS | (a) Banner needs ≥ **1** prior regional competition (was 2). (b) The "min. 4 different clubs in a category" condition is **removed**. (c) **New**: Maîtres competing in a Maîtres category at CQS are **not medal-eligible**; only Maîtres who choose Senior are. (d) A Maître entered in Senior can still set/beat a Maîtres record. | Rule change |
| Beach section | Beach events are now numbered **5.15–5.30** inside section 5 (were section 6, 6.1–6.16). Cross-references to "§6.x" become "§5.x". Contents (event lists, max-athletes table, per-event rules) unchanged. | Renumber |
| Everything else | Event lists, per-event rules, SERC scoring tables, disqualification codes, relay rules, finals-selection counts — **no textual or numeric differences found.** | — |

Not changed (confirmed by diff): the 10-/11-12/13-14 *event* sub-headings (e.g. §5.4.1 "Catégories 10 et moins + 11-12 ans", §5.19.x) still exist, so the **event-level category structure is unchanged**; only the rules that decide *which category an athlete is in* changed.

## 2. Impact on the codebase

### 2.1 HIGH — Age-bracket resolution (both apps)

Previously: `10-` and `11-12` were computed at season start (1 Sep pool / 1 May beach), locked for the season, with a "bumped to 13-14 if turning 13 by 31 Dec" exception. Now: **every** bracket uses age at 31 Dec.

Behavioural difference — only for athletes who are ≤ 12 at season start and have a birthday between season start and 31 Dec:

| Example (pool 2026-27) | Old | New |
|---|---|---|
| Born 2016-10-01 (10 on 1 Sep 2026, 10 on 31 Dec 2026 → same) | 10- | 10- |
| Born 2015-10-01 (10 on 1 Sep, 11 on 31 Dec) | **10-** (sticky) | **11-12** |
| Born 2013-11-15 (12 on 1 Sep, 13 on 31 Dec) | 13-14 (bump rule) | 13-14 |
| Born 2013-02-15 (13 at 1 Sep) | 13-14 | 13-14 |

So the only behaviour change is the "10 and under who turns 11 before 31 Dec": they now move to 11-12 (previously stayed 10-). The 11-12 → 13-14 bump rule becomes the natural consequence of the single Dec-31 rule and needs no special case.

Files to change:

- `config/age-group-rules.json` — `seasonStartDate` and `seasonStartBrackets` become dead; reduce to `yearEndDate` (or keep `seasonStartBrackets: []` for a no-code-change interim). Update `$comment` and the rulebook edition reference.
- `packages/meet-app/src/main/ageGroupRules.ts` — `resolveMatchingAge()` collapses to `ageAsOf(birthdate, Dec 31 of seasonYear)`; drop `seasonStartDate`/`seasonStartBrackets` from `AgeGroupRulesConfig`; update the doc comment.
- `packages/team-app/backend/app/age_group_rules.py` — same simplification in `resolve_matching_age()` (and `natural_age_code()` follows automatically).
- Callers (`meet-app/src/main/index.ts:372,433`, `db.ts:1176,3859`, `team-app/.../routers/api.py:2323`) keep their signature if we leave `meet_type` as an (unused) parameter; cleaner to drop it, at the cost of touching all callers. Recommendation: keep the signature for this change, remove later.
- `scripts/generate_entries_lxf.py` `birthdate_for_bracket()` — the "pick a month before season start to avoid the bump" logic is no longer needed; any birth month works for all brackets.
- Tests: `packages/meet-app/tests/age-group-rules.test.ts` and `packages/team-app/tests/unit/test_age_group_rules.py` — the "10-and-under who turns 11 by Dec 31 stays 10-and-under" case flips to 11-12; the season-start-vs-year-end distinction tests (pool vs beach) collapse (pool and beach give the same answer).
- Docs: `config/CLAUDE.md` (Age Group Rules section, "Édition septembre 2025" references and worked examples), `docs/AGE_GROUP_GENDER_MODEL.md` if it describes the season-start rule.

Data/UX side effects to expect:
- Re-registration: athletes already registered in a 10- event for a meet whose age date is after the switch may now suggest 11-12 (team-app `suggested_age_code`, meet-app up-categorization flag `upCategorized` in `db.ts:3859`). Existing entries are not re-computed automatically; the organizer should be told.
- Relay age-group suggestions that use the member's resolved age follow the same change.
- Because the rule no longer depends on meet type, `AGEDATE` (31 Dec of the season year) is the only date that matters; the meet editor's "Date for age calculation" help text should say so.

### 2.2 MEDIUM — CQS medal eligibility for Maîtres (new rule, §4.4.1)

Maîtres in a Maîtres category are not medal-eligible at CQS; a Maître in Senior is. The data model has per-agegroup `useformedals` (`T`/`F`, `db.ts` ~746/1545), so this can be expressed at the template/meet level by setting `useformedals='F'` on Masters age groups — but I did not verify that the shipped templates define Masters age groups at all. To check before acting:
- Does `config/template_pool.lxf` / `template_beach.lxf` contain a Masters age group, and with what `useformedals`?
- `team-app/backend/app/age_codes.py:age_code_to_range("Masters")` returns `(25, None)`, whereas the rulebook (§1.3, unchanged) says Maîtres are **30+** at 31 Dec. This looks like a **pre-existing discrepancy** independent of the new edition — worth confirming which is intended.

Decision needed: should this be automatic (Masters age groups default to `useformedals='F'`, with a CQS-only switch), or left to the organizer? Recommend leaving to the organizer for regional meets (rule is CQS-specific) and documenting it.

### 2.3 LOW — Admissibility / brevet (§1.2, §1.4)

The apps don't check brevets or accreditation today (no code references to Étoile/Médaille de bronze beyond the rulebook). Nothing to change; the Surclassement wording change has no code effect.

### 2.4 LOW — Banner conditions (§4.4.1)

Banner thresholds (≥ 1 regional competition, no 4-club minimum) are organizational, not enforced in either app. No code change. If club-ranking/banner reports exist or are planned, drop the 4-club minimum.

### 2.5 NONE / documentation — Beach section renumbering

Section references in docs and skill files that cite "§6.x" for beach rules (and the ILS reference doc's mapping tables) should be re-pointed to §5.15–5.30 when next touched. Code comments citing Québec rulebook sections should be grepped (`§6.`, `§5.14.5` for SERC is unchanged). Swimstyle IDs (pool 500-531, beach 601-624), event lists and max-athlete counts are unchanged, so **templates, `swimstyle-ranges.json`, heat/finals counts and DSQ catalogs need no change** — the diff found no differences in DSQ codes (`config/dsq-codes.json` stays valid; SERC DSQ codes §5.14.5 unchanged).

### 2.6 NONE — Equipment (§3.2.1)

Black zip-tie requirement removed; informational only.

## 3. Suggested follow-up work (not done here)

1. Simplify `resolveMatchingAge` / `resolve_matching_age` + config, update the 2 test suites and `generate_entries_lxf.py` (small, ~1 hour).
2. Update `config/CLAUDE.md` and `config/age-group-rules.json` `$comment` to cite the octobre 2026 edition.
3. Decide on Maîtres medal handling and verify the Masters age-min (25 vs 30).
4. Re-point beach section references from §6.x to §5.15–5.30.
5. Coordinate effective date: the new rule applies to the **2026-27 season** meets; pre-existing meets/historical imports use their stored `AGEDATE`, so consider whether archived meets (team-app) must keep the old rule when re-evaluated.

## 4. Open question for the owner

The new edition does not state an explicit effective date or transition for athletes registered under the old rule mid-season.

Brackets are **not** anchored to the season's start year. §1.1 takes the age on Dec 31 of the year *the competition is held in*, so a pool season spanning Sept 2026 → spring 2027 puts an athlete in one category at the fall meets and possibly the next one up from January. That's by rule; coaches who want an athlete to stay with the same group use surclassement (§1.4, #150, #152). Each meet's `AGEDATE` (read by `getSeasonYear` / `age_base_date`) defaults to Dec 31 of its first session's year and follows that date while the organizer hasn't typed one by hand; with no session date yet it falls back to the creation year (#157). The meet editor warns when `AGEDATE`'s year differs from the first session's.
