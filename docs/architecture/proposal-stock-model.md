# Proposal: the stock model (one truth, planner views, verified claims)

Status: accepted (user, Telegram 2026-12-07 "ok": every STQ recommendation (a), [§ 6](#6-questions-for-the-user)); SM-1–SM-9 implemented ([§ 4 Progress](#progress)) · Living architecture: [stock-model.md](stock-model.md) · Request: user, Telegram 2026-12-07 ("arbitrary planes and rotary planes much later, so it's worth investing now into the core of the 'stock model'. Plus I want a strong toolpath optimization engine") · Builds on: [cut-state.md § Model](../modes/cut-state.md#model-in-process-stock-from-cut-operations) (Q195), [safe-links.md](../modes/safe-links.md#in-process-stock-height-field), [run-simulation.md § The column map](../modes/run-simulation.md#the-column-map) (SMQ2), [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md#cleared-area-model-and-the-polygon-library), [geometry.md](geometry.md), [workers.md](workers.md) · Terms: [glossary.md](../glossary.md)

A design proposal (accepted; its implemented part is described in [stock-model.md](stock-model.md), which owns the code's contracts). It picks the core representation of **the material present at any point of the machining sequence**, how planners, checks, the display and Run read it, and the slices that get there without breaking the per-operation toolpath cache. Slices are named **SM-1…SM-n** (with a hyphen, not [run-simulation.md](../modes/run-simulation.md)'s SM1–SM8); questions are **STQ1…**.

## Summary

- **One truth:** a **tri-dexel** stock in the stock frame (material intervals along rays in X, Y and Z), swept move by move with the real tool profile. It grows out of today's `CutGrid` and Run's `ColumnMap`, which are already a one-interval Z-dexel.
- **Planner views, derived per setup frame:** a 2.5D height field along the tool axis and a **per-Z-band region stack** (Q195 option 3), both pure functions of a truth snapshot and a frame.
- **Claims stay exact.** The planner keeps deciding from exact design claims (bands, partial cover, as-cut removals, rest regions: 0.01 mm work needs exact 2D). Every claim is **verified against the truth** before export; today nothing cross-checks them (DF250).
- **The cache survives:** truth snapshots at operation boundaries, content-keyed; a generator that reads a view hashes only the view's content in its region of interest (early cutoff), so an upstream change elsewhere regenerates nothing.
- **Arbitrary tool axis:** each move is a 3-axis sweep in its own setup frame; truth rays in any direction query it. That covers 3+2 setups without changing the truth's frame; continuous rotary is piecewise 3+2 later.

## Today: nine models, no authority

From the architecture review of main at 4f6419a3 (2026-12-07). Each row says what this proposal does with it ([§ Mapping](#mapping-todays-models)).

| Id  | Model                                                                                                                   | Kind                        | Read by                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------- |
| D   | Cut marks (`alreadyCut`, as-cut operations)                                                                             | Records, not geometry       | Plans, hashes                                                  |
| P1  | Material bands and partial cover (`materialBands`, `src/core/geometry/through-depth.ts`)                                | Exact 2D claim, one depth   | Generators                                                     |
| P2  | As-cut removals (`asCutRemovals`, `src/core/plan/as-cut.ts`)                                                            | Exact claim from the design | P1, display stamps                                             |
| P3  | Rest regions (DF122 rest clipping)                                                                                      | Exact 2D, assumed from R    | Generators                                                     |
| T1  | `StockHeights` (`src/core/toolpath/stock-heights.ts`), 0.5 mm, upper bound                                              | Conservative 2.5D raster    | Links, travel pass, material check                             |
| T2  | `CutGrid` (`src/core/toolpath/simulate.ts`), 0.1–0.5 mm, exact at cell centres; `ColumnMap` (`src/core/run/sim/`) on it | Z-dexel, one interval       | Deviation, in-process display, Run simulation                  |
| T3  | Adaptive `Field` (`src/core/toolpath/region-adaptive.ts`), D/100 bitmap per level                                       | Generator-private raster    | Adaptive clearing                                              |
| O1  | Test `Heightmap` (`src/core/toolpath/testing/oracles.ts`), 0.1 mm, plus four local copies                               | Independent oracle          | Tests                                                          |
| O2  | Engagement oracle (raster and polygon)                                                                                  | Independent oracle          | Tests ([AC0](../research/2026-12-07-adaptive-ac0-baseline.md)) |

Top risks (the review's): claims are never checked against the real stock (the material check skips recut operations, `plan/material-check.ts`); exact boolean decisions on 0.04–0.25 mm slivers flip strategies (DF246, DF249) and nobody measures the air feed that costs; primitives are duplicated (tool profile ×3, arc bounds, oracle ×4) and the models read different inputs (stored design vs today's toolpaths, never the executed program).

## 1. Requirements

### Consumers and queries

| Consumer                 | Query                                                               | Needs                                                     |
| ------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------- |
| Planner: levels          | Cleared region at Z, or over a band [z₁, z₂], in the setup frame    | Exact claim; truth-derived region read conservatively     |
| Planner: adaptive (AC5)  | Engagement seed: cleared area of a level at D/100                   | Region, rasterised exactly; never more cleared than truth |
| Planner: rest and rework | Material left after earlier passes inside a target                  | Region stack per band; volume                             |
| Planner: stay-down links | Is the straight way at height z cleared?                            | Region at z, segment-in-region test                       |
| Safety: rapids and links | Highest material under a tool footprint (TV-1's 1 mm)               | Upper-bound height field along the tool axis              |
| Safety: cutting          | Material above the flute length; holder and shank vs stock          | Material along the axis in a band; distance to material   |
| Safety: claims           | Claim deeper than the simulated cut?                                | Truth along the claim's axis at sample points             |
| Display                  | In-process stock in Plan; Run "as cut so far"                       | Mesh from a snapshot; dirty tiles while Run cuts          |
| Metrics                  | Air feed per move and operation; leftover vs design; removed volume | Removed volume per move; truth minus design part          |
| Deviation                | Truth vs the reference (design) part                                | Today's `CutMap` comparison, any direction                |

### Geometry scope

| Case                                | When                                                                                                                                    | Requirement                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Top and bottom setups, flips, tiles | Now                                                                                                                                     | One stock across setups (today: `±z` only, side setups drawn as not cut) |
| Side setups (±x, ±y), undercuts     | Now ([SMQ2](../modes/run-simulation.md#questions-for-the-user))                                                                         | Material over air; walls from the side                                   |
| 3+2 (fixed tilted tool axis)        | Next (user planes: [design-v0.2.md § Face](../modes/design-v0.2.md#face), [geometry.md § Non-top faces](geometry.md#non-top-faces-v02)) | Any rigid setup frame; nothing assumes axis-aligned directions           |
| Cross-setup targets                 | Later ([proposal-plan-workbench.md](../plans/proposal-plan-workbench.md#later-cross-setup-targets))                                     | Stock carried setup to setup; reach from a tool axis                     |
| Continuous 4th axis                 | Much later                                                                                                                              | Frame changes during a move; piecewise sweep acceptable                  |

### Accuracy, budgets, determinism

| Target                  | Value                                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Finished surfaces       | 0.01 mm in aluminium finishing. Met by **exact generators on exact claims** (CavalierContours, [shapes.md](shapes.md)), never by a sampled model.                                                                                                                        |
| Truth along a ray       | Exact up to float rounding (as `CutGrid` today); stored float32 (≈ 1e-5 mm at 150 mm).                                                                                                                                                                                   |
| Truth across rays       | The ray spacing (0.1–0.5 mm). Tri-dexel puts wall positions on X/Y rays exactly, so the across-ray error applies to features smaller than a cell, not to walls.                                                                                                          |
| Claim verification      | Claim deeper than truth by > 0.002 mm at any sample point (`CHORD_TOL`) is a finding; truth deeper than claim is air feed (metric).                                                                                                                                      |
| Memory (compute worker) | ≤ 64 MB per stock model by default, ≤ 160 MB on Fine; the renderer holds only a display mesh or tiles (as [run-simulation.md § Resolution](../modes/run-simulation.md#resolution-and-limits)).                                                                           |
| Time                    | Sweep ≤ 3× today's Z cut map (351 ms for 111 k segments, 800 k cells); a view ≤ 50 ms per step ([workers.md § Performance budgets](workers.md#performance-budgets)); planner queries ≤ 1 ms each.                                                                        |
| Headless                | `src/core/stock/`, no DOM or Node imports; TypeScript first, WASM only after a measured miss.                                                                                                                                                                            |
| Determinism             | Same inputs, same bytes: fixed move order, no `Math.random`, no parallel reduction order; views are pure functions of (snapshot, frame, params).                                                                                                                         |
| Caching                 | The [toolpath cache](workers.md#toolpath-cache) keys stay content hashes chained over machining order (with C4's as-cut operations); a stock dependency enters as a content hash, never an object identity.                                                              |
| Pre-alpha               | Nothing persisted: snapshots live in memory; no `schemaVersion` change ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)). An optional executed-program hash on a run mark is the only stored addition (later). |

## 2. Candidate representations

### Comparison

| Criterion                   | (a) Tri-dexel                                                     | (b) Voxels / sparse VDB                                   | (c) Signed distance field                              | (d) Mesh booleans (Manifold)                                        | (e) Z-band region stack                             |
| --------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------- |
| Arbitrary tool axis         | Yes: rays stay in the stock frame, moves swept in their own frame | Yes                                                       | Yes                                                    | Yes (any transform)                                                 | No: one frame per stack (a view, rebuilt per setup) |
| Accuracy                    | Exact along rays, cell across; walls exact on side rays           | Cell in all three axes (aliasing everywhere)              | Smooth; sharp edges and thin walls blur at the cell    | Exact up to tessellation; slivers and float noise on coplanar faces | Exact 2D per band; banded in Z (slopes stepped)     |
| Speed in JS/WASM            | Good: today's kernel is per-ray analytic; 1.5–3× Z alone          | Slow in JS; OpenVDB is C++ only                           | Swept-tool SDF of a moving tool is hard; min/max cheap | Slow per move: tens of thousands of swept solids, arcs tessellated  | Fast per operation (2D booleans), unusable per move |
| Memory (300 × 200 × 50 mm)  | ≈ 25 MB at 0.25 mm, ≈ 120 MB at 0.1 mm                            | Dense: 3·10⁹ voxels at 0.1 mm (no); sparse: surface-bound | As voxels, plus float per sample                       | Grows with every move (triangle explosion)                          | Small (polygons per band)                           |
| Incremental per move        | Yes (dirty rays, tiles)                                           | Yes                                                       | Yes (min/max), not exact for sweeps                    | One boolean per move or batch: costly                               | No (per operation)                                  |
| Queries                     | Material along any axis ray, height field, volume, occupancy at Z | Occupancy, volume                                         | Distance (offsets and clearance for free)              | Exact solid; distance via a BVH                                     | Region at Z or band; rest; segment-in-region        |
| Seeds a 2D engagement field | Contour the Z band from Z rays, walls from X/Y rays; conservative | Slice, conservative                                       | Iso-contour at the tool's radius                       | Slice the solid (exact)                                             | Directly (exact, rasterised at D/100)               |
| Licence                     | Own code                                                          | OpenVDB Apache-2.0 since 12.0                             | Own code or libfive (MPL-2.0 kernel)                   | Manifold Apache-2.0, already a dependency                           | Own, on CavalierContours (ADR 0019)                 |

**(f) Hybrids** are what production systems do: a sampled truth for verification and display, exact geometry for generation. Recommended below.

### Notes per candidate

- **(a) Tri-dexel.** Dexels ("depth elements") go back to Van Hook's extended Z-buffer for NC milling display (SIGGRAPH 1986, [entry](https://history.siggraph.org/?p=116018)); a ray representation in three directions was proposed to remove the one-direction bias and to mesh the result ([Benouamer & Michelucci 1997](https://dominiquemichelucci.neocities.org/PAPERS/bridging.pdf)). It is the common CAM verification model: an overview names ModuleWorks as an implementation ([Springer chapter](https://link.springer.com/chapter/10.1007/978-3-030-02203-7_4)); MecSoft's RhinoCAM 2026 ships GPU tri-dexel simulation for "undercuts and multi-sided setups" and indexed 5-axis jobs ([RhinoCAM help](https://mecsoftcorp.github.io/RhinoCAM-2026/WebHelp/tridexel-simulation.html)); research computes cutter–workpiece engagement on tri-dexel stocks ([Int J Adv Manuf Technol 2023](https://link.springer.com/content/pdf/10.1007/s00170-023-10950-z.pdf), [Procedia CIRP 2022](https://orbi.umons.ac.be/bitstream/20.500.12907/44389/1/1-s2.0-S2212827122003924-main.pdf)) and refines dexel density where cuts happen ([euspen 2024](https://euspen.eu/knowledge-base/ICE24301.pdf)). The method itself is old (dexel verification: [US 5,710,709](https://patents.google.com/patent/US5710709), filed 1993, expired). DFYOM's `ColumnMap` is already its Z family with one interval.
- **(b) Voxels.** Simple, but cubic memory and aliasing in Z too, which today's Z-dexel does not have; GPU-voxel CAM needs GPU hardware ([SculptPrint](https://par.nsf.gov/servlets/purl/10066757)). DFYOM's core is headless with no GPU guarantee.
- **(c) SDF.** Great for offsets and clearances (a tool radius is a level set), poor for sharp-edged stocks at 0.01 mm and for exact sweeps. Useful as a derived view for holder clearance at most.
- **(d) Mesh booleans.** Manifold is Apache-2.0 (compatible one-way with GPL-3.0-or-later, [ADR 0014](../decisions/0014-gpl-3-or-later-license.md)) and guarantees manifold output ([repo](https://github.com/elalish/manifold)); DFYOM already uses it for design solids ([ADR 0007](../decisions/0007-layered-geometry-without-brep-kernel.md)). FreeCAD's legacy CAM simulator sweeps tool models along the program and subtracts them from the stock ([wiki](https://wiki.freecad.org/CAM_Simulator)) and was replaced by an OpenGL simulator for speed ([CAM SimulatorGL](https://wiki.freecad.org/CAM_SimulatorGL)). Right for **operation-level** removal solids (the design's `stock − ∪ removal`), wrong per move.
- **(e) Region stack.** Q195's option 3: a list of (band, cleared region) per setup frame, through the 2D port. Exact where claims exist and the natural input of every 2.5D generator; it cannot hold undercuts or a tilted frame's material, so it is a **view**, not the truth.
- **Libraries considered:** OpenCAMLib (drop-cutter, push-cutter waterlines; LGPL-2.1, [docs](https://opencamlib.readthedocs.io/), [repo](https://github.com/aewallin/opencamlib)) is a surface-machining library, not a stock model: reference for later 3D finishing, not here. OpenVDB (C++, [Apache-2.0 since 12.0](https://raw.githubusercontent.com/AcademySoftwareFoundation/openvdb/master/README.md)) would need our own WASM build. No GPL-2.0-only code is involved.

## 3. Recommended architecture

### Roles

| Role         | What                                                                                              | Exact?                   | Decides                           |
| ------------ | ------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------- |
| **Truth**    | `StockModel`: tri-dexel in the stock frame, swept by toolpaths (Plan) or executed motion (Run)    | Along rays               | Safety verdicts, display, metrics |
| **Claims**   | P1–P3 and their successors: exact 2D regions with floors, from the design and the machining order | Yes (2D)                 | What generators cut               |
| **Enforcer** | Conservative height field (today's T1 semantics: upper bound, pinned through kerfs)               | Conservative             | Links and the travel pass         |
| **Views**    | Pure functions of a truth snapshot and a frame: height field, region stack, occupancy raster      | Conservative by contract | Seeds, rest, metrics              |
| **Oracles**  | Test-only, independent code (O1, O2)                                                              | Independent              | Tests                             |

Rules: a claim never makes a move faster or lower than the truth allows (verified, [§ Claims](#claims-verified-against-the-truth)); a view rounds toward "material present"; the oracles never share the production kernel.

### Truth: tri-dexel in the stock frame

- **Frame:** the stock frame of [run-simulation.md § Frames](../modes/run-simulation.md#frames-and-the-stocks-pose) (origin at the stock box's lower-left-bottom corner). It never rotates with setups, so flips, sides and tilted setups share one model.
- **Rays:** three families on grids of spacing `cell` (from the preset budget, as `simulationCell`). Each ray holds a sorted list of material intervals `[enter, exit]` (float32) in a pooled array with per-ray offsets; most rays hold one or two intervals.
- **Sweep:** every move is swept **in its own setup frame**, where the tool axis is +z and the move is a 3-axis move: the material removed is `{ p : z ≥ env(x, y) }` with `env` the move's lower tool envelope (today's `toolProfile`, `Z_STEP` pieces for sloped shaped moves). A ray in any direction is mapped into that frame and the removed parameter interval is found analytically for level moves (ray vs capsule or cone sections) and by bounded bisection on `env` otherwise. Z rays of a `+z` setup reduce exactly to today's `CutGrid` kernel (byte-equal goal).
- **Removal vs collision:** the cutting length removes; the shank, nut and body ([tool-holder.md § Collision envelope](../modes/tool-holder.md#collision-envelope)) are queried against the truth, never swept into it.
- **Through cuts and freed pieces:** a ray emptied through keeps a `freed` mark per connected piece (later: pieces from connectivity); the enforcer keeps T1's pinning rule.
- **Bookkeeping per ray interval change:** removed volume (`cell² × Δlength / 3` per family, averaged), the last owner (move index, operation), and flags (rapid, spindle off) as Run's findings need.

### Planner views per setup frame

| View                              | Definition                                                                                                                                                                    | Replaces / feeds                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `heightField(frame, mode)`        | Material top along −n per cell of the frame's grid; `upper` (conservative, T1), `sample` (centre, T2)                                                                         | T1 links, travel pass, material check      |
| `regionStack(frame, bands)`       | Per band [z₁, z₂]: the region where no material lies in the band, as 2D regions (contoured, then shrunk by one cell) **united with the exact claims that the truth confirms** | P1 bands, partial cover, P3 rest; AC5 seed |
| `occupancy(frame, z, cell)`       | Raster of material at level z (conservative)                                                                                                                                  | AC5's raster where no claim exists         |
| `materialIn(frame, region, band)` | Volume and bounding region of material left                                                                                                                                   | Rest, rework, leftover metric              |

For axis-aligned frames the Z (or X, Y) family is read directly; a tilted frame resamples (cell-level accuracy). That is why exact claims stay the planning input and views only seed, bound and check.

### Claims verified against the truth

1. Each generator's material assumption becomes an explicit `MaterialClaim` (`cleared` region down to a floor in a frame, with its source: band, partial cover, as-cut removal, rest).
2. After generation and links, `verifyClaims(claims, truthBefore(op))` samples each claim's region on the truth rays along the frame's axis.
3. **Claim deeper than truth** (the claim says cleared where material is): an export error when a move relies on it (a rapid or fast feed into it: DF250's case), else a warning; **truth deeper than claim** by more than the rework margin: air feed, a metric.
4. DF252 (underway) is step 1 of this with the T1 field; the corpus invariant ([SM-2](#4-staged-plan)) runs it on every golden plan.

### Generators and the cache: snapshots at operation boundaries

```text
snapshot(k) = sweep(snapshot(k−1), toolpath(k))            truth after k operations (machining order)
snapKey(k)  = hash(snapKey(k−1), toolpathHash(k), frame(k)) content key, chained
viewKey     = hash(snapKey, frame, view params)
inputHash(op) = hash(today's inputs, [roiHash])             roiHash only for passes that read a view
roiHash     = hash(view content inside the pass's region of interest, quantised to 1 µm)
```

| Choice                             | Effect                                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claims stay the default input      | Offset clearing, profiles, drilling keep today's hashes: no new dependency, goldens byte-equal, generation stays parallelisable per operation.                   |
| Views are **opt-in per pass type** | Adaptive rest (AC5), rework and cross-setup targets read a view; only they become sequential behind the operations before them.                                  |
| **Early cutoff** by `roiHash`      | An upstream edit that changes no material inside the pass's region keeps the cache hit (the build-system trick: key on the value read, not on what produced it). |
| Snapshots cached like toolpaths    | In-memory LRU beside the toolpath cache, keyed by `snapKey`, evicted by size; a miss re-sweeps from the nearest cached snapshot.                                 |
| Verification is never in a key     | Claims are checked after generation; a failed check is a finding, not a regeneration.                                                                            |

### Where it runs

| Instance               | Host                                                             | Input                                | Output to windows                     |
| ---------------------- | ---------------------------------------------------------------- | ------------------------------------ | ------------------------------------- |
| Plan truth             | Compute worker, `toolpath` lane (a `stock.simulate` step per op) | Toolpaths in machining order, setups | Display mesh or tiles (transferables) |
| Run truth              | Machine host, beside the emulator (today's `ColumnMap` place)    | Executed motion (the motion tap)     | Dirty tiles (today's `simStock`)      |
| Views and verification | Where the truth lives; plain results cross the boundary          | Snapshot + frame                     | Regions, height fields, findings      |
| Renderer               | Draws only; today's C5 in-window simulation moves to the worker  | –                                    | –                                     |

### API sketch (headless, `src/core/stock/`)

```ts
/** A rigid frame in the stock frame: n is the tool axis (+z of the setup). */
export interface SetupFrame {
  readonly origin: Vec3
  readonly u: Vec3
  readonly v: Vec3
  readonly n: Vec3
}

export type SnapshotKey = string & { readonly __brand: 'SnapshotKey' }

/** Read side: everything planners, checks and the display may ask. */
export interface StockQuery {
  readonly key: SnapshotKey
  readonly cell: number
  /** Material intervals along a ray (any direction; axis rays exact, others resampled). */
  materialAlong(origin: Vec3, dir: Vec3): readonly (readonly [number, number])[]
  heightField(frame: SetupFrame, opts: { cell: number; mode: 'upper' | 'sample' }): HeightField
  regionStack(frame: SetupFrame, bands: readonly Band[], port: Region2dPort): RegionStack
  occupancy(frame: SetupFrame, z: number, cell: number): Raster
  volume(bounds?: Box3): number
  /** Clearance from a tool envelope (shank, nut, body) at a pose to the material. */
  clearance(frame: SetupFrame, tip: Vec3, envelope: readonly EnvelopeSegment[]): number
}

/** Write side: only the simulation steps hold one. */
export interface StockModel extends StockQuery {
  sweep(move: Move, tool: ToolProfile, frame: SetupFrame): SweepResult
  snapshot(): StockSnapshot // immutable, transferable buffers
}

export interface MaterialClaim {
  readonly frame: SetupFrame
  readonly region: Region
  readonly floor: number
  readonly source: 'band' | 'partialCover' | 'asCut' | 'rest'
  readonly operationId: string
}

export function verifyClaims(
  claims: readonly MaterialClaim[],
  truth: StockQuery,
  tol: number,
): readonly ClaimFinding[]
```

Contracts live in code once accepted ([documentation.md](../conventions/documentation.md) rule 3); errors as `AppResult` ([error-handling](../conventions/error-handling/README.md)).

### Mapping today's models

| Model           | Fate                                                                                                                                   | Slice       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| D cut marks     | Stay records; the truth stamps as-cut removals (as C5 does) until an executed-program hash lets it sweep what really ran               | SM-1, later |
| P1 bands, cover | Stay claims; become the `band` and `partialCover` sources; later a special case of the region stack                                    | SM-1, SM-7  |
| P2 as-cut       | Stays a claim (`asCut`); verified, no longer skipped by the material check                                                             | SM-1        |
| P3 rest         | Stays for offset clearing; adaptive and rework read `materialIn` instead                                                               | SM-8        |
| T1 StockHeights | Becomes `heightField(frame, 'upper')` of the truth (same conservative rule, same pinning); constants and rules of safe-links unchanged | SM-6        |
| T2 CutGrid      | Becomes the Z family's kernel (multi-interval); deviation and C5 read the truth                                                        | SM-5        |
| ColumnMap       | Becomes a `StockModel` with only Z rays enabled, then tri-dexel (SMQ2 (b))                                                             | SM-5, SM-6  |
| T3 Field        | Stays generator-private (D/100 is finer than any truth); seeded from `regionStack` and `occupancy`                                     | SM-8        |
| O1, O2 oracles  | Stay independent; the four O1 copies become one helper                                                                                 | SM-2        |

## 4. Staged plan

Each slice ends with `npm run check`, its docs updated and the current plan's rows; goldens byte-equal unless the slice says otherwise.

| Slice | What                                                                                                                                                                                         | Oracle / tests                                                                                               | Risk                                                       | Done when                                                                              |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| SM-1  | **DF252 (underway):** recut claims checked: the material field seeded with as-cut removals (cells wholly inside lowered to floor + margin); recut operations no longer skipped               | DF250's case caught by production, not only by the test oracle                                               | Low; may surface new findings on fixtures                  | Material check and links check recut operations; DF250 regression red without the fix  |
| SM-2  | **Stock oracle and invariants:** one oracle helper (replaces 4 copies); corpus invariants: claim never deeper than simulation, T1 ≥ simulation everywhere, air-feed share per recut reported | Every golden and fixture plan                                                                                | Low; may expose old bugs (good)                            | Invariants green on the corpus; air-feed numbers in the test report                    |
| SM-3  | **Dedupe primitives:** one tool profile (`toolProfile`), one moves-bounds (`movesBounds`) for every raster and box                                                                           | Existing tests; profile property test across tool types                                                      | Low                                                        | One definition each; grep finds no copies                                              |
| SM-4  | **Architecture doc and read interface:** `docs/architecture/stock-model.md` (this proposal's accepted part); `StockQuery` over today's `CutGrid` and `ColumnMap`, no behaviour change        | Interface conformance tests on both                                                                          | Low                                                        | Doc accepted; Plan display and Run read through `StockQuery`                           |
| SM-5  | **Multi-interval Z-dexel kernel** (CutGrid → Z family); snapshots with `snapKey`; C5 display moves to the worker                                                                             | Byte-equal cut maps on `±z`; snapshot determinism (same key, same bytes)                                     | Medium: kernel rewrite under the deviation and Run goldens | Deviation, C5 and Run simulation unchanged on the corpus; budgets met                  |
| SM-6  | **Tri-dexel:** X and Y families; side setups cut one stock; display mesh from three families; T1 as a view                                                                                   | Side-pocket and undercut fixtures vs a Manifold boolean of design removal solids (independent)               | Medium: sweep of side rays, meshing                        | Side setups simulated in Plan and Run (SMQ2 (b)); sweep ≤ 3× Z alone                   |
| SM-7  | **Region-stack view** (Q195 (3)): bands from truth contours ∪ confirmed claims; bands and partial cover read it behind a flag                                                                | Region stack vs P1 on the corpus (equal where both exist)                                                    | Medium: sliver handling at band edges                      | Flagged path byte-equal on goldens; air-feed metric drops on DF246/DF249 cases         |
| SM-8  | **Adaptive seeding (AC5):** adaptive rest and rework read `regionStack`/`occupancy`; early-cutoff `roiHash` in the input hash                                                                | Engagement oracle on rest after a larger tool; cache-hit test for an edit outside the ROI                    | Medium: sequential generation for adaptive passes          | AC5's rest cut with engagement ≤ limit; an unrelated upstream edit keeps the cache hit |
| SM-9  | **Holder and shank vs stock:** `clearance` with the [tool-holder](../modes/tool-holder.md#holder-against-the-stock) envelope; the nut may dip into a wide pocket                             | Fixtures: nut over a wall, nut in a wide cavity; Run findings                                                | Low–medium                                                 | Plan and Run report holder hits from the truth; the plane rule becomes the fallback    |
| SM-10 | **Setup frames and 3+2:** `SetupFrame` any rigid frame; user planes as face targets (geometry.md's non-axis rotations); tilted setup generation in its frame; arbitrary-direction ray sweep  | A tilted pocket vs the Manifold design solid; verification on the virtual machine with a tilted fixture pose | High: new design capability, sliver-prone booleans         | A 3+2 pocket planned, verified and drawn; no axis assumption left in `src/core/stock`  |
| SM-11 | **Optimisation metrics in Plan:** air feed, engagement, leftover, smoothness per operation ([§ 5](#5-optimisation-engine-vision))                                                            | Metric unit tests; screenshots                                                                               | Low                                                        | Metrics shown per operation and plan; agents read them via `plan_get`                  |
| SM-12 | **Continuous 4th axis** (much later): rotary moves swept as piecewise 3+2 within a chord tolerance                                                                                           | Cylinder wrap fixtures                                                                                       | High                                                       | After a rotary axis exists in the machine model                                        |

### Progress

| Slice | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SM-1  | Done 2026-12-07 ([hardening.md](../plans/hardening.md) DF252)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| SM-2  | Done 2026-12-07 ([hardening.md](../plans/hardening.md) P20; [testing.md § Stock oracle](../conventions/testing.md#stock-oracle)); the air-feed share is printed, not yet a metric                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| SM-3  | Done 2026-12-07: one tool profile (`src/core/toolpath/tool-profile.ts`), one arc-bounds rule (`src/core/toolpath/span.ts`) for every box and raster ([stock-model.md § Primitives](stock-model.md#primitives)); goldens byte-equal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| SM-4  | Done 2026-12-07: [stock-model.md](stock-model.md); `StockQuery` (`src/core/stock/`) over the cut maps and the column map; Plan's in-process display and "As cut so far" read through it ([§ The read interface](stock-model.md#the-read-interface-stockquery)); output unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SM-5  | Done 2026-12-07: the multi-interval Z-dexel kernel (`src/core/stock/z-dexel.ts`), one grid for ±z, snapshots under chained keys with an in-memory cache, the in-process display and "As cut so far" swept in the compute worker ([stock-model.md § The Z-dexel kernel](stock-model.md#the-z-dexel-kernel-sm-5)); ±z maps byte-equal on the corpus, budgets met ([§ Budgets](stock-model.md#budgets-measured)). Deviation keeps its cut maps (its reference grids, [§ Byte-equality](stock-model.md#byte-equality))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| SM-6  | Done 2026-12-07: the tri-dexel (`src/core/stock/tri-dexel.ts`, `side-family.ts`, `cross-sweep.ts`): X and Y families, side setups swept into all three, chosen when a plan has a side setup (±z plans keep SM-5 byte for byte); the in-process display from three families (per-family surfaces); "As cut so far" and Plan simulation's start stock get the side cuts through the ±z fields; the `upper` view (T1's semantics) built and tested, not yet wired into T1; a Manifold oracle ([stock-model.md § The tri-dexel](stock-model.md#the-tri-dexel-sm-6)). **Not met:** the sweep is 4–5× the Z family after SM-6b (15–24× before), not ≤ 3× ([§ Budgets](stock-model.md#budgets-measured)); Run's and Plan's live simulations still refuse side setups (column-map tiles)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SM-6b | Done 2026-12-07: the cuts across the rays batched (`CrossBatch` in `cross-sweep.ts`): a span per line of rays over the heights where the section is the same, columns gathered per line and subtracted once per ray and sweep, one pass over each move's box for both families' tops; float32 cuts that commute (`IntervalPool.subtract`), so the material is bit for bit SM-6's. 17.6× → 4.1× (±z), 22.7× → 4.8× (a side face). **Not met:** ≤ 3×; the profile and what WASM would buy: [§ Budgets](stock-model.md#budgets-measured)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| SM-7  | Done 2026-12-07: the region stack ([stock-model.md § The region stack](stock-model.md#the-region-stack-sm-7)): P1's clearings as layers (`src/core/geometry/region-stack.ts`), the view `stackRegion`, the truth's contours and verdict on the claims (`src/core/stock/region-stack.ts`); the bands' top and partial cover read it behind a code-level flag (`regionStackFlag`, off). Truth layers only at the cut's own band depths, `Z_STEP` along the axis, one cell across, a run's cut less the rework margin (the sliver rule). Equal to P1 on the corpus with the truth of what ran (12 of 12 bands, no claim refuted); the whole suite byte-equal with the flag on. The air-feed metric (`src/core/stock/air-feed.ts`, the proposal's 0.01 mm³/mm). **Not met:** the air feed does not drop on the DF246/DF249 cases: what is left there is the rework margin the user asked for and the walls pass over walls already cut, not a band decision ([§ The air-feed metric](stock-model.md#the-air-feed-metric)). The app holds no truth while it builds inputs (STQ2 (a)), so the stack there is the claims; SM-8's sequential passes bring the truth                                                                                                                                                               |
| SM-8  | Done 2026-12-07: adaptive seeding ([stock-model.md § Adaptive seeding](stock-model.md#adaptive-seeding-sm-8)): an adaptive rest or rework pass (`clearing: 'adaptive'` with a rest) reads the region stack of the truth before it (the plan's earlier toolpaths and what ran, swept in `toolpath.seed`) and its field starts from it (`src/core/stock/adaptive-seed.ts`, `Field.seed`); only these passes wait for the operations before them; the seeded request's hash is the early cutoff (an edit outside the region of interest keeps the toolpath). Code-level flag `truthSeedFlag`, off from SM-8b, **on** since 2026-12-07 after DF261's air-cut trimming (off, byte for byte as before; `DFYOM_TRUTH_SEED=0` for a test run). SM-8b: a stalled seeded level falls back (`stalled`), and the adaptive probe's inset is at most 1/20 of the step (a Ø 3 read 4° over the limit). The Ø 3 rest after a Ø 8: passes p99 46°, max 48° (limit 45.6°; the offset rest 97°), air feed 341 of 1,132 mm against 1,115 of 1,648 mm. **Not met on the corpus:** DF246/DF249/DF250 have no pass that reads the truth (material added within the allowance, or deepened only) and C4's enlarged pocket falls back at its loop corners (AC5's peeling): their air feed is unchanged. `occupancy` not built (the stack sufficed) |
| SM-9  | Done 2026-12-07: holder and shank vs stock ([stock-model.md § Holder and shank vs stock](stock-model.md#holder-and-shank-vs-stock-sm-9)): `clearance` (`src/core/stock/clearance.ts`) as a free function over `heightField`; the nut, body and a wider shank checked against the face's truth move by move (`src/core/plan/holder-stock.ts`); with a holder `reach` waits as a warning and `holderStock` decides in Plan and the export; Run's `holder` finding. The plane rule stays without a holder and for the read-out. Fixtures: nut in a wide cavity (clear, oracle), nut over a wall (error, export refused)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## 5. Optimisation engine vision

A verified truth turns optimisation from guesses on claims into measured improvement: every optimiser proposes, the truth scores and verifies.

| Capability             | Enabled by                             | What it does                                                                                                                                                                                          |
| ---------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engagement-aware feeds | Removed volume and engagement per move | Feed per move from engagement (chip thinning), as [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule) does inside one pass, for every pass |
| Air-cut trimming       | Per-move removed volume                | Fed moves that remove nothing beyond a tolerance become faster feed or links (verified again)                                                                                                         |
| Rest and rework        | `materialIn`, region stack             | A smaller tool cuts only what is left; an edited operation cuts only the difference, from truth not from claims                                                                                       |
| Smarter links          | Region at z, height field              | Stay-down over cleared area, lowest safe link, fewer retracts                                                                                                                                         |
| Ordering               | Snapshots                              | Order operations and regions to minimise tool changes and travel, scored on the truth                                                                                                                 |
| Cross-setup sharing    | Truth across setups                    | Clear another setup's material where this tool axis reaches it ([plan workbench](../plans/proposal-plan-workbench.md#later-cross-setup-targets))                                                      |
| "Beauty"               | Metrics below                          | Smooth, continuous, constant-load paths with minimal air: a score the user sees and the optimiser maximises                                                                                           |

### Metrics to show the user

| Metric         | Definition                                                                 | Good                    |
| -------------- | -------------------------------------------------------------------------- | ----------------------- |
| Air feed       | Time and share of fed moves removing < 0.01 mm³/mm                         | Low                     |
| Engagement     | Mean, p95 and max engagement angle per pass vs its limit                   | Flat, under the limit   |
| Load constancy | Coefficient of variation of the removal rate on cutting moves              | Low                     |
| Smoothness     | Direction changes > 30° per metre; share of arcs (G2/G3) vs short segments | Few sharp turns; arcs   |
| Continuity     | Retracts and rapids per operation; stay-down share                         | Few retracts            |
| Leftover       | Volume of truth minus design part, by cause (rest, allowance, unreachable) | Only intended allowance |
| Cycle time     | Planner time estimate (A7), split cut / air / rapid / tool change          | Lower                   |

Show per operation in Plan (a compact row, details under (i)) and in `plan_get` for agents; colour the toolpath by engagement or air on request.

## 6. Questions for the user

1. **STQ1 – The truth representation.** (a) **Tri-dexel in the stock frame, grown from today's Z column map.** (b) A Z-dexel per setup frame (cheap, but no single stock across sides and tilts). (c) Manifold mesh booleans per move. _Recommendation: (a):_ the industry's verification model, reuses the exact kernel, covers sides, flips and 3+2. **Decided (a)** by the user, 2026-12-07.
2. **STQ2 – Do generators read the truth?** (a) **Exact claims stay the default; truth-derived views are opt-in per pass type (adaptive rest, rework, cross-setup) with content-keyed snapshots and early cutoff.** (b) Every generator reads the truth (simpler model, sequential generation, slower plans). (c) Never (truth only verifies). _Recommendation: (a)._ **Decided (a)** by the user, 2026-12-07.
3. **STQ3 – When a claim and the truth disagree.** (a) **The truth wins for safety: a claim deeper than the truth that a rapid or fast move relies on is an export error, otherwise a warning; air feed is a metric.** (b) Warnings only. _Recommendation: (a)_, as DF224's material check refuses an export. **Decided (a)** by the user, 2026-12-07.
4. **STQ4 – What "3+2" means first.** (a) **A tilted setup on the 3-axis machine (angle plate, sine vise, wedge): user planes as face targets and setups at any angle, no new machine axis.** (b) A rotary A axis used for indexing. _Recommendation: (a)_ first: it needs only the frame work (SM-10); (b) adds the machine model and post. **Decided (a)** by the user, 2026-12-07.
5. **STQ5 – Default resolution.** (a) **The cell from the preset budget, as Run's simulation (Balanced 0.25 mm), exact along rays.** (b) Adaptive ray density near cut regions (finer, more code). _Recommendation: (a)_ now, (b) when a metric needs it. **Decided (a)** by the user, 2026-12-07.

## Open questions (internal)

- Meshing three families for display: per-family surfaces vs a contouring pass (Benouamer & Michelucci). SM-6 took per-family surfaces (cell squares at interval ends, merged along rows; not closed); a contouring pass only if the look or the frame time needs it.
- Freed pieces (slugs, offcuts) as connected components of the truth: worth it before the enclosure's next through-cut job?
- A WASM kernel: only if SM-6 misses the 3× budget. It did (15–24×); batching the cross cuts (SM-6b) brought it to 4–5×, the rest is the own face's cut and one pass over each move's cells ([§ Budgets](stock-model.md#budgets-measured)). WASM would buy constant factors only: open, for the user to weigh against 4–5× on side-setup plans.
