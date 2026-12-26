# Backlog details: Toolpaths

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#toolpaths) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: what the cutter does. Do not link here from other docs: a finished item leaves this file.

## Items

### DF401

Feed by engagement on ramps and helices: at most 0.2 to 5 % of a plan, most of it full-slot cutting that must not be raised; on the offset fallback and wide Lines: no reference plan has one (measured 2026-12-13)

Before: [log](../archive/log-2026-12.md#df401-part).

### DF402

Pocket walls raised on straight light stretches (measured 2026-12-13: about 0)

Before: [log](../archive/log-2026-12.md#df402-part).

### DF416

Air-cut trimming at a through cut seen from the other face (measured 2026-12-13: no reference plan has the case)

Before: [log](../archive/log-2026-12.md#df416-part).

### DF417

Air-cut trimming for side setups (measured 2026-12-13: no reference plan has the case)

Before: [log](../archive/log-2026-12.md#df417-part).

### DF418

Trim the remaining passes; one trim shared with adaptive (measured 2026-12-13: profile roughing at most 1.3 % on one plan, 0 to 0.7 % on most)

Before: [log](../archive/log-2026-12.md#df418-part).

### DF715

A rim across a step is refused for every tool (DF709). Option: stop the bevel short of the step, that stretch stays sharp, with a note. Recommended once a real part needs it; until then break single sides

### DF716

A fillet across a slope has a step of R · tan(slope) on its uphill side: the solid is the level round moved with the edge, and the tool leaves a cove there (DF714; R2: 0.16 mm at 5°, 0.68 mm at 20°). Option: a solid tangent to the sloped face. Large (solid and ball rings); recommended once a real part needs it

### DF905

Found with DF904 (2026-12-18): step layers (sloped-floor.md#taking-the-steps-df904) left open: the feed calculator rates the V-bit for 0.2 mm while a layer takes up to ~0.5 mm of a step's corner; Add margin's search runs without layers, so it may overstate the margin; layer depth's grid allowance has a thin margin (0.25 failed)

### DF934

Left from PF7 ([proposal](../proposal-stock-and-part.md#implementation-pf7), 2026-12-19), measured with SE-d (2026-12-20): adaptive's air at cutting feed on PF7's framed pocket (745 mm against the rings' 47; 500 mm from the stock's edge) is mostly at pass **heads** (372 mm), passes curving in along an earlier pass's rim at 2–11° and already at 1.5 × feed; the tails (13 mm) are trimmed by adaptive's lead (DF261). Trimming the heads into links would make links graze (AC1's oracle) for about 2–3 % of the time; not built. Option: start a pass where its engagement first exceeds a few degrees and link to it at the link feed, with AC1's oracle relaxed to the rim's graze ([SE-d notes](../proposal-side-entry.md#se-d-implementation-notes))

### DF969

Left from DF943 (2026-12-20): a slot as wide as the tool that meets the part frame at an angle (not along X or Y) keeps its closed end there and leaves the end's corners in the part; they are reported. Run such ends past the frame too, clear of the other parts.

### DF985

User (TG #1123): more side entry and steady engagement where the stock allows, as in the last steps of the slope's roughing; start a sloped pocket at its open low side and step up through it. Design: [proposal-side-entry.md](../proposal-side-entry.md) (accepted; SE-a to SE-e built: sloped pockets' narrow levels and flat pockets open at the stock's edge enter from there, return over the retract plane, and their walls' ring cuts only the walls; framed ones from the air, rests from earlier cuts (SE-e); DF932, DF1066 done; SE-f built as OP4); DF1090, DF1081, DF1082

### DF1000

Found with DF998 (2026-12-20): a framed part's pocket stays closed at the frame wherever tabs or a skin hold the part from the opposite face, also far from any tab (its corners are reported, DF942). Open it where its reach into the waste (`openReach`) misses every tab and skin root, or they are lifted by at least its depth. Needs the reach per hold, not one height per face.

### DF1001

Found with DF998 (2026-12-20): a region facing without a part frame, a side less than its overshoot from the stock's edge, runs rows past the strip it leaves, off the stock, in air on that side. No gouge, only time and travel. `reaching` (`toolpath/keep-out.ts`) does it for framed parts; here it changes programs without a frame.

### DF1031

Left from DF1030 (2026-12-20): side passes' low returns stay over the stock area their own passes cut, so on the user's slope each one turns up and down its legs; a straight return 1 mm over the level in front would save about 11 s more (253 s to about 242 s). Option: where the workholding is modelled (keep-outs), take the air in front outside its zones as free for returns too, as SEQ3 does for entries ([low returns](../proposal-side-entry.md#low-returns-df1030))

### DF1040

Research 2026-12-20 (F4): every closed channel between D and about 2 D falls back to full-slot offset rings (`ADAPTIVE_NARROW`, `region-adaptive.ts`), so narrow slots in aluminium are cut at slot values. Trochoidal (circle-advancing) passes where adaptive cannot turn, proved with the engagement oracle. Was held back by US 7,577,490 (ACQ10), listed as expired 2026-12-17: the owner confirms its status first (TQ1). Designed and measured 2026-12-20: 3.0 % of the golden plans' time would fall back (mostly holes and pattern cells, few channels); on a 60 mm slot in 6063 with the 1/4" 1F, loops at adaptive's limit take 5–22 × the fallback (the cut wraps round the tool when the loop is smaller than it), so DF1070 and DF1071 first, trochoids (TS1) only after TQ2 and the AC3t cut.

Doc: [proposal](../proposal-trochoidal-slots.md)

### DF1044

Research 2026-12-20 (F2): adaptive stays opt-in until the AC3t test cut. Program and guide ready 2026-12-20: [ac3t-test-cut.md](../../guides/ac3t-test-cut.md), four 30 × 20 × 6 pockets in a 6063 bar at 40 %, 60 %, 60 % both ways and 80 % with the wexme 1/4" 1F, about 59 min, checked by `ac3t-test-cut.test.ts` (oracles, rates, soft limits, virtual machine). Waits for the cut and the report; then ACQ2/ACQ12.

### DF1050

Left from DF1041 (2026-12-20): the real clamp run checks the time model only at aluminium feeds (Bottom 0.9 % over its estimate), where acceleration moves the time by 2 %; the rankings of DF401, DF402, DF416–DF418, DF698 and DF1042 rest on wood feeds and short adaptive moves at the machine's 150 mm/s². Recommended: a short pace-check program in air (zig-zags, 0.1 mm segments, arcs at 2000–3000 mm/min) run to the end on the machine, and the machining seconds of stopped jobs per tool run in the log (only completed jobs log them). [Note](../../research/2026-12-20-time-model-vs-real-run.md).

### DF1060

Found with DF1044 (2026-12-20): AC3t's ladder ends at 80 %, which has the values of the 40_clamp slope roughing already rated good, so a clean cut there does not find the ceiling. If 80 % is clean: a follow-up program at 100 % (then 120 %) on the same bar, by the same test.

### DF1081

Left from SE-e (2026-12-20): a pocket open into a part frame's waste far from the stock's edge still enters its offset rings inside: a ramp in the waste along PF7's pad line, then a straight into the ring, was measured and not built (+4 to +11 %, still an entry in the metal, the same engagement; [SE-e notes](../proposal-side-entry.md#se-e-implementation-notes)). Worth it only with an order that cuts from the waste inward (rings outside-in, or side passes in the waste).

### DF1082

Left from SE-e (2026-12-20): the pieces of a rest across an earlier cut (DF995's `across`) still helix in the metal at their first level; enter each from the earlier cut as a rest in one piece now is (`beside`, [SE-e notes](../proposal-side-entry.md#se-e-implementation-notes)), and weigh it against the crossing.

### DF1086

Left from DF965 (2026-12-21): a sloped floor cut from the opposite face (DF280) counts for the tabs at its shallowest point, as every reader that ignores the slope does, so a tab where the floor lies deeper ends thicker than set by that much (never thinner). Recommended: the plane's height at the tab's root when a tab must be exact there.

### DF1154

OP5: the same choice for flat pockets, facings and rests: depth, width, entry side, order of the pieces; takes over the choice of DF1065. Measured 2026-12-22: two flat pockets of 893 s each, 8.2 m of cutting at the proven load and 8.2 m of returns at 3000 mm/min. The rest is DF1427–DF1429 (measured with OP6): order by region gave nothing

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#the-search)

### DF1155

OP6: **Optimize** on an operation: an optional longer search over generated toolpaths with progress, Cancel, the gain and Apply. Its core built 2026-12-25 (`plan.operation.optimize`, a plain search; Bayesian optimisation found no more), reviewed 2026-12-26: every offer is exported once before it counts. Median gain 21 % over 50 cases (best 45 %, none in 4), against rings at 0.4 D with AD3; over 0.5 D by default the flat pockets keep 16–18 %. Times of the planner's model, not of a machine. Left: the button, progress and result in Plan

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#optimize-op6)

### DF1156

OP7: side passes that cut both ways, so no return at all. Conventional cutting in aluminium on a light machine: only after the test cut. The returns it would save: half of the way in the pockets measured in DF1154 (8.2 of 16.4 m)

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#both-ways)

### DF1159

Left from DF1150 (2026-12-22): the time estimate behind a slope's stepdown and stepover is off by a factor of 0.3–1.7 on the test slopes (mostly the finish's step layers) and does not know slopes with walls' rings. Its choices are held against the generated time since 2026-12-22 ([how](../proposal-optimal-paths.md#checked-by-generated-time-df1159)). Left: a better estimate or a search over generated pairs (OP6), slopes with rings. Slopes with rings are measured in OP6, which searches generated pairs on request (2026-12-25)

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#depth-and-width-by-time-op1)

### DF1208

Found with DF1207's work (2026-12-22): small plans with a sloped pocket generate slower (3.4 → 16.2 s CPU), because rival toolpaths are generated to compare their times; larger plans are not slower. Recommended: find which rivals can be ruled out before generating them, or reuse them.

### DF1301

Left from DF1168 (2026-12-23): the countersink a hole makes itself, and a round mouth or groove on a user plane, have no edges in the evaluation, so they keep the old rules: a wall beside one refuses the tool (`recess`). An edge break on the same hole is cut along its edges. Looked at after DF1299: no small slice, [what it takes](../../modes/edge-chamfers.md#edges-the-evaluation-does-not-read). Recommended: countersinks first

### DF1313

Left from DF1167 (2026-12-23): a fillet made larger after a run cut it is cut in full again. Its ball or corner rounding passes all lie on the new round, but an end mill's terraces before them could skip the old one. Recommended: only when a large fillet is really cut twice

Doc: [cut-state.md](../../modes/cut-state.md#which-edges-a-run-cut-df1167)

### DF1345

Left from DF1344 and its part a (2026-12-24): beside a wall nearer to a bevelled edge than the bevel is wide, the V-bit cuts the bevel up to the wall only on straight, level stretches. Still sharp, with a finding: round corners, slopes, the few millimetres beside a wall's ends, a wall further from the edge than the cone's radius (a Ø 2 with the wall 1.5 mm off: it needs several places), and any V-bit whose flutes end at its cone. It fails safe. Recommended: round corners first.

Doc: [edge-chamfers.md](../../modes/edge-chamfers.md#up-to-the-wall)

Before: [log](../archive/log-2026-12.md#df1345-part-a).

### DF1353

Split from DF1352 (2026-12-24): the trials of the notes compare equal pockets at other places each on their own; one comparison could serve them all. Since DF1352 nobody waits for them, so it only saves CPU time.

### DF1355

User (2026-12-24): decorative facing patterns: crosshatch, concentric rings, rings that morph into the outline, perlage with the finishing end mill, brushing with a metal brush. [proposal](../proposal-facing-patterns.md) written; slices FP1–FP6 = DF1356–DF1361, accepted 2026-12-24 (FPQ1–FPQ5 answered, TG #1256). FP1 is built

### DF1367

Found with DF1359 (2026-12-24): a soft polishing point (rubber or felt, 1/8" shank) as a tool, for perlage spots pressed on instead of cut: a tool type with a face Ø and a press, no cutting feeds, low rpm, and abrasive in the notes. `FINISHES` in `finish.ts` takes it as one more tool type

### DF1368

Out of DF1360 (2026-12-24): other brushes: a tapered or a cup brush, and the small wire wheels of a rotary tool (they lie on their side and only work turning)

### DF1413

Found with DF1396 (2026-12-24), older: a bevel 3 mm wide, Ø 3 V-bit, wall 4 mm off, is refused in a new plan (`cutIntoMaterial`) but exported when a run cut it 1 mm wide before, with the same moves. Cause: with the point off the metal (DF950) the first layer goes 0.061 mm deeper than the cone is high; the check allows 0.05. The old bevel had taken that metal (replayed: 0.01 mm left), so the recut's export is right. Later layers pass up to 0.93 mm with the flutes above the cone, as DF950 intends, only with enough listed flutes. It fails safe. Recommended: end a layer where the cone is full.

Doc: [edge-chamfers.md](../../modes/edge-chamfers.md#the-point-off-the-metal-df950)

### DF1417

Found with DF1412 (2026-12-24), older: a whole edge a little wider than the V-bit's radius is refused with `cutIntoMaterial` when the listed flutes end at the cone or just above it, and exported with longer ones. Ø 3: 1.91, 2.22, 2.32, 2.42 and 2.48 mm wide with flutes of 2.12–2.92 mm. Cause, read from the refused moves: the usual levels are spaced for the bevel, then the tip offset (0.5 mm) takes the last one deeper, and its cone no longer reaches up to the floor and cusps the level above left (0.1–0.2 mm short). It fails safe. Recommended: count the tip offset in the levels' depth and ring step.

Doc: [edge-chamfers.md](../../modes/edge-chamfers.md#room-in-levels)

### DF1426

Found with DF1155 (2026-12-25): the default stepover of offset rings is 0.4 D without a reason; 0.5 D clears any outline too and the rings are rated as a full slot either way. Built and measured alone, with AD3 fixed, over 28 flat pockets: median −14 % in aluminium (−26 to +1 %), −11 % in hardwood (−19 to +1 %), six rests −16 to 0 % by their roughing pass; it leaves the same surface. Times of the planner's model, not of a machine. Then taken back to 0.4 D (2026-12-26): **waits for the user's OK**, who has proven only some aluminium parameters. The switch is `RING_STEPOVER` in `core/plan/feeds.ts` and the goldens. An entered stepover and **Optimize** may use it today

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#offset-rings-half-the-tool-apart-df1426)

### DF1427

Found with DF1155 (2026-12-25): offset rings wider than half the tool still clear plain rectangles (0.65 D) and circles (0.8 D): 11–26 % sooner than 0.5 D in three of five rectangles, 10–38 % in circles, at the same rating (planner model, measured 2026-12-25). The default stepover does not know the outline yet; **Optimize** finds them

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#optimize-op6)

### DF1428

Found with DF1155 (2026-12-25): a ramp in place of the default helix is 13–24 % sooner in pockets with several parts (island, dumbbell, L in hardwood) and small ones (planner model, measured 2026-12-25 from rings at 0.5 D). Choose the entry by time

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#optimize-op6)

### DF1429

Found with DF1155 (2026-12-25): the automatic clearing stays offset where adaptive is quicker: measured again 2026-12-26 with AD3 fixed, against rings at 0.4 D: 9–17 % in aluminium rests, 32 % in a 14 × 14 pocket, 4–6 % in two others, 13 % in one hardwood pocket; elsewhere up to twice as long. Times of the planner's model, not of a machine. The 37–42 % once named for a 50 × 9 pocket were AD3's: there adaptive falls back to the region generator's rings, 14 % quicker than 0.4 D (16 % slower than 0.5 D) only because the return half of their innermost lap cuts up to about 5 mm wide with a Ø 6 tool where 2.4 is asked for. Choose the clearing by time; decide whether those rings should hold the stepover

Doc: [proposal-optimal-paths.md](../proposal-optimal-paths.md#optimize-op6)

### DF1434

Found in the review of DF1121 (2026-12-26), on main too: an adaptive pocket that overlaps an earlier, smaller one gets no toolpath: `region2d.offset` refuses an arc whose ends are 0.0004 mm apart in radius ("an arc does not lie on one circle around its centre"). 40 × 30 at (35, 30), then 50 × 36 at (60, 30), corner radius 4, 8 mm deep (the second also at 4 mm), block 120 × 60 × 12; the other order generates. It fails safe, with the hint to change a size by 0.01 mm. Recommended: rebuild such arcs of the seed region from their ends before the offset.

### DF1436

The check at the tool's edge (DF1418) asks about the shank of V-bits only. Beside a wall deeper than the listed flutes an end mill's shank can rub at its rim without a finding. Not measured yet. Recommended: replay deep pockets and profiles with short flutes first, then ask the same question for end mills where it finds contact.

Doc: [safe-links.md](../../modes/safe-links.md#the-shank-at-the-tools-edge-df1418)

### DF1437

The generator knows the finished part only, not what an earlier operation left (a slope too narrow for its tool, a floor left in steps). 33 of 544 made-up bevels beside slopes are refused by the material check for it, and so are bevels cut by the cone's side alone. It fails safe. Recommended: give the generator the stock the operations before it leave, so that it ends the ring sooner or adds a level.

Doc: [edge-chamfers.md](../../modes/edge-chamfers.md#room-for-the-shank-beside-steps-and-slopes)

### DF1438

The refusal of a rapid or a shank in stock beside a region that no tool fits (`regionNoCut`) says "another tile or a later operation cuts it", which is wrong there. Recommended: name the region that stays uncut and what helps (a smaller tool, a slope finish).

Doc: [safe-links.md](../../modes/safe-links.md#rapids-at-the-tools-edge-df1388)

### DF1439

The V-bit's cone also widens the stock that still stands above the plane: up to 5.1 mm deep and 2.3 mm wide beside the groove (`recut-faces.test.ts`, "a deeper Line"). With the plane faced first there is no hit. Found by the overcut check, which now stops the export. Recommended: name the missing facing as the next step in the finding, and offer to add it.

Doc: [stock-model.md](../../architecture/stock-model.md#overcut-check)

### DF1445

Found with alpha TP1 (2026-12-26): a hole, circle or rectangle barely wider than its end mill now lifts out between levels, so that the chips leave. Pockets drawn as general shapes use the region generator, and whether they do the same is not checked.

Doc: [plan-v0.1.md](../../modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1)

### DF1446

Follow-up of alpha TP1 (2026-12-26): a pocket barely wider than its tool lifts between levels now, but its depth per level is not capped in metal, as the peck of a hole is.

Doc: [plan-v0.1.md](../../modes/plan-v0.1.md#a-bore-barely-wider-than-its-tool-tp1)

### DF1450

Found with alpha SL1 (2026-12-26): 1.30 mm with a Ø6 ball at 5 mm depth, since `src/core/toolpath/requests/decor.ts` insets only the contact radius. The overcut check stops the export.

Doc: [sloped-floor.md](../../modes/sloped-floor.md)

### DF1455

Suspected while building alpha SL1 (2026-12-26), not measured.

Doc: [sloped-floor.md](../../modes/sloped-floor.md)

### DF1460

Left from alpha SL10 (2026-12-26), which reports the fin: clear them as one region.

Doc: [sloped-floor.md](../../modes/sloped-floor.md)

### KI1

Feeds F10 has no published chart; power check over-estimates cone cuts (v0.4 C1)

Machine

Risk – watch in X0/X1

### KI2

`dwell` strategy for plunged chamfers (v0.4 T1)

Backlog

### KI9

Edge chamfers E4a: no corner lift at rounded or arc corners; flat patches and placed bounds ignore the mitre; `plan.design.operation.update` lacks `loops`/`cornerLift` (DF77)

Backlog with E4; args fixed in E4b

### KI10

Edge chamfers E4b: no bottom chamfer on circular through edges; flat patches and placed bounds ignore the tab gaps; the tab mask approximates the bevel end; no finding checks the flip alignment (DF78) against the width (DF77)

Backlog with E4

### KI12

`leadRadius` strategy parameter (v0.3)

Backlog

### KI14

SM-7's exit "air feed drops on DF246/DF249" is not met: the air left there is the 0.5 mm rework margin (the user's DF246 rule) and the walls pass over walls already cut, neither a band decision; the app's bands get no truth until SM-8's sequential passes ([stock-model.md § The air-feed metric](../../architecture/stock-model.md#the-air-feed-metric))

### KI15

SM-8's recut air feed: DF246/DF249/DF250 have no pass that reads the truth (added material within the allowance or only deepened). C4's enlarged pocket fell back at its loop's sharp corners; fixed 2026-12-07 by AC5's corner peeling: it runs adaptively seeded, 53.7 s against P3's 56.2 s, but its air feed rises (1,206 of 2,812 mm against 423 of 2,067 mm: stay-down links at feed count as air). A seeded adaptive rest costs one sweep of the operations before it (6 → 251 ms on the lid) ([stock-model.md § Adaptive seeding](../../architecture/stock-model.md#adaptive-seeding-sm-8))
