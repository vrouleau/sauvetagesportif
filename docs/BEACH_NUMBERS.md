# Beach numbers (athlete identifiers)

Beach meet overview: the Beach meets part of [Heat generation](../packages/meet-app/docs/HEAT_GENERATION_RULES.md) and the `beach-meet` skill.

In beach competitions, athletes wear numbered jerseys/bibs instead of being identified by lane. The meet-app generates deterministic beach numbers stored in `athlete.nameprefix`.

**Format:** `Letter + 3 chars` (e.g., `C201`, or `C A01` for Masters — 4 chars total, no space)
- **Letter (A-Z):** Club identifier, derived from the first available character in the club code (fallback: first unused letter A-Z)
- **Category char:** A **fixed global code** per (age bracket, sex) — the same everywhere, not assigned dynamically per club. Age brackets follow the canonical order (`10-, 11-12, 13-14, 15-18, Open, Masters`), each with a female slot then a male slot: `10-F=0, 10-M=1, 11-12F=2, 11-12M=3, 13-14F=4, 13-14M=5, 15-18F=6, 15-18M=7, OpenF=8, OpenM=9, MastersF=A, MastersM=B`. Digits `0-9` cover the first 5 brackets; Masters overflows into letters. The bracket comes from the athlete's age group; the sex comes from the athlete's own `gender` (not the age group's, which can be mixed).
- **Last 2 chars (01-99):** Sequential athlete number within the category, sorted alphabetically by last name then first name

**When generated:**
| Trigger | Behavior |
|---------|----------|
| LXF import (beach meet) | Full regeneration for all registered athletes |
| Late entry registration | Assigns next available number in the athlete's category |
| Heat generation | Auto-assigns to any athlete with entries but no beach number |

**Constraints:** Max 26 clubs (one letter each), 12 categories (6 age brackets × 2 sexes), 99 athletes per category per club.

**Properties:** Deterministic (same input → same output), unique, idempotent (re-running produces identical results), stable (late arrivals don't change existing numbers).

**Display:** Shown on HeatsPage and in the "Identifiants plage" PDF report.

**Implementation:** `packages/meet-app/src/main/beachNumber.ts` (`generateBeachNumbers`, `assignLateBeachNumber`)
