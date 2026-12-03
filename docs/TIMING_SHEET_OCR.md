# Timing Sheet OCR Scanning

Replaces manual time entry from handwritten timing sheets with a camera-based workflow.

## How it works
1. **Print** timing sheets from HeatsPage — portrait, 3 strips/page, full-width Code128 barcode per lane
2. **Scan** sheets in batch (Scanner tab) — camera reads barcode, captures image, hands-free
3. **Process** (Traitement tab) — Gemini 2.5 Flash Lite reads handwritten times (~1.4s/scan), operator validates
4. **Accept** → writes `backuptime1`, `backuptime2`, averaged `swimtime` to `swimresult`

## Gemini API key management
- Two keys: free tier (15 req/min, 1500/day) + paid tier (fallback on rate limit)
- Keys stored in `bsglobal` as `GEMINI_KEY_FREE` / `GEMINI_KEY_PAID`
- Admin sets keys in team-app (Admin page → "Clés API Gemini")
- Keys travel to meet-app via `.lxf` export (embedded as `.keys` dotfile)
- Auto-fallback: free → paid on 429 → back to free after 60s
- Background processing runs in main process (works on any page)
- Toggle ON/OFF in Traitement page header

## Sheet format
- Barcode: `E{eventNumber}-H{heatNumber}-L{lane}` (Code128, full-width SVG)
- Two time rows: "Chrono 1" / "Chrono 2" (5 digit boxes each: M:SS.HH)
- Athlete name + club code for timer reference

## Timing scan storage
Separate SQLite file (`%APPDATA%/@meetmgr/meet-app/timing_scans.sqlite`) stores scanned images and processing state. Cleared via "Vider les scans" button or `npm run clean`.

## Dependencies (timing/OCR)

Barcode scanning uses `@ericblade/quagga2` (a regular meet-app dependency, installed by the root `npm install` — no separate install step). Handwritten-time recognition is done server-side by the Gemini vision API (see above), not a bundled OCR engine.
