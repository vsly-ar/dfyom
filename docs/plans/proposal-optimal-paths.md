# Proposal: near-optimal toolpaths, slope roughing first

Status: draft (2026-12-22; OP1 to OP4 built, OP6 without its UI 2026-12-25, OQ1 to be confirmed by the user) · Request: user TG #1164 (hardening [DF1150–DF1156](archive/log-2026-12.md#df1150)) · Stage: 2a ([next.md](next.md#stages)) · Builds on: [proposal-side-entry.md](proposal-side-entry.md) (side passes, low returns), [sloped-floor.md](../modes/sloped-floor.md), [feeds-speeds.md](../architecture/feeds-speeds.md) (F14, load), [safe-links.md](../modes/safe-links.md), the [optimisation engine vision](../architecture/proposal-stock-model.md#5-optimisation-engine-vision) · Terms: [glossary.md](../glossary.md)

The user: we know the stock at any point, the tool, holder, spindle and workholding, so the app can plan close to the best path; this is the project's main selling point.

**In short.** For the measured slope the best plan is the user's first one: whole layers from the top, entered from the open low side, staying down. What was missing is the choice of layer depth and width by time, counting the V-bit finish with the roughing. That choice at the machine's proven load takes the case from about 4.7 to 2.9 minutes (estimate); staying down at the level adds a few seconds. Starting at the bottom at full height is slower there at equal cutting force, and overloads the tool 2.5 times where it is faster; in softer materials it pays ([OP4](#the-other-two-orders-op4)). An exhaustive search over a quick estimate finds the choice in under half a second; The optional longer search generates each trial; there a plain search did as well as Bayesian optimisation, which is not built ([OP6](#optimize-op6)).

## The measured case

A 45° pocket floor 6.7 mm wide and 6.7 mm deep, 40 mm long, open at both ends, falling into a deeper pocket already cut. 6063, 1/4" single-flute (Ø 6.22, 20 mm flutes, 22 mm stickout), machine 3000/3000/800 mm/min and 150/150/100 mm/s², a clamp 18 mm high about 60 mm away.

**Measured** on the exported programs of one pocket: a 0.1 mm height map of the stock as it really was, times by the app's planner model ([motion-time.ts](../../src/core/toolpath/motion-time.ts)).

| Clearing                                                        | Removed  | Cutting | Air at feed | Links and descents | Total  |
| --------------------------------------------------------------- | -------- | ------- | ----------- | ------------------ | ------ |
| As run: 0.348 mm stepdown, before DF1140                        | 0.78 cm³ | 450 s   | 140 s       | 1435 s             | 2025 s |
| The same with [DF1142](archive/log-2026-12.md#df1142) (in work) | 0.78 cm³ | 450 s   | 140 s       | 469 s              | 1059 s |
| Automatic: 1.39 × 0.385 mm at 877 mm/min                        | 0.65 cm³ | 94 s    | 29 s        | 214 s              | 337 s  |
| **The same with DF1142: the baseline here**                     | 0.65 cm³ | 94 s    | 29 s        | 100 s              | 223 s  |
| The slope finish after it (V-bit, 12 rows)                      | –        | 26 s    | –           | 30 s               | 56 s   |

- **There was less metal than thought.** The first evaluation gave 2.8 cm³; it counted the neighbouring pocket, already cut, and the faced 0.4 mm as metal. The slope's whole prism is 0.9 cm³. The run removed 23 mm³/min on average.
- **The floor for the time.** At the rate proven on this machine (1.90 × 0.56 mm at 761 mm/min, 809 mm³/min) 0.65 cm³ takes 48 s of pure cutting. The automatic values remove 58 % of that rate: an adaptive pass in metal starts at half load until a proven preset exists ([ACQ1](proposal-adaptive-clearing.md#load-slider-acq1)).
- **The walls pass cost another 63 s** in the program that ran: one 31 mm straight at 29.7 mm/min along the slope's foot, where no wall stands. At the automatic stepdown it is already empty.
- The real run took about 32 min, but with the feed override changed on the way, so it does not calibrate the model.

## What exists, what is missing

| Part                | Exists                                                                                                                                                                                                                                                | Missing                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Slope levels        | [`slopeRoughRequest`](../../src/core/toolpath/requests/slope.ts): levels at the calculator's stepdown, top down                                                                                                                                       | A stepdown chosen by time, with the finish counted; another order                                                    |
| Side passes         | [`side-passes.ts`](../../src/core/toolpath/side-passes.ts): bounded load, one way, from the open side; [`slope-beside.ts`](../../src/core/toolpath/requests/slope-beside.ts): into an earlier cut                                                     | A pair of depth and width other than the calculator's one; both ways                                                 |
| Links               | Low returns, proven 1 mm over the ground ([DF1030](proposal-side-entry.md#low-returns-df1030)), round corners and away from clamps (DF1142, in work); adaptive's stay-down links ([`region-adaptive.ts`](../../src/core/toolpath/region-adaptive.ts)) | Side passes that stay at the level; levels joined without a lift (DF1144, filed with DF1142); low slope finish links |
| Stock state         | The truth before an operation ([stock-model.md](../architecture/stock-model.md)), [`slope-truth.ts`](../../src/core/toolpath/slope-truth.ts), [`adaptive-seed.ts`](../../src/core/stock/adaptive-seed.ts)                                             | Nothing for this stage                                                                                               |
| Holder, workholding | [`holder-stock.ts`](../../src/core/plan/holder-stock.ts), [`clearance.ts`](../../src/core/stock/clearance.ts), [`workholding/check.ts`](../../src/core/plan/workholding/check.ts): checks on finished toolpaths                                       | Used while choosing: the reach as a limit, a refused candidate replaced by the next                                  |
| Cutting values      | [`suggest.ts`](../../src/core/feeds-speeds/suggest.ts) `adaptiveMill`: one pair at equal mean force (F14), long-stickout derate                                                                                                                       | The whole equal-force curve as choices; a limit on the peak force per tooth                                          |
| Time                | `PlannerTimer`: acceleration, junctions, look-ahead, serial link                                                                                                                                                                                      | One cost over roughing, walls, finish, links and tool changes                                                        |
| Choosing by time    | Single cases: side passes or adaptive ([DF1065](proposal-side-entry.md#wide-open-pockets-df1065)), a bigger roughing tool ([rough-suggestion.md](../modes/rough-suggestion.md))                                                                       | One chooser for all of them                                                                                          |

## Roughing a slope: the candidates

Common to all: levels end at the slope plus its leave (as [today](../modes/sloped-floor.md#roughing-stepped-levels)); the entry is sideways from air or an earlier cut where a side is open, else helix or ramp as now; climb; the feed is the slot's × chip thinning at the pass's width; workholding, tabs and frames as now.

### A. Layers from the top (the user's offset order; recommended default)

1. Split the depth into `n` **equal** levels; `a_p = depth / n`.
2. Each level is cleared whole, from its open side towards the slope, in passes at most `a_e` wide, evenly spread. Then the next level.
3. `a_e` and `a_p` are any pair within the [limits](#hard-limits), not only the calculator's one. F14 gives the deepest `a_p` for an `a_e` of up to 0.5 D; wider than that, offset rings as today.
4. No level without a way in from the side is cut by side passes; it falls back as now.

### B. From the deepest layer up, at full height (the user's adaptive order)

1. Reach = min(flute length − 0.5 mm, the depth at which the holder or a wider shank would meet stock or workholding).
2. Block 1 goes down to the reach, or the slope's lowest point + leave. It is cut from its open side to the slope in passes of full height, as wide as the force allows **at that height**.
3. Move up one step `s`; the region now reaches farther uphill. Repeat to the top.
4. Then the next block, one reach deeper.
5. Offered only when the low side is open to the block's full depth (a closed one needs a helix at full depth), and never where [side entry forbids it](proposal-side-entry.md#stepping-up-the-slope).

### C. Bulk first, then the steps (the user's alternative)

1. Layers as A at a large `a_p`, while a strip is at least one `a_e` wide.
2. Then on each step, from the bottom up, `m − 1` smaller levels, so that the finish meets steps of `a_p / m`. This is SE-f of side entry, chosen by the same cost.

### Which one is best here

**Estimates** from a throwaway model of the slope's section: straight passes, the app's planner timer, links staying at the level. It gives 177 s where the exported program takes 223 s and 283 s where it takes 337 s, so real programs should take 1.2–1.26 × these. "Force" is the mean force against the proven values.

| Roughing, load as proven                     | Passes | Force | Roughing | + V-bit finish | Sum       |
| -------------------------------------------- | ------ | ----- | -------- | -------------- | --------- |
| A, the calculator's pair: 1.90 × 0.56 mm     | 16     | 0.94  | 88 s     | 70 s           | 158 s     |
| **A, best pair: 1.07 × 1.43 mm, 518 mm/min** | 13     | 0.98  | 95 s     | 42 s           | **137 s** |
| C, best: 2.14 × 0.44 mm, each step halved    | 21     | ≤ 1   | 105 s    | 42 s           | 147 s     |
| B, equal force, steps of 1.6 mm              | 28     | 0.97  | 113 s    | 56 s           | 169 s     |
| B, 0.56 mm wide at full height               | 9      | 2.4   | 52 s     | 56 s           | 108 s     |

- **Why B loses.** At equal mean force the removal rate is the same at any depth, but the deep pass must be so narrow (0.13 mm at 4.8 mm) that there are twice as many, each with its return. Even then the peak force per tooth is 2.2 × the proven one, since one flute hits along the whole height. Kept wide, it is 2.4–2.7 × over in mean force. This agrees with the [earlier measurement](proposal-side-entry.md#stepping-up-the-slope) on another slope.
- **When B wins:** the whole height fits in the rated stepdown at a useful width (shallow slopes), or a real cut proves deeper values. It stays a candidate, so it is then taken by itself.
- **Why wide and shallow wins.** The best pair has fewer passes, lower peak force per tooth (0.56 ×), and leaves 1.07 mm steps, which the V-bit takes in 3 layers instead of 5. It meets the material at 57° instead of 35°, untested on this machine ([OQ1](#questions-for-the-user)).
- **A wider slope** (15 mm, same model): A 596 s, C 637 s. A again.

### The walls pass

- **Left out** on every edge of a level that is the slope's own step, or that opens into air or an earlier cut. The slope finish takes the allowance left there; its layers already [measure what stands](../modes/sloped-floor.md#taking-the-steps-df904).
- **Kept** along the pocket's vertical walls: the V-bit stays its radius away from them and cannot finish them.
- **Kept** on a slope without a slope finish pass, as the last cut on its steps.
- A walls pass left with no run writes nothing, no section either.

**Built 2026-12-22 (DF1152)**, rules in [sloped-floor.md § Walls only at walls](../modes/sloped-floor.md#walls-only-at-walls-df1152). Two things differ from the above. The clearing cuts the steps, so nothing is left to the slope finish that it did not have before. And beside real walls the ring is split only where that saves time: always splitting made closed slopes up to 7 % slower, by a plunge per run.

Clearing time on test slopes 90 mm long (hardwood, Ø 6, open at the low side and both ends), the finish unchanged in time and layers:

| Slope      | Adaptive    | Offset      |
| ---------- | ----------- | ----------- |
| 15 mm, 45° | 137 → 118 s | 276 → 201 s |
| 12 mm, 45° | 52 → 47 s   | 207 → 162 s |
| 9 mm, 30°  | no ring     | 72 → 55 s   |

The measured case gains nothing: [DF1110](../modes/sloped-floor.md#beside-an-earlier-cut-df1110) had already taken the ring away there, and its programs are the same byte for byte. The header line of the empty walls section went later (DF1160).

### What is left for the finish

The leave (0.2 mm normal) plus steps of at most `a_p` (A) or `a_p / m` (C). The V-bit's layers per row are `⌈(step + leave / cos θ) / c⌉` with `c` its [layer depth](../modes/sloped-floor.md#taking-the-steps-df904), 0.5 mm here. Roughing and finish are therefore always timed together.

## Links: when the tool must lift

The rule: **no lift while the next start can be reached over ground this operation has cut.**

| Situation                            | Link                                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next pass of the same level, one way | Back along the lane of the pass **before** (one width clear of the fresh wall), 0.2 mm up (`LINK_LIFT`), fed at the X/Y maximum. A level's first pass: its own lane |
| Next level down                      | The same way back, then straight down beside the cut at the plunge feed, one stepdown only                                                                          |
| Next level up (B, C)                 | Up in the lane, then as the first row                                                                                                                               |
| Both ways                            | No return: step over in the air and cut back                                                                                                                        |
| Slope finish rows                    | One way stays ([DF982](../modes/sloped-floor.md#one-way-climb-df982)); back over the row's own lane, 1 mm up instead of the retract height                          |
| The proof fails                      | As now: [1 mm over the ground](proposal-side-entry.md#low-returns-df1030), else the retract height, else the clearance height near workholding                      |

**Unknown clamps stay respected.** Outside the stock the tool goes only where a fed move of this operation has been ([rule](../modes/safe-links.md#clamps)). A pass's own lane, with its run-out, is such ground, so the rule costs no lift inside a level. A new level's column is new ground below the last depth: fed, never rapid.

**Where "no retracts" cannot hold:**

- between places separated by standing metal: two pockets, islands, tabs, a wall between two pieces of a level;
- a closed region: one way in from the top per region, then it stays down;
- where a through cut freed a piece that may have moved;
- where the way round in cleared ground is longer than lifting (chosen by time);
- at the start, the end, a tool change and any pause.

One-way cutting also keeps its **return**, down or not: about 1.3 s for a 47 mm lane here, set by the machine's 3000 mm/min. Only fewer passes or cutting both ways removes it.

### Both ways

Full-width conventional returns would cut the best pair's roughing from 93 to 79 s; returns at half width, adaptive's own rule ([ACQ12](proposal-adaptive-clearing.md#questions-for-the-user)), only to 90 s (estimates). Conventional cutting pushes a light router's tool about in aluminium. So: a candidate only after the test cut of [DF1044](hardening.md#open-items).

## Cost and limits

### Cost: seconds, nothing else

`T = planner time of roughing + walls + slope finish, links included + 60 s per extra tool change` (`TOOL_CHANGE_SECONDS`). Acceleration, junctions and the serial link come from `PlannerTimer` with the machine's own values. Equal within 1 %: fewer lifts, then lower peak force, then the calculator's own pair. No weights to tune, and a safety limit is never traded for time.

### Hard limits

A candidate that breaks one is dropped, whatever its time. Cheap tests first:

| Limit                                                                                 | Source                                                                                                                | Tested               |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Mean force `a_e · a_p · fz` ≤ the rating at the pass's load; power                    | F14, F7                                                                                                               | Before generating    |
| **New:** peak force per tooth `a_p · h_max` ≤ the rating's, × the long-stickout share | the proven or calculated pair; [stickout derate](../architecture/feeds-speeds.md#long-stickout-hardening-df877-df884) | Before generating    |
| Chip not under the rubbing limit; feed ≤ machine and tool                             | calculator                                                                                                            | Before generating    |
| `a_p` and the wall beside the tool ≤ flute length − 0.5 mm; holder and shank reach    | tool, holder                                                                                                          | Before, and on moves |
| Engagement ≤ the pass's own limit along the whole path                                | side passes, adaptive                                                                                                 | While generating     |
| No gouge, no rapid in or beside material, nothing left standing                       | material check                                                                                                        | On the toolpath      |
| Holder and spindle against stock and workholding                                      | [tool-holder.md](../modes/tool-holder.md)                                                                             | On the toolpath      |

**Rigidity.** The app knows no stiffness of the machine, and a deflection model stays [out of scope](proposal-adaptive-clearing.md). A proven pair is the measurement that counts: with a preset of provenance `proven` for the tool, material and machine, its forces are the rating; without one the rigidity preset and the load slider are, as now. The search moves along the rating, never over it.

## The search

**What is searched**

| Choice                              | Values                                | From  |
| ----------------------------------- | ------------------------------------- | ----- |
| Order                               | A, B, C                               | OP4   |
| `a_e`                               | 0.03–0.5 D in 0.01 D                  | OP1   |
| Levels `n`, split `m`               | every count the limits allow; `m` 1–4 | OP1/4 |
| Links                               | the shortest proven one, no search    | OP2   |
| Entry side, direction of the passes | each open side                        | OP5   |
| Order of the pieces                 | nearest first, then 2-opt             | OP5   |
| Roughing tool                       | the tools the plan already allows     | OP6   |

**Which method.** Tried on the case's two main choices (1347 allowed pairs, one within 3 % of the best; 30 runs each):

| Method                     | Result                                                           | Good for                                                         | Weak at                                                                                             |
| -------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Enumeration on an estimate | The best, always, all 1347 in 0.4 s                              | Few choices, a quick estimate                                    | Trusts the estimate's ranking; grows with every added choice                                        |
| Branch and bound           | Not tried                                                        | Many orders, with a tight lower bound (volume ÷ rate)            | Here links decide, and the bound ignores them                                                       |
| Local search with restarts | After 60 trials still 56 % off (median)                          | Orders and entry sides (2-opt)                                   | Depth and width: whole pass counts make steps it gets stuck on                                      |
| Random                     | After 60 trials 10 % off                                         | A yardstick                                                      | –                                                                                                   |
| Bayesian optimisation      | **After 20 trials the best (median), 9 of 10 runs within 4.3 %** | Expensive trials: a generated and checked toolpath takes 0.6–6 s | Needless while an estimate takes 0.3 ms; orders and entry sides fit it badly; more code to maintain |

**Recommended:**

1. **Always on: enumerate on the estimate, generate the winner.** The estimate counts passes from each level's region (area, farthest distance from what stands), so it works for any outline. If the toolpath breaks a limit, the next one is taken, at most 3, then today's pair. It never gives a slower path than today's pair by the same estimate.
2. **On request: the longer search** (as planned; what was measured and built is in [Optimize](#optimize-op6)). It generates real toolpaths and times them. It starts with the estimate's best eight, then Bayesian optimisation proposes the next trials for depth, width and split, and 2-opt handles orders. It ships with that part only if it beats "the estimate's next best" on the reference parts at the same number of trials; the user's idea is sound, and this is where it can earn its place.

**Behaviour**

- **Deterministic.** Same input, same result: fixed order, ties by rule, the random seed from the input's hash. The budget counts **trials**, not seconds, since seconds depend on the computer.
- **Budget.** The automatic choice at most 0.5 s per operation. The longer search 40 trials by default (about 0.5–4 min at 0.6–6 s each, estimate), shown with a time beforehand.
- **Cancel.** `Steps` between trials ([workers.md](../architecture/workers.md#abort-and-pause)); the best so far can still be applied.
- **Cache.** Trials go through the [toolpath cache](../architecture/workers.md#toolpath-cache) by input hash, under a trial plan's key as [roughing suggestions](../modes/rough-suggestion.md#generating-the-best-one) do.
- **Entered values win.** A stepdown, stepover or order the user entered is fixed; only the rest is searched. [DF1143](../modes/plan-v0.1.md#a-slow-stepdown-df1143)'s hint tells the user what an entered stepdown costs.
- **Start and gain.** Automatic values say why in their (i): "Fastest of 1347 within the load". **Optimize** on an operation starts the longer search as a job with progress and Cancel. The result reads **2 min 54 s → 2 min 31 s** with **Apply** and the reasons (passes, lifts, load) behind (i). Apply stores the chosen values on the pass, one undo step, so later generations need no search.
- **Agents:** [a job of its own](#optimize-op6), not listed in `tools/list`.

## Depth and width by time (OP1)

Built 2026-12-22 (DF1150): `core/feeds-speeds/slope-time.ts` (estimate and search), `core/plan/passes/slope-pair.ts` (which slopes, and the finding), `pairedFeeds` in `core/plan/evaluate.ts`.

- **Estimate.** Seconds of the side passes per level (cut, return, step over, plunge) plus the slope finish's rows in its step layers. The levels are counted as the generator counts them, over the opened region.
- **Pairs tried.** Stepovers from the rated one to 0.5 D in 0.01 D; for each the deepest stepdown of equal mean force (F14), never deeper than the rated one, and up to 8 more levels. The feed follows chip thinning (F3), so depth, mean force and chip stay within the rating.
- **Auto mode, no applied preset:** the fastest pair is used if the estimate says it saves at least 10 %, and if the calculator, rating it again, brings no new warning. An entered stepdown or stepover stays and only the other is chosen; with an entered feed rate nothing is chosen. The derivation gets a step `slopeTime`.
- **Proven preset:** its pair stays. A faster pair of the same mean force is only offered, as the info finding `pairFaster`, marked as not tested on this machine, once its generated time is known to save 10 % ([below](#checked-by-generated-time-df1159)); the user takes it with one click ([OQ1](#questions-for-the-user)). Other presets stay without a note.
- **Which slopes.** Only where side passes do all of the clearing: an axis-aligned rectangle that runs out of the stock at both ends and falls, all along, into a flat pocket cut before it and at least as deep, in a strip too narrow for adaptive; a plain flat end mill; no roughing pass, tile or tilted plane. Elsewhere the walls' rings take most of the time (OP3, DF1152) and pairs chosen by this estimate were up to 3 times slower when generated, so nothing is chosen there.

**The measured pocket, generated** (clearing + slope finish, minutes; no rapid through metal, none below the stock bottom):

| Pair                                                         | Advanced user on   | Off                |
| ------------------------------------------------------------ | ------------------ | ------------------ |
| Calculator's, 1.45 × 0.39 mm at 877 mm/min (auto, no preset) | 2.53 + 0.76 = 3.29 | 2.76 + 0.84 = 3.60 |
| Proven, 1.90 × 0.56 mm at 761                                | 1.67 + 0.76 = 2.43 | 1.81 + 0.84 = 2.65 |
| Offered beside it, 1.22 × 1.18 mm at 555                     | 1.56 + 0.75 = 2.31 | 1.86 + 0.84 = 2.70 |
| 1.07 × 1.43 mm at 518 (this proposal's best before OP2)      | 1.98 + 0.58 = 2.56 | –                  |

The gain is the proven load, not the choice: since [OP2](proposal-side-entry.md#staying-down-df1151) a pass costs little beside its cut, so in auto mode no pair saves 10 % here and the calculator's stays. The offered pair was generated at a plunge of 106 mm/min, the preset's row at 152; at 106 the proven pair takes 2.71 minutes with the setting off, so there the offer saves nothing.

**How good the estimate is.** On the measured pocket generated ÷ estimated is 0.94–1.05 (eight pairs). The target of 15 % is **missed** on the test slopes (4–9 mm wide, 20–60°, aluminium and hardwood): 1.06–1.58 in aluminium and 0.32–1.72 in hardwood, mostly because the finish's step layers depend on the steps' real shape. On the 14 of them that were generated no pair used was slower than the calculator's, but in hardwood the pairs promised to save 46–74 % and saved 3–30 %. That is a sample, not a proof. So no finding names an estimate ([below](#checked-by-generated-time-df1159)). Left: the estimate itself (DF1159).

### Checked by generated time (DF1159)

Built 2026-12-22: `core/plan/slope-suggestion.ts`, on the pattern of [rough-suggestion.md](../modes/rough-suggestion.md#generating-the-best-one).

- **The other pair is generated too.** `plan.toolpath.generate` ends with a trial plan for each slope with two pairs (at most 6 per job): the offered pair beside a proven preset's, the calculator's own beside the one auto mode chose. Clearing and slope finish are generated as if the user had entered the values.
- **Findings** (`plan.check`, info), only when both are generated and the other pair saves at least **10 %** of clearing and finish together: `pairFaster` (the offer) and `pairSlower` (auto mode's choice is slower than the calculator's own pair). **Use this cut** enters the values on the clearing pass, one undo step.
- **Offset rings against adaptive clearing** (DF1162): a slope cleared by offset rings gets a trial with adaptive clearing, its other values as they are. `slopeAdaptive` at the same 10 %; **Use adaptive clearing** sets it on the pass.
- **Advanced user** is known: the times are read from the toolpath cache, which keeps each mode's toolpaths apart. After a switch nothing is said until the plan is generated again.
- **Never swapped by itself.** Auto mode's pair stays until the user takes the other one: a plan's inputs must not depend on what happens to be cached, else the same project would give another program after a restart, and a stopped run could not go on by line.

On the test slopes the estimate offered another pair beside 18 of 25 proven presets; generated, 12 of them were slower and one saved 10 %. On the measured pocket the offer is 1 % slower with **Advanced user** on and 3 % slower with it off (its mirrored twin: 3 % and under 1 % faster), so it is not shown; the trials take about 1 s of a generation of 22 s.

## The other two orders (OP4)

Built 2026-12-23 (DF1153): the candidates in `slopePairs` (`core/feeds-speeds/slope-time.ts`), the levels in `upward` of `slopeRoughRequest` (`core/toolpath/requests/slope.ts`), cut by the side passes that existed. `CuttingParams.stepUp` carries the order.

- **One mechanism for B and C.** The slope gets levels at a fine step. They are grouped into layers no deeper than the stepdown; each layer is cut at its deepest level first, then step by step up the slope, every pass from the layer's top. One layer is B; several are C, layer by layer. This takes in SE-f of [side entry](proposal-side-entry.md#slices).
- **Limits.** A layer is never deeper than the rated stepdown at its stepover (F14), the flutes less 0.5 mm, or the depth the tool goes before its holder meets the face. So B is not cut at full height over the rating ([OQ3](#questions-for-the-user)): a slope deeper than the rating gets layers. A place the side passes cannot reach is still cut by rings at the slot's depth.
- **Where.** The slopes OP1 times, so never with a closed low side. If a level turns out to have no cleared area beside it, the toolpath falls back to whole levels.
- **Taken** in auto mode when the estimate gains at least **16 %** on the fastest pair in whole levels. The margin comes from the first 75 cases below: at 10 % two of them were up to 6 % slower when generated, with estimated gains of 10 and 15 %.
- **Entered values and presets** keep whole levels, and an offered pair is one in whole levels.

**Measured** on generated toolpaths (clearing + slope finish; Ø 6 flat, slopes 4–12 mm wide at 5–60°, 80 mm long, five materials), against the fastest pair in whole levels:

| Slopes                                       | Taken | Time of those, whole levels → up | Each                 |
| -------------------------------------------- | ----- | -------------------------------- | -------------------- |
| 75, the margin set on them                   | 46    | 8985 → 7087 s (−21 %)            | 1–39 % less          |
| The same 75, **Advanced user** on            | 46    | 8608 → 6741 s (−22 %)            | 1–42 % less          |
| 70 others                                    | 18    | 2385 → 1940 s (−19 %)            | 1–33 % less          |
| 60 others, **Advanced user** on              | 42    | 7598 → 6110 s (−20 %)            | 3–42 % less          |
| 10 beside a proven preset's pair (not built) | (10)  | –                                | 8 slower, up to 82 % |

| Hardwood slope                | Whole levels                | Up the slope                                      |
| ----------------------------- | --------------------------- | ------------------------------------------------- |
| 8 mm at 20°, from 0.5 mm deep | 0.50 × 2.94 mm: 58 + 106 s  | one layer, 5.37 × 1.86 mm, steps 0.50: 25 + 106 s |
| 12 mm at 30°, from 3 mm deep  | 0.92 × 3.00 mm: 140 + 182 s | 3.60 × 3.00 mm, steps 0.92: 81 + 182 s            |

- **What gains:** soft materials, where the rated stepdown is several times the step the finish wants: the full depth goes in few passes and the steps stay low. No rapid went through material (0.2 mm height field, every case).
- **What does not:** aluminium. Its rating is near the step already, so one of its slopes took the order (12 mm at 5°, 500 → 383 s). A near copy of **the measured pocket** (6.7 mm at 45°, a Ø 6 tool) stays on whole levels in auto mode; a proven load keeps them always.
- **A proven preset's pair** has a narrow stepover: the steps up are many thin passes and the estimate promised 16–66 % where 8 of 10 were slower. So it is not tried there.
- The gains are planner-model times, not cuts.

**The toolpath's key (DF1243).** The pair and the order also follow the feeds of the slope finish, which the clearing's `inputHash` did not hold: after a change of the finish's feed alone the old clearing could be served from the cache. The chosen cut is now part of the key.

Tests: `slope-time.test.ts`, `passes/slope.upward.test.ts`, `passes/slope-pair.test.ts`.

## Flat pockets by time (DF1177)

OP5's first part: the same choice for a **flat pocket cleared adaptively**. A wider cut in shallower levels of the same mean force needs fewer passes, so fewer ways back, and a thicker chip share per turn.

**Measured** on generated toolpaths with acceleration, pairs of equal mean force and chip, one flat end mill Ø 6.22 in aluminium, two pockets with an entry and walls each:

| Stepover | 23 × 60 mm, open into the waste | 13.8 × 13 mm, closed |
| -------- | ------------------------------- | -------------------- |
| before   | 2361 s (0.09 D)                 | 1194 s (0.06 D)      |
| 0.16 D   | 1830 s                          | 901 s                |
| 0.23 D   | **1704 s**                      | **805 s**            |
| 0.26 D   | 1897 s (one level more)         | 884 s                |
| 0.32 D   | 1974 s                          | 881 s                |
| 0.40 D   | 2934 s                          | 923 s                |
| 0.50 D   | 3579 s                          | 1174 s               |

Over 0.3 D the passes of an open pocket lose the wall and end early. On 63 more cases (rectangles, open pockets and circles at several starting loads, aluminium and hardwood, 4 to 10 mm deep, Ø 6) the rule below took 61 % of the time of the starting pairs in total, 1.3 % over the best pair of each, and no case was slower. Circles of Ø 18 to 30 mm were slower beyond 0.16 D.

**Rule** (`core/feeds-speeds/flat-time.ts`, read from the plan by `core/plan/passes/flat-pair.ts`):

- **The time** of a pair is proportional to `levels / a_e · (1 / feed + the way back)`; the way back counts the machine's fastest feed and its acceleration over a pass of 2 D. The pocket's area falls out. The depth starts at the stock's face where the pocket opens into the waste round the part: a facing of the part leaves that waste standing.
- **The pairs tried:** stepovers from the rated one up to 0.26 D in a rectangle, 0.16 D in a round pocket or any other outline. The stepdown is the deepest of the rated mean force (F14) and never deeper than rated; the feed keeps the rated chip (F3).
- **Taken** when the estimate saves at least 10 %. Only the stepover is set; the calculator rates stepdown and feed at it with every limit (power, stickout, flute length). A pair that brings a new warning is not taken.
- **Not touched:** an entered or locked stepover, an entered feed, the pair of a preset. A proven preset's pair stays and the quicker one is offered; auto mode's choice is held against the calculator's own pair. Both are said only at 10 % of [generated time](#checked-by-generated-time-df1159), and only where the pocket cuts for a minute or more: comparing generates the pocket once more.
- **Not timed:** steel (a wide cut heats the edge), passes both ways, a corner radius, a clearing after a roughing pass.

Tests: `flat-time.test.ts`, `passes/flat-pair.test.ts`.

## Narrow facing rows (DF1178)

A facing's rows after the first cut no wider than the stepover, as adaptive clearing does. With a stepover entered under half the tool the feed was already raised for the thin chip (F3), but the depth stayed the slot's: a measured facing (aluminium, 0.4 mm deep, rows 0.18 D apart) took two levels for a rated 0.38 mm.

**Rule** (`boundedRows` in `core/plan/feeds.ts`; `cutting.firstRowStepdown` in the facing generators):

- **Which:** a facing cut **One way** in climb, over a whole face, a band or a rectangle; its stepover entered and under 0.5 D; stepdown and feed the calculator's. Entered values and presets stay. Zigzag stays as it is: half its rows cut conventional, which waits for the test cut (DF1156).
- **Depth:** F14 at the entered stepover, with every limit adaptive clearing has (power, stickout, flute length); in a metal without a level of its own at adaptive's start load of 50 %. Never less than before; not taken when it brings a new warning.
- **The first row** has material on its whole width, so it is a slot: it is cut in steps of the slot's depth down to the level before the other rows follow. Feed by engagement (DF165) already gives it the slot's feed.
- Where rows are not all bounded (around workholding, a region with inner sides or gaps) the whole facing keeps the slot's depth.

Tests: `narrow-rows.test.ts`.

## Slots and small helices: nothing to gain within the rating

Looked at 2026-12-22 for OP5, no code:

- **A helical bore with a small tool** (Ø1.55 mm in aluminium). The centre's feed is already the full planned chip at the wall ([F13](../architecture/feeds-speeds.md#small-tool-bores-hardening-df166)), and the pitch (about 0.15 mm per turn) is above the depth the same tool is rated for in a slot (about 0.1 mm). Faster or steeper is over the rating.
- **A profile in a full-width slot.** Its 28 equal levels of 0.364 mm use the rated slot depth of 0.373 mm, with no thin extra level. Time comes only from air ([DF1179](../architecture/stock-model.md#profiles-and-cuts-of-another-setup-df1179)), a higher proven rating, or a wider slot cut from the side, which is parked under [TQ1](proposal-trochoidal-slots.md#questions-for-the-user).

## Offset rings half the tool apart (DF1426)

**Decided 2026-12-26: the default stays 0.4 D.** Measured for OP6: 0.4 D has no reason. Half the tool is the widest step that clears any outline ([plan-v0.3.md](../modes/plan-v0.3.md)), and the rings are rated as a full slot whatever their stepover, so a wider step costs no rated load, only fewer rings. It has not been cut: the user has proven only some aluminium parameters.

**The switch:** `RING_STEPOVER` in `core/plan/feeds.ts`, 0.4 today. At 0.5 the default stepover of offset rings, in pockets and widened slots, is half the tool; with a corner radius the flat part, 0.4 D at least (`offsetStepover`). A feed level never raises it over half the tool. Presets, entered values, facings and adaptive clearing are not touched. With the switch go the goldens of default pockets and the default in [plan-v0.1.md](../modes/plan-v0.1.md#pocket-offset-clearing).

| 14 flat pockets a stock, Ø 6 | Median | Best  | Worst |
| ---------------------------- | ------ | ----- | ----- |
| Aluminium                    | −14 %  | −26 % | +1 %  |
| Hardwood                     | −11 %  | −19 % | +1 %  |
| Aluminium rests (3)          | −14 %  | −16 % | 0 %   |
| Hardwood rests (3)           | −8 %   | −11 % | 0 %   |

Times of the planner's model, not of a machine; with [AD3](#narrow-pockets-ad3) fixed, which only moves the 50 × 9 pocket (−24 % before). A rest gains by its roughing pass with the larger tool, which has the same default.

In the tests of real cases: the user's aluminium pocket 2249 → 1919 s, with a lobe and an island 2526 → 2059 s, and the cavity of [rough-suggestion.md](../modes/rough-suggestion.md) with its Ø 1/8" tool alone 4550 → 3627 s.

A 60 × 40 and a 40 × 23 mm pocket leave the same surface as at 0.4 D on a 0.1 mm height field, and no rapid meets material. Tests: `optimize-job.test.ts`, `feeds.test.ts`.

## Narrow pockets (AD3)

A rectangle pocket too narrow for the helix cut its middle two and a half times a level before its rings ([the fix](../modes/plan-v0.1.md#the-middle-of-a-narrow-pocket-ad3)). Times of the planner's model, not of a machine: Ø 6 end mill, 5 mm deep, clearing and walls, in seconds. "Adaptive" falls back to the region generator's rings (\*) where its spiral does not fit.

| Pocket (mm) | 0.4 D before | 0.4 D now | 0.5 D before | 0.5 D now | Adaptive |
| ----------- | ------------ | --------- | ------------ | --------- | -------- |
| Aluminium   |              |           |              |           |          |
| 50 × 9      | 598          | 313       | 453          | 232       | 269\*    |
| 70 × 7      | 547          | 250       | 547          | 250       | 329\*    |
| 70 × 8      | 597          | 293       | 597          | 293       | 361\*    |
| 70 × 9      | 825          | 421       | 633          | 309       | 366\*    |
| 70 × 10     | 856          | 446       | 853          | 446       | 371\*    |
| 70 × 11     | 888          | 450       | 885          | 450       | 376\*    |
| 70 × 12     | 694          | 694       | 687          | 687       | 618\*    |
| 70 × 14     | 948          | 948       | 711          | 711       | 1210     |
| Hardwood    |              |           |              |           |          |
| 50 × 9      | 31           | 20        | 31           | 20        | 28\*     |
| 70 × 7      | 23           | 18        | 23           | 18        | 11\*     |
| 70 × 9      | 25           | 18        | 25           | 18        | 23\*     |
| 70 × 10     | 32           | 25        | 25           | 18        | 23\*     |
| 70 × 11     | 32           | 25        | 32           | 25        | 22\*     |

What the region generator's rings still gain at 9–12 mm comes from the return half of their innermost lap, which cuts wider than the stepover (up to about 5 mm where 2.4 is asked for), not from adaptive clearing. That is open in DF1429.

## Optimize (OP6)

### Measured first

50 cases on the 3000/3000/800 mm/min machine, end mill Ø 6 (rests Ø 4 after Ø 6), auto mode: 28 flat pockets (closed, round, open, L, island, dumbbell), 6 rests, 16 slopes with their V-bit finish, half in aluminium and half in hardwood. Times are generated toolpaths by the planner model: roughing, clearing, walls and slope finish. A grid of 72 to 178 toolpaths per case stands for the best there is. No case was cut. Measured again 2026-12-26 against the automatic choice as it is: rings 0.4 D apart, with [AD3](#narrow-pockets-ad3).

| Gain of the built search, median / best                                   | Aluminium   | Hardwood    |
| ------------------------------------------------------------------------- | ----------- | ----------- |
| Flat pockets (28)                                                         | 29 % / 45 % | 26 % / 33 % |
| of it beyond [0.5 D](#offset-rings-half-the-tool-apart-df1426) by default | 16 % / 38 % | 18 % / 24 % |
| Rests, roughing included (6)                                              | 13 % / 17 % | 0 % / 0 %   |
| Slopes open at a side (10), from the rings                                | 38 % / 42 % | 25 % / 38 % |
| Slopes closed all round, rings (6)                                        | 13 % / 16 % | 4 % / 16 %  |
| **All 50**                                                                | 21 % / 45 % | (both)      |

Each cause alone, over the 14 + 14 flat pockets (median; best to worst):

| Alone                             | Aluminium            | Hardwood              |
| --------------------------------- | -------------------- | --------------------- |
| AD3, at 0.4 D                     | only 50 × 9: −48 %   | only 50 × 9: −36 %    |
| AD3, at 0.5 D                     | only 50 × 9: −49 %   | only 50 × 9: −36 %    |
| Rings at 0.5 D (DF1426), with AD3 | −14 % (−26 to +1 %)  | −11 % (−19 to +1 %)   |
| Adaptive (DF1429), with AD3       | +3 % (−32 to +103 %) | +29 % (−13 to +104 %) |

"Adaptive" is at its automatic values. In aluminium it is quicker in 14 × 14 (−32 %), 50 × 9 (−14 %, but there it is the region generator's rings, and 16 % slower than rings at 0.5 D), Ø 25 (−6 %), 60 × 40 (−4 %) and the three rests (−11, −17, −9 %); in hardwood in 60 × 40 (−13 %) and a dumbbell (−4 %).

Open slopes gain most because the default clearing is rings; the note [`slopeAdaptive`](#checked-by-generated-time-df1159) already offers adaptive there. With adaptive entered, the search still found 0–12 % (2026-12-25).

Over the 28 flat pockets at equal trials, median and best gain (measured 2026-12-25 from rings at 0.5 D and before AD3; it compares the methods, its gains are not those above):

| Trials | Plain search (built)   | Shortlist by an estimate | Bayesian optimisation | Best of the grid |
| ------ | ---------------------- | ------------------------ | --------------------- | ---------------- |
| 8      | –                      | 0 % / 38 %               | 12 % / 41 %           |                  |
| 16     | 15 % / 42 % (up to 20) | 12 % / 38 %              | 16 % / 42 %           | 16 % / 42 %      |
| 24     | the same               | 13 % / 39 %              | 16 % / 42 %           |                  |

The search ends by itself after 15 trials (median, at most 22). On 14 slopes it reached (2026-12-25) what Bayesian optimisation and the grid reach (sides 28 %, rings 8 % against 7 %). The other methods were run on the grid's values, without the checks.

- **It pays**, far beyond the guess of 5 %, but not everywhere: 4 of 50 cases gain nothing. In every case **Apply** gave the time offered.
- **Bayesian optimisation is not built.** It finds no more than the plain search, which is simpler. Most gains come from switches (the other clearing, a ramp), which a model of smooth curves does not help with. The estimate's shortlist is the weakest: it does not see those switches.
- **What gains:** rings wider than half the tool in plain rectangles (0.65 D) and circles (0.8 D and more), where they still clear all; a ramp in place of the helix in most pockets; adaptive clearing in aluminium rests. The narrow pocket's gain was [AD3](#narrow-pockets-ad3)'s. Order by region gave nothing, the helix diameter 3 % at most.
- **CPU:** 1.0 s per trial (median; up to 15 s, on a loaded machine), checks included.
- Three gains are too regular to need a button and are planned as automatic choices: DF1427 (wider rings), DF1428 (ramp), DF1429 (clearing) in [hardening](hardening.md#open-items).

### The search

`searchCut` (`core/plan/cut-search.ts`), pure: one value at a time from the best so far, coarse steps before fine ones. No random numbers and no clock, so the same pocket gives the same result.

1. The other clearing at its automatic values.
2. For each clearing, the quicker first: the ramp; the stepover (rings 0.5, 0.65, 0.8, 0.9 D where wider than the ones in use, until a wider one changes nothing twice; adaptive 0.39 D, then steps of 0.08, 0.04, 0.02 D between 0.05 and 0.5 D); on a slope, levels at 0.75, 0.54 and 0.36 of the depth; the entry once more.

At most 24 trials unless asked otherwise.

- **Entered values stay**, and the pair of a preset ([OQ1](#questions-for-the-user)): then only the entry is tried. An entered feed fixes the pair too. The calculator rates stepdown and feed at every stepover tried, with every limit; the search never goes deeper than that.
- **Every trial is the plan with the update applied**, by `plan.operation.update` itself, on a copy. One that would become the best also passes the plan's checks: links, material, holder, workholding, what stays uncut. One new error, warning, uncut place or operation that no longer generates refuses it. Last, the programs of its setup and of the later ones are exported: what only the export judges (travel, slanted entries, the laser module) may refuse nothing new either. So the best kept is always one that exports as the plan does now.
- **Only a pocket with a clearing pass of its own**, not marked as cut. A pass shared with other operations is refused: its values would change them too.
- **Not searched:** order of the pieces and entry side (measured without gain, or no plan value for it), tools.

### The job

`plan.operation.optimize` (`core/plan/optimize-job.ts`): a job with progress and pause that changes no document. The result has the seconds before and after, the trials, how many quicker ones a check refused, and `apply`: the arguments for `plan.operation.update`, one undo step, or null under 1 % of gain. Abort keeps the best so far ([ready](../architecture/commands.md#ready-before-finished)); an edit of the plan ends it without `apply`. The trials' toolpaths stay in a cache of their own ([workers.md](../architecture/workers.md#toolpath-cache)).

It is a job of its own and not an option of `plan.toolpath.generate`, as first planned: its result is another one, and generating also runs by itself.

Tests: `cut-search.test.ts`, `optimize-job.test.ts`.

### In the app

Built 2026-12-27 (`OptimizeRow.tsx`, the search in `plan-store.ts`).

- **Optimize** stands under the pocket's time in **Feeds and speeds**. Where the job would refuse, or every value is entered, it is off with a label ("Shared pass", "Values entered") and the reason in its (i): both ask `optimizeSpace` (`core/plan/optimize-space.ts`). Without a tool, and for other kinds than a pocket, there is no button. One search at a time.
- Running it shows progress, the best time so far and **Cancel** (keeps the best).
- The result: **2 min 54 s → 2 min 31 s** with **Apply** and **Discard**; behind (i) what changes (clearing, entry, stepover, stepdown), how many trials there were and were refused, and that both times are the planner's model, not measured on the machine. No gain: "Quickest of 15" (the values in use count).
- **Apply** runs the job's `apply`, one undo step, and generates. Nothing changes before.
- The result belongs to the plan record it was searched on: an edit of the plan takes it away, during the search too ("Plan changed"). Apply also names the revision the window shows (`expectedRevision`), so an agent's change that the window has not seen yet refuses it (`command.conflict`).

Tests: `OptimizeRow.test.tsx`.

## Patents

No legal conclusions here; the owner decides, as in [TQ1](proposal-trochoidal-slots.md#questions-for-the-user).

| Part                                                             | Mark                                                                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A, C, the links, the cost and the search over them (OP1–OP3)     | Straight and constant-distance passes that exist today; no new kind of path                                                                                   |
| B and any candidate that holds the engagement constant (OP4–OP6) | **Touches constant-engagement milling:** uses the adaptive and side pass generators as they are; a new kind of engagement-controlled path waits for the owner |
| Trochoidal passes                                                | **Parked** under TQ1; not a candidate of this search                                                                                                          |

## Stages

Case times are roughing + finish of one pocket. **Estimates:** the model × 1.26 for roughing, the finish by its measured time per row. Start: 223 + 56 = **279 s** with DF1142.

| Slice | Row    | Content                                                                                                                                                                              | Tests                                                                                                                                                                       | The case                                             |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| OP1   | DF1150 | The cost, the limits before generating, and the pair (`a_e`, `n`) by enumeration for side-passed slopes with their finish; a proven preset sets the rating                           | Estimate against generated time within 15 % after a fixed factor on three slopes; the choice never slower than today's; forces ≤ the rating (property); entered values kept | **172 s** at the proven load; 260 s at today's load  |
| OP2   | DF1151 | **Done 2026-12-22** ([notes](proposal-side-entry.md#staying-down-df1151)). Links at the level, levels joined, low slope finish links                                                 | Lifts per piece = 1 in and out; links cut nothing (height map); unknown clamp: nothing outside swept ground; a clamp in the way still lifts                                 | 155 s                                                |
| OP3   | DF1152 | The walls pass only on vertical walls                                                                                                                                                | No walls section on the case; a closed slope keeps its three walls; the surface after the finish within the scallop                                                         | 155 s (63 s less for the program that ran)           |
| OP4   | DF1153 | **Done 2026-12-23** ([notes](#the-other-two-orders-op4)). Orders B and C as candidates                                                                                               | A shallow slope takes B, the case A; reach and holder limits; B refused with a closed low side                                                                              | 155 s (C or B not better here)                       |
| OP5   | DF1154 | The same chooser for flat pockets ([adaptive ones built](#flat-pockets-by-time-df1177), DF1177), facings and rests: pair, entry side, order of pieces; DF1065's choice moves into it | Reference parts: none slower, oracles clean                                                                                                                                 | 3555 → 2549 s on four flat pockets                   |
| OP6   | DF1155 | The longer search with **Optimize**                                                                                                                                                  | Same result twice; cancel keeps the best; better than the shortlist at equal trials, else shipped without Bayesian optimisation                                             | [Measured](#optimize-op6), [in the app](#in-the-app) |
| OP7   | DF1156 | Both ways for side passes, after DF1044                                                                                                                                              | Conventional width ≤ the proven one; no link between passes                                                                                                                 | about 150 s at half width, 135 s at full             |

From 34 min for the roughing that ran to about 2 min for the roughing after OP2: some 17 times faster, not 100. The limit is the proven removal rate (48 s of cutting) and the machine's 3000 mm/min on the way back.

**Now, without any code:** the proven pair entered on the pass (1.90 mm, 0.56 mm, 761 mm/min) gives about 192 s once DF1142 is in (estimate).

## Questions for the user

| #   | Question                                                                                            | Options                                                                                                                                               | Recommended                                                        |
| --- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| OQ1 | May the app move from the cut you proved (1.90 × 0.56 mm) to another pair with the same mean force? | (a) yes, with a lower or equal peak force per tooth, here 1.07 × 1.43 mm at 518 mm/min; (b) only the proven pair itself; (c) (a) after one test slope | (c): one slope, listen for chatter; then (a)                       |
| OQ2 | Is 1.90 × 0.56 mm the rating for this tool and 6063 from now on, instead of the half-load start?    | (a) yes, saved as a proven preset; (b) stay at half load until the test cut                                                                           | (a): it is the largest single gain, and it was cut on this machine |
| OQ3 | Full-height step-up when it is over the rating (52 s instead of 95 s of roughing, 2.4 × the force)? | (a) never by itself; (b) offered with a warning                                                                                                       | (a); a harder test cut raises the rating for every order at once   |
| OQ4 | Order of work: OP1–OP3 before the rest of stage 2?                                                  | (a) yes; (b) after it                                                                                                                                 | (a)                                                                |

**OQ2 answered 2026-12-22: (a), yes.** 1.90 × 0.56 mm at 761 mm/min and 15600 rpm is the proven load of a single-flute end mill of about 6 mm in this aluminium. DFYOM writes nothing to the library for it; the preset is the user's to save. OQ1 (another pair of the same mean force) is not covered by that answer.

**OQ1 decided provisionally 2026-12-22** (by the coordinating agent, to be confirmed by the user after a test cut): on a proven preset the app keeps the proven pair and never takes a wider stepover by itself; a faster pair is only offered, with its time and marked as not tested. Without a proven preset it chooses freely within the calculated rating.

## Not checked

- Real cutting at the best pair, and the real force: F14 is a mean-force rule, not a measurement.
- The estimate on curved or closed slopes: OP1 leaves them out ([§ Depth and width by time](#depth-and-width-by-time-op1)).
- Finish quality: fewer V-bit layers over lower steps should not change it; the finishing row is the same.
