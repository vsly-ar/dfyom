# Run: quick cuts

Status: accepted (user request 2026-12-02, hardening [DF219](../plans/archive/log-2026-12.md#df219); the choices below were delegated), implemented ([§ Implementation](#implementation)); the panel is the Run dock's Quick cuts tab ([run-layout.md § 3.2](run-layout.md#32-what-goes-into-the-dock)) · Rules: [run.md § Safety](run.md#safety) · Post: [grbl.md § Post-processor](../architecture/grbl.md#post-processor-task-211) · Guard: [run-workholding.md § The guard](run-workholding.md#the-guard) · Precedent: [run-calibration.md](run-calibration.md) (a program DFYOM generates in Run mode) · Terms: [glossary.md](../glossary.md) (quick cut, surfacing, peck drilling, helical boring, ramp entry)

A **quick cut** is a small machining operation run straight from Run mode, with no project or plan: surface an area of the stock or the spoilboard, drill one hole, cut one straight line. It is what a sender's "surface the work area" tool does, with DFYOM's post, checks and stop paths.

## Goals and not goals

- **Goals:** three cuts (surface, drill, line) generated in core from a few fields; the tool in the spindle (a library tool or a typed diameter) with feeds from its preset or the feeds and speeds suggestion; a preview in the Run 3D view and a summary before Start; every run check of a gCode file run ([run.md § 4](run.md#4-before-a-real-run-streams)) plus the safe height clamped to the machine's top; the workholding guard on the path when a plan's setup is shown.
- **Not goals:** pockets, profiles, text or anything that needs a drawing (that is Design and Plan); several tools; saving quick cuts in a project; a resume of a stopped quick cut (it is short: run it again); agents (Q50: UI commands only, `agentTool: false`, as the calibration cut).

## The cuts

All coordinates are **work coordinates** (G54, Z0 = the surface the user zeroed Z on), lengths in the Run unit (mm or inch, `useRunUnits`); the commands take mm.

### Surface an area

Faces a rectangle flat at a depth below Z0: a stock top, a spoilboard, a warped board.

| Field                   | Meaning                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Corner 1, 2**         | Two opposite corners (X, Y). "Here" fills a corner from the spindle's current work X/Y (the quick pick: jog to one corner, Here, jog to the other, Here). Any order: the rectangle is their bounding box.                                                                                                   |
| **Depth**, **per pass** | Total depth below Z0 and the stepdown; passes at `−min(k × step, depth)`, the last one at the depth.                                                                                                                                                                                                        |
| **Stepover**            | % of the tool Ø, 10–90 (default 40).                                                                                                                                                                                                                                                                        |
| **Pattern**             | **X raster** (rows along X, stepping +Y), **Y raster** (rows along Y, stepping +X), **Spiral** (rectangular, outside in).                                                                                                                                                                                   |
| **Direction**           | **Climb**, **Conventional** or **Both ways** (zigzag: every row cut, the fastest, half climb and half conventional). Rasters climb/conventional cut each row one way and return above the material; the spiral goes clockwise (climb) or counter-clockwise (conventional), Both ways is not offered for it. |

**Decided:** the **cut covers the rectangle exactly**: the tool's edge reaches its sides, so the centre path is the rectangle inset by the tool radius. To face past a board's edge, draw the rectangle past it. A rectangle narrower than the tool on a side is refused (`tooNarrow`). Rows are spaced evenly at no more than the stepover, the first and last on the inset's edges, so nothing is left between rows or at the far side.

**Climb, for a clockwise spindle (`M3`):** the uncut material on the cutter's right. X raster climb rows go −X (the uncut side +Y on the right), conventional +X; Y raster climb rows go +Y, conventional −Y. A one-way row returns at the **pass top + 1 mm** (the level the previous pass left, above the uncut next row), then plunges at the plunge rate.

### Drill a hole

One hole at X, Y ("Here" fills them) to a depth.

- **Peck drilling** (`peck`): **Peck** depth (default the tool Ø, at most the depth) and **Retract** height above Z0 (the R plane, default 1 mm). Feeds down one peck at the plunge rate, rapids up to the R plane to clear chips, rapids back to 0.5 mm above the last depth (the post's `PECK_CLEARANCE`), and the next peck; the hole is the tool's Ø. For a drill or an end mill that cuts at the centre.
- **Helical boring** (`helix`): **Hole Ø** (more than the tool Ø by at least 0.1 mm; more than 2 × the tool Ø leaves a core, warned) and **Pitch** per turn (default 0.5 mm, at most the tool Ø / 2). From the R plane at the centre the tool feeds out to the helix radius `(hole − D) / 2`, descends in half-circle arcs (G2/G3, each turn by the pitch) to the depth, makes one full circle at the depth (a flat floor), feeds back to the centre and rapids up. Climb = counter-clockwise (G3: the wall is on the right), conventional = clockwise. The arcs' centre feed is the feed at the cutting edge scaled by `r_helix / (r_helix + r_tool)` (as the plan's inside arcs, DF166 R1), not below the lower of the feed and the plunge rate. End mills only (a drill cannot cut sideways): `notEndMill`.

### Cut a straight line

A slot of the tool's width from **A** to **B** ("Here" fills either), **Depth** and **per pass**.

- **Plain:** plunge at A at the plunge rate, feed to B, plunge, feed back to A, and so on (each pass one way, alternating): every pass at a level.
- **Ramped entry** (checkbox): each level ramps down along the line instead of plunging (A → B down to the first level, B → A down to the next, …), then one flat pass back at the full depth cleans the last ramp's slope. A ramp steeper than 1:10 (≈ 5.7°) goes at the plunge rate, a flatter one at the feed. A line shorter than the tool Ø with a ramp is refused (`tooShortToRamp`: plunge instead).

### Scratch an outline

The `outline` kind (scratch outline SO2, [proposal-scratch-outline.md](../plans/proposal-scratch-outline.md), accepted): **one pass at a shallow depth along given tool-centre paths**, a visible witness line that shows where the program thinks the stock or the part is. It is not a segment of the Quick cuts panel: the scratch dialog (setup change and Run › Probing, SO4–SO5) builds its paths in core (`scratch-outline.ts`: the stock loop inset so the groove lies 1 mm inside the edges, the part loops offset outward into the waste) and checks and runs it as a quick cut.

| Field     | Meaning                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Paths** | Up to 200 tool-centre polylines (work X/Y, at least 2 points each); **closed** ones return to their first point; an open one is a run clipped at the stock's edges |
| **Depth** | 0.02–1 mm below the top, one pass (no stepdown); the scratch dialog's default 0.1 mm, 0.004 in in an inch Run unit                                                 |
| **Top**   | Optional work Z of the stock top (default 0): the cut, the retract and the safe Z count from it (Z0 on the spoilboard: the scratch dialog passes `−zeroLevel`)     |

- **Moves:** per path, a rapid at the safe height to above its first point, down to the retract level, a **plunge** at the plunge rate to the depth, feeds along the points at the feed (a closed path back to its start); the next path lifts to the safe height, rapids over and plunges again. Every feed is `plunge` or `cut` (DF225 R2).
- **Tools:** besides the end mills, a **V-bit** (`chamferMill`, its included angle and flat tip) and a **tapered ball** (`taperedBallEndMill`, ball Ø and angle per side) for this kind only; the other kinds refuse them (`toolType`). A drill cannot cut sideways (`notEndMill`); a V-bit without its angle or a tapered ball without its shape is refused (`toolShape`).
- **Summary:** "Outline 57.8 x 37.8 mm, 0.1 mm deep" (the paths' extent), one pass per path, and the **groove** width at the face at the depth (`toolGrooveWidth`: V-bit `dt + 2d·tan(α/2)`, ball `2√(d(D − d))`, flat `D`, bull nose its flat plus the corner's chord, tapered ball as in [tapered-ball-nose.md](tapered-ball-nose.md#the-tool)).
- **Feeds:** the spec takes them as typed; the scratch dialog fills them with `scratchFeeds`: the calculator's feed at the scratch's cut (`scratchEngagement`: a V-bit's chamfer or a tapered ball's taper at the depth, any other end mill a slot the depth deep) **capped at the tool's preset feed**, the preset's spindle speed and plunge rate (SOQ9: still a cut the tool takes if the Z zero is millimetres low).
- **Keep-outs:** the scratch dialog splits the paths at the workholding and placed bed bolts before the check (`skipKeepOuts`, one `skipped` note per item); the gaps are ordinary lift–over–plunge moves.
- **Checks:** the kind goes through `run.quickCut.check` and `run.quickCut.start` unchanged (the travel and work-area findings, homed, work zero set, the safe height clamped, the workholding guard in the UI).
- **Surface map (SO6):** `run.quickCut.check` and `run.quickCut.start` take an optional `surfaceMap` (the setup's stock map record with its `setupId`, `workZero` and the follow limit `maxRange`, as `run.job.check`'s, [run-surface.md § Following the map](run-surface.md#following-the-map)) for this kind only (another kind: `run.surfaceMap`, rule `outlineOnly`). The program goes through `applyHeightMap` between its blocks and the post, as the run export: every move below the safe height split into the map's segments and offset by `h(x, y) − h(0, 0)`, anchored at the **work zero X0 Y0** (a quick cut has no touch-off spot; the operator zeroes Z where the work zero is). Refused as a run's: `zero` (the live G54 X/Y moved from the map's; the check without a live machine skips it, the start always has one), `range`, `outside`, `anchor`, `clearance`, `incomplete`. The summary gains `surface` (the largest \|dz\|, the range, the moves split); the guard and the time read the planned path (the map moves Z by at most the follow limit, below the guard's margin).

## Tool and feeds

- **The tool:** a **library tool** (Select, `library.tool.list`: flat, bull nose and ball end mills and drills; a chamfer mill or tapered ball is not offered here, only for the [outline](#scratch-an-outline)) or **Diameter** typed ("Other tool"). The generator needs only the diameter, the type (end mill or drill) and, when known, the flute length (a depth over it is refused, `fluteLength`). **Decided:** the Run store's spindle tool (Q189, the plan's) is not used: a quick cut has no plan, and the tool in the spindle is what the user names here.
- **Feeds:** **Spindle** (rpm), **Feed** and **Plunge** (mm/min or in/min). They belong to the tool, the material and the kind of cut (drill, a deep hole, or a sideways cut), [below](#whose-feeds-alpha-uxr13); **Suggest feeds** asks the feeds and speeds calculator (`feedsSpeeds.suggest`) with the tool, a **Material** class (the plan's stock on the machine until the user chooses another; softwood without a plan, alpha UXR13) and the cut's engagement (surface: stepover; drill: drill with its depth ([deep holes](../architecture/feeds-speeds.md#drills-uxp1) run slower), or helix with the pitch; line: slot) and the machine (its clamps: the plan's, without a plan the one chosen in the navigator; a plan's machine that is not in the library, or no longer, counts with the plan's own copy of its values, DF1509), and fills what it suggests. A typed tool has no suggestion: the user types the feeds. Without a machine **Suggest feeds** is disabled with a "No machine" chip (DF1497): the calculator would know no spindle limit and answer 97 000 rpm for a 1 mm end mill; the scratch outline does the same, its fill keeps to the tool's preset then, and Scratch says when the feeds are missing ("No feeds") and runs with typed ones.
- **Spindle control:** the connection's machine (`spindle.control`): `gcode` starts it with `M3 S…` and the post's spin-up dwell; `manual` pauses with "Set spindle to N rpm" first and "Stop the spindle" at the end, and the panel shows **Continue** (as the calibration cut).

- **Number fields (DF1475):** the inspectors' quantity field, with its adjust steps, expressions and units ([field step model](../conventions/inspector-layout.md#step-assignment-per-field)). A typed value counts on Enter or when the field is left; an adjust step at once. While a field's text does not read, Preview and Start wait. A stepped feed is the user's own, as a typed one.

### Whose feeds (alpha UXR13)

A small end mill must never cut on the feeds of the large one chosen before it.

- **Choosing a tool** drops all four values: Spindle, Feed, Plunge and "per pass". They fill from the tool's preset for the **Material** shown, else from its preset for any material, never from another material's; what the preset does not say comes from the calculator, the same call as **Suggest feeds**, once the machine is chosen: without one it knows no spindle limit.
- **No answer**, or no machine yet: the field stays empty and says "Not set", and Start waits for it. Suggest feeds shows why the calculator refused, and waits for the machine too (DF1497).
- **Typed values stay:** a value typed after the tool was chosen is not filled over, also when the material changes. Choosing a tool and Suggest feeds replace it.
- **Changing the Material** (or the plan's stock on the machine) or the machine, or going between Drill and the other cuts, fills the untyped values again in the same way.
- **Other tool:** the feeds of the library tool chosen before are dropped too; the user types them.

## The program

`quickCutProgram(spec, context)` (`src/core/run/quick-cuts.ts`, pure, headless) validates the spec, builds a `MachiningProgram` (one `toolChange` block for the tool already in the spindle, no pause; `spindle`; rapids, feeds and arcs) and posts it with the GRBL post (`postGrblLines`, `firstToolLoaded: true`), so the header, units, modal state, spin-up dwell, the end retract, `M5` and `M30` are the plan exports' ([grbl.md](../architecture/grbl.md#output-dialect)). The header's program line reads "Quick cut: surface 120 x 80 mm", its setup line "Run mode quick cut".

- **Safe height:** **Safe Z** (default 5 mm above Z0) is the program's clearance height: the start, the moves between passes and the end. It is **clamped to the machine's reachable top** (`machineTopZ` of the controller's envelope less the G54 Z, as Go to since DF214): the summary says "Safe Z lowered to 3.2 mm: the machine's top". A top lower than 1 mm above Z0 is refused (`noClearance`: "The spindle cannot rise 1 mm above Z0 here: raise the Z zero or shorten the tool").
- **Moves:** every cut starts with a rapid at the safe height to above its first point and a rapid down to the **retract** level (1 mm above Z0, at most the safe height), then feeds; nothing rapids below a level already cut + 1 mm (the 0.5 mm of a peck excepted).
- **Summary** (`QuickCutProgram.summary`): what is cut ("Surface 120 x 80 mm, 2 passes to 1 mm", "Hole dia 8 mm, 12 mm deep, helix", "Line 40 mm, 3 passes to 3 mm"), the extent of the tool (its edge, work X/Y, min and max), the bottom Z, the safe Z used, the passes, the line count and the **time** (feeds at their rate, rapids at the machine's max rates when known, each dwell).
- **Warnings** (shown, the cut may run): `core` (a helix hole over 2 × D), `safeZClamped`, `throughStock` (the bottom reaches the stock's thickness when a plan's setup is shown: "Cuts 0.5 mm into the spoilboard"), `drillPeck` (a peck deeper than the tool Ø for an end mill).
- **Refusals** (`input.malformed`, one issue each, the panel shows them at the field): every number finite and in range (diameter 0.1–50 mm, depth 0–100 mm, step > 0, stepover 10–90 %, feeds > 0, rpm > 0); `tooNarrow`, `zeroLength` (A = B, or an outline path without length), `holeTooSmall`, `notEndMill`, `pitch`, `fluteLength`, `tooShortToRamp`, `noClearance`, `toolType` (a V-bit or tapered ball outside the outline), `toolShape` (its angle or taper missing), more than 200 000 lines (`tooLong`: a smaller stepover on a large area).

## Checks and Start

`run.quickCut.check { cut }` (effect, `machine: false`) builds the program and, while connected and homed, the soft-limit and work-area findings of the program text at the live G54 (`fileSoftLimits`, as a file run); it moves nothing. `run.quickCut.start { cut }` (job, `machine: true`) makes the file run's checks ([run.md § 4](run.md#4-before-a-real-run-streams), gates 2–4: connected and Idle without a job, a real controller's `$$` against the connection's machine with homing on, homed in this connection, the position verified), and in addition:

- **A work zero set:** G54 not 0 0 0 (`zeroUnset`: "Set the work zero first: a quick cut runs at G54"), the DRO's hint (DF88).
- **Z0 on the stock top:** a zero that a run left on a lower surface, or on one not known, is refused until Z zero is set ([DF1558](z-reference.md#the-zero-level-over-connections-df1558)).
- **The program built again at the live G54** (the safe height from the live envelope) and refused on a soft-limit or work-area finding (`run.softLimit`). The host re-checks the work zero at `jobStart` (`workZeroChanged`).
- **No plan or file about the job** (as the calibration cut): it marks nothing cut and leaves no run to resume; the journal records a `program` job, so the recovery after a crash shows the kept program only. While a stopped plan or file cut can still be resumed, the quick cut keeps no record and leaves that cut's alone ([run-recovery.md](run-recovery.md#a-small-cut-beside-a-stopped-one-hardening-df1232)).

**The workholding guard** runs in the panel, where the items are (as the jog guard, [run-workholding.md](run-workholding.md#the-guard)): when a plan's setup with items is shown and the guard is on and trusted, `quickCutGuard` checks every move of the program (arcs as chords of 0.05 mm) with `jogGuard`, the tool's envelope and the setup's prisms. The first contact is a problem: "Comes within the margin of Toe clamp 2 (collet nut) at X 12 Y 40", Start disabled. With the guard off, no items or no plan, the summary says "Not checked against workholding" (no plan) or the guard's status line. **Decided:** a quick cut checks the tool tip against the stock top **not at all** (it cuts it on purpose), the nut and body against the stock top as the jog guard does.

**Start** (primary) is enabled when the program builds, the check has no finding and checked the travel, the workholding guard finds no contact, connected, Idle, homed, a work zero set and no job. On a real connection it is confirmed once (run.md § 3, "Start run"): "Start the quick cut? The spindle starts at 18000 rpm and the tool cuts at once: the tool in the spindle must be the one named, its Z zero set." Confirm **Start on the machine**. While it runs: the progress, Continue at a manual spindle's pause, **Stop** (`job.abort`: feed hold and reset, run.md § 1), the toolbar's Stop as always.

## Preview

**Preview** (and every change of a field after it, 0.2 s later) checks the cut and draws the program in the Run 3D view instead of the plan's or the file's program, as the calibration cut does (`quickCutPreview` in the Run store, drawn as a file's moves: rapids, feeds, plunges); leaving the panel or a run's end clears it. The summary lists what is cut, the time, the extent within the travel ("Inside the travel and the work area" or the finding), the bottom against the stock ("Bottom Z −1.000; stock 18 mm" or "no stock known: check the spoilboard"), the safe Z and the warnings.

## UI

`QuickCutsPanel` (`src/renderer/src/modes/run/QuickCutsPanel.tsx`), a standalone section, the Run dock's "Quick cuts" tab (DF228 RL2):

- **Cut:** segmented control Surface / Drill / Line; what Quick cuts and the chosen cut do is behind the (i) at its end (DF228 RL6: labels, not sentences).
- The cut's fields (above), the tool and feeds group, **Safe Z**.
- **Pattern**, **Direction** and **Method**: segmented controls with visible labels (a `Field` toggle row).
- **Preview** (secondary), the summary, **Start** (primary, `aria-describedby` its reason when disabled) and Stop while running.
- Quantity fields in the Run unit; "Here" buttons are disabled until connected (they read the live work position).
- Nothing in the panel is remembered across windows; the fields keep their values while the window lives (per unit system, in the panel's module), so switching tabs does not lose them.
- A run's start and its end drop every check still on its way (a run epoch), so a reply landing after the run's end cannot bring the cleared preview back (DF219 follow-up: this race was the panel test's flake under load).
- **Copy: labels, not sentences** ([ui.md](../conventions/ui.md#labels-not-sentences-df228), DF219 follow-up): the summary is label: value rows (Cut, Program, Reach, Bottom, Stock, Safe Z, a Warning row per warning with a short label by its rule, Travel, Workholding); a row whose value needs explaining (stock unknown, travel not checked or outside, the workholding contact, guard off, a warning's message) shows a chip and the sentence behind its (i). The status is a reason chip (`ReasonChip`, `shortReason`: Check fields, Not previewed, No work zero, Check failed, Run in progress, or a machine reason; Done / Stopped after a run), the full sentence in its (i) and in Start's description; a program pause shows a Paused chip, its instruction behind an (i), and Continue. A non-number field says "Not a number". The sentences live under `runMessages.quickCuts.info`; `messages/copy.test.ts` checks the group.

## Run.md § 7

Run.md § 7 gains: **streaming a quick cut DFYOM generated in Run mode** from the panel's fields, with every check of a file run, a work zero set and the safe height clamped to the machine top.

## Implementation

- **Core:** `src/core/run/quick-cuts.ts` (`QuickCutSpecSchema`, `quickCutProgram`, `quickCutGuard`, `toolGrooveWidth`), `src/core/run/scratch-outline.ts` (the outline's loops, `scratchOutlineSpec`, `scratchFeeds`, `skipKeepOuts`, `scratchGrooveEdges`; SO1–SO5; the dialog `src/renderer/src/modes/run/ScratchOutlineDialog.tsx`; the agent's read `run.scratchOutline.check` in `scratch-outline-check.ts`, SO7), `src/core/run/quick-cut-job.ts` (`run.quickCut.check`, `run.quickCut.start`, in `RUN_COMMANDS` and the machine scope's `MANUAL_RUN_COMMANDS`; UI commands, `agentTool: false`).
- **Renderer:** `QuickCutsPanel.tsx`, the Run store's `quickCutPreview` and the scene drawing it (`useRunScene.ts`), messages `runMessages.quickCuts`.
- **Tests:** `src/core/run/quick-cuts.test.ts` (geometry: the inset, rows to the far edge, climb and conventional directions, spiral, passes and the last at the depth; peck cycle; helix arcs, turns and the floor circle, inside-arc feed; line passes and ramps; the safe Z clamp and `noClearance`; bounds; refusals; warnings), goldens `src/core/run/__golden__/quick-cut-*.nc` (one per cut; `quick-cut-outline-vbit.nc` and `-flat.nc` for the outline), `scratch-outline.test.ts` and `scratch-outline-plan.test.ts` (the loops per tool type and setup pose), `quick-cut-outline.test.ts` (moves, summary, tool types, refusals, the swept stock: a groove at the depth on the loop only), `src/core/run/quick-cut-job.test.ts` (each cut on the virtual machine without a project, headless: check with and without a connection, the refusals before homing and without a work zero, a soft-limit finding, a run of each to its end, no `lastRun`), `QuickCutsPanel.test.tsx` (fields, Here, preview summary, Start gates, start and stop, axe).
- **Not yet:** a circle pocket and a frame (rectangle profile); an overhang option for surfacing; remembering the fields across sessions.
