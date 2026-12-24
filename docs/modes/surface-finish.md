# Design: the surface finish operation

Status: implemented (hardening DF1359 slice a and DF1360, FP4a and FP5 of [proposal-facing-patterns.md](../plans/proposal-facing-patterns.md#surface-finish-the-operation), accepted 2026-12-24; touch spots are DF1359 slice b) · Pattern: [decorative finishes](../plans/proposal-plan-workbench.md#implementation-pw15) (Perlée) · Built after the [mark](design-mark.md) · Terms: [glossary.md](../glossary.md) (Surface finish, Perlage)

A **surface finish** gives a flat face a look and leaves it where it is. It has a face, an optional shape and a kind of finish, and no depth. Two kinds: **perlage**, overlapping swirled spots cut 0.05 mm deep with an end mill, and **[brushed](#brushed)**, a straight grain from a wire brush. A pattern that cuts a face to size (crosshatch, rings) is the [facing's own](covering-finish.md).

## Model

`SurfaceFinishDtoSchema` in [`part.dto.ts`](../../src/core/design/part.dto.ts), `SurfaceFinish` in [`operation.ts`](../../src/core/design/operation.ts).

| Field              | Kind / values                                                                                                                   | Default             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `on`               | A flat face: a stock face, the floor of a facing or of a blind pocket, a user plane                                             | as a mark's         |
| `shape`            | As a pocket's: rectangle, circle or a named shape with an area. A rectangle's corners are sharp unless given                    | absent (whole face) |
| `finish`           | `{ kind: 'perlage' }` or `{ kind: 'brushed', angle }`; `angle` is the grain's, from the face's X axis (0° when absent on input) | perlage             |
| `name`, `disabled` | As every operation (no `generalTolerance`: nothing is cut to a size)                                                            | "Surface finish n"  |

- **The surface's Z does not change** for anything that reads it: the solid, the material bands, the deviation and the depth analyses skip a surface finish, as they skip a mark. It owns no surface, so nothing can start on it.
- **No tool in Design.** Tool, spot depth, pitch and feeds are the plan's. `design.operation.tool.set` refuses it (`input.malformed`, rule `noTool`).
- **Refused** (`model.invariant`): a user plane without a shape (rule `planeOperation`: a plane has no outline to cover), a tab's top (`finishFace`) and a shape of open paths (`openNeedsOn`). A sloped floor is no face an operation can start on (`onSurface`), and a through pocket has no floor to name.
- **Stored** as any operation, at the end of the part. No schema version change: older files have none.
- **Split parts:** a piece takes a finish that lies wholly in it, as a [mark](design-mark.md#model); one across a split line is a finding on the split.

## Plan

- **One pass**, `perlee` or, brushed, `brush`, with a tool of its own. Another kind chosen in Design replaces the pass on the next rebuild: nothing of a brush's values fits spots. The plan operation itself has none, as a mark's; the machining view has only `<op>_perlee`, which every decorative pass is [machined as](../plans/proposal-plan-workbench.md#implementation-pw14).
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

Status of this section: implemented (FP5, DF1360), **not tried on a machine**. Physics, sources and the force estimate: [proposal § Brushing](../plans/proposal-facing-patterns.md#brushing).

A wire **brush** dragged over the face in straight strokes leaves a grain. It takes next to nothing off, so the surface's Z, and all that is worked out from it, stays.

### The brush

Tool type `brush`, an end brush: its fields are in [library.md](../architecture/library.md#brush). It is offered for a brushed finish and for nothing else.

**Touching off:** Z0 is the free bristle tips just touching, by hand: lower the brush with the spindle off until a sheet of paper under it drags. Never on a tool setter or a touch plate: bristles bend before the plate moves, and steel wire closes the circuit early or late.

### Press

**Press** is how far the free tips would hang below the face: the program's Z. L is the free bristle length.

|         |                                                           |
| ------- | --------------------------------------------------------- |
| Default | 10 % of L, at least 1 mm                                  |
| Least   | 0.5 mm; under 1 mm a hint (`brushPressLow`)               |
| Most    | 25 % of L: thick wire stays bent beyond it (`brushPress`) |

- **Reach:** bent tips stand √(5/3 · press · L) sideways, 8.2 mm for 2 mm on 20 mm bristles. Clearances and run-outs use it.
- **Force:** `brushForce` in [`brush.ts`](../../src/core/toolpath/brush.ts): the buckling load of one wire, once with a free and once with a held tip (× 8.2), × the wires of a brush 30 % full. A range, not a figure, and an estimate never measured. A brush without a wire is taken as stainless 0.15 mm. Over 250 N at the upper end is a warning (`brushForce`); that limit is a judgement.
- **Test strip** (`testStrip`): instead of the face, one row of up to 50 mm per press, side by side in the middle of the area: 1 mm, the default, 1.5 × the default and the most. `brushStrip` says so until it is off. On a narrow area the rows lie closer.

### The path

- **Rows** along the grain, ½ brush Ø apart (**Spacing**), the first and the last on the edges of the area. **One way** by default, so the light falls on the whole face alike; **Zigzag** leaves stripes.
- **In and out beside the part:** the brush goes down R + 1 mm outside the stock, in air, and runs onto the face sideways. Past the far edge it goes on by R + reach + 1 mm at full press. There the bristles **spring straight and flick off the edge**; only then does it go up.
- **No room beside the part, or an area that ends inside the face:** the press comes and goes over 10 mm along the row, so its ends fade. The same on a pocket floor. A row at less than about 20° to the edge does so too. A short row gets less press: the ramp is never steeper than 1 : 2.
- **Clear of walls and of the [clamps](workholding.md)** by R + reach, run-outs included, down to 1 mm below the tips. A clamp lower than that is brushed over. What stays bare is named in Checks. A pocket narrower than 2 · (R + reach) gets nothing.

### Feeds of a brush

2000 mm/min within the machine's limits, 600 mm/min down (in air), the spindle off. No calculator, level or preset: a brush cuts no chip. **Spindle** On enters a speed, at first half the brush's max.

### The spindle stays off

The rule belongs to the **brush's stretch of the program** (its tool change up to the next), never to a setting:

- A toolpath with `spindleSpeed: 0` means off, and only a `brush` may have it. `toMachiningProgram` refuses it for any other tool.
- The stretch opens with `M5` and holds no `M3`. The next tool always gets its own `M3`, whatever ran before.
- The post refuses a feed with the spindle off for every other tool, as before, and for a brush only if its tool change is what stopped it.
- A hand-switched spindle: the program pauses with "Stop the spindle" before the brush moves, also when it is the first tool.
- Resume, start at a line and feed-hold keep the spindle as the stretch has it ([recovery](run-recovery.md)): off.
- The virtual machine reports a cutting tool in material with the spindle off, as before; bristles in contact are no cut and raise nothing.
- A brush with a speed runs like any tool, up to its own **max speed**. A machine that cannot turn that slowly is an error: the speed is never raised to the spindle's minimum.

### In Run

The pre-flight asks for eye protection when the setup's program holds a brush pass: wire comes off, also with the spindle off.

## Checks

| Rule                   | Severity | When                                                                                                                                                                                |
| ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.finishCutAway`    | warning  | A facing from the same side lowers the surface under the finish, or a pocket takes all of it (`by`): finish that floor instead. A pocket in part of it is normal: its spots cut air |
| `dfm.shapeOutsideFace` | warning  | The shape lies wholly beyond the face: nothing is finished. A shape that hangs over an edge is cut up to the edge                                                                   |

Of a brush pass, by [`passes/brush.ts`](../../src/core/plan/passes/brush.ts): `brushPress` (error), `brushPressLow` (hint), `brushSpacing` (error, under 2 % of the Ø), `brushGap` (warning, wider than the brush), `brushThin` (warning: less material under the face than the press + 1 mm, so the run-out brushes what lies under the part), `brushForce` (warning), `brushWire` (warning: carbon steel on aluminium leaves rust), `brushSpeed` (error: over the brush's max, or none known), `brushStrip` (hint).

The first two of the table by [`finish-checks.ts`](../../src/core/geometry/finish-checks.ts). In Plan, those of a decorative pass (`decorTool`, `decorDepth`, `decorThrough`, `decorPitch`, `decorGap`), and `noTool` (error) while the pass has no tool.

## What the simulation shows

**Brushed:** the stock does not change. Drawing, simulation and 3D view lay a grain of fine scratches over the brushed area, a picture and not the real depth or shine.

**Perlage:** Full discs. The end of a flat end mill is ground hollow, so a real spot is a **ring** near the tool's edge with an untouched middle, and the swirl leaves arcs. The look depends on the tool's grind and the machine's tram; only a test cut tells. The (i) of the pass says so.

## UI

- **Add › Surface finish** (operations group): the selected face, or the top, whole. Also on the face's buttons.
- **Inspector:** **On**, **Area** (Whole face | Shape); with Shape the [shape picker](../conventions/ui.md#shape-in-the-operation-inspector) of a pocket: a shape of the part, New shape…, Import drawing…. No Tool group. **Finish** (Brushed | Perlage, each with a small picture) and, brushed, **Angle**.
- **3D view:** the selected one's outline on the face in the colour of the selection, the shapes of the others dashed; the shape has a pocket's handles. No cut.
- **Plan:** the operation's one pass, **Perlée**, with Tool, Max depth, Spot Ø, Pitch, Angle, Edge margin, and its feeds; or **Brushing**, with Tool, Press, Spacing, Pattern, Test strip, the estimated Force (read-only) and Feed, Plunge rate and Spindle (Off | On, then its speed). The grain's angle is Design's. No Tool group of the operation: the pass's is the one.

## Agent API

`design.surfaceFinish.add { partId, on?, shape?, anchor?, finish?, name? }` and `design.surfaceFinish.update { partId, operationId, … }` (`shape: null`: the whole face). `finish` is `{ kind?, angle? }`; an angle alone means brushed. Callable, not in `tools/list` (budget), as the plain chamfer's: the primer names them. `plan.design.operation.update` takes none.

## Cutting time

**Brushed**, 100 × 60 mm, Ø 12 mm brush, 6 mm spacing, one way at 2000 mm/min: 1.3 min, zigzag 0.8 min.

**Perlage:** A 100 × 60 mm face, Ø 6 mm end mill, spots Ø 12, pitch 6, 0.05 mm deep, by the generated toolpath (2026-12-24):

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
- [`brushed-finish.test.ts`](../../src/core/plan/brushed-finish.test.ts), read off the exported program: rows, press, down and up beside the part, spindle never started, order, clamp, pocket floor, test strip, limits, speed, the pass replaced with the finish's kind. [`brush.test.ts`](../../src/core/toolpath/brush.test.ts): press, reach, force and the drawn grain; [`post/brush.test.ts`](../../src/core/post/brush.test.ts): the spindle through post and resume.
- [`decor.test.ts`](../../src/core/plan/passes/decor.test.ts): an older plan's perlée pass is kept, edited and rebuilt.
- [`FinishOutline.test.tsx`](../../src/renderer/src/viewport/FinishOutline.test.tsx): the selected finish is outlined in Design.
- [`surface-finish.e2e.ts`](../../e2e/surface-finish.e2e.ts): Add › Surface finish to the played simulation, perlage and brushed.

## Limits

- **Nothing of a brushed finish is tried on a machine**: the force, the reach and the look are worked out, not measured.
- A run started from a line in the middle of a brushed row goes straight down onto the face at full press. Start at the pass instead.
- The run-out past the edge may leave the machine's travel; the usual travel check says so.
- Only an end brush: a tapered or a cup brush and wire wheels are not modelled ([DF1368](../plans/hardening.md#intake-user-feedback-goes-here)).
- A finish on a user plane or a side face is not tried on a machine.
- The order is the default's; a cut the user moves after the finish raises no finding.
- Soft polishing points (rubber, felt) are planned, not built ([DF1367](../plans/hardening.md#intake-user-feedback-goes-here)).
