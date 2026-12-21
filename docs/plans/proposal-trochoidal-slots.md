# Proposal: trochoidal passes in narrow closed channels (DF1040)

Status: draft (2026-12-20, design only, nothing built) · Request: hardening [DF1040](hardening.md#intake-user-feedback-goes-here) ([toolpath review F4](../research/2026-12-20-toolpath-engine-review.md#f4-trochoidal-or-adaptive-slotting-in-narrow-closed-channels)) · Stage: 2 ([next.md](next.md)) · Base: [adaptive clearing](proposal-adaptive-clearing.md) (AC1 `narrow` fallback, AC3 feeds, AC6 engagement oracle) · Terms: [glossary.md](../glossary.md)

> **Patent gate (TQ1, owner).** US 7,577,490 B2 ("Engagement milling", Surfware → Truemill; claims: two tangent-continuous arcs per pass in a slot, advanced by a pitch, ACQ10) is listed on Google Patents as **expired 2026-12-17** (adjusted expiration). Google says this is not a legal conclusion. **The owner confirms the status in the USPTO Patent Center record before anything here is built.** The design below avoids that patent's claimed method anyway ([§ Patent](#patent-design-around)), so it should not depend on the answer.

**In short.** Measured with the app's own feeds and time model, circle-advancing passes do **not** pay in channels between D and 2 D with the user's 1/4" 1F on the 3020. In such a channel the circle the tool centre may run on is smaller than the tool (`rt` < R), so the cut wraps round the tool: at adaptive's engagement limit (26–32°) each loop may advance only 0.02–0.06 mm, and the trochoid takes 5–22 times as long as today's fallback. Even when each loop advances a full adaptive stepover (engagement then 72–122°, over the limit) it is at best 0.56 times the fallback and never faster than the same slot cut as a plain offset pocket. What is slow today is the **rating** of the fallback, not its passes: the fallback cuts the whole pass at adaptive's slot values (0.15–0.22 mm stepdown), 1.5–4.3 times slower than the plain offset pocket at its own values (the user's proven 0.37 mm × 2.49 mm at 436 mm/min). Recommended: build that first (DF1070, and DF1071 for corner reliefs), keep trochoids as a design for later, and decide TQ2 (rate by chip thickness, not by engagement angle) after the AC3t cut (DF1044) has calibrated adaptive in 6063.

## Where the fallback triggers

- **Rule** (`adaptivePlans`, [`region-adaptive.ts`](../../src/core/toolpath/region-adaptive.ts)): for each root piece of the roughing (the tool-centre region shrunk by the finishing allowance `a`), the largest inscribed circle (`deepestPoint`) must have radius ≥ `ADAPTIVE_NARROW` · R (1 · R). Otherwise the piece is recorded `narrow` and keeps offset rings. For a straight channel of width W that is `(W − D − 2a)/2 < R`, so **W < 2 D + 2a**; with the user's tool and 0.2 mm allowance, any closed channel or pocket narrower than 12.8 mm.
- **Consequence** ([`region-pocket.ts`](../../src/core/toolpath/region-pocket.ts), AC3): adaptive's feeds are rated for its thin, deep cut, so when any piece falls back the **whole pass** is regenerated as offset rings at the **slot values** (`offsetCutting`: `slotFeedRate`, `slotStepdown`, `slotStepover`). One narrow neck, hole or relief lobe thus turns a whole adaptive pocket into a slow offset pocket.
- **Only with adaptive clearing.** Offset clearing (the default, ACQ2) never asks. The counts below are of the pockets that **would** fall back if adaptive were chosen.
- **Corner reliefs (DF1071).** A 40 × 30 pocket with four dogbone lobes (R = 3.11) falls back whole: `boundary` with no allowance (the lobes' junctions are sharp corners of the tool-centre region), and `boundary` plus four `narrow` with 0.2 mm (each lobe left over from the allowance is its own tiny root, DF144's `narrowLeft`). 1351 s and 1607 s at the slot values.

## How often (reference plans)

Counted on 2026-12-20 by instrumenting the region pocket generator (inscribed radius of every root piece, non-rest passes) and timing every operation (planner model, each plan's machine), over the tests that build plans in process: `src/core/plan/**` (the golden plans among them), `src/core/toolpath/setups.test.ts` and the code-mode exit criteria (the headless CLI ones run in a child process and are not counted). A plan that several tests build counts once per test.

| Set                                                | Plans | Plan time   | Region pockets narrow (whole piece < R)                          | Only tiny pieces (< 0.1 R: relief lobes, DF144 leftovers) | Analytic pockets D < W < 2 D | Share of time |
| -------------------------------------------------- | ----- | ----------- | ---------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------- | ------------- |
| Golden-plan tests and exit criteria                | 75    | 99 467 s    | 15 operations, 2426 s                                            | –                                                         | 9 operations, 513 s          | **3.0 %**     |
| Every plan the tests build                         | 623   | 677 528 s   | 83 operations, 15 705 s                                          | 11 operations, 3423 s                                     | 43 operations, 2414 s        | **3.3 %**     |
| The 40_clamp (`slope-margin-fix.test.ts`, 4 plans) | –     | 2905–3549 s | the two Ø6 holes milled with the 1/8" (W = 1.94 D): 241 s + 81 s | –                                                         | –                            | **9–11 %**    |

- **What they are:** milled holes and bores (Ø10 with a Ø6, Ø6 with a 1/8"), the cells of patterns (honeycomb, grille, lace, triangles), the gaps between heatsink pins, hex recesses, recessed countersinks. **Elongated channels**, the case trochoids are for, are rare on these plans: the pin gaps of the heatsink presets (256 s and 244 s of 3–20 ks) and the pattern webs. Round holes are not channels: they stay helical bores.
- The clamp's slope ("fell back on every level", F4) is cut by its side passes since SE-c; in these runs only the two holes show as narrow on the clamp.
- With adaptive chosen, the time these operations would take is the fallback's (below), not the offset pocket's these plans have now.

## Measured on a sample slot (6063, 1/4" 1F)

The user's tool (wexme 1/4" 1F, Ø6.22, 20 mm flutes), aluminium, machine class hobby, 700 W, 6200–29 300 rpm, 3000/3000/1000 mm/min, **150 mm/s²** (the user's `$120–$122`), GRBL's `$11` and `$12`. Feeds from `resolveFeeds` as a plan resolves them (offset: auto; adaptive: load 40 % and 60 %). A closed slot 60 mm long, W wide with full round ends, 6 mm deep, allowance 0.2 mm. Seconds of the roughing alone (the finishing ring is the same for all) by the planner model. Trochoids timed as arcs in `PlannerTimer`, entry a 3° helix on the loop circle at the plunge rate per level, levels at adaptive's stepdown (1.30 / 1.57 mm), loops of radius `rt = W/2 − R − a` on the centre line, the cutting half at adaptive's feed × `rt/(rt + R)` (the edge's feed, F13), the step `s` the largest whose maximum engagement (probe 0.01 mm inside the rim, as the oracle) stays within adaptive's limit.

| W (W/D)     | Load | Fallback (slot values) | Plain offset pocket | Full circles at the limit (s) | D-loops at the limit | D-loops at s = a_e (engagement) |
| ----------- | ---- | ---------------------- | ------------------- | ----------------------------- | -------------------- | ------------------------------- |
| 8 (1.29 D)  | 40 % | 884 s                  | 352 s               | 19 810 s (0.02 mm)            | 12 081 s             | 865 s (104°)                    |
| 8           | 60 % | 553 s                  | 352 s               | 12 162 s (0.03)               | 7233 s               | 542 s (122°)                    |
| 9 (1.45 D)  | 40 % | 930 s                  | 369 s               | 14 691 s (0.03)               | 9345 s               | 994 s (89°)                     |
| 9           | 60 % | 583 s                  | 369 s               | 10 122 s (0.04)               | 6246 s               | 611 s (107°)                    |
| 10 (1.61 D) | 40 % | 1607 s                 | 371 s               | 13 791 s (0.04)               | 8975 s               | 1107 s (81°)                    |
| 10          | 60 % | 586 s                  | 371 s               | 8882 s (0.05)                 | 5598 s               | 679 s (98°)                     |
| 11 (1.77 D) | 40 % | 1675 s                 | 374 s               | 13 044 s (0.04)               | 8600 s               | 1193 s (76°)                    |
| 11          | 60 % | 993 s                  | 374 s               | 8032 s (0.06)                 | 5151 s               | 760 s (92°)                     |
| 12 (1.93 D) | 40 % | 2311 s                 | 621 s               | 12 455 s (0.04)               | 8302 s               | 1304 s (72°)                    |
| 12          | 60 % | 1035 s                 | 621 s               | 7933 s (0.06)                 | 5144 s               | 794 s (88°)                     |

- **Fallback rating** (slot values: 413–436 mm/min, 0.15–0.22 mm stepdown) against the plain offset pocket (436 mm/min, 0.37 mm × 2.49 mm, the row the user proved good in 6063): the fallback is **1.5–4.3 times** slower. That is DF1070.
- **Full circles** (each loop one circle, the back half at the same feed): 5–22 times the fallback. The back half at 1.5 × the feed saves about a third; still 3.4–14 times.
- **D-loops** (a cutting half circle, then a straight line back across the cleared loop to the next start at 1.5 × the feed): about 0.6 of the full circles; still 3.6–13.7 times the fallback at the limit.
- **Over the limit** (each loop advancing a full adaptive stepover, a_e 0.31–0.47 mm): 0.56–1.16 times the fallback but 1.3–3.2 times the plain offset pocket, at 72–122° of engagement, two to four times adaptive's limit.
- **Adaptive itself in the channel** (`ADAPTIVE_NARROW` lowered to 0.5 or 0.1, as an experiment): the 10–12 mm slots are then cut adaptively, in 1655–3461 s; the 8–9 mm ones still fall back.
- **Why:** on a loop of radius `rt` the edge cuts a wall of radius `Rw = rt + R`; when `rt` < R the wall wraps round the tool. A step `s` engages about `2α` with `1 − cos α ≈ s · Rw / (rt · R)`, so 26° allows `s ≈ 0.026 · rt · R / Rw`: 0.03 mm at `rt` = 1.7. And the centre runs at `rt/(rt + R)` = 0.18–0.46 of the edge's feed. Circle-advancing pays where `rt` is about R or more, which is W ≥ about 2 D + 2a, where adaptive already turns.
- **Where it could pay:** at full flute depth in one level (6 mm instead of 1.3–1.57) and rated by chip thickness (TQ2), the D-loops over the limit would take about a fifth of the times above (≈ 220 s at W = 10, 40 %), 1.7 times faster than the plain offset pocket. Both need the real cut first: AC3t (DF1044) checks adaptive's deep values in 6063, and nothing has checked 70–120° engagement on this spindle (weak at low rpm, the user's notes).

## Design (for when it pays)

Kept so the work can start without a new design if TQ2 and the AC3t cut say so. Nothing here is built.

### Geometry

- **Where:** a root piece that falls back `narrow` and is elongated: its tool-centre region (less the allowance) has a medial axis whose length is at least 2 W. Round and near-round pieces (holes, cells, recesses) keep their helical bore or offset rings.
- **Centre line:** the medial axis of the piece's tool-centre region. There is no medial axis in `src/core/geometry` yet: an H1 slot already carries its centre line (`geometry/slots.ts`); a general piece gets it from a Voronoi skeleton of its boundary (Clipper2 has none; a sampled skeleton from `deepestPoint` probes along the innermost offset ring is enough, as the innermost ring of a narrow piece collapses onto it). Branches shorter than W are pruned; a branching channel is cut branch by branch.
- **Loop radius:** at each point of the centre line, the local inscribed radius `h(x)` of the band (the distance to the boundary), less 0.01 mm; `rt(x) = h(x)`, so the loop touches both walls of the band and cuts the channel to its full width in one pass.
- **Step:** not a closed form. The generator walks the centre line and, for each loop, finds the largest step whose loop keeps the raster engagement within the limit (adaptive's raster probe and its `PROBE_INSET`, `region-adaptive.ts`), exactly as adaptive's passes search their heading. A loop that cannot hold the limit at the smallest step (0.01 mm) stops the piece: it falls back as today.
- **Loop shape (patent design-around below):** one arc of constant radius `rt` centred on the centre line (the cutting half, climb), then a straight line through the area the loop has just cleared to the next loop's start (the D-loop). Not two tangent arcs of different radii.
- **Output:** each cutting half circle one `G2`/`G3` (`arc` move, role `cut`), the return a `G1` line (role `link`, feed by engagement: in cleared area, so up to the maximum the AC3 rule allows). About two blocks per loop; at 0.3 mm loops and 1000 mm/min that is 110 blocks/s, under the 400–500 the link carries (DF1043, [grbl.md](../architecture/grbl.md#serial-throughput-df1043)).
- **Ends:** at a closed end the loops shrink with `h(x)` into the end's round; a square end keeps its corners for the finishing ring (as adaptive's boundary loop).
- **Linking:** the piece's levels as adaptive's (stay-down links, AC2); between branches a link along the cleared centre line at the level, else over the top.
- **Entry:** a helix at the start of the centre line within the band (`helixRadius` limited to `h`, as adaptive's helix); a band too narrow for the smallest helix (`MIN_HELIX_SHARE`) ramps along the centre line (DF220 A5's rule).

### Feeds by engagement

- Rated as adaptive (AC3): the pass's feed for the optimal load, the stepdown by the equal-force rule.
- Each cutting arc at the edge's feed: the inside-arc rule (F13, `vf · (Dw − D)/Dw` with `Dw = 2 · Rw`) applied to the loop, at least the plunge rate.
- Each move's feed raised or lowered by its measured engagement (`engagementFeedFactor`, ×1.5 at most), as adaptive's moves.
- TQ2 decides whether the limit is the engagement angle (today's oracle) or a chip thickness, which would allow wide, thin engagement at a lowered feed.

### Proof

- **Engagement oracle** (AC6, `proveAdaptive` in `toolpath/testing/adaptive-proof.ts`): the passes' maximum within the limit + 4°, links ≤ the limit, on the G-code as exported.
- **Stock oracle** (`toolpath/testing/stock-oracle.ts`: `gcodeSweeps`, `replay` on a height map): no rapid in material, no gouge past the allowance, the channel cleared to the allowance (coverage), the floor at depth.
- **Virtual machine:** the program runs to Idle at the machine's rates and soft limits; the planner time against the estimate.
- **Tests:** a straight, a curved and a T-shaped channel at 1.3–1.9 D; a channel ending in a square end; a branch too narrow for any step (falls back); the time against the fallback and the plain offset pocket (perf, as `region-adaptive-feeds.perf.ts`).

## Patent design-around

- **US 7,577,490 claim 1** (read from a summary, AC0 report, [patents](../research/2026-12-07-adaptive-ac0-baseline.md#patents-acq10)): a slot between two sides cut by passes each of **two tangent-continuous arcs**, the first tangent to side 2 with a radius **above** half the gap, the second tangent to side 3 with a radius **below** half the gap, advancing by a pitch; dependents set the pitch by the maximum engagement and the slot at 2.2–5 R.
- **This design does not use that method:** each loop has **one** cutting arc whose radius is **at most** half the band (`rt = h`), centred on the medial axis, and the loop is closed by a **straight line** through cleared area, not by a second arc; the step comes from measuring the engagement on the raster (as adaptive does), not from a pitch formula. A full-circle loop (one radius) is the fallback shape and is also outside claim 1.
- **US 8,694,149** (circularly shaped passes advancing along the medial axis into a region bounded by two sides, engagement ≤ a set value) is closer to this design. Google lists it as lapsed for an unpaid fee (2026-04-08) and its term ended in 2025 at the latest (AC0 report). The owner's check under TQ1 covers it too.
- Not legal advice; the USPTO record is the source, not Google's page.

## Slices (if accepted)

1. **DF1070** (done 2026-12-20, [per-piece fallback](proposal-adaptive-clearing.md#per-piece-fallback-df1070-df1071)) (not this proposal's passes): a fallback cuts its pieces at the plain offset pocket's own rating, and the pieces adaptive can cut stay adaptive (per piece, not per pass). Measured above: 1.5–4.3 times faster on the sample slots than today's fallback.
2. **DF1071** (done 2026-12-20, the same section: the relieved root split by its opening, not the loop's limit): corner relief lobes and DF144's leftover pieces do not make an adaptive pocket fall back: they are cut after the adaptive pieces as offset rings or plunges at the offset rating.
3. **TS1** (after TQ1 and TQ2, and after the AC3t cut): the centre line and D-loops for elongated `narrow` pieces, proved with both oracles, behind the adaptive setting; measured against slice 1 on the sample slots and the heatsink pin gaps. Built only if it beats slice 1 there.

## Questions for the user

1. **TQ1 – Patent status (owner).** Confirm in the USPTO Patent Center that US 7,577,490 has expired (and US 8,694,149 lapsed) before TS1. _Recommended: check before TS1; slices 1–2 do not touch it._
2. **TQ2 – Rate by chip thickness?** Allow loops whose engagement angle is over adaptive's limit (70–120°) when the chip at the wall stays at the limit's thickness, with the feed lowered to match, instead of the angle limit the oracle enforces now? _Recommended: not before the AC3t cut has shown adaptive's deep values in 6063 and one test slot at 80–100° has been cut; until then the angle limit stays, and TS1 is not worth building._
3. **TQ3 – Order.** Build DF1070 and DF1071 first, TS1 only if it then beats them on measurement? _Recommended: yes._
4. **TQ4 – Holes stay bores.** Round narrow pieces (milled holes, pattern cells) keep their helical bore or rings, never trochoids? _Recommended: yes._

## Open questions

- A Voronoi medial axis for general pieces (TS1) is new geometry code; the sampled skeleton may be enough for channels but not for branching webs (the grille's).
- The planner model on 0.3 mm loops at 150 mm/s²: GRBL slows on the small arcs (`$12` chords and junction deviation); the times above include that, a real run may differ (DF1050 checks the pace at wood feeds).
- Whether 1.5–4.3 × from DF1070 holds in other materials and with other tools (the measurement is one tool, one material).
