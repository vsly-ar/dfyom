# Design: the surface finish operation

Status: implemented (hardening DF1359 slice a, FP4a of [proposal-facing-patterns.md](../plans/proposal-facing-patterns.md#surface-finish-the-operation), accepted 2026-12-24; touch spots are slice b, brushing is FP5) · Pattern: [decorative finishes](../plans/proposal-plan-workbench.md#implementation-pw15) (Perlée) · Built after the [mark](design-mark.md) · Terms: [glossary.md](../glossary.md) (Surface finish, Perlage)

A **surface finish** gives a flat face a look and leaves it where it is. It has a face, an optional shape and a kind of finish, and no depth. Today's one kind is **perlage**: overlapping swirled spots, cut 0.05 mm deep with an end mill. A pattern that cuts a face to size (crosshatch, rings) is the [facing's own](covering-finish.md).

## Model

`SurfaceFinishDtoSchema` in [`part.dto.ts`](../../src/core/design/part.dto.ts), `SurfaceFinish` in [`operation.ts`](../../src/core/design/operation.ts).

| Field              | Kind / values                                                                                                                            | Default             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `on`               | A flat face: a stock face, the floor of a facing or of a blind pocket, a user plane                                                      | as a mark's         |
| `shape`            | As a pocket's: rectangle, circle or a named shape with an area. A rectangle's corners are sharp unless given                             | absent (whole face) |
| `finish`           | `{ kind: 'perlage' }`. A value with a kind of its own, so brushed joins as `{ kind: 'brushed', angle }` without a change to stored parts | perlage             |
| `name`, `disabled` | As every operation (no `generalTolerance`: nothing is cut to a size)                                                                     | "Surface finish n"  |

- **The surface's Z does not change** for anything that reads it: the solid, the material bands, the deviation and the depth analyses skip a surface finish, as they skip a mark. It owns no surface, so nothing can start on it.
- **No tool in Design.** Tool, spot depth, pitch and feeds are the plan's. `design.operation.tool.set` refuses it (`input.malformed`, rule `noTool`).
- **Refused** (`model.invariant`): a user plane without a shape (rule `planeOperation`: a plane has no outline to cover), a tab's top (`finishFace`) and a shape of open paths (`openNeedsOn`). A sloped floor is no face an operation can start on (`onSurface`), and a through pocket has no floor to name.
- **Stored** as any operation, at the end of the part. No schema version change: older files have none.
- **Split parts:** a piece takes a finish that lies wholly in it, as a [mark](design-mark.md#model); one across a split line is a finding on the split.

## Plan

- **One pass**, `perlee`, with a tool of its own. The plan operation itself has none, as a mark's; the machining view has only `<op>_perlee`, which every decorative pass is [machined as](../plans/proposal-plan-workbench.md#implementation-pw14).
- **The pass is kept:** it cannot be removed or switched off (rule `lastCut`); switch the operation off instead. A pass edit with neither `id` nor `type` targets it.
- **Tool by default:** a flat end mill the plan already uses, so the finish costs no new tool: the one that cut the floor, else the largest at most half as wide as the finished area; without one, the [library's](../plans/proposal-plan-workbench.md#implementation-pw15) nearest to 1/4". `finishTool` in [`finish.ts`](../../src/core/plan/passes/finish.ts). The kinds a finish takes are listed per finish there, so a brush or a soft polishing point is one more entry.
- **Spot depth** 0.05 mm; spot Ø, pitch and angle as Perlée's (2 × tool Ø, half the spot, 0°).
- **Feeds:** the pass's own, from the tool's preset or by the calculator at a full slot of the tool. A spot 0.05 mm deep loads the tool far less; the chip load is what matters there.
- **Order** ([`finishDependencies`](../../src/core/plan/order.ts)): after every cut of its setup, so no later chip scratches it, and before a cut that frees the part. A chamfer that has to follow that cut follows the finish too. An order the user sets is kept.
- **Where the spots go:** the face, or the shape on it, up to its edge. On a floor with walls the tool stays clear of them by its radius and the floor's fillet; out of the [clamps](workholding.md) by its whole width and their margin, crossing them at the clearance height, and Checks name the area left bare. A spot that crosses the edge is cut up to it.
- **Spot Ø = tool Ø** (or less): the tool goes straight down and up, one print per spot. Perlée had no cutting move there before.

### Perlée on a facing or pocket

A plan that has the decorative pass keeps it and its values. **Add pass** no longer offers it, and `plan.operation.update` refuses to add one (rule `notForOperation`): add a surface finish.

## Brushed

Status of this section: the tool and the program with the spindle off are implemented (FP5, DF1360); the operation follows. Physics, sources and the force estimate: [proposal § Brushing](../plans/proposal-facing-patterns.md#brushing).

A wire **brush** dragged over the face in straight strokes leaves a grain. It takes next to nothing off, so the surface's Z, and all that is worked out from it, stays.

### The brush

Tool type `brush`, an end brush: its fields are in [library.md](../architecture/library.md#brush). It is offered for a brushed finish and for nothing else.

**Touching off:** Z0 is the free bristle tips just touching, by hand: lower the brush with the spindle off until a sheet of paper under it drags. Never on a tool setter or a touch plate: bristles bend before the plate moves, and steel wire closes the circuit early or late.

### The spindle stays off

The rule belongs to the **brush's stretch of the program** (its tool change up to the next), never to a setting:

- A toolpath with `spindleSpeed: 0` means off, and only a `brush` may have it. `toMachiningProgram` refuses it for any other tool.
- The stretch opens with `M5` and holds no `M3`. The next tool always gets its own `M3`, whatever ran before.
- The post refuses a feed with the spindle off for every other tool, as before, and for a brush only if its tool change is what stopped it.
- A hand-switched spindle: the program pauses with "Stop the spindle" before the brush moves, also when it is the first tool.
- Resume, start at a line and feed-hold keep the spindle as the stretch has it ([recovery](run-recovery.md)): off.
- The virtual machine reports a cutting tool in material with the spindle off, as before; bristles in contact are no cut and raise nothing.
- A brush with a speed runs like any tool, up to its own **max speed**. A machine that cannot turn that slowly is an error: the speed is never raised to the spindle's minimum.

## Checks

| Rule                   | Severity | When                                                                                                                                                                                |
| ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.finishCutAway`    | warning  | A facing from the same side lowers the surface under the finish, or a pocket takes all of it (`by`): finish that floor instead. A pocket in part of it is normal: its spots cut air |
| `dfm.shapeOutsideFace` | warning  | The shape lies wholly beyond the face: nothing is finished. A shape that hangs over an edge is cut up to the edge                                                                   |

The first two by [`finish-checks.ts`](../../src/core/geometry/finish-checks.ts). In Plan, those of a decorative pass (`decorTool`, `decorDepth`, `decorThrough`, `decorPitch`, `decorGap`), and `noTool` (error) while the pass has no tool.

## What the simulation shows

Full discs. The end of a flat end mill is ground hollow, so a real spot is a **ring** near the tool's edge with an untouched middle, and the swirl leaves arcs. The look depends on the tool's grind and the machine's tram; only a test cut tells. The (i) of the pass says so.

## UI

- **Add › Surface finish** (operations group): the selected face, or the top, whole. Also on the face's buttons.
- **Inspector:** **On**, **Area** (Whole face | Shape); with Shape the [shape picker](../conventions/ui.md#shape-in-the-operation-inspector) of a pocket: a shape of the part, New shape…, Import drawing…. No Tool group. The finish's kind is not shown until there are two.
- **3D view:** the selected one's outline on the face in the colour of the selection, the shapes of the others dashed; the shape has a pocket's handles. No cut.
- **Plan:** the operation's one pass, **Perlée**, with Tool, Max depth, Spot Ø, Pitch, Angle, Edge margin, and its feeds. No Tool group of the operation: the pass's is the one.

## Agent API

`design.surfaceFinish.add { partId, on?, shape?, anchor?, finish?, name? }` and `design.surfaceFinish.update { partId, operationId, … }` (`shape: null`: the whole face). Callable, not in `tools/list` (budget), as the plain chamfer's: the primer names them. `plan.design.operation.update` takes none.

## Cutting time

A 100 × 60 mm face, Ø 6 mm end mill, spots Ø 12, pitch 6, 0.05 mm deep, by the generated toolpath (2026-12-24):

| Feed                                                        | Time     |
| ----------------------------------------------------------- | -------- |
| 205 mm/min: the calculator, one flute in 6061 at 16 170 rpm | 18.5 min |
| 436 mm/min                                                  | 8.9 min  |
| 800 mm/min: a tool preset                                   | 5.8 min  |
| 900 mm/min                                                  | 5.4 min  |

The calculator's feed is that of a full-depth slot; a spot this shallow takes more, so the time is the user's to choose under Feeds. The swirl is most of it: touch spots (slice b) would leave it out.

## Testing

- [`surface-finish.test.ts`](../../src/core/design/surface-finish.test.ts) (design): the commands, `shape: null`, the refusals, a floor's fillet, the solid unchanged, the two checks.
- [`surface-finish.test.ts`](../../src/core/plan/surface-finish.test.ts) (plan), read off the exported program: the default tool and values, the spots' depth and cover, the order with a freeing profile and with a cut added later, walls with a fillet, a round shape's edge, a clamp, spot Ø = tool Ø, the one pass kept, Perlée refused on a facing.
- [`decor.test.ts`](../../src/core/plan/passes/decor.test.ts): an older plan's perlée pass is kept, edited and rebuilt.
- [`FinishOutline.test.tsx`](../../src/renderer/src/viewport/FinishOutline.test.tsx): the selected finish is outlined in Design.
- [`surface-finish.e2e.ts`](../../e2e/surface-finish.e2e.ts): Add › Surface finish to the played simulation.

## Limits

- A finish on a user plane or a side face is not tried on a machine.
- The order is the default's; a cut the user moves after the finish raises no finding.
- Soft polishing points (rubber, felt) are planned, not built ([DF1367](../plans/hardening.md#intake-user-feedback-goes-here)).
