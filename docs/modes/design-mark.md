# Design: the mark operation (laser)

Status: implemented (DF234 slice LZ7 of [proposal-laser.md](../plans/proposal-laser.md#7-slices), answer [LZQ5](../plans/proposal-laser.md#questions-for-the-user) (a), accepted 2026-12-14) · Drawn by: [laser-passes.md](laser-passes.md) (`laserLine`, `laserFill`) · Run: [run-laser.md](run-laser.md) · A setup that only marks: [laser-passes.md § A setup that mills nothing](laser-passes.md#a-setup-that-mills-nothing-df831) · Terms: [glossary.md](../glossary.md) (Mark)

A **mark** is design intent that only the laser makes: a label, a logo, a scale or text burnt onto a face. It has a shape and a face, and no depth or tool. How the beam draws it (power, speed, passes, line interval) is the plan's, as for every laser pass.

## Model

`MarkDtoSchema` in [`part.dto.ts`](../../src/core/design/part.dto.ts), `Mark` in [`operation.ts`](../../src/core/design/operation.ts).

| Field              | Kind / values                                                                                                                                                                                           | Default                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `on`               | Face target, as a pocket's ([design-v0.2.md § Face targets](design-v0.2.md#face-targets-generalised-on)): a stock face, a floor, a plane                                                                | `stock.top`                    |
| `shape`            | As a pocket's: rectangle, circle or a named shape (also one of open paths); required on add. A rectangle's corners are sharp unless given. Several named shapes as one: [below](#several-shapes-df1364) | the UI: a 20 × 10 mm rectangle |
| `fill`             | `true`: the beam fills the areas with lines and traces open paths beside them; absent: it traces the outline and the open paths                                                                         | absent (outline)               |
| `name`, `disabled` | As every operation (no `generalTolerance`: nothing is cut)                                                                                                                                              | "Mark n"                       |

- **No tool, no depth.** A mark removes nothing: it is not in the part's solid, its simulation, the material bands or the deviation, and no later operation can start from it (it has no surfaces). A mark has no `tool` arg, and `design.operation.tool.set` refuses it (`input.malformed`, rule `noTool`). It stays in the part's operations (their order is the design order); the solid, the tool choice and the through-depth analyses skip it.
- **Fill needs an area.** Open paths (a single-line text, a drawing of lines) are traced, also beside areas that are filled; `fill` on a mark of open paths alone is the finding `dfm.markFillOpen`, and Plan refuses its laser fill (rule `fillOpen`): trace it as an outline.
- **Stored** as any operation, appended at the end of the part. No schema version change: older files have no mark.
- **Split parts:** a piece takes a mark that lies wholly in it, shifted into the piece; a mark across a split line is a finding on the split (add it to the pieces). Across levels, a mark belongs to the band whose face it lies on (one on a level: the lower band's top; `markZPlan` in [`pieces.ts`](../../src/core/design/split/pieces.ts), since a mark has no depth to cut through a band).
- **Text** with `cut: 'mark'` is not built yet ([§ Text](#text), DF835).

### Several shapes (DF1364)

Implemented 2026-12-24. A line-art logo is one shape per open stroke (an open path is the only item of its shape), so a mark may draw many named shapes as one.

- **Field:** `moreShapeIds` beside the named placement's `shapeId` (`MarkShapeDtoSchema`), only for a mark; every other operation refuses it. Absent = the one shape: records of a single shape are what they were, no migration.
- **One placement:** as an engraved pattern's [motif](engraved-patterns.md#motif-from-the-parts-shapes), the shapes keep their places to each other in their own coordinates, and Position, Anchor, Rotation, Mirror and Scale are of their **common box** (`orientedPlacement` in [`placement.ts`](../../src/core/design/placement.ts)). The motif's record is not reused: it has a lattice, a fit and a size, a mark has a pocket's placement.
- **Outline** traces every edge and path. **Fill** hatches the areas, then traces the open paths in the same pass: someone etching a logo wants all of it, and a stroke has no other way to appear. The inspector says so beside Fill (**Open paths** `n · traced`). Areas of separate shapes that lie over each other are joined before the hatch, so the place they share is filled; holes are made within one shape.
- **Shapes change, the rest stays:** `design.mark.update` with a named `shape` without `center` moves the anchor point with the common box, so the shapes that stay keep their place on the face (to 0.001 mm; a coordinate that is a formula keeps its value). With a `center`, that is where the new box's anchor point goes. Update from file ([import.md](import.md#change-detection-and-update)) keeps them in place the same way; strokes new in the file become shapes of the part, not of the mark.
- **Limit:** 1000 shapes (`MARK_SHAPES_MAX`), from the measurements below; the inspector adds no more and an import says how many it left in the part. A logo beyond it takes a second mark.
- **Used by, removing, Edit:** every one of the shapes counts as used, cannot be removed from the part while the mark draws it, and shows the mark's face in the Shape Editor. The 3D outline, the drag and a piece of a split part take them all; so does each Clones copy.

Measured with [`mark-shapes.perf.ts`](../../src/core/plan/mark-shapes.perf.ts) on 2026-12-24 (ms; nine of ten shapes a stroke of cubics of about 10 lines and arcs, on a 90 × 60 mm area, spot 0.1 mm):

| Shapes | Project | Import | Add | Move | Create plan | Outline program | Fill program | Program lines |
| ------ | ------- | ------ | --- | ---- | ----------- | --------------- | ------------ | ------------- |
| 100    | 152 kB  | 254    | 46  | 23   | 182         | 134             | 127          | 5,562         |
| 300    | 457 kB  | 512    | 89  | 56   | 360         | 265             | 256          | 14,222        |
| 1000   | 1.5 MB  | 1,279  | 221 | 154  | 1,218       | 567             | 740          | 30,882        |
| 2000   | 2.0 MB  | 1,421  | 254 | 174  | 1,522       | 879             | 820          | 33,722        |

The 2000 are simpler strokes: 2000 of the others are over the import's 20,000 lines and arcs, and 1000 already draw most of a pass's 40,000 lines ([laser-passes.md](laser-passes.md)). So 1000 is where other limits begin, with an edit still under a quarter of a second. The program's times include the order of the strokes (nearest end next). Looking up each shape through the command's draft was quadratic (1.3 s for a move at 1000) and is an index now.

## Plan

A mark's plan operation has no tool and one pass: `laserLine` for an outline, `laserFill` for a filled mark, by `fill` ([laser-passes.md § Model](laser-passes.md#model)). The pass is the operation's only one, so there is no cut to switch off; it is a drawn operation as a Line drawn instead of cut is:

- **Order:** with the laser's lane, after everything the spindle cuts in its setup (one head switch per setup).
- **Setup:** by its face's direction, as any operation. A setup of marks only takes Z0 with the [laser's leg](laser-passes.md#a-setup-that-mills-nothing-df831).
- **Power and speed:** the pass's, or a preset of the machine's laser; without either the pass is refused (`noParams`), as every laser pass. DFYOM suggests none for a material.
- **Checks:** those of every laser pass ([laser-passes.md § Checks](laser-passes.md#checks)): no laser on the machine, tool or head in the way, uneven surface, off the stock, tiled or tilted setups. A mark on a floor is drawn on that floor after it is cut.
- **Changing `fill`** in Design switches the pass's type at the next Apply ([`syncPasses`](../../src/core/plan/passes/persisted.ts)); the values both types have (preset, power, speed, passes, focus) stay, the others go.
- **The pass is kept:** it cannot be removed or switched off (`plan.passes.update` refuses, rule `lastCut`), nor changed to another type (`notForOperation`). To leave a mark out, switch its operation off in Plan, or the mark in Design.
- A pass edit with neither `id` nor `type` targets the mark's laser pass.

## Checks (DFM)

| Rule                   | Severity | When                                                                                                                                                                                                |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.shapeOutsideFace` | warning  | The shape reaches beyond the stock face (params `mark: true`, `by`; `wholly`: nothing is left to draw)                                                                                              |
| `dfm.markCutAway`      | warning  | A facing, or a pocket that is not a roughing level, from the same side removes the surface under what the mark draws (`by`): the beam would be out of focus there; mark that floor or move the mark |
| `dfm.markFillOpen`     | warning  | `fill` on a mark that has no area at all (open paths only): the laser draws nothing; trace it as an outline                                                                                         |

Code: [`mark-checks.ts`](../../src/core/geometry/mark-checks.ts).

No tool checks: a mark has no tool.

## Text

Planned, not built (DF835): the [text feature](text.md)'s `cut` takes `mark` beside `engrave` and `pocket`: the owned operation is a mark `<id>_mark` on the glyph shape, with `fill` for an outline font and without for a single-line one. Until then a text is marked by converting its glyphs to a named shape and marking that.

## UI

- **Add › Mark** (operations group, [`add-items.ts`](../../src/renderer/src/modes/design/add-items.ts)) with a **Laser** chip (`StatusChip` tone `laser`, out of the item's accessible name: its description says laser): a 20 × 10 mm rectangle in the middle of the selected face (or the top), selected. The empty list and the face's buttons say **Add mark** without the chip (DF836).
- **Inspector** (`case 'mark'` in [`OperationFields.tsx`](../../src/renderer/src/modes/design/OperationFields.tsx)): a **Laser** chip in the header, the **Shape** group as a pocket's ([below](#following-a-shape-df1362)), the **Mark** group with **On** and **Fill** (Outline | Fill; Fill disabled for open paths, with the reason in its name), and an (i) that says power, speed and line interval are set in Plan. No Tool group.
- **Move in the view:** a mark has a pocket's handles while `Ctrl` is held ([ui.md § Move and resize in the view](../conventions/ui.md#move-and-resize-in-the-view-df1190)).
- **Navigator:** its row has the laser line icon (`pass-laserLine`, `pass-laserFill` when filled); no chip.
- **3D view:** every mark's outline in the laser colour (`--laser`) on its face; no cut. A filled mark shows its outline too (its hatch: DF837).

### Following a shape (DF1362)

Implemented 2026-12-24. The user (Telegram #1254): neither Mark nor Engraved pattern could be set in the UI to follow a shape. The model and the commands always took one; the inspector showed no Shape field for a mark.

- **Shape** is the pocket's [picker](../conventions/ui.md#shape-in-the-operation-inspector): Rectangle, Circle, the part's shapes, New shape…, Edit shape…, Import drawing…, Convert to shape, Place as drawn; Position, Mirror, Scale, Anchor and Rotation follow the choice. Open paths can be picked: they are traced, and Fill is disabled for them. A pocket's corner fixes and a profile's Side are not there.
- **Import drawing…** starts with "Shapes: One per file"; the choice stays the user's. The mark draws the whole drawing: its closed outlines as one shape, each open path as its own ([several shapes](#several-shapes-df1364)), one undo step. The report says how many.
- **Several shapes:** Shape then reads "n shapes"; another choice there draws that one alone. **Drawn shapes** lists them (outline and name; arrows move, Enter edits, Delete takes out), with **Edit shape** and **Remove from mark** for the chosen row ([`MarkShapes.tsx`](../../src/renderer/src/modes/design/MarkShapes.tsx)). **Add shape** offers the part's other shapes, New shape… and Import drawing…, and leaves the drawn ones in place. A closed list of more than 60 options mounts them when it opens ([`Select`](../../src/renderer/src/ui/Select/Select.tsx)).
- **In Plan** a mark's fields are read-only: `plan.design.operation.update` takes no mark.

## Agent API

`design.mark.add { partId, shape, on?, fill?, name? }` and `design.mark.update { partId, operationId, … }`; neither takes a tool or a tolerance. `shape` is listed as "As design.pocket.add shape"; its `moreShapeIds` and the update without `center` are not in `tools/list` (budget): the primer's operation args line and the typed API name them. `plan.design.operation.update` does not take a mark (its args are a mark's whole design). `plan.operation.list` and `plan.get` show the mark's plan operation with its laser pass; its params by `plan.pass.types`. Cost in `tools/list`: [llm-api.md § Budget](../architecture/llm-api.md).

## Testing

`src/core/design/mark.test.ts` (commands, model, the worker's input schema, DFM, a split part), `src/core/design/mark-shapes.test.ts` (several shapes: placement, fill, added and removed in place, used by, Clones, split, Update from file), `src/core/plan/mark-shapes.perf.ts` (budgets at the limit), `src/core/plan/mark-plan.test.ts` (passes, order, a marks-only setup, refusals), `src/core/post/mark-post.test.ts` (golden G-code [`design-marks.nc`](../../src/core/post/__golden__/laser/design-marks.nc) of an outline and a filled mark beside a pocket), `src/renderer/src/modes/design/Mark.test.tsx` (Add › Mark, the inspector, a drawing and a new shape from the picker, axe), `src/core/post/svg-shapes.test.ts` (an SVG's closed and open shape traced and filled, alone and as one mark, areas over each other, to the exported program), `e2e/design-mark.e2e.ts` (Add › Mark in Design to a simulated laser run), `e2e/follow-shape.e2e.ts` (a drawing imported from the picker, the mark dragged; a line-art logo of over 200 shapes as one mark, to its toolpath). Not tested: a mark on a user plane or a side face run on the machine, and a mark across a split level (DF838).
