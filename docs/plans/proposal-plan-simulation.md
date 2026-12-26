# Proposal: Plan's Simulation view (tool marker, side panel, show/hide, stock cut so far)

Status: implemented (accepted 2026-12-18, SVQ1–SVQ4 taken as (a): no reply in 10 min to TG #1046; SV1–SV5 done 2026-12-18) ([§ Implementation](#implementation)) · Tracked as hardening [DF889](archive/log-2026-12.md#df889) (the panel), with the display bugs [DF887](archive/log-2026-12.md#df887) and [DF888](archive/log-2026-12.md#df888) · Stage: 6, the UX round ([next.md](next.md)) · Builds on: [proposal-plan-workbench.md § Simulation in Plan](proposal-plan-workbench.md#simulation-in-plan) and [§ Implementation (PW10)](proposal-plan-workbench.md#implementation-pw10), [ui.md § Tool shape](../conventions/ui.md#tool-shape-df614-df615), [§ Tool projection](../conventions/ui.md#tool-projection-df672), [tool-holder.md § Viewport holder ghost](../modes/tool-holder.md#viewport-holder-ghost), [run-simulation.md](../modes/run-simulation.md) (the column map, `SimStockLayer`), [cut-state.md § In-process stock display (C5)](../modes/cut-state.md#in-process-stock-display-c5), [stock-model.md](../architecture/stock-model.md) · UI: [ui.md](../conventions/ui.md) · Terms: [glossary.md](../glossary.md)

The user's request (TG #1044), about the Simulation view of Plan's operation workbench:

1. Two tools are drawn at times: a second tool with its stickout chip intrudes.
2. A panel on the left with the current and next tools (tool changes marked on the timeline too), the current and next passes, and switches to show or hide parts of the 3D view; and a way to see the stock as already cut before.
3. Tools are drawn wrongly and unevenly: some with the collet nut, some without, and a flat end mill as a pointed tool.

## What exists

| Area          | Today (PW10, DF614, DF672)                                                                                                                                                                                                                      | Missing                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Scope         | `Operation` or `Pass` (`SimulationBar`, remembered as `plan.sim.scope`)                                                                                                                                                                         | A scope with more than one tool: tool changes never show         |
| Timeline      | Scrubber with ticks where each pass starts; time; speed; state chips                                                                                                                                                                            | Tool-change marks; a jump to the next mark                       |
| Tool marker   | The playhead operation's tool (`plan-scene-sim-tool.ts`), its planned stickout and its holder's nut; the projection rings                                                                                                                       | Right for every unit ([DF888](#the-two-display-bugs))            |
| Holder        | The selected operation's holder ghost (DF132 H5) with the chip "Stickout 25 mm · needs 36 mm", drawn in every view                                                                                                                              | Kept out of the Simulation view ([DF887](#the-two-display-bugs)) |
| Start stock   | **Already "cut so far":** every pass machined before the scope, earlier top and bottom setups included, swept offline (`simulateHeightmap`) with C4's as-cut stamps and laid on the column map (`columnsOf`). Earlier side setups are not in it | Visible as such; a choice of raw; the same in the 3D view        |
| Scene options | None in Simulation: the toolpaths stay drawn, Run's layer hides the part and C5's in-process stock                                                                                                                                              | Show/hide switches                                               |

## The two display bugs

Both are fixed first (slice SV1, done 2026-12-18: [hardening-log.md](hardening.md#the-log) DF887, DF888; the job unit carries its `toolId`, the **No holder** tag waits for the panel's Tool row, SV3), before the panel; they are hardening rows of their own.

- **DF887, a second tool.** `usePlanScene` adds the holder ghost (`holderOverlay`, DF132 H5) for the selected operation in every canvas view. In Simulation the playhead's tool marker is drawn too, so the ghost (its tool cylinder, nut, spindle stub and stickout chip, standing at the move that decides the minimum stickout) is a second tool. **Fix:** no holder ghost while Simulation shows; the marker is the one tool. The holder is drawn at the marker by the **Holder** switch ([§ Show and hide](#show-and-hide)), and the stickout moves into the panel's tool row. A `holder` collision keeps its finding and its `--danger` ring.
- **DF888, wrong and uneven tool shapes.** `operationToolShape` looks the playhead unit's `planOperationId` up among the plan operations and takes that operation's tool. A roughing or decorative unit (`<op>_rough`, `<op>_texture`) is no plan operation, so the lookup fails and the **generic marker** is drawn: a cone with a shank, pointed whatever the tool (the "square end mill drawn pointy"); a roughing pass with its own tool would also get the finishing tool's shape. The nut is drawn only when a holder resolves (the tool's own, else the machine's): the generic marker never has one. **Fix:** the shape comes from the unit's own tool (the job's unit already carries its toolpath's `tool`) at that unit's stickout (the pass's or its operation's, `stickoutOf`), and the holder per [SVQ3](#questions-for-the-user); the generic marker only for a tool that does not load. A test walks every unit of the fixture plans and asserts a known shape of the unit's tool type.

## The panel

A **Simulation panel** floats over the left edge of the canvas while the Simulation view shows ([SVQ4](#questions-for-the-user)): a quiet `--bg-raised` card, 240 px, collapsible to a narrow strip (its state remembered for the window). It never covers the scrubber. Four groups, each with its (i):

| Group     | Rows                                                                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool**  | **Now:** tool type glyph, name, "Ø 6 mm · Flat end mill", "Stickout 25 mm" ("· exact" for a laser's focus; [DF945](../modes/plan-v0.1.md#stickout-in-the-plan-df945)), holder. **Next:** the next tool after a change and the time to it ("in 1:42"), or "–". A click on Next seeks to the change |
| **Pass**  | **Now:** operation · pass type ("Pocket 1 · Walls"), its time span. **Next:** the next pass and the time to it. A click on either seeks to that pass's start                                                                                                                                      |
| **Show**  | The switches of [§ Show and hide](#show-and-hide), as a compact list of `Switch` rows (icon + one word)                                                                                                                                                                                           |
| **Stock** | `SegmentedControl` **Cut so far** · **Raw** ([§ Stock as cut so far](#stock-as-cut-so-far)); the chips that today sit on the bar about the stock (**Laying stock**, **Side setups**) move here                                                                                                    |

The playback bar keeps play/pause, scrubber, time, speed and scope.

## Scope and tool-change marks

An operation has one tool, so tool changes need a wider scope. The scope control gains **Setup** (every unit of the shown setup, in machining order) beside Operation and Pass ([SVQ2](#questions-for-the-user)); the engine is unchanged (a setup is one frame and one column map; the job already resets the position at a tool change and stops the planner timer there). Operation stays the default.

On the scrubber, a **tool change** is a mark distinct from the pass ticks: a taller tick in `--text-muted` with a small notch, its tooltip "T2 · Flat 6 mm"; the pass ticks stay. `PageDown`/`PageUp` on the focused scrubber jump to the next/previous mark (tool change or pass start), listed in the shortcut list ([proposal-hotkeys.md](proposal-hotkeys.md) registry, not configurable). The time at a change counts no change time (as today).

## Show and hide

Switches in the panel's Show group, remembered per window (as `plan.sim.scope`), defaults in bold:

| Switch          | What it draws                                                                            | Default |
| --------------- | ---------------------------------------------------------------------------------------- | ------- |
| Tool            | The marker at the playhead (its shape, DF614)                                            | **on**  |
| Holder          | The collet nut and a stub of the spindle body at the marker (DF132's parts, translucent) | off     |
| Projection      | The tool's rings on the stock top (DF672)                                                | **on**  |
| Toolpath ahead  | The scope's moves after the playhead                                                     | **on**  |
| Toolpath behind | The moves already cut (dimmed, as Run's `advancePlayback`)                               | off     |
| Rapids          | The rapid role group (DF225 U1) of the shown toolpath                                    | **on**  |
| Other toolpaths | The setup's toolpaths outside the scope                                                  | off     |
| Stock           | The simulated stock                                                                      | **on**  |
| Part            | The design part as a see-through ghost (to see what is left to cut)                      | off     |
| Workholding     | The setup's items (clamps, vise, surface hold) and a tilted setup's fixture              | **on**  |

Toolpath ahead/behind need the playhead split of the toolpath lines that Run already does (`advancePlayback`); Plan's scene passes `done: 0` today. The switches change the view only: no plan data, no command.

## Stock as cut so far

The simulated stock **already starts cut so far**: PW10 lays every pass machined before the scope (earlier top and bottom setups turned into this setup's frame, already-cut operations included, C4's as-cut stamps on top), so the user sees the stock as it is when the scope starts, then the playhead cuts it. What is missing:

- **Being visible as such.** The Stock group says **Cut so far**; with a wider scope (Setup) it covers everything before the setup.
- **Raw.** The scope cut from the raw blank, to see everything the scope removes or check a first setup alone. Computed by laying the raw stock instead of the start stock (no offline sweep).
- **In the 3D view ([SVQ1](#questions-for-the-user)).** Built in SV5, replaced 2026-12-22 by the part at the selected step ([proposal-part-at-step.md](proposal-part-at-step.md), DF1125). Outside Simulation, Plan draws C5's in-process stock (only operations marked cut). A **Stock: cut so far** toggle in the 3D view would draw the stock as it is before the selected operation, from the same start-stock code (PW10's offline sweep per direction, `columnsOf`) through `SimStockLayer` without a playhead, in the window's simulation worker. Budget as PW10: first frame ≤ 1 s for a typical setup.
- **Limits.** Side setups are not in the start stock (a Z-dexel, chip **Side setups**); tilted setups use the tri-dexel truth as today (`tilt-truth.ts`). Both stay as they are until the stock model carries side work ([stock-model.md](../architecture/stock-model.md)).

## UI rules

- [ui.md](../conventions/ui.md): serious desktop CAD look, neutral chrome, the accent only for the current pass's highlight; no sentences on screen, each group's help under its (i) with More › to the help article [`plan/plan-simulation`](../../src/core/help/articles/plan/plan-simulation.md) (updated by each slice).
- Controls from the shared kit (`Switch`, `SegmentedControl`, `IconButton`, `Tooltip`); every control has its tooltip and accessible name; axe on the panel.
- Motion: the panel slides in with the Simulation view (`--motion-base`, none under reduced motion); Now/Next rows cross-fade when they change, not per frame.
- Cost: the panel reads the playhead at the bar's rate; Now/Next change only at a unit boundary, so a frame of play re-renders nothing in the panel but the times.

## Agent API

None: view state only (scope, switches, stock choice). tools/list is unchanged.

## Questions for the user

| #    | Question                             | Options (recommended first)                                                                                                                        |
| ---- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| SVQ1 | "Stock as already cut" where?        | (a) the Simulation view's **Cut so far / Raw** and a **cut so far** toggle in the 3D view for the selected operation; (b) the Simulation view only |
| SVQ2 | A scope with tool changes            | (a) add **Setup** now (one frame, the engine as is); a whole-plan scope across setup changes later; (b) Setup and Plan now                         |
| SVQ3 | A tool with no holder known anywhere | (a) no nut for any such tool, a **No holder** tag in the Tool row (even, nothing invented); (b) a default ER20 nut for every tool                  |
| SVQ4 | Where the panel sits                 | (a) floating on the canvas's left in Simulation, collapsible; (b) a tab of the Plan dock                                                           |

## Slices

| Slice | What                                                                                                     | Tests                                                                                                      |
| ----- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| SV1 ✓ | DF887 (no holder ghost in Simulation) and DF888 (the unit's own tool and stickout, even holder per SVQ3) | Unit: every unit of the fixture plans gets its tool's shape; renderer: one tool in the scene while playing |
| SV2 ✓ | Setup scope; tool-change marks on the scrubber; `PageUp`/`PageDown` jumps                                | Job: units and changes of a two-tool setup; renderer: marks and jumps; e2e hidden                          |
| SV3 ✓ | The panel: Tool and Pass Now/Next, click to seek, stickout in the Tool row                               | Renderer: rows at boundaries, seek; axe; e2e hidden with captures light and dark                           |
| SV4 ✓ | Show group: the switches, toolpath ahead/behind split, part ghost                                        | Renderer: each switch hides its object; remembered                                                         |
| SV5 ✓ | Stock group: Cut so far / Raw; with SVQ1 (a), the 3D view's cut-so-far toggle                            | Core: raw start = blank; 3D view stock equals the simulation's start for the same operation; perf ≤ 1 s    |

## Implementation

### SV2 (done 2026-12-18)

- **Scope:** `PlanSimScope` gains `{ kind: 'setup', setupId }` (core `plan/sim/job.ts`): every unit of the setup is in scope, so the job is the setup's from raw stock (no earlier setup is cut in it but those before, as for any scope); the engine is unchanged. The bar's scope control is **Operation · Pass · Setup** (the selected operation's setup), remembered as before (`plan.sim.scope`).
- **Tool numbers and changes:** each job unit carries `toolNumber`, its tool's number in the setup's program (the export's rule: the order the setup first uses each tool). `simToolChanges(units)` lists each unit whose tool differs from the unit before it (scope or zero-time units; the first unit is none), at the unit's start (no change time). An operation whose roughing pass has its own tool has a change inside the Operation scope too.
- **Marks:** the shared `Slider` gains `majorMarks` (value and tooltip): a 1 px `--text-muted` tick taller than the track with a notch on top, its 8 px hover area carrying the `Tooltip` ("T2 · Flat 3", the plan tool's name); decoration for assistive tech (the panel's Tool row says it, SV3). The pass ticks stay.
- **Jumps:** `PageDown`/`PageUp` on the focused scrubber jump to the next/previous mark (pass start or tool change), the end after the last and 0 before the first, and pause (`markJump`, the store's `jump`); the slider's own ten-step page keys are taken before Radix sees them (Shift+arrows still step ten). Listed in the shortcut list (Plan: "PgDn PgUp").
- **Tests:** `job.test.ts` (a two-tool setup: every unit in order, T1/T2, one change at the pocket's start, the setup's time is the operations' sum, none inside one operation, an unknown setup is empty), `PlanSimulation.test.tsx` (Setup scope: one mark with its tooltip "T2 · …", PageDown walks pass starts and the change to the end, PageUp back to 0, axe); e2e `plan-sim-panel.e2e.ts`. `plan-sim-tool.e2e.ts` and `tool-shape.e2e.ts` step ten with Shift+arrows now.

### SV3 (done 2026-12-18)

- **Where:** renderer `modes/plan/workbench/sim/SimulationPanel.tsx` (mounted by the workbench while the Simulation view shows) over the pure `sim-panel-model.ts`; strings in `messages/plan-sim.ts` (`panel`).
- **Card:** `--bg-raised`, 240 px, under the canvas control and above the playback bar (its `bottom` keeps clear of the bar's strip), its content scrolling when the window is short; the groups are `InspectorGroup`s with their (i) (More › to the article). A panel button folds it to a strip with one button (**Expand panel**), remembered for the window (`inspectorTabs` `plan.sim.panel`, as the scope).
- **A pass** is the run of consecutive scope units of one machining operation and pass (a pocket's depth levels are one pass), `passOf`/`nextPass`; a pass of no time is skipped as Next. Its name is its stored operation's name and its type ("Pocket 1 · Roughing": an own-tool operation, `<op>_rough`, names its type by its id).
- **Tool row:** the facts come from `unitTool` (`plan-scene-sim-tool.ts`, the marker's own rule: the unit's tool, its machining operation's stickout, the tool's holder else the machine's). "needs" is the plan operation row's `stickoutNeeded` (absent for an own-tool operation without a row); `--danger` when the stickout is shorter. The holder is its preset name ("ER11") or "Nut Ø 19 mm"; none: the **No holder** tag (neutral `StatusChip`, SVQ3). Next: the tool after the next change (`simToolChanges`) and "in 1:42".
- **Seek:** each Next row and the Now pass are buttons (tooltip "Go to the pass start" / "Go to the tool change"): they pause and seek.
- **Cost:** Now and the next change are primitive selectors of the store, so the panel renders again only at a unit boundary; the "in m:ss" texts (`Countdown`) alone follow the playhead, at whole seconds. Rows cross-fade (`--motion-base`) when they change, keyed by the unit; none under reduced motion.
- **Tests:** `sim-panel-model.test.ts` (Now/Next at boundaries, a pass's levels, the next change, pass types), `PlanSimulation.test.tsx` (two tools in the Setup scope: Now/Next tool and pass, a click on Next pass, Next tool and Now pass seeks, nothing next at the end, collapse and expand, gone in 3D, axe), e2e `plan-sim-panel.e2e.ts` (the lid: Flat 8 with ER11 now, Flat 3 next, Pocket 1 · Roughing; the change sought; captures light and dark).

### SV4 (done 2026-12-18)

- **Where:** the switches are `sim/sim-show.ts` (`SIM_SHOW`, the defaults of [§ Show and hide](#show-and-hide)), remembered for the window as one `inspectorTabs` value, `plan.sim.show` (the switches that are on, comma-separated; never set: the defaults), the panel's Show group (`Switch` rows, icon + word). `usePlanScene` reads them only while the Simulation view shows; the 3D and drawing views are as before.
- **The toolpath:** in Simulation the scene's lines are the **scope's** moves as the job plays them (`sim/sim-lines.ts`: the job's in-scope segments, the stock frame turned into the setup's WCS by the job's pose; per segment its move role, a new `PlanSimJob.role` byte in the line map's `roleCode`, so the role colours and groups are the 3D view's), split at the playhead: `done` is the segments ended by the time (`simDone`). Ahead/behind are draw ranges over the sorted line index (`RunScene.aheadShown` / `doneShown`), so a frame of play moves one boundary and rebuilds nothing; behind is dimmed as Run's. Until the job is ready, the setup's toolpaths as in the 3D view. The selection's focus and the click-to-select of PW5 do not apply to the scope's lines.
- **Other toolpaths:** the setup's toolpaths of the operations with no unit in the scope (`RunScene.fadedLines`, faded as unfocused, never hovered). A Pass scope leaves its operation's other passes out (they are neither the scope nor another operation): accepted.
- **Rapids:** the `nonCutting` role group hidden (`RunScene.hiddenGroups`, added to the legend's).
- **Tool / Holder / Projection:** Tool off: no marker. Holder: the marker's collet nut stub (DF614) and the spindle body's stub above it as the [holder ghost](../modes/tool-holder.md#viewport-holder-ghost)'s body part (translucent `--vp-edge`, top rim dashed, **no chip**: the stickout is in the panel's Tool row), `unitHolderGhost`. **Deviation:** the nut stays the marker's opaque stub rather than a translucent one, so the tool shape reads the same with and without the switch. Projection off: `RunScene.toolProjection: false`.
- **Stock / Part / Workholding:** Stock off: no simulated stock (neither the column map nor a tilted setup's truth surface), no stock outline. Part: the design part see-through (`RunScene.simPart: 'ghost'`, the part's `seeThrough` look), else none while the Simulation view shows. Workholding off: no items and no fixture.
- **Tests:** `sim-lines.test.ts` (WCS, plunges, roles, the split, the memory), `job.test.ts` (a role per segment), `PlanSimulation.test.tsx` (the defaults, each switch hides its object in the composed scene, the split at the end, axe, remembered across 3D and back), `plan-scene-holder.test.tsx` (no nut by default; Holder: the nut and the body stub without a chip), e2e `plan-sim-tool.e2e.ts` (the ER11 nut with Holder on).

### SV5 (done 2026-12-18)

- **Core:** `PlanSimOptions.raw` (the Stock group's Raw): no start stock (the units before the scope are skipped) and no as-cut stamps; the same segments and clock; `raw` in the job key, so cut so far and Raw are two jobs.
- **Stock group:** a `SegmentedControl` **Cut so far** · **Raw** (accessible name "Stock at the start"), remembered for the window (`inspectorTabs` `plan.sim.stock`, default cut so far), then the stock's chips moved from the bar: **Laying stock** (busy, its (i) says what is laid) and **Side setups** (its (i) as before). The bar keeps the chips about the toolpaths and the scope (No toolpath, Side setup, Nothing to cut, Not simulated, Outdated, Tilted).
- **The 3D view's cut so far (SVQ1 (a); removed 2026-12-22, [DF1125](proposal-part-at-step.md)):** a pressed `IconButton` **Stock cut so far** (icon `stock`) beside the canvas control while the 3D view or the split shows, off by default, remembered (`plan.3d.cutSoFar`). On, the workbench lays the **Operation scope, cut so far** job of the selected operation (Raw does not apply) in the window's simulation, `still`: the store holds the playhead at 0 (entering it from the Simulation view pauses and goes back to the start; `play` does nothing), and `usePlanScene` takes only its stock (`simStock`, drawn instead of the part and of C5's in-process stock, as in Simulation). No tool marker, no Show switches, the 3D view's toolpaths, focus and holder ghost as without it. The same job key as the Simulation's Operation / Cut so far, so switching between the two views keeps the laid stock.
- **Perf:** `plan-sim.perf.ts` (`npm run perf`): the 250 × 200 mm board, the pocket after a facing, first frame (build, lay, tiles, 1 s of cut) **52 ms** cut so far (the 3D view's stock), **17 ms** Raw, budget 1 s (this machine, 2026-12-18).
- **Not done:** while laying, the 3D view shows no chip (the part stays until the stock is laid; Laying stock is the Simulation panel's).
- **Tests:** `job.test.ts` (Raw: no start, no stamps, same segments and clock, its own key), `PlanSimulation.test.tsx` (Cut so far and Raw are two jobs, the bar without the stock chip; the 3D toggle lays the Simulation's Operation / Cut so far key, still at 0, no marker, no play, the part under it; off: none; axe), e2e `plan-sim-panel.e2e.ts` (a Show switch hides the stock, Raw, the 3D toggle on and off; captures of the 3D view light and dark).

### Design review (U9 batch 2, 2026-12-19)

[Findings](../research/2026-12-19-design-review-plan-revamp.md). Changed: the pass ticks are one per **pass** of the scope (`passMarks`: a unit whose operation or pass differs from the scope's unit before it), no longer one per unit, which ticked a setup's drillings, clones and layers every few pixels and hid the tool-change marks; the panel's **Stock** group comes before **Show** (the ten switches pushed it below a 900 px window); the stickout line breaks before a part (`text-wrap: pretty`); the toolpath legend is not drawn while the Simulation view shows (the playback bar covered it; the Show switches say what is drawn, `RunScene.noLegend`) and the pose chip stands above the bar (`--view-bottom-lift`).
