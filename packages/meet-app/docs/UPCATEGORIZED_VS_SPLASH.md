# Up-categorized ("surclassé") athletes vs Splash — interop problem

Status: **open, not yet investigated in depth.** Reported 2026-11-28 while testing the
meet-app → Splash export. Tracked in a GitHub issue (see the repo's issue list).

## The problem

An athlete is **up-categorized** when entered in an age category older than their own
(`resolveMatchingAge(...) < entryAgeMin`, see `getEntriesByEvent` in `db.ts`; shown with a ↑ in
the entries reports and in team-app's `entries_print.py`). In SauvetageMeet / SauvetageTeam such an
athlete competes normally in that age group: ranked, scored, eligible for finals.

**Splash Meet Manager treats an up-categorized athlete as exhibition (EXH / hors concours):**
no placement, no points, not eligible for finals qualification. So the same meet produces
different rankings, medals and standings depending on which application computes them.

## Why it matters

- Results exported from meet-app (`.smb`, shared PostgreSQL, LXF) and opened in Splash can
  silently drop up-categorized athletes out of the ranking.
- Anyone running Splash and meet-app side by side on a shared database sees different results for
  the same heat.
- Exhibition in meet-app is an explicit, per-result flag (`resultstatus` = 4, "HC") — it is not
  derived from the athlete's age. Splash derives it from the age group.

## What is known / unknown

Known (from the report): Splash flags the up-categorized swim as exhibition.

Unknown, to verify against Splash before changing anything:
1. Is it computed on the fly by Splash, or persisted (does Splash write `resultstatus=4` or set
   an `infocode`/other column on the `swimresult` row)? Compare a Splash-created `.mdb`
   (`C:\ProgramData\Meet Manager\Meets`) with an up-categorized athlete against meet-app's output.
2. Which rule exactly: entered in an older age group than the athlete's own matching age, or only
   when the age group differs from the event's "natural" one? Does it depend on the
   season-reference-date rules (`config/age-group-rules.json`)?
3. Does it also apply to relays (age-group composition) and to finals qualification?
4. How does the exported LENEX look in each direction (Splash LXF vs ours)?

## Options to decide between

- **Match Splash**: treat an up-categorized entry as EXH in meet-app (ranking, points, finals),
  on the grounds that interop wins. Needs a decision on whether the organizer can override it.
- **Keep our behavior, document the difference**: and warn on export that Splash will rank these
  athletes differently.
- **Make it an explicit meet option** (`MEETVALUES`) so each competition picks the rule.

No code change has been made for this.

## Related

- `docs/HORS_CONCOURS_DESIGN.md` — how EXH/HC works in meet-app. (Its note that Splash clears the
  time of a DSQ is outdated: real Splash meets store a DSQ as `RESULTSTATUS=2` with the time and
  `DSQITEMID` kept — see the `splash-encoding` skill.)
- `.claude/skills/splash-interop/` — other Splash interop findings.
