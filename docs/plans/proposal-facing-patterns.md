# Proposal: decorative facing patterns

Status: accepted (2026-12-24; built: FP1–FP3, [covering-finish.md](../modes/covering-finish.md), FP6, FP4 and FP5, [surface-finish.md](../modes/surface-finish.md); [answers](#answers)) · Tracked as hardening [DF1355](hardening.md#intake-user-feedback-goes-here), slices DF1356–DF1361 · Builds on: [decorative finishes](proposal-plan-workbench.md#decorative-finishes), [facing](../modes/plan-v0.1.md#a-face-that-stays-df988), [mark](../modes/design-mark.md), [air pass](../modes/run-air-pass.md) · Research: [2026-12-24-facing-patterns.md](../research/2026-12-24-facing-patterns.md)

The user (2026-12-24) wants facing patterns beyond lines and zigzag: crosshatch, concentric rings, rings that morph from circles into the outline, perlage with the finishing end mill, and brushing with a 12 mm metal brush on a 6 mm shank.

## Summary

1. The clearing stays as it is. Crosshatch and rings are the **finish pattern of the facing itself**, in its floor pass (user, 2026-12-24). Perlage and brushing are an operation of their own, [Surface finish](#surface-finish-the-operation).
2. New: the floor pass becomes a **covering finish**. The clearing leaves 0.05 mm, the pattern removes it, and the part comes out on size.
3. Outline rings blend circles into the outline along rays from the centre. The largest gap equals the stepover, so no ridge stays uncut.
4. Perlage and brushing leave the surface where it is. They get an operation of their own, [**Surface finish**](#surface-finish-the-operation), which has a face and no depth. Perlage comes first: today's swirled spots, then touch spots.
5. The brush is a new tool kind, dragged with the spindle off and pressed 1 mm or more into the face. It is the largest slice.
6. The look of all five depends on the machine's tram, the tool's end grind or the brush. Each slice ends in a test cut.

## What works today

Read in the code on 2026-12-24.

| Wish             | Today                                                                          | Missing                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Crosshatch       | Pass `crosshatch` with a ball, tapered ball or V-bit, cut 0.4 mm into the face | The flat end mill: [`decor.ts`](../../src/core/plan/passes/decor.ts) refuses it                           |
| Concentric rings | Pass `spiral`: one groove, not closed rings; no flat end mill                  | Closed rings                                                                                              |
| Outline rings    | –                                                                              | All of it                                                                                                 |
| Perlage          | Pass `perlee`, flat end mill first: swirled spots 2 × tool Ø, 0.1 mm deep      | Touch spots (built). With spot Ø = tool Ø the generator returned a toolpath without a single cutting move |
| Brushing         | –                                                                              | Tool kind, pass, spindle off                                                                              |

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

Times are for a 100 × 60 mm face, a Ø 6 tool and stepover 2.4 mm at 436 and 900 mm/min, from the app's motion-time model at 150 mm/s², pattern only. The first three rows are measured on the built patterns, the others sketched for this estimate.

| Pattern                                     | Path            | 436 mm/min | 900 mm/min |
| ------------------------------------------- | --------------- | ---------- | ---------- |
| Crosshatch                                  | 5.7 m           | 13.1 min   | 6.6 min    |
| Concentric rings                            | 3.0 m           | 7.9 min    | 4.3 min    |
| Outline rings (morph 2)                     | 4.3 m           | 9.9 min    | 4.9 min    |
| Perlage, swirl (today; spots 12, pitch 6)   | 3.2 m           | 9.2 min    | 5.8 min    |
| Perlage, touch, pitch 3 / 4 mm, dwell 0.3 s | 704 / 408 spots | 13 / 8 min | the same   |
| Brush, one way, rows 6 mm, 2000 mm/min      | 1.4 m           | 1.6 min    | –          |

### Crosshatch

- **Path:** two full sets of parallel rows at the **same Z**, at `angle` 45° and `angle2` 135° (any two, at least 15° apart). Rows run until the tool centre reaches the edge, so corners are covered.
- **Entry and links:** each row enters beside the stock where there is room, else by a ramp along the row. Zigzag within a set by default; One way as a choice.
- **What it leaves:** at each point the lower of the two sets stays, so with a leaning spindle each direction shows on about half the face. The second set removes almost nothing and partly rubs. Cutting it deeper would erase the first set, so there is no depth offset.

### Concentric rings

Built; the rules are in [covering-finish.md](../modes/covering-finish.md#rings).

- **Path:** closed circles about the area's centre (moved by **Centre X/Y**), one stepover apart, the first of radius ½ stepover. True arcs (`G2`/`G3`), clipped to the face, out to its farthest corner.
- **Direction:** inside out, counter-clockwise: climb cutting with the spindle turning clockwise.
- **Entry and links:** a ramp of at most 3° along the first ring; then a short tangential step at depth, which the next ring cuts over. Clipped arcs link above the face.
- **Limits:** a small eye stays visible at the centre. The seamless alternative is today's spiral.

### Outline rings

Built; the rules are in [covering-finish.md](../modes/covering-finish.md#outline-rings). Two of them differ from the text below: the last ring runs on the outline itself (it covers every shape, for about 0.6 m more path), and rings stop at a hole instead of crossing it.

Let c be the centre, ρ the distance from c to the nearest edge, and B(θ) the distance from c to the outline along the ray at angle θ. Ring t (0 < t ≤ 1) is

    r(θ, t) = t · [ (1 − w) · ρ + w · B(θ) ],   w = t^p

- Near the centre w ≈ 0: circles of radius t·ρ. At t = 1: exactly the outline. **Morph** p (default 2, 0.5–4): higher keeps the circles round for longer.
- **Rings never cross:** B ≥ ρ, so ∂r/∂t = ρ + (B − ρ)(1 + p)·t^p ≥ ρ > 0.
- **Spacing:** choose the levels from the outside in, so that the largest radial gap between two rings is exactly the stepover. The distance between rings is never more than the radial gap, so no ridge stays. Elsewhere rings are closer. On 100 × 60 at stepover 2.4: 24 rings, gaps from 0.8 mm (p = 1) or 0.5 mm (p = 3) to 2.4 mm.
- **Outer ring:** the outline moved inward by i = R · min(⅔, 0.94 · sin(α/2)), α being the sharpest corner. The tool then covers every corner and overhangs the edge by R − i (1 mm for Ø 6).
- **Centre:** the centre of the largest circle that fits the area.
- **Direction, entry, links:** as for concentric rings; the step to the next ring moves round by a few degrees each time, so the steps do not line up as a seam.
- **Output:** polylines within the path tolerance. Corners slow the machine; the time model includes that.

| Outline                                                    | What happens                                                                                                                                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Convex                                                     | Exact                                                                                                                                                                        |
| Concave, but one point sees the whole outline (L, T, plus) | Exact, with c moved to such a point. Rings bunch up at the inner corner                                                                                                      |
| No such point (U, C)                                       | Rings of the convex hull, clipped to the area, and one contour along the outline. A finding says so                                                                          |
| Holes and islands                                          | Rings of the outer outline, clipped. An open hole is crossed as if it were face; round an island runs a contour ([FP6](../modes/covering-finish.md#beside-walls-and-clamps)) |

| Alternative                                                         | Why not                                                                                                    |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Level curves of normalised distance, d_centre / (d_centre + d_edge) | Kinks along the diagonals and lens shapes instead of circles                                               |
| Harmonic field (level curves of a Laplace solution)                 | Smoothest, and handles concave outlines, but gaps grow without bound in corners and it needs a grid solver |
| Offsets of the outline                                              | Never become circles; this is the ordinary contour-parallel path                                           |

### Perlage

A [Surface finish](#surface-finish-the-operation) operation. Two ways to make a spot, one grid: rows staggered by half a pitch, all cut in the same direction, so the spots overlap like scales.

|            | Swirl (today's pass)           | Touch (new)              |
| ---------- | ------------------------------ | ------------------------ |
| Motion     | Down at the centre, one circle | Straight down, dwell, up |
| Spot Ø     | 2 × tool Ø                     | The tool Ø               |
| Spot depth | 0.05 mm (today's pass: 0.1)    | 0.02 mm (0.005–0.05)     |
| Pitch      | ½ spot                         | ½ tool Ø (0.3–1 ×)       |
| Dwell      | –                              | 0.3 s (0–2)              |

**What a touch really leaves:** the end of a flat end mill is ground hollow, so a shallow plunge cuts a **ring**, not a disc. At 0.02 mm deep the ring is 1.1 mm wide with a 1° dish, 0.6 mm at 2° and 0.4 mm at 3°. The simulation shows a full disc; the help must say so.

| Risk                                        | Rule                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rubbing and work hardening during the dwell | Default 0.3 s, not the 1–3 s of abrasive recipes                                                                                                              |
| Chatter on the way down                     | Slow plunge; lower speed advised. Only a test cut tells                                                                                                       |
| A tool that does not cut at its centre      | Taken as the normal case ([FPQ4](#answers)). It is safe only while the hollow keeps the centre off the metal. Depth above R · tan(1°) (0.05 mm for Ø 6) warns |
| Z error                                     | 0.02 mm is about the error of a touch-off: use the tool that cut the face, without a tool change, or touch off on the finished face                           |

Touch needs a **dwell move** in the toolpath, posted as `G4`, counted by the time estimate and played by the simulation. Built: [touch spots](../modes/surface-finish.md#touch-spots).

### Brushing

A [Surface finish](#surface-finish-the-operation) operation. Two values that must not be mixed up:

| Value     | Meaning                                                                                     | Set by                     |
| --------- | ------------------------------------------------------------------------------------------- | -------------------------- |
| Surface Z | Does not change: 0, not editable. Brushing removes almost nothing                           | The operation has no depth |
| **Press** | How far the tips of the free bristles would reach below the face. The bristles bend instead | The user                   |

**Press against the free bristle length L.** No source gives numbers for a dragged brush. These are estimates from bending one wire (sideways reach s ≈ √(5/3 · press · L)); the test strip decides.

|                                 | Rule                                                               | L = 15 | L = 20 | L = 25  |
| ------------------------------- | ------------------------------------------------------------------ | ------ | ------ | ------- |
| Default                         | 10 % of L, at least 1 mm                                           | 1.5 mm | 2 mm   | 2.5 mm  |
| Least                           | 0.5 mm; below 1 mm a hint: tilt and uneven bristles may leave gaps | 0.5    | 0.5    | 0.5     |
| Most                            | 25 % of L; beyond it thick wire takes a permanent bend             | 3.7 mm | 5 mm   | 6.2 mm  |
| Sideways reach s at the default | –                                                                  | 6.1 mm | 8.2 mm | 10.2 mm |

- **Test strip:** four rows on scrap at 1 mm, the default, 1.5 × the default and the most allowed, then choose.
- **Path:** straight parallel rows, **one way** by default, ½ brush Ø apart, first and last row on the edge of the face. The spindle is off; a turning brush makes swirls.
- **One way or zigzag:** the grain follows the travel. One way lays all scratches alike and the face shines evenly. Zigzag alternates and shows stripes. Both are offered.
- **Entry:** down to press depth beside the part, R + 1 mm outside the edge, then sideways onto the face. The bristles load one after another. Never straight down onto the face.
- **Exit:** on past the edge by R + s + 1 mm, so the trailing tips have left too, then up and back lifted. Bristles flick off the edge: the start dialog asks for eye protection.
- **No room beside the part, or a region inside the face:** ramp down over the first 10 mm of the row and up over the last 10 mm, always while moving. The ends fade in and out.
- **Feed:** 2000 mm/min (500 to the machine's limit). No chip load applies.
- **Z:** by hand, paper under the bristles. An error of 0.2 mm hardly matters at this press. Never on the tool setter or touch plate by itself: bristles give way and conduct unreliably.

**Load.** Once bent, a wire pushes back about as hard at 1 mm as at 3 mm, so more press means a longer contact, not much more force. The sum matters: a full 12 mm brush with 20 mm bristles of 0.15 mm wire is estimated at 50–450 N, 0.1 mm wire at less than half of that. The upper end can bend a light machine, lose steps on Z, pull the shank in the collet or shift the part. Therefore:

- the test strip starts at the least press, and the (i) says to stop if Z or the part gives way;
- brushing runs before the profile that frees the part, never on a part held by tabs alone;
- fine wire and long bristles are the advice for a light machine.

**What the brush can hit.** It is checked as a cylinder of radius R + s, from 1 mm below the free tips up to the ferrule, along the whole path including the run-out:

| Thing                                | Rule                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Clamps, walls, neighbouring parts    | Must stay outside the cylinder: about 14 mm from the row's centre for Ø 12 and L = 20. Lower than the tips: no conflict |
| Spoilboard, table                    | Past the edge the free tips hang the press below the face. Stock thinner than press + 1 mm is a finding                 |
| Holes, pockets and edges of the face | Allowed. Bristles dip in and scuff the rims; the help says so                                                           |
| Ferrule, shank, holder               | Checked as for every tool, with the tip at −press: the ferrule rides only L − press above the face                      |

| Check                                                       | For a brush                                                                      |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Travel, soft limits, reach, holder                          | As for every tool                                                                |
| Chip load, spindle speed, engagement, depth of cut          | Do not apply                                                                     |
| Tool below the face, "cuts into the part"                   | Exempt for the bristles only, not for ferrule and shank                          |
| Material removed                                            | None: the stock stays as it was                                                  |
| "Feed move with the spindle off", "Spindle off in material" | Exempt only for a brush pass, marked in the program. Every other tool keeps both |

**The tool:** kind `brush`, an end brush. It uses the library's own fields: flute Ø = brush Ø (12 mm), flute length = free bristle length, shank Ø (6 mm), stickout. No flute count; wire (stainless, brass, carbon steel, nylon) and max rpm are optional. Carbon steel on aluminium or stainless warns: it leaves rust specks.

**Run:** `M5` before the tool change, and no `M3` until the next cutting tool. The spindle is left free to turn, without a lock. Resume, start from a line and the release of a feed hold must keep the spindle off too. With a hand-switched spindle, the tool change dialog asks for it to be off. The [air pass](../modes/run-air-pass.md) already runs without the spindle and is the model to follow.

## Surface finish: the operation

Built for perlage: [surface-finish.md](../modes/surface-finish.md) is the spec.

Perlage and brushing are design intent ("this face is brushed") on a surface that stays where it is. Three homes were compared in the code on 2026-12-24:

| Home                                                                   | For                                                                                                                                                                               | Against                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An operation of its own, after the [mark](../modes/design-mark.md)** | A mark already is an operation on a face with a shape and no depth: skipped by the solid, no surface of its own, one pass that cannot be removed. Works on any face, faced or raw | A new operation kind: some 40 files in `src` handle `mark` and need the new kind beside it                                                                                                                                                                                        |
| A facing with depth 0                                                  | No new kind                                                                                                                                                                       | [`validate.ts`](../../src/core/design/validate.ts) demands a depth above 0 on a stock face. A facing of 0 would still own a floor: new features would start on it, Z0 could be set on it, it counts as cutting the raw top. Each reader needs an exception. Not on a pocket floor |
| A pass of a facing or pocket                                           | Exists for perlage                                                                                                                                                                | Needs an operation that cuts, so not on a raw top. Tool, press, "spindle off" and "removes nothing" become exceptions inside a cutting operation                                                                                                                                  |

**Recommendation: an operation of its own**, `surfaceFinish`, shown as **Surface finish**. CAM has no common name for it; drawings call the direction of its marks the lay. It is not the finish pass, which cuts to size. The price is the new kind; the gain is that nothing that reads a surface's Z has to know about it. Crosshatch and rings stay with the facing: they cut it to size.

| Part                | Rule                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Design holds        | `on` (any flat face), an optional `shape` (absent: the whole face), `finish`: brushed or perlage, and the grain's angle for brushed. No depth    |
| Plan holds          | Tool, press or spot depth, spacing, one way or zigzag, swirl or touch, dwell, feeds. One pass, `brush` or `perlee`, as a mark has one laser pass |
| Surface Z           | Unchanged for everything that reads it. The operation owns no floor, so nothing can start on it                                                  |
| Order               | After every cut of its setup, so no chips or later passes scratch it, but before a profile that frees the part. Perlage before brushing          |
| Cut away later      | A finding when a facing or pocket removes the finished surface, as `dfm.markCutAway` does for a mark                                             |
| Simulation          | Perlage: the spots, as today. Brushed: the area is tinted and hatched along the grain; the stock is unchanged. The look itself is not simulated  |
| Today's Perlée pass | Plans that have it keep it. Once FP4 is built, Add pass no longer offers it                                                                      |

**Which surfaces**

| Surface                           | Perlage                             | Brushed                                                                                                               |
| --------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Raw or faced top, open all round  | Yes                                 | Yes                                                                                                                   |
| A shape or region on a face       | Yes, sharp at the edge of the spots | Yes, with a soft border: bristles do not stop on a line. A crisp border needs masking tape                            |
| Pocket floor, floor beside a wall | Yes, spots stay clear of the wall   | Yes, if the floor is wider than 2 · (R + s), about 28 mm. The rows stop short of the wall and the border stays uneven |
| Sloped or through floor           | No                                  | No                                                                                                                    |

## Where patterns are allowed

For perlage and brushing see [Surface finish](#surface-finish-the-operation).

| Place                                       | Crosshatch, rings, outline rings                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Open face                                   | In, FP1–FP3                                                                                                                                    |
| Face with a clamp in it                     | FP6: the pattern stops at the clamp, a contour round it                                                                                        |
| Floor beside a wall or island, pocket floor | FP6: pattern kept R off the wall, then one contour along it, visible as a frame ([rules](../modes/covering-finish.md#beside-walls-and-clamps)) |
| Sloped or through floor                     | Out, as today                                                                                                                                  |

The setup is the truth: a path is trimmed for what the setup contains, and nothing is slowed or lifted for what it does not. The overhang at open edges is checked against neighbouring parts and clamps like every other pass.

## UI

- **Plan › a facing's parameters › Finish pattern:** small pictures drawn from the real path generator: Lines, Crosshatch (FP1), Rings (FP2), Outline rings (FP3). The name under each, nothing else. Then Angles or Centre, Morph, Stepover, Leave and an optional tool.
- **Add pass › Decorative** keeps the passes of today until FP4 ([Surface finish](#surface-finish-the-operation) takes over Perlage).
- **Drawing:** the existing relief preview shows direction and spacing.
- **(i):** what the look depends on, the test cut, and what the simulation cannot show. No sentences on screen.
- **Surface finish, Design:** Add › **Surface finish** on the selected face or picked shape. The inspector has On, Shape, a two-way switch Brushed / Perlage with small pictures, and Angle.
- **Surface finish, Plan:** the operation's one pass: tool, then Press, Spacing and One way / Zigzag, or Swirl / Touch, Pitch and Dwell. The press field shows its limits for the chosen brush.
- **Tool library:** Brush, with the fields of an end mill and no flute count.

## Agent API

`tools/list` measured on this branch: **119,970 of 120,000** characters, so 30 are free. Pass parameters are described in the result of `plan.pass.types`, not in the list. Only new enum values cost: a pass type is listed twice, a tool type four times.

| Addition                                                   | Characters | How                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crosshatch with a flat end mill, Leave, touch spots, dwell | 0          | Parameters only                                                                                                                                                                                             |
| Rings and outline rings                                    | 16         | Two more values of `floorPattern`                                                                                                                                                                           |
| Surface finish operation                                   | 0          | `design.surfaceFinish.add` and `.update` stay callable but unlisted, as the plain chamfer tools; code mode finds them by search and the primer names them. Listed, a pair like the mark's costs about 1,000 |
| Brush                                                      | about 48   | Pass type and tool type `brush`; FP5 first shortens the `type` text of `PassArgSchema` by at least 40                                                                                                       |

## Slices

Each ends with a program the user can cut on scrap.

| Slice                           | Id     | Content                                                                                                                                                                                                   | The user gets                                                         | Size |
| ------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---- |
| **FP1** Crosshatch              | DF1356 | The covering finish (leave, coverage to the edge, floor pass replaced), crosshatch with flat and bull nose, findings, the facing's Finish pattern                                                         | A crosshatched face, on size, with the finishing end mill             | M    |
| **FP2** Rings                   | DF1357 | Pattern `rings`; arcs, ramp, links                                                                                                                                                                        | Concentric rings                                                      | S    |
| **FP3** Outline rings           | DF1358 | Pattern `outlineRings`: centre, blend, levels, concave rules; tests for the largest gap and for rings not crossing                                                                                        | Rings that morph into the outline                                     | M    |
| **FP4** Surface finish: perlage | DF1359 | **a** the operation in Design and Plan, with today's swirled spots, on a whole face or a shape; **b** touch spots: the dwell move through post, time and simulation; spot Ø = tool Ø cuts                 | a: perlage on any flat face without a facing · b: perlage by plunging | L    |
| **FP5** Surface finish: brushed | DF1360 | **a** the brush as a tool, press, the pass on an open face, spindle off through post, checks, simulation, run and resume, test strip; **b** shapes inside a face and pocket floors: ramps, wall clearance | a: a brushed top · b: brushed areas and pocket floors                 | L    |
| **FP6** Walls and clamps        | DF1361 | Covering patterns beside walls, islands and clamps, and on pocket floors                                                                                                                                  | The same patterns inside pockets                                      | M    |

**Until FP4:** perlage can be tried now: a decorative pass Perlée with the finishing end mill on a scrap face.

## Risks

- FP1 changes what the clearing leaves. The check for standing material must know that the pattern takes it, and switching the pattern off must bring the clearing back to the face.
- FP5 opens a gap in two safety rules: spindle off, and a tool below the face. The exemption belongs to the brush pass, never to a setting, and gets its own tests: a cutting tool stays refused in both cases.
- The press limits and the load are calculated, not measured. The first test strip may change the defaults.

## Answers

FPQ1 follows from the user's description of the tool (2026-12-24, TG #1256). FPQ2–FPQ5 were decided in the project as recommended, not by the user. No question is open; the free bristle length is entered with the tool.

| Id   | Question                                       | Answer                                                               |
| ---- | ---------------------------------------------- | -------------------------------------------------------------------- |
| FPQ1 | What shape is the brush?                       | An end brush, bristles pointing down                                 |
| FPQ2 | What wire is it?                               | As recommended: stainless or brass for aluminium; carbon steel warns |
| FPQ3 | How is the spindle kept still while brushing?  | As recommended: left free to turn, no lock                           |
| FPQ4 | Does the finishing end mill cut at its centre? | As recommended: taken as not known, touch spots stay within 0.05 mm  |
| FPQ5 | Which comes first?                             | As recommended: crosshatch, rings, outline rings, perlage, brush     |
