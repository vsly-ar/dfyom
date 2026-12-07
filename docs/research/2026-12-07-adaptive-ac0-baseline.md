# Adaptive clearing AC0: engagement oracle, offset-clearing baseline, model choice, patents

Status: draft (spike AC0 of [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md), measured 2026-12-07) · Builds on: [2026-12-07-adaptive-clearing.md](2026-12-07-adaptive-clearing.md), [spike S4](s4-offset-clearing.md), [plan-v0.3.md § Pocket](../modes/plan-v0.3.md#pocket-offset-clearing-of-a-region), [feeds-speeds.md](../architecture/feeds-speeds.md) ([DF74](../architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74), [DF131](../architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131)), [ADR 0019](../decisions/0019-2d-geometry-library.md)

AC0 is measurement only: no product code changed. It answers four things for the proposal: an engagement oracle that tests can reuse ([Testing 1](../plans/proposal-adaptive-clearing.md#testing)), what today's offset clearing and walls pass do to the tool in the user's aluminium pockets, which engagement model adaptive should use (ACQ11), and what the two "engagement milling" patents claim (ACQ10).

## The oracle

Code: [`src/core/toolpath/testing/engagement.ts`](../../src/core/toolpath/testing/engagement.ts) (test helper, headless, independent of every generator); tests: [`engagement.test.ts`](../../src/core/toolpath/testing/engagement.test.ts); baseline run: [`engagement-baseline.perf.ts`](../../src/core/toolpath/engagement-baseline.perf.ts) (outside `npm run check`, run with `npx vitest run --config vitest.perf.config.mts src/core/toolpath/engagement-baseline.perf.ts`).

- **Input:** a `Toolpath` as the generators produce it (every pass, every move with its role, in machining order) and a material model. Flat end mills.
- **Measure:** the tool moves along each move in steps of 0.05 mm. Before each step the periphery circle is probed at 1° and the **engagement angle** φ is the share of probe points on material above the tool's bottom (degrees; a straight cut at a_e gives φ = acos(1 − 2·a_e/D), a slot 180°). Then the material under the tool is removed. Result per fed move: role, max and mean φ, where the max is; per sample: position, φ; `summarise` gives p50/p95/p99/max and the slot share for any filter. Rapids that meet material are counted (a crash).
- **Material models**, both behind one interface (`MaterialModel`):
  - **Raster:** a height map at 0.02 mm; each step stamps only the crescent the disc newly covers. Two details keep it exact enough: the probe circle is inset by cell/√2 (a probe point inside an older cut always reads cleared, so a ring closing on itself reads 0, not half the probes), and stamps lag the tool by 2·√(2·R·cell) of path (≈ 0.7 mm), the latest discs tested as exact circles. Without the lag a straight slot read ≈ 145° (probe points beside the tool fell in cells the previous step had stamped).
  - **Polygon:** the cleared area per Z as CavalierContours regions through the 2D port (`offsetPath` of each finished move, a plunge's disc, united per Z after the same lag), the current move's swept part analytically; probes by `contains`. Exact up to the probe step on level moves; a ramp or helix is united at its upper Z (never more than it cut), so it reads the material under a helix as uncut.
- **Engagement counts material at least the probe inset deep** (raster cell/√2 = 0.014 mm, polygon 0.01 mm by default): a circle grazing an older cut's edge does not count a zero-width sliver.
- **Unit tests (analytic):** a straight slot entered from air reads 178–182°; straight side cuts at a_e = 0.1, 0.25 and 0.5 D read 36.9°, 60° and 90° within ±1.5° in both models; a walls ring at a_e = 0.25 D reads 60° on the straight walls and over 85° at the inside corners; raster and polygon agree within 2° at more than 99 % of the samples of that case (12° at most, where the tool leaves the cleared square's corner and the circle grazes its edge); crescent stamping leaves the same map as full stamps.

## Baseline: today's offset clearing and walls pass

Setup (the user's case, [DF131](../architecture/feeds-speeds.md#hobby-metal-cutting-hardening-df131)): Ø6.35 mm (¼″) flat end mill, 6061 on the 3020 (`fixedGantry`): stepdown 0.51 mm (0.08 D), helix entry Ø 0.8 D, climb, radial finishing allowance 0.2 mm, walls pass at full depth (one level), `generateRegionPocket` as the `clear` pass runs it. Stepover 0.4 D unless noted; DFYOM's strategy fallback is 0.75 D, which offset clearing clamps to the flat radius, 0.5 D (T-G, `clearingStep`). Pockets at 5 mm from the stock edge; all levels measured (the walls pass sees what every level left). Rings are counted per level: 0 = the helix bore, then one per ring-to-ring link.

Engagement angle φ (degrees) over the samples of each group:

| Group                      | 40×30×6 sharp, 0.75 D (→ 0.5 D) | 40×30×6 sharp | 40×30×6 r 4 | 40×30×8 sharp | 100×60×6 r 4 | 80×60×6 r 4 + Ø20 island |
| -------------------------- | ------------------------------- | ------------- | ----------- | ------------- | ------------ | ------------------------ |
| Levels · samples           | 12 · 84 k                       | 12 · 99 k     | 12 · 100 k  | 16 · 131 k    | 12 · 523 k   | 12 · 413 k               |
| Bore bottom circle p50/max | 144 / 181                       | 144 / 181     | 144 / 181   | 144 / 181     | 144 / 181    | 144 / 181                |
| Ring-to-ring links p50/max | 101 / 142                       | 86 / 130      | 74 / 130    | 86 / 130      | 90 / 130     | 0 / 146                  |
| First ring corners p95/max | 172 / 179                       | 175 / 181     | 175 / 181   | 175 / 181     | 180 / 181    | – (no rectangle)         |
| Rings, straight p50/max    | 90 / 95                         | 78 / 80       | 78 / 80     | 78 / 80       | 78 / 80      | 78 / 181                 |
| Rings, corners p95/max     | 153 / 158 (outer 176)           | 136 / 143     | 136 / 143   | 136 / 143     | 137 / 143    | –                        |
| Outer ring corners max     | 176                             | 162           | 159         | 162           | 159          | 159 (outer ring)         |
| All roughing cuts p50/p95  | 90 / 159                        | 78 / 144      | 78 / 143    | 78 / 144      | 78 / 130     | 78 / 174                 |
| Slot share (≥ 175°)        | 1 %                             | 1 %           | 1 %         | 1 %           | 2 %          | 5 %                      |
| Walls straight             | 20                              | 20            | 20          | 20            | 20           | 20                       |
| Walls corners p95/max      | 55 / 110                        | 55 / 110      | 45 / 47     | 55 / 110      | 45 / 47      | – / 47                   |

The helix itself reads 360° (a descending tool has material all round; not an engagement angle). "First ring, straight" is 0 in the small pockets (the bore covers it) and 77° p50 / 33 % slot in the 100 × 60 pocket. Raster time for the whole program: 2.5–3.7 s (small pockets), 11–12 s (large and island), single-threaded, on a loaded machine.

**Where the spikes are:**

1. **Slotting (180°):** the bore's bottom circle (16 % of it at ≥ 175°), the first ring where it leaves the bore (the corners of the small pockets, a third of the large pocket's first ring), and in the island pocket the rings where two leaves meet and around the island (5 % of all roughing samples; the worst at (68.3, 19.2), beside the island). Every level repeats them: 12–16 times per pocket at this stepdown.
2. **Ring corners:** a ring cutting 78° on its straight sides (a_e = 0.4 D, as expected) reads 136–143° p95 at its corners and up to 159–162° on the outer ring (176° at the clamped 0.5 D stepover). The rounded rings (DF220 A1) do not prevent it; they bound what the walls pass meets.
3. **Ring-to-ring links** cut (they step out by the stepover through material): 130–146° max, as fed `link` moves.
4. **Walls pass:** 20° on the walls (a_e = 0.2 mm), **110°** in a sharp corner (the tool centre stops at the offset corner and meets the corner material the last roughing ring left), **47°** at a 4 mm corner radius (r ≈ 1.26 R). The parallel corner feed fix can be checked against these numbers (ACQ9).
5. **Depth does not change the angles** (the 8 mm pocket matches the 6 mm one); it adds levels, so it adds spikes, and makes the walls pass's corner load a deeper cut.

**Chip load and load implications** (fz = the chip load the calculator chose; straight-cut equivalents: h_max = fz_prog · sin(min(φ, 90°)), mean force ∝ a_e,eq = R·(1 − cos φ)):

| Where                          | φ        | Feed per tooth programmed                                                  | h_max      | a_e,eq      | Load vs. the same pass's straight |
| ------------------------------ | -------- | -------------------------------------------------------------------------- | ---------- | ----------- | --------------------------------- |
| Roughing ring, straight        | 78°      | fz (pockets are rated as a slot)                                           | 0.98 fz    | 0.40 D      | 1                                 |
| Roughing ring corner           | 136–162° | fz                                                                         | fz         | 0.86–0.98 D | 2.2–2.5 ×                         |
| Bore, first ring, island rings | 180°     | fz                                                                         | fz         | 1.0 D       | 2.5 ×                             |
| Walls, straight (6 mm deep)    | 20°      | 2.70 fz (DF74: F3 at 0.2 mm = 2.86, capped by the metal removal-rate rule) | 0.92 fz    | 0.03 D      | 1                                 |
| Walls, sharp corner (6 mm)     | 110°     | 2.70 fz                                                                    | **2.7 fz** | 0.67 D      | ≈ 22 ×                            |
| Walls, r 4 corner (6 mm)       | 47°      | 2.70 fz                                                                    | **2.0 fz** | 0.16 D      | ≈ 5 ×                             |
| Walls, sharp corner (8 mm)     | 110°     | 2.02 fz (removal-rate cap at 8 mm)                                         | 2.0 fz     | 0.67 D      | ≈ 22 ×                            |

Reading: the roughing never exceeds the slot it is rated for, so the slot rating is safe but costly (p50 78°, the feed is the slot feed everywhere, no chip thinning, a 0.08 D stepdown), and the frame sees a 2.2–2.5 × load swing at every ring corner of every level. The walls pass is the user's "rushes into corners": its feed is set for a 20° cut, so at a corner its chip is 2–2.7 × the chip load at a full 6–8 mm depth. An adaptive pass at optimal load 0.1 D would hold 36.9° (a_e,eq 0.1 D) everywhere; the oracle will check that on its program (AC1).

## Engagement model choice (ACQ11)

Clipper2 was not measured again: ADR 0019 rejected it as a library, and the comparison that matters is between a raster and the polygon library DFYOM already has. Both models of the oracle ran on one level plus the walls pass of each case (same samples; helix bores left out, where the polygon model's ramp rule differs by design):

| Case                        | Samples | Raster s | Polygon s | Unions | \|Δφ\| p99 | \|Δφ\| max |
| --------------------------- | ------- | -------- | --------- | ------ | ---------- | ---------- |
| 40×30×6 sharp, 0.75 D       | 9.3 k   | 0.3–0.5  | 2.5–6.9   | 58     | 1°         | 2°         |
| 40×30×6 sharp, 0.4 D        | 10.6 k  | 0.3–1.0  | 2.9–5.8   | 70     | 1°         | 3°         |
| 40×30×6 r 4, 0.4 D          | 10.6 k  | 0.3–0.6  | 2.9–5.9   | 74     | 1°         | 3°         |
| 40×30×8 sharp, 0.4 D        | 10.6 k  | 0.3–0.8  | 3.0–6.8   | 70     | 1°         | 3°         |
| 100×60×6 r 4, 0.4 D         | 49 k    | 1.4–3.5  | 15.8–21.7 | 146    | 1°         | 2°         |
| 80×60×6 r 4 + island, 0.4 D | 41 k    | 1.3–2.1  | 14.0–23.8 | 152    | 1°         | 2°         |

(Ranges over runs: other agents loaded the machine.) Per sample the raster costs ≈ 30–90 µs, the polygon model ≈ 270–740 µs, growing with the cleared area's complexity (each probe is a `contains` over every loop of the level's region, each move a union).

**Recommendation: raster** for the adaptive generator, as the proposal assumed. Accuracy is equal for engagement purposes (1° at p99, the probe step), the raster is ≈ 5–15 × faster here with constant cost per query, and the generator's heading search needs several engagement evaluations per 0.2 mm step, hundreds of thousands per level. The polygon model stays in the oracle as the exact cross-check (AC1's oracle test runs the program through one model, the unit tests compare both). An exact circle–boundary intersection instead of per-probe `contains` would make the polygon model faster, but not its cost per query constant. Two raster lessons for AC1: test the latest discs exactly (the lag) and inset the probe by cell/√2, or the measurement is off by tens of degrees beside the tool.

## Patents (ACQ10)

Read on Google Patents on 2026-12-07 (bibliographic data, status, legal events, claims). **This is a reading for the project owner's decision, not legal advice;** statuses and dates are Google's, not checked against the USPTO record.

|                  | US 7,451,013 B2 "Engagement milling"                   | US 8,694,149 B2 "Engagement milling using circularly shaped tool passes"                                                                                                          | US 7,577,490 B2 "Engagement milling" (same family)                                                                           |
| ---------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Assignee         | Surfware Inc → Truemill Inc (name change 2013)         | Truemill Inc                                                                                                                                                                      | Surfware Inc → Truemill Inc                                                                                                  |
| Inventors        | Coleman, Diehl, Patterson                              | Diehl, Patterson                                                                                                                                                                  | Diehl, Patterson                                                                                                             |
| Filed · priority | 2005-03-02 · 2004-04-29 (provisional 60/566,586)       | 2011-02-03 (division in the family chain) · 2004-04-29                                                                                                                            | 2005-04-22 (CIP of the '013 application) · 2004-04-29                                                                        |
| Granted          | 2008-11-11                                             | 2014-04-08                                                                                                                                                                        | 2009-08-18                                                                                                                   |
| Status (Google)  | **Expired – lifetime**, adjusted expiration 2025-05-23 | **Expired – fee related**: legal events "patent expired for failure to pay maintenance fees" (recorded 2026-05-11, effective 2026-04-08); header's adjusted expiration 2025-10-17 | **Active**, adjusted expiration **2026-12-17** (no reason shown; 4th, 8th and 12th-year fees paid per a summary, unverified) |
| Litigation       | "Family has litigation" (no details on the page)       | same family                                                                                                                                                                       | same family                                                                                                                  |

Expiry estimate: 20 years from the earliest non-provisional US filing (2005-03-02 and 2005-04-22) plus patent term adjustment; Google's dates imply ≈ 82 days ('013) and ≈ 600 days ('490) of adjustment (inferred, not shown on the pages). The '149 division claims the 2005 filing, so its term would end in 2025 at the latest; it has lapsed anyway.

**Independent claims in plain words:**

- **'013** (claims 1, 2, 5, 7, 11, 14, 19 as methods; 22, 23, 26, 28, 32, 35, 40 the same on a medium):
  1. A circular region cut by concentric circles sized so the engagement on each equals a target; if the smallest does not meet the inner boundary within a tolerance, lower the target and repeat.
  2. A three-sided region (side 1 the in-process boundary, sides 2 and 3 non-parallel walls): each pass's radius and centre computed from the current boundary's radius and centre, a half angle from the tangents of sides 2 and 3, and the target engagement. Claim 5: the same with parallel sides 2 and 3.
  3. Claim 7: a path entering from outside the material, each next point found by two rays from the previous point (the second at half the first's angle) intersected with the in-process boundary, so the engagement at each point equals the target.
  4. Claim 11: a first pass from boundary points offset at (π − E)/2 from the normal, then by the cutter radius; a second pass built iteratively: trial pass, measure the engagement, refine until within tolerance of the target.
  5. Claim 14: families of indexed concentric circles at two or more points, same-index circles joined into "isoloops", the path blended between isoloops.
  6. Claim 19: a ring between concentric circles cut by alternating semicircles, the second set's centres offset by an amount set by the target engagement, joined tangentially into a spiral.
- **'149** (claims 1 method, 7 medium, 13 machine): in a region whose first side meets a second and a third side, a computer determines the radius and centre of each of a succession of **circularly shaped passes**, each advancing from the first side into the region, so the engagement does not exceed a set value; then the milling instructions. Dependents: the in-process boundary tangent to sides 2 and 3; each pass from the one before; a half-angle term where sides 2 and 3 meet; centres advancing along the medial axis.
- **'490** (claims 1 method, 9 medium; read from a summary of the page, **unverified**): a three-sided region (a slot) cut by passes of two tangent-continuous arcs advancing by a pitch, the first arc tangent to side 2 with a radius above half the gap between sides 2 and 3, the second tangent to side 3 with a radius below half of it. Dependents: the pitch set so the maximum engagement is about a set maximum; slot width 2.2–5 × the cutter radius.

**What in the proposal could touch them:**

| Proposal feature                                                                                                                                                                  | Nearest claim                               | Reading                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engagement-tracking passes: heading searched per step so measured engagement meets the optimal load ([Generation 3](../plans/proposal-adaptive-clearing.md#generation-one-level)) | '013 claim 11 (trial pass, measure, refine) | Claim 11 also requires the first pass built from boundary points at (π − E)/2 from the normal; expired 2025 in any case                               |
| Corner peeling: arcs stepping in from a corner at the limit ([Corners](../plans/proposal-adaptive-clearing.md#corners-walls-and-rest-material))                                   | '149 claim 1, '013 claim 2                  | Circular passes advancing from the in-process side into a region bounded by two walls, engagement ≤ a limit: close in concept; both expired or lapsed |
| Adaptive in a narrow region (a slot or neck), trochoid-like arcs                                                                                                                  | '490 claim 1, '149 claim 1                  | '490 needs two-arc passes tangent to both walls with the stated radius relations; Google shows it live to 2026-12-17, before AC1 can ship             |
| Helix entry and spiral out of the bore                                                                                                                                            | '013 claims 1, 19                           | Concentric circles or alternating semicircles sized to a target engagement; expired 2025                                                              |
| Raster engagement model, stay-down links, equal-force stepdown, feed from chip load                                                                                               | –                                           | No claim read covers them                                                                                                                             |

So by Google's data, nothing in this family is in force once AC1 could ship (after 2026-12-17), and FreeCAD has shipped engagement-limited clearing since 2018. Before a release the owner may want the USPTO Patent Center record of US 7,577,490 (its status and term) and a look for other families (SolidCAM states iMachining is patented; not searched here).

## Open points

- The walls corner numbers assume today's finishing ring; once the parallel corner feed fix lands, run the baseline again (same file) and record its effect.
- The stay-down fix in offset clearing (in parallel) changes the links between levels; the oracle measures fed `link` moves as it does ring-to-ring links (130–146° today).
- Bull-nose and ball tools are not modelled (flat end mills only); adaptive is planned for flat and bull-nose tools, so AC1 adds the bull nose's flat radius.
