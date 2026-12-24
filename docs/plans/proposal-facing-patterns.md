# Proposal: decorative facing patterns

Status: draft (2026-12-24; FP1 is being built: [covering-finish.md](../modes/covering-finish.md); the rest not, [FPQ1–FPQ5](#questions-for-the-user) open) · Tracked as hardening [DF1355](hardening.md#intake-user-feedback-goes-here), slices DF1356–DF1361 · Builds on: [decorative finishes](proposal-plan-workbench.md#decorative-finishes), [facing](../modes/plan-v0.1.md#a-face-that-stays-df988), [air pass](../modes/run-air-pass.md) · Research: [2026-12-24-facing-patterns.md](../research/2026-12-24-facing-patterns.md)

The user (2026-12-24) wants facing patterns beyond lines and zigzag: crosshatch, concentric rings, rings that morph from circles into the outline, perlage with the finishing end mill, and brushing with a 12 mm metal brush on a 6 mm shank.

## Summary

1. The clearing stays as it is. Crosshatch and rings are the **finish pattern of the facing itself**, in its floor pass (user, 2026-12-24). Perlage and brushing are decorative passes after it.
2. New: the floor pass becomes a **covering finish**. The clearing leaves 0.05 mm, the pattern removes it, and the part comes out on size.
3. Outline rings blend circles into the outline along rays from the centre. The largest gap equals the stepover, so no ridge stays uncut.
4. Perlage with a flat end mill can be tried today as swirled spots. New: touch spots, a plunge with a short dwell.
5. The brush needs a new tool kind and a pass that runs with the spindle off. It is the largest slice.
6. The look of all five depends on the machine's tram, the tool's end grind or the brush. Each slice ends in a test cut.

## What works today

Read in the code on 2026-12-24.

| Wish             | Today                                                                          | Missing                                                                                           |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Crosshatch       | Pass `crosshatch` with a ball, tapered ball or V-bit, cut 0.4 mm into the face | The flat end mill: [`decor.ts`](../../src/core/plan/passes/decor.ts) refuses it                   |
| Concentric rings | Pass `spiral`: one groove, not closed rings; no flat end mill                  | Closed rings                                                                                      |
| Outline rings    | –                                                                              | All of it                                                                                         |
| Perlage          | Pass `perlee`, flat end mill first: swirled spots 2 × tool Ø, 0.1 mm deep      | Touch spots. With spot Ø = tool Ø the generator returned a toolpath without a single cutting move |
| Brushing         | –                                                                              | Tool kind, pass, spindle off                                                                      |

Today's decorative passes on a facing cut **below** the face, so the part gets thinner by the pattern's depth. They also stay a tool radius inside the edge. Neither suits a finish that has to cover the face.

## Which pass gets the pattern

| Option                                                       | Verdict                                                                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **More values of the facing's own pattern (`floorPattern`)** | **Chosen by the user** (2026-12-24): the pattern is a parameter of the facing, not a pass with its own tool and settings to add. The floor pass gets an optional tool of its own for it     |
| A decorative pass, extended to land on size                  | First recommended, overruled: the user would add a second pass, and leave, floor pass and pattern would have to be kept in step. The floor pass already has the leave, the feeds and on/off |
| A Design feature                                             | No: the geometry does not change; stepover and look belong to tool and feeds. The pattern sits in Plan                                                                                      |

The rules (leave, coverage, stepover, feeds, when it is refused) are in [covering-finish.md](../modes/covering-finish.md). With a ball, tapered ball or V-bit the decorative crosshatch stays grooves below the face, as today.

## What makes a flat end mill's pattern visible

| Cause                                                             | Size                                                                                                 | Known to the app     |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------- |
| Spindle lean: each row is a tilted strip, with a step to the next | stepover × tan(lean): 0.8 µm at 0.02°, 2.1 µm at 0.05°, 4.2 µm at 0.1° (stepover 2.4 mm)             | No                   |
| Tooth marks                                                       | One arc per feed per revolution. At 0.03 mm/rev they read as sheen; single arcs need roughly 0.1–0.3 | Spacing yes, look no |
| Rear edge cutting again                                           | Crossed arcs on a square spindle, one set of arcs on a leaning one                                   | No                   |
| Dish angle                                                        | Along a row about 0.4 µm; decisive for touch spots                                                   | No                   |

A perfectly square spindle gives the faintest pattern. That can only be judged on metal.

## The patterns

Times are for a 100 × 60 mm face, a Ø 6 tool and stepover 2.4 mm at 436 and 900 mm/min, from the app's motion-time model at 150 mm/s², pattern only. Paths of patterns not yet built were sketched for this estimate.

| Pattern                                     | Path            | 436 mm/min | 900 mm/min |
| ------------------------------------------- | --------------- | ---------- | ---------- |
| Crosshatch                                  | 5.1 m           | 12.5 min   | 6.6 min    |
| Concentric rings                            | 2.6 m           | 6.7 min    | 3.8 min    |
| Outline rings                               | 3.7 m           | 8.7 min    | 4.8 min    |
| Perlage, swirl (today; spots 12, pitch 6)   | 3.2 m           | 9.2 min    | 5.8 min    |
| Perlage, touch, pitch 3 / 4 mm, dwell 0.3 s | 704 / 408 spots | 13 / 8 min | the same   |
| Brush, one way, rows 6 mm, 2000 mm/min      | 1.4 m           | 1.6 min    | –          |

### Crosshatch

- **Path:** two full sets of parallel rows at the **same Z**, at `angle` 45° and `angle2` 135° (any two, at least 15° apart). Rows run until the tool centre reaches the edge, so corners are covered.
- **Entry and links:** each row enters beside the stock where there is room, else by a ramp along the row. Zigzag within a set by default; One way as a choice.
- **What it leaves:** at each point the lower of the two sets stays, so with a leaning spindle each direction shows on about half the face. The second set removes almost nothing and partly rubs. Cutting it deeper would erase the first set, so there is no depth offset.

### Concentric rings

- **Path:** closed circles about the area's centre (moved by **Centre X/Y**), one stepover apart, the first of radius ½ stepover. True arcs (`G2`/`G3`), clipped to the face, out to its farthest corner.
- **Direction:** inside out, counter-clockwise: climb cutting with the spindle turning clockwise.
- **Entry and links:** a ramp of at most 3° along the first ring; then a short tangential step at depth, which the next ring cuts over. Clipped arcs link above the face.
- **Limits:** a small eye stays visible at the centre. The seamless alternative is today's spiral.

### Outline rings

Let c be the centre, ρ the distance from c to the nearest edge, and B(θ) the distance from c to the outline along the ray at angle θ. Ring t (0 < t ≤ 1) is

    r(θ, t) = t · [ (1 − w) · ρ + w · B(θ) ],   w = t^p

- Near the centre w ≈ 0: circles of radius t·ρ. At t = 1: exactly the outline. **Morph** p (default 1, 0.5–4): higher keeps the circles round for longer.
- **Rings never cross:** B ≥ ρ, so ∂r/∂t = ρ + (B − ρ)(1 + p)·t^p ≥ ρ > 0.
- **Spacing:** choose the levels from the outside in, so that the largest radial gap between two rings is exactly the stepover. The distance between rings is never more than the radial gap, so no ridge stays. Elsewhere rings are closer. On 100 × 60 at stepover 2.4: 24 rings, gaps from 0.8 mm (p = 1) or 0.5 mm (p = 3) to 2.4 mm.
- **Outer ring:** the outline moved inward by i = R · min(⅔, 0.94 · sin(α/2)), α being the sharpest corner. The tool then covers every corner and overhangs the edge by R − i (1 mm for Ø 6).
- **Centre:** the centre of the largest circle that fits the area.
- **Direction, entry, links:** as for concentric rings; the step to the next ring moves round by a few degrees each time, so the steps do not line up as a seam.
- **Output:** polylines within the path tolerance. Corners slow the machine; the time model includes that.

| Outline                                                    | What happens                                                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Convex                                                     | Exact                                                                                                               |
| Concave, but one point sees the whole outline (L, T, plus) | Exact, with c moved to such a point. Rings bunch up at the inner corner                                             |
| No such point (U, C)                                       | Rings of the convex hull, clipped to the area, and one contour along the outline. A finding says so                 |
| Holes and islands                                          | Rings of the outer outline, clipped. An open hole is crossed as if it were face; an island waits for [FP6](#slices) |

| Alternative                                                         | Why not                                                                                                    |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Level curves of normalised distance, d_centre / (d_centre + d_edge) | Kinks along the diagonals and lens shapes instead of circles                                               |
| Harmonic field (level curves of a Laplace solution)                 | Smoothest, and handles concave outlines, but gaps grow without bound in corners and it needs a grid solver |
| Offsets of the outline                                              | Never become circles; this is the ordinary contour-parallel path                                           |

### Perlage

Two ways to make a spot, one grid: rows staggered by half a pitch, all cut in the same direction, so the spots overlap like scales.

|        | Swirl (today)                  | Touch (new)                                  |
| ------ | ------------------------------ | -------------------------------------------- |
| Motion | Down at the centre, one circle | Straight down, dwell, up                     |
| Spot Ø | 2 × tool Ø                     | The tool Ø                                   |
| Depth  | 0.1 mm                         | 0.02 mm below the finished face (0.005–0.05) |
| Pitch  | ½ spot                         | ½ tool Ø (0.3–1 ×)                           |
| Dwell  | –                              | 0.3 s (0–2)                                  |

**What a touch really leaves:** the end of a flat end mill is ground hollow, so a shallow plunge cuts a **ring**, not a disc. At 0.02 mm deep the ring is 1.1 mm wide with a 1° dish, 0.6 mm at 2° and 0.4 mm at 3°. The simulation shows a full disc; the help must say so.

| Risk                                        | Rule                                                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Rubbing and work hardening during the dwell | Default 0.3 s, not the 1–3 s of abrasive recipes                                                                                    |
| Chatter on the way down                     | Slow plunge; lower speed advised. Only a test cut tells                                                                             |
| A tool that does not cut at its centre      | It is safe only while the hollow keeps the centre off the metal. Depth above R · tan(1°) (0.05 mm for Ø 6) warns                    |
| Z error                                     | 0.02 mm is about the error of a touch-off: use the tool that cut the face, without a tool change, or touch off on the finished face |

Needs a **dwell move** in the toolpath, posted as `G4`, counted by the time estimate and played by the simulation.

### Brushing

- **Path:** straight parallel rows, **one way** by default, spacing ½ brush Ø, starting and ending off the part by the brush radius + 2 mm. Rows return lifted.
- **One way or zigzag:** the grain follows the travel. One way lays all scratches alike and the face shines evenly. Zigzag alternates and shows stripes. Both are offered.
- **Spindle off.** A turning brush makes swirls. To keep the grain within 10° of the travel at 2000 mm/min, a 12 mm brush may turn at about 9 rpm at most, which no router spindle does.
- **Press** (not depth): how far the bristle tips go below the face. Default 0.1 mm, 0–0.5. The user's 0.001 mm is finer than the machine's steps, the tram and the bristles' evenness, so in practice it means "just touching": 0 is allowed.
- **Test strip:** four rows at 0, 0.1, 0.2 and 0.3 mm on scrap, then choose.
- **Feed:** 2000 mm/min (500 to the machine's limit). No chip load applies.
- **Z:** by hand, paper under the bristles. Never on the tool setter or touch plate by itself: bristles give way and conduct unreliably.
- **Order:** last on its face, after the chips are blown off, or they scratch.

| Check                                                       | For a brush                                                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Travel, soft limits, reach, holder                          | As for every tool                                                                                              |
| Clamps, neighbours, walls                                   | Apply, with the brush radius + 2 mm for the bristles spreading                                                 |
| Chip load, spindle speed, engagement, depth of cut          | Do not apply                                                                                                   |
| Material removed                                            | None: the stock stays as it was; the simulation shows the brushed area and the grain's direction, not the look |
| "Feed move with the spindle off", "Spindle off in material" | Exempt only for a brush pass, marked in the program. Every other tool keeps both                               |

**Run:** `M5` before the tool change, and no `M3` until the next cutting tool. Resume, start from a line and the release of a feed hold must keep the spindle off too. With a hand-switched spindle, the tool change dialog asks for it to be off. The [air pass](../modes/run-air-pass.md) already runs without the spindle and is the model to follow.

## Where patterns are allowed

| Place                                       | Crosshatch, rings, outline rings                                                | Perlage                                | Brush                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------ |
| Open face                                   | In, FP1–FP3                                                                     | In                                     | In                                                     |
| Face with a clamp in it                     | FP6; before that the pass is refused with a finding                             | In: spots stay clear, as today         | In: rows stop short of it                              |
| Floor beside a wall or island, pocket floor | FP6: pattern kept R off the wall, then one contour along it, visible as a frame | In: swirl as today, touch the same way | Out: bristles catch the wall and the turn leaves marks |
| Sloped or through floor                     | Out, as today                                                                   | Out                                    | Out                                                    |

The setup is the truth: a path is trimmed for what the setup contains, and nothing is slowed or lifted for what it does not. The overhang at open edges is checked against neighbouring parts and clamps like every other pass.

## UI

- **Plan › a facing's parameters › Finish pattern:** small pictures drawn from the real path generator: Lines, Crosshatch (FP1), Rings (FP2), Outline rings (FP3). The name under each, nothing else. Then Angles or Centre, Morph, Stepover, Leave and an optional tool.
- **Add pass › Decorative** keeps the passes of today; Perlage gets a switch Swirl / Touch (FP4), Brush is new (FP5).
- **Drawing:** the existing relief preview shows direction and spacing.
- **(i):** what the look depends on, the test cut, and what the simulation cannot show. No sentences on screen.
- **Tool library:** Brush with Ø, shank Ø, free bristle length and max rpm; no flutes.

## Agent API

`tools/list` measured on this branch: **119,970 of 120,000** characters, so 30 are free. Pass parameters are described in the result of `plan.pass.types`, not in the list. Only new enum values cost: a pass type is listed twice, a tool type four times.

| Addition                                                   | Characters | How                                                                                                        |
| ---------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| Crosshatch with a flat end mill, Leave, touch spots, dwell | 0          | Parameters only                                                                                            |
| Rings and outline rings                                    | 16         | Two more values of `floorPattern`                                                                          |
| Brush                                                      | about 48   | Pass type and tool type `brush`; FP5 first shortens the `type` text of `PassArgSchema` by at least as much |

## Slices

Each ends with a program the user can cut on scrap.

| Slice                    | Id     | Content                                                                                                                                           | The user gets                                             | Size |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---- |
| **FP1** Crosshatch       | DF1356 | The covering finish (leave, coverage to the edge, floor pass replaced), crosshatch with flat and bull nose, findings, the facing's Finish pattern | A crosshatched face, on size, with the finishing end mill | M    |
| **FP2** Rings            | DF1357 | Pattern `rings`; arcs, ramp, links                                                                                                                | Concentric rings                                          | S    |
| **FP3** Outline rings    | DF1358 | Pattern `outlineRings`: centre, blend, levels, concave rules; tests for the largest gap and for rings not crossing                                | Rings that morph into the outline                         | M    |
| **FP4** Touch spots      | DF1359 | Dwell move through post, time and simulation; Perlage touch; spot Ø = tool Ø cuts                                                                 | Perlage by plunging                                       | M    |
| **FP5** Brush            | DF1360 | Tool kind, pass, spindle off through post, checks, simulation, run and resume; test strip                                                         | A brushed face                                            | L    |
| **FP6** Walls and clamps | DF1361 | Covering patterns beside walls, islands and clamps, and on pocket floors                                                                          | The same patterns inside pockets                          | M    |

**Until FP1:** perlage can be tried now: a decorative pass Perlée with the finishing end mill on a scrap face.

## Risks

- FP1 changes what the clearing leaves. The check for standing material must know that the pattern takes it, and switching the pattern off must bring the clearing back to the face.
- FP5 opens a gap in a safety rule. The exemption belongs to the pass kind, never to a setting, and gets its own tests: a cutting tool with the spindle off stays refused.

## Questions for the user

| Id   | Question                                       | Options                                                                                                   | Recommended                                           |
| ---- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| FPQ1 | What shape is the brush?                       | 1 end brush, bristles pointing down · 2 wheel · 3 cup                                                     | 1 is assumed; a wheel needs a different path          |
| FPQ2 | What wire is it?                               | 1 stainless · 2 brass · 3 carbon steel · 4 nylon or abrasive                                              | 1 or 2 for aluminium; carbon steel leaves rust specks |
| FPQ3 | How is the spindle kept still while brushing?  | 1 leave it free to turn · 2 hold it by hand-fitted lock, removed before the next tool                     | 1 first; a forgotten lock is dangerous                |
| FPQ4 | Does the finishing end mill cut at its centre? | 1 yes · 2 no · 3 not known                                                                                | 3 is fine: touch spots then stay within 0.05 mm       |
| FPQ5 | Which comes first?                             | 1 as listed: crosshatch, rings, outline rings, touch spots, brush · 2 brush first · 3 outline rings first | 1: the first slice carries what the next two need     |
