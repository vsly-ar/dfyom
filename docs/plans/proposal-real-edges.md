# Proposal: chamfers on the part's real edges

Status: implemented except RE9 (later); accepted by delegation (2026-12-22, every question taken as recommended, (a); the user can still change them) · Tracked as hardening [DF1122](hardening-log.md#intake-rows), stage 0b ([next.md](next.md#stages)) · Sister proposal: [proposal-part-at-step.md](proposal-part-at-step.md) (the 3D views at a step; the picker draws on it) · Changes: [edge-chamfers.md](../modes/edge-chamfers.md), [proposal-edge-finishes.md](proposal-edge-finishes.md) (targets), [hole-slots-and-round-corners.md](../modes/hole-slots-and-round-corners.md#edges-that-change-height-grooves-and-open-ends-df709) (walls) · Base: [geometry.md § Surface ids in meshes](../architecture/geometry.md#surface-ids-in-meshes), [stock-model.md](../architecture/stock-model.md) · Terms: [glossary.md](../glossary.md)

The user (TG #1151): chamfers use "the edges created by operations", not real edges, "usually high above the actual edges"; sloped edges and edges made from another side do not work; adding one "causes errors in the plan, so always disabling it".

**In short.** The part's solid says which edges exist and where they start and end. An edge is remembered by its **wall**, a name that survives edits. The V-bit is checked against the **finished part** (hard limit) and the **plan's stock** (what is in the way). What it cannot reach stays sharp and is reported; a chamfer never stops the plan.

## Why it fails today

A chamfer's edge is the nominal loop of one operation. Three partial lists of operations then guess the rest, and each misses something:

| Guess               | Code                                         | Misses                                                                                                                  |
| ------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Height              | `floorsOf` in `design/edge-height.ts`        | Later cuts, cuts from other faces, round mouths; **On** (`levelFrom`) skips the lookup and puts the whole loop at one Z |
| Walls near the tool | `airsOf` in `geometry/chamfer-walls.ts`      | Profile slots, so waste already cut away counts as a wall                                                               |
| Pickable edges      | renderer `design/edge-pick.ts`, `outline.ts` | Edges between two operations; it still offers edges that are gone                                                       |

One bad place refuses the whole loop, and `noFittingTool` on it stops every toolpath of the plan.

Branch `chamfer-fix` repairs the profile slot, single sides of a pocket with a mirrored copy, and roughing of a wide bevel on single sides, and makes a gouge on a slope an error. This proposal starts from that and replaces the three guesses.

## Decisions

| Id   | Decision                | Recommendation and why                                                                                                                                                                                                  |
| ---- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RE-A | What an edge is         | A convex edge of the solid where a **face** (turned to the tool) meets a **wall** (within 1° of the tool's axis), both labelled surfaces                                                                                |
| RE-B | Which state             | The solid after every enabled operation before the edge break in design order. Edge breaks in a row share one state, so their order does not matter                                                                     |
| RE-C | How it is stored        | By its wall and the direction it is cut from; the face is looked up each time                                                                                                                                           |
| RE-D | Where numbers come from | The mesh says which surfaces meet and where a run ends; XY comes from the wall's own line or arc, Z from the face's plane. Never sizes from the mesh ([evaluation rules](../architecture/geometry.md#evaluation-rules)) |
| RE-E | Bevel on a slope        | The bevel an upright cone can cut exactly ([§ Slopes](#heights-and-slopes))                                                                                                                                             |
| RE-F | Order in the plan       | After the operations that made its walls and faces; if a wall is cut only in a later setup, the bevel is still cut, in levels without tip offset, with a warning                                                        |
| RE-G | Wall checks             | Finished part: never entered. Plan's stock: met only by the cutting edge                                                                                                                                                |
| RE-H | Partly reachable        | Cut the reachable stretches, report the rest                                                                                                                                                                            |
| RE-I | Severity                | A chamfer's findings are warnings and stop no other operation ([REQ1](#questions-for-the-user))                                                                                                                         |
| RE-J | Existing chamfers       | Stay as stored and resolve on real edges; no reset, no migration                                                                                                                                                        |

## Finding the edges

New pure module `geometry/part-edges.ts`, run in the geometry worker on `labelMesh`'s output:

1. Join the vertices that were split per surface (equal float32 positions).
2. Keep mesh edges between two different surfaces that turn outward by at least 20°, with one face and one wall for the direction.
3. Chain them into **runs**. A run ends where the wall, the face or the direction of the edge breaks; it knows the surfaces at its two ends.
4. Replace the mesh's points by the analytic wall curve and face plane (RE-D).

`evaluatePart` stops at each group of edge breaks: it subtracts the operations before it, reads the runs, builds the bevels on them, then goes on. Removal does not depend on order, so the finished solid is the same as today where the edges were right. `PartEvaluation` gains `edges` (the runs) for the picker and the plan.

**Which edges are offered**

| Edge                                                         | Offered                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Rim, outline, island, stock side, at any height              | Yes                                                                      |
| Rim on another pocket's floor, or across several floors      | Yes, one run per floor                                                   |
| Wall over a sloped floor                                     | Yes                                                                      |
| Exit of a cut into a pocket from the other side              | Yes, from the side its face looks to                                     |
| Vertical corner of the stock                                 | As today (EB3c, a cut through the thickness)                             |
| Slope meeting a flat face or floor (both turned to the tool) | Dimmed: a V-bit's side does not fit it ([REQ2](#questions-for-the-user)) |
| Other vertical corners, inner (concave) edges                | No                                                                       |
| Edge of an earlier bevel                                     | No                                                                       |
| Edges of tabs and offcuts                                    | No: waste                                                                |

**Cost.** One more mesh and label pass per group of edge breaks. Probe of 2026-12-22 (a throwaway script with the operation cache warm, best of 15, machine at load 35–45, where evaluation took about four times the [documented](../architecture/geometry.md#performance-budgets-v01) 17 and 232 ms):

| Part                                                   | Triangles | Whole evaluation | Prefix of half the operations | Finding the edges |
| ------------------------------------------------------ | --------- | ---------------- | ----------------------------- | ----------------- |
| Test part, 7 operations                                | 2 738     | 48 ms            | 11 ms                         | 7 ms              |
| 45° slope pocket, through pockets, a pocket from below | 1 126     | 28 ms            | 6 ms                          | 2 ms              |
| 30 pockets and 120 holes                               | 48 132    | 862 ms           | 337 ms                        | 123 ms            |

Finding the edges is about 15 % of an evaluation or less. The same probe listed the edges missing today: the through pocket's rim on the slope (Z −0.5 to −6.5) and its lower side (level at −6.5). Budget for RE2: at most 1.5× today's evaluation with one group.

## Storing an edge

Surface ids come from the operation and the shape's element, not from topology (`pocket1.wall[2]`), so they already survive edits. The **wall** is the stable half. The **face** is not: add a facing and `stock.top` becomes `facing1.floor` along the whole rim. So a target names the wall:

| Target                                                        | Means                                                     | Made by                                                              |
| ------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| `{ edgeOf, loops? }` (exists)                                 | Every run around those loops of the operation             | A click on a rim whose loop is whole; an operation from the dropdown |
| `{ edgeOf, sides, sideCount }`, `corners`, `edgeSide` (exist) | Those walls; the stock's corners; a groove's wall         | Alt-click on one side                                                |
| `on` on a target (exists)                                     | The face, so the direction, it is cut from                | Filled in from the picked run                                        |
| `at?: { face, ends? }` (**new**)                              | Only the run on this face, between these two end surfaces | Alt-click on one run where a wall has several                        |

This is additive: no stored field changes its shape. An edge between two operations needs no form of its own: its wall always belongs to one of them.

| After an edit                                             | Result                                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Moved, resized, deeper; a facing or slope added before it | The bevel follows                                                                                    |
| **Splits** (a pocket crosses the rim)                     | Every part stays bevelled. With `at`, only the runs still between the same end surfaces              |
| **Merges** (the crossing pocket goes)                     | The whole edge; an `at` whose ends are gone takes the one run left on its face, else is stale        |
| **Vanishes**                                              | The target stays, makes nothing, warning `dfm.edgeBreakStale`; it returns with the edge              |
| The shape gets another number of sides                    | Stale when single sides were picked (`sideCount`, as today): never a guess at another side           |
| The operation is removed                                  | The target is dropped with it (EBQ4)                                                                 |
| A **later** operation cuts the edge away or lower         | The bevel goes there, as in other CAD; finding `dfm.edgeBreakCutAway` offers **Move after Pocket 2** |
| Mirrored or repeated copies                               | The copy's wall; ids carry the copy's path, as today                                                 |

**Commands stay fast.** Adding or changing a target checks names only. Whether the edge exists is known after the evaluation and shows as a finding, like other design warnings.

## Heights and slopes

Every run carries its own height, so nothing asks "from which surface". **On** (`levelFrom`) becomes a filter: bevel only the runs that lie on this surface. Default: all of them.

**The bevel.** Width w is measured in plan view, as today. At a point where the edge climbs at angle θ and the cone has half angle β (45° for a 90° V-bit), the bevel falls from the face at distance w to the wall with the gradient

g = √(cot² β − tan² θ), level: g = cot β.

That is the plane a cone moving along the edge leaves. The tip runs on the wall's line, w · g below the face at distance w. With a tip offset it runs further out on the same plane; a flat tip lies inside the pointed cone, so it cuts no deeper. Because the bevel starts from the face at distance w, a face that also slopes across the edge gets no step ([DF716](hardening.md#intake-user-feedback-goes-here)'s step, for bevels).

Today's drape keeps the level bevel and cuts too deep by w · (cot β − g). Checked numerically with a 0.5 mm bevel and a 90° V-bit:

| Slope | Too deep today | With g | Depth against a level bevel |
| ----- | -------------- | ------ | --------------------------- |
| 10°   | 0.008 mm       | 0      | 98 %                        |
| 20°   | 0.034 mm       | 0      | 93 %                        |
| 30°   | 0.092 mm       | 0      | 82 %                        |
| 40°   | 0.228 mm       | 0      | 54 %                        |

For 2 mm the formula gives the 0.03 mm at 10° and 0.14 mm at 20° that [DF725](hardening-log.md#intake-rows) measured. A tip offset enlarges today's error, as it adds to w.

**Limit.** At tan θ = cot β the bevel is gone. A run steeper than g = ½ cot β is out of the V-bit's reach: 40.9° for a 90° V-bit, 56.3° for 60°. A 45° slope therefore needs a 60° V-bit (82 % depth) or a ball end mill ([REQ2](#questions-for-the-user)).

## What the tool can reach

Two questions, two sources; today one list answers both.

|          | Finished part (design solid, all bevels in)                                                        | Plan's stock (before this operation)                                   |
| -------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Question | Would the tool cut into the part?                                                                  | Does it meet material that is still there?                             |
| Source   | The plan part's evaluation, any order                                                              | `simulateStock`'s boundary before the operation, its snapshot cache    |
| Rule     | The tip never goes below the **tip floor** (tolerance 0.02 mm: the mesh keeps up to 0.01 mm extra) | The cutting edge may cut waste; shank, nut and rapids may not touch it |
| If not   | The stretch stays sharp                                                                            | Cut in levels; if the shank still meets it, the stretch stays sharp    |

**Tip floor.** At a point of the path, the lowest tip height at which the cone and shank enter no triangle of the finished part. It is exact per triangle, and it covers walls, steps, slopes and transitions with one rule, instead of `recess`, `ahead`, `ramp`, `corner` and the drape's `least`. Probe as above: 500 points (250 mm at 0.5 mm) in 28–97 ms, unoptimised. It runs with the toolpath in the compute worker.

**Stretches** (RE-H). Points whose tip floor is at most 0.02 mm above the wanted tip are cut. The rest is cut out of the path; stretches under 1 mm between two gaps are dropped. Where the path ends beside material the tool ramps out along the edge, as single sides do (EB3d); in open air it runs out straight. Loops that are whole keep today's path and entry.

**Tool choice** goes by angle, width and flutes only. No wall refuses a tool. When a stretch stays sharp, the finding names a library tool that reaches more of it, if there is one.

**Roughing** a wide bevel ([DF601](../modes/edge-chamfers.md#roughing-a-wide-bevel-df601)) keeps its rules; its terraces take their height from the bevel above and the same tip floor for a flat end mill.

**Findings** (short text, details under the (i), marker on the edge)

| Code                                         | Shows                                                                   | Severity |
| -------------------------------------------- | ----------------------------------------------------------------------- | -------- |
| `plan.chamferPartly`                         | "12 of 236 mm stay sharp", with the reason: wall, slope, shank          | Warning  |
| `plan.chamferNone`                           | "No edge in reach" (the operation has no toolpath; the others generate) | Warning  |
| `plan.edgeBreak`, `beforeWall`               | "Pocket 2 is cut later"                                                 | Warning  |
| `dfm.edgeBreakStale`, `dfm.edgeBreakCutAway` | As above                                                                | Warning  |

## Plan and toolpaths

- Toolpath generation waits for the plan part's evaluation (`EvaluationService.evaluatePlan` exists) and takes the chamfer's runs from it.
- The runs enter the operation's input hash, not the whole evaluation. An edit elsewhere leaves the toolpath valid; an edit that moves the edge makes it outdated.
- An operation already marked cut keeps its toolpath and its mark. For [cutting only the difference](../modes/cut-state.md#cutting-only-the-difference-c4) a new mark keeps the runs that were cut. A mark without runs counts the whole chamfer as cut unless its own fields changed. As built (DF1167): [which edges a run cut](../modes/cut-state.md#which-edges-a-run-cut-df1167); there a mark without runs has the chamfer cut in full.
- Fillets take their runs, heights and stretches from the same place; the tip floor uses their tool's profile. Their lift on slopes ([DF714](../modes/edge-chamfers.md#a-fillet-on-a-slope-df714)) stays, read from the runs (RE8, before `airsOf` goes).

## Picking

- **Pick edges** shows the part at its step: before the edge break ([proposal-part-at-step.md](proposal-part-at-step.md)). Later operations are not cut yet, so what is offered is what will be bevelled.
- Lines are the runs, at their real height, hidden behind the part like any edge. Click: the whole rim. Alt-click: one side or run (as today).
- Picked: accent. Dimmed with its reason in the hover chip: "45° · V-bit up to 41°", "Chamfer 2". No banner text beyond the present one.
- **Edges** rows show the length: "Pocket 2 · rim · 124 mm"; a stale row shows its tag.

As built (RE5): the operation still gives an edge its name and its target; the runs say where it is, and one without a run is not offered. Edge breaks in a row share one state, so an earlier one's edges are shown there, dashed with its name. The filter **Edges** shows the end of the design. Every edge offered is checked to give a bevel (`edge-runs.test.ts`). Grooves still follow their Line in a plan ([DF1299](hardening.md#intake-user-feedback-goes-here)), so one over a step is offered, and its row says after the pick what is not cut. **Add edge** and **Chamfer all edges** offer the same edges (DF1272, [ui.md](../conventions/ui.md#edge-break-inspector-eb2)).

## What goes, what stays

| Goes                                                                                    | Replaced by                    |
| --------------------------------------------------------------------------------------- | ------------------------------ |
| `design/edge-height.ts`, `withEdgeHeight`, `materialTopZ` for chamfers                  | Runs with their height         |
| `airsOf` and the wall search in `geometry/chamfer-walls.ts`, rule `recess` for chamfers | Tip floor and the plan's stock |
| `drapePasses` for bevels                                                                | The path on the bevel's plane  |
| The renderer's nominal loops in `edge-pick.ts`                                          | The edges of the step (RE5)    |
| `bottomEdgeFace` (it can put a bottom edge on the top)                                  | The run's own face             |

As built (RE8): `geometry/bevel-slope.ts` with its overcut limits is gone. `edge-height.ts`, `withEdgeHeight`, `airsOf` and `drapePasses` stay for grooves, hole countersinks and parts that are not evaluated. Fillets and round rims follow the runs since DF1168 ([a fillet's tools](../modes/edge-chamfers.md#a-fillets-tools), [round mouths](../modes/edge-chamfers.md#round-mouths-along-their-edges)).

Stays: the edge break feature and its commands, the bevel solids' loft (`chamfer-solids.ts`, fed by runs), levels, tip offset, corner lift, tabs, clamps, roughing. Round mouths keep the exact cone and plunge where the run is one level circle; otherwise they take the general path.

**Existing chamfers** open unchanged and move onto the real edges at the next evaluation. Their toolpaths become outdated once. One with **On** set keeps only the runs on that surface; clearing On bevels them all. Agents: `at` is added to the targets of `design.edgeBreak.add` / `.update`, within the [listing budget](../architecture/llm-api.md).

## Considered and not taken

| Option                                              | Why not                                                                                            |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Complete the operation lists (`floorsOf`, `airsOf`) | Every new kind of cut needs a case in each list; that is how the present faults came about         |
| Name an edge by both surfaces                       | The face changes with every facing or lowering cut, so most chamfers would go stale                |
| Store the picked point and take the nearest edge    | Jumps to a neighbour after a resize                                                                |
| Check only the plan's stock                         | The stock's cells (0.25–0.5 mm) are coarser than a 0.5 mm bevel; waste would again count like part |
| Pick on the finished part                           | An edge break would offer edges that do not exist at its place                                     |

## Questions for the user

One more is in [proposal-part-at-step.md](proposal-part-at-step.md#question-for-the-user).

| #    | Question                                                                                                        | Options (recommended first)                                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| REQ1 | A chamfer that reaches only part of its edge                                                                    | (a) cut that part, warn, export as usual; (b) the same, but export asks for a confirmation                                                            |
| REQ2 | Edges a V-bit cannot bevel: steeper than about 41° with a 90° bit, and the line where a slope meets a flat face | (a) leave them sharp and say so, naming a narrower V-bit where one helps; bevelling with a ball end mill later (RE9); (b) build the ball end mill now |

## Slices

In order. Each is about one agent's day and updates its docs and help article. RE5 needs [PS2](proposal-part-at-step.md#slices) and comes after RE8 (2026-12-22).

| Slice       | What                                                                                                                                                                                                                                                                                    | Tests                                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RE1         | **Done 2026-12-22.** `geometry/part-edges.ts`: runs from a labelled mesh, with analytic XY and Z ([geometry.md](../architecture/geometry.md#edges-of-the-part))                                                                                                                         | Unit: rim, island, step, slope, exit from below, side face; lengths and heights against hand values; no run on tabs or offcuts                                             |
| RE2         | **Done 2026-12-22.** `evaluatePart` returns `edges` before edge breaks ([geometry.md](../architecture/geometry.md#edges-before-an-edge-break)); worker schema                                                                                                                           | The solid equals today's on fixtures with right heights (volume, surfaces); chamfers in a row in any order give one solid; perf budget                                     |
| RE3         | **Done 2026-12-22.** Targets resolve to runs: `at`, On, stale, cut away, copies ([geometry.md](../architecture/geometry.md#which-edges-an-edge-break-takes))                                                                                                                            | A table test of every row of [§ Storing an edge](#storing-an-edge); saved parts still load; commands need no evaluation                                                    |
| RE4         | **Done 2026-12-22.** Bevel solids on runs, g on slopes ([geometry.md](../architecture/geometry.md#bevels-on-the-real-edges))                                                                                                                                                            | Diagnosis cases as tests: later cut, cut from a side face, round mouth, On; volume on 10°, 20°, 30° slopes against the formula                                             |
| RE5         | **Done 2026-12-23.** The picker draws and picks runs ([ui.md](../conventions/ui.md#pick-edges-eb3), [geometry.md](../architecture/geometry.md#edges-of-a-step))                                                                                                                         | Renderer: click, Alt-click, dimmed reasons; hidden e2e: an exit edge and a slope edge picked; axe                                                                          |
| RE6         | **Done 2026-12-22.** Runs in the plan: generation waits, input hash, `beforeWall`, marks stay ([edge-chamfers.md](../modes/edge-chamfers.md#edges-in-the-plan))                                                                                                                         | An unrelated edit keeps the toolpath; a moved edge outdates it; a marked chamfer stays cut                                                                                 |
| RE7         | **Done 2026-12-22.** Tip floor, stretches, tool choice, findings ([edge-chamfers.md](../modes/edge-chamfers.md#stretches)); a mark's own runs (C4) came with DF1167                                                                                                                     | Outline over a step: both levels cut, only the step sharp; waste beside a profile is no wall; the sweep of `chamfer-walls-sweep.test.ts`: no accepted path enters the part |
| RE8         | **Done 2026-12-22.** The slope path with tip offset and roughing (DF725), offcuts beside the edge, the replaced slope check removed ([edge-chamfers.md](../modes/edge-chamfers.md#a-bevel-on-a-slope)); the way out for a slope left in steps is [DF1169](hardening-log.md#intake-rows) | Swept heightmap at 5°–40°: at most 0.02 mm too deep, leftover only at the ends; export's material check clean; goldens change only for sloped edges                        |
| RE9 (later) | Ball end mill for steep edges and slope-to-face edges                                                                                                                                                                                                                                   | With REQ2                                                                                                                                                                  |

RE4 and RE6–RE8 change shared chamfer code and run one after another.

**What each slice repairs** (the cases reproduced for DF1122, on a 100 × 60 × 20 stock). RE2 gives the runs of the part as it is at the chamfer's place in the design; the bevel in the design and its toolpath follow with the slice named.

| Case                                                                         | Runs (RE2)                                       | Bevel                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------- |
| Outline beside its own slot; one side of a mirrored pocket                   | –                                                | Repaired before (`chamfer-fix`)                |
| A lower cut before the chamfer; an edge cut away from below; edges on slopes | −4; whole rim; exact slope                       | Right since RE4                                |
| A cut after the chamfer lowers its edge                                      | 0: the edge at the chamfer's place               | Reported since RE3, with the cut to go after   |
| Outline over a step, with On set                                             | One run per floor: 160 mm at −0.4, 80 mm at −6.4 | Right since RE4; cut in a plan since RE7       |
| The same without On                                                          | None: since RE3 only this bevel is left out      | Right since RE4; cut in a plan since RE7       |
| Hole from the stock's top, faced or pocketed before its chamfer              | −1 and −3, closed circles                        | Right since RE4                                |
| Bottom edge of a through pocket that starts on a facing's floor              | On `stock.bottom`, 100 mm                        | Right since RE3                                |
| A pocket from a side face lowers the top beside a rim                        | −3 along 34 mm, 0 along 86 mm                    | Right since RE4; cut there in a plan since RE7 |

## Risks

- **Runs broken by slivers.** Coinciding faces can leave slivers between two surfaces. RE1 joins runs over gaps up to 0.02 mm and tests touching pockets.
- **Existing chamfers change shape.** That is the aim, but a chamfer cut before may differ from the new design. The mark keeps it as cut (RE6).
- **The plan waits for the evaluation.** On large parts the first chamfer toolpath comes later by one evaluation (232 ms on the stress part, documented).
- **False sharp stretches** from the mesh's 0.01 mm extra material on small round corners. RE7's sweep counts them; the tolerance is one constant.
