# Stock model

Status: implemented (stock model slices SM-1–SM-9, 2026-12-07); the rest of the design is accepted, not built: [proposal-stock-model.md](proposal-stock-model.md) (user, Telegram 2026-12-07, STQ1–STQ5 (a)); SM-10 (3+2) designed in [§ Setup frames and 3+2](#setup-frames-and-32-sm-10) · Builds on: [cut-state.md](../modes/cut-state.md), [safe-links.md](../modes/safe-links.md), [run-simulation.md](../modes/run-simulation.md), [deviation.md](../modes/deviation.md) · Terms: [glossary.md](../glossary.md)

The living architecture of **the material present at any point of the machining sequence**: which models exist, which one decides what, the tolerances they keep and the invariants that tie them together. The proposal owns the target design (tri-dexel truth, views per setup frame, verified claims, snapshots) and the slice plan ([§ 4](proposal-stock-model.md#4-staged-plan), [§ Progress](proposal-stock-model.md#progress)); this page describes what the code does today and owns the contracts' doc side.

## Models

From the architecture review of main at 4f6419a3 (2026-12-07), with the role each has now.

| Id  | Model                                                                                                                                                                                                                          | Kind                                                   | Role                                 | Read by                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------- |
| D   | Cut marks (`alreadyCut`, as-cut operations; [cut-state.md](../modes/cut-state.md))                                                                                                                                             | Records, not geometry                                  | Input                                | Plans, hashes                                                               |
| P1  | Material bands and partial cover (`materialBands`, `src/core/geometry/through-depth.ts`; the region stack of the claims, SM-7)                                                                                                 | Exact 2D claim, one depth per cut                      | **Claim**                            | Generators                                                                  |
| P2  | As-cut removals (`asCutRemovals`, `src/core/plan/as-cut.ts`)                                                                                                                                                                   | Exact claim from the stored design                     | **Claim**                            | P1, the display's stamps, the material check's field (DF252)                |
| P3  | Rest regions (DF122 rest clipping)                                                                                                                                                                                             | Exact 2D, assumed from the tool radius                 | **Claim**                            | Generators                                                                  |
| T1  | `StockHeights` (`src/core/toolpath/stock-heights.ts`), 0.5 mm                                                                                                                                                                  | Conservative 2.5D raster (upper bound)                 | **Conservative view** (the enforcer) | Links, the travel pass, the material check                                  |
| T2  | The tri-dexel (`src/core/stock/tri-dexel.ts`, SM-6; the Z family alone without a side setup) and the Z-dexel kernel (`z-dexel.ts`, SM-5) on `CutGrid`'s numbers; Run's `ColumnMap` on it; deviation's cut maps (`simulate.ts`) | Multi-interval Z-dexel, exact along rays (cell centre) | **Truth** for safety and metrics     | Deviation, Plan's in-process display, Run's simulation and "As cut so far"  |
| T3  | Adaptive `Field` (`src/core/toolpath/region-adaptive.ts`), D/100 per level                                                                                                                                                     | Generator-private raster                               | Private                              | Adaptive clearing                                                           |
| O1  | Test `Heightmap` (`src/core/toolpath/testing/oracles.ts`) and the stock oracle (SM-2)                                                                                                                                          | Independent sampled oracle, 0.05–0.1 mm                | Test oracle                          | Tests ([testing.md § Stock oracle](../conventions/testing.md#stock-oracle)) |
| O2  | Engagement oracle (raster and polygon)                                                                                                                                                                                         | Independent oracle                                     | Test oracle                          | Tests ([AC0](../research/2026-12-07-adaptive-ac0-baseline.md))              |

T2 is read through the stock model's read interface `StockQuery` where Plan draws the in-process stock and where Run lays "As cut so far" ([§ The read interface](#the-read-interface-stockquery)); since SM-5 those readers get the Z-dexel kernel, swept in the compute worker ([§ The Z-dexel kernel](#the-z-dexel-kernel-sm-5)). Deviation keeps its own cut maps (`simulateHeightmap`, [§ Byte-equality](#byte-equality)).

## Roles

| Role                  | Who    | Rule                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Truth**             | T2     | Decides safety verdicts on what really runs and every metric (removed volume, air feed, leftover). Exact along a ray up to float rounding; across rays the cell. Swept from toolpaths (Plan) or executed motion (Run).                                                                                                                                |
| **Claims**            | P1–P3  | What generators cut from: exact 2D regions with floors, never a sampled model (0.01 mm finishing needs exact 2D). A claim is **verified**, never trusted: in production by DF252 (the recut units' as-cut claims seed the material check's field, conservatively), on the corpus by SM-2 (every claim against T2 of what ran). The truth wins (STQ3). |
| **Conservative view** | T1     | Links, the travel pass and the material check read an upper bound of the material: a cell is lowered only to the highest point of the tool's envelope over all of it, pinned through kerfs ([safe-links.md](../modes/safe-links.md#in-process-stock-height-field)). Never below T2.                                                                   |
| **Private**           | T3     | A generator's own field; seeded only from what it is given: an adaptive rest's from the truth's region stack (SM-8, [§ Adaptive seeding](#adaptive-seeding-sm-8)).                                                                                                                                                                                    |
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

| Invariant                                                                                                                        | Checked by                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A claim is never deeper than the truth: every cleared level a plan claims lies at or above T2 of what ran before it              | `plan/stock-consistency.test.ts` on a corpus (within one cell and `Z_STEP`, [testing.md](../conventions/testing.md#stock-oracle)); in production DF252's field |
| The conservative view is at or above the truth everywhere (T1 ≥ T2)                                                              | `plan/stock-consistency.test.ts` (within `Z_STEP`)                                                                                                             |
| A rapid never removes material; travel keeps `TRAVEL_MARGIN` over T1                                                             | The material check and the travel pass (export errors); the stock oracle in tests                                                                              |
| One tool profile and one arc-bounds rule for every model, check and oracle                                                       | [§ Primitives](#primitives); `tool-profile.test.ts`, `span.test.ts`                                                                                            |
| The kernel swept in face frames (Plan) and in stock frames (Run's column map) answers the same `StockQuery` for the same cut     | `src/core/stock/z-dexel.test.ts`                                                                                                                               |
| The kernel's ±z maps equal the offline cut maps byte for byte (stock widths of whole cells)                                      | `stock/z-dexel.test.ts` (every profile, both sides, stamps), `plan/stock-consistency.test.ts` (c) at every boundary checked                                    |
| Same inputs, same snapshot keys and bytes; a resumed sweep equals a full one                                                     | `src/core/stock/simulate-stock.test.ts`                                                                                                                        |
| Same inputs, same bytes (goldens, cut maps)                                                                                      | The golden tests ([testing.md](../conventions/testing.md))                                                                                                     |
| SM-7: the bands read from the region stack with the truth of what ran equal P1's wherever both exist; the truth refutes no claim | `plan/stock-consistency.test.ts` (e) ([§ The region stack](#the-region-stack-sm-7)); the whole suite with `DFYOM_REGION_STACK=1`                               |

Air feed per recut is printed by `stock-consistency.test.ts` with the proposal's metric (`stock/air-feed.ts`, [§ The air-feed metric](#the-air-feed-metric)); Plan shows it with SM-11.

## Primitives

SM-3: one definition each, used by every model, check and oracle.

- **Tool profile:** `toolProfile(tool)` in `src/core/toolpath/tool-profile.ts`: the lower surface above the tip at radial distance ρ (flat, bull nose, ball, drill point, chamfer cone over its tip, tapered ball's ball under its cone) with the cutting radius and a `flat` flag; `reachSurface(profile)` adds +∞ beyond the radius. T1, T2 (`CutGrid`, `ColumnMap`), the material check (probe, cone height), the deviation's drill points and the oracles read it.
- **Arc bounds:** `arcExtremes` in `src/core/toolpath/span.ts` (the axis extremes an arc passes inside its sweep); `arcBounds` / `movesBounds` for moves, `segsBounds` for the generators' rings, the cut map's arc raster and the calibration keep-out box read it.

## The read interface (StockQuery)

SM-4: `src/core/stock/` (headless: no DOM or Node imports), the proposal's [API sketch](proposal-stock-model.md#api-sketch-headless-srccorestock) with the Z family only.

- **Contract:** `src/core/stock/query.ts`: `StockQuery` (`key`, `stock`, `cell`, `families`, `intervals`, `materialAlong`, `heightField`, `volume`), `SetupFrame` (origin, u, v, n in the stock frame: origin at the stock box's lower-left-bottom corner), `RayFamily`, `Interval`, `HeightField`, `faceSetupFrame` (a stock face's frame, the face frames of `geometry/face.ts` moved into the stock frame). Tri-dexel-ready: families and intervals per ray; only `z` exists.
- **Implementations:** the Z-dexel kernel `ZDexel` (`src/core/stock/z-dexel.ts`, [below](#the-z-dexel-kernel-sm-5)), which also implements `StockModel` (`sweep`, `snapshot`); Run's `ColumnMap` holds one (`model`). Test-only: `stock/testing/legacy-cut-maps.ts` reads the offline cut maps as SM-4 did (the byte-equality reference).
- **Readers:** Plan's in-process display (`inProcessStockMesh`, `stock/mesh.ts`, reads the ±z height fields), Run's "As cut so far" and Plan simulation's start stock (`columnsOf` reads them into a column map's heights). Their output is unchanged (byte-equal on whole-cell stocks).
- **Limits:** with the Z family alone (no side setup), `materialAlong` only along ±z and `heightField` only for the ±z face frames. Since SM-6 a plan with a side setup gets all three families: every axis, all six faces, `sample` and `upper` ([§ The tri-dexel](#the-tri-dexel-sm-6)). The region stack is SM-7's ([§ The region stack](#the-region-stack-sm-7)), read by adaptive rests since SM-8 ([§ Adaptive seeding](#adaptive-seeding-sm-8)); `clearance` is SM-9's free function over `heightField` ([§ Holder and shank vs stock](#holder-and-shank-vs-stock-sm-9)); `occupancy` is not built yet.

## The Z-dexel kernel (SM-5)

`ZDexel` (`src/core/stock/z-dexel.ts`): one ray per cell centre of the stock's top view (`nu × nv` at the cell, `cutGridSize`), along +Z. A ray's material is

- its **intervals** (`IntervalPool`, `src/core/stock/intervals.ts`): sorted, disjoint float32 `[enter, exit]` in stock Z, pooled per family. A ray nobody carved is the whole `[0, T]` and costs nothing; `carve(i, j, lo, hi)` cuts any span out of it (a hole in the middle keeps both pieces). Only side sweeps carve the Z rays ([SM-6](#the-tri-dexel-sm-6));
- clipped by the **±z surfaces**: two `CutGrid`s, the top's lowest tool point from above and the bottom's from below. A ±z sweep lowers its surface with `CutGrid`'s own arithmetic (every tool profile, lines, arcs, helices, drill cycles; one tool profile and one span rule, [§ Primitives](#primitives)), so the cost is the cut map's and its numbers are the cut map's.

`intervals(z, i, j)` = the pool's intervals ∩ [bottom, top]; `volume()` sums them over each cell's area inside the stock. Height fields (`sample`) are the surfaces clamped at the far face (float32, as the cut maps), `raw` when the side was never used.

**One grid for ±z.** The bottom's `CutGrid` has its cells on the same rays as the top's. Seen from below (face frame u = x, v = W − y, w = −z) the rays' centres sit at v = W − (j + ½)·c; when W is not a whole number of cells the bottom grid's origin shifts by o = W − nv·c (`belowOrigin`, `HeightField.origin`). Before SM-5 the −z map started at v = 0, so its rows lay up to a cell off the rays they were read with; on whole-cell widths o = 0 and the arithmetic is the cut map's bit for bit (`x + 0`).

**Two sweep frames.** `frames: 'face'` (Plan, the worker): each side's moves in its face frame, as `simulateHeightmap`; `frames: 'stock'` (Run's column map): the stock frame, the bottom sweeps z′ = −z, float32 surfaces that bound each other (`opposite`, nothing removed twice). Both answer the same queries for the same cut (tested). `ZDexel.sweep` refuses a side frame (`input.malformed`, `unsupportedFrame`): side setups go to the tri-dexel (SM-6).

**As-cut stamps** (C4, [cut-state.md](../modes/cut-state.md)) are lowered into the surfaces by `stamp` (face frames only), exactly as `stampAsCut` lowered them into the maps before.

### Snapshots and their keys

`simulateStock(input, { stamps, cache, steps })` (`src/core/stock/simulate-stock.ts`) sweeps the plan's ±z toolpaths in machining order (each from its setup's WCS into its face frame, owners as `simulateHeightmap`), then the stamps. Keys (`src/core/stock/keys.ts`, `SnapshotKey`):

- the base: a content hash of the stock, the cell and the sweep frames;
- one per toolpath, chained: hash(previous key, the setup's side, rotation and zero, the tool's cutting shape, every move's geometry). Feeds and the spindle cut nothing and are left out; a setup without toolpaths adds a `setup` link (it still lays its side);
- with stamps, one more: hash(last key, the stamps).

Equal keys hold equal material; an edit changes its own key and every key after it, none before. A snapshot (`ZDexel.snapshot`) copies the surfaces, owners and the pool (compacted); `SnapshotCache` keeps snapshots in memory by key, the least recently used out first past its byte budget (64 MB, `SNAPSHOT_CACHE_BYTES`). With a cache `simulateStock` resumes from the latest boundary it holds: editing the last toolpath sweeps only that one, and the result equals a full sweep byte for byte. Nothing is persisted (pre-alpha, no `schemaVersion` change).

### Where it runs

In the compute worker ([workers.md](workers.md)): `stock.inProcess` (Plan's in-process display: the truth swept and meshed; the mesh's arrays transferred) and `stock.start` (Run's "As cut so far": the truth's column heights for Run's grid). The worker keeps one `SnapshotCache` for both. The host asks through `AppHost.inProcessStock` (IPC `dfyom:stock.inProcess`, `planInProcessStock` in `src/core/plan/in-process-stock-view.ts`), which caches the last four meshes per project by their input key; the renderer only draws the mesh. Plan's simulation (`plan/sim/engine.ts`) sweeps its start stock with `simulateStock` inside its own job.

### Byte-equality

The SM-5 guard: the kernel's ±z maps (`faceMaps()`: heights and owners) equal `simulateHeightmap`'s (after the stamps, as `stampAsCut` lowered them) byte for byte on every stock whose width is a whole number of cells: `stock/z-dexel.test.ts` (every tool profile, lines, arcs, helices, peck drilling, both sides, a turned and zeroed setup, a side setup, stamps, 0.25 and 0.1 mm, a length off the cell grid) and `plan/stock-consistency.test.ts` (c) (every plan of the corpus at every boundary with claims and at the end, and the enclosure programs: 24 of 24 maps). The in-process mesh and the stamped tops are compared with the SM-4 path in `plan/in-process-stock.test.ts`. The goldens are unchanged.

The one difference, accepted as the fix SM-4 recorded: on a width that is not a whole number of cells the −z map lies on the rays (origin o), so its rows differ from the old face-grid map, which was mispaired by up to a cell; the test checks it equals the cut map swept on the shifted grid and that the old map paired other cells.

Deviation keeps `simulateHeightmap`: its reference maps sample the part on each face's own grid from v = 0, and the one-grid −z map would shift its samples against them by up to a cell on such stocks. Its numbers are unchanged.

### Budgets (measured)

`src/core/stock/z-dexel.perf.ts` (`npm run perf`, 2026-12-07):

| What                                                                         | Budget            | Measured                                                                            |
| ---------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------- |
| Sweep, enclosure top + bottom programs at 0.25 mm (30 881 moves, 800 k rays) | ≤ 3× the cut maps | 186 ms vs 182 ms (1.02×)                                                            |
| Memory, 300 × 200 × 50 at 0.25 mm (960 k rays)                               | ≤ 64 MB per model | 18.3 MB both surfaces; 50.0 MB with every ray in three intervals (snapshot 47.6 MB) |
| Edit of the last toolpath, enclosure                                         | Resumed           | 9 ms vs 181 ms full (from the cached boundary)                                      |

The cache holds about four enclosure-sized boundaries (15 MB each) within its 64 MB.

SM-6 and SM-6b, `src/core/stock/tri-dexel.perf.ts` (`npm run perf`, 2026-12-07, a loaded machine):

| What                                                                           | Budget            | SM-6                    | SM-6b (measured)                                                            |
| ------------------------------------------------------------------------------ | ----------------- | ----------------------- | --------------------------------------------------------------------------- |
| Sweep, enclosure top + bottom at 0.25 mm into three families                   | ≤ 3× the Z family | 3.4 s vs 192 ms (17.6×) | **Not met:** 742 ms vs 179 ms (4.1×); model 15.3 → 32.9 MB                  |
| Sweep, the enclosure top program on a +y face (250 × 40 × 200) vs from the top | ≤ 3× the Z family | 3.3 s vs 145 ms (22.7×) | **Not met:** 678 ms vs 141 ms (4.8×); the same volume (740 888 mm³)         |
| Memory, 300 × 200 × 50 at 0.25 mm, three families (1.36 M rays)                | —                 | as SM-6b                | 25.2 MB uncut; 70.6 MB with every ray in three intervals (snapshot 63.6 MB) |

SM-6b made the cuts across the rays cheap (below); the material is bit for bit SM-6's (the enclosure's intervals hash the same on every ray of all three families). Where a side sweep's time goes now (the +y case, CPU profile, per sweep):

| Part                                                                                    | Time   | × the Z family |
| --------------------------------------------------------------------------------------- | ------ | -------------- |
| The own face's surface (`CutGrid`, the Z family's own work)                             | 183 ms | 1.3×           |
| The per-line tops (`lineTops`: one pass over each move's box of cells)                  | 137 ms | 1.0×           |
| The spans per piece and line, gathered into columns (`crossSweep`, `CrossBatch.column`) | 206 ms | 1.5×           |
| The subtractions at the end of each sweep (`CrossBatch.flush`, the pool)                | 110 ms | 0.8×           |

So 3× is out of reach in TypeScript with these semantics: the own face's cut and one read of every cell under each move's box are already about 2.3× (profiled), and the rest is the exact work left (a span per piece per line of rays, one subtraction per ray and sweep). Less of it needs a different cut: a coarser top would carve features thinner than a cell that SM-6 keeps. WASM would buy constant factors: the tops are a max over float32 rows (SIMD, several times faster), the spans and interval cuts plain numeric loops (about 1.5–2×). With only the cross work in WASM that is roughly 2.5–3×; with the Z family's cut in WASM too, the ratio stays about where it is. The perf tests guard the measured ratio (≤ 8×). A ±z-only plan does not pay this: `auto` keeps the Z family alone.

## The tri-dexel (SM-6)

`TriDexel` (`src/core/stock/tri-dexel.ts`) is the truth `simulateStock` returns. Families are `auto` by default:

- With a side setup (±x, ±y) in the plan, all three families. The base key is `face+xyz`.
- Otherwise the Z family alone, which is the SM-5 kernel, its numbers and its keys.

`families: 'z' | 'xyz'` forces either.

**The families.**

| Family | Rays over | Class                           | Material on a ray                                                           |
| ------ | --------- | ------------------------------- | --------------------------------------------------------------------------- |
| Z      | (x, y)    | `ZDexel`                        | As in SM-5                                                                  |
| X      | (y, z)    | `SideFamily` (`side-family.ts`) | Its `IntervalPool`, clipped by the two surfaces its own faces' setups leave |
| Y      | (z, x)    | `SideFamily`                    | Same as X                                                                   |

- Ray centres sit at (k + ½)·cell (`CROSS_AXES` in `cross-sweep.ts`).
- Each side surface is a `CutGrid` in that face's frame. Where the face's axes run against the stock's, its corner shifts (`belowOrigin`, as the −z grid), so every face cell lies on a ray.

**A move is swept into all three families.** A setup's move is an ordinary 3-axis move in its face frame.

- **Its own family:** the move lowers that family's surface with `CutGrid`'s arithmetic, as SM-5 did. Per move, the result is byte for byte a batch cut.
- **The two families across the tool axis** (`crossSweep`): at a ray's height w₀ the tool's section is a disc. Its radius is `sectionRadius(profile, w₀ − tip)`, found by bisection on the tool profile.
  - The disc sweeps a capsule along a line piece. Along a level arc (≤ π) it sweeps an annulus band cut by the arc's wedge, plus the two end discs.
  - Each ray loses the span where it crosses that shape.
- **Pieces follow `CutGrid.move`** (`feedPieces`):
  - drill cycles are expanded;
  - arcs are cut into ≤ π pieces;
  - helices become chords, narrowed by their sagitta (conservative);
  - a shaped tool on a slope is cut into `Z_STEP` pieces, each at its highest tip (conservative);
  - a flat tool on a slope is exact (only the part with its tip at or below w₀ cuts).
- **Pruning:** a ray across the move is carved only up to the own family's highest surface over the move's footprint, dilated by R + one cell, taken along the ray and the lines beside it. Above that height no material lies over the move. Material thinner than a cell between the own family's rays is left in place, which is the safe side.
- **Interval cuts** (`IntervalPool.subtract`) happen in place: no copy unless an interval splits beyond its slot, and a no-op when the ray is already empty there. A cut's bounds are rounded to float32 first and it removes the open interval between them, keeping no piece of zero length: cuts commute, and a union of cuts that meet removes bit for bit what they remove one by one.
- **Batched** (SM-6b): above a piece's tip its section is the same at every height but a few (a flat end: at all of them), so a line of rays takes one span over the run of heights below its top, computed once (an arc's spans on a ray joined first). A sweep's spans gather per line in `CrossBatch`: up to eight pending columns (a span on a run of rays), widened by one on the same rays that meets it, swallowing one inside it; the oldest goes to its rays when the line is full. At the end of the sweep each ray subtracts the union of its line's columns once. The per-line tops for both families across come from one pass over the move's box.

**Reads.**

- `intervals(axis, i, j)` and `materialAlong` work along x, y and z.
- `volume()` is the mean of the three families' volumes. Each family describes the whole solid; they agree within 1 % on the corpus.
- **`heightField` in `sample` mode:**
  - On ±z: the Z family's field. A ray carved from the side reads its highest exit (from above) or its lowest entry (from below), and the far face when the ray is empty. `raw` is false once the pool is carved.
  - So Run's "As cut so far" and Plan simulation's start stock (`columnsOf`) get the side cuts as far as a column holds them. Material left over air shows as solid, the safe side.
  - On a side face: the side family's material end.
- **`heightField` in `upper` mode** (T1's semantics, the conservative view). Per face cell it takes the highest of:
  - the own family's height over the cell and its eight neighbours;
  - the face height (0) for a ray that has been emptied (T1's pinning);
  - each ray of the other families whose material passes within a cell of the cell's square, at its height + c/2.

  It is never below `sample` (tested on the corpus, (d)).

- **Stamps** (C4) lower the Z family as before. The X and Y rays above the stamped floor are carved across each stamped run of Z rays, from centre to centre (conservative).

**Display.** With more than one family, `inProcessStockMesh` draws `triDexelMesh`:

- one cell-sized square at each end of each interval of each family, facing out of the material;
- squares of one row at the same end merged into one.

Walls appear exactly where the X and Y rays meet them. The squares meet at cell edges, so the surface is not a closed solid. With the Z family alone the height-field mesh is unchanged.

**Not yet (later slices or follow-ups).**

- Run's live simulation and Plan's live simulation (PW10) still refuse side setups. Their tiles and renderer are column maps; only the start stock carries side cuts.
- T1 in production (links, the material check) is still `StockHeights`. Generation and export do not hold the truth (STQ2), so the `upper` view is built and tested but not wired in.
- The sweep costs more than its 3× target (4–5× after SM-6b, [§ Budgets](#budgets-measured)).

**The oracle.** `stock/tri-dexel.oracle.test.ts` builds an exact solid with Manifold:

- each line's tool surface is hulled at both ends; arcs and helices are cut into 2° chords;
- the solid is the stock box minus the union.

Four fixtures:

1. a +x face pocket;
2. an undercut (a +z pocket, then a −y slot under its floor);
3. a +y ball with level arcs and a ramp;
4. a −z facing with a −x bull-nose helix and plunge.

Checks:

- every family's removed volume is within 3 % of the solid's, and their mean within 2 %;
- 60 rays per family match the solid's thin-prism intersections:
  - never deeper than 0.03 mm;
  - never shallower than 0.15 mm (helix sagitta and `Z_STEP` on grazing rays);
  - ends within 0.15 mm.

## The region stack (SM-7)

The proposal's `regionStack` view (Q195 option 3): per setup frame, what is known to be cleared, as **layers** – a region with no material from depth `top` down to depth `bottom` below the frame's stock face. P1 (material bands and partial cover) is the region stack of the claims; SM-7 makes that explicit and lets a truth join it.

| Part                 | Where                                                                             | What                                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layers and readers   | `src/core/geometry/region-stack.ts`                                               | `RegionLayer` (P1's clearings: facings, pockets, blind profiles, openings, as-cut removals; a truth's contours); `stackClearedDepth` (the depth cleared over a whole target), `stackPartialCover` (a pocket's best partial coverage), moved unchanged from P1 |
| The view             | `stackRegion(port, layers, depth, within)`                                        | The region with no material from the face down to `depth`: the union of the layers reaching it, each where the material above its own top is cleared (stacked layers chain)                                                                                   |
| The truth's side     | `src/core/stock/region-stack.ts`                                                  | Contours of a `StockQuery`'s height field along the face's axis (`truthRegion`), claims confirmed or refuted (`confirmsClaim`), the `RegionStackSource` the bands read (`truthStackSource`)                                                                   |
| Bands from the stack | `materialBands(…, stack)`; `planMaterialBands(plan, port, truth)` behind the flag | The top and the partial coverage of a cut read the stack: its own direction's claims, refuted ones out, the truth's layers in. The bottom (opposite face) stays the claims'                                                                                   |
| The flag             | `regionStackFlag.bands` (`src/core/plan/flags.ts`), code level, **off**           | No setting, nothing persisted (no `schemaVersion` change). Tests switch it for a whole run with `DFYOM_REGION_STACK=1` (`src/core/testing/flags.setup.ts`, vitest `setupFiles`)                                                                               |

**Where the truth comes from.** The truth before a cut is given by the caller as two snapshots swept on the uncut stock (`TruthBefore`): `plan`, this plan's earlier operations (exact), and `runs`, what earlier runs cut. Removal is a union of sweeps, so the two together are the material before the cut. The plan itself holds no truth while it builds its inputs (STQ2 (a): exact claims stay the default input, generation stays parallel per operation), so **in the app the stack is the claims alone and the bands are P1's byte for byte** with the flag on or off. The corpus test gives the truth of what ran ((e) below); since SM-8 the passes that read the truth (adaptive rest and rework) get it from the snapshots, the bands still not ([§ Adaptive seeding](#adaptive-seeding-sm-8)).

**Rules** (the risk named for SM-7: slivers at band edges):

| Rule                  | Value                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cleared ray           | Material top along the face's axis (`sample`) at or below −d + `Z_STEP`: the truth is never too deep and at most `Z_STEP` high (sloped shaped moves), so a cut cannot miss its own level by its discretisation                                                                                                                                                        |
| Contour               | The cells whose ray and eight neighbours are cleared (the cleared rays shrunk by one cell; outside the grid is air), traced as cell-edge loops (a corner where two cleared cells touch keeps them apart), clipped to the face. It never reaches a ray with material; material thinner than a cell between cleared rays is not seen (the truth's across-ray tolerance) |
| Confirmed claim       | Every ray centre inside the claim's region shrunk by one cell is cleared to its bottom (the corpus invariant (a)'s tolerance). A refuted claim leaves the stack (the truth wins, STQ3) and the caller hears of it                                                                                                                                                     |
| Slivers at band edges | The truth adds layers **only at the cut's own band depths**: its start, its floor and the claims' bottoms, one per `EPSILON` (`stackDepths`). A band edge is never a level of the truth's float values, so a 0.01 mm difference between two sweeps cannot open a sliver band; across, P1's `COVER_AREA` (1e-3 mm²) stays the only area tolerance                      |
| What a run cut        | `runs` counts down to its floor less `REWORK_MARGIN` (0.5 mm, DF246) and is an as-cut layer (`asCut`: the entries rapid down as over an as-cut claim, `airDown`), as the runs' as-cut claims do: the margin is for a Z zero set differently, which no truth of a past run can rule out                                                                                |
| Determinism           | Pure functions of (claims, snapshots, depths); loops traced in a fixed order                                                                                                                                                                                                                                                                                          |

**Corpus equality** (`plan/stock-consistency.test.ts` (e)): on every plan of the corpus the bands read from the stack with the truth of what ran equal P1's wherever both have one (top, bottom, air down, the partial level, its as-cut mark, its region within `COVER_AREA`), and the truth refutes no claim: 12 bands equal, 0 differ. The one band only the stack has: C1's hand-marked pocket (cut, so it is not in the program; a hand mark keeps no as-cut geometry, the truth of the run knows its cut).

**Goldens.** The whole node suite (every golden, the exit-criteria programs, the stock-consistency corpus) passes with `DFYOM_REGION_STACK=1`: the flagged path is byte-equal.

### The air-feed metric

`airFeed(grid, profile, from, moves)` (`src/core/stock/air-feed.ts`): the proposal's metric – a fed move removing less than `AIR_REMOVAL` = 0.01 mm³ per mm of its length is in the air – measured move by move on a `CutGrid` holding the material before the moves (the removed height × cell²). The corpus prints it per recut operation at a 0.05 mm cell (was a share by the deepest removal at a cell, SM-2); SM-11 shows it in Plan. DF261: the air is also booked per move role (`byRole`); `cuttingAir` is the air but the stay-down links' (they run at the machine's maximum feed, 0.2 mm up), the air the generator can still trim ([proposal § Air-cut trimming](../plans/proposal-adaptive-clearing.md#air-cut-trimming-df261)).

| Recut (corpus)                                | Air feed, flag off                                | Flag on, truth of what ran |
| --------------------------------------------- | ------------------------------------------------- | -------------------------- |
| C4: Pocket 1 deepened 6 → 8                   | 38.9 of 1095.7 mm (3.6 %)                         | the same (bands equal)     |
| C4: Pocket 1 enlarged by 5 mm a side          | 423.4 of 2066.7 mm (20.5 %)                       | the same                   |
| DF246: the plate's clones widened             | 172.2 of 235.0 mm (73.3 %)                        | the same                   |
| DF249: two runs, then lengthened and deepened | 59.6 of 450.0 mm (13.2 %)                         | the same                   |
| DF250: Clones x2 → x3                         | 292.0 of 708.1 mm (41.2 %)                        | the same                   |
| DF250: stacked recut, Pocket 1 / Pocket 2     | 66.4 of 931.0 (7.1 %) / 37.8 of 303.0 mm (12.5 %) | the same                   |

**Not met: the air feed does not drop on the DF246/DF249 cases.** The proposal expected sliver decisions to cost air there (0.04–0.25 mm rings flipping a band); the claims already fixed those before SM-7 (DF246's `withinAllowance` and clipped rest, DF249's run history), and the stack with the truth of what ran gives the same bands. What is left is not a band decision:

- **The rework margin** (DF246, the user's "only for a few bottom steps in case the Z zero slightly differs"): the levels over the old floor's last 0.5 mm are air when the zero did not move. DF246's plate: 141.6 of its 172.2 mm (the levels at −4.5, −4.75, −5); DF249: 51.0 of 59.6 mm (−4.5 to −4.95); C4's enlarged pocket: 408.6 of 423.4 mm (the floor level over the old pocket). The stack keeps it on purpose (rule above).
- **The walls pass over walls already cut** (DF246: the shortened ends, 30.7 mm; DF249: 8.6 mm; DF250's copies, 98.1 mm): all of it at the walls' one level, the old floor, inside the rework margin's band, where the truth does not count the wall as cut; DF271 designed the walls pass's trimming and found nothing it may trim on a recut ([§ The walls pass over cut walls](#the-walls-pass-over-cut-walls-df271)). DF261 trimmed the adaptive passes' air ([proposal § Air-cut trimming](../plans/proposal-adaptive-clearing.md#air-cut-trimming-df261)).

### The walls pass over cut walls (DF271)

Hardening DF271 (2026-12-08, agent, the DF261 follow-up): the walls pass of a recut runs at its cutting feed along walls a run already cut. Accepted by delegation; the design first, then what the corpus says about it.

**Design.** STQ2 (a) lets a pass type opt in to the truth, and rework is one of the three it names, so the walls pass of a recut pocket may read it, as SM-8's rests do: the truth before the operation (`truthBeforeInput`, the runs counted `REWORK_MARGIN` higher), and the recut's as-cut claim (the region the runs cut, to the as-cut level) only where the truth confirms it (SM-8's `confirms`). The rules:

| Question                  | Rule                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When it reads the truth   | A recut pocket's walls (the input over the as-cut air, `airDown`, or the clipped rest, `ClearedRest`), and only at walls levels **above the as-cut level** (the old floor + `REWORK_MARGIN`). In the margin's band the walls are cut as now: the band is there for a Z zero set differently (DF246), and then the old walls' bottom 0.5 mm is as unsure as the old floor                                      |
| What counts as cut        | A stretch of the walls ring at level z whose tool disc lies in the cleared region at z (the truth's contours ∪ the confirmed claim) within `REST_TOLERANCE` (0.01 mm), sampled along the ring at most 2√(R · 0.01) apart (a bump of material between two samples is then within the tolerance)                                                                                                                |
| The least stretch to lift | At least 2 R (DF261's `LOOP_GAP`), and only when its feed time is more than the lift's: the lead-out and lead-in at the finishing feed, the retract and the approach at the rapid rate (the machine's slowest axis; 1000 mm/min without a machine copy), the last `SLOT_CLEARANCE` at the plunge rate                                                                                                         |
| Leaving and re-engaging   | The walls pass's own leads (`finishLead`'s rule: a quarter arc of R, R/2 or R/4 on the cleared side, its ends in the roughed region, else the straight lead): a lead-out where the stretch starts, up to the retract plane, a rapid approach down to `SLOT_CLEARANCE` above the level where the lead-in's start is cleared in the truth, the lead-in where the stretch ends; no lead fits: the stretch is cut |
| Not a faster feed         | A link at the maximum feed along a wall the truth only claims is the fast move STQ3 (a) refuses to rest on a claim; the lift leaves the wall, and T1 checks it as any retract and approach                                                                                                                                                                                                                    |
| What must hold            | Nothing uncut that is not cut within the tolerance in the truth; the stock oracle clean (no gouge, nothing left, no rapid in material); the material check clean; a pocket nothing cut before, and the flag off, byte for byte                                                                                                                                                                                |

**What the corpus says: nothing to trim on a recut.** A recut's walls levels start at the as-cut level (the input's material band, `cutLevels`), and the walls pass's default finishing stepdown cuts the whole wall height at one level, the floor. So every walls level of a recut lies in the margin's band, and the rule above trims nothing. Measured move by move (the air per pass, `stock-consistency.test.ts`): DF246's 30.7 mm are the floor ring at Z −5 along the shortened ends and its leads; DF249's 8.6 mm a plunge and the lead-outs at Z −5.7; DF250's copies the floor ring at Z −5 (26.8 mm on the run's copies) and 7 mm plunges; a new corpus case, Pocket 1 lengthened by 10 mm one way after a run (C4, DF271), 59.2 mm, all at the floor (Z −6.5). The trimming code would never run on a recut, so it is **not built**. Trimming the floor ring too would need the margin's band to trust the Z zero, which the user asked not to (a question, [hardening DF271](../plans/hardening.md)).

**Built instead: the walls' entry over the as-cut air.** The v0.1 generator (`pocket.ts`, rectangles and circles) entered the walls by a fed plunge from the retract plane, through the run's air: 7 mm at the plunge feed per copy on DF250. Over a recut's as-cut air (`airDown`) it now rapids to 0.5 mm (`AIR_DOWN_CLEARANCE`) above the walls level first where the lead starts in the roughed region, as the region generator already did (DF246's rule; the clearing's entries do the same). Without `airDown` the bytes are as before; of the goldens only the recut `cut-deepened-pocket.nc` (C4 deepened) changes: its walls rapid to Z −7.5 and plunge 0.5 mm instead of 10.

| Case (walls pass, air at cutting feed)        | Before                       | After DF271                 |
| --------------------------------------------- | ---------------------------- | --------------------------- |
| DF246: the plate's clones widened             | 30.7 mm, 38.3 s              | the same (margin)           |
| DF249: two runs, then lengthened and deepened | 8.6 mm, 72.9 s               | the same (margin)           |
| DF250: Clones x2 → x3                         | 98.1 mm, 85.0 s              | 85.1 mm, 81.9 s             |
| DF250: stacked recut, Pocket 1 / Pocket 2     | 11.7 / 9.7 mm, 92.8 / 32.0 s | 5.2 / 9.7 mm, 91.2 / 32.0 s |
| C4: Pocket 1 lengthened 10 mm one way (new)   | 59.2 mm, 38.8 s              | the same (margin)           |

Times are the operation's estimate; (a)–(e) of the corpus hold. Left in the walls pass: the floor ring in the margin's band (kept), the new copy's own plunge through the pocket its roughing just cleared (any v0.1 pocket's walls plunged from the retract plane; since hardening DF272 every v0.1 pocket rapids to 0.5 mm above its walls level over its own roughing, recut or not: [plan-v0.1.md § Pocket](../modes/plan-v0.1.md#pocket-offset-clearing)).

## Adaptive seeding (SM-8)

Adaptive clearing AC5's rest part ([proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md#ac5-implementation-notes-rest-sm-8)): a pass that clears adaptively after a rest reads the region stack of the truth before it and starts its field (T3) from it, instead of being cut by offset rings from the rest regions assumed from the roughing tool (P3). STQ2 (a): **only these passes read the truth**; every other pass keeps its claims, its hash and its bytes.

| Part                | Where                                                                                | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who reads the truth | `opts`, `readsTruth` (`src/core/stock/adaptive-seed.ts`)                             | A region pocket input with `clearing: 'adaptive'` and a `restAfter`: the rest after a larger roughing tool (DF122, `RoughingRest`) and a recut pocket's clearing above its as-cut level when more than the allowance was added (DF246's clipped rest, `ClearedRest`; now adaptive in a closed pocket, `requests/pocket.ts`)                                                                                                                                                                                                                                                  |
| The truth before it | `planUpstream`, `truthBeforeInput` (`src/core/plan/truth-before.ts`)                 | SM-7's `TruthBefore`: `plan`, the plan's earlier operations not yet cut, and `runs`, the cut operations' own toolpaths with C4's as-cut stamps, swept on the uncut stock at `seedCell` (0.1 mm, coarser past 1 M rays a face: 0.25 mm at 300 × 200)                                                                                                                                                                                                                                                                                                                          |
| The seed            | `seedRequest` (`src/core/stock/adaptive-seed.ts`), task `toolpath.seed`              | Per roughing level z of the pass (`regionPocketLevels`): the stack's region at depth −z in the pass's **region of interest** (ROI: its region grown by the tool radius), quantised to 1 µm (`SEED_QUANTUM`), in `RegionPocketOperation.seed`                                                                                                                                                                                                                                                                                                                                 |
| The generator       | `adaptivePlans(…, { seed })`, `Field.seed` (`src/core/toolpath/region-adaptive.ts`)  | The field starts with the seed cleared (interior cells cleared; boundary cells answered exactly against the seed's edges, so D/100 sees the seed's true outline); passes start where its air meets material; one plan per distinct seed, cut at the levels that have it (`generateRegionPocket`)                                                                                                                                                                                                                                                                             |
| Early cutoff        | `ensureToolpath` (`src/core/toolpath/generate.ts`), `ToolpathCache.view`/`setView`   | The seeded request's hash (with the plan passes the toolpath is tagged with) is the pass's `roiHash` key: an upstream edit that leaves the seed alone reuses the toolpath ('cached')                                                                                                                                                                                                                                                                                                                                                                                         |
| The flag            | `truthSeedFlag.adaptive` (`src/core/plan/flags.ts`), code level, **on** (2026-12-07) | On since DF261's air-cut trimming (off since SM-8b before): C4's enlarged recut seeded feeds 426 mm in air at cutting feed against the offset rest's 408 mm, 52.0 s against 56.2 s; the lid's Ø 3 rest after the Ø 8 30 against 29 mm, 24.8 s against 61.6 s. Off: such a pass is the offset rest from P3 and a recut's closed clipped pass stays offset (`requests/pocket.ts`), all as before SM-8, byte for byte (the measurements' "before"). Tests switch it per test, or off for a run with `DFYOM_TRUTH_SEED=0` (`src/core/testing/flags.setup.ts`). Nothing persisted |

**The seed rule.** For level z (depth d = −z):

- **The truth's contours:** SM-7's rule (`truthRegion`) on a window of cells round the ROI's box (two cells more): the rays whose material top along the face's axis is at or below −d + `Z_STEP`, shrunk by one cell (past the stock's edge air, past the window material), traced as cell-edge loops. The material top is the lower of `plan`'s and `runs`' + `REWORK_MARGIN` (a run's cut counts 0.5 mm higher, DF246). The window keeps an edit outside it out of the loops.
- **The pass's own claim:** what `restAfter` says is cleared (`roughCleared`: the roughing tool's swept region, or the as-cut region), down to its floor. It joins where the truth **confirms** it (every ray centre inside it shrunk by one cell cleared to its floor, SM-7's rule) and the level is at or above that floor; a refuted claim is left out (the truth wins, STQ3; no cut at all refutes it). The claim gives the seed its exact outline where the truth's contour is a cell short.
- The union, clipped to the ROI and the face, every coordinate rounded to 1 µm.

**The generator from a seed** (AC1–AC4b otherwise unchanged):

| Rule           | Value                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field          | The seed is shrunk by `SEED_CHORD` (2 µm, its flattening chord) and rasterised centre-inside; cells crossed by its edges keep the edges (pieces of at most a cell) and answer every probe by an exact parity test, in the engagement's hot loop too                                                                                            |
| Entry          | No helix: the first pass starts at the frontier nearest the seed's air (a plunge where the seed is air, as the rest's entries); the helix only when the seed leaves no start at all                                                                                                                                                            |
| Boundary loop  | Left out where it reads no material (the seed cleared it); its corners keep AC1's exception (`LOOP_MAX_DEG`)                                                                                                                                                                                                                                   |
| Between levels | No stay-down (`toNextLevel` absent; each level's passes start from its seed); a level with nothing to cut adds nothing                                                                                                                                                                                                                         |
| Fallback       | A piece that would fall back to offset rings (`narrow`, `boundary`) at any level, or a level that **stalled** (SM-8b: its passes left more than `STALL_AREA`, 0.05 mm², inside the tool-centre region before the loop, or anywhere after it; `stalled`): the whole pass is the offset rest from P3 (DF122's clipping), `adaptiveFallbacks` set |

**Decisions** (the docs left them open):

- **Scheduling:** generation already runs one plan operation after another on the `toolpath` lane; a pass that reads the truth, on a cache miss, first ensures the toolpaths of the operations before it in machining order (cache hits in the job's own order) and asks `toolpath.seed`, which sweeps them (resuming from the worker's snapshot cache) and seeds the request. Other passes do none of this: the only cost they gain is the `readsTruth` test. The parallelism the proposal keeps for them is kept (nothing new waits on them).
- **Cancellation:** the seeding runs under the operation's own control (signal, progress), so aborting the job aborts it; an aborted seed aborts the operation. Any other failure of the truth (an earlier operation fails, the plan cannot be read) cuts the pass from P3 as before SM-8, under the same hash.
- **Hash composition:** the chained `inputHash` stays the cache's key, so a hit needs no seeding. On a miss the seeded request is hashed with the plan passes (`hashJson({ request, passes, kind })`): the generator's whole input, the seed inside it, so it is the proposal's `hash(today's inputs, roiHash)` with "today's inputs" the pass's own (not the chain). A second index (`view`) maps it to the `inputHash` it was last stored under; a live entry there is stored under the new `inputHash` too. Toolpath-identical by construction (equal keys, equal generator input).
- **Every caller passes the upstream** (`planUpstream(doc, planId, port)`: the job, the export, the material check, the reference compare, the calibration cut), so a pass is seeded alike wherever it is generated.

**Measured** (2026-12-07; engagement and air after SM-8b's inset fix and AC5's stall fixes):

| Case                                                                                             | Before (P3 offset rest, flag off)  | After (seeded adaptive)                                                                                                                                               |
| ------------------------------------------------------------------------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lid 60 × 40 R 1.5, 8 deep: Ø 8 rough, Ø 3 rest (walnut)                                          | 1,115 of 1,648 mm fed in air; 62 s | 660 of 1,129 mm (30 at cutting feed against P3's 29: the rest stay-down links); 24.8 s; the same 886 mm³ removed (DF261; before it 542 mm, 244 at cutting feed, 26 s) |
| Its engagement (oracle from the Ø 8's cut, limit 45.6°)                                          | 97° max                            | passes p99 46°, max 47°; loop 25°; no helix                                                                                                                           |
| Generation of that plan (median of 5, flag on, before SM-8b)                                     | 6 ms                               | 251 ms (the sweep, the seed, the adaptive passes)                                                                                                                     |
| Plans without such a pass (stacked pockets, a pattern on a pattern, the lid with an offset rest) | 8 / 12 / 8 ms (at e45ad75c)        | 8 / 11 / 7 ms                                                                                                                                                         |

- **The Ø 3 read over the limit before SM-8b** (p99 50°, max 51° seeded; p50 47°, max 52° from scratch on the same pocket, any corner radius): a generator bug, not the seed's. The probe circle's inset was 0.01 mm whatever the tool; a step's front crescent thins to nothing at its side and the probe sees it only where it is thicker than the inset, so the generator read ≈ inset/step rad low: 0.01 mm on a Ø 3's 0.1 mm step ≈ 4° more than on a Ø 6's 0.2 mm (the readings scale with inset/R: a Ø 6 with a 0.02 mm inset reads as the Ø 3 did). The inset is now at most 1/20 of the step (`INSET_PER_STEP`; Ø 6 and up unchanged, byte for byte): the Ø 3 from scratch reads p50 43°, p99 45°, max 49°, as a Ø 6 on the same pocket scaled ×2 (43°, 44°, 48°), and the seeded rest the table's 46°/48° (AC1's bounds: p99 ≤ limit + 1°, max ≤ limit + 4°). The seeded oracle on a 50 × 40 band round a cut 40 × 30 pocket (Ø 6, `region-adaptive-seed.test.ts`) reads p99 38° at a limit of 36.9° (the oracle's whole-degree bins).
- **Stalls** (SM-8b, fixed by AC5): on that band, a seeded level's frontier ran out of starts at 0.3 D stepover and more (1.8 mm at 0.5 allowance, 2.4–3 mm at any) with 100–215 mm² left inside the tool-centre region, which the loop then bit at full width. The guard (`levelStalled`, `stalled`) reads every level, so it caught from-scratch pockets too (the user's 40 × 30 r4 at 0.3 D). The causes (starts in the air turning into the material head-on, a false uncut reading, scraps the frontier's grid misses, passes stuck in dead ends) and their fixes are in [the proposal's AC5 notes](../plans/proposal-adaptive-clearing.md#ac5-implementation-notes-rest-sm-8); no stall is left on the band or the corpus at 0.1–0.45 D, and the guard stays as a safety net
- The corpus's recut scenarios with every pocket adaptive (`stock-consistency.test.ts`, (a)–(e) hold): only C4's enlarged pocket has a pass that reads the truth (a recut whose added material exceeds the allowance). Its clipped pass is a roughing level (`roughing`: the walls pass follows) whose loop read 99–101° at T's sharp corners (`boundary`, seed or not); AC5's corner peeling takes them (loop 22–59° at limits 37–84°), and the seeded pass runs adaptively: 53.7 s against P3's 56.2 s, air feed 1,206 of 2,812 mm against 423 of 2,067 mm (stay-down links at feed count as air). After DF261's air-cut trimming: 52.0 s, 1,086 of 2,688 mm, at cutting feed 426 against P3's 408 mm (the rework margin's level, 378 mm, in both). DF246/DF249/DF250 add material within the allowance or only deepen: no clearing pass reads anything (the same air feed seeded or not)
- The enclosure programs are G-code only (no plan to generate).

**Not yet:** the bands and partial cover still read the claims in the app (SM-7's flag, off): the truth is built only for the passes that read it. A pass on a side setup reads its face's height field like any other (the tri-dexel); cross-setup targets (STQ2's third opt-in) come later.

## Holder and shank vs stock (SM-9)

[tool-holder.md](../modes/tool-holder.md#holder-against-the-stock)'s plane rule said the collet nut never goes below the stock top (`reach`: depth > stickout is an error). SM-9 checks the nut, the spindle body and a shank wider than the cut against the stock **as cut** instead. The nut may dip into a cavity wide enough for it; a wall within the margin is a hit. The plane rule stays as the fallback: without a holder, before the toolpaths exist, and for the read-out's minimum stickout (DF130, Q177 option 3).

| Part              | Where                                                                                             | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The envelope      | `stockEnvelope` (`src/core/plan/workholding/envelope.ts`)                                         | The parts checked: the shank from the flute length up to the stickout (to the collet without a holder), only where it is more than 0.01 mm wider than the cutting Ø (`SHANK_WIDER`); the nut and the body from the stickout up. The flutes are the cut, never checked                                                                                                                                                                                                                                                                                          |
| The reader        | `capsuleTop`, `pathHit`, `moveHit` (`src/core/stock/clearance.ts`)                                | A part at the move's **lowest** tip Z (as H2's workholding check takes a move) against the highest material in the capsule of its radius + `HOLDER_STOCK_MARGIN` (1 mm, the travel margin; it covers the cell aliasing, ≤ 0.18 mm at 0.25 mm) round the move's XY path. Arcs along chords within `ARC_SAG` (0.05 mm), the radius widened by it; a drilling cycle at its bottom. A hit: material more than `CLEARANCE_TOL` (`Z_STEP`, 0.01 mm) above the part's bottom. No vertical margin: on an uncut stock the check is the plane rule exactly               |
| `clearance`       | `clearance(truth, frame, tip, envelope, margin)` (`src/core/stock/clearance.ts`)                  | The proposal's `StockQuery.clearance` as a free function over `heightField`: the room under the envelope at one pose (negative: in material). `StockQuery` is unchanged                                                                                                                                                                                                                                                                                                                                                                                        |
| The checked sweep | `sweepChecked` (`src/core/stock/clearance.ts`)                                                    | Each move is read against the material **before** it, then cut into the grid, so the nut follows its own operation's cut down into the cavity it clears. Moves whose lowest part stays above the face are not read                                                                                                                                                                                                                                                                                                                                             |
| The truth         | `holderStockCheck` (`src/core/plan/holder-stock.ts`)                                              | The face's own surface only (a `CutGrid` in the face frame at `HOLDER_CELL`, 0.25 mm, coarser past 1 M cells a face): what runs cut (C4's as-cut stamps of that direction via `stampSurface`, the cut operations' toolpaths swept first), then the earlier same-face setups and the setup's own operations in machining order. Cuts from other faces are left out (more material, more hits: conservative); what ran is not raised by `REWORK_MARGIN` (a choice: that margin keeps a rework pass's engagement safe; here the 1 mm radial margin is the safety) |
| Plan              | `currentSetupHolder`, `holderStockFindings`, `dropCheckedReach` (`src/core/plan/holder-stock.ts`) | With a holder resolved (the tool's own or the machine's), `reach` is a **warning** with `params.stock: "pending"` until the setup's toolpaths and the earlier same-face setups' are current (generation goes on). Then the check replaces it: a hit is a `plan.check` error, rule `holderStock` (field `stickout`; `tool` for a shank), none clears it. 16 results cached by toolpath identity                                                                                                                                                                 |
| Export            | `plan-export.ts`                                                                                  | The same check over the final moves (links included); a hit refuses with `plan.check`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Run               | `StockSimulation.holderHit` (`src/core/run/sim/stock-simulation.ts`)                              | The layout's tools carry their envelope (`setupTools`: at the shortest stickout the setup's operations give the tool, with its resolved holder); before each segment's sweep the column map's surface on the tool's side is read. A hit is the finding `holder` with its `part` ([run-simulation.md § Findings](../modes/run-simulation.md#findings))                                                                                                                                                                                                          |

**Remedy.** For the nut or the body, the stickout that lifts it clear of every hit move: the highest material − the tip's Z − the part's height above the nut face, rounded up to 0.1 mm, no +5 (the +5 is the read-out's rule). For the shank a longer stickout does not help: "longer flutes or a slimmer shank, or widen the cut".

**Budget (measured).** A 300 × 200 face at 0.25 mm, a 260 × 160 pocket cleared in 2 mm levels to 40 mm (2,620 moves, Ø6, ER11): with the nut above the stock the checked sweep costs what the sweep costs (the per-move test is one compare; 1.0–1.2× in noisy runs); with the nut at 15 mm below the top along the walls (1,048 hit moves) 0.9–1.0× once a capsule stops at the first cell at the face (`capsuleTop`'s ceiling: nothing is higher); 4.75× before that stop. The check returns before it builds a truth when no checked move takes a part below the face, so a setup without a dip pays one compare per move.

**Proof.** `src/core/stock/clearance.test.ts`: the capsule against a brute force over every cell, emptied columns, the plane rule as the uncut case, a cavity's wall within the margin, arcs, `clearance` through a Z-dexel truth, the nut following its own cut. `src/core/plan/holder-stock.test.ts` (the fixtures): a 25 mm deep pocket at 20 mm stickout in the floor of a 15 mm cavity: in its middle the pending warning, then no finding, exported, and the independent G-code oracle clears the nut against the stock outside the cavity; beside the cavity's wall the `holderStock` error with 25 mm, the export refuses, 25 mm exports; without a holder the plane rule's error. `stock-simulation.test.ts`: Run's `holder` finding in a cavity's middle (none) and beside its wall, from below, and none without an envelope.

**Not yet:** cuts from other faces under the nut (a side setup's slot below a top setup's nut counts as material); the read-out's stickout from the truth (it keeps DF130's plane rule, so it may ask for more than the check needs); the nut's own cut of a wall it meets (a hit, never material removed).

## Setup frames and 3+2 (SM-10)

Status: design (2026-12-08, agent, for the proposal's SM-10; SM-10a implemented 2026-12-08, measured [below](#sm-10a-measured); SM-10b implemented 2026-12-08 ([below](#sm-10b-implemented)); STQ4 decided (a) by the user, 2026-12-07: a tilted setup on the 3-axis machine, no new machine axis). Slices SM-10a–e ([below](#slices-sm-10ae)); STQ6–STQ10 decided (a) 2026-12-08 ([below](#questions-sm-10)). Progress in [proposal § Progress](proposal-stock-model.md#progress).

**What 3+2 means here.** The machine stays a 3-axis router or mill. The stock is laid **tilted** on a fixture (an angle plate, a sine vise, a wedge) so that a **user plane** of the design faces the spindle. The program is ordinary 3-axis G-code in that setup's work coordinate system; the machine model, the post and GRBL are unchanged. The tilt is a fact of the setup, like a flip: the operator sets it and sets the work zero again on the tilted stock.

### The user plane (design)

The simplest definition that covers the three fixtures: **a stock face tilted about one of its edges by an angle**. An angle plate, a sine vise and a wedge all turn the stock about one horizontal axis, which is an edge of the face that goes up.

| Field   | Value                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`    | `plane1`, `plane2`, … per design; a **face target** (`on: 'plane1'`), as `stock.top` is                                                    |
| `name`  | "Plane 1" by default                                                                                                                       |
| `face`  | The base stock face (`+z`, `−z`, `±x`, `±y`): the face the plane is tilted from                                                            |
| `hinge` | The edge of that face it turns about: `uMin`, `uMax`, `vMin`, `vMax` (the face frame's edges, seen from outside: left, right, front, back) |
| `angle` | Degrees, a quantity (formulas allowed), 0 < angle < 90: the face beyond the hinge goes **into** the stock                                  |

- **Frame.** The plane's frame is the base face's [face frame](../modes/design-v0.2.md#face-frame) turned rigidly about the hinge edge by the angle, in the sense that takes the face beyond the hinge into the stock. So `u` and `v` keep their meaning (a position on the plane is the base face's position, turned down), `n` points out of the material, `u × v = n`, and the hinge edge lies in the plane. Computed, never stored (`planeFrame`, SM-10b; SM-10a's `turnFrame` is the rigid turn).
- **Operations on a plane.** Facing (everything above the plane: a bevel from the hinge edge), pocket and drilling, with `depth` along `−n` as on any face; floors of operations on a plane are face targets in the plane's frame (`<op>.floor`). A profile (a through cut) on a plane is later: its tabs and breakthrough need the opposite face's intersection.
- **Persisted** as an optional `planes: UserPlane[]` on the design (absent: none); `on` stays a surface id. Pre-alpha: no `schemaVersion` change, nothing migrated ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).
- **Geometry** builds an operation in its frame and places it by the frame's rigid transform, as [geometry.md § Non-top faces](geometry.md#non-top-faces-v02) does for axis faces, now with a non-axis rotation (float64, before the float32 mesh I/O, G1's rule). **Slivers:** removals on one plane share one float64 placement, so their coincident planes agree; a plane's removal against an axis face's may leave slivers, ignored as pieces ≤ ε_V as today and guarded by a seeded random test (SM-10b).

#### SM-10b implemented

2026-12-08, headless (no command creates a plane yet: the record is written by SM-10e's command and UI; tests write it into the part record).

- **Record and model.** `planes?: UserPlane[]` on the part record (`UserPlaneDtoSchema`: `id` `plane<n>`, `name`, `face` a direction, `hinge`, `angle` an angle quantity); `Part.planes` (`design/plane.ts`). A record with a duplicate id or an angle outside (0°, 90°) does not load (`input.malformed`, rules `duplicateId`, `planeAngle`): nothing writes one before SM-10e, whose command checks the same rules.
- **Frame** (`geometry/plane.ts`): `planeFrame` turns the base face's face frame about the hinge edge with SM-10a's `turnFrame` (about `v` for a `u` hinge, about `u` for a `v` hinge, the sign that takes the far side into the stock). `planeSection` / `sectionIn`: the stock's section by the plane (from the hinge to where the plane leaves the stock through the opposite side or the far face) and the deepest material below it.
- **Surface ids.** The plane id is a face target after the six stock faces; floors on it are `<op>.floor` as on any face. A `SurfaceEntry` on a plane carries `plane`; its `direction` is the base face and its `level` / `faceZ` the plane frame's w (0 on the plane). Such surfaces have **no formula names** (`pocket1.floor.z` of a plane floor is unknown): a part-frame coordinate on one axis does not describe a tilted plane; a `.w` name waits for a need. `SurfaceTable.build`, `checkReferences`, `recalculate` and `checkOperations` take the part's planes; the settle paths read them from the part record.
- **Operations on a plane:** a whole-face facing (depth ≥ 0: depth 0 faces the bevel from the hinge edge, STQ7), a blind pocket (any shape), a drilling. Anything else on a plane is refused (`model.invariant`, rule `planeOperation`): a profile, a band or region facing, a through pocket, a chamfer, a Line; features (holes, patterns, joints) on a plane are not resolved yet. A depth must end above the deepest material below the plane (`aboveStockBottom`).
- **Geometry input:** such an operation carries `plane: { id, frame }` (its positions and `onZ` in the plane frame) beside `direction` = the base face; the worker schema takes it. `operationSolids` builds it in the plane frame moved to the stock box's lowest (u, v) and highest w seen from the plane, so the builders run unchanged (the box top is their stock face, removals overshoot it), and places every vertex in float64. Axis-direction analyses leave plane operations out (`throughDepths`, `materialBands`); the floor-fillet skip and chamfer meets compare planes; boxes map into a frame by their eight corners.
- **DFM in the plane frame:** parameter checks read a plane's operation from the corner of the plane's section, the section as the face and the deepest material below the plane as the extent; markers are moved back to the plane frame. `dfm.setups` counts each plane as a setup of its own.
- **Plans refuse** a part with operations on a plane (`plan.setup`, rule `tiltedSetup`) until SM-10c derives tilted setups: no toolpaths in the base face's frame.
- **Proof** (`geometry/plane.test.ts`, `design/plane.test.ts`): the frame rigid with the hinge in the plane for all 24 face × hinge pairs; a bevel facing on a 15° plane equals the wedge exactly (up to float rounding); a 30 × 20 pocket 5 mm deep plus a flat hole in it on the faced plane equal box − wedge − 3000 mm³ − the inscribed hole within 1 % of the hole; a pocket on the unfaced plane equals the closed-form column up to the top face; floors at their w; 20 seeded random parts with two planes each (any face, hinge, 5–45°) and axis faces (pockets, drillings through and flat, facings on planes) on a non-dyadic stock: one piece, no `airSurface` error, slivers ≤ ε_V. A design with a plane built through the design commands evaluates with every label on its analytic plane; the planes' operations survive edits of others.

### The tilted setup (plan)

- **Derivation.** Setups group by approach: the six directions and each user plane. A setup of a plane records `plane: 'plane1'` (optional; absent: an axis setup as today) and keeps `direction` = the plane's base face, so the card says "Top, tilted 15° about the front edge". Merge joins setups of the same plane only.
- **Setup frame.** The plane's frame, turned 0/90/180/270° about `n` as today; the default work zero is the frame's origin (the base face's lower-left corner, turned with the plane), Z0 on the plane.
- **The fixture.** A workholding item `tilt` (`fixture`: `sineVise`, `anglePlate` or `wedge`; one per tilted setup) says what holds the angle. It is drawn as a wedge under the stock and is no obstacle above the stock in SM-10 (a sine vise's jaws: STQ8). The program header names it ("Tilted 15° about the front edge: sine vise").
- **Generation in the setup frame.** Generators work in a frame whose stock is `[0, L] × [0, W] × [−T, 0]` (`localStock`). In a tilted frame the stock is a turned box, so a generator gets the **stock top over its region**: the highest w of the stock box inside the region's prism (the box clipped by the prism's four planes is convex, so the maximum is at a vertex: exact). Levels start there; levels above the plane are partly air, which the air metric counts and SM-8's truth seeding may trim later. Safe heights: clearance above the stock's highest w (its eight corners) and the workholding; retract above the operation's own stock top.
- **Links, the travel pass and the material check** read the truth's `upper` height field in the tilted frame instead of `StockHeights` (built in SM-10a; wired for tilted setups only in SM-10c, so axis setups keep their bytes).
- **Claims** of a tilted setup live in its frame (bands, partial cover) and are verified against the truth like any other (SM-2's invariant with a tilted fixture). Claims of other frames do not project into it (the access checks only), as between axis directions today.
- **Machine checks:** the turned stock's box along the machine axes plus the clearance fits the travel.

### The stock truth in any frame (SM-10a)

The truth stays in the stock frame and never turns; a tilted setup's moves are swept in their own frame, where they are ordinary 3-axis moves.

| Option                                                                                                                                                                                                                                                                                                                    | Along a ray                                             | Cost and risk                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **(a) Resample through a setup-frame surface (chosen):** per sweep, a `CutGrid` in the setup frame over the moves' footprint, swept with the one kernel; then every ray of every family whose track crosses the footprint is walked through the grid's columns and loses, per column, its span above the column's surface | Floors parallel to the plane exact; walls within a cell | The kernel reused (every tool, arcs, helices, drill cycles); no booleans; one 2D walk per ray                   |
| (b) Exact per-move ray sweep: a ray against the tool swept along a piece (convex for a line: a sublevel set of a convex function, nested 1-D searches; arcs in pieces)                                                                                                                                                    | Exact                                                   | About 10³ evaluations per ray and piece; a new kernel per tool shape and move kind; later, if a metric needs it |
| (c) Manifold booleans of the operation's removal solid                                                                                                                                                                                                                                                                    | Exact up to tessellation                                | The proposal's (d): slow per move, slivers on coincident planes                                                 |

**The sweep (a).**

- **The frame grid (`FrameGrid`):** a `CutGrid` at the truth's cell over the stock's footprint in (u, v), kept per frame; its heights start above the stock's highest w (nothing removed). The moves are cut into it with `CutGrid`'s own arithmetic (`Z_STEP`, `CHORD_TOL` as everywhere). A transfer carries only the cells cut since the last one (`CutGrid`'s stats rect) and is idempotent. Blocks of 8 and 64 cells keep their lowest and highest height: a ray skips a block wholly above it and removes at once a stretch wholly above a block's highest height. A frame turned about one of its axes (every tilt about a face edge) puts each family's tracks along a row or a column of the grid: such a ray walks that line alone, through its **runs of equal height** (a ray loses the same stretch of w ≥ H along a run as cell by cell; one step per run, so a pocket's floors and walls cost a few steps per ray), or, on a line with more than one run per 8 cells (a sculpted floor), through its **strips** (runs of 8 and 64 cells of that line with their lowest and highest height, a tighter bound than the blocks). Rays along no row or column walk the blocks. The three walks carve byte-identical truth (`FrameWalk`: `auto`, `strips`, `blocks`; tested on the oracle fixtures and the enclosure program).
- **Deferred transfer:** `sweepFrame(…, { defer: true })` leaves the cut in the frame's grid; every read, snapshot, stamp and sweep from another frame flushes first, and `restore` drops it. A toolpath swept in chunks (`MOVES_PER_STEP`) is then walked once. Code reading `z`, `x`, `y` directly after a deferred sweep calls `flush()`.
- **The walk:** a ray of a family runs along its axis; in the frame u, v and w are linear along it. A 2D walk over the grid's columns its track crosses (cell by cell, Amanatides–Woo) gives each column's span of the ray; there the ray loses the part where w ≥ the column's height (one linear inequality). Adjacent removed spans join; each joined span is one `IntervalPool.subtract` (float32 cuts that commute, SM-6b's rule).
- **Which rays:** of each held family, the rays whose track crosses the cut box (whole blocks), cut short where w along them stays below the box's lowest height.
- **Families:** a plan with a tilted setup holds all three (the `auto` rule treats it as a side setup). A model with the Z family alone carves its Z rays only.
- **The face frames keep their paths** (byte-equal): a frame equal to a face frame number for number is swept as before; any other rigid frame takes the walk.
- **A frame must be rigid:** `u`, `v`, `n` unit and orthogonal and `u × v = n`, within 1e-9; otherwise `input.malformed`, rule `frameNotRigid` (`rigidFrame`).

**Tolerances and slivers.**

| What                              | Value                                                                                                                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Along a ray, a floor of the frame | Exact up to float rounding and `Z_STEP` (the kernel's)                                                                                                                                                |
| Across, a wall of the frame       | Within half a cell in (u, v); a ray meeting the wall at angle β moves its end by up to `cell / (2 sin β)` (a ray nearly along a wall has the across-ray tolerance, as SM-6's rays near a curved wall) |
| Truth vs an exact solid           | No point farther than one and a half cells from the exact surface on the wrong side; removed volume per family within 3 %, their mean within 2 % (the SM-6 oracle's bounds)                           |
| Slivers                           | The truth does no booleans: a removal is an interval subtraction, so nothing thinner than float32 rounding appears; slivers are the design solids' (Manifold, SM-10b)                                 |
| Conservative readers              | Never the `sample` field: T1's readers take `upper`                                                                                                                                                   |

**Reads in any frame.**

- `materialAlong(origin, dir)`, any unit `dir`: axis directions as before; any other walks the line through the columns of the family most aligned with `dir` (a ray stands for its cell's square column) and returns the intervals as distances along `dir` from `origin`.
- `heightField(frame, 'sample')`, any rigid frame: a grid at the truth's cell over the stock's footprint in (u, v) (`origin` its corner); per cell the first material met along `−n` from above the stock, through the columns of the family most aligned with `n`; a cell over no material reads the stock's lowest w (as an emptied column reads the far face). Never `raw` (a tilted frame has no raw grid to share).
- `heightField(frame, 'upper')`: per cell the highest `sample` of the cell and its eight neighbours, plus one cell (the column model's error on a slope up to 45°; T1's readers keep `TRAVEL_MARGIN` on top). Never below `sample`.
- **Keys:** the chained snapshot key hashes the frame's twelve numbers with the setup (SM-10c, when `simulateStock` takes tilted setups).

#### SM-10a measured

`tri-dexel.perf.ts` and `frame-sweep.oracle.test.ts`, 2026-12-08, an M-series laptop with other agents' runs alongside (numbers move about ±30 %):

| What                                                                            | Measured                                                                                              | Budget                                            |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Enclosure top program (26 170 moves) from the top tilted 15°, 0.25 mm, deferred | 399–455 ms vs 147–167 ms for the Z family from the top: 2.4–2.9× at load 20–25 (5.7× before the runs) | 3× the target (SM-6's side sweep: 4.6×); guard 5× |
| Height field in the tilted frame (1000 × 815 cells)                             | 300 ms                                                                                                | none set; T1 reads it once per setup              |
| Model                                                                           | 50.6 MB (three families; the frame grid 6.5 MB more, its strips and runs about 4 MB)                  | none set (SM-6's worst: 70.6 MB)                  |
| Removed volume vs Manifold (three tilted fixtures)                              | within 0.2 % per family                                                                               | 3 % per family, 2 % mean                          |
| Point classification                                                            | no point wrong outside 1.5 cells of the exact surface                                                 | 1.5 cells                                         |

Without the deferred transfer every 2000-move chunk walked every ray over the cut (minutes); without the block pyramid the transfer was 2.3 s. Within the 3× target since 2026-12-08 (SM-10a's follow-up, profiled with `node --cpu-prof`): the cut into the frame grid takes 150 ms (the kernel's, as the Z family's), the transfer took 730 ms, two thirds of it the block walk: 41 M block and cell visits for 1.5 M spans, the X and Y rays (along u and v) crossing a mixed 64- and 8-cell block at every wall. The strips halved the visits (26 M, 555 ms); the runs leave one step per run (transfer 250–330 ms). What is left of the transfer: the interval pool's `subtract` and its compaction (about 120 ms, `intervals.ts`), the walk and the ray loop (about 130 ms). Every ray walked before is walked still (one transfer over the whole cut): culling rays by the changed blocks would not help a deferred sweep.

### Run and the virtual machine (SM-10d)

- **Pose:** the stock's pose ([run-simulation.md § Frames](../modes/run-simulation.md#frames-and-the-stocks-pose)) gains the tilt: the setup's orientation (base face up, quarter turns), then the turn about the hinge edge by the angle, resting on the fixture. The probe scene holds the turned stock box (its corners and edges probe as they lie).
- **The virtual operator** lays the stock on the fixture at the setup change; the 3D view shows the wedge under the stock.
- **What is cut:** the executed motion (the motion tap), turned into the stock frame through the inverse pose, is swept into a tri-dexel in the setup frame. Run's live column map cannot hold tilted cuts: **SM-10d verifies headlessly** (the exported program run on the virtual machine with the tilted pose, its truth against Plan's within a cell) and gives "As cut so far" the tilted cuts; a live tilted simulation refuses as side setups do today (STQ10).

### UI minimum (SM-10e)

- **Design:** "Plane" in the add menu: a stock face, one of its four edges (the hinge, highlighted), the angle; the plane drawn translucent with its frame's arrows; planes in the `on` picker. Help under (i).
- **Plan:** the setup card's tilt ("15° · front edge") and its fixture; the setup view shows the stock turned as it lies; the in-process stock draws the tri-dexel mesh.
- **Run:** the setup-change picture and the 3D view show the fixture and the turned stock.

### Slices (SM-10a–e)

| Slice  | What                                                                                                                                                                                                                        | Proof                                                                                                                                                                                    | Exit                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| SM-10a | **Core frame and truth** (headless, `src/core/stock/`): `rigidFrame`, `turnFrame`; the tri-dexel swept in any rigid frame (the walk); `materialAlong` along any direction; `heightField` in any frame, `sample` and `upper` | Tilted pockets (two tilts; flat end, bull nose and ball; arcs, a ramp) against the Manifold solid: volumes, point classification, floors exact; face frames byte-equal; budgets measured | `TriDexel.sweep` refuses no rigid frame; check green                                                     |
| SM-10b | **User planes in design:** the record, `planeFrame`, surface ids, facing, pocket and drilling on a plane, DFM in the plane frame, placement with non-axis rotations                                                         | A pocket on a 15° plane vs its analytic volume; a bevel facing; 20 seeded random parts with planes and axis faces: one piece, no `airSurface` error, slivers ≤ ε_V                       | A design with a plane evaluates; its labels survive                                                      |
| SM-10c | **Tilted setups in Plan:** derivation, the setup's `plane`, the `tilt` item, generation with the stock top over a region, links on `upper`, `simulateStock` with tilted setups (keys), export                               | A 3+2 pocket planned: its truth against the design solid (Manifold) within SM-10a's bounds; claims verified; material check and travel pass on the tilted field; goldens byte-equal      | A 3+2 pocket planned, verified, exported                                                                 |
| SM-10d | **Run and the virtual machine:** the tilted pose, the fixture in the probe scene, the executed motion swept into the tri-dexel, "As cut so far"                                                                             | The exported program run headlessly on the virtual machine with a tilted fixture pose: its truth equals Plan's within a cell; a wrong angle shows as a finding                           | Verified on the virtual machine                                                                          |
| SM-10e | **UI:** the plane in Design, the tilted setup in Plan, the fixture in Run, the tri-dexel drawn                                                                                                                              | e2e (hidden windows): create a plane, pocket on it, plan, simulate; screenshots                                                                                                          | A 3+2 pocket drawn: SM-10's exit (planned, verified, drawn; no axis assumption left in `src/core/stock`) |

### Questions (SM-10)

All five **decided (a) on 2026-12-08** (D-stq6-10: the recommendations, assumed after no reply within the timeout; the user may still veto).

1. **STQ6 – How the user defines a plane.** (a) **A stock face tilted about one of its edges by an angle.** (b) Three points, or a picked face of the design or the reference model. (c) Two angles (a compound sine plate). _Recommendation: (a)_: it is what the three fixtures do and needs one number; (c) as a second turn later; (b) when a reference model's face is to be matched. **Decided (a)** 2026-12-08 (assumed, no reply).
2. **STQ7 – Where the plane sits.** (a) **Through the hinge edge** (a facing on it makes a bevel from that edge; a pocket's `depth` places its floor). (b) With an offset along `n`. _Recommendation: (a)_: an offset is a facing's depth. **Decided (a)** 2026-12-08 (assumed, no reply).
3. **STQ8 – The fixture as an obstacle.** (a) **A `tilt` item drawn as a wedge under the stock, no obstacle above it**; no vise on a tilted setup. (b) The sine vise's jaws as obstacles in the tilted frame. _Recommendation: (a)_ in SM-10; (b) with the workholding library's next items. **Decided (a)** 2026-12-08 (assumed, no reply).
4. **STQ9 – The truth of a tilted sweep.** (a) **Resampled through a setup-frame surface (cell-level across, floors exact).** (b) An exact per-move ray sweep. _Recommendation: (a)_; (b) only if a metric or a finding needs walls exact on tilted setups. **Decided (a)** 2026-12-08 (assumed, no reply).
5. **STQ10 – Run's live simulation of a tilted setup.** (a) **Headless verification and "As cut so far" in SM-10; the live view refuses as for side setups.** (b) A live tri-dexel view in Run. _Recommendation: (a)_; (b) together with the side setups' live view, one piece of work. **Decided (a)** 2026-12-08 (assumed, no reply).

## Code

| Path                                        | What                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------- |
| `src/core/stock/query.ts`                   | `StockQuery`, frames, families, height fields                         |
| `src/core/stock/z-dexel.ts`                 | The Z-dexel kernel                                                    |
| `src/core/stock/tri-dexel.ts`               | The tri-dexel truth (SM-6), the `upper` view                          |
| `src/core/stock/side-family.ts`             | The X and Y families                                                  |
| `src/core/stock/cross-sweep.ts`             | A move swept across another family's rays                             |
| `src/core/stock/intervals.ts`               | Pooled material intervals per ray                                     |
| `src/core/stock/frames.ts`                  | Rigid setup frames: `rigidFrame`, `turnFrame`, to and from (SM-10a)   |
| `src/core/stock/frame-sweep.ts`             | `FrameGrid`, the walk, reads in any frame (SM-10a)                    |
| `src/core/stock/testing/manifold-oracle.ts` | The Manifold oracle the tri-dexel tests share                         |
| `src/core/geometry/plane.ts`                | User planes: `planeFrame`, the section, DFM in the plane (SM-10b)     |
| `src/core/design/plane.ts`                  | The plane record as a model, its rules, what may stand on it (SM-10b) |
| `src/core/geometry/region-stack.ts`         | The region stack's layers, the bands' readers, the view (SM-7)        |
| `src/core/stock/region-stack.ts`            | The region stack's truth: contours, confirmed claims (SM-7)           |
| `src/core/stock/air-feed.ts`                | The air-feed metric                                                   |
| `src/core/stock/adaptive-seed.ts`           | Who reads the truth, the seed an adaptive rest reads (SM-8)           |
| `src/core/plan/truth-before.ts`             | The simulations of the truth before an operation (SM-8)               |
| `src/core/plan/flags.ts`                    | The region-stack and truth-seed flags                                 |
| `src/core/stock/clearance.ts`               | `clearance`, the holder and shank reader, the checked sweep (SM-9)    |
| `src/core/plan/holder-stock.ts`             | The holder-vs-stock check, Plan's findings (SM-9)                     |
| `src/core/stock/keys.ts`                    | Content hashes and chained snapshot keys                              |
| `src/core/stock/simulate-stock.ts`          | The sweep of a plan, snapshots, the snapshot cache                    |
| `src/core/stock/mesh.ts`                    | The in-process stock's solid (`inProcessStock`, `inProcessStockMesh`) |
| `src/core/plan/in-process-stock-view.ts`    | The host's in-process stock request and mesh cache                    |
| `src/core/toolpath/tool-profile.ts`         | The tool profile                                                      |
| `src/core/toolpath/span.ts`                 | Arc and move bounds                                                   |
| `src/core/toolpath/simulate.ts`             | T2's kernel (`CutGrid`) and the offline cut maps                      |
| `src/core/run/sim/column-map.ts`            | Run's column map                                                      |
| `src/core/toolpath/stock-heights.ts`        | T1                                                                    |
