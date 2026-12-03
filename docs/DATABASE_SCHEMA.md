# Database Schema

Column encoding: [Encoding conventions](ENCODING_CONVENTIONS.md).

## Meet-app (SQLite)
Uses the **Splash Meet Manager schema** — identical table names, column names, and data encoding. The Delphi Splash app can connect to this database without issues.

Key tables: `swimstyle`, `club`, `swimsession`, `athlete`, `swimevent`, `agegroup`, `heat`, `swimresult`, `split`, `relay`, `relayposition`, `relaysplit`, `bsglobal`

## Team-app (SQLite)

**Team Manager tables** (authoritative for clubs, athletes, historical data):
- `clubs`, `members`, `meets`, `sessions`, `events`, `results`, `membersmeets`, `relays`, `relayspos`
- Supports multi-meet (historical + current), best times computed from results

**Meet Manager tables** (current meet operations — registration, export, heats):
- `swimstyle`, `swimsession`, `swimevent`, `agegroup`, `swimresult`, `heat`, `split`
- `swimresult.athleteid` → references `members.membersid` directly (no separate `athlete`/`club` tables)

**Shared**: `bsglobal`, `secret_links`

## bsglobal (key-value store)

Meet-level configuration is stored in `bsglobal` using the Splash `MEETVALUES` format (`KEY=TYPE;VALUE\r\n`). App-specific data (admin PIN, closure date, current meet ID, Gemini keys) also lives here as separate keys.

## Team-app extra columns

Team-specific fields (`pin`, `email`, `invite_send_count`, `stripe_account_id`) live on the `clubs` and `members` tables. The `swimresult.athleteid` column references `members.membersid` directly.
