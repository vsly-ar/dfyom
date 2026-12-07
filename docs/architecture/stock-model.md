# Stock model

Status: implemented (stock model slices SM-1–SM-4, 2026-12-07); the rest of the design is accepted, not built: [proposal-stock-model.md](proposal-stock-model.md) (user, Telegram 2026-12-07, STQ1–STQ5 (a)) · Builds on: [cut-state.md](../modes/cut-state.md), [safe-links.md](../modes/safe-links.md), [run-simulation.md](../modes/run-simulation.md), [deviation.md](../modes/deviation.md) · Terms: [glossary.md](../glossary.md)

The living architecture of **the material present at any point of the machining sequence**: which models exist, which one decides what, the tolerances they keep and the invariants that tie them together. The proposal owns the target design (tri-dexel truth, views per setup frame, verified claims, snapshots) and the slice plan ([§ 4](proposal-stock-model.md#4-staged-plan), [§ Progress](proposal-stock-model.md#progress)); this page describes what the code does today and owns the contracts' doc side.

## Models

From the architecture review of main at 4f6419a3 (2026-12-07), with the role each has now.

| Id  | Model                                                                                              | Kind                                                 | Role                                 | Read by                                                                     |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------- |
| D   | Cut marks (`alreadyCut`, as-cut operations; [cut-state.md](../modes/cut-state.md))                 | Records, not geometry                                | Input                                | Plans, hashes                                                               |
| P1  | Material bands and partial cover (`materialBands`, `src/core/geometry/through-depth.ts`)           | Exact 2D claim, one depth per cut                    | **Claim**                            | Generators                                                                  |
| P2  | As-cut removals (`asCutRemovals`, `src/core/plan/as-cut.ts`)                                       | Exact claim from the stored design                   | **Claim**                            | P1, the display's stamps, the material check's field (DF252)                |
| P3  | Rest regions (DF122 rest clipping)                                                                 | Exact 2D, assumed from the tool radius               | **Claim**                            | Generators                                                                  |
| T1  | `StockHeights` (`src/core/toolpath/stock-heights.ts`), 0.5 mm                                      | Conservative 2.5D raster (upper bound)               | **Conservative view** (the enforcer) | Links, the travel pass, the material check                                  |
| T2  | `CutGrid` (`src/core/toolpath/simulate.ts`); Run's `ColumnMap` (`src/core/run/sim/`) on its kernel | One-interval Z-dexel, exact along rays (cell centre) | **Truth** for safety and metrics     | Deviation, Plan's in-process display, Run's simulation and "As cut so far"  |
| T3  | Adaptive `Field` (`src/core/toolpath/region-adaptive.ts`), D/100 per level                         | Generator-private raster                             | Private                              | Adaptive clearing                                                           |
| O1  | Test `Heightmap` (`src/core/toolpath/testing/oracles.ts`) and the stock oracle (SM-2)              | Independent sampled oracle, 0.05–0.1 mm              | Test oracle                          | Tests ([testing.md § Stock oracle](../conventions/testing.md#stock-oracle)) |
| O2  | Engagement oracle (raster and polygon)                                                             | Independent oracle                                   | Test oracle                          | Tests ([AC0](../research/2026-12-07-adaptive-ac0-baseline.md))              |

T2 is read through the stock model's read interface `StockQuery` where Plan draws the in-process stock and where Run lays "As cut so far" ([§ The read interface](#the-read-interface-stockquery)).

## Roles

| Role                  | Who    | Rule                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Truth**             | T2     | Decides safety verdicts on what really runs and every metric (removed volume, air feed, leftover). Exact along a ray up to float rounding; across rays the cell. Swept from toolpaths (Plan) or executed motion (Run).                                                                                                                                |
| **Claims**            | P1–P3  | What generators cut from: exact 2D regions with floors, never a sampled model (0.01 mm finishing needs exact 2D). A claim is **verified**, never trusted: in production by DF252 (the recut units' as-cut claims seed the material check's field, conservatively), on the corpus by SM-2 (every claim against T2 of what ran). The truth wins (STQ3). |
| **Conservative view** | T1     | Links, the travel pass and the material check read an upper bound of the material: a cell is lowered only to the highest point of the tool's envelope over all of it, pinned through kerfs ([safe-links.md](../modes/safe-links.md#in-process-stock-height-field)). Never below T2.                                                                   |
| **Private**           | T3     | A generator's own field; seeded only from what it is given (AC5 seeds it from truth views, later).                                                                                                                                                                                                                                                    |
| **Oracles**           | O1, O2 | Test-only and independent of the production kernel (they share only the tool profile, [§ Primitives](#primitives)).                                                                                                                                                                                                                                   |

## Tolerances

| What                                   | Value                                                                                                                                      | Where                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Truth cell                             | 0.5 mm (deviation, `SIMULATE_CELL`), ≥ 0.1 mm; Run's presets 0.5 / 0.25 / 0.1 mm within a cell budget (STQ5 (a))                           | `simulate.ts`, `simulationCell` ([run-simulation.md](../modes/run-simulation.md#resolution-and-limits))      |
| Truth along a ray                      | Exact up to float rounding; Run stores float32 (≈ 1e-5 mm at 150 mm)                                                                       | `CutGrid`, `ColumnMap`                                                                                       |
| Truth, sloped shaped moves and helices | At most `Z_STEP` = 0.01 mm high (never too deep); helix chords within `CHORD_TOL` = 0.002 mm                                               | `simulate.ts`                                                                                                |
| Plan's display cell                    | 0.5 mm, coarser to stay within 150 000 cells per face                                                                                      | `inProcessCell`                                                                                              |
| Conservative view                      | 0.5 mm cells (`STOCK_CELL`); pieces of at most 0.1 mm Z; chords within 0.01 mm (added to the reach)                                        | `stock-heights.ts`                                                                                           |
| Travel over material                   | 1 mm (`TRAVEL_MARGIN`), read 2 cells inside the radius (`FOOTPRINT_INSET`); an operation's first rapid keeps 0.5 mm (`APPROACH_MARGIN`)    | `toolpath/material-check.ts` ([safe-links.md § Material check](../modes/safe-links.md#material-check-df224)) |
| Recut rework rapid                     | 0.5 mm above the claimed floor (`REWORK_MARGIN`)                                                                                           | `geometry/through-depth.ts`                                                                                  |
| Claim cells (DF252)                    | Only cells wholly inside the claim (centre in the region eroded by half a cell's diagonal), lowered to the claimed floor + `REWORK_MARGIN` | `plan/material-check.ts`                                                                                     |
| Run's probe contact                    | 2e-5 mm (`PROBE_EPS`, above float32 rounding)                                                                                              | `column-map.ts`                                                                                              |
| Arc bounds                             | Exact: an arc by what it sweeps, never its whole circle                                                                                    | `span.ts` ([§ Primitives](#primitives))                                                                      |

## Invariants

| Invariant                                                                                                           | Checked by                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A claim is never deeper than the truth: every cleared level a plan claims lies at or above T2 of what ran before it | `plan/stock-consistency.test.ts` on a corpus (within one cell and `Z_STEP`, [testing.md](../conventions/testing.md#stock-oracle)); in production DF252's field |
| The conservative view is at or above the truth everywhere (T1 ≥ T2)                                                 | `plan/stock-consistency.test.ts` (within `Z_STEP`)                                                                                                             |
| A rapid never removes material; travel keeps `TRAVEL_MARGIN` over T1                                                | The material check and the travel pass (export errors); the stock oracle in tests                                                                              |
| One tool profile and one arc-bounds rule for every model, check and oracle                                          | [§ Primitives](#primitives); `tool-profile.test.ts`, `span.test.ts`                                                                                            |
| The offline cut maps and Run's column map answer the same `StockQuery` for the same cut                             | `src/core/stock/z-dexel.test.ts`                                                                                                                               |
| Same inputs, same bytes (goldens, cut maps)                                                                         | The golden tests ([testing.md](../conventions/testing.md))                                                                                                     |

Air feed per recut is printed by `stock-consistency.test.ts`, not yet a metric (SM-11).

## Primitives

SM-3: one definition each, used by every model, check and oracle.

- **Tool profile:** `toolProfile(tool)` in `src/core/toolpath/tool-profile.ts`: the lower surface above the tip at radial distance ρ (flat, bull nose, ball, drill point, chamfer cone over its tip, tapered ball's ball under its cone) with the cutting radius and a `flat` flag; `reachSurface(profile)` adds +∞ beyond the radius. T1, T2 (`CutGrid`, `ColumnMap`), the material check (probe, cone height), the deviation's drill points and the oracles read it.
- **Arc bounds:** `arcExtremes` in `src/core/toolpath/span.ts` (the axis extremes an arc passes inside its sweep); `arcBounds` / `movesBounds` for moves, `segsBounds` for the generators' rings, the cut map's arc raster and the calibration keep-out box read it.

## The read interface (StockQuery)

SM-4: `src/core/stock/` (headless: no DOM or Node imports), the proposal's [API sketch](proposal-stock-model.md#api-sketch-headless-srccorestock) with the Z family only.

- **Contract:** `src/core/stock/query.ts`: `StockQuery` (`key`, `stock`, `cell`, `families`, `intervals`, `materialAlong`, `heightField`, `volume`), `SetupFrame` (origin, u, v, n in the stock frame: origin at the stock box's lower-left-bottom corner), `RayFamily`, `Interval`, `HeightField`, `faceSetupFrame` (a stock face's frame, the face frames of `geometry/face.ts` moved into the stock frame). Tri-dexel-ready: families and intervals per ray; only `z` exists.
- **Adapters:** `src/core/stock/z-dexel.ts`:
  - `cutMapsStock(maps, stock)` over the offline cut maps (`simulateHeightmap` after `stampAsCut`): the Z family on the `+z` map's grid; a ray's top is T + the `+z` height, its bottom the mirrored row of the `−z` map; the ±z face frames' `sample` height fields are the maps' own arrays (not copied).
  - `columnsStock(columns)` over Run's `ColumnMap` (or a start state on its grid): the same answers for the same cut (float32), height fields computed (`+z`: top − T; `−z`: `under` with the rows mirrored).
- **Readers:** Plan's in-process display (`inProcessStockMesh` reads the ±z height fields), Run's "As cut so far" and Plan simulation's start stock (`columnsOf` reads them into a column map's heights). Their output is unchanged.
- **Limits (SM-4):** no snapshot keys yet (`key` undefined, SM-5); one interval per ray (SM-5); `materialAlong` only along ±z, `heightField` only for the ±z face frames in `sample` mode (`upper` is T1's, SM-6); side maps (±x, ±y) are not part of the truth (drawn as not cut, as before, SM-6). When the stock's width is not a whole number of cells, a `−z` map row lies up to a cell off the `+z` row it is read with (as before; SM-5's single grid removes it). `regionStack`, `occupancy` and `clearance` come with SM-7–SM-9.

## Code

| Path                                 | What                                                      |
| ------------------------------------ | --------------------------------------------------------- |
| `src/core/stock/query.ts`            | `StockQuery`, frames, families, height fields             |
| `src/core/stock/z-dexel.ts`          | The Z-dexel adapters over the cut maps and the column map |
| `src/core/toolpath/tool-profile.ts`  | The tool profile                                          |
| `src/core/toolpath/span.ts`          | Arc and move bounds                                       |
| `src/core/toolpath/simulate.ts`      | T2's kernel (`CutGrid`) and the offline cut maps          |
| `src/core/run/sim/column-map.ts`     | Run's column map                                          |
| `src/core/toolpath/stock-heights.ts` | T1                                                        |
