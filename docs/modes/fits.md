# Fits: cut size and size adjustment

Status: implemented (FR1, FR2 2026-12-17; the deviation map's note DF854 2026-12-17) · Design: [proposal-fits-and-repeats.md § 1. Fits](../plans/proposal-fits-and-repeats.md#1-fits) (accepted; FRQ1–FRQ5 decided (a)) · Builds on: [quantities.md § Tolerance](../architecture/quantities.md#tolerance), [proposal-plan-workbench.md § Pass types](../plans/proposal-plan-workbench.md#pass-types) (the walls pass), [roughing.md](roughing.md) · Help: `src/core/help/articles/plan/fits.md` · Terms: [Cut size, Size adjustment, Limits](../glossary.md)

A wall drawn with limits is cut at the middle of its limits, and a measured test cut is corrected by one signed number on the walls pass. The rules, the reasons and the machine risks are in the [proposal](../plans/proposal-fits-and-repeats.md#cut-size); this page records how FR1 and FR2 (helical bores) are built.

## Model

| Piece             | Where                                                                                                          | What                                                                                                                                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Written tolerance | `writtenTolerance` in `src/core/design/cut-size.ts`                                                            | A literal's tolerance (`22 +0.02/+0.01`) or an expression's trailing one (`(D + 1) +0.05/0`). One carried in from a reference is not written (FRQ1): `D + 1` is cut at its value                                             |
| Cut size          | `cutValue`, `cutShapeOf` (same file)                                                                           | Exact: nominal + (upper + lower)/2 + adjustment, in rationals; floats only at the geometry                                                                                                                                   |
| Which sizes       | `cutShapeOf`                                                                                                   | An inline circle's diameter, a rectangle's length and width (each by itself, rotated too), a shape item's sizes (circle and polygon diameter, rectangle and obround length and width). Not positions, corner radii or depths |
| Adjustment        | `sizeAdjustment`, a walls pass key of pockets, profiles and (FR2) helical bores (`src/core/plan/strategy.ts`)  | Signed length, wanted − measured, ± 0.5 mm, absent = 0. Overridable per target on a shared walls pass. A drilled hole refuses it ("bore it with an end mill")                                                                |
| Where it applies  | `cutOperationGeometry` (`src/core/design/geometry-input.ts`), `targetGeometry` (`src/core/toolpath/inputs.ts`) | Only the toolpath's target geometry of a pocket, a profile or (FR2) a helical bore. Design, its 3D model, DFM, edge breaks, tabs and pins keep the nominal                                                                   |
| Roughing          | `planSizeAdjustment` (`src/core/plan/fits.ts`)                                                                 | An `<op>_rough` plan operation and an owned `<id>_roughing` design operation take the owner's adjustment, so the roughing leaves its stock on the adjusted wall                                                              |
| Hash              | `src/core/plan/inputs.ts`                                                                                      | The adjustment joins the input hash only when set; a plan without a written asymmetric tolerance and without an adjustment keeps its inputs byte for byte                                                                    |

### Geometry

- **Inline circle and rectangle**: the sizes are replaced by their cut sizes; the shape keeps its nominal geometric centre whatever its anchor, so every wall moves by half the change. A rectangle's corner radius is kept, at most half the narrower cut side (a round rectangle stays round).
- **Named shape**: each item is cut at the middle of its own limits, in the nominal placement frame (bounds and anchor come from the nominal shape); then the region is offset by half the adjustment and its loops re-chained from their start point. A tab's position along an offset outline can move by up to half the adjustment.
- A cut size of 0 or less is refused (`plan.check`, rule `cutSize`).

## Bores (FR2)

A helical bore (a drilling cut by an end mill, cycle `helix`) has a wall like a circle pocket, so it is cut to its limits and can be lapped. A drilled hole (a drill's cycle) keeps the drill's size.

| Piece         | Where                                                           | What                                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cut size      | `targetGeometry` (`src/core/toolpath/inputs.ts`)                | The bore's diameter at the middle of its written limits plus the size adjustment (`cutValue`), with or without a walls pass. A bore without a written asymmetric tolerance and without an adjustment keeps its inputs byte for byte                                                             |
| Walls pass    | `PASS_FIELDS.walls.drilling` (`src/core/plan/passes/fields.ts`) | `finishAllowance`, `finishStepdown`, `sizeAdjustment`. An optional pass type of a drilling whose tool is an end mill (`boredByEndMill`, `src/core/plan/passes/persisted.ts`); a tool changed to a drill drops it                                                                                |
| When it comes | `addBoreWalls` (same file, in `syncPasses`)                     | By itself when a bore's diameter has a written tolerance (symmetric too) and the bore is new, the tolerance is newly written or its tool newly an end mill. A size adjustment entered (field or API) adds it too. A walls pass removed stays removed; an existing plan gets it from Add pass    |
| Resolved      | `resolveStrategy` drilling (`src/core/plan/strategy.ts`)        | With an enabled walls pass (`OperationSettings.boreWalls`): `finishAllowance` (default as a pocket's) and `finishStepdown` (default min(depth, flute length), in wood also ≤ 2 D)                                                                                                               |
| Toolpath      | `generateDrilling` (`src/core/toolpath/drilling.ts`)            | Below                                                                                                                                                                                                                                                                                           |
| Lap feed      | `drillingRequest` (`src/core/toolpath/requests/drilling.ts`)    | The walls pass's feed rate (the [finishing feed](../architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74) with calculator data, or one entered), at the inside-arc feed of the bore ([F13](../architecture/feeds-speeds.md#small-tool-bores-hardening-df166)); else the cutting feed |

**Toolpath.** With cut diameter Dc, tool DC and allowance a:

1. **Rough** (pass `rough`): the helix and its flat circle at ρr = (Dc − DC)/2 − a, so the wall keeps a all round. Below ρr = R/4: pecks at the centre, then a lap at ρr in turns of the helix pitch ([TP1](plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1)).
2. Back to the centre, rapid up the bore's axis to the retract plane (the roughed bore is clear there), across to the lap's start.
3. **Lap** (pass `finish`): a helix at ρf = (Dc − DC)/2 from the material top down to full depth, each turn descending at most min(`finishStepdown`, 2πρf·tan `rampAngle`): no steeper at the wall than the bore's own helix (its `rampAngle`, default 3°, as a pocket's helix entry), except below ρf = R/4 (`HELIX_PLUNGE_FRACTION`, the DF159 rule: the centre is cleared and the end face meets only the allowance ring), where only `finishStepdown` limits a turn; its vertical speed ≤ the plunge rate; one flat circle at full depth; to the centre; out. The wall is at Dc at every depth; only the allowance ring is engaged. The roughing helix's descent is capped at its own radius ρr.

**Tool too big for the allowance.** When ρf < a the roughing cannot leave the whole allowance: it plunges at the centre (in steps of the helix pitch) and the lap cuts the ρf that is left; the finding `plan.fit.boreAllowance` (info) names it. At ρr = 0 there is no lap at ρr: it would be a degenerate arc of zero radius, which a controller may run as a full turn or refuse. The tool check is unchanged (Dc/2 < DC < Dc, `boringToolSize`). With the angle cap a lap takes about 0.66 mm per turn on Ø 10 with Ø 6 at 3°; Ø 6.2 with Ø 6 (ρf 0.1 < R/4) laps in turns of the finishing stepdown, held by the plunge rate.

**Machine risks.** The lap engages only the allowance ring (a radially, one stepdown axially), and its descent is capped by the plunge rate like the roughing helix. The rapid up runs on the axis of a bore the roughing cleared to at least DC, never above uncut material.

## Findings

| Code                     | Severity | When                                                                                  |
| ------------------------ | -------- | ------------------------------------------------------------------------------------- |
| `plan.fit.depth`         | warning  | A pocket, profile, drilling or facing depth whose nominal lies outside its own limits |
| `plan.fit.edgeBreak`     | info     | An adjustment above 0.1 mm on an operation with edge breaks: their width changes      |
| `plan.check` cutSize     | error    | The adjustment leaves no size to cut                                                  |
| `plan.fit.boreAllowance` | info     | (FR2) A bore's end mill leaves less than the finishing allowance for the lap          |

A pocket narrower than the tool after the adjustment is refused by the generator as today.

## UI

FR2: a helical bore's walls pass shows Finishing allowance, Finishing stepdown and Size adjustment with the same Cut size line (`Ø …`); **Add pass** offers Walls on a bore that has none.

In the walls pass (Plan dock, Passes), after Finishing allowance: **Size adjustment** (a length, default 0, step in hundredths) and under it a read-only **Cut size** line: `Ø 22.015 limits 22.01 – 22.02` for a circle, `L … W …` for a rectangle, `Each wall +0.05` for a named shape (`src/renderer/src/modes/plan/CutSize.tsx`). **Measured…** opens a small panel: Measured, Wanted (default: the middle of the limits of the first size) and the resulting adjustment; Apply adds wanted − measured to the adjustment already there, one `plan.operation.update`. The (i) says to measure before unclamping and to cut the first part 0.1 mm small.

## Agent API

`plan.operation.update { passes: [{ type: 'walls', params: { sizeAdjustment: '+0.055' } }] }`; `plan.pass.types` describes the key. No new tool, `tools/list` unchanged (119,322 characters). FR2: the same call on a helical bore's plan operation (`passes: [{ type: 'walls', ... }]` adds its walls pass when it has none); `plan.pass.types` lists `walls` for `drilling`.

## Tests

- `src/core/plan/fits.test.ts`: the acceptance (Ø 22 +0.02/+0.01 finishing wall at 22.015 ± 0.001, 21.985 after −0.03), byte-equal inputs without either (no tolerance, `±`, an adjustment set back to 0), a rectangle with one toleranced side, a named shape and a shape item, an outside profile, an inch project, the roughing pass on the adjusted wall, the refusals and findings.
- `src/core/design/cut-size.test.ts`: written vs propagated tolerance, exact cut values, a round rectangle.
- `src/renderer/src/modes/plan/CutSize.test.tsx` and `e2e/fits.e2e.ts`: the Cut size line and Measured….
- FR2, `src/core/plan/fits-bore.test.ts`: the acceptance (a Ø 10 +0.02/+0.01 bore ends with a lap from the material top to full depth, every lap point at Ø 10.015 ± 0.001, 9.985 after −0.03; nothing cut beyond it), an untoleranced bore unchanged (no walls pass, no `finish` moves), a symmetric tolerance laps at the nominal, the walls pass coming and going with the tool, a removed one staying removed, the tool-too-big case and its finding; `src/core/toolpath/drilling.test.ts`: the lap's radii, levels and feeds.

## Not in FR1

- The [deviation](deviation.md) map compares with the nominal reference; naming the operation's adjustment beside the value was left from FR1 and is built (DF854, [deviation.md § Size adjustment](deviation.md#size-adjustment-df854)).
