# Proposal: the part at a step in the 3D views

Status: accepted by delegation (2026-12-22, every question taken as recommended, (a); the user can still change them) · Tracked as hardening [DF1124, DF1125, DF1126](hardening.md#intake-user-feedback-goes-here), stage 0b ([next.md](next.md#stages)) · Sister proposal: [proposal-real-edges.md](proposal-real-edges.md) (edges are picked on a step) · Changes: [cut-state.md § In-process stock display](../modes/cut-state.md#in-process-stock-display-c5), [proposal-plan-simulation.md § Stock as cut so far](proposal-plan-simulation.md#stock-as-cut-so-far) · UI: [ui.md](../conventions/ui.md) · Terms: [glossary.md](../glossary.md)

The user (TG #1151): in Plan's 3D view the "selected operation isn't highlighted at all"; as an option, show the part as it is when the selected operation is cut, for a setup with all its operations and the earlier setups cut, for the plan the whole part finished. "Maybe same principle can be applied in the design mode too? To better understand and work with the order of operations."

**In short.** One idea: a **step** is a place in the order, and the selection chooses it. The 3D view of Plan and of Design draws the part at the end of that step, from the design's solids. Plan's Simulation plays from the step's start to its end. One switch, **Finished · In process**, replaces two older ones.

## Before

| What                                  | Shows                                                             | Problem                                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Plan's 3D view                        | The finished part; the selected toolpath strong, the others faded | The part's surfaces are never marked: `usePlanPartScene` passes only a chosen copy of a group as selected |
| Button **Stock cut so far** (SV5)     | The simulated stock **before** the selected operation             | One step too early for this question; off by default                                                      |
| Switch **Show in-process stock** (C5) | A haze: the stock after the operations marked cut                 | A third notion of "cut"                                                                                   |
| Simulation                            | The stock at the playhead                                         | Fine as it is                                                                                             |

## Decisions

| Id   | Decision              | Recommendation and why                                                                                                       |
| ---- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| PS-A | One concept           | A step: the start and the end of an operation, a setup or the plan. The end of one is the start of the next                  |
| PS-B | Source of the 3D view | The **design's solids** of the operations up to the step ([why](#why-not-the-simulated-stock))                               |
| PS-C | The control           | **Finished · In process** (`SegmentedControl`) beside the canvas control, in Plan and Design; remembered per mode and window |
| PS-D | Default               | Plan: In process ([PSQ1](#question-for-the-user)). Design: Finished, because later features are edited there too             |
| PS-E | Highlight             | The selected operation's surfaces in the selection colour, in both views                                                     |
| PS-F | Older controls        | **Stock cut so far** and Plan's **Show in-process stock** go. Run keeps its display of what is really cut                    |

## What each selection shows

| Selected in Plan  | In process                                                | Finished      | Highlighted              |
| ----------------- | --------------------------------------------------------- | ------------- | ------------------------ |
| Operation         | Stock after it, earlier setups and earlier operations cut | Finished part | Its surfaces             |
| A pass of it      | As its operation                                          | Finished part | Its operation's surfaces |
| A copy in a group | As the group                                              | Finished part | The copy (as today)      |
| Setup             | Stock after its last operation                            | Finished part | None                     |
| Plan, or nothing  | Finished part                                             | Finished part | None                     |

- The order is the machining order, so operations marked cut come first and are always included; the step of one marked cut is the marked ones. Disabled operations are left out.
- Passes placed apart: an operation is cut from its last pass that shapes the part. Decorative, skin and laser passes, which run last in the setup, do not hold it back.
- At the plan the waste is gone: the part as designed, today's picture.
- Before the plan's end the waste and tabs are still there, as on the machine.
- The setup's pose, workholding and toolpaths are drawn as today. The selected toolpath lies in the pocket it has just cut.
- An operation whose surfaces are all cut away later (roughing of a slope, a facing under a pocket) has nothing to mark in Finished; In process shows it.
- The start of an operation is the Simulation view at 0, or the operation above it.

### What the tools do not cut (DF1401)

Plan's In process leaves standing what the step's own operations are known not to cut. The solids stay the designed ones, so the picture is still exact and can be marked; only whole parts of an operation are left out (`planStepCuts`, `src/core/plan/step-limits.ts`).

| Left                                         | Rule                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What other [tiles](../modes/tiling.md) cut   | An operation is cut up to the ownership boundaries of the tiles in the step; the seam and the lead past them are not drawn. A hole or its chamfer goes whole to the tile that owns it. With every tile in the step the operation is whole                                                          |
| A region of a pocket or facing without a cut | The regions of [`regionUncut` and `regionNoCut`](../modes/safe-links.md#regions-without-a-cut-df1399), and a pattern's cells too narrow for the tool, judged by the step's operations only: a region a later, smaller tool cuts is cut from that operation on. No toolpath is needed for the first |

- Another tool, tile layout or toolpath makes the picture again, without the cross-fade. Tests: `step-limits.test.ts` (generated toolpaths, tiles along Y and turned 90°), `PartAtStep.test.tsx`, `e2e/in-process-cut.e2e.ts`.
- The face where a cut ends early has the cut colour and belongs to its operation (surface `<operation>.air`).
- Still drawn as designed: corners and necks narrower than the tool, an operation whose tool fits nowhere (it has an error), the tiles of a tilted setup, and an operation marked cut. **Finished** and Design draw the design. The Simulation shows the real cut.

## Drawing it

- **Solid:** opaque, the part's neutral material with its edges, as Design draws parts. Raw stock faces use `--vp-stock`, cut faces the part's colour, so what is still raw reads at a glance.
- **Highlight:** the existing selection mix and outline (`surfaceColour`, `selectedAlso`), by surface id: the plan operation's `designOperationIds`. No glow, no new colour. A pattern's or text's cells are outlined only, as in Design. Hovering a row, or reaching it by key, previews it with the hover colour.
- **One amber:** the Z reference's surface (DF69) was a second amber fill, usually the whole stock top. With an operation selected it is drawn only while it is what is looked at ("Z from" or a tool change hovered, the spot dragged); the spot stays (found building PS1).
- **Simulation:** its see-through ghost of the part marks nothing.
- **Change of step:** a short cross-fade (`--motion-fast`), none under reduced motion; the bigger of the two solids is the one that fades (`PartStepFade.tsx`), an edit of the same step does not. The old picture stays until the new one is ready. No spinner under 300 ms, then the present evaluation status.
- **Words on screen:** the two on the switch. Help is in its (i) and tooltip.
- **Laser marks, engraving:** as today, up to the step.
- **The haze** of the material left by operations marked cut (C5) is not drawn in Plan: their cuts are in every step. Run keeps it.
- **A click on a surface** selects the operation that cut it, in both views; the raw stock selects none and clears nothing.

## Computing it

`evaluatePart` on the operations up to the step, in the geometry worker (removal does not depend on order, so any subset is a valid solid). Heights and bevels are resolved on the whole design first, so a subset never changes an operation.

| Topic    | Choice                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Request  | `partAtStep(subject, operationIds)`, in Plan with the limits of [DF1401](#what-the-tools-do-not-cut-df1401); warnings are not computed |
| Cache    | By hash of the subset, least recently used out; operation solids are shared with the normal evaluation                                 |
| Priority | After the normal evaluation; a newer selection in the same window aborts the older request                                             |
| Warm-up  | The next and the previous step when idle, so stepping through the list with the arrow keys is immediate                                |

**Cost.** Never more than one evaluation of the whole part: 17 ms on the test part and 232 ms on the stress part (30 pockets, 120 holes), [documented](../architecture/geometry.md#performance-budgets-v01). A prefix of half the operations took a fifth to two fifths of the whole ([probe](proposal-real-edges.md#finding-the-edges)). Budget: 100 ms from click to picture on the lid, 300 ms on the stress part. Measured in Design (PS4, 26 rows, 47 operations with the clones' copies): 90–220 ms from click to picture for a step not made before (the chamfer 550 ms), 75–150 ms made before (the chamfer 250 ms). The longest hold of the window is 60–145 ms, 45–130 ms for the same clicks with Finished chosen; the chamfer 270 ms and 160 ms.

With the limits of DF1401 (26 operations, one a pocket of 40 regions, toolpaths made; in-process workers on a busy machine, 2026-12-24): the median step took 45–60 ms before and 46–60 ms after; tiled, a step of the first tile 28–33 ms before and 35–52 ms after. Working out the limits takes main 5–9 ms of it, once the findings have been read (`regionsMemo` keeps what they share).

### Why not the simulated stock

The row's first idea was to build on Stock cut so far and the simulation's cut map.

|                           | Design solids (taken)                                            | Simulated stock                                                         |
| ------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Small features            | Exact                                                            | Cell of 0.5 mm or more: a 0.5 mm chamfer disappears, edges look rounded |
| Highlight                 | By surface id, exists                                            | Needs new code to find the cells an operation cut                       |
| Without toolpaths         | Works, in Design too                                             | Nothing to show until they are generated                                |
| What a tool leaves behind | Whole regions only ([DF1401](#what-the-tools-do-not-cut-df1401)) | Shown                                                                   |

The last row is the Simulation's and the deviation view's job, and both stay. Stretches a chamfer could not reach ([proposal-real-edges.md](proposal-real-edges.md#what-the-tool-can-reach)) have their marker in the 3D view, so the exact picture does not hide them.

## Design

The same switch and code, with the design order instead of the machining order and no toolpaths.

- Selected feature: the part after it. A hole or an edge break counts as one step with all it owns. A copy: its Clones. A member of a Clones' source: the part before the copies.
- Several selected: the part after the last of them. A floor or a tab top: its operation's step, so a double click on it leaves the picture as it is.
- Nothing, a stock face or a plane selected: the finished part. They have no place in the order, and what is added on them comes last.
- The order is the design order over all sides. Switched-off items are left out; the step of one is the part at its place without it.
- Later features are not drawn and cannot be clicked in the view; their rows stay normal and selecting one moves the step.
- While something is picked for a feature (edges, On, depth), the view shows the part **before** that feature, whatever the switch says; it returns afterwards. This is the state [chamfer edges](proposal-real-edges.md#picking) come from. A Clones is picked for after its source, a pocket's own roughing counts to the pocket. Pick corners shows the part after its item: the corners are the item's own. Placing a new Clones has no item yet and follows the switch.
- The switch is there while the part has an operation. The [compare map](../conventions/ui.md#reference-tools-df60) is measured on the finished part, so while it is on the view draws that. The switch is away then, and during a pick for an item: it would change nothing.
- When the design fails, the steps before the failing operation are still drawn; from it on the last picture stays, marked outdated.
- Another mode and back: the last picture is still there.
- Dragging a feature in the navigator updates the picture when it is dropped.

## Question for the user

Two more are in [proposal-real-edges.md](proposal-real-edges.md#questions-for-the-user).

| #    | Question                           | Options (recommended first)                                                           |
| ---- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| PSQ1 | What Plan's 3D view shows at first | (a) In process: it follows the selection from the start; (b) Finished, until switched |

## Slices

Each is about one agent's day or less and updates its docs and help article.

| Slice | What                                                                                                                                                                                           | Tests                                                                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PS1   | **Done 2026-12-22.** Highlight in Plan (DF1124): the selected operation's surfaces, hover from the row                                                                                         | Renderer: a pocket, a group, one copy, a chamfer of several edges, a roughing pass, nothing; capture light and dark                                        |
| PS2   | **Done 2026-12-22.** Core: `partAtStep`, cache, priority, abort ([scheduling](../architecture/workers.md#parts-at-a-step), [geometry and timings](../architecture/geometry.md#part-at-a-step)) | Volume after each step of the test part against hand values; last step equals the finished part; an aborted request leaves no objects; perf budgets        |
| PS3   | **Done 2026-12-22.** Plan (DF1125): the switch, selection to step, cross-fade, a click on a surface; the two older controls removed                                                            | Renderer: each row of [§ What each selection shows](#what-each-selection-shows), two setups, a cut and a disabled operation; axe; hidden e2e with captures |
| PS4   | **Done 2026-12-22.** Design (DF1126): the switch, the state while picking                                                                                                                      | Renderer: step by selection, nested and copied features, picking shows the state before; hidden e2e; axe                                                   |

**Order with the sister proposal:** PS1, PS2, RE1–RE4, PS3, RE6–RE8, PS4, RE5. PS1 and PS3 are the quick visible gains; the "before" state came with PS4, so the picker (RE5) draws on it.

## Risks

- **Two pictures of one step.** The 3D view is exact, the Simulation is what the toolpaths leave. A difference is real information, but may surprise; the switch's (i) says it in one line.
- **Rework.** An operation cut and then edited is drawn as now designed, not as it was cut. Run and the Simulation keep showing the real cut.
- **Large parts** at the budget's edge step with a visible delay; the warm-up covers walking the list, not jumping.
