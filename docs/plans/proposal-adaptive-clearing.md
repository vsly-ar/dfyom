# Proposal: adaptive clearing (constant engagement, chip-load-driven roughing)

Status: draft (proposed 2026-12-07 from the user's request after a real aluminium cut, Telegram 2026-12-07; slices **AC**, questions **ACQ**; awaits the user's answers to [ACQ1–ACQ4 and ACQ10](#questions-for-the-user); nothing is built before they are answered and AC0 is reviewed) · Research: [2026-12-07-adaptive-clearing.md](../research/2026-12-07-adaptive-clearing.md) · Base: [proposal-plan-workbench.md § Pass model](proposal-plan-workbench.md#pass-model-core-headless) (passes, sharing, [levels](proposal-plan-workbench.md#levels), [simulation](proposal-plan-workbench.md#simulation-in-plan)), [feeds-speeds.md](../architecture/feeds-speeds.md) ([F3 chip thinning](../architecture/feeds-speeds.md#formulas), [engagement per strategy](../architecture/feeds-speeds.md#engagement-per-strategy), [rigidity presets](../architecture/feeds-speeds.md#machine-rigidity-presets), [hobby metal cutting](../architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131)), [plan-v0.3.md § Pocket](../modes/plan-v0.3.md#pocket-offset-clearing-of-a-region) (T-A, T-G, T-I), [spike S4](../research/s4-offset-clearing.md), [roughing.md](../modes/roughing.md), [safe-links.md](../modes/safe-links.md), [ADR 0019](../decisions/0019-2d-geometry-library.md) (2D library) · Terms: [glossary.md](../glossary.md) · Last updated: 2026-12-07

**Proposal, not a plan of record.** It adds **adaptive clearing** as a second clearing strategy beside offset clearing, for the `clear` and `rough` passes of the [pass model](proposal-plan-workbench.md#pass-types). Everything else (walls, floor, chamfer, the feeds levels, presets, simulation) stays as built and is reused.

## The user's request

After a real cut in aluminium (Telegram 2026-12-07) the user reported three things:

1. Roughing **pauses to lift and re-enter** between layers.
2. Wall finishing "rushes into corners too fast … the corners have much more material to engage".
3. Then: "I guess in general this should be "fixed" by a cleaning strategy based on the chip load instead of the feed rate. If I remember correctly, it's called adaptive".

The user is right about the name and the idea: Autodesk's **Adaptive Clearing** (from HSMWorks), Mastercam's Dynamic Motion, SolidCAM's iMachining and FreeCAD's **Adaptive** all keep the tool's radial engagement at or under a set limit along the whole path, so the feed can be set from the chip load at that engagement instead of from the worst case ([research § 1–3](../research/2026-12-07-adaptive-clearing.md#1-commercial-cam)).

## Why today's clearing does this

| Symptom                 | Cause in DFYOM today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Many layers, lifts      | Offset clearing ([plan-v0.3.md](../modes/plan-v0.3.md#pocket-offset-clearing-of-a-region)) cuts each level's first ring (and the helix bore) as a **full-width slot** and its rings round inside corners at more than the stepover. The calculator therefore rates a pocket as a slot ([engagement per strategy](../architecture/feeds-speeds.md#engagement-per-strategy)): in 6061 on the user's 3020 that is a stepdown of 0.08 D, 0.51 mm (DF131), so a 7 mm pocket needs 14 levels. Between levels and between sibling leaves the tool retracts (T-I; one per extra leaf, [S4](../research/s4-offset-clearing.md#results)). |
| Corners overload        | At an inside corner the engagement of an offset ring rises well above its straight-line value (the ring wraps the corner; S4 measured coverage, not engagement: [S4 § What remains](../research/s4-offset-clearing.md#what-remains)). The walls pass at a radial allowance has the same spike in a concave corner, at the DF74 finishing feed, which is ×2–3 the roughing feed by design ([DF74](../architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74)).                                                                                                                                                          |
| No chip-thinning credit | Because engagement is not bounded, F3 (radial chip thinning) is denied to pockets ([the Adaptive/HSM note](../architecture/feeds-speeds.md#formulas)): the feed is the slot feed everywhere, though most of the path cuts at the stepover.                                                                                                                                                                                                                                                                                                                                                                                      |

## Goals and non-goals

**Goals**

1. **Bounded engagement:** on every cutting move of an adaptive pass the radial engagement angle stays at or under the pass's limit (the **optimal load**), measured on the generated path against an independent material model (the [test](#testing) that makes this a fact, not a claim).
2. **Feed from chip load:** with engagement bounded, the calculator grants radial chip thinning at that engagement and fits a **deep stepdown** (up to the flute length) to the same force the machine already takes in a slot; a hobby frame sees a steady, lower peak load.
3. **No lifts inside a level or between levels** where the tool can stay in cleared area (**stay-down linking**); retract only where a link would cross material.
4. **Fits the pass model:** a strategy choice on the `clear` and `rough` passes; walls, floor and chamfer follow unchanged; rest material and shared roughing work as for offset clearing.
5. **Within the app's budgets:** generation in the toolpath worker with progress and cancel, deterministic output (goldens), G2/G3 where the path is circular.

**Non-goals:** 3D adaptive over a model surface (no 3D carving in DFYOM), trochoidal slotting as a separate operation (it falls out of adaptive in a narrow region), feed optimisation by a cutting-force model (a deflection model is out of scope, as in the [workbench](proposal-plan-workbench.md#goals-and-non-goals)), adaptive facing (facing is open-sided; its stepover is its engagement already), porting FreeCAD's C++ ([ACQ5](#open-questions-decided-on-the-recommendation)).

## Short-term fixes built in parallel, and how adaptive relates

Two fixes are being built now, beside this proposal, for the user's next cut. Adaptive does not replace them:

| Fix (in parallel)                               | What it does                                                                                                                        | After adaptive                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stay-down between layers in offset clearing** | The next level is entered from the cleared area (ramp or helix inside what the level above cleared) instead of retract–rapid–plunge | **Kept** for offset clearing (still the default in wood and for shallow pockets). Adaptive's own [stay-down linking](#linking-stay-down) generalises it to every link within a level, and reuses its "inside cleared area" test.                                                                                   |
| **Corner feed reduction in the walls pass**     | Lowers the walls feed where a concave corner raises the engagement at the radial allowance                                          | **Kept and still needed:** adaptive leaves a uniform allowance only where its tool reaches; at a concave corner whose radius is near the tool radius the walls engagement still rises. Adaptive's [corner clean-up](#corners-walls-and-rest-material) makes the spike smaller, the walls fix handles what remains. |

The engagement measurement built for adaptive ([AC0](#slices)) is the same one that can later rate the walls pass's corners exactly, replacing the walls fix's geometric estimate (ACQ9).

## Fit in the pass model

| Pass                                | Today                                     | With this proposal                                                                                                                                                                                             |
| ----------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clear` (the target's own clearing) | offset clearing (pockets), slot (profile) | **`clearing: 'offset' \| 'adaptive'`**; adaptive for pockets (closed and open) in AC1–AC5, the clearing band of a roughing profile later (AC7)                                                                 |
| `rough` (roughing, its own tool)    | offset clearing at stock to leave         | Same key; adaptive is the natural roughing strategy (big tool, deep stepdown, stock to leave for the walls pass)                                                                                               |
| `walls`, `floor`                    | finish after `clear`/`rough`              | Unchanged; they see a uniform radial allowance and a flat floor at the axial stock to leave                                                                                                                    |
| Shared `rough`/`clear`              | union region, pass-wide strategy          | `clearing` and the adaptive params are **pass-wide** (they define the one clearing, [sharing rules](proposal-plan-workbench.md#sharing-rules)); stepdown, stock to leave and entry stay overridable per target |
| Facing, drilling, chamfer, engrave  | –                                         | Unchanged                                                                                                                                                                                                      |

- **Registry:** a `clearing` key on the `clear` and `rough` pass params (`src/core/plan/passes/fields.ts`, `registry.ts`); `generate` dispatches to `regionPocket` (offset) or the new `regionAdaptive` (`src/core/toolpath/region-adaptive.ts`). `engagement(ctx, params)` returns the adaptive engagement for feeds (below).
- **Defaults:** offset stays the default until AC5 and the user's test cut ([ACQ2](#questions-for-the-user)). The default for new `rough` passes in metals then becomes adaptive.
- **Data:** a new optional key with a default; no `schemaVersion` bump, no migration ([CLAUDE.md](../../CLAUDE.md)).
- **Order:** an adaptive `rough` pass runs where a `rough` pass runs today ([order rules](proposal-plan-workbench.md#order)).

## Parameters

Names follow Fusion's 2D Adaptive and FreeCAD's Adaptive where they agree ([research § 1–2](../research/2026-12-07-adaptive-clearing.md#1-commercial-cam)). Sections as in the [Passes tab](proposal-plan-workbench.md#the-dock-in-plan): **Basics** · **Entry** · **Depths** · **Linking**, each with one _More_.

| Param (key)                                   | Section        | Meaning                                                                                                                                                            | Default                                                                                |
| --------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Strategy (`clearing`)                         | Basics         | `offset` or `adaptive`                                                                                                                                             | `offset` (ACQ2)                                                                        |
| Optimal load (`optimalLoad`)                  | Basics         | The radial engagement limit as a width of cut a_e (mm; shown with its % of D and its engagement angle φ = acos(1 − 2·a_e/D))                                       | [per rigidity and material](#defaults-per-rigidity-class-and-material)                 |
| Stepdown (`stepdown`)                         | Basics/Depths  | a_p per level, up to the flute length                                                                                                                              | the [deep-stepdown rule](#stepdown-and-feed-the-equal-force-rule), from the calculator |
| Stock to leave (`stockRadial`, `stockAxial`)  | Basics         | as today's `rough` pass                                                                                                                                            | the target's finishing allowance (as today)                                            |
| Direction (`direction`)                       | Basics _More_  | climb or conventional; adaptive is one-directional by construction                                                                                                 | climb                                                                                  |
| Entry (`entry`, `helixDiameter`, `rampAngle`) | Entry          | from outside where the region is open, else helix, else ramp; never plunge in metal                                                                                | today's helix rules (DF220 A5 diameter, DF166 metal helix pitch, F13 inside-arc feed)  |
| Minimum cutting radius (`minCuttingRadius`)   | Basics _More_  | smallest tool-centre path radius inside the clearing (corners of the path); larger = smoother and faster on a light machine, more rest in corners for the clean-up | 0.1 D (ACQ6)                                                                           |
| Stay down (`stayDown`)                        | Linking        | `on`: links run inside cleared area at the lift height; `off`: retract after every pass (diagnosis only)                                                           | on                                                                                     |
| Lift (`linkLift`)                             | Linking _More_ | height above the level's floor at which stay-down links run (avoids rubbing the floor)                                                                             | 0.2 mm (ACQ8)                                                                          |
| Smoothing tolerance (`smoothing`)             | Linking _More_ | path fitting tolerance: polyline steps fitted to lines and arcs within it (G2/G3), fewer and longer blocks for GRBL's planner                                      | 0.01 mm (the chord tolerance)                                                          |
| Feed optimisation (`feedByEngagement`)        | Feeds tab      | raise the feed where the actual engagement is below the optimal load (chip thinning at the actual engagement), never above the machine's limit                     | on from AC3                                                                            |

Not offered (and why): Fusion's _both ways_ (conventional half of the path, poor on light machines), _flat area detection_, _fine stepdown_ and _machine shallow areas_ (3D only), _order by depth/area_ (the [order](#levels-and-order) is fixed: region first), _use slot clearing_ (a slot first, then spirals out: a full-width slot is what adaptive avoids on a light machine).

### Defaults per rigidity class and material

The optimal load is a share of D per [rigidity preset](../architecture/feeds-speeds.md#machine-rigidity-presets), lower in metals than in router materials. Fusion's help gives 10–40 % D "depending on the material type, tool size and rigidity"; hobby routers in aluminium run ≈ 10–20 % D; FreeCAD's default step over is 20 % ([research § 1, 2, 6](../research/2026-12-07-adaptive-clearing.md#6-hobby-machine-guidance)). The table takes the low end for light frames, to be confirmed by the user's test cut ([ACQ1](#questions-for-the-user)):

| Rigidity preset | Optimal load, metals (× D) | Optimal load, wood · sheet · plastic (× D) |
| --------------- | -------------------------- | ------------------------------------------ |
| `extrusion`     | 0.08                       | 0.15                                       |
| `hobby`         | 0.10                       | 0.20                                       |
| `prosumer`      | 0.12                       | 0.25                                       |
| `fixedGantry`   | 0.12                       | 0.25                                       |
| `benchMill`     | 0.15                       | 0.30                                       |
| `rigidMill`     | 0.20                       | 0.35                                       |

Two caps apply after the table: the optimal load is raised until the thinned feed fits the machine (`vf_slot · RCTF(a_e) ≤ min($110, $111)`; a lower load would only clamp the feed and thin the chip, the [DF56](../architecture/feeds-speeds.md#feed-clamp-and-chip-load-hardening-df56) case), and it never goes under 0.03 D (F3's ×3 cap, [formulas](../architecture/feeds-speeds.md#formulas)).

### Stepdown and feed: the equal-force rule

The calculator already knows the slot the machine takes (stepdown `ap_slot`, chip `fz`, [DF131](../architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131), [levels](proposal-plan-workbench.md#levels)). Adaptive keeps the **same mean cutting force** and the **same peak chip**:

- Mean cutting force ∝ a_e · a_p · fz_prog (Q at a fixed speed). With k = a_e/D < 0.5 and `fz_prog = fz / (2√(k(1 − k)))` (F3), equal force with the slot (a_e = D, fz_prog = fz) gives

  `ap_adaptive = 2 · ap_slot · √((1 − k) / k)` (k = 0.1: 6 ×; 0.15: 4.8 ×; 0.2: 4 ×)

  then capped at the flute length less 0.5 mm, the level's a_p factor and `rigidMill`'s a_p as today, and fitted to the power limit (F7, 80 % in metals).

- Feed `vf = n · z · fz_prog` at the optimal load (F2, F3): the peak chip thickness equals the slot's chip load, so never into rubbing and never above the tool maker's range.
- **The user's case** (Ø6.33 3-flute carbide, 6061, the 3020 at `fixedGantry`, 800 W; [DF131 table](../architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131)):

| Strategy                    | a_e (× D)   | φ     | a_p mm (× D) | Feed mm/min | Q mm³/min | Levels in 7 mm |
| --------------------------- | ----------- | ----- | ------------ | ----------- | --------- | -------------- |
| Offset, rated as a slot     | 1 (slot)    | 180°  | 0.51 (0.08)  | 1402        | 4493      | 14             |
| Adaptive, optimal load 0.12 | 0.76 (0.12) | 40.5° | 2.76 (0.44)  | 2158        | 4527      | 3              |
| Adaptive, optimal load 0.10 | 0.63 (0.10) | 36.9° | 3.06 (0.48)  | 2337        | 4527      | 3              |

Same removal rate and power by construction. The depth, 0.44–0.48 D, sits inside the hobby range for aluminium (≈ 0.3–1.3 D at 10–20 % D, [research § 6](../research/2026-12-07-adaptive-clearing.md#6-hobby-machine-guidance)). The gain is a steady load (no slot and no corner spikes), 3 levels instead of 14 (fewer entries and links), a thicker average chip on a router (less rubbing and heat) and the heat spread along 3 mm of flute instead of 0.5 mm. Faster removal is then the level's job: `slightly aggressive` raises a_p and the chip within the [level rules](proposal-plan-workbench.md#levels).

- **Wood and plastics** (router rows, `apSlot` 1 D): the rule reaches the flute length at any optimal load in the table, so adaptive in wood is full flute length at 0.15–0.35 D, the common hobby practice ([research § 6](../research/2026-12-07-adaptive-clearing.md#6-hobby-machine-guidance)).

### Interaction with the feeds levels (PW11)

The [levels](proposal-plan-workbench.md#levels) apply unchanged, read for adaptive as: the level's a_e factor scales the **optimal load**, its a_p factor the **stepdown** (after the equal-force rule), `slightly aggressive` moves the chip position as today. The rules hold: conservative is shallower and narrower first; a narrower load raises the thinned feed, never lowers the chip (the rubbing guard stays); never beyond the machine (feed cap) or the tool maker. `Engagement` for an adaptive pass is `{ ae: optimalLoad, ap: stepdown, bounded: true }`; `bounded` is what grants F3 (today pockets get none). `why` gains "Adaptive · a_e 0.10 D · chip thinning ×1.67" and "Equal force · a_p 3.06 mm (6 × slot)".

**Feed optimisation (AC3):** the generator records each cutting move's engagement angle; where it is below the limit (air, cleared corners, the end of a pass) the move's feed is raised to keep the chip (F3 at the actual engagement), at most ×1.5 the base feed and the machine's limit; GRBL takes an `F` word per block. Where the limit cannot be held (the helix bore, a ramp), the entry rules' own feeds apply. Fusion's Feed Optimization works the other way round (it reduces the feed at inner corners and sharp turns); with engagement bounded and measured per move, DFYOM can set each move's feed from its chip instead.

## Algorithm

### Choice

| Option                                                                                                                                                                                                                                   | For                                                                                                                                                                                              | Against                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. Engagement tracking over a cleared-area model** (FreeCAD's Adaptive, HSM-style): step the tool along the boundary of the cleared area, choosing each step's direction so the new material in the tool disc matches the optimal load | General regions with islands and necks; engagement is the controlled quantity; proven open-source reference ([research § 2](../research/2026-12-07-adaptive-clearing.md#2-freecad-cam-adaptive)) | Many small area evaluations per step; the cleared area grows complex                                                                                                                                   |
| B. Medial-axis trochoidal paths (Elber et al., MATHSM)                                                                                                                                                                                   | Smooth, analytic                                                                                                                                                                                 | Medial axis of general regions with arcs is fragile; engagement is constant only along the axis, not where branches meet ([research § 4](../research/2026-12-07-adaptive-clearing.md#4-academic-work)) |
| C. Offset clearing with engagement-limited corners (corner loops, trochoidal first ring)                                                                                                                                                 | Small change to `region-pocket.ts`                                                                                                                                                               | Bounds corners only; the first ring still slots; no deep stepdown                                                                                                                                      |

**Recommended: A**, with C's ideas (corner peeling) inside A's clean-up. B is not pursued.

### Cleared-area model and the polygon library

DFYOM's 2D library is **CavalierContours 0.9.0** (Rust, MIT/Apache-2.0) built as WASM behind the 2D port (`Region2dPort`: offset, union, difference, intersect, exact arcs; [ADR 0019](../decisions/0019-2d-geometry-library.md), [shapes.md § 2D port](../architecture/shapes.md#2d-port)). **Clipper2 is not a dependency**: ADR 0019 measured `clipper2-ts` and rejected it as the main library (polygons only, 10–4000 × slower on repeated offsets). FreeCAD's Adaptive uses Clipper (polygons, integer coordinates) for its cleared area.

Adaptive needs two kinds of geometry:

1. **Boundaries** (few, exact): the tool-centre region `offset(region, R + stockRadial)`, islands, the open sides, the final boundary loop. **From the 2D port**, as offset clearing does.
2. **Engagement** (hundreds of thousands of evaluations per pass): "how much of the tool disc's leading half lies on uncut material at this position". Two candidates, decided by the AC0 spike ([ACQ11](#open-questions-decided-on-the-recommendation)):
   - **Raster (recommended):** a bitmap of the level's cleared area at a fine cell (D/100, at least 0.01 mm, ≤ 16 M cells; coarser cells widen a guard band on the limit), seeded from the in-process stock and earlier passes. Engagement = the angular extent of uncut cells on the tool's leading circle, sampled at 1° (error ≤ cell/R rad plus 1°). Each step stamps only the crescent the disc newly covers. Constant cost per evaluation regardless of the cleared area's complexity, no polygon degeneracies (Jacso et al. 2019 compute engagement on such a pixel model for speed, [research § 4](../research/2026-12-07-adaptive-clearing.md#4-academic-work)), the same kind of model as the [run simulation](../modes/run-simulation.md#the-column-map) and the test oracle.
   - **Polygons:** cleared area as polygons, engagement as `area(disc − cleared)` via Clipper2 (`clipper2-ts`, Boost Software License 1.0, compatible with GPL-3.0-or-later; a new dependency) on a local window, as FreeCAD does. Exact, but its cost grows with the cleared area and it adds a second polygon library beside CavalierContours.

### Generation (one level)

1. **Regions:** tool-centre region T (exact), the level's material at its Z: the stock less what earlier passes and the levels above cleared (exact regions from earlier passes where they exist, else the [in-process stock height field](../modes/safe-links.md#in-process-stock-height-field) read conservatively: a cell counts as uncut unless it is surely cut, so engagement is overestimated, never under).
2. **Start:** where the region is open (a side at the stock edge or an area already cleared), enter **from outside at depth** (a lead-in from air, no helix); else a **helix** at the deepest point of T (`deepestPoint`, today's rules), then a spiral out of the helix bore until the front reaches the optimal load.
3. **Passes:** from a point on the cleared area's boundary with uncut material ahead, step by δ (≈ D/30, shorter where the heading turns). Each step's heading is searched (bisection within ±δ/ρ of the last heading, ρ = minimum cutting radius + R limits the turn) so the engagement equals the optimal load; the tool centre stays in T. A pass ends when the engagement falls to zero (it reached cleared area), the heading cannot hold the limit, or it reaches T's boundary.
4. **Link:** to the next start through cleared area at the lift height (stay-down, [below](#linking-stay-down)); else retract.
5. **Repeat** until no uncut material lies within T's sweep; then the **boundary loop**: T's boundary (at stock to leave), with corner peeling where its engagement would exceed the limit ([below](#corners-walls-and-rest-material)).
6. **Fit:** each pass's polyline is fitted to lines and tangent arcs within the smoothing tolerance (the S5 / DF60 fitting, `geometry/2d/fit-polyline.ts`, extended to open paths) so the program has G2/G3 and few blocks; engagement is re-measured on the fitted path in the test, not trusted from the polyline.

The path is a sequence of `Move`s with roles (`cut`, `link`, `ramp`, `leadIn`, `retract`, `approach`) as every generator's ([move roles](../modes/plan-v0.1.md#move-roles)), so the material check, the travel pass, Run and the simulation take it unchanged. Determinism: fixed iteration order, no randomness, coordinates rounded as today's generators.

### Levels and order

- Levels from the stepdown, even (the deepest level at the floor less the axial stock); with the deep stepdown most pockets need 1–4 levels.
- Region first: each connected region is taken to its floor before the next (fewer links), within the [order rules](proposal-plan-workbench.md#order).
- **Between levels**: a ramp or helix inside the area the level above cleared, to the next level, without lifting (the parallel offset fix's rule, reused).

### Linking: stay-down

- A link runs at the level's floor + lift (0.2 mm) as fed `link` moves at the machine's XY maximum (bounded by `$110`/`$111`), along a path inside the **cleared tool-centre region** (cleared area eroded by R): straight when inside, else along the boundary of the cleared region (shortest path on its boundary), as FreeCAD's "keep tool down" does ([research § 2](../research/2026-12-07-adaptive-clearing.md#2-freecad-cam-adaptive)).
- Retract (to the retract plane, through the [travel pass](../modes/safe-links.md#travel-pass-df225-t2)) only when no such path exists or it is longer than a set multiple of the straight distance (FreeCAD's _keep tool down ratio_, default 3; Fusion's _stay-down level_ and _max stay-down distance_ are the same trade).
- Links never cut: their measured engagement must be 0 within the model's error ([testing](#testing)). The [material check](../modes/safe-links.md#material-check-df224) treats fed links as it does today's ring links.

### Corners, walls and rest material

- **Corner clean-up:** the passes' minimum cutting radius leaves material in the corners of T. The boundary loop clears it at the limit: where the loop's engagement would exceed the optimal load, short peeling passes (arcs stepping in from the corner, Pateloup-style) are inserted first. After the loop the material left for the walls pass is the radial stock to leave everywhere the tool reaches.
- **Walls pass:** sees a uniform allowance; at a concave corner of radius near R its engagement still rises, which the parallel walls corner fix handles ([above](#short-term-fixes-built-in-parallel-and-how-adaptive-relates)).
- **Rest material** (corners and necks the tool cannot reach) is left as with offset clearing (`region − opening(R)`); a smaller tool's adaptive `clear` after a `rough` starts from the in-process cleared area (the start state of step 1), so it cuts only the rest, at its own limit (AC5). This replaces DF122's rest clipping for adaptive passes.
- **Shared rough:** the union region of the targets, each target to its own floor, as [shared passes](proposal-plan-workbench.md#generation-from-a-switch-to-a-registry) do.

## Performance

| Measure (reference machine, `region-adaptive.perf.ts`)                   | Budget                                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| One level of a 100 × 60 mm pocket with 2 islands, Ø6, optimal load 0.1 D | ≤ 1 s                                                              |
| Whole adaptive pass of the S4 corpus pocket set (each, all levels)       | ≤ 5 s                                                              |
| Longest step between `steps.step()` calls (abort latency)                | ≤ 50 ms ([workers.md](../architecture/workers.md#abort-and-pause)) |
| Raster memory                                                            | ≤ 16 MB per level (Uint8, ≤ 16 M cells)                            |
| Blocks in the program                                                    | ≤ 1.5 × an offset pass of the same pocket after fitting            |

- Runs in the `toolpath` worker lane as a `toolpath.generate` step, like every generator; progress "pocket1 · adaptive · level 2/3 · 64 %" (cleared share of the level); cancel between steps.
- Cached by the toolpath cache's input hash; a feeds-only change (feed optimisation off) does not regenerate.
- GRBL: the fitted path keeps the block rate under the serial sender's and planner's limits (a block ≥ the distance the feed covers in 10 ms at the stated feed, checked in the test); tiny segments at high feed would stutter on GRBL's 16-block planner.

## Simulation and drawing

- **Simulation (PW10):** plays adaptive passes like any toolpath; the pass scope shows the cleared area growing; nothing new is needed.
- **Drawing (PW9):** the path by role, plus an **engagement overlay** (a canvas toggle beside the explain overlay): cutting moves coloured by their recorded engagement angle, the limit as the top of the scale; the optimal load dimension shows a_e and φ.
- **Feeds tab:** the load gauge uses the bounded engagement; the level chart's a_e row reads the optimal load.
- **Learning (PW16):** a `sketch` for optimal load (the tool disc, the engaged arc, φ and a_e from real values) and one for chip thinning.

## Agent API

No new tool. The listed `params` of `plan.operation.update { passes }` are typed as an object described in one line ("per-type keys; see plan.pass.types", [workbench § Agent API](proposal-plan-workbench.md#agent-api)), so the new keys add **nothing** to tools/list:

- `params.clearing: 'offset' | 'adaptive'` and the adaptive keys (`optimalLoad`, `minCuttingRadius`, `stayDown`, `linkLift`, `smoothing`) on `clear` and `rough`; `plan.pass.types` returns their schema and defaults.
- `plan.operation.feeds.get` and `plan.operation.list` carry the pass's engagement (`ae`, `phi`, `bounded`) and its `why`.
- Toolpath stats gain `engagement: { max, p95 }` per adaptive pass, so an agent can verify the limit without the drawing.
- Code mode gets the same keys from the Zod schemas.
- Budget asserted in `code-tools.test.ts` as for PW4.

## Testing

1. **Engagement never exceeds the limit (the oracle).** An independent material model: the generated **program's** moves (after fitting, as exported) swept through the deviation cut map's kernel (`CutGrid`, `toolpath/simulate.ts`) at 0.02 mm, a different code path from the generator's raster. Before each cutting move, the move is sampled every 0.05 mm and the engagement angle measured against the material present. Assert: max over cutting moves ≤ φ_limit + the oracle's error bound (cell/R + 1°); report p50, p95, max per corpus pocket. Entry moves (helix, ramp) are checked against their own rules; links must measure 0.
2. **Coverage and gouges:** S4's oracle: uncut = `region − opening(R)` + stock to leave within 1 %, no cut outside the region or into islands.
3. **Feeds invariants:** every cutting move's chip at its measured engagement within the material row's range (never rubbing, never above); feed ≤ the machine's limit; `normal` level without adaptive unchanged.
4. **Corpus:** S4's 11 pockets (islands, necks, star, triangle, narrow slot, SVG shapes) + an open pocket at the stock edge + the user's aluminium pocket; random regions as `region-random.test.ts`.
5. **Goldens:** gCode goldens for three corpus pockets and the user's pocket; all offset goldens byte-equal (adaptive is opt-in until ACQ2).
6. **Baseline:** the same oracle run on today's offset clearing gives its engagement distribution (slot rings, corners) for the comparison table in the AC0 report.
7. **Perf:** the budgets above in `npm run perf`; abort latency through the worker.
8. **Virtual machine:** the planner-time estimate and a run on the virtual machine for the user's pocket; time against offset clearing.
9. **Real cut:** the user's test pocket ([ACQ1](#questions-for-the-user)) before adaptive becomes a default.

## Slices

Each slice ends with `npm run check`, its docs updated, and is shippable on its own (adaptive stays opt-in until AC5 and ACQ2).

| Slice | What                                                                                                                                                                                                                                                                                                                                   | Tests                                                                           | Needs       | Status |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------- | ------ |
| AC0   | **Spike + engagement oracle:** the oracle (Testing 1) as a reusable test helper; today's offset clearing measured on the S4 corpus (baseline); a prototype engagement-tracking level with the raster model and with Clipper2, compared for accuracy, time and robustness (ACQ11); the ACQ10 patent reading; report in `docs/research/` | Oracle unit tests (straight cut at known a_e gives φ); spike report             | ACQ answers | todo   |
| AC1   | **Adaptive level generator:** `region-adaptive.ts` for closed pockets: helix entry, spiral out, engagement-tracked passes, boundary loop, all levels with **retract** links; `clearing` key on `clear`/`rough` (agent API and the Passes tab, opt-in); constant feed at the slot-equivalent values (no F3 credit yet)                  | Engagement oracle, coverage, gouge; goldens; offset goldens byte-equal          | AC0         | todo   |
| AC2   | **Stay-down linking and open pockets:** links in cleared area at the lift, level-to-level ramps, entry from outside where the region is open, keep-tool-down ratio                                                                                                                                                                     | Links measure 0 engagement; retract counts against offset; material check clean | AC1         | todo   |
| AC3   | **Feeds:** bounded engagement in the calculator (F3 credit), the equal-force stepdown, defaults per rigidity and material, levels, `why`, per-move feed optimisation; the gauge                                                                                                                                                        | Feeds invariants per move; one golden per level; DF131 user case pinned         | AC1         | todo   |
| AC4   | **Smoothing and arcs:** open-path fitting to lines and arcs, minimum cutting radius, block-rate check, planner-time estimate                                                                                                                                                                                                           | Oracle on the fitted program; block counts; planner time                        | AC1         | todo   |
| AC5   | **Corners, rest and sharing:** corner peeling in the boundary loop, adaptive rest from the in-process cleared area (a smaller tool after `rough`), shared `rough` union region; then the defaults switch per ACQ2                                                                                                                      | Walls engagement at corners measured before/after; rest oracles; shared goldens | AC2, AC3    | todo   |
| AC6   | **Drawing and learning:** engagement overlay, optimal-load and chip-thinning sketches, built-in adaptive presets (PW12)                                                                                                                                                                                                                | Renderer + axe; hidden-window e2e; captures 1280/1680                           | AC3, PW12   | todo   |
| AC7   | **Profiles:** adaptive for the clearing band of roughing profiles and wide slots                                                                                                                                                                                                                                                       | As AC1 on profile fixtures                                                      | AC5         | todo   |

AC2, AC3 and AC4 can run in parallel after AC1.

## Questions for the user

1. **ACQ1 – Test cut to confirm the defaults.** After AC3, a 40 × 30 × 6 mm test pocket in 6061 on the 3020 with the Ø6.33 3-flute (or a 2-flute) end mill: adaptive at optimal load 0.12 D, stepdown 2.8 mm, ≈ 2150 mm/min, beside the same pocket with offset clearing. You report sound, chips and finish. _Recommendation: yes;_ the defaults table and the equal-force rule are derived, not yet proven on your machine.
2. **ACQ2 – When adaptive becomes the default.** _Recommendation:_ after AC5 and a good ACQ1 cut, adaptive is the default for new `rough` and `clear` passes in **metals** and for any pocket deeper than 1 D in other materials; shallow pockets in wood keep offset clearing (fewer, simpler moves). Existing passes keep their strategy.
3. **ACQ3 – Priority.** _Recommendation:_ AC0–AC3 next after PW12 (presets) and before PW13 (advanced strategies), because it answers your cut; AC4–AC7 after. The two parallel fixes ship first, for your next cut.
4. **ACQ4 – Stay-down links above the floor.** Links at 0.2 mm above the floor at the machine's maximum feed, through cleared area only. _Recommendation: yes;_ say if you prefer full retracts in metal for chip clearing (no coolant: a retract also lets chips fall away, ACQ8).
5. **ACQ10 – Patents.** A search found two US patents on "engagement milling" (US 7,451,013 and US 8,694,149, [research § 7](../research/2026-12-07-adaptive-clearing.md#7-patents)); their claims, owners and expiry were not read. _Recommendation:_ read both before AC1 (an hour's reading, recorded in the AC0 report) and design around any live claim; FreeCAD has shipped engagement-limited clearing as open source since 2018. This is your call as the project's owner, not legal advice.

## Open questions decided on the recommendation

These need no answer; say if you disagree.

- **ACQ5 – FreeCAD's code.** Use FreeCAD's `Adaptive.cpp` (Kresimir Tusek, 2018) as an algorithm reference only and write DFYOM's generator in TypeScript in `src/core` (headless, deterministic, our 2D port and tests). Its licence, LGPL-2.1-or-later ([research § 2](../research/2026-12-07-adaptive-clearing.md#2-freecad-cam-adaptive)), allows reuse in a GPL-3.0-or-later app, but a C++/WASM port with Clipper inside would add a second polygon library and a build chain for one generator. If a piece is ported after all, it keeps its copyright and SPDX header.
- **ACQ6 – Minimum cutting radius default** 0.1 D, fixed; the (i) shows the speed the machine's acceleration allows at that radius (from the planner-time model). A default derived from acceleration is a later refinement.
- **ACQ7 – Engagement limit is an angle internally**, a_e in the UI (the industry term, Fusion's "optimal load" is a width).
- **ACQ8 – Chip clearing.** No periodic retracts for chip clearing by default; a "lift every n passes" option only if the test cut packs chips.
- **ACQ9 – Walls corner fix.** Keep the parallel geometric fix; once AC0's oracle exists, measure the walls pass's real corner engagement and replace the estimate if it is off.
- **ACQ11 – Engagement model:** decided by AC0's measurements (raster recommended); the choice is recorded in the AC0 report and, if Clipper2 is added, in an ADR beside ADR 0019.

## Risks

| Risk                                                                                | Mitigation                                                                                                                    |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Generation too slow for large pockets or small tools (cells and steps grow as 1/D²) | Raster cell floor and cap (coarser cell + guard band); step length adaptive; perf budgets in CI's `perf`; progress and cancel |
| Engagement spikes at pass starts, merges and the boundary loop                      | The oracle measures every cutting move of the exported program; corner peeling; failing pockets go into the corpus            |
| The equal-force rule is wrong for a light frame (deflection, not power, limits it)  | Defaults conservative; levels; ACQ1 test cut before any default switch; the rule is one function with a pinned test           |
| GRBL stutters on many short blocks at high feed                                     | Fitting to arcs (AC4), block-rate check, `smoothing` tolerance                                                                |
| Chips pack in deep, narrow cuts without coolant (aluminium)                         | 1–2 flute warning stays (`feeds.manyFlutes`); ACQ8's lift option; stepdown capped below the flute length                      |
| Programs get long (many passes), time estimate off                                  | Planner-time estimate (A7) on adaptive goldens; time compared against offset in the AC0 report                                |
| Second polygon library (if Clipper2 wins AC0)                                       | Behind the existing port seam, ADR, licence BSL-1.0 checked                                                                   |
| Patent claims on engagement milling                                                 | ACQ10: claims and expiry read before AC1; design around a live claim                                                          |
