# Run: surface maps

Status: accepted (v0.5 [RV10](../plans/archive/v0.5-run.md#slices) and RV11, delegation D88; Q227, Q228), RV10 implemented ([§ Implementation (RV10)](#implementation-rv10)), RV11 implemented ([§ The bed map (RV11)](#the-bed-map-rv11), [§ Implementation (RV11)](#implementation-rv11)) · Plan: [v0.5-run.md § 9](../plans/archive/v0.5-run.md#9-surface-probing-stock-and-bed-maps) · Probing: [run-probing.md](run-probing.md) (the cycle runner, the probe check DF143) · Post: [grbl.md § Post-processor](../architecture/grbl.md#post-processor-task-211) · Safety: [run.md § Safety](run.md#safety) · Terms: [glossary.md](../glossary.md) (surface map, Z compensation)

A **stock map** is a grid of heights probed on the stock top, like a 3D printer's bed levelling mesh. With **Follow the surface map** ticked in the pre-flight, the run's program is exported with the map: its Z follows the measured surface, so an engraving, a V-carve or a cut in thin sheet keeps its depth on warped stock. Off by default; the map changes nothing until the user opts in for a run.

## The map

`HeightMap` (`src/core/post/height-map.ts`, headless):

| Field      | Meaning                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `origin`   | The grid's first point (X, Y; work coordinates, mm): its front-left corner                              |
| `spacing`  | The distances between columns (X) and between rows (Y), mm > 0                                          |
| `cols`     | Points along X, 2–30 (the dialog offers 3–30)                                                           |
| `rows`     | Points along Y, 2–30                                                                                    |
| `z`        | The surface's work Z per point, row by row from the front (`z[row × cols + col]`); `null`: not measured |
| `skipped`  | Indices of points left out under workholding ([§ Skipped points](#skipped-points)); their `z` is `null` |
| `workZero` | G54 X, Y (machine coordinates) when the map was taken: the map is in the work frame of that zero        |

Saved with the setup it was taken for: app settings `surfaceMaps`, keyed `<planId>/<setupId>` ([ui.md § Settings](../conventions/ui.md#settings)), with the date, the probe kind and the margin. **Decided:** app state, not the plan file: a finalized plan is not edited by probing, the map is a measurement of today's stock, and per-machine measurements already live there (RV8, RV9). A new map for the setup replaces the old; **Clear map** removes it.

- **Heights are relative.** Only differences matter: the Z0 touch-off of the run decides the absolute level, the map how the surface varies around it. So a map stays valid across tool changes and re-zeroing Z; it does not across a change of G54 **X/Y** (the grid would sit elsewhere on the stock): [§ Refusals](#refusals).
- **Bilinear interpolation** inside a cell from its four corners; the map's **range** is max − min over its points.

## Probing a map

Run navigator › Probing › **Map stock surface…** (with a plan and a setup chosen; connected; disabled while a job runs) opens an end-placed dialog, the 3D view beside it visible:

1. **Area:** the setup's stock top inset by a **margin** (default 5 mm, at least the probe's radius plus 1 mm, so no point lands on an edge), in the setup's work coordinates.
2. **Grid:** **Columns × Rows** (default 5 × 4, each 3–30; the larger side of the stock gets more points) or **Spacing** (one value, the counts follow); the dialog shows the spacing, the count and a time estimate (each point: the move, the probe at the seek feed, the retract).
3. **Probe settings:** the probe kind from Machine settings (any kind; the text says the clip needs a conductive top, aluminium or a foil, and that wood or MDF needs a 3D probe, Q220), **Clearance** between points (default 2 mm, the probe's `retract`), **Search depth** (default 5 mm below the last contact, 25 mm for the first point).
4. **Workholding:** each point's path (the move at the travel height and the probe to its full depth) goes through the [workholding guard](run-workholding.md#the-guard); a point whose path comes within the margin of an item is **skipped** (listed: "3 points skipped under Toe clamp 1"). With the guard off (not homed, no G54, no items) no point is skipped.
5. **Probe check:** the Map button waits for the [probe check](run-probing.md#probe-check-df143) like every probing action, and shows the probe input beside it.
6. **Map:** the user puts the bit above the first point (front left; the dialog says where) within the search depth of the top. **Map surface** probes the points one by one, each a `run.machine.surfacePoint` job (the dialog is the confirmation; a real machine's map is confirmed once more). **Decided:** one job per point, not one job for the map: a failure or a Stop leaves every point measured before it in the dialog without a partial result channel, and the heat map fills as each job ends. Points go in **serpentine order** (row by row, alternating direction) so each move is one cell.

Per point (`probeSurfacePoint`, `src/core/run/surface-probe.ts`): up to the travel height if lower (a rapid along Z only: the travelled path), then across to the point at the travel height with **`G38.3`** (an unexpected contact stops it without an alarm: the map stops, "The probe touched something on the way to point 7…"), then **`G38.2` down** through the shared runner (the seek, one slow re-probe at 1 mm back-off, the retract by the clearance). The **travel height** is the job's start Z for the first point, then the last contact plus the clearance. The search depth is cut by the travel's bottom (the runner's travel rule) and stops 1 mm above the [floor](#uses) (RV11).

- **A failed point** (no contact: `ALARM:5`, recovered by the runner; an unexpected contact; an error) stops the map and **keeps the measured points**: the dialog shows the partial map with the failed point marked and **Retry from there** (it probes the missing points only, in the same order). A partial map is saved but cannot be followed.
- **Stop** (the footer's Stop or the dialog's Stop map) is the job's abort (feed hold and reset); the points measured so far are kept as after a failure.
- The heat map ([below](#heat-map)) fills point by point while the job runs.

### Skipped points

A skipped point's height is **filled** from its measured neighbours (the mean of the measured or already filled points among its eight neighbours, repeated until every skipped point has a value) when the map is used; the heat map shows them hatched with "filled". A map whose points are all skipped cannot be used. The program does not cut under a clamp anyway (the export's workholding check refuses it), so a filled point only shapes the cells next to it.

### Heat map

The map as a grid of cells coloured from the lowest (cool) to the highest (warm) point, with the min, the max and the **range** in the project unit, the probed count ("18 of 20 points"), the date and the probe kind. The colours are the data-viz sequential ramp (not the accent); each cell has its value as a title and the grid is a `role="img"` with a text alternative (min, max, range, points). A range over the follow limit is marked with the refusal's text.

## Following the map

The run pre-flight shows **Follow the surface map** (a checkbox, **off by default**, per pre-flight) when the setup has a map, with the map's date, range, point count and the largest |dz| the program gets. Ticked, `run.job.check` and `run.job.start` take the map (`surfaceMap`), and the run's program is the plan's program exported with it (`ExportInput.heightMap`, as a resume uses `resumeFrom`). The soft-limit and work-area checks run on the compensated program. **Plan programs only** (Q227): an external gCode file never gets the box (a file DFYOM did not write cannot be re-exported).

The compensation (`applyHeightMap`, in the export between the blocks and the post):

1. **Which moves:** every move with an end below the **clearance height** (the setup's links plane) in the setup frame. Moves with both ends at or above it, the clearance moves themselves and the tool-change moves are written as they are: **a rapid above the safe height is never lowered** (nor raised).
2. **Arcs** among them stay arcs (hardening [DF220 A4](../plans/proposal-arcs.md#slices-priority-order), AQ6): each is split into equal **helical sub-arcs** about the same centre, each no longer along the arc than the max segment and no more than a quarter turn, with Z linear along the sweep from the map at both ends. Over a sloped map the arc bulges off its chord, where the surface is not the straight interpolation of its ends: so each piece's sagitta is also capped at 0.002 mm divided by the map's steepest slope (the largest height step between neighbouring points over their spacing, on X and Y combined). That keeps the Z error along the path within 0.002 mm of chords' (the twist of a cell adds the same error to both). On real maps (slopes of a few thousandths) the cap does not bind. Until A4 arcs were linearised into chords of at most 0.002 mm sagitta, about ten times the lines.
3. **Splitting:** each line (feed or rapid) among them is split into equal segments no longer, in X/Y, than the **max segment**: half the smaller spacing, at most 2 mm (Q227). Vertical moves stay one segment.
4. **The offset** at each segment end: `dz(x, y) = h(x, y) − h(x₀, y₀)`, where `h` is the bilinear map and (x₀, y₀) the **touch-off spot** of the move's tool run ([z-reference.md](z-reference.md#touch-off-spot)): the Z0 the operator sets there stays exact, and every other point moves with the surface around it. A point below the clearance gets `z + dz`; the interpolated Z between a clearance point and a cut point is offset like any other below the clearance.
5. **Beyond the grid:** the grid sits a margin inside the stock, but profiles and facings reach past it, so up to **one cell** (one spacing) outside the grid the map is extrapolated linearly from its edge cell (exact for a tilt); further out is refused.

**The scratch outline** (SO6, [proposal-scratch-outline.md § Depth and Z](../plans/proposal-scratch-outline.md#depth-and-z)) follows the same map: its dialog offers **Follow the surface map** when the setup has one (ticked when the map is complete) and sends it with the quick cut's check and start ([run-quick-cuts.md § Scratch an outline](run-quick-cuts.md#scratch-an-outline)); the program has no touch-off spot, so it is anchored at X0 Y0.

The export's result carries what the pre-flight shows: the max |dz|, the range, and the number of moves split (`SurfaceSummary.split`: lines and arcs written as more than one piece).

### Refusals

`run.surfaceMap` (an error with one issue; the pre-flight shows its message instead of the soft-limit result, Start run stays disabled until the box is unticked or the cause fixed):

| Rule         | When                                                                                             | Message (shortened)                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `incomplete` | A point (not skipped) has no height                                                              | "The map is incomplete (12 of 20 points): Retry from there or map again."               |
| `zero`       | The live G54 X or Y differs from the map's by more than 0.01 mm, or the map is of another setup  | "The work zero moved since the map was taken: map the surface again."                   |
| `range`      | The map's range exceeds the **follow limit** (app setting, default 1 mm, 0.1–5 mm)               | "The surface varies by 1.42 mm, more than the 1.00 mm limit: check the stock or raise…" |
| `outside`    | A compensated move lies more than one cell outside the grid                                      | "The program leaves the mapped area at X 120.0 Y 3.0: map a larger area."               |
| `anchor`     | A tool run's touch-off spot (X0 Y0 for a run without one) is more than one cell outside the grid | "The touch-off spot X 150 Y 40 is outside the map."                                     |
| `clearance`  | The largest dz reaches the clearance height (links would be at or below the surface)             | "The surface rises 6.0 mm above Z0 here, above the clearance height."                   |

**Follow limit** (`surfaceMapMaxRange`, Settings › Run): a range over it is refused rather than compensated, because a large range usually means a mis-probe (a chip, a missed contact), a loose stock, or stock too warped to hold; the plan's "warn over 3 mm" became this refusal with a lower default (the user raises it deliberately).

**Decided:** the export's workholding check runs on the plan's moves, before compensation; a compensated move differs from them by at most the follow limit in Z (1 mm by default), below the guard's margin (2 mm).

## Virtual machine

The virtual operator's stock surface: when a map is probed on the virtual machine, the host lays a **tilted height field** over the stock top (the probe scene's `heightField`, [grbl.md § Probe scene](../architecture/grbl.md#probe-scene-rv3)) at the work Z0 of the live G54 (or the virtual stock's top), tilted `VIRTUAL_TILT` = 0.004 in X and −0.002 in Y (about 0.4 mm over 100 mm), so the map shows a range and the compensation does something visible. It is taken away after the job, like the plate.

## The bed map (RV11)

A **bed map** is the same grid probed on the bed (the spoilboard, or a fixture plate that stays on the machine) once, in **machine coordinates**, and kept with the machine: it is reused by every later job and session until it goes stale or is cleared (Q228 (1)). Unlike a stock map it does not belong to a setup or a work zero.

### Taking it

Run's **Machine settings** (a dock tab since [DF228 RL8](run-layout.md#implementation-rl8)) › **Bed map** shows the saved map (grid, range, date, and why it is stale or old) with **Map bed…** and **Clear**. Map bed… opens the [stock map's dialog](#probing-a-map) in bed mode (title "Map bed"); it needs a library machine, a connection and a **homed** machine (positions before homing mean nothing). What differs from a stock map:

- **Area:** the marked [work area](run.md#work-area-rv7) (its margin in) as the controller reports it while homed, else the travel; inset by the dialog's margin; in machine X/Y.
- **No skipped points:** the bed has no setup to guard; the dialog asks for a clear bed ("Take clamps and fixtures off the bed"). The move across is still `G38.3`, so a forgotten clamp stops the map ([§ Probing a map](#probing-a-map)).
- **Stickout:** an optional field, the length below the spindle nose of what touches the bed (the bit, or the 3D probe), prefilled with the stickout of the tool the workholding guard assumes ([run-workholding.md](run-workholding.md)) when a plan's setup is chosen. It lets the floor follow a tool of another length ([below](#uses)).
- **Probing** is the stock map's, one `run.machine.surfacePoint` job per point with `bed: true`: the job's floor leaves the old bed map out (it is being replaced) and keeps the spoilboard estimate. The heat map, partial maps, Retry from here, Stop and Clear are the stock map's.

**Saved** in app settings `bedMaps`, keyed by the library machine id ([ui.md § Settings](../conventions/ui.md#settings)): the date, the probe kind, the margin, the grid (machine X/Y), the contacts' **machine Z** (`null`: not measured), the stickout when given, and what makes it stale: the **homing** it was taken after (the controller's travel, pull-off and homing mask), the **work area** bound then (or none) and the date of the machine's [homing repeatability](run-machine.md#homing-repeatability-rv8) result then (or none). A new bed map replaces the old one.

### Stale and old

A bed map is a measurement in machine coordinates, so it holds only while homing puts the machine where it was:

| State     | When                                                                                                                                                                                                                                                                                                          | Effect                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Stale** | The controller's travel, pull-off or homing mask differs from the map's (`homing`); the work area bound differs (`workArea`: re-marked, often because a switch moved); a homing repeatability test newer than the map failed (`repeatability`: homing does not repeat within the map's accuracy, plan item 6) | Not used: no floor from it, no "Compensate with the bed map"; the Machine group says why and offers Map bed… again |
| **Old**   | Older than the **bed map age** (`bedMapMaxAge`, Settings › Run, default 30 days, 1–365): spoilboards move with humidity and get surfaced                                                                                                                                                                      | A warning in the Machine group and the pre-flight; still used                                                      |

Not homed: not used (nothing to compare), shown as "home to use it". **Decided:** a passing repeatability test after the map leaves it valid, since it confirms the homing it relies on.

### Uses

Q228 (1): the bed map is the **floor** for every probe, and followed only when the user ticks it for a thin sheet. Thick stock does not follow the bed, so it is never applied automatically.

1. **The floor** ([plan § Never into the bed](../plans/archive/v0.5-run.md#never-into-the-bed)). The renderer sends a real (serial) connection a floor (`run.machine.floor`, UI only, moves nothing) whenever the connection, the homing, the bed map or the guard's tool changes; the host applies it while homed to every probe cycle: Probe Z, the X/Y routines and Set X/Y zero, the repeatability target, map points. The floor at X/Y is, in this order:
   - the bed map's bilinear height there (clamped to the grid's edge outside it), raised by the guard tool's stickout minus the map's when both are known (a longer tool touches the bed higher);
   - else the **spoilboard top** estimated from the machine's `noseToTable`, `spoilboardThickness` and pull-off for the guard tool's stickout (as [Z headroom](../architecture/grbl.md#z-headroom-hardening-df68) does): MPos Z = stickout + spoilboard − nose to table − pull-off;
   - else none (the travel, as before).

   The cycle runner keeps **1 mm above** it: a Z probe down is cut to stop 1 mm above the floor under it, and refused before moving when less than 1 mm is left (`run.travel`, rule `floor`: "The bed is 0.6 mm below the probe here: no room to probe down. Raise Z or check the bed map."); an X/Y probe or a `G38.3` positioning move (the routines' step down beside the stock, a map point's move across, the repeatability descent) whose path comes within 1 mm of the floor is refused before it is sent (same rule: "The probe would go within 1 mm of the bed…"). **Decided:** without a known stickout the bed map is used as it is, valid for the probe that took it; the Machine group says which stickout the floor assumes.

2. **Compensate with the bed map** in the run pre-flight: a checkbox (off by default, per pre-flight) beside **Follow the surface map** (ticking one unticks the other) when the machine has a bed map that is complete, not stale, and the machine is homed. The map is moved into the run's work frame (its X/Y minus the live G54 X/Y) and followed exactly as a stock map ([§ Following the map](#following-the-map)): heights relative to the tool run's touch-off spot, the same segments, refusals and follow limit. Meant for thin sheet laid flat on the bed: its top follows the bed, so the cut's depth below the top (and a through-cut's depth into the bed) stays even.

**Not here (recorded):** checking a through-cut's depth against the real bed under the part without compensation, and an absolute floor check of the run's own moves: both need the tool tip's height in machine Z, which a Z touch-off on the stock does not give (a tool setter would; later). Following the bed for thick stock (Q228 (2)) and a flatness-only report (Q228 (3)) are not offered.

### Virtual machine (bed)

On the virtual machine a map point with `bed: true` probes a **warped bed**: a height field over the whole table (`VIRTUAL_BED`: a tilt of 0.0005 in X and −0.0003 in Y about the travel's centre plus six seeded bumps of up to ±0.1 mm, a range of about 0.5 mm over an 800 × 600 travel), at the virtual stock's bottom when one is laid, else 20 mm below the first point's start; kept for the connection so a second map reads the same bed. In a simulation the map reads the simulation's one bed instead: flat at the laid stock's bottom without practice errors, this warped bed there with them ([run-simulation.md § Implementation (SM8)](run-simulation.md#implementation-sm8)); `e2e/run-bed.e2e.ts` turns practice errors on. **Decided:** the renderer sends no floor to the virtual machine (its bed is laid by the first bed point, so a saved map need not match it); the floor is tested in core and the host directly.

## Not here

Compensation of external gCode files (Q227 (2)), compensation in the sender, an agent tool (Q229: `run.machine.surfacePoint` is UI only; `run.job.start` takes `surfaceMap` from any source like its other arguments, so an agent on the virtual machine can follow a map it was given).

## Implementation (RV11)

- **Core:** `src/core/run/bed-map.ts` (`bedMapStamp`, `bedMapState` with `BED_MAP_AGE`, `FloorSetting`, `floorSetting`, `floorFunction`, `spoilboardFloorZ`, `bedFollowMap`, `bedMapComplete`, `VIRTUAL_BED`, `virtualBed`); the floor in the cycle runner (`ProbeFloor`, `FLOOR_MARGIN`, `floorHit`, `floorRefused` in `probe-cycle.ts`) and passed through `probe-routines.ts`, `homing-repeatability.ts` and `surface-probe.ts`; the host action `floor` (`FloorSettingSchema` in `host/protocol.ts`, applied by `floorOf` while homed) and the command `run.machine.floor` (UI only, no agent tool); `surfacePoint`'s `bed: true` (the virtual warped bed, the old map out of the floor).
- **Renderer:** `useBedMap.ts` (`useBedMap`: the record, its state and the guard tool's stickout; `bedFollowArg`; `useProbeFloorSync`, mounted with the jog guard sync), `SurfaceMapDialog.tsx` bed mode (`bedMapOpen` in the run store), `BedMapSummary` in `MachineSettingsGroup.tsx`, the pre-flight's Compensate checkbox in `RunDialogs.tsx` (the follow kind in the check key; the map re-moved when G54 changes), `machineBed` in `plan-info.ts`, the `floor` rule's text in `machine-state.ts`; settings `bedMaps` (`BedMapRecordSchema`, a null entry removes) and `bedMapMaxAge` (Settings › Run).
- **Tests:** `bed-map.test.ts` (the floor in every cycle kind: Z cut, refused, X/Y path, routine, repeatability, map point; a map on the warped virtual bed within 0.005 mm; the floor recovers a miss; stale rules; stickout offset; spoilboard estimate; the follow map), `host.test.ts` (bed points on the virtual bed, the floor refuses Probe Z, cleared), `SurfaceMapDialog.test.tsx` (bed mode over the travel in machine X/Y, saved per machine with the homing, stale on another pull-off, Clear, Compensate passes a map without setup in G54's frame; axe), `e2e/run-bed.e2e.ts` (hidden: practice errors on, map the bed → relaunch → a thin-sheet run compensated to its end, more lines than the plain program).
- **Waits for the user:** the user's spoilboard mapped on the real machine.

## Implementation (RV10)

- **Core:** `src/core/post/height-map.ts` (`HeightMap`, `checkHeightMap`, `filledHeights`, `mapHeight`, `applyHeightMap`, `maxSegmentOf`, `HEIGHT_MAP_DEFAULTS`); `ExportInput.heightMap` and `ProgramExport.surface` in `src/core/post/export.ts`; `PlanExportOptions.heightMap` in `plan-export.ts`; `src/core/run/surface-probe.ts` (`surfaceGrid`, `serpentine`, `pointsFor`, `probeSurfacePoint`, `mapEstimateSeconds`, `VIRTUAL_TILT`, `SURFACE_DEFAULTS`); the job `run.machine.surfacePoint` and the host action `surfacePoint` (`src/core/run/commands.ts`, `host.ts`); `surfaceMap` on `run.job.start`/`run.job.check` (`job.ts`: `SurfaceMapSchema` parsed by `followMap`, the zero check `surfaceMapZero` in `surface-probe.ts`; `run.job.check`'s result gains `surface`). The argument is `unknown` in the tool schema, so `tools/list` grew by 32 characters only (113,078 → 113,110 of 120,000); a malformed map is `input.malformed`.
- **Renderer:** `SurfaceMapDialog.tsx` (the layout, the skipped points through `moveGuard` (a contact other than the stock top on the path down the first point's search depth), the per-point loop, `surfaceMapKey`, `followArg`), `SurfaceHeatMap.tsx` (an SVG grid on an oklch sequential ramp, filled points hatched), the navigator button (Probing, with Set X/Y zero's gate; not without a plan), `surfaceMapOpen` and `followSurface` in the run store (reset whenever the pre-flight opens or closes; `checkRun`/`startRun` pass it as `surfaceMap`, `PreflightCheck.surface`), the pre-flight checkbox in `RunDialogs.tsx` (a refusal shows as the check's failure, Start run disabled); settings `surfaceMaps` (`SurfaceMapRecordSchema`, a null entry removes) and `surfaceMapMaxRange` (`SURFACE_MAX_RANGE`, Settings › Run) in `src/shared/settings.ts`. **Decided:** the dialog does not require homing (the probe moves are relative to the contact and `G38` stops on contact); the skip check needs the guard on, which does.
- **Tests:** `height-map.test.ts` (interpolation, extrapolation, filling, segment length, arcs split into helical sub-arcs with the error oracle against chords (DF220 A4), rapids above the clearance untouched, `dz = 0` at the touch-off spot, every refusal, a golden `__golden__/height-map-engraving.nc`), `surface-probe.test.ts` (a grid on the emulator's tilted height field within 0.005 mm in serpentine order, a missed point recovered, an unexpected contact on the way), `host.test.ts` (points on the virtual stock's tilted top), `commands.test.ts` (`run.job.check` with a map: the followed program and `surface`; another G54, another setup, a malformed map and a file refused), `surface-follow.test.ts` (the oracle: a compensated engraving streamed on the emulator over a tilted height field keeps its depth below the real surface within 0.02 mm, checked on the trace), `SurfaceMapDialog.test.tsx` (the grid, the probe check, serpentine order and travel heights, saved per setup, heat map, Clear map, a failed point and Retry from here, the pre-flight's Follow off by default then passed to check and start; axe), `e2e/run-surface.e2e.ts` (hidden: map on the virtual machine without a simulation, its tilted top, [run-simulation.md § Implementation (SM5)](run-simulation.md#implementation-sm5) → follow → the run ends; the streamed Z varies).
- **Waits for the user:** a map on the user's real stock (a conductive top or a 3D probe, Q220).
