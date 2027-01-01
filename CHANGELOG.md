# Changelog

## [0.9.0] - 2027-01-01

### ✨ Features

- lock down admin auth with password, passkeys, recovery codes, and session cookies (#241) (`333e03e`)

### 🐛 Bug Fixes

- address code review findings across team-app, meet-app, and shared-ui (#240) (`2b4d09c`)
- use directed UDP subnet broadcasts and bind Quantum sim UI to 0.0.0.0 (`3b2c314`)

### 📝 Documentation

- document UDP auto-discovery networking and Ubuntu tsx workaround (`df75d3c`)

### Other

- Add interactive guided tours for team-app coaches and organizers (#242) (`fd6211b`)

## [0.8.3] - 2026-12-31

### ✨ Features

- separate Auto-poll checkbox from Auto-follow (`82f278c`)
- tie conservative cmd 202 polling to Auto-follow (`3d70331`)
- add Quantum AQ Web UI simulator and single-session schedule upload (`4dd6164`)
- send fastest record time in OmniSport cmd 206 (#238) (`e5f01d2`)

### 🐛 Bug Fixes

- update getStatus test for autoPoll and simplify Daktronics tooltips (`93710f2`)
- anchor synthetic pool entry times on POOL_RECORD_BASE_MS (`351bb14`)
- use heat/event median entry time as NT baseline (`87fd611`)
- decouple omnisport.ts from quantum.ts runtime imports (`e423aea`)

### 📝 Documentation

- add timing console simulators section to README (`c8adbf9`)

### Other

- Keep Quantum/OmniSport timing connections active across tabs (#239) (`7f65e20`)
- Use real pool event baselines in simulators and synthetic record lists (`dd8f62c`)

## [0.8.2] - 2026-12-30

### ✨ Features

- add pool record lists across team-app, LXF, meet-app, and Quantum (#237) (`9cdda5c`)
- add Swiss Timing Quantum DH Splash TCP transport (#236) (`b02f404`)

### 🐛 Bug Fixes

- keep injectedDb as 4th param in saveBackupTimes for test parity (`7c22852`)

### Other

- meet-app: highlight >300ms backup discrepancies, persist padtime, and simulate late-pad/DNS in OmniSport (`05f2d31`)

## [0.8.1] - 2026-12-28

### 🐛 Bug Fixes

- scale relay distance by relayCount in OmniSport bridge (`27e2cd8`)

### 📝 Documentation

- remove Splash reverse-engineering and Delphi unit references (#231) (`08a5e28`)

### 🔧 Chores

- Bump the pip-minor-patch group (#235) (`b1b1cd7`)
- Bump the npm-minor-patch group with 2 updates (#234) (`cb76f37`)
- Update hypothesis requirement (#233) (`8295380`)
- Bump the frontend-minor-patch group (#232) (`99c9ff4`)

## [0.8.0] - 2026-12-25

### 🐛 Bug Fixes

- quote camelCase SQL aliases for PostgreSQL compatibility (`0382e51`)
- preserve Splash bsglobal keys on SMB restore (`cd3b03c`)

### Other

- Add Daktronics OmniSport 2000 bridge (Serial COM & UDP), emulator, and UI selector (#230) (`f152775`)
- Block editing or clearing effective time once event is official (`dccbb80`)
- Migrate Podman systemd setup to Quadlets and add GCP upload script (`5a70c57`)

## [0.7.11] - 2026-12-22

### 🐛 Bug Fixes

- OLE serial dates, Splash scoring parity, results list splits/qual codes, and Heure eff. editor (#229) (`4e65cf2`)
- format open-ended SQL age group labels as 10- and 19+ (`7516c4e`)
- stop systemd user pod service before recreating sauvetage-pod (`2ee915a`)

## [0.7.10] - 2026-12-21

### 🐛 Bug Fixes

- unify report font sizes to 9pt, fix age range labels, and remove bold rows (`32736b8`)
- match start list typography, show event date/time, and add spacing (`ec2e698`)
- match heat list typography to results list and show event date/time (`a4b35c2`)
- atomic renumberEvents, relay sync, and preveventid preservation (#223) (`a9c28c5`)

### 🔧 Chores

- Bump fast-check from 4.11.0 to 5.0.1 (#228) (`e867674`)
- Bump the npm-minor-patch group with 4 updates (#227) (`788e03a`)
- Update hypothesis requirement (#226) (`3ae2fe5`)
- Bump the frontend-minor-patch group (#225) (`0274e58`)
- Bump the pip-minor-patch group (#224) (`03c606f`)

## [0.7.9] - 2026-12-18

### ✨ Features

- show effective time next to event time in results list report (`b948848`)

### 🐛 Bug Fixes

- update effectiveTime in HeatsPage UI immediately on first result entry (`4f39534`)
- show English swim style names in Designation dropdown (`435c450`)

### Other

- Report collapsible sessions, event effective/official times & Splash-style results list (#222) (`2c7ef4d`)

## [0.7.8] - 2026-12-17

### 🐛 Bug Fixes

- stop cascading eventnumber between paired prelim and final (`ded4837`)
- fix sequential event renumbering reload and break check (`24c0800`)

## [0.7.7] - 2026-12-17

### ✨ Features

- add sequential event renumbering to meet context menu (#216) (`b6cbb27`)
- ask before converting prelim to timed final on final delete (#214) (`21a5c52`)

### 🔧 Chores

- Update sqlalchemy requirement (#221) (`209dfff`)
- Bump the npm-minor-patch group with 2 updates (#220) (`2c4f372`)
- Bump the pip-minor-patch group (#219) (`f447da8`)
- Update hypothesis requirement (#218) (`48f50fb`)
- Bump the frontend-minor-patch group (#217) (`e4c8dbd`)

### Other

- Allow independent event numbers for linked prelims and finals (#215) (`3fd6549`)

## [0.7.6] - 2026-12-08

### 🐛 Bug Fixes

- unique event numbers, prelim/final cascades, MEETLEVEL default, import warnings (#213) (`7a1b91a`)

### Other

- Add GCP IPv4 toggle/SSH scripts and improve podman_restartmeet.sh (`4d221b9`)

## [0.7.5] - 2026-12-07

### ✨ Features

- print relay leg times in results list report (#201) (`1080eed`)

### 🐛 Bug Fixes

- closure date timezone, athlete selection race, relay blur-save, WS reconnect, and PDF escaping (#212) (`cd6c5ff`)
- score all relay age groups + GCP IPv6 deployment docs/skill (#203) (`5040d87`)
- score all relay age groups in point standings using splashPointScore (#202) (`5c19cfa`)
- support gender=0 combined events and emit POINTSCORE nations/regions filter (#200) (`b54079b`)

### 🔧 Chores

- encrypt meet-app secrets, strip from .smb, omit paid key from organizer .lxf (#210) (`87b95bb`)
- Bump the npm-minor-patch group with 4 updates (#208) (`91add32`)
- Bump cryptography in /packages/team-app/backend (#207) (`1fcc12b`)
- Bump the pip-minor-patch group (#206) (`44ca8e5`)
- Update hypothesis requirement (#205) (`fa5fa69`)
- Bump the frontend-minor-patch group (#204) (`bda6d5a`)

### Other

- meet-app: pin PG PoolClient for transactions, harden inClause and Electron windows (#211) (`7ea9ded`)
- team-app: enforce authentication on athlete, registration, relay, and SERC endpoints (#209) (`d2e037e`)

## [0.7.4] - 2026-12-05

### ✨ Features

- add club/meet nation & region dropdowns, meet level, and scoring filters (#198) (`b5ca848`)
- add Quantum auto-follow toggle in HeatsPage (`684a323`)
- save space-separated manual times into backupTimes (#197) (`9a1e1df`)

### 🐛 Bug Fixes

- add default 1-8 lanes to pool template and inherit meet lanes on session creation (#199) (`45b03ce`)

### 🔧 Chores

- bump SPLASH_BACKUP_VERSION to 11.85927 (`f0031e5`)

## [0.7.3] - 2026-12-04

### ✨ Features

- add color feedback and tooltip to Quantum buttons (#195) (`944e50b`)

### 🐛 Bug Fixes

- sync relay teams, club code, relaycount, and leg swimmers with Quantum (#196) (`1b635de`)

### 📝 Documentation

- move AI instructions to vendor-neutral AGENTS.md and add Antigravity config (#193) (`b6b34de`)
- slim README, move reference sections to docs/ (#191) (`8559643`)

### 🔧 Chores

- remove Stripe artefacts (use QuickBooks and Interac only) (#194) (`50d3e10`)

### Other

- Update Quantum swimstyle codes and add LSTSTYLE.en-UK config & docs (`3c3a5b2`)
- meet-app: keep age group, relays and Final A/B on LENEX results import (#192) (`f6c5770`)
- meet-app: Quantum custom swim style codes, event time; quantum-link skill (#190) (`4563475`)

## [0.7.2] - 2026-12-03

### 🔧 Chores

- add ILS pool DSQ codes 53-56, document SERC numbering (#165 A5, A6) (#187) (`3d3a35a`)
- add populate_relay_finals.vbs for relay prelim/final meets (#186) (`fc90977`)
- Bump cross-spawn from 7.0.6 to 7.1.2 (#176) (`03cbc02`)
- category as source of truth, generator for the shared-event setup (#181) (`0d6b72a`)

### Other

- meet-app: fetch results from Swiss Timing Quantum (ASK RESULTS) (#188) (`87eea9d`)
- meet-app: heat panel split table uses the total relay distance (#185) (`abd4450`)
- meet-app: heat panel shows splits, touchpad and backup (doublage) times (#184) (`c3db606`)
- meet-app: Outils → Transférer les Masters vers les finales (#182) (`a75b0e9`)
- Team backup / entries generators: --masters PCT (Masters athletes, events, registrations) (#180) (`a165596`)
- Unit tests: date best-time results relative to today (#179) (`12d0d1f`)
- Integration test: re-date the results fixture so best times don't expire (#178) (`52b3497`)
- Add masters knowledge skill (#177) (`665d146`)

## [0.7.1] - 2026-12-01

### 🔧 Chores

- hide meets with no organizer (no invitation box when nothing is running) (`6879626`)

### Other

- Beach meets: final-only entry (one heat per event, place limit, presence, new reports) (#175) (`fe2a615`)
- Integration test: import Meet in cleanup so the mapper resolves (`b026517`)
- Integration test: self-invite meets list needs an organizer (`e1c251c`)
- Beach template: Sprint 602 distance back to 0 (no heat generation) (`0cdf911`)

## [0.7.0] - 2026-11-30

### ✨ Features

- single DSQ code box on timing sheet + OCR of DNS/DNF/DSQ (`271b578`)
- remember Heats cascade position instead of Goto Heat button (`53c754a`)
- results list shows EXH and DSQ after all age groups (`d536c2d`)
- DNS / DNF / DSQ-code boxes on timing sheets, entered in Traitement (`2b2cf44`)
- Chrono delta thresholds 0.5 / 0.8 / 1.2 s (`27f0336`)
- color-code Chrono boxes by Chrono 1/2 delta (`508441f`)
- Goto Heat opens the last validated event/heat (`5c3b2d7`)
- add "Goto Heat" button to Traitement tab (`44b1d5e`)

### 🐛 Bug Fixes

- DSQ shown in Position column, Splash result-status codes, Forf.nd./Forf.décl. split (`5ad2cdf`)
- keep the time when a result is disqualified (`078504b`)

### 📝 Documentation

- remove the stale up-categorized vs Splash problem note (#150) (#161) (`e27e934`)
- store Québec rulebook Octobre 2026 (17e éd.) and evaluate its impact (`e5020d2`)

### 🔧 Chores

- Bump the npm-minor-patch group with 6 updates (#169) (`4fb407a`)
- Bump the frontend-minor-patch group (#168) (`5eceef0`)
- Bump the pip-minor-patch group (#167) (`3f73613`)

### Other

- Beach heat cap of 0 = one heat with everyone; Sprint template distance 10 (`c5d6cf0`)
- Seed entry time of 0 as no time (last), not fastest (`d939f55`)
- Team backup generator: reuse a roster from another backup, simulate successive meets (`c2047ef`)
- Live push: send results to team-app only once the heat is validated (`ceeff8e`)
- Restore handleExportMeetLenex used by the Individual Entries page (`b24a577`)
- Move LENEX exports out of File menu into the tabs (`e4820b1`)
- Results list report: separate Finale A / B headings, DSQ at end of its final with reason (`1a380e8`)
- Finals keep 2 heats (Final A + B) from team-app to meet-app (`d75bbe8`)
- Results list report: "Finale, 15 - 18 ans" age-group headings for final rounds (`4d05f37`)
- Heat list report: reserves, entry times, Splash final headings and AN column (`4c72e48`)
- Team backup generator: put up-categorized athletes on relay teams (`23db72f`)
- Meet-app: fixed category on individual entry; up-category arrow in relay dropdowns (`084b109`)
- Scan flag result codes, heats tab persistence, report fixes, generator seeding (#174) (`9788d3e`)
- Scan flag result codes + keep Heats/Meet tab position across tab switches (#173) (`1c20066`)
- Scan flag: write DNS/DNF/DSQ with the app's result-status codes (#172) (`3efbf6c`)
- Team-app synthetic backup generator (npm run gen:team-backup) (#171) (`1dc21d0`)
- meet-app: fix spacing typo in BARCODE_RE declaration (`03b5f1e`)
- Age calculation: default AGEDATE to Dec 31 of the competition year (#170) (`35fed2e`)
- Masters prelim→final transfer: Splash VBS script + docs (#154) (`7810571`)
- meet-app: add camera selector to timing scan page (#151) (`ebfe566`)
- Up-categorization: one category per athlete per meet (#152) (#164) (`569ea75`)
- Relay composition: half the team must be real members of its category (#159) (#163) (`6ee24e9`)
- AGEDATE defaults to Dec 31 of the competition's year (#157) (#162) (`83904e6`)
- Merge pull request #160 from vrouleau/claude/charming-pasteur-9fb3t2 (`1d36e31`)
- Merge pull request #156 from vrouleau/claude/optimistic-dirac-iydy0d (`444c2fe`)
- Age brackets: use age on Dec 31 for every category (rulebook Octobre 2026 §1.1) (`4fdaf36`)
- Merge pull request #148 from vrouleau/feat/sheet-dsq-dns-boxes (`ba668ad`)
- Merge pull request #146 from vrouleau/feat/process-goto-heat (`8edb1a5`)
- Merge pull request #147 from vrouleau/fix/dsq-keep-time (`d6047f2`)

## [0.6.4] - 2026-11-28

### 🔧 Chores

- shared header (meet — report name), simpler event row headers, remove Print button (`74d8791`)

## [0.6.3] - 2026-11-27

### 🔧 Chores

- fix captures silently dropped on timeout; retune stillness for hand-held use (`e95015a`)
- distinct double low beep for a possibly blurry capture (`7d82d70`)
- never drop a strip that is flipped before it settles; on-site threshold tuning (`8026215`)
- capture the sharpest still frame instead of the first decoded frame (`0c23d43`)

### Other

- Merge pull request #145 from vrouleau/claude/stoic-cerf-9di2ia (`62bb3f2`)
- Timing sheets: scanner fixes, reliable OCR transcription, safer blank-sheet identity, grouped Traitement list, scan archive (`cefc63d`)
- ocr-model-benchmark skill: refer to DEFAULT_ATTEMPTS (`5bf5865`)
- Gemini OCR: try 3.5 Flash-Lite free, then 2.5 Flash-Lite free, then 2.5 Flash-Lite paid (`a0a3d4a`)
- Blank timing sheets: printed FV- barcode so the scanner captures them hands-free (`bb9047e`)
- Add ocr-model-benchmark skill and bench:ocr npm script (`c9ca627`)
- Add Gemini OCR model benchmark script for timing sheets (`02d097a`)
- Merge pull request #142 from vrouleau/claude/clever-hypatia-l76spt (`b742d67`)
- Merge remote-tracking branch 'origin/main' into claude/clever-hypatia-l76spt (`015bf4f`)
- Merge pull request #141 from vrouleau/claude/fiche-chrone-sort-order-p2z1ai (`9f11e56`)
- Trim meet-app and team-app CLAUDE.md; move domain detail into skills (`ed9e7c5`)
- Trim CLAUDE.md: move relay, beach, LXF, encoding detail to skills and leave pointers (`26fb80c`)
- Add project skills: knowledge (relay, beach, lxf, shared-ui, splash encoding) and actions (team/meet tests, roundtrip, dedupe) (`b24dc60`)
- Sort fiches chrono by lane, then event, then heat (`4c28adb`)
- Merge pull request #140 from vrouleau/chore/clean-session-pane (`e82407b`)
- shared-ui: clean up Session pane (drop Horaire, Jury, Autres; translate the rest) (`6831b19`)

## [0.6.2] - 2026-11-26

### Other

- Merge pull request #139 from vrouleau/feat/finals-per-age-group (`56029e0`)
- meet-app: finals per age group, "Finale A, 15-18" heat names, timing sheets as reports (`a7d069b`)
- Merge pull request #138 from vrouleau/feat/flag-up-categorized-entries (`3672566`)
- meet-app: fix entries report legend (escaped quotes, right report) (`f1934b9`)
- meet-app: flag up-categorized entries in the entries-by-event report (`fedaf3f`)
- Flag up-categorized entries: badge in registration panel, arrow in entries report (`0248d15`)
- Merge pull request #137 from vrouleau/feat/min-3-per-heat (`7f157a7`)
- meet-app: enforce a minimum of 3 swimmers per heat like Splash; new meets default MINPERHEAT=3 (`3a6920e`)

## [0.6.1] - 2026-11-25

### 🔧 Chores

- show sex for all-gender events, age range spans every age group (`75ecb5f`)

### Other

- Merge pull request #136 from vrouleau/fix/team-app-move-age-group-merge (`efd559a`)
- team-app tests: moving an age group merges into an identical bracket (`661e0db`)
- team-app: merge a moved age group into an identical bracket in the target event (`94865d5`)
- Revert "team-app: merge a moved age group into an identical bracket in the target event" (`ffe4df3`)
- team-app: merge a moved age group into an identical bracket in the target event (`cd3934d`)
- Merge pull request #135 from vrouleau/fix/move-age-group-merge (`1d79637`)
- Move age group: merge into an identical bracket already in the target event (`456a333`)
- Merge pull request #134 from vrouleau/claude/happy-archimedes-p214rp (`82e94ea`)
- Heat settings: per-age-group finals qualification, align heatcount/finalseedtype with Splash (`e844e01`)
- Add audit notes on heatcount and finalseedtype age-group settings (`e324d3f`)

## [0.6.0] - 2026-11-24

### Other

- Merge pull request #133 from vrouleau/refactor/backend-i18n-129 (`f877ef7`)
- Backend i18n: move printouts, invitation email and QuickBooks README to the catalogues (`7be6819`)
- Backend i18n: locale catalogues + t()/tn(); migrate invoices and emails (`c0e1166`)
- Merge pull request #132 from vrouleau/claude/peaceful-dirac-848s0o (`79ccda9`)
- Hide the Stripe buttons when no Stripe key is configured (`b116c6a`)
- QuickBooks export: match Intuit's sample invoice file exactly (`4183b53`)
- Remember the QuickBooks export form for the organizer club's next meet (`45a13d7`)
- Export invoices as QuickBooks Online import files (`ae50dd1`)

## [0.5.32] - 2026-11-23

### 🔧 Chores

- fold per-athlete fee into each athlete's line, no summed line (`dcfd2a7`)

### Other

- Merge pull request #130 from vrouleau/feat/invoice-per-athlete-breakdown (`e297704`)
- Merge pull request #128 from vrouleau/fix/112-english-swimstyle-names (`93402a9`)
- English swim style names across entry tabs, reports, invoices and printouts (`00975de`)

## [0.5.31] - 2026-11-23

### 🐛 Bug Fixes

- correct "Serior" typo in pool meet template name (`1d69078`)
- keep print entries button visible when registrations are closed (`e88e3cb`)

### 🔧 Chores

- Bump the npm-minor-patch group with 4 updates (`e81b475`)
- Bump the pip-minor-patch group (`7eb3bdb`)
- Bump the frontend-minor-patch group (`718a073`)
- Update sqlalchemy requirement (`639a488`)
- Update hypothesis requirement (`7b3e9e8`)

### Other

- Merge pull request #127 from vrouleau/chrono-sheets-no-heat-break (`4f02019`)
- Chrono sheets: pack strips across heats, no page break per heat (`1774839`)
- Merge pull request #124 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-2b32e44862 (`b915648`)
- Merge pull request #123 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-f842413917 (`94f20fc`)
- Merge pull request #121 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-b0f2e86f56 (`f334052`)
- Merge pull request #122 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.9 (`8ac5387`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.9 (`33bb7a3`)
- Merge pull request #120 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.17 (`93f3828`)
- Merge pull request #125 from vrouleau/fix/print-button-when-closed (`bc8affb`)
- Merge pull request #126 from vrouleau/fix/pool-template-senior-typo (`3ab6e3b`)

## [0.5.30] - 2026-11-23

### Other

- Merge pull request #119 from vrouleau/feat/login-meet-registration-status (`0a69b1e`)
- Show active meets and registration status on the login screen (`5130481`)

## [0.5.29] - 2026-11-22

### Other

- Merge pull request #118 from vrouleau/feature/athlete-duplicate-guard (`7c58910`)
- Merge pull request #117 from vrouleau/fix/club-move-ignore-archived-relays (`bdcafdf`)
- Guard against duplicate athletes when adding one (`f280509`)
- Fix club change blocked by archived relay history (`2f37e31`)
- Merge pull request #116 from vrouleau/fix/closure-date-local-time (`50be94a`)
- Fix closure date check closing registration a day early (`a282487`)

## [0.5.28] - 2026-11-22

### Other

- Merge pull request #118 from vrouleau/feature/athlete-duplicate-guard (`7c58910`)
- Merge pull request #117 from vrouleau/fix/club-move-ignore-archived-relays (`bdcafdf`)
- Guard against duplicate athletes when adding one (`f280509`)
- Fix club change blocked by archived relay history (`2f37e31`)
- Merge pull request #116 from vrouleau/fix/closure-date-local-time (`50be94a`)
- Fix closure date check closing registration a day early (`a282487`)

## [0.5.27] - 2026-11-20

### ✨ Features

- create the shared Postgres database with Splash's own schema (`cbca516`)
- schema keeps up with Splash 11.85709 sync columns (SQLite + Postgres) (`838ba5c`)
- import ENTRY > MEETINFO into the qt* columns (`49c881c`)
- .smb header matches Splash 11.85709, restore target named after the meet (`ed59c7d`)
- Splash 11.85709 .smb GUID column type (G) (`d896230`)
- judge initials on timing strips (`54cacfd`)
- chrono times on underlines instead of digit boxes (`61fbcb2`)
- blank timing sheets for late arrivals / missing sheets (`1c3d598`)

### 🐛 Bug Fixes

- keep Splash's CRLFs in splash-pg-seed.sql through git's LF normalization (`a61a070`)
- store Splash's own encodings — no translation layer on a shared Postgres DB (`41174cd`)
- keep Splash's bsglobal keys when a meet is imported, created or reset (`25ee22b`)
- saved Postgres password uses Electron's async safeStorage API (`d58ad8b`)
- LXF MEETINFO date only when the entry time is the dated best time (`38d0c18`)
- Traitement shows when no Gemini key is configured (`f525be7`)
- timing strip digit labels overflowing the border (`defee19`)
- individual entry count and hide best-time columns (`11c5d22`)

### 📝 Documentation

- splash-pg-seed.sql CRLF escapes (`ddb894e`)

### ✅ Tests

- shared editor sends round and course names (`1c2b1a0`)

### Other

- Merge pull request #115 from vrouleau/test/team-app-name-api (`1defb7d`)
- Merge pull request #114 from vrouleau/feature/splash-11.85709-interworking (`6210dbc`)
- Merge pull request #113 from vrouleau/feature/blank-timing-sheets (`59acff1`)

## [0.5.26] - 2026-11-19

### 🐛 Bug Fixes

- stop showing event names twice (`cba7fa5`)
- meet course and meet editor fields survive the whole meet cycle (#110) (`09da1ce`)

### 📝 Documentation

- drop AthletesPage from README, document lxf_io.read_lxf_entry (`061703a`)
- fix stale source layouts in CLAUDE.md files (`1e7cbc1`)
- plan for dead code removal and duplication merge (`b59cf36`)

### ♻️ Refactoring

- one team-app MEETVALUES parser/serializer (meet_config) (`c7bb5ca`)
- one LENEX gender map (models.LENEX_GENDER) (`0730cbd`)
- one rank-and-award loop in getPointStandings (`1960e9a`)
- one event daytime formatter (db.ts formatDaytime, pad option) (`6bf67ec`)
- one relay XML writer in export.py (`4478a15`)
- age bounds <-> age code helpers in backend/app/age_codes.py (`ed5834c`)
- one .lxf reader (new lxf_io.read_lef_xml) (`dbaa404`)
- one LENEX time -> ms parser (lxf_to_team._lenex_time_to_ms) (`221de26`)
- import _get_config/_set_config from meet_config (`875ccea`)
- one MEETVALUES parser/serializer in db.ts (`c361518`)
- remove unused functions and never-called preload methods (`5bf81a1`)
- remove API routes with no frontend caller (`a2b6e5d`)
- remove leftover POST /upload/results importer (`800d349`)
- remove legacy relay lock / virtual-team chain (`86ea185`)
- remove unreachable inscription/registration pages (`c287df5`)

### 🔧 Chores

- package-lock — better-sqlite3 hasInstallScript (`716ae43`)
- remove plan.md (work done) (`88ba14d`)
- untrack packages/meet-app/.kiro (`96ae948`)

### Other

- Merge pull request #109 from vrouleau/refactor/dead-code-and-dedup (`972a804`)
- Merge pull request #111 from vrouleau/fix/meet-course-roundtrip (`efaf4c3`)

## [0.5.25] - 2026-11-18

### ✨ Features

- "?" help on individual entry times (best time origin, date, expiry) (`8079be1`)
- help bubble explaining the suggested relay entry time (`72bccc8`)
- ship the full swimstyle catalog with team-app LXF exports (`ed07ff6`)

### 🐛 Bug Fixes

- don't re-date a best time that expired before meet close (`b994e89`)
- event numbers on imported results; never archive beach results (`0792502`)
- include relay teams in chrono timing sheets (`b4ce3c1`)

### ♻️ Refactoring

- one results importer behind both LXF import paths (`22deeb2`)

### 🔧 Chores

- ignore Python bytecode caches repo-wide (`6c8f79d`)

### Other

- Merge pull request #108 from vrouleau/feat/individual-entry-time-help (`22bf797`)
- Merge pull request #107 from vrouleau/refactor/unify-results-import (`797555e`)
- Merge branch 'main' into refactor/unify-results-import (`e5c87ad`)
- Merge pull request #106 from vrouleau/fix/results-import-eventnumb-beach-close (`b688f10`)
- Merge branch 'main' into fix/results-import-eventnumb-beach-close (`b910733`)
- Merge pull request #105 from vrouleau/fix/relay-event-chrono-pdf (`f4440ec`)

## [0.5.24] - 2026-11-18

### ✨ Features

- highlight athletes and clubs with entries on the Individual entries page (`c6a816c`)
- print entries button on Individual and Relay entries pages (`50dbfd2`)

### Other

- Merge pull request #104 from vrouleau/claude/sleepy-darwin-3fap62 (`b4aa7ec`)

## [0.5.23] - 2026-11-18

### 🐛 Bug Fixes

- keep relay members listed under another club in results imports (`4662aec`)
- results import duplicated athletes without a license; add audit/merge scripts (`f790abf`)
- deleting an athlete on a relay team returned 500 (`5454d9b`)
- historical re-import duplicated meets stored without microseconds (`db055bf`)

### Other

- Merge pull request #103 from vrouleau/fix/historical-import-date-dedup (`bdfc343`)

## [0.5.22] - 2026-11-17

### ✨ Features

- relay entry time + HC (exhibition) for pool relays, relay history (`5029b17`)
- guard LXF imports against swimstyle ids outside the 5xx/6xx series (`4798b59`)
- show organizing club in top bar (`b7685c9`)

### ♻️ Refactoring

- drop PostgreSQL support, SQLite only (`8a34b84`)

### 🔧 Chores

- remove obsolete Team Manager .mdb import (`3434eda`)

### Other

- Merge pull request #102 from vrouleau/feature/relay-entrytime-exhibition (`c052938`)
- Merge pull request #101 from vrouleau/chore/remove-team-mdb-import (`d67ddda`)
- Merge pull request #100 from vrouleau/feature/team-app-sqlite-only (`57fd8b6`)
- Merge pull request #99 from vrouleau/feature/swimstyle-id-guard (`8db9a5b`)
- Merge pull request #98 from vrouleau/feature/topbar-organizer (`a552a4c`)

## [0.5.21] - 2026-11-16

### ✨ Features

- keep print entries readable across page breaks (`5ed64bc`)
- print entries button on Invitation page (`f0f59ca`)

### Other

- Merge pull request #97 from vrouleau/feature/print-entries (`00464ce`)

## [0.5.20] - 2026-11-16

### 🏗️ CI

- only mark the highest version as latest release (`03bb4c5`)

## [0.5.19] - 2026-11-16

### 🔧 Chores

- bump the npm-minor-patch group with 4 updates (`b103858`)
- bump the frontend-minor-patch group (`706c35d`)
- bump stripe in /packages/team-app/backend (`08a6c3c`)
- bump fastapi (`a17ea6c`)

### Other

- Merge pull request #96 from vrouleau/feature/athlete-course-best-times (`c75fd50`)
- One best time for throws; team events never have best times (`9962ec2`)
- Correct swimstyle distance/relaycount from meet files (`1118459`)
- Show both 50 m and 25 m best times on the public page (`277d7ed`)
- Exclude beach results from best times (`d04ac0d`)
- Run schema migrations after restoring a database backup (`2d586fa`)
- Guard results import against wrong files and wrong meets (`acccb6c`)
- Switch to the open meet after an admin closes one (`bd53a8b`)
- Fix meet close crashing when clubs were sent invite links (`6d5561e`)
- Date archived results so best-time expiry actually applies (`c50af52`)
- Fix Enter on the last lane wiping the time just entered (`ba50eb8`)
- Route alert/confirm through main to fix lost keyboard focus (`b0b6c9a`)
- Only export live-push config while live mode is on (`a1ab192`)
- Stop LivePush retry loop when live mode is off on the server (`cb49510`)
- Merge pull request #95 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-def0bf389a (`4fb6aed`)
- Merge pull request #94 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-ef5dd1169f (`7421c84`)
- Merge pull request #93 from vrouleau/dependabot/pip/packages/team-app/backend/stripe-17.0.0 (`bf2bbfa`)
- Merge pull request #92 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-9552183834 (`e0efb81`)
- Persist coach best times per athlete/style/course (`8ec2b3a`)
- Fix invitation fee summary (`f300d91`)

## [0.5.18] - 2026-11-16

### 🔧 Chores

- bump the npm-minor-patch group with 4 updates (`b103858`)
- bump the frontend-minor-patch group (`706c35d`)
- bump stripe in /packages/team-app/backend (`08a6c3c`)
- bump fastapi (`a17ea6c`)

### Other

- Merge pull request #96 from vrouleau/feature/athlete-course-best-times (`c75fd50`)
- One best time for throws; team events never have best times (`9962ec2`)
- Correct swimstyle distance/relaycount from meet files (`1118459`)
- Show both 50 m and 25 m best times on the public page (`277d7ed`)
- Exclude beach results from best times (`d04ac0d`)
- Run schema migrations after restoring a database backup (`2d586fa`)
- Guard results import against wrong files and wrong meets (`acccb6c`)
- Switch to the open meet after an admin closes one (`bd53a8b`)
- Fix meet close crashing when clubs were sent invite links (`6d5561e`)
- Date archived results so best-time expiry actually applies (`c50af52`)
- Fix Enter on the last lane wiping the time just entered (`ba50eb8`)
- Route alert/confirm through main to fix lost keyboard focus (`b0b6c9a`)
- Only export live-push config while live mode is on (`a1ab192`)
- Stop LivePush retry loop when live mode is off on the server (`cb49510`)
- Merge pull request #95 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-def0bf389a (`4fb6aed`)
- Merge pull request #94 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-ef5dd1169f (`7421c84`)
- Merge pull request #93 from vrouleau/dependabot/pip/packages/team-app/backend/stripe-17.0.0 (`bf2bbfa`)
- Merge pull request #92 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-9552183834 (`e0efb81`)
- Persist coach best times per athlete/style/course (`8ec2b3a`)
- Fix invitation fee summary (`f300d91`)

## [0.5.17] - 2026-11-14

### Other

- Improve SERC setup and draw workflows (`ec7b5f2`)
- Add printable SERC results report (`07f4e44`)
- Improve SERC scoring and print sheets (`4602ad4`)
- Merge pull request #91 from vrouleau/fix/organizer-invite-email (`9150203`)
- Organizer gets its own invite email, with a link to the organizer manual (`f774113`)

## [0.5.16] - 2026-11-13

### Other

- Merge pull request #90 from vrouleau/fix/self-invite-and-results-link (`93067e6`)
- Keep the results link on the login page after the registration deadline (`6e7e597`)
- Fix self-invite and invite-all crashing in send_pin (`170307b`)

## [0.5.15] - 2026-11-13

### Other

- Merge pull request #89 from vrouleau/feat/invoice-email-interac (`dddd08d`)
- Invoice by email with Interac instructions and deterministic invoice numbers (`7280878`)

## [0.5.14] - 2026-11-12

### 📝 Documentation

- add Payments & Invoicing section to README (`a8472bf`)

### Other

- Merge pull request #88 from vrouleau/fix/stripe-onboarding-and-invoice-organiser (`dc9cd1d`)
- Lighten Stripe Connect onboarding and add organiser to invoice (`e5ec80f`)
- Merge pull request #87 from vrouleau/fix/stripe-invoice-qty-and-organizer-ux (`d19dc50`)
- Fix Stripe invoice qty/fee bugs and improve organizer billing UX (`5e45ba6`)

## [0.5.13] - 2026-11-12

### 📝 Documentation

- add Payments & Invoicing section to README (`a8472bf`)

### Other

- Merge pull request #88 from vrouleau/fix/stripe-onboarding-and-invoice-organiser (`dc9cd1d`)
- Lighten Stripe Connect onboarding and add organiser to invoice (`e5ec80f`)
- Merge pull request #87 from vrouleau/fix/stripe-invoice-qty-and-organizer-ux (`d19dc50`)
- Fix Stripe invoice qty/fee bugs and improve organizer billing UX (`5e45ba6`)

## [0.5.12] - 2026-11-11

### 🔧 Chores

- bump the frontend-minor-patch group (`cd62490`)
- update hypothesis requirement (`0899460`)
- bump @vitejs/plugin-react (`17dba4a`)
- update sqlalchemy requirement (`5ce5ef8`)

### Other

- Merge pull request #86 from vrouleau/feature/edit-club-name-code (`6c091ac`)
- Allow editing club name and code in admin club manager (`0ab572b`)
- Merge pull request #85 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-f3118ada7b (`e2a8e3a`)
- Merge pull request #84 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.15 (`e364cf7`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.15 (`1758bda`)
- Merge pull request #83 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-b0a933e47f (`8b0cb04`)
- Merge pull request #82 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.8 (`16dd511`)

## [0.5.11] - 2026-11-06

### 🐛 Bug Fixes

- session date + event/pause daytime/duration LXF round-trip (`f736e1c`)
- date/time round-trip + event daytime/duration in LXF (`add7fe4`)

## [0.5.10] - 2026-11-06

### 🔧 Chores

- bump electron 45.1.0 -> 45.2.3 (`645d620`)
- bump backend Python patch versions (`2a9686d`)
- override minimatch to ^11.0.1 to fix ReDoS advisory (`de8d9f2`)

### ✅ Tests

- fix flaky beach-number idempotency test timeout (`ac5f5fc`)

## [0.5.9] - 2026-11-06

### 🐛 Bug Fixes

- normalize date-input values to YYYY-MM-DD (`490e6b3`)

## [0.5.8] - 2026-11-05

### 🐛 Bug Fixes

- show Lieu/Date for historical meets, exclude current meet (`6cc9418`)

### 📝 Documentation

- fix stale README facts (beach numbers, swimstyle ids, gender, combined events, OCR deps) (`c56f8c3`)

### 🔧 Chores

- remove redundant simulate_results script, document e2e meet test (`df49909`)

### ✅ Tests

- update close-meet test for history-only historical-meets (`25cd3f7`)

## [0.5.7] - 2026-11-03

### 🐛 Bug Fixes

- correct team-app login title to SauvetageTeam (`cd48673`)

### 📝 Documentation

- add manual meet-app setup, dry-run packaging, and release steps (`e3c9d46`)

### Other

- Fix meet-app native rebuild on Electron 45: pin node-abi>=4.40.0 (`172484c`)

## [0.5.6] - 2026-11-03

### 🔧 Chores

- bump sharp from 0.35.4 to 0.35.5 (`71f1e21`)

### Other

- Merge pull request #81 from vrouleau/dependabot/npm_and_yarn/sharp-0.35.5 (`d80d1e5`)

## [0.5.5] - 2026-11-03

### ✨ Features

- default new team-app meets to combined age groups in heats (`e4b5835`)

### 🐛 Bug Fixes

- pin psycopg2 driver in Postgres DATABASE_URL for SQLAlchemy 2.1 (`94f94e9`)

### 🔧 Chores

- update hypothesis requirement (`cf4e2b1`)
- bump the pip-minor-patch group (`2ead5ef`)
- bump electron (`5fd31d6`)
- bump react-router (`ccec24d`)
- update pytest requirement in /packages/team-app/tests (`4103117`)
- bump the npm-minor-patch group across 1 directory with 2 updates (`502e872`)
- update hypothesis requirement (`391c331`)
- bump undici (`fab6b0a`)
- bump fast-uri from 3.1.7 to 3.1.9 (`0163f86`)
- bump electron from 44.8.0 to 45.0.0 (`f9b9fa3`)
- bump the frontend-minor-patch group (`51980f2`)
- bump the pip-minor-patch group (`3934215`)
- update sqlalchemy requirement (`c6986ff`)
- bump vite from 7.3.6 to 8.3.5 (`7b852dc`)
- bump electron-vite from 5.0.0 to 6.0.0 (`4410cba`)
- bump the npm-minor-patch group with 4 updates (`77347e8`)
- bump the frontend-minor-patch group (`f0c3103`)
- bump the pip-minor-patch group (`35b1669`)
- update hypothesis requirement (`885ee37`)
- update hypothesis requirement (`7c45b13`)
- bump source-map-js from 1.2.1 to 1.2.2 (`e84d726`)
- bump the npm-minor-patch group with 4 updates (`9a89b7b`)
- bump the pip-minor-patch group (`cdf3d09`)
- bump the frontend-minor-patch group (`3d2242b`)
- update sqlalchemy requirement (`df8ad9f`)
- bump brace-expansion from 1.1.18 to 5.0.12 (`d35d43e`)
- bump http-cache-semantics from 4.2.0 to 4.3.0 (`33d9372`)
- bump the npm-minor-patch group with 4 updates (`497e1b8`)
- bump stripe in /packages/team-app/backend (`08cacb7`)
- update sqlalchemy requirement (`8e855c5`)
- bump the pip-minor-patch group (`6605ab6`)
- bump the frontend-minor-patch group (`a90d0f7`)
- update hypothesis requirement (`d7381f3`)
- bump undici (`55f7ccd`)
- bump the npm-minor-patch group with 4 updates (`8f2e1cd`)
- update hypothesis requirement (`313a779`)
- bump the frontend-minor-patch group (`166d94b`)
- bump the pip-minor-patch group (`d80a7a5`)
- update sqlalchemy requirement (`21d4cac`)
- bump the npm-minor-patch group with 3 updates (`318533b`)
- bump the pip-minor-patch group (`358ee16`)
- bump the frontend-minor-patch group (`8634dc3`)
- update sqlalchemy requirement (`8665664`)
- update hypothesis requirement (`343a18b`)
- bump fast-check in the npm-minor-patch group (`3a1376b`)
- update hypothesis requirement (`5a8b804`)
- update defusedxml requirement (`6f5ef19`)
- update pytest requirement in /packages/team-app/tests (`0066862`)
- update requests requirement in /packages/team-app/tests (`0165e01`)
- update sqlalchemy requirement (`62c57c5`)
- uplift third-party dependencies across meet and team apps (`5749483`)

### 🏗️ CI

- bump actions/setup-python from 6 to 7 (`6a89cf4`)
- bump actions/checkout from 5 to 7 (`eee6d57`)
- bump actions/setup-node from 6 to 7 (`48b2362`)
- surface electron major updates in Dependabot (`ea20a3f`)
- add Dependabot config for automated dependency updates (`c055061`)

### Other

- Fix meet name desync: sync meets.name column on rename (`1219c9c`)
- Merge pull request #80 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.14 (`093690b`)
- Merge pull request #79 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-82674ad986 (`61dc22f`)
- Merge pull request #78 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-db136f4ed7 (`2ffb7b6`)
- Merge pull request #77 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-643471cc51 (`fefc39d`)
- Merge pull request #76 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.2.0 (`eeb4399`)
- Merge pull request #75 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f670885eb1 (`13a189a`)
- Merge pull request #74 from vrouleau/dependabot/npm_and_yarn/multi-eccd33aced (`b7dbcc8`)
- Merge pull request #72 from vrouleau/dependabot/npm_and_yarn/fast-uri-3.1.9 (`baa28fe`)
- Merge pull request #71 from vrouleau/dependabot/npm_and_yarn/electron-45.0.0 (`e5fca34`)
- Merge pull request #69 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.8 (`e96da87`)
- Merge pull request #68 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-f3ca32b8bf (`560d673`)
- Merge pull request #67 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-f69bfc140c (`58494a8`)
- Merge pull request #66 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.6 (`e71a33c`)
- Merge pull request #65 from vrouleau/dependabot/npm_and_yarn/vite-8.3.5 (`5e22345`)
- Merge pull request #64 from vrouleau/dependabot/npm_and_yarn/electron-vite-6.0.0 (`6ebf063`)
- Merge pull request #63 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-dfef2c2a44 (`dc0da7f`)
- Merge pull request #62 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-63e61cad12 (`305ba99`)
- Merge pull request #61 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e41fde38d3 (`2dc3385`)
- Merge pull request #60 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.0 (`45c41ca`)
- Merge pull request #59 from vrouleau/dependabot/npm_and_yarn/source-map-js-1.2.2 (`d4274e0`)
- Merge pull request #58 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f925b6e979 (`89a335c`)
- Merge pull request #57 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.5 (`209a1d3`)
- Merge pull request #56 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-20697f1aee (`5f9502c`)
- Merge pull request #55 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-b58372f079 (`ad2ec94`)
- Merge pull request #54 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.4 (`20e8151`)
- Merge pull request #53 from vrouleau/dependabot/npm_and_yarn/brace-expansion-5.0.12 (`5dd4a2f`)
- Merge pull request #52 from vrouleau/dependabot/npm_and_yarn/http-cache-semantics-4.3.0 (`6441fac`)
- Merge pull request #51 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-1035e492f9 (`0c04072`)
- Merge pull request #50 from vrouleau/dependabot/pip/packages/team-app/backend/stripe-16.0.0 (`99e8fdf`)
- Merge pull request #49 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`6d03bfa`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`fec9055`)
- Merge pull request #48 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-1aff39d68a (`d9f4f2e`)
- Merge pull request #47 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-cd32d6a707 (`c34a229`)
- Merge pull request #46 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.3 (`05b32b4`)
- Merge pull request #41 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e078833e6c (`692d75b`)
- Merge pull request #45 from vrouleau/dependabot/npm_and_yarn/multi-211fa015e3 (`e5d6d1c`)
- Merge pull request #44 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-24f2af7d1e (`31c0371`)
- Merge pull request #43 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`e0746e8`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`0b535ee`)
- Merge pull request #42 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-12ebeab49c (`dae1799`)
- Merge pull request #40 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.0 (`78cbd62`)
- Merge pull request #39 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-eb7b71cd9e (`0ccfeea`)
- Merge pull request #38 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-8775e5c7c6 (`040b4ab`)
- Merge pull request #37 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-9964c267ee (`a44a4ce`)
- Merge pull request #36 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.54 (`e332435`)
- Merge pull request #35 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.0 (`63b7531`)
- Merge pull request #34 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f284f367d3 (`fe49a4c`)
- Merge pull request #33 from vrouleau/dependabot/pip/packages/team-app/tests/defusedxml-gte-0.7.1 (`364458f`)
- Merge pull request #32 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.167.1 (`64e87d0`)
- Merge pull request #31 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`efabda2`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`099dc1b`)
- Merge pull request #30 from vrouleau/dependabot/pip/packages/team-app/tests/requests-gte-2.34.2 (`f2348d1`)
- Merge pull request #29 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.52 (`21d3e62`)
- Merge pull request #28 from vrouleau/dependabot/github_actions/actions/setup-python-7 (`915e4bf`)
- Merge pull request #27 from vrouleau/dependabot/github_actions/actions/checkout-7 (`25a103f`)
- Merge pull request #26 from vrouleau/dependabot/github_actions/actions/setup-node-7 (`14d82cd`)
- Merge pull request #25 from vrouleau/claude/add-dependabot-config (`60ad89c`)
- Merge pull request #24 from vrouleau/claude/dependency-uplift-3pp (`f61e45e`)
- Merge pull request #22 from vrouleau/claude/serc-events-lenex-export-pgkldy (`1e7373f`)
- Exclude SERC events from team-app LENEX exports (`57680dc`)

## [0.5.4] - 2026-11-03

### ✨ Features

- default new team-app meets to combined age groups in heats (`e4b5835`)

### 🐛 Bug Fixes

- pin psycopg2 driver in Postgres DATABASE_URL for SQLAlchemy 2.1 (`94f94e9`)

### 🔧 Chores

- update hypothesis requirement (`cf4e2b1`)
- bump the pip-minor-patch group (`2ead5ef`)
- bump electron (`5fd31d6`)
- bump react-router (`ccec24d`)
- update pytest requirement in /packages/team-app/tests (`4103117`)
- bump the npm-minor-patch group across 1 directory with 2 updates (`502e872`)
- update hypothesis requirement (`391c331`)
- bump undici (`fab6b0a`)
- bump fast-uri from 3.1.7 to 3.1.9 (`0163f86`)
- bump electron from 44.8.0 to 45.0.0 (`f9b9fa3`)
- bump the frontend-minor-patch group (`51980f2`)
- bump the pip-minor-patch group (`3934215`)
- update sqlalchemy requirement (`c6986ff`)
- bump vite from 7.3.6 to 8.3.5 (`7b852dc`)
- bump electron-vite from 5.0.0 to 6.0.0 (`4410cba`)
- bump the npm-minor-patch group with 4 updates (`77347e8`)
- bump the frontend-minor-patch group (`f0c3103`)
- bump the pip-minor-patch group (`35b1669`)
- update hypothesis requirement (`885ee37`)
- update hypothesis requirement (`7c45b13`)
- bump source-map-js from 1.2.1 to 1.2.2 (`e84d726`)
- bump the npm-minor-patch group with 4 updates (`9a89b7b`)
- bump the pip-minor-patch group (`cdf3d09`)
- bump the frontend-minor-patch group (`3d2242b`)
- update sqlalchemy requirement (`df8ad9f`)
- bump brace-expansion from 1.1.18 to 5.0.12 (`d35d43e`)
- bump http-cache-semantics from 4.2.0 to 4.3.0 (`33d9372`)
- bump the npm-minor-patch group with 4 updates (`497e1b8`)
- bump stripe in /packages/team-app/backend (`08cacb7`)
- update sqlalchemy requirement (`8e855c5`)
- bump the pip-minor-patch group (`6605ab6`)
- bump the frontend-minor-patch group (`a90d0f7`)
- update hypothesis requirement (`d7381f3`)
- bump undici (`55f7ccd`)
- bump the npm-minor-patch group with 4 updates (`8f2e1cd`)
- update hypothesis requirement (`313a779`)
- bump the frontend-minor-patch group (`166d94b`)
- bump the pip-minor-patch group (`d80a7a5`)
- update sqlalchemy requirement (`21d4cac`)
- bump the npm-minor-patch group with 3 updates (`318533b`)
- bump the pip-minor-patch group (`358ee16`)
- bump the frontend-minor-patch group (`8634dc3`)
- update sqlalchemy requirement (`8665664`)
- update hypothesis requirement (`343a18b`)
- bump fast-check in the npm-minor-patch group (`3a1376b`)
- update hypothesis requirement (`5a8b804`)
- update defusedxml requirement (`6f5ef19`)
- update pytest requirement in /packages/team-app/tests (`0066862`)
- update requests requirement in /packages/team-app/tests (`0165e01`)
- update sqlalchemy requirement (`62c57c5`)
- uplift third-party dependencies across meet and team apps (`5749483`)

### 🏗️ CI

- bump actions/setup-python from 6 to 7 (`6a89cf4`)
- bump actions/checkout from 5 to 7 (`eee6d57`)
- bump actions/setup-node from 6 to 7 (`48b2362`)
- surface electron major updates in Dependabot (`ea20a3f`)
- add Dependabot config for automated dependency updates (`c055061`)

### Other

- Fix meet name desync: sync meets.name column on rename (`1219c9c`)
- Merge pull request #80 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.14 (`093690b`)
- Merge pull request #79 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-82674ad986 (`61dc22f`)
- Merge pull request #78 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-db136f4ed7 (`2ffb7b6`)
- Merge pull request #77 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-643471cc51 (`fefc39d`)
- Merge pull request #76 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.2.0 (`eeb4399`)
- Merge pull request #75 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f670885eb1 (`13a189a`)
- Merge pull request #74 from vrouleau/dependabot/npm_and_yarn/multi-eccd33aced (`b7dbcc8`)
- Merge pull request #72 from vrouleau/dependabot/npm_and_yarn/fast-uri-3.1.9 (`baa28fe`)
- Merge pull request #71 from vrouleau/dependabot/npm_and_yarn/electron-45.0.0 (`e5fca34`)
- Merge pull request #69 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.8 (`e96da87`)
- Merge pull request #68 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-f3ca32b8bf (`560d673`)
- Merge pull request #67 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-f69bfc140c (`58494a8`)
- Merge pull request #66 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.6 (`e71a33c`)
- Merge pull request #65 from vrouleau/dependabot/npm_and_yarn/vite-8.3.5 (`5e22345`)
- Merge pull request #64 from vrouleau/dependabot/npm_and_yarn/electron-vite-6.0.0 (`6ebf063`)
- Merge pull request #63 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-dfef2c2a44 (`dc0da7f`)
- Merge pull request #62 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-63e61cad12 (`305ba99`)
- Merge pull request #61 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e41fde38d3 (`2dc3385`)
- Merge pull request #60 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.0 (`45c41ca`)
- Merge pull request #59 from vrouleau/dependabot/npm_and_yarn/source-map-js-1.2.2 (`d4274e0`)
- Merge pull request #58 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f925b6e979 (`89a335c`)
- Merge pull request #57 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.5 (`209a1d3`)
- Merge pull request #56 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-20697f1aee (`5f9502c`)
- Merge pull request #55 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-b58372f079 (`ad2ec94`)
- Merge pull request #54 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.4 (`20e8151`)
- Merge pull request #53 from vrouleau/dependabot/npm_and_yarn/brace-expansion-5.0.12 (`5dd4a2f`)
- Merge pull request #52 from vrouleau/dependabot/npm_and_yarn/http-cache-semantics-4.3.0 (`6441fac`)
- Merge pull request #51 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-1035e492f9 (`0c04072`)
- Merge pull request #50 from vrouleau/dependabot/pip/packages/team-app/backend/stripe-16.0.0 (`99e8fdf`)
- Merge pull request #49 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`6d03bfa`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`fec9055`)
- Merge pull request #48 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-1aff39d68a (`d9f4f2e`)
- Merge pull request #47 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-cd32d6a707 (`c34a229`)
- Merge pull request #46 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.3 (`05b32b4`)
- Merge pull request #41 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e078833e6c (`692d75b`)
- Merge pull request #45 from vrouleau/dependabot/npm_and_yarn/multi-211fa015e3 (`e5d6d1c`)
- Merge pull request #44 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-24f2af7d1e (`31c0371`)
- Merge pull request #43 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`e0746e8`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`0b535ee`)
- Merge pull request #42 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-12ebeab49c (`dae1799`)
- Merge pull request #40 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.0 (`78cbd62`)
- Merge pull request #39 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-eb7b71cd9e (`0ccfeea`)
- Merge pull request #38 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-8775e5c7c6 (`040b4ab`)
- Merge pull request #37 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-9964c267ee (`a44a4ce`)
- Merge pull request #36 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.54 (`e332435`)
- Merge pull request #35 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.0 (`63b7531`)
- Merge pull request #34 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f284f367d3 (`fe49a4c`)
- Merge pull request #33 from vrouleau/dependabot/pip/packages/team-app/tests/defusedxml-gte-0.7.1 (`364458f`)
- Merge pull request #32 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.167.1 (`64e87d0`)
- Merge pull request #31 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`efabda2`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`099dc1b`)
- Merge pull request #30 from vrouleau/dependabot/pip/packages/team-app/tests/requests-gte-2.34.2 (`f2348d1`)
- Merge pull request #29 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.52 (`21d3e62`)
- Merge pull request #28 from vrouleau/dependabot/github_actions/actions/setup-python-7 (`915e4bf`)
- Merge pull request #27 from vrouleau/dependabot/github_actions/actions/checkout-7 (`25a103f`)
- Merge pull request #26 from vrouleau/dependabot/github_actions/actions/setup-node-7 (`14d82cd`)
- Merge pull request #25 from vrouleau/claude/add-dependabot-config (`60ad89c`)
- Merge pull request #24 from vrouleau/claude/dependency-uplift-3pp (`f61e45e`)
- Merge pull request #22 from vrouleau/claude/serc-events-lenex-export-pgkldy (`1e7373f`)
- Exclude SERC events from team-app LENEX exports (`57680dc`)

## [0.5.3] - 2026-11-03

### ✨ Features

- default new team-app meets to combined age groups in heats (`e4b5835`)

### 🐛 Bug Fixes

- pin psycopg2 driver in Postgres DATABASE_URL for SQLAlchemy 2.1 (`94f94e9`)

### 🔧 Chores

- update hypothesis requirement (`cf4e2b1`)
- bump the pip-minor-patch group (`2ead5ef`)
- bump electron (`5fd31d6`)
- bump react-router (`ccec24d`)
- update pytest requirement in /packages/team-app/tests (`4103117`)
- bump the npm-minor-patch group across 1 directory with 2 updates (`502e872`)
- update hypothesis requirement (`391c331`)
- bump undici (`fab6b0a`)
- bump fast-uri from 3.1.7 to 3.1.9 (`0163f86`)
- bump electron from 44.8.0 to 45.0.0 (`f9b9fa3`)
- bump the frontend-minor-patch group (`51980f2`)
- bump the pip-minor-patch group (`3934215`)
- update sqlalchemy requirement (`c6986ff`)
- bump vite from 7.3.6 to 8.3.5 (`7b852dc`)
- bump electron-vite from 5.0.0 to 6.0.0 (`4410cba`)
- bump the npm-minor-patch group with 4 updates (`77347e8`)
- bump the frontend-minor-patch group (`f0c3103`)
- bump the pip-minor-patch group (`35b1669`)
- update hypothesis requirement (`885ee37`)
- update hypothesis requirement (`7c45b13`)
- bump source-map-js from 1.2.1 to 1.2.2 (`e84d726`)
- bump the npm-minor-patch group with 4 updates (`9a89b7b`)
- bump the pip-minor-patch group (`cdf3d09`)
- bump the frontend-minor-patch group (`3d2242b`)
- update sqlalchemy requirement (`df8ad9f`)
- bump brace-expansion from 1.1.18 to 5.0.12 (`d35d43e`)
- bump http-cache-semantics from 4.2.0 to 4.3.0 (`33d9372`)
- bump the npm-minor-patch group with 4 updates (`497e1b8`)
- bump stripe in /packages/team-app/backend (`08cacb7`)
- update sqlalchemy requirement (`8e855c5`)
- bump the pip-minor-patch group (`6605ab6`)
- bump the frontend-minor-patch group (`a90d0f7`)
- update hypothesis requirement (`d7381f3`)
- bump undici (`55f7ccd`)
- bump the npm-minor-patch group with 4 updates (`8f2e1cd`)
- update hypothesis requirement (`313a779`)
- bump the frontend-minor-patch group (`166d94b`)
- bump the pip-minor-patch group (`d80a7a5`)
- update sqlalchemy requirement (`21d4cac`)
- bump the npm-minor-patch group with 3 updates (`318533b`)
- bump the pip-minor-patch group (`358ee16`)
- bump the frontend-minor-patch group (`8634dc3`)
- update sqlalchemy requirement (`8665664`)
- update hypothesis requirement (`343a18b`)
- bump fast-check in the npm-minor-patch group (`3a1376b`)
- update hypothesis requirement (`5a8b804`)
- update defusedxml requirement (`6f5ef19`)
- update pytest requirement in /packages/team-app/tests (`0066862`)
- update requests requirement in /packages/team-app/tests (`0165e01`)
- update sqlalchemy requirement (`62c57c5`)
- uplift third-party dependencies across meet and team apps (`5749483`)

### 🏗️ CI

- bump actions/setup-python from 6 to 7 (`6a89cf4`)
- bump actions/checkout from 5 to 7 (`eee6d57`)
- bump actions/setup-node from 6 to 7 (`48b2362`)
- surface electron major updates in Dependabot (`ea20a3f`)
- add Dependabot config for automated dependency updates (`c055061`)

### Other

- Fix meet name desync: sync meets.name column on rename (`1219c9c`)
- Merge pull request #80 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.14 (`093690b`)
- Merge pull request #79 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-82674ad986 (`61dc22f`)
- Merge pull request #78 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-db136f4ed7 (`2ffb7b6`)
- Merge pull request #77 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-643471cc51 (`fefc39d`)
- Merge pull request #76 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.2.0 (`eeb4399`)
- Merge pull request #75 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f670885eb1 (`13a189a`)
- Merge pull request #74 from vrouleau/dependabot/npm_and_yarn/multi-eccd33aced (`b7dbcc8`)
- Merge pull request #72 from vrouleau/dependabot/npm_and_yarn/fast-uri-3.1.9 (`baa28fe`)
- Merge pull request #71 from vrouleau/dependabot/npm_and_yarn/electron-45.0.0 (`e5fca34`)
- Merge pull request #69 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.8 (`e96da87`)
- Merge pull request #68 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-f3ca32b8bf (`560d673`)
- Merge pull request #67 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-f69bfc140c (`58494a8`)
- Merge pull request #66 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.6 (`e71a33c`)
- Merge pull request #65 from vrouleau/dependabot/npm_and_yarn/vite-8.3.5 (`5e22345`)
- Merge pull request #64 from vrouleau/dependabot/npm_and_yarn/electron-vite-6.0.0 (`6ebf063`)
- Merge pull request #63 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-dfef2c2a44 (`dc0da7f`)
- Merge pull request #62 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-63e61cad12 (`305ba99`)
- Merge pull request #61 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e41fde38d3 (`2dc3385`)
- Merge pull request #60 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.170.0 (`45c41ca`)
- Merge pull request #59 from vrouleau/dependabot/npm_and_yarn/source-map-js-1.2.2 (`d4274e0`)
- Merge pull request #58 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f925b6e979 (`89a335c`)
- Merge pull request #57 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.5 (`209a1d3`)
- Merge pull request #56 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-20697f1aee (`5f9502c`)
- Merge pull request #55 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-b58372f079 (`ad2ec94`)
- Merge pull request #54 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.4 (`20e8151`)
- Merge pull request #53 from vrouleau/dependabot/npm_and_yarn/brace-expansion-5.0.12 (`5dd4a2f`)
- Merge pull request #52 from vrouleau/dependabot/npm_and_yarn/http-cache-semantics-4.3.0 (`6441fac`)
- Merge pull request #51 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-1035e492f9 (`0c04072`)
- Merge pull request #50 from vrouleau/dependabot/pip/packages/team-app/backend/stripe-16.0.0 (`99e8fdf`)
- Merge pull request #49 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`6d03bfa`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.2 (`fec9055`)
- Merge pull request #48 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-1aff39d68a (`d9f4f2e`)
- Merge pull request #47 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-cd32d6a707 (`c34a229`)
- Merge pull request #46 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.3 (`05b32b4`)
- Merge pull request #41 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-e078833e6c (`692d75b`)
- Merge pull request #45 from vrouleau/dependabot/npm_and_yarn/multi-211fa015e3 (`e5d6d1c`)
- Merge pull request #44 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-24f2af7d1e (`31c0371`)
- Merge pull request #43 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`e0746e8`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.1 (`0b535ee`)
- Merge pull request #42 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-12ebeab49c (`dae1799`)
- Merge pull request #40 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.1.0 (`78cbd62`)
- Merge pull request #39 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-eb7b71cd9e (`0ccfeea`)
- Merge pull request #38 from vrouleau/dependabot/pip/packages/team-app/backend/pip-minor-patch-8775e5c7c6 (`040b4ab`)
- Merge pull request #37 from vrouleau/dependabot/npm_and_yarn/packages/team-app/frontend/frontend-minor-patch-9964c267ee (`a44a4ce`)
- Merge pull request #36 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.54 (`e332435`)
- Merge pull request #35 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.168.0 (`63b7531`)
- Merge pull request #34 from vrouleau/dependabot/npm_and_yarn/npm-minor-patch-f284f367d3 (`fe49a4c`)
- Merge pull request #33 from vrouleau/dependabot/pip/packages/team-app/tests/defusedxml-gte-0.7.1 (`364458f`)
- Merge pull request #32 from vrouleau/dependabot/pip/packages/team-app/tests/hypothesis-gte-6.167.1 (`64e87d0`)
- Merge pull request #31 from vrouleau/dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`efabda2`)
- Merge branch 'main' into dependabot/pip/packages/team-app/tests/pytest-gte-9.1.1 (`099dc1b`)
- Merge pull request #30 from vrouleau/dependabot/pip/packages/team-app/tests/requests-gte-2.34.2 (`f2348d1`)
- Merge pull request #29 from vrouleau/dependabot/pip/packages/team-app/tests/sqlalchemy-gte-2.0.52 (`21d3e62`)
- Merge pull request #28 from vrouleau/dependabot/github_actions/actions/setup-python-7 (`915e4bf`)
- Merge pull request #27 from vrouleau/dependabot/github_actions/actions/checkout-7 (`25a103f`)
- Merge pull request #26 from vrouleau/dependabot/github_actions/actions/setup-node-7 (`14d82cd`)
- Merge pull request #25 from vrouleau/claude/add-dependabot-config (`60ad89c`)
- Merge pull request #24 from vrouleau/claude/dependency-uplift-3pp (`f61e45e`)
- Merge pull request #22 from vrouleau/claude/serc-events-lenex-export-pgkldy (`1e7373f`)
- Exclude SERC events from team-app LENEX exports (`57680dc`)

## [0.5.2] - 2026-08-17

### 🐛 Bug Fixes

- bundle age-group-rules.json in packaged builds (`182c397`)

### Other

- remove test files (`9e43c9e`)

## [0.5.1] - 2026-08-16

### Other

- Gender-split individual events in the synthetic entries generator, fix 10-and-under ageMin, drop SERC from the catalog (`f84b793`)
- Include short-distance individual/relay events in club point standings (`cbd8812`)
- Default new meets to combining age groups within a heat (`c5ae602`)
- Don't surface or retry a stale live-push queue when live push is disabled (`99fa22b`)
- Fix individual gender=ALL events hidden in entry page, LXF entrytime hour padding (`4f4bb29`)
- Merge pull request #21 from vrouleau/claude/pdf-report-filename (`5f43287`)
- Suggest the actual report name when saving a PDF/HTML report (`effcf7e`)
- Merge pull request #20 from vrouleau/claude/entries-script-age-groups-xo1gzg (`e40e062`)
- Restrict entries generator to per-event age-group eligibility (`93e7636`)
- Merge pull request #19 from vrouleau/claude/lenex-results-test-generators-cat7uz (`23a99a3`)
- Add LENEX entries and results test data generators (`d8a5a12`)
- Merge pull request #18 from vrouleau/claude/beach-position-sheets-layout-sgyphu (`0d9fbc2`)
- Simplify position sheets: fixed-size rows, capped at 16 per page (`78f4ae8`)
- Fix position sheet page fill: use absolute inches, not viewport units (`9a70d69`)
- Use 100vh instead of hardcoded inch margins for position sheet pages (`c6e403d`)
- Fix position sheet page overflow with flexbox row layout (`58cca20`)
- Redesign beach position sheets: numbered position list, one heat per page (`d0ab046`)

## [0.5.0] - 2026-08-14

### 📝 Documentation

- summarize timing console integration research (Quantum, OmniSport) (`4e828ce`)

### 🔧 Chores

- use -p team-app-test for the integration-test docker stack (`bf78216`)
- maxentries=0 skips heat distribution, creates one empty heat (`bcde79f`)

### Other

- Merge pull request #17 from vrouleau/claude/sex-gender-ui-simplification-sipglh (`64ea87b`)
- Move age groups between event pairs, not just within one prelim/final split (`1587d5c`)
- Merge pull request #16 from vrouleau/claude/sex-gender-ui-simplification-sipglh (`739ae7e`)
- Fix prelim age groups still counting for medals/scoring after Final split (`d7978ec`)
- Simplify gender labels, remove redundant tree text, translate seed method (`35b7114`)
- Fix real Splash crashes from cross-table/cross-system id collisions (`f33e2aa`)
- Merge Complément into Général: drop its 6 always-static fields (`9b8ba29`)
- Fix new events stuck at gender=X, restore Déplacer vers, drop dead panel rows (`dd29116`)
- Fix CI: widen integration test gender assertions to include ALL (`707ef39`)
- Add docs/AGE_GROUP_GENDER_MODEL.md: gender simplification design doc (`6cc8ea7`)
- Simplify event/age-group sex model, add LENEX ALL/MIXED support (`c80b448`)
- Write preveventid on meet-app's own LXF exports, not just team-app's (`e0f6944`)
- Fix convert-to-final losing the prelim's age groups (`21fcd81`)
- Fix /api/export/meet-lxf serving a stale cached file instead of the live meet (`24fd25a`)
- Set swimstyle.uniqueid on LXF import, matching real Splash's canonical-ID convention (`c5bd8ac`)
- Link prelim/final rounds via preveventid on LXF export and import (`a1e9d3e`)
- Convert-to-final: keep Final in prelim's session, revert prelim on delete (`e4d6297`)
- Fix AGEDATE never syncing on LXF import, or from flushMeet, into MEETVALUES (`da1d14a`)
- Add /api/meet/reset for in-place organizer meet flush, fix secret_links delete FK crash (`ac1237d`)
- Merge pull request #15 from vrouleau/claude/concurrent-meet-phase2-stage2 (`0917b52`)
- Phase 2 Stages 5-7: meet_id plumbing, meet-switcher, admin dashboard (`95e60b1`)
- Phase 2 Stages 2-4: meets[] in /auth, X-Meet-Id header plumbing (`07fea29`)
- Merge pull request #14 from vrouleau/claude/fix-sqlite-composite-pk-migration (`9ee4664`)
- Fix m0003 composite-PK migration crash-looping on SQLite (`1d0351d`)
- Merge pull request #13 from vrouleau/claude/concurrent-meet-phase-2-b7hx7g (`6bd8d65`)
- Fix swimevent/agegroup id collisions across concurrent meets (`2e61079`)
- Phase 2 Stage 1: stop wiping every open meet on meet creation/re-upload (`dd5d686`)
- Record Phase 2 decisions: dropdown switcher confirmed, wipe scope settled (`12bc5e2`)
- Ground Phase 2 plan in verified current code, sequence the implementation (`a24dfb2`)
- Merge pull request #12 from vrouleau/claude/reglement-quebec-audit-x0b7vb (`66c5319`)
- Rank Finale A ahead of Finale B in results/points, regardless of time (§4.4.2.1) (`4a69775`)
- Add SERC disqualification support (Règlements Québec §5.14.5 / Annexe 3) (`d55fc57`)
- Sync AGEDATE into age_base_date so the meet-config UI field actually works (`1a5afdc`)
- Merge pull request #11 from vrouleau/claude/age-group-branch-9blm7n (`d1f517c`)
- Anchor LENEX AGEDATE export to the meet's own local season year (`3ef0caa`)
- Fix age-group determination to match §1.1-1.3 season reference dates (`1db43a7`)
- Localize result-status labels (DNS/DNF/DSQ/EXH) to French (`3f2c408`)
- Implement hors concours (HC/EXH) result status (`aadb2cb`)
- HC design: resolve data-model question via real Splash .mdb inspection (`16e1cff`)
- Add design notes for hors concours (HC) feature, paused pending Splash research (`84fe6c5`)
- Include relay results in club "Classement aux points" standings (`b77e1bb`)
- Fix three data-integrity bugs found auditing a live beach meet (`d282538`)
- Exclude relay events from combined-event point standings (`e13e4ae`)
- Group club points-standings report by age bracket (`9bbfaea`)
- Merge branch 'main' of github.com:vrouleau/sauvetagesportif into main (`a7c8237`)
- Beach template: zero out maxentries fallback for Beach Flag and Sprint 90m (`a4418ab`)
- Merge pull request #8 from vrouleau/claude/beach-id-number-schema-p8c36d (`7619255`)
- Merge pull request #7 from vrouleau/claude/beach-event-heat-generation-0vaavx (`e46ff28`)
- Merge branch 'claude/concurrent-meets-phase1-data-model' into main (`e5292cf`)
- Hardcode beach number category codes by age bracket + sex (`762e023`)
- Update ILS reference and DSQ catalog spec for the beach codes fix (`b7de7e6`)
- Replace beach DSQ codes with the actual ILS rule book list (`a440c83`)
- Fix two Phase 1 regressions found via live/Postgres testing, add coverage (`f737e1b`)
- Add concurrent meets Phase 1: meetsid scoping for the Meet Manager schema (`777868f`)
- Merge pull request #6 from vrouleau/fix/reload-pool-template-historical-data-loss (`8488208`)
- Fix historical meet data loss on Reset Meet and repeated meet resets (`dc860ca`)
- Merge pull request #5 from vrouleau/claude/quantum-swiss-timing-api-fa8joa (`a04f218`)
- Merge pull request #4 from vrouleau/claude/concurrent-meet-registrations-3crz32 (`b1d944d`)
- Fold in independent live-page fix: scope to today's session (`5258870`)
- Simplify live-results design: stays a singleton, on purpose (`8e905cf`)
- Add live-results feed as a fourth singleton needing meetsid scoping (`5c77569`)
- Drop pool-exclusivity assumption from concurrent meets plan (`23adcfb`)
- Revise Phase 2 meet-switching design: persistent dropdown, not login-time picker (`2d69da5`)
- Add concurrent meets plan (Phase 1 data model, Phase 2 UI) (`9a81e3e`)

## [0.4.0] - 2026-08-04

### Other

- Remove docs/TODO_DB_ABSTRACTION.md — everything it tracked is done (`2dde1bc`)
- Clean up event context menu: add Open/15-18 category presets, remove dead duplicates, fix silent no-op (`f5ffa9c`)
- Implement DB abstraction layer refactor, fix a real PG placeholder bug (`94babef`)
- Remove docs/TODO.md (`2ddcc2f`)
- Match geologix.ini to real Splash format, retire two completed audit docs (`ba4606e`)
- Itemize club invoices per athlete instead of per event (`62faa76`)

## [0.3.53] - 2026-08-03

### Other

- Replace legacy Query.get() with Session.get() across team-app (`3776fd2`)
- Fix stale swimstyleid collision with SERC in team-app test fixture (`39c54b7`)
- Remove SMB import/export and dead point-scores code from team-app (`3ac675f`)
- Add JS test runner for SERC scoring, enforce score range server-side (`1fe049a`)
- Correct stale swimstyleid ranges and audit/prune docs/*_PLAN.md TODOs (`a8849d9`)
- Add TODO: investigate deprecating SMB import/export in team-app (`d9ae3eb`)
- Write BSGLOBAL points config in Splash's real schema, not an invented one (`1f5f843`)
- Stamp BSAPPLICATION in exported .smb so Splash accepts the file on reopen (`a3c600b`)
- Carry session lanemin/lanemax through the meet-app <-> team-app LXF pipeline (`7f267b1`)
- Fix SMB gbin string truncation using byte length instead of char count (`895fda8`)
- Implement athlete deletion in meet-app (was a silent no-op) (`da969bc`)
- Assign beach numbers to relay-only athletes (`4781a73`)
- Fix mixed-gender relay events encoded as 0 instead of 3 (#3) (`0125457`)

## [0.3.52] - 2026-08-02

### Other

- Add beach position entry sheets for pen-and-paper result capture (`f1d5dc3`)
- Show incomplete relay team count on organizer club list (`c7da94c`)
- Cascade beach positions when filling an empty cell with a taken number (`c0ab9cd`)
- Fix DSQ code dropdown opening off the bottom of the window (`7a49e18`)

## [0.3.51] - 2026-08-02

### Other

- Highlight incomplete relay teams and warn on the page header (`2b3f978`)
- Fix relay LXF export collapsing all teams of a style onto one event (`5a16d8b`)
- Fix beach heat row display ignoring per-event maxentries override (`4ee78d5`)
- Fix session lane save and session/event panel not refreshing on selection (`603d675`)
- Fix Splash .smb compatibility gaps and SQLite/Postgres portability bugs (`488ac55`)

## [0.3.50] - 2026-08-01

### Other

- Fix entries-by-event report: include relay teams, order by event number (`3d76bf9`)
- Fix flaky relay gender-balance test and CI missing backend deps (`a2ddc7f`)
- Untrack .claude/settings.json (local permission allowlist) (`8760442`)
- Fix shared-ui CI test failures (`9a84951`)
- Merge branch 'claude/python-engine-electron-meet-roir3i' into main (`7ae8003`)
- Consolidate duplicated business logic into shared-ui/src/logic (`4a8ec29`)
- Document plan to consolidate duplicated business logic into shared-ui (`f166244`)

## [0.3.49] - 2026-07-31

### Other

- Show club PIN to organizer on invite page (`36fe077`)

## [0.3.48] - 2026-07-31

### Other

- Fix intermittent unclickable text fields on Electron window focus (`50822e9`)
- Keep events context menu within viewport bounds (`0a048c2`)
- Add PostgreSQL backend-parity, concurrency, and Splash schema-contract tests (`e9bbb6a`)
- Fix prelim/final event numbering, scan disambiguation, and combined-events scoring (`214ac15`)
- Support relay teams in Finals qualification and reports (`87bf903`)

## [0.3.47] - 2026-07-30

### Other

- Require 2 native-category members for relay age-group anchor rule (`c28973e`)

## [0.3.46] - 2026-07-30

### Other

- Replace relay age-group majority rule with event-anchored composition rule (`9493aaf`)

## [0.3.45] - 2026-07-30

### Other

- Fix relay team event misattribution and age group display (`bef58a4`)

## [0.3.44] - 2026-07-30

### Other

- Fix CI: move best-times aggregation out of the FastAPI router module (`7969733`)

## [0.3.43] - 2026-07-30

### Other

- Fix Best Times tab returning empty despite uploaded historical results (`6425dd4`)
- Show beach live results as position, not formatted time (`c331ee3`)
- Add regression tests for the validated-heat results filter (`d1c45a2`)
- Restore Best Times as a tab on the merged results page (`44914aa`)
- Update coach guide docs for the renamed results link (`4425aae`)
- Remove dead best-times public API endpoints (`7ad15d3`)
- Fix Best Times footer link label and stale /best-times route (`7f2a270`)
- Add per-result validation status indicator to live results page (`a05e305`)
- Only include validated heat results in results reports and results export (`88c5fee`)
- Assign beach number immediately when registering an athlete (`a08c791`)

## [0.3.42] - 2026-07-29

### Other

- Add relay support to heat generation, display, timing, and late entry (`36980d4`)

## [0.3.41] - 2026-07-29

### 🏗️ CI

- upgrade GitHub Actions to Node 24 runtime majors (`e9d252d`)

## [0.3.40] - 2026-07-29

### Other

- Hide Pool column in meet page for beach meets (`c993e36`)
- Fix Men/Women vs Boys/Girls label to use 19+ threshold, not maxAge<=14 (`ff4f6de`)
- Normalize line endings to LF repo-wide via .gitattributes (`1336b37`)
- Make age group range labels bilingual and fix open-lower-bound display (`eeadfdb`)

## [0.3.39] - 2026-07-28

### Other

- Document meet_type semantics and the Vite symlink gotcha (`2de1ede`)
- Filter /swim-styles to the current meet's type (`85894b4`)
- Fix duplicate React instances in team-app frontend build (`12739f0`)
- Fix event fields silently dropped between write and read paths (`f617d9c`)
- Uplift team-app/frontend to react-markdown 10.1.0 (`c2b4c14`)
- Uplift team-app/frontend to Vite 7 + @vitejs/plugin-react 5 (`cbacfcc`)
- Uplift meet-app to better-sqlite3 13.0.1 (`0dcb820`)
- Uplift meet-app to Electron 43.2.0 (`9b38d4f`)
- Uplift team-app/frontend to react-router 8.3.0 (`f216062`)
- Fix @types/react version mismatch in team-app/frontend (`c25c727`)
- Fix missing Electron binary on fresh install (`99ae850`)
- Uplift meet-app to Tailwind CSS v4 (`001660a`)
- Merge remote-tracking branch 'origin/agents/uplift-ts7' (`bed3b10`)
- Merge pull request #2 from vrouleau/agents/uplift-ts7 (`7cfbfb4`)
- Uplift meet-app and shared-ui to React 19.2 (`a30cf19`)
- Uplift TypeScript to 7.0.2 and patch transitive vulnerabilities (`da50803`)
- Merge pull request #1 from vrouleau/agents/prevent-version-in-app-name (`d4b370f`)
- Fix Windows installed app name by removing version from NSIS uninstall display name (`e3d8ff3`)

# Changelog

## [0.3.38] - 2026-07-18

### Other

- Add new-swimstyle confirmation on LXF import; fix historical-data-wipe and entries-mismatch bugs (`f6b3f42`)
- Fix /api/admin/new-meet wiping archived historical meets (`cfb29a5`)

## [0.3.37] - 2026-07-13

### Other

- Fix wrong age category shown/stuck for athletes in multi-bracket events (`78b8d21`)
- Add dedicated identifier column to beach heat display, sorted by identifier (`5474255`)
- Restrict registrations-lxf roster fill to already-participating clubs (`e4f8259`)
- Include unregistered club athletes in registrations-lxf export (`37d3a0c`)
- Add move-age-group-to-event feature, fix team-app registration matching (`26e40c4`)
- Fix Add Athlete silently doing nothing in meet-app (`f7869cd`)

## [0.3.36] - 2026-07-11

### Other

- Allow reassigning an athlete's club without delete/recreate (`98ad9b5`)
- Fix combined-results grouping and add per-event results list report (`4f81e6b`)
- Fix pause/break round-tripping in LXF+SMB and stale SQLite backups (`7529b09`)

# Changelog

## [0.3.35] - 2026-07-10

### 🔧 Chores

- remove invalid files (`482610c`)

### Other

- Fix pause/event mixups and decouple swimstyle catalog from meet templates (`fa2e875`)

# Changelog

## [0.3.34] - 2026-07-09

### Other

- Fix event ordering and name-persistence bugs across meet-app/team-app (`a0ab4e0`)

## [0.3.33] - 2026-07-03

### Other

- Fix meet-app: wipe clubs/athletes on new meet/import, sync MEET_TYPE to UI after LXF import (`7816c96`)

# Changelog

## [0.3.32] - 2026-06-19

### Other

- Fix SQLite backup/restore: use backup API for live DB replacement (`1bd75e7`)

## [0.3.31] - 2026-06-19

### Other

- Fix historical import: use actual gender from LXF instead of hardcoded male (`991f63e`)
- Remove redundant category subtitle from Resultat Combine report (`b44c5b8`)

## [0.3.30] - 2026-06-19

### 🐛 Bug Fixes

- resolve all TS2305, TS2307, TS2339, TS2353 compilation errors (`e6aac9e`)
- combined results & point standings reports not generating (`d720287`)

### 🔧 Chores

- upgrade Vite 5 → 7 + electron-vite 5 + plugin-react 5.2 (`ab4de6f`)
- upgrade Electron 33 → 42 + electron-toolkit packages (`48bcdab`)
- bump safe dependencies (`5b90794`)
- migrate to TypeScript 6.0 (`59222a5`)

## [0.3.29] - 2026-06-19

### 🐛 Bug Fixes

- remove distance prefix from event names in beach meets (`89a763b`)
- use swimstyle.distance for heat capacity in HeatsPage (`099bd28`)

### 📝 Documentation

- add beach number feature to README and CLAUDE.md (`b03e88e`)

## [0.3.28] - 2026-06-19

### ✨ Features

- add select-all checkbox to individual events header (`26c0c96`)
- add 'Liste des inscriptions par épreuves' and 'Classement au points' reports (`e66771f`)
- expand beach athlete number from 3 to 4 characters (L-DDD) (`8bb0f12`)

### 🐛 Bug Fixes

- beach numbers use category-based hundreds (100=cat1, 200=cat2, etc.) (`b3da198`)

### 🔧 Chores

- fix all TS6133/TS6196 unused variable and import errors (`852f112`)

## [0.3.27] - 2026-06-18

### 🐛 Bug Fixes

- session properties panel section collapse arrows now work correctly (`9505e90`)
- move Field component to module level to prevent focus loss on keystroke (`0743140`)

## [0.3.26] - 2026-06-18

### 🐛 Bug Fixes

- remove stray BOM character from test_integration.py (`22650d5`)

### ⚡ Performance

- bulk athletes endpoint + client cache to fix slow page nav (`29053f2`)

### 🔧 Chores

- remove dead code and consolidate best_times module (`aef61b6`)

### Other

- Add AGPL-3.0 license and source file headers (`d418a69`)

## [0.3.25] - 2026-06-17

### ✨ Features

- searchable DSQ dropdown, draggable splitters, remove splits panel (`3373ebe`)
- require YAML input and add ALL option to DSQ items (`670964c`)

### 🐛 Bug Fixes

- auto-assign beach numbers when generating heats (`86a9041`)

### Other

- Add generate_dsq_xml.py script for Splash DSQ import (`ad94e53`)

## [0.3.24] - 2026-06-17

### 🐛 Bug Fixes

- auto-backup loop not running + isolate dev appdata (`4ccfc9a`)

## [0.3.23] - 2026-06-17

### 🐛 Bug Fixes

- clear existing meet before LXF import (`ec1c8bd`)
- add missing extraResources and remove obsolete meet.lxf (`b0c6859`)

## [0.3.22] - 2026-06-16

### ✨ Features

- duplicate event with age groups on Add Event when event selected (`1913080`)
- wire up dsqitem seeding, language-aware names, options filtering, and remove dummy panel (`906f76f`)
- add beach athlete number generation and display (`6520363`)

### 🐛 Bug Fixes

- duplicateEvent INSERT placeholder count (28→29) (`541789f`)
- clear MEETVALUES DEADLINE on meet re-import (`bd82e62`)

## [0.3.21] - 2026-06-15

### 🐛 Bug Fixes

- detect meet_type on LXF/SMB upload, check both key names (`de58409`)

## [0.3.20] - 2026-06-15

### ✨ Features

- generate SMB export from live database in team-app (`491b0e5`)

### 🐛 Bug Fixes

- show 'plage/beach' instead of '?' for BEACH meet type (`aed9ebd`)
- ensure shell scripts use LF line endings (`512b760`)

## [0.3.19] - 2026-06-15

### ✨ Features

- add --wipe flag to podman_restartmeet.sh to delete appdata volume (`712d9da`)
- show age groups next to relay event name in relay page (`b04953a`)
- auto-detect MEET_TYPE (pool/beach) from swim style IDs on LXF import (`8e332fd`)

### 🐛 Bug Fixes

- infer relay agegroupid from event when ENTRY lacks it (`e3e479f`)
- report relay import errors instead of silently ignoring (`dab249e`)
- relay import test must write a ZIP (.lxf), not plain XML (`24ce209`)
- relay LXF export — add team name, positions inside ENTRY, relay-only athletes (`88ba939`)
- always emit ENTRY with eventid for relay teams in LXF export (`4fa8b32`)
- refresh title bar meet name after template/SMB upload (`b1e748d`)
- sync meet name into MEETVALUES on LXF upload and new meet creation (`d7bee77`)
- refresh meet name in tree and detail panel after import/new meet (`cf60384`)

### 📝 Documentation

- update CLAUDE.md with toolbar buttons, meet type auto-detection, relay age groups (`e664767`)

### ♻️ Refactoring

- individual bsglobal keys are canonical source for meet identity (`2765acd`)

### 🔧 Chores

- remove duplicate restart_meet.sh (superseded by podman_restartmeet.sh) (`cad3d4f`)

### ✅ Tests

- add relay import tests for meet-app LENEX importer (`37eb6ba`)

## [0.3.18] - 2026-06-15

### ✨ Features

- add Add Athlete and Delete buttons to individual entries toolbar (`d8a4cf8`)
- lastest beach template (`afc2c24`)

### 🐛 Bug Fixes

- update beach template (`b4fa074`)

## [0.3.17] - 2026-06-12

### ✨ Features

- self-invite shows all clubs, saves email if none configured, add Get Help link to login (`f8d3001`)

## [0.3.16] - 2026-06-11

### ✨ Features

- add fr/en i18n support to SERC pages (`3c21042`)

### 🐛 Bug Fixes

- auto-save config when navigating away from setup page (`934df27`)
- translate overall category labels and fix French apostrophe syntax (`5253590`)

### 📝 Documentation

- update all guides to match current app structure (`dfcd2d8`)
- Oracle Cloud deployment guide (Podman + systemd + Cloudflare) (`2cacb53`)

### 🔧 Chores

- remove config/historic from source control (`5ea599c`)

## [0.3.15] - 2026-06-08

### 🐛 Bug Fixes

- organizer and coach role access for individual/relay entry pages (`42f3c1a`)

### Other

- Add meet history files and oracle cloud podman restart script (`de9a7d1`)

# Changelog

## [0.3.14] - 2026-06-07

### ✨ Features

- HANDICAP exception codes, normalize_lxf tool, WSL2 mirrored networking (`a060d6b`)

### 🐛 Bug Fixes

- remove TestDataManagement integration tests for deleted endpoints (`613ddf3`)

# Changelog

## [0.3.12] - 2026-06-05

### ✨ Features

- SERC integration — scoring, judge tablet form, bilingual print sheets, 12 integration tests (`30f4efa`)
- fees UI — meet-level fees section + per-event fee field (`b71dbcf`)
- convert TIM to Prelim+Final pair, colored phase dots (`a38b66b`)
- event/session/agegroup CRUD in team-app + swimstyle dropdown fix (`0b44fd6`)
- historical meet import with full results storage (`f6dce75`)

### 🐛 Bug Fixes

- fees stored in MEETVALUES (Splash-compatible), invoice reads from MEETVALUES (`229b9c7`)
- hide 'Max participants / vague' field for pool events (beach-only) (`cc96530`)
- remove redundant distance prefix from event names in UI (`7aef8ce`)

### 📝 Documentation

- update CLAUDE.md and team-app CLAUDE.md with SERC documentation (`d22b81e`)

### 🔧 Chores

- remove serc_claude prototype (no longer needed) (`ccaa170`)

# Changelog

## [0.3.10] - 2026-06-04

# Changelog

## [0.3.8] - 2026-06-01

### ✨ Features

- move Create Pool/Beach Meet to shared EventsPage toolbar (`3736ed8`)
- live results — meet-app → team-app real-time push (`247717d`)
- DSQ catalog + LXF/SMB/PG fixes (`3615e65`)
- add SERC prototype (`c733274`)

### 🐛 Bug Fixes

- stale club PINs in TestLiveNotifications + SMB email upsert (`907637a`)
- deprecation + SQLite compat in models_live and seed (`3716e89`)
- closeLocalDb require + LXF idempotent test + TODO testing notes (`d3dfe95`)
- integer time input < 100 interpreted as seconds (35 → 35.00, not 0.35) (`7866fff`)
- use inClause() helper for all IN queries (PG can't infer param types in IN) (`9e32a39`)
- cast agemin/agemax to TEXT in SQL concatenation (PG strict typing) (`acb28f4`)

# Changelog

## [0.3.7] - 2026-05-27

### ✨ Features

- PostgreSQL direct connect — shared DB with Splash Meet Manager + auto-refresh (`97b811e`)

## [0.3.6] - 2026-05-27

### 🏗️ CI

- auto-generate release notes on GitHub Releases page (`e5fe266`)

## [0.3.5] - 2026-05-27

### ✨ Features

- auto-generate CHANGELOG.md on npm run release (`dc435cd`)
- PG backup/restore with auto-backup scheduler + docs refresh (`8b01ae3`)
- unify closure date with MEETVALUES DEADLINE + read-only in Organizer (`8625da0`)
- session date input field + team-app updateSession endpoint (`3ca21f8`)
- historical meets, LXF round-trip, remove dual-schema (`0963329`)

### 🐛 Bug Fixes

- install sqlalchemy + hypothesis for unit tests (`e8b0ee8`)
- meet name single source of truth (MEETVALUES) + i18n title bars (`a01cdf6`)

### 🔧 Chores

- remove .kiro from source control (`7bb25e7`)

