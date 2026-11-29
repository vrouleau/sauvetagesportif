# Splash and up-categorized athletes — test findings (issue #150)

Record of the Splash test session of 2026-11-29. The fix chosen from these findings is in
issue #150 (birth-year shift in team-app's entries LXF export); the registration rules and the
per-meet toggle are in #152, relay composition in #159.

## Test meet
`meet_e2_e6_e7_scanfix.smb` (meet-app export): events 2, 6, 7; age groups 15–18 and 19+;
`AGEDATE` 2026-12-31; 8 athletes born 2012 (14 on the age date) entered in 15–18.

## Results

| Test | What was done | Result |
|---|---|---|
| T0 | Restore the meet-app `.smb` into Splash | The 24 born-2012 swims show **AG = ???** right after the restore and after a restart. Printed results list them as **EXH** at the bottom (times kept, no place). Splash drops them **at load**. |
| T0b | Restore a copy where the three 15–18 groups are stored as 14–18 with `AGEGROUP.NAME` = "15-18" | Swims **keep their group and are ranked** (event 2: 31 ranked in "15-18", no EXH). Printed headers and the heat list show **`NAME`**; only the on-screen AG column shows the range "14 - 18". |
| T2 | In that database, add a 13-14 group to event 6 inside Splash, enter a new 14-year-old | The new athlete goes to 13-14 automatically, although 13-14 is listed **last**. Adding the group also moved **all 8 up-categorized swimmers** from 14–18 to 13-14. |
| T2b | File already containing 13-14 in event 6, up-categorized swims stored in 14–18 | **Kept at load.** After **printing results** (Splash crashed, reloaded), the event 6 swims were **moved to 13-14**. Events 2 and 7 (no 13-14 group) kept 14–18. |

## What Splash does
- An individual swim belongs to the **best-fit** age group for the athlete's age on `AGEDATE`
  (`agemin`/`agemax`), whatever the group order. Splash re-places swims into that group when an
  event's groups are edited and when rankings are computed (results printing). A swim that fits no
  group gets `agegroupid` 0 and prints as EXH.
- `AGEGROUP.NAME`, when set, is what reports and heat lists print.
- Splash never changes birthdates. The **birthdate is the only per-athlete setting** that decides
  which group Splash keeps a swim in.

## Conclusion
Widening an age group's range works only when the athlete's own category has no group in the
event; Splash moves the athlete back as soon as their own group exists. The chosen fix (#150):
team-app writes an up-categorized athlete's birth year shifted so that, on the age date, they are
the minimum age of the category the coach chose. meet-app and Splash then see a regular member of
that category, and team-app accepts the shifted year when results come back.

Since the Octobre 2026 rulebook (§1.1: age on Dec 31 of the competition's year for every
category), meet-app, team-app and Splash compute the same age; the former "10-" season-start
mismatch no longer exists.
