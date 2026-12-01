# Tiling: one stock longer than the travel, cut in shifted setups

Status: accepted (2026-12-01, TQ1–TQ6 recommendations taken, TG #542; proposal task 1.7, written 2026-11-30 after the developer asked "finish the tiling from split parts"; Q67's model taken with its recommendation 2026-11-23; the user's idea "Islands for marks in the overlap" (TG #246) folded in; hardening [DF184](../plans/hardening.md) (the developer's Mirror S04 box: each 310 × 219 layer, turned 90°, needs one stock push along Y on the 3020's 300 × 200 travel); T1–T5 built provisionally on a branch 2026-11-30 with the recommended options ([Slices](#slices), [What is left](#what-is-left)); [TQ1–TQ6](#questions-for-the-user) answered "TQ ok" 2026-12-01) · Proposal: [plans/proposal-multi-setup-alignment.md § 4](../plans/proposal-multi-setup-alignment.md#4-phase-3--tiling) (T1–T5, exit X3) · Research: [research § A](../research/2026-11-23-multi-setup-alignment.md#a-repositioning-tiling-a-stock-larger-than-the-working-area) · Base: [alignment.md](alignment.md) (points, aids, the Run pointer step, the free work zero), [plan-v0.2.md § Setups](plan-v0.2.md#setups-from-face-directions), [workholding.md](workholding.md), [split-parts.md](split-parts.md) (the other way to cut a part larger than the machine) · Terms: [glossary.md](../glossary.md)

**In one paragraph.** A setup whose stock is longer than the machine travel along X or Y is **tiled**: "Tile this setup" turns it into N **tile setups** of the same direction. Each tile sees a **window** of the stock (the travel less a safety margin), the stock is **pushed** by one **step** (window − overlap) between tiles, and neighbouring windows share an **overlap** (default 50 mm). Every operation of the setup is in every tile, and each tile's toolpath is **clipped** to the region the tile **owns**: the tiles' **ownership boundaries** lie in the middle of each overlap, clearing runs a **seam** (0.5 mm) past it so no ridge is left, profiles run a short **lead** past it and ramp in there, holes belong to the tile holding their centre. Tile N cuts two **witness marks** (or registration holes) in the half of the overlap the next tile owns, material tile N never clears (an **island**, TG #246) and that tile N+1 clears after aligning, erasing the marks. In Run each tile is a setup change: "Push the stock 240 mm to the left", zero on Witness mark 1 with the V-bit, then phase 1's pointer step over the marks. Tiles are ordinary setups, so export, the travel check, workholding, alignment and Run work on them unchanged.

## Decisions

All proposed with a recommendation and built provisionally ([TQ1–TQ6](#questions-for-the-user) ask the ones the developer may want otherwise).

| Id   | Decision                                                                                                                                                                                                                                                                                                                                                                            | Section                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| TL-A | **One axis first** (the proposal's open question): a tiled setup is pushed along one setup axis, X or Y; a stock longer than the travel in both is a finding (`plan.tiling`, rule `bothAxes`) that suggests splitting it ([split-parts.md](split-parts.md)) or turning the setup 90°. 2D grids later, after the user's seam check (exit X3)                                         | [Model](#model), TQ1                           |
| TL-B | **Tiles are real setups** of the same direction and rotation, consecutive in machining order, tied by `tile: { group, index, count, … }`; export, Run, alignment points, workholding and the travel checks see them as setups and need no tile mode                                                                                                                                 | [Model](#model)                                |
| TL-C | **Every tile holds every operation of the tiled setup**: tile 1's are the originals, the others hold **tile copies** (`tileOf` = the original's id) that **follow** it: an edit of an operation in any tile (tool, feeds, strategy, order, removal) applies to it in every tile in the same command (document hook `plan.tilesFollow`); aids are each tile's own                    | [Tile copies](#tile-copies-follow-tile-1), TQ2 |
| TL-D | **Uniform push:** window = travel − 2 × margin, step = window − overlap, the windows cover the part's cut extent (not the whole stock), tile k's starting k × step after the first; the last window may reach past the stock's far end. Count = the fewest tiles that cover the stock. Defaults: overlap 50 mm, margin 5 mm, seam 0.5 mm                                            | [Layout](#layout), TQ6                         |
| TL-E | **Ownership boundary in the middle of each overlap**; a region of the stock belongs to the tile on its side; the stock's ends belong to the first and last tile                                                                                                                                                                                                                     | [Ownership](#ownership-and-clipping), TQ3      |
| TL-F | **Split by clipping the toolpath**, not the geometry: each operation is generated once for the whole stock (as today) and clipped to the tile's region in the worker; kinds: **clear** (facings, pockets: owned + seam), **path** (profiles, Lines, edge chamfers: owned + lead, ramp in the lead), **point** (drillings, hole chamfers, circle bores: the tile holding the centre) | [Clipping](#ownership-and-clipping)            |
| TL-G | **Re-entry by ramp and retrace** along the clipped path, never a plunge at the boundary: the tool comes down to one level above, ramps along the path, runs back at depth, then continues. Profiles do it inside the lead (in the overlap, re-cut by the owner)                                                                                                                     | [Re-entry](#re-entry-ramp-and-retrace)         |
| TL-H | **Overlap aids by default:** two V-bit spot witness marks per overlap, far apart across the stock, cut last by tile N and referenced by tile N+1 (its alignment points, its work zero on mark 1). `aids: 'holes'` cuts registration holes instead (pointer targets; dowels need a second spoilboard hole, not built)                                                                | [Overlap aids](#overlap-aids-t4), TQ4          |
| TL-I | **Islands for marks (TG #246) come from ownership:** marks sit in the half of the overlap the next tile owns, which tile N never clears (its clearing stops at boundary + seam). Placement: in the waste beside the part first; else, with `islands` on (default), on the part where tile N+1 clears it (a facing, or a pocket deeper than the mark); else a warning `markOnPart`   | [Islands](#islands-for-marks-tg-246), TQ4      |
| TL-J | **Zero of a pushed tile on its Witness mark 1** (`zero: { point }`, phase 1's zero on a point): the operator pushes, jogs the V-bit over the mark, sets X/Y zero there, then checks mark 2. Tile 1 keeps the corner zero                                                                                                                                                            | [Run](#run-t5), TQ5                            |
| TL-K | **Workholding per tile:** each tile has its own list and check; tiling copies tile 1's items unchanged (same place on the stock: screws through the waste keep their holes, the spoilboard stays); the operator re-clamps after the push and edits that tile's items (placeholders until the bed's hole pattern is known, DF184)                                                    | [Workholding](#workholding-per-tile)           |
| TL-L | **Travel check per tile:** the stock fit (`plan.machine` `travel`) uses the window on the tiled axis; each tile's program is checked like any setup's (export's span and soft-limit checks, Run's pre-flight)                                                                                                                                                                       | [Travel check](#travel-check-per-tile)         |
| TL-M | **Agent API: no new tool:** `plan.setup.update { tiling }` tiles, re-tiles (`tiling` again) and removes it (`tiling: null`); `plan.get` and the setup rows carry `tile`                                                                                                                                                                                                             | [Agent API](#agent-api)                        |
| TL-N | **Rebuild keeps the tiles:** new design operations of the tiled direction go into tile 1 and follow into every tile; a tile group whose tile 1 is gone is dissolved (its copies become plain operations)                                                                                                                                                                            | [Tile copies](#tile-copies-follow-tile-1)      |
| TL-P | **Flipped and tiled:** a flip between two tiled groups (bottom tiles, then top tiles: DF184) is phase 1's flip, unchanged: the flip aids are cut by a tile of the first group and are alignment points of the first tile of the second; a point outside the window of the tile that references it is a warning `pointOutsideWindow`                                                 | [Flipped and tiled](#flipped-and-tiled-df184)  |
| TL-O | **Tabs never on a boundary:** a warning `tabOnBoundary` when a profile's tab lies within the lead plus the tool radius of an ownership boundary (move the tab or the overlap); not moved automatically                                                                                                                                                                              | [Profiles and tabs](#profiles-holes-and-tabs)  |

## Model

A tiled setup's tiles each carry the same `tile` record except `index` (stored in mm, like `zero` and aids):

| Field     | Meaning                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `group`   | The id of tile 1's setup when it was tiled: the group's key                                                                                    |
| `index`   | 0-based (the UI says "Tile 1 of 2")                                                                                                            |
| `count`   | Number of tiles, 2–20                                                                                                                          |
| `axis`    | `x` or `y`: the setup-frame axis (= the machine axis) the stock is pushed along; default the axis on which the stock is longer than the travel |
| `window`  | Reach per tile along the axis (mm): the machine travel on that axis less 2 × `margin`, frozen when tiled                                       |
| `start`   | Where tile 1's window starts on the axis (setup frame, mm): the cut extent's start                                                             |
| `overlap` | Shared length of neighbouring windows (default 50 mm; 10 mm to window / 2)                                                                     |
| `margin`  | Safety margin per side of the window (default 5 mm, 0–100): tool radius, overshoot and slack beyond the window                                 |
| `seam`    | How far clearing runs past a boundary (default 0.5 mm, 0–5)                                                                                    |
| `aids`    | `marks` (default) or `holes`                                                                                                                   |
| `islands` | Marks may sit on the part where the next tile clears it (default true; TG #246)                                                                |

A plan operation in tile 2..N carries `tileOf`: the id of the operation in tile 1 it copies. All coordinates stay in the **setup frame**, which is fixed to the stock ([alignment.md § Frames](alignment.md#frames)) and identical for every tile of a group; the push is not a transform of the program, it is the next tile's **work zero** (on a mark that moved with the stock).

### Layout

`window = travel − 2 × margin`, `step = window − overlap`. The tiles cover the **cut extent** `[e0, e1]` on the axis, not the whole stock: the part's outline (its closed through outside profiles; without one, the stock) grown by 5 mm for the cutter, clamped to the stock. Tile k's window is `[start + k × step, start + k × step + window]` with `start = e0`; `count` = the smallest n with `(n − 1) × step + window ≥ e1 − e0`. Boundary between tiles k and k+1: `b_k = start + (k + 1) × step + overlap / 2`. Each tile also **reaches** only its window plus the margin: whatever lies beyond (a facing over waste at the stock's ends) is not cut, info `unreached` per tiled setup ("Top: nothing is cut along Y beyond 345 mm: waste beyond the tiles' reach"); a part that reaches past the tiles (edited after tiling) is a warning `unreached` ("update the tiling"), see [Findings](#findings). Refused (`plan.tiling`): no machine (`noMachine`), the extent fits one window (`fits`), more than 20 tiles (`tooMany`), an overlap outside 10 mm … window / 2 (`range`).

Examples: a 500 mm stock on a 300 mm X travel: window 290, step 240, 2 tiles. The proposal's 1200 × 300 sign on 800 mm: window 790, step 740, 2 tiles. The exit (DF184): the Mirror S04 layer, stock 288 × 400 turned 90°, the 310 mm part along Y on the 3020's 200 mm Y travel: extent ≈ 320 mm, window 190, step 140, **2 tiles** (one push of 140 mm); the stock's 40 mm ends beyond the reach are waste (`unreached`).

## Ownership and clipping

Tile k **owns** `[b_(k−1), b_k]` along the axis (−∞ for the first, +∞ for the last), and never cuts past its reach (window ± margin). Each operation's toolpath is generated as today for the whole stock, then clipped in the worker after the turn and the zero shift (the clip range is given in the tile's WCS):

| Kind      | Operations                                                                | Clip                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **clear** | facing (whole face and region), pocket (circle, rectangle, region)        | Owned range grown by `seam` on each inner side: the neighbour's clearing meets it with a 2 × seam overlap, no ridge                                                           |
| **path**  | profile, region profile, Line, edge chamfer, wall chamfer                 | Owned range grown by the **lead** (`0.2 × overlap`, 10 mm by default) on each inner side: the path is cut twice over the lead, the same contour, and the re-entry ramps there |
| **point** | drilling (every cycle, helical bores), hole chamfers, countersinks, marks | Each hole or ring whole, by its centre: the tile whose owned range holds it (a centre on a boundary goes to the later tile)                                                   |

- Clipping works on the **tool centre**. Rapids leaving the range are dropped; the tool leaves a cut at the range edge straight up to the clearance height, moves over at clearance and re-enters ([Re-entry](#re-entry-ramp-and-retrace)).
- An operation with nothing in a tile has an **empty toolpath** there: it is left out of that tile's program (no tool change for it) and listed as "nothing to cut in Tile 2".
- Aids are never clipped: they belong to the tile that cuts them.
- The in-process stock, material bands and through depths are per design operation as today: each tile's copy cuts the same depths over its own region.

### Re-entry: ramp and retrace

Where the clip cuts a feed move, the tool re-enters **along the path**: rapid to clearance, over to the entry point, rapid down to `D + 0.5 mm` above the entry's Z (D the largest step between the toolpath's cutting levels, at least to the stock top for the first level), ramp along the following path for `ℓ = clamp(D / tan 10°, 1, 60) mm` (or the path's length up to the next exit) down to its Z, run back along the same moves at depth to the entry point, and continue. Arcs stay arcs (helical on the ramp). No plunge at full depth into the boundary wall; a profile's ramp and retrace lie in the lead, which the owner re-cuts. When the path up to the next exit is shorter than ℓ (a pocket row cut short by the range, a few mm inside the seam), the ramp runs back and forth along it, each leg at most 10° steep, then continues at depth; until IM10 it went down that short path in one leg (33° at the cutting feed on the developer's layer, flagged by export's Z max feed rate check).

### Profiles, holes and tabs

- A profile is split at the boundaries; each piece starts and ends one lead inside the neighbour's region, in the overlap, never on the part edge away from the overlap.
- A through profile's last piece cuts the part free; tabs hold it as usual.
- **Tabs never on a boundary** (TL-O): warning `plan.tiling`, rule `tabOnBoundary` (params `setupId`, `planOperationId`, `boundary` = k for the boundary of tiles k + 1 and k + 2), message "Profile 1 has a tab 4 mm from the boundary of tile 1 and tile 2: move the tab or change the overlap", when the gap between a tab's edge and a boundary is under the lead plus the tool radius. The tab centres are the generators' own (`resolveProfileTabs`: the count rule, tabs off free sides moved, or the entered positions) on the shape's loop, seen in the setup; it needs the 2D port, so `plan.warning.list` lists it. Tabs are not moved automatically (they are the design's).
- A hole on a boundary belongs to the later tile; a hole chamfer goes with its hole (same centre).

## Overlap aids (T4)

Tiling adds, per overlap between tiles k and k+1, two aids **cut by tile k** (at the end of its list, so the V-bit stays in for the next tile's alignment, [alignment.md § V-bit sequencing](alignment.md#v-bit-sequencing)) and **referenced by tile k+1** (two alignment points `{ aid }`, its zero on the first):

- **Where along the axis:** `b_k + 0.3 × overlap` (15 mm past the boundary by default): inside tile k's window, past its clearing (boundary + seam + tool radius) and its profiles' lead, in tile k+1's owned half.
- **Where across:** as far apart as the stock allows, one near each long edge (front and back for an X push): from 8 mm in from the edge, stepping inward until the spot is clear of the part (`touchesPart` with a 3 mm safety ring), as the phase 1 helpers do.
- **Kind:** `marks` = spot witness marks (V-bit plunge, Ø 1 mm); `holes` = registration holes (Ø 6.2 mm into the spoilboard, `noBase` as in phase 1). Both are sighted with the pointer; a dowel fit would need a second spoilboard hole one step over (not built).
- Aids are ordinary aid operations ([alignment.md § Alignment aids](alignment.md#alignment-aids)): editable, draggable, removable; re-tiling replaces the ones tiling made (by name prefix "Tile mark", "Tile hole").

### Islands for marks (TG #246)

The user (2026-11-24): "pockets and facings of a tile may intentionally leave material uncut in the overlap as a place for the alignment marks; the next tile removes it after repositioning, erasing the marks too." Ownership already does this: tile k clears only to `b_k + seam`, so the next tile's half of the overlap is an island of uncut material when tile k cuts the marks and when tile k+1 aligns on them; tile k+1's own clearing then removes it. What remains is where the marks may go:

1. **Waste** beside the part (preferred: nothing to erase).
2. With `islands` on (default, marks only): **on the part** where tile k+1 clears at least the mark's depth: under a facing of the setup's face (whole face, or its region), or inside a pocket of that face deeper than the mark (off the pocket's own islands, the mark's Ø clear of every edge). The depth is a 60° V-bit's for the Ø 1 mm mark (0.87 mm), the deepest common one, so a shallow 0.5 mm skim does not count. Tile k+1 erases the marks after aligning.
   Each spot is searched as in [Overlap aids](#overlap-aids-t4) (8 mm in, then nearer the edge, then inward), first for waste, then for an island; built 2026-12-01 (`clearedAt` in `aids.ts`, `overlapSpots` and `onIsland` in `tiling.ts`).
3. Otherwise the spot of step 1 with warning `plan.tiling`, rule `markOnPart` ("Tile mark 1 sits on the part where Top, tile 2 does not cut it away: it stays visible; move it into the waste", "… or turn on islands" when they are off), on the aid operation (params `setupId`). A tile aid's `plan.aid` `inPart` warning is replaced by it.

## Flipped and tiled (DF184)

The developer's layers are machined from both faces, each face tiled: bottom tile 1, bottom tile 2 (push), **flip**, top tile 1, top tile 2 (push). The two mechanisms compose because tiles are setups:

- **Within a group** the overlap aids align tile k+1 to tile k (same face, same frame): [Overlap aids](#overlap-aids-t4).
- **Across the flip** phase 1 applies as between any two setups ([alignment.md § Alignment aids](alignment.md#alignment-aids)): "Add registration holes" on a bottom tile for the top's first tile puts them on the flip axis (S25), "Add witness marks" across the edges both faces share. The flip axis is computed between the two setups' frames, which every tile of a group shares, so it is the same for every tile.
- **Reach:** an aid must lie in the window of the tile that cuts it **and** of the tile that aligns on it. Tiling checks the second: warning `plan.tiling`, rule `pointOutsideWindow` ("Registration hole 2 lies outside the window of Top tile 1 (Y 0–180 mm): reference it from the tile that reaches it, or move it"), params `setupId`, `alignmentPointId`.
- **Order:** the flip aids are cut by the bottom tile whose window holds them; the top's first tile is zeroed as phase 1 says (the stock corner, or a point), its later tiles on their overlap marks.

## Workholding per tile

Each tile is a setup with its own workholding ([workholding.md](workholding.md)) and its own check (`plan.workholding.*` against that tile's toolpaths). Tiling copies tile 1's items to every new tile unchanged: items are in the setup frame, which moves with the stock, so a screw through the waste keeps its hole and the spoilboard stays the spoilboard. After the push the operator re-clamps as needed (a toe clamp fixed to the bed now sits one step further along the stock) and edits that tile's items; each tile's clamps are checked against that tile's clipped toolpaths only, so a screw in the part of the stock another tile cuts is no collision here.

## Travel check per tile

- Plan: the stock fit (`plan.machine`, rule `travel`/`workArea`) measures a tiled setup's stock on the tiled axis as its window plus 2 × margin (the travel); the other axis as today. An untiled setup whose stock exceeds the travel on one axis gets a fix "Tile this setup" (`plan.setup.update { tiling: {} }`).
- Export and Run: each tile's program is one setup's program: export's span check (`travel`, `workArea`) and soft-limit check at a connected zero, and Run's pre-flight at the live zero, unchanged.
- `pointOutsideWindow` (warning): [Flipped and tiled](#flipped-and-tiled-df184).
- `travelChanged` (warning, on tile 1): the plan's machine travel on the axis is now shorter than `window + 2 × margin` ("Top was tiled for 200 mm of Y travel; the machine has 180 mm: update the tiling"), params `setupId`, `travel`, `reach`.

## Findings

All `plan.tiling` findings, listed by `plan.warning.list` and the Plan's findings (`tilingFindings`, `src/core/plan/tiling.ts`):

| Rule                 | Severity       | On                   | When                                                                                                                                                                             |
| -------------------- | -------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unreached`          | info / warning | tile 1 (`setupId`)   | Info: stock beyond the tiles' reach (`from`, `to`: tile 1's window start − margin to the last's end + margin) is not cut. Warning: the part reaches past them: update the tiling |
| `travelChanged`      | warning        | tile 1               | The machine travel on the axis is shorter than the reach the tiles were laid out for ([Travel check](#travel-check-per-tile))                                                    |
| `tabOnBoundary`      | warning        | the profile (tile 1) | [Profiles and tabs](#profiles-holes-and-tabs); needs the 2D port                                                                                                                 |
| `markOnPart`         | warning        | the tile aid         | [Islands](#islands-for-marks-tg-246)                                                                                                                                             |
| `pointOutsideWindow` | warning        | the tile (`setupId`) | [Flipped and tiled](#flipped-and-tiled-df184)                                                                                                                                    |

`plan.cutoutBeforeSetup` (a through profile in a setup before another one, [plan-v0.2](plan-v0.2.md#setups-from-face-directions)) judges a tile by what it cuts (TG #546, `freesProfileInTile`): a tile cuts only the part of the outline it owns, so the profile is freed in the last tile that owns part of it. A tile that cuts part of it with a later tile still to come, or none of it, is not warned; the tile that closes it is (a through hole wholly in tile 1 is freed before the push).

## Run (T5)

Each tile after the first is a setup change. The setup-change prompt and the program header say:

```text
(Tile 2 of 2: push the stock 240 mm to the left, -X, after tile 1)
(Work zero on Tile mark 1)
(Align 1 point after zeroing, spindle off:)
(Align 1: Tile mark 2 at X 0 Y 260)
```

1. **Push:** "Push the stock 240 mm to the left (−X); keep it against the fence." (a Y push: "away from you (+Y)" / "towards you (−Y)"; the stock moves towards −axis so the next window comes under the travel).
2. **Zero:** "Set the work zero on Tile mark 1": jog the V-bit over the mark (the prompt's picture shows the marks and the zero ring on it), Zero X Y; Z on the top as usual.
3. **Align:** the phase 1 step ([alignment.md § Run](alignment.md#run-the-alignment-step)) over the zero (mark 1) and mark 2; nudge, re-zero, tick, confirm. The gate `alignmentPending` holds the start.
4. Start tile 2.

Nothing new runs on the machine: the push is the operator's; every move is phase 1's.

The header line replaces "That corner sits front left on the machine" for tiles after the first (the zero is on the mark, not the stock corner); G-code comments cannot nest parentheses, so the axis is written ", -X,". Built: the header (`src/core/post/grbl/post.ts`) and the push step in the setup-change dialog (`SetupChangeDialog.tsx`, before Zero and Align).

## Tile copies follow tile 1

- `plan.tilesFollow` (a document hook, after every document command): for each tile group, the operation list that changed in this command (tile 1's, or the one copy tile that changed) becomes the group's list; every tile then holds the same operations in the same order, copies keeping their ids by `tileOf`, aids kept in each tile at their places. A plan operation moved out of a tile loses `tileOf`.
- Rebuild (`rebuildPlan`) runs the same follow at its end: new operations it placed in any tile go into the group's list.
- A group whose tile 1 is gone, or whose tiles are no longer consecutive, is dissolved: `tile` and `tileOf` are dropped, the operations stay.
- `plan.setup.merge`/`split` on a tile: refused (`plan.tiling`, rule `tiled`): remove the tiling first.

## Agent API

`plan.setup.update` gains one arg (estimate 0.45 K; measured `tools/list` 118,669 → **119,345** chars on main of 2026-12-01, +676, 655 under the 120,000-char budget; [llm-api.md](../architecture/llm-api.md), hardening P11):

| Arg      | Values                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tiling` | `{ axis?, overlap?, margin?, seam?, aids?, islands? }` tiles the setup (or re-tiles the group it is in, keeping tile 1's operations and the copies' ids); `null` removes tiling |

- Result: `{ setupIds? }`: the tiles' setup ids in order (tiling) or the remaining setup (null).
- Lengths are entered quantities ("50 mm", "2 in") as every length arg; stored in mm.
- `plan.get` lists each setup's `tile` (`index` from 0, `count`, `axis`, `step`: the push, `window`: `[from, to]` on the axis in the setup frame, `overlap`; lengths in the project's units; built 2026-12-01, TG #546) and each tile copy's `tileOf`, and `plan.warning.list` the `plan.tiling` findings; the primer gains one line.
- Errors: `plan.tiling` (new code in the [registry](../conventions/error-handling/app-error.md#error-code-registry)) for refused tilings; `input.malformed` for bad args.

## UI

- **Setup inspector, Tiling section** (`src/renderer/src/modes/plan/Tiling.tsx`, built; Margin, Seam, Marks and the islands box added 2026-12-01; the islands box shows with witness marks only, and the section sends every field, so "Update tiling" re-tiles with what it shows) (in the setup's inspector, below Work zero): shown when the stock is longer than the travel on X or Y, or the setup is tiled. Fields: Push along (X / Y), Overlap, Margin, Seam, Marks (Witness marks / Registration holes), "Marks on the part where the next tile clears" (islands). A read-out "2 tiles · window 290 mm · push 240 mm". Buttons "Tile this setup" (primary) / "Update tiling" and "Remove tiling".
- **Setup list:** tiles show a "Tile 1 of 2" chip before the setup's meta, under the name, and share a 2 px edge in `--aid` (the colour of the viewport's boundaries, the accent stays for selection), built 2026-12-01 (`SetupList.tsx`); tile copies' operation rows show a "follows tile 1" hint on hover (not built).
- **Viewport:** the shown tile's window (the stock outside it tinted `--aid` at 18 % on the up face) and the group's ownership boundaries (dashed, `--aid`), drawn in the WCS like the toolpaths; built 2026-12-01 (`RunScene.tileWindow`, `tile-window.ts`, `viewport/TileLayer.tsx`).
- **Run:** the setup-change prompt's first step is the push; the picture draws the zero ring on mark 1.

## Persistence

Optional fields only (pre-alpha, no `schemaVersion` bump, no migration): `SetupDTO.tile?`, `PlanOperationDTO.tileOf?`. Plans without tiles are byte-identical; a toolpath's input hash covers its setup's `tile` (a re-tiled setup regenerates).

## Slices

| Slice | Tasks                                                                                                                                                                                                                                                                                                                                                                | Exit                                                                                                     | Status                                                                                                                                                                                                                                                                                                                                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1    | Model, layout, `plan.setup.update { tiling }`, tile copies and `plan.tilesFollow`, stock fit per tile                                                                                                                                                                                                                                                                | A 500 mm stock on 300 mm travel tiles into 2 setups with the same operations; an edit follows            | done (branch): `tiling.ts`, `tiling-commands.ts`, `plan.tilesFollow`; copies are left out of `LoadedPlan.operations` (the in-process stock, order and bands see tile 1 only) and get their toolpath inputs from tile 1's                                                                                                                |
| T2    | Ownership ranges, clip kinds, seam                                                                                                                                                                                                                                                                                                                                   | Unit: owned ranges cover the stock once; clear clip leaves a 2 × seam overlap                            | done (branch): `tileClipOf`, `src/core/toolpath/tile-clip.ts`                                                                                                                                                                                                                                                                           |
| T3    | Toolpath clip in the worker (clear, path with lead, point), ramp-and-retrace re-entry, `tabOnBoundary`                                                                                                                                                                                                                                                               | Simulated cut of both tiles = the untiled cut (no region cut twice outside seam and lead)                | done: `tabOnBoundary` built 2026-12-01; programs drop toolpaths clipped empty; the simulated-union test built 2026-12-01 (`tiling-union.test.ts`, `tiling-mirror.test.ts`)                                                                                                                                                              |
| T4    | Overlap aids (marks or holes), points and zero for the next tile, islands, `markOnPart`; workholding copy                                                                                                                                                                                                                                                            | Marks in tile 1's program, tile 2 zeroed on mark 1, findings clean                                       | done (branch): two V-bit marks (or `aids: "holes"`) per overlap, tile k+1 aligned and zeroed on them, workholding copied; `markOnPart` and islands built 2026-12-01 (marks in the waste first, else on the part the next tile faces or pockets away)                                                                                    |
| T5    | Run push step, program header, Plan UI section, Run prompt                                                                                                                                                                                                                                                                                                           | Hidden e2e: 500 mm on 300 mm travel, tiled in the UI, both tiles exported and run on the virtual machine | done (branch): header, push step, Tiling section, `e2e/tiling.e2e.ts`                                                                                                                                                                                                                                                                   |
| X3    | Exit (DF184): on a copy of the developer's Mirror S04 project, plan "Capa 1 – 3020 Nova (girada 90°)" (stock 288 × 400, 3020 travel 300 × 200): both setups tiled along Y in 2 tiles each, the "stock length exceeds the Y travel" warning gone, toolpaths split, overlap marks, every tile exported within the travel; then the developer's cut, seam within 0.3 mm | Headless on the copy; the developer's cut                                                                | headless done on a scratch copy (2 tiles per face, travel warnings gone, four programs with Y spans 155–173 mm) and, since 2026-12-01, on the repo fixture `tiling-mirror.testing.ts` (own geometry: 310 × 219 oval tray, 400 × 288 board, 300 × 200 travel, both setups turned 90°; `tiling-mirror.test.ts`); the developer's cut left |

## What is left

- UI: the "follows tile 1" hint on tile copies' operation rows.
- X3: the developer's cut (the seam within 0.3 mm).

## Testing

- **Core:** layout (count, step, boundaries, refusals), the follow hook (edit in tile 1 / a copy / a move / rebuild; dissolve), clipping each kind on synthetic toolpaths (lines, arcs, helices, drill moves; range edges; ramp-and-retrace inside the range; stats), the union of tile clips equals the untiled toolpath's cut area (simulated heightmap, `simulate.ts`), aids placement in waste / on an island / `markOnPart`, findings.
- **UI:** the Tiling section (component test with axe): read-out, every field sent, islands only with marks, Tile this setup, Remove; the viewport band (`tile-window.test.ts`); the Run prompt's push step.
- **Simulated union:** `tiling-union.test.ts` (the test part, 2 tiles on 70 mm of X travel) and the exit: each tile's toolpaths, put back by its work zero, swept into one heightmap (`tiling-oracle.testing.ts`) equal the untiled setup's within 0.05 mm: nothing left higher (no ridge at a boundary), nothing deeper with the tools 0.02–0.05 mm slimmer (a cell the tool only touches at its radius falls on different samples in the two programs). The tile marks are left out.
- **Exit (headless):** `tiling-mirror.test.ts` on the repo fixture `tiling-mirror.testing.ts`, shaped like the developer's Mirror S04 layer 1 with its own geometry (no developer files touched): a 310 × 219 mm oval tray (cavity and through outline with 6 tabs from the top, a recess from the bottom) in a 400 × 288 × 18 mm board on 300 × 200 mm of travel, both setups turned 90°: the Y travel warnings, 2 tiles per face (bottom tiles, the flip, top tiles), the top's boundary on two tabs (`tabOnBoundary`) cleared by a 30 mm overlap, marks for each second tile, every program within X 300 and Y 200, the tiles of each face = the untiled face.
- **E2E (hidden):** `e2e/tiling.e2e.ts`: a 500 × 120 mm stock on a 320 mm travel machine (the virtual machine's soft limits leave room for tile 1's marks), a pocket across the boundary and a through outline; Tile this setup; both tiles exported (each program within the travel); tile 1 run on the virtual machine, the setup change shows the push, tile 2 zeroed on mark 1, aligned and run to Idle.

## Questions for the user

Answered 2026-12-01 (TG #542, "TQ ok"): every recommendation taken.

1. **TQ1 – One axis first?** Tile along X or Y only; a stock longer than the travel in both is split ([split-parts.md](split-parts.md)) or waits for 2D grids. _Options:_ (a) one axis now, grids later; (b) grids now. _Recommendation: (a);_ it covers boards and signs (the common case), the seam on your machine (X3) tells us whether grids are worth it.
2. **TQ2 – Tile copies follow tile 1?** An edit to an operation in any tile applies to all tiles. _Options:_ (a) follow (one operation, N clipped programs); (b) independent copies per tile. _Recommendation: (a);_ tiles of one stock should cut alike, and (b) multiplies every edit by N.
3. **TQ3 – Boundary in the middle of the overlap.** _Options:_ (a) middle (each tile reaches half the overlap past its boundary for marks and leads); (b) at the start of the overlap (tile N stops where tile N+1's window begins: larger islands, nothing for leads). _Recommendation: (a)._
4. **TQ4 – Overlap aids and islands.** Two V-bit spot marks per overlap, in the waste beside the part, else on the part where the next tile clears it (islands on), else a warning. _Options:_ (a) as described; (b) registration holes by default; (c) no automatic aids. _Recommendation: (a);_ marks need no spoilboard and the V-bit is the pointer.
5. **TQ5 – Zero of a pushed tile on Witness mark 1.** _Options:_ (a) zero on mark 1, check mark 2 with the pointer; (b) zero at the front edge measured from the pushed distance. _Recommendation: (a);_ the mark moved with the stock, the push distance need not be exact.
6. **TQ6 – Uniform push.** Equal steps (window − overlap); the last window may reach past the stock's end. _Options:_ (a) uniform; (b) the last tile flush with the stock end (a shorter last push). _Recommendation: (a);_ one push distance to remember, and every overlap is the configured one.

## Open questions (for the docs, not the user)

- Dowel registration for tiles (a stock hole and a spoilboard hole one step apart) – after the user's first tiled cut.
- Finishing passes that cross a visible seam (a profile's finish on a show face): owned by one tile with a longer lead? Decide after X3.
- 2D grids: tile order (serpentine), corner overlaps with four owners.
