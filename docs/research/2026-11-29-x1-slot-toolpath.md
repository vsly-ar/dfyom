# X1 slot toolpath: why the narrow through slot cuts the way it does

Status: implemented (investigation 2026-11-29; fixes (1) and (2) built the same day, see [Implemented](#implemented)) · Plan: [hardening.md](../plans/hardening.md) X1 (the user's real cut) · Builds on: [plan-v0.3.md § Narrow parts roughed at the wall (DF144)](../modes/plan-v0.3.md#narrow-parts-roughed-at-the-wall-df144), [§ Open sides (DF61)](../modes/plan-v0.3.md#open-sides-df61), [§ Low entries and links (DF136)](../modes/plan-v0.3.md#low-entries-and-links-df136), [pattern-presets.md § Implementation (H1)](../modes/pattern-presets.md#implementation-h1) · Findings → DF164

**What was run.** A copy of the user's project saved just before the run (`plate-live-copy.dfyom`), loaded headless with `dfyom batch` (the built `out/main/cli.js`, main at 23b59302, 0.5.2) and a scratch `--data-dir`; `plan.export` regenerated every toolpath of Plan 2 / setup Top, `plan.toolpath.get` (`detail: full`, `count: 2000`) returned the operation's 820 moves. No window opened and the running app was not touched. The time split below is the app's own estimate (`toolpathStats`, machine max rates X/Y 3000, Z 1000 mm/min), recomputed per move class; it adds up to the reported 1386.9 s.

## The operation

| Item           | Value                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan operation | `planOp-c40c44f9…` (Plan 2, setup Top, G54 at the front-left top corner), design op `pocket1`, kind **pocket**, `through`                     |
| Shape          | rectangle 111 × **6.5** mm, corner radius 3, centre (50, 3.75): Y 0.5…7, X −5.5…105.5, past both ends of the 100 × 60 × 10.1 6061 stock       |
| Tool           | wexme 1/4" 1F flat, **Ø 6.22** (R 3.11): the slot is 0.28 mm wider than the tool                                                              |
| Feeds (auto)   | 15 598 rpm, feed 396.2, plunge 99.0 mm/min, stepdown 0.311 (calculator, slot engagement), finishing feed 362                                  |
| Strategy       | climb, entry **helix** (falls back to ramp, then plunge), ramp 3°, finishing allowance **a = 0.2**, finishing stepdown 10.6, breakthrough 0.5 |
| Depth          | 10.1 + 0.5 = 10.6 in **35 levels of 0.303** (the developer's Z −7.27 is level 24)                                                             |
| H1 slot rule   | does not apply: it needs width = D ± 0.01 ([`slots.ts:174`](../../src/core/geometry/slots.ts))                                                |

**Region the generator sees.** The pocket reaches the stock edge, so it is cut as its **open region** ([`inputs.ts:561-564, 594`](../../src/core/toolpath/inputs.ts), [`open-sides.ts:76-92`](../../src/core/geometry/open-sides.ts)): the slot inside the stock (X 0…100, Y 0.5…7) plus a band of `openReach` = R(1 + √½) + a = 5.51 mm outside the stock. The wall's tool-centre region (`offset(region, R)`, [`region-pocket.ts:170-181`](../../src/core/toolpath/region-pocket.ts)) is one piece: a 0.28 mm-wide strip (Y 3.61…3.89, the 6.5 slot less 2R) joining two small **caps** past the stock ends (X −2.4…0 and 100…102.4). Shrunk by a = 0.2 ([`region-pocket.ts:195-203`](../../src/core/toolpath/region-pocket.ts)) the strip vanishes (0.28 < 2a) and only the caps stay. DF144's `narrowLeft` ([`region-pocket.ts:204-210, 773-789`](../../src/core/toolpath/region-pocket.ts)) adds back the strip farther than `narrowReach` = min(4a, R) = 0.8 from the caps: X 0.16…99.84, **roughed at the wall itself**. So each level has three roots in the ring tree ([`region-pocket.ts:214`](../../src/core/toolpath/region-pocket.ts)): cap, strip, cap.

**One level** (level k, nearest root first from where k−1 ended, [`region-pocket.ts:667-678`](../../src/core/toolpath/region-pocket.ts)):

1. Cap at the end where k−1 ended: rapid down to 0.5 above the level above, plunge 0.8 mm at 99 mm/min (its ring is 5.05 mm < D, so no ramp: [`region-pocket.ts:377-383`](../../src/core/toolpath/region-pocket.ts)), a 5 mm loop arc → 1.55 mm line in Y → arc, retract to Z 2.
2. Strip: rapid over, down, plunge 0.5, ramp 5.78 mm at 3° along the ring ([`region-pocket.ts:377-381`](../../src/core/toolpath/region-pocket.ts)), then the whole ring flat ([`region-pocket.ts:398`](../../src/core/toolpath/region-pocket.ts)): ~100 mm along one wall line, a 0.28 mm arc across, ~100 mm back along the other wall line, 0.28 arc, and the 5.78 mm ramp stretch again; retract to Z 2.
3. Rapid 94.7 mm to the other cap, cut it, retract to Z 2 ([`region-pocket.ts:685-686`](../../src/core/toolpath/region-pocket.ts)).

After the 35 levels, one finishing ring at full depth (10.6), at the same wall lines and round both caps ([`region-pocket.ts:692-743`](../../src/core/toolpath/region-pocket.ts)).

## Time split (1386.9 s = 23.1 min)

| Move class                                                   |  Time | Share |
| ------------------------------------------------------------ | ----: | ----: |
| Strip, first traverse per level (full 6.22 width, new depth) | 513 s |   37% |
| Strip, return traverse per level (0.28 mm sliver)            | 513 s |   37% |
| Strip ramp + ramp clean-up + 0.28 end arcs                   |  64 s |    5% |
| Rapids in Z (retracts to Z 2 and back down, 211 moves)       |  91 s |  6.6% |
| Rapids in XY (mostly the 94.7 mm cap-to-cap crossings)       |  68 s |  4.9% |
| Caps past the stock (cutting moves)                          |  54 s |  3.9% |
| Plunges (caps 0.8 mm, strip 0.5 mm, 105 of them)             |  47 s |  3.4% |
| Finishing ring                                               |  36 s |  2.6% |

## Observation 1: "most of the material one way, only the small remaining on the way back"

**Cause.** Not a ramp/flat asymmetry: the ramp is only the first 5.78 mm. The strip DF144 roughs is 0.28 mm wide in tool-centre terms, so its ring is two lines 0.28 mm apart. The first traverse slots the full 6.22 mm width at the new 0.303 depth; the return traverse is shifted 0.28 mm and removes only the sliver on the other wall. Code: [`region-pocket.ts:208`](../../src/core/toolpath/region-pocket.ts) (`narrowLeft` adds the strip as a root), [`region-pocket.ts:388-422`](../../src/core/toolpath/region-pocket.ts) (`cutNode` cuts the leaf's ring).

**Needed?** DF144 itself is needed: without it the finishing ring would slot the full 10.6 mm in one pass (the incident DF144 fixed). The return traverse is **waste**: it costs as much as the cut that matters (513 s), and the final finishing ring then re-runs exactly the same two wall lines at full depth in air (the walls are already at size; the strip was roughed with no allowance).

## Observation 2: "Y moves at the ends"

**Cause, two parts.**

- **The 0.28 mm arcs at X 0.16 / 99.84** close the strip's ring. Their shape is a 0.8 mm-radius arc round the cap's pinch point (−0.627, 3.75): `narrowLeft` cut the strip off at `narrowReach` from the caps ([`region-pocket.ts:781-782`](../../src/core/toolpath/region-pocket.ts)).
- **The curved spur inside the slot's round end** is a cap: X 100.6…102.2, an arc, a 1.55 mm line in Y (2.97 → 4.53), an arc. It comes from the open region's band past the stock edge ([`open-sides.ts:76-92`](../../src/core/geometry/open-sides.ts)), which pinches off from the strip once shrunk by R + a (2(R + a) = 6.62 > 6.5), so it becomes its own root and is cut at every level, entered by plunge.

**Needed?** No. The caps cut **air**: the stock ends at X 0 / 100 and the strip's tool, run to X 0.16 / 99.84, already clears the slot through the stock edge (it reaches 3.11 mm past it). The only stock a cap touches that the strip does not is a sliver of at most 0.004 mm at the two wall corners on each stock edge, which the finishing ring cuts anyway. Each cap costs a plunge, 5 mm of feed and a retract per level: 88 s of cutting and plunging, plus most of the 159 s of rapids (the crossings and lifts they cause). The 0.28 arcs are harmless in themselves but exist only because the strip is cut as a ring.

## Observation 3: "lifts the tool briefly just to plunge it back a bit deeper"

**Cause.** Every level ends with an unconditional retract to the retract plane (Z 2): [`region-pocket.ts:685-686`](../../src/core/toolpath/region-pocket.ts). The next level starts at the root nearest the tool, which is the cap just cut ([`region-pocket.ts:431-440, 675-677`](../../src/core/toolpath/region-pocket.ts)), so the tool rapids back down at the same XY to 0.5 above the level above (DF136 `entryZ`, [`region-pocket.ts:332-335, 638`](../../src/core/toolpath/region-pocket.ts)) and plunges 0.8 mm. Within a level, the cap → strip → cap links also go up to Z 2: they join different roots, and the low-link test (DF136 `linkZ`, [`region-pocket.ts:299-312, 317-330`](../../src/core/toolpath/region-pocket.ts)) fails because the gap between a cap and the strip is outside the roots (that gap is exactly what `narrowReach` cut out).

**Needed?** No. At a level end the tool stands over a column it has just cleared (here in air past the stock); stepping one stepdown down there at the plunge rate is safe, and it is what happens after the lift anyway. The lift adds only Z rapids: 2 × (2 + depth) mm at 1000 mm/min, up to 1.5 s at the bottom levels; with the crossings, rapids are 159 s (11.5%). The H1 slot rule has the same level-end retract (it ends the level there too; `cutSlots`, [`region-pocket.ts:568-621`](../../src/core/toolpath/region-pocket.ts), then rapids back down at the open end).

## Proposed fixes (smallest correct first)

1. **Narrow slot rule (main fix).** Extend H1 from w = D ± 0.01 to **D < w ≤ D + 2a** for straight slots: take the slot out of the region before its open region is built ([`inputs.ts:529-540`](../../src/core/toolpath/inputs.ts), `slotSplit`), cut it **once per level along its centre line** (open ends: step down past the stock edge in air, no ramp; closed ends: H1's centre-line ramp, back and forth when short), zig-zag from the nearest end, then **one finishing loop** along the two walls (tool centre at ±(w/2 − R) from the centre line, here ±0.14 mm: 0.14 mm radial per wall, at `finishStepdown`). Unlike H1 the finishing loop stays, since the walls are (w − D)/2 ≤ a short. Two shape points this geometry needs: (a) accept a rectangle with corner radii (≤ w/2) when the rounded ends are open, by clipping the slot to the stock face first (otherwise the centre line would start 2.4 mm past the shape's own end at X −5.5, i.e. 7.9 mm out in air); (b) end an open centre line `openReach − R` past the **stock edge**. This removes the return traverses (obs 1), the caps and 0.28 arcs (obs 2) and the cross-level crossings in one move. DF144's `deepCuts` oracle (`testing/region-coverage.ts`) still applies: every centre-line move meets at most one stepdown of material.
2. **Stay down between levels.** In both `cutSlots` and the ring levels, skip the level-end retract ([`region-pocket.ts:685-686`](../../src/core/toolpath/region-pocket.ts)) when the next level's first entry starts at the tool's XY over a column the level just cleared (an open slot end, or a ring/cap whose entry point is where the level ended): feed down one stepdown there instead (obs 3). Needed for (1) to pay fully, and for H1 slots and any pocket whose levels end and start at the same root.
3. **No air-only roots** (only if (1) is not taken): drop a ring-tree root whose sweep within the stock is covered by the other roots' sweeps (the caps here), leaving the corner slivers to the finishing ring; and let a link between roots stay down when its corridor lies in the wall's tool-centre region and the level above cleared it.

## Expected saving (from the toolpath stats)

| Variant                                       | Estimate    | Saving                    |
| --------------------------------------------- | ----------- | ------------------------- |
| Today                                         | 1386.9 s    | –                         |
| (2) + (3) only: strip ring, no caps, no lifts | ≈ 1130 s    | ≈ 255 s (18%)             |
| (1) + (2): centre line + one finishing loop   | **≈ 600 s** | **≈ 790 s (57%, 13 min)** |

(1) + (2): 35 traverses of 104.8 mm (stock edge ± 2.40 mm) at 396 mm/min = 555 s, 35 step-downs of 0.303 mm in air at the plunge rate = 6 s, the finishing loop ≈ 210 mm at 362 mm/min = 35 s, approach rapids ≈ 1 s. The stepdown itself (0.311 = 5% of D, the calculator's slot value for a 1-flute tool on an extrusion-frame machine) sets the 35 levels; changing it is out of scope here.

## Reproduce

Copy the project, then in a worktree: `npx electron-vite build`, and `node out/main/cli.js batch --project <copy> --data-dir <scratch>` with the lines `plan.export { planId: "plan-3d6e5789-…", setupId: "setup-480c796e-…", target, confirm: true }` and `plan.toolpath.get { planId, planOperationId: "planOp-c40c44f9-…", detail: "full", count: 2000 }`. Stats: 820 moves, 36 passes (35 rough, 1 finish), cut 7852 mm, rapid 4909 mm, 1386.9 s.

## Implemented

- **(1) Narrow slot rule:** built as proposed ([plan-v0.3.md § Narrow slots (DF164)](../modes/plan-v0.3.md#narrow-slots-df164)), with one change: an open end runs R + 0.5 mm past the stock edge (not `openReach` − R = 2.40 mm), so each level's step-down is wholly in air rather than meeting a 0.71 mm lens of the next level at the stock edge. Point (a) is general: any piece that is no slot is tried again clipped to the stock face. The reduced design (`plan/x1-through-slot.test.ts`, same tool, feeds and machine) reproduces today's 1 386.9 s; the rule alone gives 653 s.
- **(2) Stay down between levels:** the level-end retract is gone for every region pocket; an entry starting where the tool stands continues from there, others lift on the DF136 low link or to the retract plane. With (1): **614 s** (≈ 13 min saved; the 14 s over the ≈ 600 s estimate are the longer air runs past the stock edges).
- **(3)** not needed: with (1) the slot has no caps.
- **Feed by engagement** (lighter passes faster at a constant chip load) recorded as a backlog row ([hardening.md](../plans/hardening.md) DF165), not built.
