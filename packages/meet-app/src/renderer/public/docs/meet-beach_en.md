# SauvetageMeet — Beach Competition Workflow

## Overview

SauvetageMeet handles **beach (ranked)** lifesaving events where athletes are ranked by position (1st, 2nd, 3rd…) rather than timed. This guide covers the differences from pool mode and the complete beach competition workflow.

---

## Key Differences from Pool Mode

| Aspect | Pool | Beach |
|--------|------|-------|
| Results | Time in M:SS.CC | Position (1st, 2nd, 3rd…) |
| Lanes | Center-out assignment | No lanes (sequential numbering) |
| Heats | Depends on lane count | **One heat per event** (prelims are run on the beach) |
| Places | Session lane count | Event max entries (`maxentries`, default 16) = positions 1 to N |
| Prelims | In the app | **On the beach** — only the final is entered |
| Scanner/OCR tabs | Visible | **Hidden** |
| Best times | Displayed | Not applicable |

---

## Getting Started

### Create a Beach Meet

1. File menu → **Nouveau meet plage**
2. Confirm the creation dialog — this loads the beach template with beach-specific events (IDs 601-605)
3. The title bar shows a **🏖 PLAGE** badge to indicate beach mode

![New beach meet](assets/meet-pool-new-meet.png)

> **Warning**: Creating a new meet deletes all existing data. This is irreversible.

---

### Import Entries

1. File menu → **Importer un fichier LENEX…**
2. Select the entries `.lxf` file
3. Athletes and clubs are imported
4. No entry times are imported (beach events don't use times)

![Import entries](assets/meet-pool-import-summary.png)

---

## Events Tab — Beach Event Structure

The events tab works the same as pool mode, but beach events have different characteristics:

- Events use beach-specific swim styles (IDs 601-605)
- No distance in meters — events are activity-based (e.g., "Sprint plage", "Sauvetage planche")
- Max entries per heat is defined per event (`swimevent.maxentries`)

![Beach events](assets/meet-beach-events.png)

---

## Individual Entries & Relay Entries Tabs

Registration for beach events is simplified:

- **Individual Entries** tab — **checkbox only** — no entry time needed
- No best times displayed (not applicable for ranked events)
- **Relay Entries** tab — relay assignment works the same as pool mode

![Beach registration](assets/meet-beach-inscription.png)

---

## Heats Tab — One Heat per Event

Beach prelims are run on the beach, with no involvement of the app: only the **final results** are entered.

### Generate Heats

1. Navigate to the **Séries** tab
2. Click **Générer séries**
3. Every beach event gets **one heat** holding all its entries (A and B finals are positions 1-8 and 9-16):
   - The number of places is the event's **max entries** (default 16)
   - If more athletes are entered than there are places, the heat holds them all: the extra rows are shown in **amber** (see *Presence*)
   - No lane assignment (sequential numbering as placeholders)

![Generate beach heats](assets/meet-beach-generate-heats.png)

---

### Presence (marshalling)

Print the **Marshalling Check-in** sheet (Reports tab): one page per event, a tick box per entry. Athletes tick themselves in when they arrive.

On the Heats tab the heat header shows **N / M places** (N = entries in the heat still in the running, M = number of places). While N is above M, this counter and the extra rows are shown in **amber**.

- Athlete did not marshal → right-click → **Retirer de la série** (stays registered, but is out of the heat)
- Athlete marshalled but did not show → status **DNS**
- Athlete missing or to be put back → right-click an empty row → **Ajouter** (search by name, club or **beach number**)
- Putting a DNS back in the running while the heat is full is **refused**
- A heat cannot be validated while N is above M

---

### View Heats

The heat view for beach events shows:
- Participant list (numbered sequentially, not by lane)
- Athlete names and clubs
- No entry times column

---

### Enter Positions

Position entry has a specialized UX:

1. Select an event and heat
2. Click on an athlete's position cell
3. The cell **pre-fills with the next available position** (text selected for override)
4. Type the position number (1, 2, 3…) or accept the pre-filled value
5. Press **Enter** to confirm

![Position entry](assets/meet-beach-position-entry.png)

#### Special Behaviors

- **Duplicate position** → the two athletes' positions are **swapped** automatically
- **Gap prevention** → you cannot enter a position greater than the total number of athletes who already have positions
- **Place limit** → you cannot enter a position greater than the event's max entries
- **Rank column** is hidden (position IS the result)

---

## Finals

Beach prelims are handled on the beach: the app qualifies nobody. Enter the final positions directly (1 to N, see *Enter Positions*). Beach events are not converted to prelim + final in the app.

---

## What's Hidden in Beach Mode

The following features are **not available** in beach mode:

- ❌ **Scanner tab** — no timing sheets to scan
- ❌ **Traitement (Processing) tab** — no OCR needed
- ❌ **Timing sheet printing** — no chronometers
- ❌ **Best times display** — positions are not comparable across meets
- ❌ **Entry time fields** — no times to enter
- ❌ **Quantum integration** — no electronic timing

---

## Reports Tab

The reports tab works the same but shows:
- Results by position (1st, 2nd, 3rd…) instead of times
- Combined event standings (points based on position)
- Club rankings

Beach-only reports:
- **Position Sheets** — one sheet per event, positions 1 to N (entries + 4 rows for late arrivals, never more than max entries) with a box to write the beach number
- **Marshalling Check-in** — one page per event, a tick box per entry (see *Presence*)
- **Beach Numbers** — list of beach numbers

![Beach reports](assets/meet-pool-reports.png)

---

## Save and Backup

Same as pool mode:
- File menu → **Sauvegarder le meet (.smb)…** for full backup
- File menu → **Synchronisation ↑** for remote database sync

---

## Quick Reference

| Action | How |
|--------|-----|
| Create new beach meet | File → Nouveau meet plage |
| Import entries | File → Importer un fichier LENEX |
| Generate heats (random) | Séries tab → Générer séries |
| Enter positions | Séries tab → Click position cell → Type number |
| Swap positions | Enter a duplicate position number |
| Generate finals | Finales tab → Générer finales |
| Save meet | File → Sauvegarder le meet (.smb) |
| Identify beach mode | Look for 🏖 PLAGE badge in tab bar |
