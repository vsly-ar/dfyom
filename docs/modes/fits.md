# Fits: cut size and size adjustment

Status: implemented (FR1, 2026-12-17); bores (FR2) and the deviation map's note (DF854) open · Design: [proposal-fits-and-repeats.md § 1. Fits](../plans/proposal-fits-and-repeats.md#1-fits) (accepted; FRQ1–FRQ5 decided (a)) · Builds on: [quantities.md § Tolerance](../architecture/quantities.md#tolerance), [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types) (the walls pass), [roughing.md](roughing.md) · Help: `src/core/help/articles/plan/fits.md` · Terms: [Cut size, Size adjustment, Limits](../glossary.md)

A wall drawn with limits is cut at the middle of its limits, and a measured test cut is corrected by one signed number on the walls pass. The rules, the reasons and the machine risks are in the [proposal](../plans/proposal-fits-and-repeats.md#cut-size); this page records how FR1 is built.

## Model

| Piece             | Where                                                                                                          | What                                                                                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Written tolerance | `writtenTolerance` in `src/core/design/cut-size.ts`                                                            | A literal's tolerance (`22 +0.02/+0.01`) or an expression's trailing one (`(D + 1) +0.05/0`). One carried in from a reference is not written (FRQ1): `D + 1` is cut at its value                                             |
| Cut size          | `cutValue`, `cutShapeOf` (same file)                                                                           | Exact: nominal + (upper + lower)/2 + adjustment, in rationals; floats only at the geometry                                                                                                                                   |
| Which sizes       | `cutShapeOf`                                                                                                   | An inline circle's diameter, a rectangle's length and width (each by itself, rotated too), a shape item's sizes (circle and polygon diameter, rectangle and obround length and width). Not positions, corner radii or depths |
| Adjustment        | `sizeAdjustment`, a walls pass key of pockets and profiles (`src/core/plan/strategy.ts`)                       | Signed length, wanted − measured, ± 0.5 mm, absent = 0. Overridable per target on a shared walls pass. A drilling refuses it ("bore it with an end mill")                                                                    |
| Where it applies  | `cutOperationGeometry` (`src/core/design/geometry-input.ts`), `targetGeometry` (`src/core/toolpath/inputs.ts`) | Only the toolpath's target geometry of a pocket or profile. Design, its 3D model, DFM, edge breaks, tabs and pins keep the nominal                                                                                           |
| Roughing          | `planSizeAdjustment` (`src/core/plan/fits.ts`)                                                                 | An `<op>_rough` plan operation and an owned `<id>_roughing` design operation take the owner's adjustment, so the roughing leaves its stock on the adjusted wall                                                              |
| Hash              | `src/core/plan/inputs.ts`                                                                                      | The adjustment joins the input hash only when set; a plan without a written asymmetric tolerance and without an adjustment keeps its inputs byte for byte                                                                    |

### Geometry

- **Inline circle and rectangle**: the sizes are replaced by their cut sizes; the shape keeps its nominal geometric centre whatever its anchor, so every wall moves by half the change. A rectangle's corner radius is kept, at most half the narrower cut side (a round rectangle stays round).
- **Named shape**: each item is cut at the middle of its own limits, in the nominal placement frame (bounds and anchor come from the nominal shape); then the region is offset by half the adjustment and its loops re-chained from their start point. A tab's position along an offset outline can move by up to half the adjustment.
- A cut size of 0 or less is refused (`plan.check`, rule `cutSize`).

## Findings

| Code                 | Severity | When                                                                                  |
| -------------------- | -------- | ------------------------------------------------------------------------------------- |
| `plan.fit.depth`     | warning  | A pocket, profile, drilling or facing depth whose nominal lies outside its own limits |
| `plan.fit.edgeBreak` | info     | An adjustment above 0.1 mm on an operation with edge breaks: their width changes      |
| `plan.check` cutSize | error    | The adjustment leaves no size to cut                                                  |

A pocket narrower than the tool after the adjustment is refused by the generator as today.

## UI

In the walls pass (Plan dock, Passes), after Finishing allowance: **Size adjustment** (a length, default 0, step in hundredths) and under it a read-only **Cut size** line: `Ø 22.015 limits 22.01 – 22.02` for a circle, `L … W …` for a rectangle, `Each wall +0.05` for a named shape (`src/renderer/src/modes/plan/CutSize.tsx`). **Measured…** opens a small panel: Measured, Wanted (default: the middle of the limits of the first size) and the resulting adjustment; Apply adds wanted − measured to the adjustment already there, one `plan.operation.update`. The (i) says to measure before unclamping and to cut the first part 0.1 mm small.

## Agent API

`plan.operation.update { passes: [{ type: 'walls', params: { sizeAdjustment: '+0.055' } }] }`; `plan.pass.types` describes the key. No new tool, `tools/list` unchanged (119,322 characters).

## Tests

- `src/core/plan/fits.test.ts`: the acceptance (Ø 22 +0.02/+0.01 finishing wall at 22.015 ± 0.001, 21.985 after −0.03), byte-equal inputs without either (no tolerance, `±`, an adjustment set back to 0), a rectangle with one toleranced side, a named shape and a shape item, an outside profile, an inch project, the roughing pass on the adjusted wall, the refusals and findings.
- `src/core/design/cut-size.test.ts`: written vs propagated tolerance, exact cut values, a round rectangle.
- `src/renderer/src/modes/plan/CutSize.test.tsx` and `e2e/fits.e2e.ts`: the Cut size line and Measured….

## Not in FR1

- Helical bores: their walls pass is FR2.
- The [deviation](deviation.md) map compares with the nominal reference; naming the operation's adjustment beside the value is DF854.
