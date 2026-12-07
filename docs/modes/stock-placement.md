# Stock placement on the machine

Status: accepted (SQ1–SQ5 every recommendation (a), TG #614; [SP1](#implementation-notes-sp1), [SP2](#implementation-notes-sp2) and [SP3](#implementation-notes-sp3) built, [SP3 follow-ups](#implementation-notes-sp3-follow-ups), [SP4](#implementation-notes-sp4) built; SP5 waits for SQ4's own doc, drafted as [bed-hole-pattern.md](bed-hole-pattern.md)) · Item: hardening [DF198](../plans/hardening.md) (after [DF197](../plans/hardening.md)) · Base: [alignment.md § Frames](alignment.md#frames) (setup frame, work zero), [tiling.md § Overlap aids](tiling.md#overlap-aids-t4) and [§ Travel check per tile](tiling.md#travel-check-per-tile), [run.md § Work area (RV7)](run.md#work-area-rv7), [run.md § Machine coordinates](run.md#machine-coordinates-and-the-homing-corner-df33), [library.md § Machine](../architecture/library.md#machine), [workholding.md](workholding.md) · Terms: [glossary.md](../glossary.md)

**In one paragraph.** A setup may say **where its stock sits on the machine**: the distance from the left (X min) end of the travel to the stock's left edge, and from the front (Y min) end to its front edge, each optional. With it, Plan knows the stock's **reach** (the part of the stock the spindle can get to) before Run, so the fit check, tiling's mark placement and `markOutsideReach`, the work zero and export can use the real reach instead of assuming the stock can be put anywhere on the travel. Without it, everything stays as today.

## Problem

Found by a design agent on the jewellery box layer (DF198): the stock (288 mm wide, turned 90°) is bolted to the 3020's bed, and the bolt pattern fixes it so its right edge sits past the X reach: the V-bit reaches stock X 0…277.2 only. Every Plan check assumes the stock can be placed anywhere on the travel:

- the **fit check** (`plan.machine`, rules `travel`/`workArea`) compares the stock's _size_ with the travel or work area, so a 288 mm stock on 300 mm of travel "fits";
- **tiling** lays each tile's reach across the tiled axis from its own program (`acrossReach`: the cut extent and the zero fit in `T`, DF197), so Tile mark 2 near the far edge counts as reachable and `markOutsideReach` stays quiet;
- **export** checks the program's span against the travel; only a connected zero gives a soft-limit check in machine coordinates.

Run's pre-flight catches it (it uses the live G54), but only at the machine, after the marks were planned and the stock bolted down. A machine-wide work-area margin is the wrong fix: it limits every job.

## Goals and non-goals

Goals:

- One optional, per-setup, per-axis field that places the stock on the travel.
- Plan's checks that today assume "anywhere" use the placement when it is set: fit, tiling marks and zero, the export's reach check.
- Three ways to set it: typed, taken in Run from the work zero, picked from the bed's bolt holes (last, see [SQ4](#open-questions)).
- An agent can set and read it (`plan.setup.update`, `plan.get`).

Non-goals:

- No automatic placement (DFYOM never chooses where the stock goes; it may suggest a value with a fix).
- No change to Run's motion checks: jogs, Go to, probing and the pre-flight keep using the live G54, the travel and the work area ([run.md § Work area](run.md#work-area-rv7)).
- No machine-wide margin; no change to the work area model.
- No bed model in the first slices (bolt holes as obstacles or pick targets come with SQ4).

## Model

- **Field:** a setup gains `placement?: { x?: length, y?: length }` (absent = not placed, today's behaviour; each axis independent, so "X fixed by the bolts, Y anywhere" is `{ x: 22.8 }`).
- **What it measures:** machine X/Y, from the **travel's left (X min) end** and **front (Y min) end**, to the setup frame's origin: the **front-left corner of the up face** ([alignment.md § Frames](alignment.md#frames); the same corner workholding's "Stock corner" uses). The setup frame is already turned with the setup's rotation, so `u` is machine +X and `v` machine +Y in every setup.
- **Why from the travel's ends:** a positive distance the user can measure with a rule, independent of the homing corner, GRBL's negative machine coordinates and a forced origin ([run.md § Machine coordinates](run.md#machine-coordinates-and-the-homing-corner-df33), DF174); and it does not move when the work area is re-marked. Conversion to machine coordinates: `machine = travelMin(axis) + placement + u` (`travelMin` = `−travel`, or 0 with a forced origin on that axis).
- **Units:** lengths ([quantities.md](../architecture/quantities.md)), stored in mm, shown and entered in the project's units. Any finite value: negative means the stock overhangs the travel's left/front end. Invariant (`model.invariant`, path `setups.<id>.placement.x`): finite. A value that puts the whole stock outside the travel is a finding, not an invariant (the plan's machine copy can change).
- **Reach** (derived, per placed axis, in the setup frame): `[lo − placement, hi − placement]`, where `[lo, hi]` is `Machine.usableTravel` on that axis measured from the travel's min end (the travel, less the marked work-area sides and their margin, [run.md § Work area](run.md#work-area-rv7)). DF198: placement X 22.8 on 300 mm → reach X −22.8…277.2, the stock's last 10.8 mm unreachable.
- **Persistence:** part of the setup record and its `inputHash` (tiling marks depend on it). **Migrations: none** – an optional field, absent in every existing plan; pre-alpha, no `schemaVersion` bump ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).
- **Statuses:** editable where `plan.setup.update` is (draft, settled design), as the work zero ([alignment.md § Setup work zero](alignment.md#setup-work-zero-q61)).

### How it is set

1. **Typed** in the setup inspector (X, Y, each blank = anywhere).
2. **From Run's work zero.** In Run the placement is already known: G54 is the machine position of the setup's work zero, so the stock corner sits at `G54 − zero` and `placement = G54 − zero − travelMin` (with the zero on the corner, the default, simply `G54 − travelMin`). After the user sets X/Y zero, Run shows it and offers to store it ([UI](#ui-sketch)). Nothing new is needed for Run's own checks: G54 = the stock corner already _is_ the placement there.
3. **Picked from the bed's bolt holes** ([SQ4](#open-questions); design: [bed-hole-pattern.md](bed-hole-pattern.md), built in [BH3](bed-hole-pattern.md#implementation-notes-bh3)): with a bed hole pattern on the library machine (e.g. a 3020-class bed's T-nut holes: a 260 mm span, 40/20 mm pitch), the user picks the hole or bolt line the stock is set against, and the placement is that hole's position plus the stand-off.

## Checks that use it

Each check uses the placement only on a placed axis; an unplaced axis keeps today's "anywhere" rule.

| Check                       | Today                                                                                                                            | With a placement                                                                                                                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan fit (`plan.machine`)   | stock size against the travel / work area (`travel`, `workArea`)                                                                 | additionally the setup's **cut extent** (the part's outline + 5 mm clamped to the stock, as [tiling's layout](tiling.md#layout)) against the reach: warning `outsideReach` ("Top cuts to X 290 mm; placed at X 22.8 the machine reaches X 277.2: move the stock 12.8 mm left"), `fixAt` the placement that would fit |
| Stock past the reach        | –                                                                                                                                | info `stockPastReach` ("The stock's right 10.8 mm lies beyond the X reach; nothing is cut there")                                                                                                                                                                                                                    |
| Work zero                   | tiles only: `plan.tiling` `zeroOutsideReach`                                                                                     | any placed setup: `plan.machine` `zeroOutsideReach` when the zero (corner, `at` or point) is outside the reach (it cannot be touched off)                                                                                                                                                                            |
| Toolpaths / export          | span against the travel (an error since [DF255](#toolpaths-against-the-travel-df255)); soft-limit check only at a connected zero | the generated toolpath's X/Y bounds against the reach, in Plan's findings and `plan.export`'s checks, without a connection (`outsideReach` on the operation that leaves it)                                                                                                                                          |
| Tiling marks (DF197)        | `acrossReach` from the tile's program: `[max(hi, zero) − T, min(lo, zero) + T]`                                                  | across a placed axis, the placement's reach (intersected with today's): marks are stepped inward into it and `markOutsideReach` fires on the DF198 case ([Tiling](#tiling))                                                                                                                                          |
| Workholding / bed bolts     | items in the setup frame; bed bolts not modelled (DF213's bolt was a hand-placed item)                                           | unchanged in the first slices; with SQ4, bed bolts in reach become obstacles placed through the placement ([bed-hole-pattern.md](bed-hole-pattern.md))                                                                                                                                                               |
| Run pre-flight, jogs, Go to | live G54, travel, work area                                                                                                      | unchanged; Run adds a **placement check** (info) comparing the live corner with the planned placement ([UI](#ui-sketch))                                                                                                                                                                                             |

All new rules are `plan.machine` findings (params `setupId`, `axis`, `placement`, the reach as `reachMin`/`reachMax`: finding params are numbers or strings), listed by `plan.warning.list`; tiling's keep their `plan.tiling` code.

## Tiling

- **Across the tiled axis** the push keeps the stock against the same fence or bolt line, so every tile shares tile 1's placement on that axis ([tiling.md § Tile copies follow tile 1](tiling.md#tile-copies-follow-tile-1): the field is copied, an edit on tile 1 follows). `overlapSpots` takes the reach from it; the DF198 stock with placement X 22.8 gets its far mark at ≤ X 274.2 (277.2 less the 3 mm ring) instead of 280, or `markOutsideReach` when no spot fits.
- **Along the tiled axis** the operator pushes so each window comes under the travel; the layout stays as [TL-D](tiling.md#decisions). A placement along the axis is read for **tile 1 only**: its window must lie in the reach (else `zeroOutsideReach`/`outsideReach` with the push that would fix it); tiles 2… derive theirs (tile 1's less k × step) and show it read-only ([SQ3](#open-questions)).

## UI sketch

**Plan, setup inspector**, a section **On the machine** below Work zero, above Tiling:

```text
On the machine                                    (i)
  Stock left edge   [ 22.8 ] mm from the X travel's left end    ✕
  Stock front edge  [      ] anywhere                          ✕
  Reach on the stock: X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere
  [Take from Run]   (enabled while connected with an X/Y zero set for this setup)
```

- (i): "Where the stock sits on the machine. Leave blank when it can go anywhere. Plan checks marks, the zero and the cut against what the machine reaches there."
- The Plan 3D view draws, for a placed setup, the travel and work-area outline (dashed, as Run's) around the stock on the placed axes, so the unreachable strip is visible.
- Findings with `fixAt` offer "Move the stock to X …" (sets the field).

**Run**, Work zero section, after X/Y zero is set for a plan setup:

```text
Stock corner at X 22.8  Y 41.0 mm from the travel's left/front ends
Planned: X 22.8 · Y anywhere              [Save as the setup's placement]
```

- A difference over 0.5 mm on a placed axis turns the line into an info notice ("The stock sits 6 mm further right than planned: Tile mark 2 may be out of reach"); the pre-flight still decides what may run.
- The save button shows only when the plan is editable (draft, settled design); a finalized plan shows the comparison only ([SQ5](#open-questions)).

## Agent API

- `plan.setup.update { planId, setupId, placement }`: `placement: { x?: length | null, y?: length | null } | null` (`null` clears the whole field, an axis `null` clears that axis). Statuses as the existing tool.
- `plan.get` (there is no `plan.setup.list`; `plan.get` is the setup listing): each placed setup carries `placement` and the derived `reach: { x?: [lo, hi], y?: [lo, hi] }` (setup frame; mm in the query's `reach` list, the project's units in the agent summary), so an agent sees what the machine reaches without computing it.
- `run.status`: `stockCorner: { x, y }` (from the travel's ends) for the active setup once X/Y zero is set; an agent stores it with `plan.setup.update`. No new Run command (nothing moves). Built (SP4) as `run.status.get { planId?, setupId? }`: the setup named, else the running job's or the alignment step's ([SP4](#implementation-notes-sp4)).
- Findings as above in `plan.warning.list`; the tool descriptions name the field once (one line in `plan.setup.update`'s description).

## Slices

| Slice | Content                                                                                                                                                                | Done when                                                                                                                                                                                                                                 |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SP1   | Model, invariant, `inputHash`, `plan.setup.update`, `plan.get` (`reach`), the `plan.machine` rules `outsideReach`, `stockPastReach`, `zeroOutsideReach`; glossary term | Core tests: the DF198 stock (288 wide, turned 90°, 3020 travel, placement X 22.8) gives `stockPastReach` and, with a cut to X 290, `outsideReach` with `fixAt`; an unplaced setup's findings and gCode unchanged (goldens byte-identical) |
| SP2   | Tiling uses the placement across the axis; tile copies follow tile 1; tile 1 along the axis checked                                                                    | `tiling.test.ts`: the DF198 case places Tile mark 2 ≤ X 274.2 or reports `markOutsideReach`; the Mirror fixture unplaced keeps X 8 / 280                                                                                                  |
| SP3   | Toolpath bounds against the reach in Plan findings and `plan.export`                                                                                                   | Export of a placed setup whose toolpath leaves the reach is flagged without a connection; inside it, no finding                                                                                                                           |
| SP4   | Inspector section, Plan view outline, fixes; Run's stock-corner line, comparison, save; `run.status.stockCorner`                                                       | UI tests (fields, clear, readout, axe); a hidden e2e on the virtual machine: set zero, save, the placement equals `G54 − travelMin`; docs (tiling.md, run.md, ui.md) updated                                                              |
| SP5   | (after SQ4) bed hole pattern on the library machine, pick from holes, bed bolts as obstacles: [bed-hole-pattern.md](bed-hole-pattern.md) (draft, slices BH1–BH9)       | Its own doc first                                                                                                                                                                                                                         |

## Open questions

1. **SQ1 – Reference of the numbers.** _Options:_ (a) distance from the travel's left/front ends; (b) machine coordinates (negative, homing-corner dependent); (c) from the work area's ends. _Recommendation: (a);_ measurable with a rule, the same on every homing corner and forced origin, and stable when the work area is re-marked.
2. **SQ2 – Placement or a reachable range.** _Options:_ (a) store the placement, show the reach as a readout; (b) store the reachable stock range (the design agent's "stock X 0…277.2"). _Recommendation: (a);_ the range follows from it and stays right when the travel, work area or margin change, and Run can measure the placement from G54.
3. **SQ3 – Tiling along the pushed axis.** _Options:_ (a) placement across the axis for all tiles, along it for tile 1 only (later tiles derived); (b) a placement per tile on both axes. _Recommendation: (a);_ the push already places tiles 2…, and the DF198 problem is across the axis.
4. **SQ4 – Bed bolt pattern now or later.** _Options:_ (a) later, in its own doc (machine bed holes, pick, bolts as obstacles); (b) in this work. _Recommendation: (a);_ typed and "Take from Run" cover DF198, and a bed model touches workholding and the Run guard too. Its doc: [bed-hole-pattern.md](bed-hole-pattern.md) (draft, BQ1–BQ12).
5. **SQ5 – Saving from Run into a finalized plan.** _Options:_ (a) only editable plans; a finalized one shows the comparison; (b) allow it as a non-toolpath edit. _Recommendation: (a);_ the placement moves tile marks, so it is a plan edit, as the work zero ([alignment.md § Setup work zero](alignment.md#setup-work-zero-q61)).

## Implementation notes (SP1)

Built provisionally on a branch (2026-12-04) to the recommendations (a) of SQ1–SQ5; merged after the user's OK.

- **Model:** `SetupDTO.placement?: { x?, y? }` in mm (`PlacementDtoSchema`, [`plan.dto.ts`](../../src/core/plan/plan.dto.ts)), each within ±10,000 mm as a work zero; an empty placement is stored as absent. `loadPlanDTO` refuses a non-finite value with `model.invariant` at `setups.<id>.placement.<axis>`. The field is in the setup record, so it enters every `inputHash` of the setup (`setupHash` spreads the record); an unplaced setup's hashes, findings and gCode are unchanged (the goldens pass byte-identical).
- **Reach:** `Machine.usableRange(axis)` ([`machine.ts`](../../src/core/library/machine.ts)) is `usableTravel` as `[lo, hi]` from the travel's min end, in the default `[−travel, 0]` frame Plan already assumes (a forced origin, DF174, is Run's envelope, unknown to Plan; the distance from the travel's end is the same). `placementReach` and `setupReach` in [`placement.ts`](../../src/core/plan/placement.ts).
- **Findings** (`placementFindings`, after the other machine checks in `planFindings`; `field: placement.<axis>`): `outsideReach` (warning; `cutMin`/`cutMax`, `fixAt` = the placement nearest the current one that holds the cut extent, rounded to 0.01 mm inward, absent when the cut is longer than the reach), `stockPastReach` (info, per side, `side` left/right/front/back and `beyond` mm; only on a side the cut does not pass: there the warning says it), `zeroOutsideReach` (warning; `zero`, `fixAt` = the nearest placement that reaches the zero). The cut extent is tiling's `cutExtent` (outside through profiles + 5 mm, clamped to the stock; the whole stock without one). The doc's "cut to X 290" example needs a stock of at least 290 mm: on the 288 mm DF198 board the cut extent is clamped to X 288 (the test of the pure rule uses a 300 mm stock, the plan test the board: "move the stock 10.8 mm left", `fixAt` 12).
- **Tiled setups:** the tiled axis is left out (SP2 checks tile 1 along it and copies the field across); the other axis is checked. Changed by [SP2](#implementation-notes-sp2).
- **Agent API:** `plan.setup.update { placement }` (`PlacementArgSchema`: lengths as entered, `null` clears the field, an axis `null` clears that axis, an absent axis is kept; past the limit `model.invariant` rule `range`), statuses as the tool (draft, settled design). `plan.get` returns `reach: [{ setupId, x?, y? }]` (mm) for placed setups on the plan machine (absent when none is placed, so an unplaced plan's result is unchanged); the agent summary shows `placement` and `reach` per placed setup in the project's units. `tools/list` (`--tools all`): 119,990 → 119,910 chars ([llm-api.md](../architecture/llm-api.md#implementation-task-310)); code mode unchanged.
- **Tests:** [`placement.test.ts`](../../src/core/plan/placement.test.ts) (the rules, the DF198 tray and a whole-board cut on a 300 × 200 travel, the arg, the invariant, the hash), [`shape.test.ts`](../../src/core/agent/shape.test.ts) (summary).

## Implementation notes (SP2)

Built 2026-12-04 on a branch (after DF224's deferred tile clipping).

- **Across the axis:** `acrossReach` ([`tiling.ts`](../../src/core/plan/tiling.ts)) intersects DF197's program reach with the placement's (`usableRange − placement`, inlined: `placement.ts` imports tiling), so `overlapSpots` steps the marks into it and `markFindings` checks each tile against its own placement ("…on 300 mm of travel, the stock placed at X 22.8, with 3.5 mm around it"). The DF198 board placed at X 22.8 gets its far mark at X 273 (ring 3.5 mm: 0.5 mark + 3); placed after tiling, the old mark at X 280 gets `markOutsideReach` until the tiling is updated. Unplaced, the Mirror fixture keeps X 8 / 280.
- **Copies follow tile 1** (`tilePlacement`): tiling and the `plan.tilesFollow` hook (`syncTiles`) give tile k tile 1's placement with the along value less k × step (rounded to 0.001 mm); absent when tile 1 is not placed. `plan.setup.update { placement }` on a copy is refused (`plan.tiling`, rule `tiled`, path `placement`): the UI shows the copies' values read-only (SP4).
- **Findings** (`placementFindings`): along the tiled axis tile 1 only, its window clamped to the cut extent as the cut (`outsideReach` with the `fixAt` push, `zeroOutsideReach`), no `stockPastReach` there (later tiles cut the rest); copies none along. Across, tile 1 reports `outsideReach`/`stockPastReach` once; copies (same cut extent and placement) only their own `zeroOutsideReach` (their zero is Witness mark 1).
- `tools/list` unchanged (no description touched).
- **Tests:** [`tiling.test.ts`](../../src/core/plan/tiling.test.ts) § stock placement on a tiled setup (placed before tiling, after tiling, along the axis).

## Implementation notes (SP3)

Built 2026-12-04 on a branch.

- **One check, two callers:** `toolpathReachFindings` ([`placement.ts`](../../src/core/plan/placement.ts)) takes each operation's toolpath extent in the WCS (every move: rapids, arc bulges, drill cycles; `toolpathSpan` of the export's travel check, DF176, [`toolpath/span.ts`](../../src/core/toolpath/span.ts)), puts it back into the setup frame by the work zero and compares it per placed axis with the reach. Warning `outsideReach` on the operation (`planOperationId`, `field: placement.<axis>`; params as SP1's plus `operation`, `min`/`max` the toolpath's extent on the stock, `fixAt` the placement nearest the current one that holds it, absent when the toolpath is longer than the reach): "Facing 1 runs to X 286 mm on the stock; placed at X 22.8 the machine reaches X 277.2: move the stock 8.8 mm left". The toolpath is the tool centre's, so it may differ from SP1's setup-level `outsideReach` (the cut extent, outline + 5 mm): both were shown, each with its own `fixAt`; [the follow-ups](#implementation-notes-sp3-follow-ups) let the current toolpaths decide.
- **Export** (`plan.export`, Run's export): `ExportInput.setup.placement` (`{ at, zero }`) makes `machineChecks` run it over the program's final moves (links included, a resume's operations only), next to `travel`/`workArea`, with or without a connected work zero ([grbl.md § Export checks](../architecture/grbl.md#export-checks)). A warning: the program is still written (Run's pre-flight at the live G54 decides).
- **Plan findings:** `plan.warning.list` runs it on each placed setup's toolpaths that are current in the cache (as the workholding move check; an operation not generated yet is not checked, already-cut ones are left out), named like every plan finding ("Facing 1 (planOp-12) runs to …").
- **Tiles:** each tile is checked with its own placement (copies hold tile 1's across, the derived value along) and its clipped toolpath; an empty tile toolpath is not checked.
- `tools/list` unchanged (no description touched).
- **Tests:** [`placement.test.ts`](../../src/core/plan/placement.test.ts) § SP3 (the rule; the DF198 board faced whole: placed at X 22.8 the export and Plan flag the facing, at its `fixAt` neither does, unplaced nothing). SP2's `tileBand` change (touch-off spots of a deferred operation's floor end where DF224's clip ends) is covered by [`tiling-deferred-spots.test.ts`](../../src/core/plan/tiling-deferred-spots.test.ts); with the old band (the full lead) tiles 2 and 3 were offered the profile's floor 10 mm into their uncut range.

## Implementation notes (SP3 follow-ups)

Built 2026-12-04 on a branch, from SP3's review.

- **One extent decides:** SP1's setup-level `outsideReach` (the cut extent, outline + 5 mm) and SP3's per-operation one (the tool centre's toolpath) could contradict: on the DF198 board faced whole, placed at X 22.8, SP1 asked for X 12 and SP3 for X 14, and at 14 SP1 still asked for a 2 mm move. Now, when every operation of a placed setup that is in its program (not already cut) has a toolpath current in the cache, the toolpaths decide: `plan.warning.list` passes their extent (`toolpathExtent`, the union per axis in the setup frame, touch-off spots included) to `placementFindings` (through `planFindings`' `toolpaths`), which leaves the setup-level `outsideReach` out on those axes and gives `stockPastReach` only on a side neither the cut extent nor the toolpaths pass (the tool's edge cuts past its centre). Until then (an operation not generated yet) the cut extent stands in, as before, next to the per-operation findings of the current ones.
- **One `fixAt` per setup:** `toolpathReachFindings` puts every finding's `fixAt` at the placement nearest the current one that holds all the operations it is given (the setup's current toolpaths in Plan, the program's operations in the export), so two operations past opposite ends never name contradicting placements. When none holds them all, `fixAt` is absent and the message says "the setup's toolpaths (305 mm) are longer than the X reach (300 mm)" (or, for one operation alone longer, "its toolpath …" as before). The DF198 board: placed at X 22.8 Plan shows only the facing's finding with `fixAt` 14; at 14, nothing.
- **Touch-off spots:** the rapid to a tool run's touch-off spot (DF69 `zRef.at`) is in the reach check, on the operation that starts the run (`OperationExtent.touchOff`; param `touchOff` and the message "the touch-off spot of Facing 1's tool run is at X 280 mm on the stock; …" when the spot is what leaves the reach). The export takes the spots its program rapids to (`touchOffSpots` in [`export.ts`](../../src/core/post/export.ts): a tool change that pauses, `toolChangePauses`, with a Z reference; a resume's included). Plan takes the same spots (`touchOffSpots` in [`placement.ts`](../../src/core/plan/placement.ts)): runs split over the setup's operations in the program (already-cut ones left out) where the tool changes, a run's reference its first operation's (none when that one starts no tool run in the plan), every spot but the first run's on the up face (the first tool loaded, `plan.export`'s default); an export with the first tool not loaded may add that one spot.
- **`toolpathSpan`** (and `arcBounds`) moved from `post/export.ts` to [`toolpath/span.ts`](../../src/core/toolpath/span.ts), imported by the export and `plan/commands.ts`; no behaviour change.
- `tools/list` unchanged (no description touched).
- **Tests:** [`placement.test.ts`](../../src/core/plan/placement.test.ts) § SP3 (one `fixAt` over two operations, none when they are longer than the reach; the touch-off spot in the rule, in `touchOffSpots` (a cut run start, a same-tool run joined) and in `exportProgram`, first tool loaded on the up face or not, a second run; the DF198 board: the cut extent's `fixAt` 12 before the toolpaths are generated, only the facing's 14 after, nothing at 14).

## Toolpaths against the travel (DF255)

Hardening DF255 (S2, user report 2026-12-07): a 999 mm facing overshoot on the user's unplaced setup produced a 2296 × 2252 mm program on a 300 × 200 mm machine with no error. Why it was silent: Plan's only toolpath-against-the-machine check (`toolpathReachFindings`, SP3) ran only on **placed** axes; the stock-size `travel` finding looks at the stock, not the toolpath; and the export's `travel` span check was a warning, shown only at export, with the file still written.

Now:

- **Plan, every setup** (`planReach` in [`commands.ts`](../../src/core/plan/commands.ts), with current toolpaths): `toolpathSpanFindings` ([`placement.ts`](../../src/core/plan/placement.ts)) per **unplaced** axis X, Y: error `travel` on an operation whose tool-centre extent (touch-off spot included) is longer than the travel ("Facing 1 spans X 2296.11 mm, 1996.11 mm more than the 300 mm X travel; an overshoot of 0.94 mm (now 999 mm) fits it, or clip it to the work area"), warning `workArea` when only longer than the marked work area; when no operation alone is, the setup's toolpaths together, at setup level, naming the operations at both ends ("one work zero cannot hold them"). A facing's finding is on `strategy.overshoot` with `overshootFits` and `clip` (the axis), so the Strategy group offers the clip ([DF256](plan-v0.1.md#overshoot-clipped-to-the-work-area-df256)).
- **Placed axes:** `toolpathReachFindings`' `outsideReach` becomes an **error** when the toolpath leaves the travel itself, not only the marked work area (param `pastTravel`, "…, 12.8 mm past the X travel; …").
- **Export:** the `travel` span check is an error, and `plan.export` refuses any error of the machine checks with `plan.check` (issues: the findings, path `[operation or setup, field]`), as it refuses a collision ([grbl.md](../architecture/grbl.md#export-checks)).
- **Workholding outside the work area:** not checked. Workholding beyond the reach cannot be hit by the tool there, and an unplaced setup has no machine position for it; noted in the hardening row.
- Z is unchanged (`zReach`, `zHeadroom`).

## Implementation notes (SP4)

Built 2026-12-04 on a branch.

- **Plan, setup inspector:** group **On the machine** right below Work zero (above Links and heights; Tiling stays further down), [`Placement.tsx`](../../src/renderer/src/modes/plan/Placement.tsx): Stock left edge and Stock front edge as optional length fields (placeholder "anywhere", the (i) tips say how each is measured; emptying one sends that axis `null`), the readout "Reach on the stock: X −22.8 – 277.2 mm (right 10.8 mm out) · Y anywhere" (`reachLine`; "The plan has no machine: the reach is not known." without a machine copy), **Take from Run** and **Clear** (both axes, `placement: null`, shown while placed). The sketch's per-field ✕ became emptying the field plus one Clear: an optional field already commits empty as unset, and a ✕ beside every value field would be a new field pattern. Take from Run is enabled while Run's setup (a run job's, else the chosen one) is this setup and its stock corner is known (below); disabled, it is described by "Connect in Run with this plan and setup, home and set X/Y zero …". A tile copy shows its values read-only with "A tile copy follows tile 1's placement …" (SP2 refuses the edit). Read-only plans show the fields read-only and no buttons.
- **Fixes:** in the setup inspector's Findings, a `plan.machine` finding on `placement.<axis>` with `fixAt` (`outsideReach`, `zeroOutsideReach`, setup- or operation-level) offers "Move the stock to X 12 mm" (sets that axis); not on a read-only plan or a tile copy.
- **Plan view:** for a placed setup the plan scene adds `RunScene.reach` ([`reach-outline.ts`](../../src/renderer/src/modes/plan/reach-outline.ts), [`ReachLayer.tsx`](../../src/renderer/src/viewport/ReachLayer.tsx)) on the up face in the WCS: on each placed axis the travel's two ends solid in the grid colour (as Run's travel box), the reach's ends dashed in `--info` where a marked work area narrows the travel (as Run's work area), across the other axis's travel when it is placed too (a rectangle), else across the stock and 10 mm past it; the stock past the reach tinted `--warning` at the tile window's opacity, so the unreachable strip shows.
- **Run, Position panel:** under the DRO, the workholding line and the clearance chip, section "Stock on the machine" ([`StockCorner.tsx`](../../src/renderer/src/modes/run/StockCorner.tsx), [`useStockCorner.ts`](../../src/renderer/src/modes/run/useStockCorner.ts)): "Stock corner at X 30.000 Y 50.000 mm from the travel's left/front ends" and "Planned: X 22.800 mm · Y anywhere", shown once connected, homed, the envelope reported and G54 X or Y moved off 0 (the doc's "Work zero section" is the Position panel's G54 line, which Run has instead of a section). A placed axis more than 0.5 mm off turns both lines into an info notice with "The stock sits 7.200 mm further right than planned: cuts near the X reach may be out of reach." ("tile marks" on a tiled setup). **Save as the setup's placement** stores both axes (one `plan.setup.update`) while the plan is editable and the setup is no tile copy; otherwise "The plan is not editable: the comparison only." (SQ5) or the tile-copy line; once the stored placement equals the corner, "The setup's placement matches.".
- **The computation** is core [`stock-corner.ts`](../../src/core/run/stock-corner.ts): `stockCorner(status, zero) = G54 − zero − travelMin` per axis (`travelRange`, so a forced-origin axis homing to − measures from 0), rounded to 0.001 mm; `placementDrift` with `PLACEMENT_TOLERANCE_MM` 0.5.
- **Agent API:** `run.status.get` takes optional `planId` and `setupId` and returns `stockCorner` for that setup (else the running job's or the alignment step's), absent while it is unknown (not connected, not homed, no envelope, G54 X/Y at 0, an unknown plan or setup). The query keeps `readsDocument: false` (it reads the setup's zero only to derive the corner; a status poll stays out of the stale-write baseline). `tools/list` 119,918 → **119,987** chars (+69: the two args, the summary reworded shorter), [llm-api.md](../architecture/llm-api.md).
- **Tests:** [`stock-corner.test.ts`](../../src/core/run/stock-corner.test.ts), `commands.test.ts` (`stockCorner` from the virtual machine, a moved zero), [`Placement.test.tsx`](../../src/renderer/src/modes/plan/Placement.test.tsx) (fields, clear, readout, Take from Run, tile copy, axe), [`StockCorner.test.tsx`](../../src/renderer/src/modes/run/StockCorner.test.tsx) (lines, notice, save, comparison only, axe), [`reach-outline.test.ts`](../../src/renderer/src/modes/plan/reach-outline.test.ts); the hidden e2e [`stock-placement.e2e.ts`](../../e2e/stock-placement.e2e.ts): typed in Plan, X/Y zero on the virtual machine, saved, the placement equals `G54 − travelMin` and `run.status.get`'s `stockCorner`, Take from Run offered after (`DFYOM_SP4_SHOTS=<dir>` writes captures).
