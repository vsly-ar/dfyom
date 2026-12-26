# Shape curves: Bézier segments, smooth corners and flexible arc editing

Status: accepted (2026-12-10, user request; D-se-1 and D-se-2 decided by the user; SCQ1–15 recs taken 2026-12-10 (D-scq), see [Decided questions](#open-questions)); [§ 3](#3-flexible-arc-editing)'s rules 1–5 **implemented** (hardening DF460–DF464; rule 3's "Use R <min>" DF487); [§ 4](#4-fillets-beside-curves-and-smoothed-arcs) fillets beside Curves and smoothed arcs (internal decision [D-se-5](#decisions), 2026-12-10, hardening DF520–DF524) · Shape model: [design-v0.3.md § Shape definition](design-v0.3.md#shape-definition) · 2D layer and fitting: [shapes.md § Resolving a shape](../architecture/shapes.md#resolving-a-shape), [§ Arc fitting](../architecture/shapes.md#arc-fitting), spike [research/s5-biarc-fitting.md](../research/s5-biarc-fitting.md) · Shape Editor UI: [ui.md § Shape Editor](../conventions/ui.md#shape-editor) · Imports: [shapes.md § SVG import](../architecture/shapes.md#svg-import), [import.md § Curves, chaining and arc fitting](import.md#curves-chaining-and-arc-fitting) · Plan rows: [hardening.md](../plans/hardening.md) DF455–DF459, DF520–DF524 · Terms: [glossary.md](../glossary.md)

Three extensions of the shape definition and the Shape Editor:

1. a **Bézier segment** in `path` items ([D-se-1](#decisions)),
2. **smooth corners**: a curvature-continuous option on corner fillets, rounded corners and arcs ([D-se-2](#decisions)),
3. **flexible arc editing**: arc handles that flip, scale and never leave an invalid arc,
4. **fillets beside Curves and smoothed arcs** ([D-se-5](#decisions)): no corner of a path is left that cannot be rounded.

Everything not said here stays as in [design-v0.3.md](design-v0.3.md) and [shapes.md](../architecture/shapes.md). The one rule all three share: **the shape stores the exact curve the user drew; the 2D layer resolves it to lines and arcs** by biarc fitting within the chord tolerance (0.01 mm, [shapes.md § Arc fitting](../architecture/shapes.md#arc-fitting)), because the [2D model](../architecture/shapes.md#2d-model), every toolpath and the G-code (G1/G2/G3) are lines and arcs only.

## Decisions

| Id     | Decision (user, 2026-12-10)                                                                                                                                                                                                                                                                                                                   | Section                                           |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| D-se-1 | `path` items gain a cubic **`bezier { c1, c2, to }`** segment, control points in the shape frame, stored exactly; resolved to arcs and lines by biarc fitting within the chord tolerance.                                                                                                                                                     | [Bézier segment](#1-bézier-segment)               |
| D-se-2 | Arcs and corner fillets gain a **smoothness option** producing a curvature-continuous ("squircle") blend, also resolved by biarc fitting.                                                                                                                                                                                                     | [Smooth corners](#2-smooth-corners)               |
| D-scq  | SCQ1–SCQ15 settled as recommended (user did not object, 2026-12-10).                                                                                                                                                                                                                                                                          | [Open questions](#open-questions)                 |
| D-se-3 | Keep curves is **off** by default (amends SCQ4, 2026-12-10, orchestrator): a fillet beside a kept Bézier was refused (SCQ3), which would break filleting a sharp corner of an imported drawing (X1, D32). **Lifted by D-se-5** (on by default again).                                                                                         | [Imports](#imports)                               |
| D-se-5 | Fillets **beside a Curve or a smoothed arc** are built, not refused (supersedes SCQ3 and `filletSmoothArc`; internal, 2026-12-10, from the UX report's dead ends C3/C9): the fillet is a tangent circle against the neighbours' **resolved** lines and arcs, trimming them; the stored segment is unchanged. Keep curves on by default again. | [§ 4](#4-fillets-beside-curves-and-smoothed-arcs) |

## 1. Bézier segment

### Model

```text
segment = line       { to }
        | arc        { to, radius, cw, large?, smooth? }      // smooth: § 2
        | tangentArc { to, smooth? }
        | bezier     { c1, c2, to }                            // new
```

- **Points:** the segment starts at the previous vertex (`start` or the previous `to`); `c1` and `c2` are the control points, `to` the end. All three are `[x, y]` length quantities in the shape frame, so expressions, units and the exact rationals work as for every other point.
- **One segment, one vertex:** a `bezier` counts as one segment for vertex numbering (`fillets[].vertex`, `levels` per vertex, the segment list), however many arcs it resolves to.
- **Quadratics** are stored as cubics (degree elevation is exact: `c1 = p0 + 2/3 (q − p0)`, `c2 = to + 2/3 (q − to)`). No `quadratic` kind.
- **Placement** needs nothing new: Béziers are affine-invariant, but the resolver fits in the shape frame and placement maps the fitted lines and arcs rigidly (rotation, mirror) or by the uniform [scale](design-llm-first.md#placement-scale), under which arcs stay arcs.
- **Additive:** absent kinds change nothing; no `schemaVersion` change (pre-alpha rule, [migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).

### Resolving

In `segmentElements` (`src/core/design/shape-items.ts`), a `bezier` becomes the cubic `p0, c1, c2, to` and goes through the existing approach-B fitter (`fitCurve` in `src/core/geometry/2d/fit.ts`, with `cubicCurve` from `curves.ts`): split at cusps (true corners), inflections; biarcs at the incenter; subdivide until the 0.01 mm estimate holds; lines only for degenerate arcs; arcs over 180° split. The fitted chain starts exactly at `p0` and ends exactly at `to`, with the cubic's own end tangents (`c1 − p0`, `to − c2`, or the next control point when one coincides with its end).

- **Where the fitter lives:** `fit.ts` and `curves.ts` moved from `src/core/import/common/` to `src/core/geometry/2d/` (a pure move; import keeps calling them; `curveOf`, the importers' segment → curve, stays in `import/common/seg.ts`), since shapes, not only imports, now fit curves.
- **`tangentArc` after a `bezier`** is tangent to the cubic's analytic end tangent, not to the last fitted arc's (they agree to 1e-13 rad, but the analytic one is the defined one).
- **Cost and caching:** ≈ 30 µs and 7–8 elements per cubic (S5). `resolveShape` stays cached per definition; the fit is also memoised per segment on its four points (a frozen-memo keyed by the numbers), so dragging one handle of a 500-curve path re-fits one curve, not 500.
- **Element limit:** a resolved shape has at most 20 000 elements, the SVG import's limit (issue `shapeElementsMax` at `items.<n>.segments`), so 20 000 Béziers cannot become 160 000 arcs.

### Invariants

`model.invariant`, path `shapes.<id>.items.<n>.segments.<k>…`, as for the other segments:

| Rule                  | When                                                                                                                                                                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `segmentTooShort`     | The **control polygon** (`p0 → c1 → c2 → to`) is shorter than `MIN_ELEMENT_LENGTH`. Not the chord: a Bézier whose end equals its start but whose handles reach out is a valid teardrop loop.                                                                                           |
| `bezierDegenerate`    | All four points collinear **and** the curve runs back over itself (a straight cubic with a turn-back, S5's "collinear backtracking"): it has no area and no direction. A straight cubic without turn-back is allowed (it resolves to one line).                                        |
| `shapeSelfIntersects` | Unchanged and enough: a cubic with a loop, or one crossing another segment, makes the fitted chain cross itself, which the 2D port already refuses on closed paths ([shapes.md § Validity](../architecture/shapes.md#validity)). Open paths may cross themselves as today (engraving). |
| cusps                 | Not an error: the fitter keeps a true corner there, which the DFM's smallest inside radius sees like any corner.                                                                                                                                                                       |
| fillets               | A fillet at a vertex beside a `bezier` rounds the corner into the curve's fitted chain ([§ 4](#4-fillets-beside-curves-and-smoothed-arcs), D-se-5); refused only when no circle of that radius fits (`filletTooLarge`). Until D-se-5 it was refused (`filletBezier`, SCQ3).            |

### Shape Editor

Builds on [ui.md § Shape Editor](../conventions/ui.md#shape-editor); ui.md gets the final wording with the slice.

- **Segment list:** the type `Select` gains **Curve** (the data kind stays `bezier`, [SCQ1](#open-questions)). A Curve row's second line holds the two control points, prefixed `C1` and `C2`, each with X/Y (accessible names "Segment 2 Control 1 X" …).
- **Changing the type** keeps the end point and gives the closest geometry:
  - Line → Curve: `c1`, `c2` at 1/3 and 2/3 of the line (exactly the same line); dragging a handle then bends it.
  - Arc or Tangent arc → Curve: one cubic with handles along the arc's end tangents, length `4/3 · tan(sweep / 4) · r` (the standard one-cubic arc; an arc over 180° keeps its ends and gives a visibly different curve: the user sees it at once).
  - Curve → Line drops the handles; Curve → Arc takes the radius through the curve's midpoint (the three-point arc; direction from the bulge side).
- **Handles** (selected item, and on paths over 20 segments only the selected segment, as now):
  - control points are **7 px circles** (points stay squares, sizes diamonds, centres crosses), with a 1 px **tangent line** (`--vp-edge`) from each to its vertex;
  - shown for the selected Curve's two control points and for the control points at its ends that belong to its neighbours (so a smooth join reads);
  - dragging a vertex (`start` or `to`) moves the control points attached to it by the same amount (`c2` of the segment ending there, `c1` of the one starting there), as every vector editor does; **typing** a vertex (its X or Y, or a row's size) moves them the same way (hardening DF502, UX report C8: a typed point left them behind and the curve left its corner at a new angle): one rule for pen, drag and inspector (`carryControlSources` in `shape-model.ts`; a control written as a formula stays, and a point typed as a formula carries nothing);
  - `Shift` constrains a control point to 15° steps about its vertex; `Alt` turns snapping off (both as today).
- **Smooth and corner points** ([SCQ2](#open-questions)): a vertex is **smooth** when its two tangents are collinear within 0.1° (two Curves' handles, or a Curve's handle on the extension of a neighbouring line, or along an arc's end tangent). Nothing extra is stored: the geometry is the state.
  - Dragging a handle at a smooth vertex keeps it smooth: the opposite Curve handle turns with it (its length kept); next to a line or arc the handle slides along the fixed tangent (length only). The turned handle's fields are written like any dragged value: a coordinate that changed gets a number in its written unit, replacing a formula there, and one the drag left unchanged keeps its source (hardening DF518, documented rather than changed: a formula cannot follow a rotation; hold `Ctrl`/`Cmd` to keep the opposite side as written).
  - `Ctrl` (`Cmd` on macOS) while dragging breaks the join (the opposite side stays).
  - The vertex's row menu gains "Make smooth" (aligns the handles on the bisector of the two tangents, lengths kept) and "Make corner" (no geometry change; the next drag moves one side only, until the vertex is collinear again).
- **Summary** (`design.shape.get`): unchanged fields; the element counts already include fitted arcs. A path with Curves adds "Curves fitted to 0.01 mm".

### Agent API

`design.shape.add` and `design.shape.item.update` take the new segment in `segments[]`: `{ kind: "bezier", c1: [x, y], c2: [x, y], to: [x, y] }`. The `tools/list` budget is tight (≈ 118.6 K of 120 K after the headroom passes, [hardening P11/P18](../plans/archive/hardening-plan.md#6-test-health-and-performance), [llm-api.md § Implementation](../architecture/llm-api.md#implementation-task-310)): the variant carries no field descriptions (`[x, y] control` from the shared `point` helper only), the primer gets one line ("Path segment `bezier`: cubic from the previous point via `c1`, `c2` to `to`; fitted to arcs within 0.01 mm"). Estimate ≈ 0.2 K per tool carrying the item schema; measured in the slice, with a wording pass if the budget needs it (no tool, arg or validation removed).

### Imports

- **SVG:** `path-data.ts` already turns `C`, `S` (reflected first control point resolved), `Q` and `T` into cubics (quadratics elevated exactly) and transforms them before fitting. With **Keep curves** ([SCQ4](#open-questions), on by default: [D-se-5](#decisions)) `svgShapeItems` writes each cubic as a `bezier` segment (control points transformed by the same affine map: exact, as Béziers are affine-invariant; sources rounded to 1 nm as now) instead of its fitted arcs. Elliptical arcs stay biarcs (circular ones exact arcs): an ellipse is not a segment kind. Lines stay lines. Exceptions where the import keeps fitted elements:
  - a loop the **fill repair** split (the repair works on fitted elements); counted in the report as now;
  - `<polyline>`/`<polygon>` refits (lines in, tangent arcs out, unchanged).
  - The report's "Béziers fitted" becomes "Béziers kept" / "fitted" per case; the max deviation still covers every fitted curve (now measured when the shape resolves for the kept ones).
- **DXF:** unchanged in this work: `SPLINE` is evaluated and fitted by the polyline fitter ([import.md](import.md#reading)). A later step may write a non-rational cubic spline as Bézier segments (knot insertion to Bézier form is exact) under the same option ([SCQ5](#open-questions)). DXF has no export today; when one comes it writes the resolved lines and arcs (`ARC`, `LINE`), which every CAM reads.
- **Re-import from source** ([import.md § Change detection and update](import.md#change-detection-and-update)) keeps the option the shape was imported with (stored in the shape's `source`).

## 2. Smooth corners

### What it is

A circular fillet joins a line with a jump in curvature (0 → 1/r): the cutter's sideways acceleration steps at the tangent point and the eye sees the "kink" where flat meets round. A **smooth corner** ramps the curvature: line → transition → arc of radius r → transition → line, curvature-continuous (G2 continuity in geometry terms). It is the "squircle" look of a superellipse or Apple's continuous corners, applied per corner.

- **UI name: "Smoothing"** (0–100 %), never "G2": G2 is the clockwise arc in G-code ([SCQ15](#open-questions)).
- **Machining:** the fitted result is still tangent arcs (G2/G3), so the controller sees arcs whose radius steps down gradually instead of one jump; on GRBL this means tangent joins without junction slow-down and a smoother load ramp into the corner. It is a shape choice, not a toolpath setting: the cut follows the geometry.

### The math (recommended: clothoid transitions, [SCQ6](#open-questions))

A corner with deflection θ (the turn between the two edges, 0 < θ < 180°), radius r and smoothing s ∈ [0, 1]:

- The two **transitions** take the turn `β = s · θ / 2` each; the **middle arc** of radius r takes `θ (1 − s)`.
- Each transition is a **clothoid** (Euler spiral: curvature linear in arc length) from curvature 0 to 1/r, of length `L = 2 r β`. Its points come from the Fresnel integrals (a short series, no dependency), its tangent is analytic.
- The middle arc's centre lies on the corner's bisector where the transitions' ends meet it; the **extent** p (distance from the corner to where the shape leaves each edge) follows from θ, r and s and grows with s (`p = r · tan(θ/2)` at s = 0; for a 90° corner p = r at s = 0, ≈ 1.42 r at 50 %, ≈ 1.87 r at 100 %).
- The whole construction scales with r (for fixed θ and s), so any "fixed extent" form is one division, no root finding.
- **Resolved** like a Bézier: each clothoid is C-shaped (no inflection), so it goes through `fitCurve` as a `Curve` (position and tangent per parameter) to biarcs within 0.01 mm; the middle arc stays exact.
- **Smallest radius:** the curvature never exceeds 1/r (it rises monotonically to it), so the smallest radius of a smoothed fillet is still r. Biarcs fitted to a monotone-curvature (spiral) piece have radii between its end radii (Meek–Walton); the tests assert that no fitted arc is below r − 1 µm, so the DFM's smallest inside radius and "Round corners to ≥ tool radius" keep meaning what they say.

Alternatives, not recommended: (b) a **cubic Bézier** transition with its first three points on the edge (curvature 0 there) and the handle lengths solved for curvature 1/r at the arc (Figma's "corner smoothing" family): also G2 but with a free handle ratio, so the shape depends on a tuning constant and the curvature is not monotone for every θ; (c) a **superellipse** `|x/a|^n + |y/b|^n = 1`: the true squircle, but only for a whole rectangle, with no corner radius a CNC user can check against a tool (its curvature is not bounded by a dimension anyone typed).

### Where it applies

| Where                                | Field                                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Path **fillets**                     | `fillets[] { vertex, radius, smooth? }` | **Keeps r** (the smallest radius) and grows the extent ([SCQ8](#open-questions)). Between two lines only; at a vertex with an arc neighbour `smooth` is refused (`smoothNeedsLines`): G2 into an arc would need the arc's own curvature at the join.                                                                                                                                                                                                                                                                                                                              |
| Rectangle and polygon **corners**    | `cornerSmooth?` beside `cornerRadius`   | As a fillet on all corners ([SCQ9](#open-questions)). Not on obround or circle (no corners).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Arc** and **tangent arc** segments | `smooth?` on the segment                | **Keeps the end points and end tangents** (the arc is the fillet of the corner its end tangents make): the extent is fixed, so the middle radius shrinks (`r' = R · p̂(0) / p̂(s)`, p̂ the extent at unit radius, by the scaling rule; the inspector shows "min R": the radius of the middle arc between the two clothoid transitions, the tightest curvature of the segment and so the smallest tool radius that follows it; the Shape Editor's canvas marks that middle arc's centre and puts the radius handle on its middle, DF504). Only for sweeps under 179° (`smoothSweep`). |

- **Value:** a scalar quantity 0–1 (expressions allowed), shown as "Smoothing" in % with a slider and field ([SCQ7](#open-questions)); absent = 0 = today's circular arc, byte-identical.
- **Too little room:** when the grown extent does not fit the edges (the same room rule the fillet already checks against its neighbours, shared with the next corner on a short edge), the **effective** smoothing is lowered to the largest that fits; never an error, since s is a look, not a dimension. The field's echo says so ("Smoothing 60 % → 35 % fits"). The radius alone not fitting stays `filletTooLarge`, as today. A `round` rectangle (DF120) therefore smooths only its long sides' corners as far as room allows; a full squircle is a [superellipse primitive](#open-questions) (later).
- **Neighbour joins:** a smoothed arc whose end is tangent to a line is G2 there; at an end that is a corner it stays a corner.

### Shape Editor and agents

- **Fields:** "Smoothing" under a fillet's radius, under a rectangle's or polygon's corner radius, and on an arc row's second line (after Large arc); each a `QuantityInput` in % with a compact slider. No canvas handle (a slider on a corner would be one more handle on a small target); the outline updates live while the slider moves.
- **Agent API:** one optional `smooth` (rectangle/polygon: `cornerSmooth`) scalar per place above, without per-field descriptions; one primer line ("`smooth` 0–1: curvature-continuous corner, clothoid transitions; fillets keep radius, arcs keep ends"). Estimate ≈ 0.5 K over the tools carrying the item schema; measured in the slice like the Bézier.

## 3. Flexible arc editing

Today (`dragHandle` in `src/renderer/src/viewport/shape-handles.ts`): the arc's one radius handle sits on its midpoint and follows the pointer's sagitta, clamped to its current bulge side (it cannot cross the chord); dragging an end keeps the stored radius, so a longer chord than 2r turns the outline red (`arcRadius`); a typed radius below half the chord is refused at its field.

### Rules (recommended)

1. **Midpoint across the chord flips the direction** ([SCQ11](#open-questions)): the handle's signed sagitta is measured against the bulge side at drag start; past the chord, `cw` flips and the arc bulges to the pointer's side; `large` still flips past a half circle. A dead band of `chord · 1e-3` around the chord keeps the old side (so the arc never becomes a near-infinite radius by accident) until the pointer is past it. No automatic conversion to a line.
2. **Dragging an end keeps the sweep** ([SCQ12](#open-questions)): the radius scales with the chord (`r = chord / (2 sin(sweep / 2))`), so the arc keeps its shape (keeping the sagitta-to-chord ratio is the same rule: both are functions of the sweep alone). It can never become invalid; a chord shorter than `MIN_ELEMENT_LENGTH` stays `segmentTooShort`. It applies to **every arc touching the dragged vertex** (the segment ending there and the one starting there, the closing segment when the start moves). Holding `Ctrl` (`Cmd`) keeps the radius instead, clamped at half the chord (the arc becomes a half circle rather than invalid; the chip shows the clamped R).
3. **A typed radius below half the chord is refused** ([SCQ13](#open-questions)): the field keeps the error (`arcRadius`, its params give the minimum), and its message offers a one-click **"Use R <min>"** (the half circle). Agents get the same error with `min`. A drag clamps because the pointer is not a dimension; a typed value is, and silently changing it would break "what you type is what is cut".
4. **Fields and agents stay literal:** a field commit of an end's X or Y and every `design.shape.item.update` store exactly what was given (the radius is not re-scaled); only drags apply rule 2.
5. **Centre:** while an arc segment is selected its centre shows as a cross with thin radius lines to its ends, not draggable ([SCQ14](#open-questions)). A centre outside the view (a large radius) shows no cross: each radius line is a 28 px stub from its end pointing at the centre, instead of two lines across the drawing and off the view (hardening DF528, `arcCentreMarks` in `flat-view.ts`; the stubs still say which side the centre is on, and fitting the view or zooming out brings the cross back).

**Implementation** (hardening DF460–DF464, 2026-12-10, on the recommendations; each rule its own commit so a different answer is one revert): rule 1 (DF460) in `dragHandle` (`ARC_DEAD_BAND`), with `dragUpdate` writing the flipped `cw`; rule 2's sweep (DF461) in `moveVertex` (every arc at the vertex, `r = max(r · c/c₀, c/2)`), and `dragUpdate` never rounds a dragged radius below half its rounded chord (rounded up to 0.1 µm there). Rule 2's `Ctrl`/`Cmd` (DF462: `keepRadius`, either key on every platform) keeps `max(r, c/2)`; while a point with an arc drags, the chip adds that arc's R (`X 40.00  Y 12.00  R 15.00 mm`). Rule 5 (DF464): the selected arc segment's centre is a cross with dashed radius lines to its ends (`arcCentre` in `ShapeView.tsx`, no pointer events). Rule 3 (DF487): the radius field's `arcRadius` error carries a plain **Use R 5 mm** button (`ItemQuantity` in `ShapeInspector.tsx`): `min` from the issue, rounded **up** to the project unit's display precision (`lengthSourceUp`, so the fix always holds), one command; the typed value stays refused until then (Not applied).

## 4. Fillets beside curves and smoothed arcs

[D-se-5](#decisions). Before it, a fillet beside a Curve (`filletBezier`) or a smoothed arc (`filletSmoothArc`) was refused, and a Curve converted next to a fillet dropped it. Both made dead ends: a smoothed arched lid kept two sharp inside corners that no fillet could round, so a pocket found no tool.

### Construction

- **Against the resolved neighbours.** A segment resolves to a run of lines and arcs: one for a line or a plain arc (two for an arc over 180°), the fitted biarcs of a `bezier`, the fitted clothoid transitions and middle arc of a smoothed arc. The fillet of radius r is a circle tangent to **one element of the run before the vertex and one of the run after**, on the side the corner turns to: its centre is where the two elements' carriers, offset by r, meet (the same analytic line/circle intersection as a fillet between two lines or arcs), and each tangent point must lie on its element, the arc running the same way as both elements there.
- **The nearest circle.** The pair next to the vertex is tried first (so a corner between lines and plain arcs resolves exactly as before, byte for byte); when it has no circle, every pair of the two runs is tried and the circle cutting the least length off the two runs wins.
- **Trim.** The run before keeps its elements up to the tangent point (the one it touches cut there), the run after keeps its elements from its tangent point; the elements between are dropped. A fillet at the other end of the same segment then works on what is left, so two fillets on one Curve share it.
- **What is stored:** nothing new. The `bezier` (and the smoothed arc) stays the curve the user drew, exactly; only the resolved outline is trimmed, as for a line. No de Casteljau split is stored: a split would change the segment the user edits and its vertex numbering, and drop the trim's dependence on the radius.

### Accuracy

- **Radius exact**, centre analytic: the fillet arc is r to float precision.
- **Tangent (G1) on the resolved outline** to float precision at both ends: the fillet is tangent to the very elements the toolpaths cut.
- **Against the stored curve:** the kept part of the run is part of its fit, so it stays within the chord tolerance (0.01 mm, [shapes.md § Arc fitting](../architecture/shapes.md#arc-fitting)); the tangent point lies within 0.01 mm of the curve and the fillet's end direction differs from the curve's tangent there only by the fit's angular error (≈ 0.11° and 0.005 mm at most on the test curves, asserted ≤ 0.25°).
- **The price SCQ3 named:** where exactly the largest fillet stops depends on the fit (by the order of the chord tolerance). Accepted: `maxCornerRadius` bisects on the resolver itself, so the radius the editor offers always fits.

### Refusals

- `filletTooLarge` when no circle of radius r touches the two runs (with the fillets already built at lower vertices in place): the issue carries `radius` and **`max`**, the largest radius that fits there: in a command's refusal `maxCornerRadius` (`agreeFilletMax` in `settleItems`) (bisection on the whole item, so the fillets after it and self-crossings count; the same value as the editor's "Use R", hardening DF525), else, when the corner takes none with the other fillets as requested (one of them too large too), the local bisection `largestRunFillet` with only the fillets at lower vertices in place.
- `filletNoCorner` when the runs are tangent at the vertex (a smooth Curve join), as before.
- `smoothNeedsLines` unchanged: a fillet's own **Smoothing** still needs lines on both sides (G2 into a curve would need its curvature at the join).

### Fillets and smoothed arcs

The fillet **consumes the smoothed arc's transition at that end**: the arc keeps its Smoothing (and its "min R"), the fillet trims its resolved outline like any other run. Smoothing an arc beside a filleted corner is no longer refused. A fillet larger than what the transition offers reaches into the middle arc and further, as long as a tangent circle exists.

### Editor and imports

- **Converting to Curve keeps the fillets** at the segment's ends (C9 is moot); the fillet switch beside a Curve or a smoothed arc works like any other. **Make smooth** at a filleted join removes that fillet in the same edit: a smooth join has no corner (`filletNoCorner`). (DF523) So does a **control drag** that leaves the join smooth (a join smooth within 0.1° keeps its smoothness while dragged; the controls end exactly on one line): the drag step drops the fillet, the gesture stays one undo step ("Make smooth at Segment n"), and the fillet comes back while the drag turns the join into a corner again; Ctrl/Cmd breaks the join and keeps it. (DF526; `withoutSmoothFillet` in `bezier-handles.ts`; until then the drag was refused, `filletNoCorner`)
- **Keep curves on by default** again ([SCQ4](#open-questions); DF524): `design.shape.import` and the SVG options dialog. Proof: the enclosure drawing's two sharp cavity step corners (D32) take fillets with its curves kept, the same corners X1 fillets in the fitted drawing; with the curves kept both take up to ≈ 1.65 mm (the fitted drawing held one to 0.25 mm, beside a 0.33 mm fitted arc) (`shape-import.test.ts`, "D32 with curves kept").
- **The exit flows stay fitted:** the v0.3 and v0.4 exit fixtures and the `golden-path-v0.3`/`-v0.4` e2e import with Keep curves **off** (explicit arg; the e2e unchecks the box), so X1's vertex numbers and goldens are unchanged. Re-recording them with curves kept would change the cavity's fillets (1 mm at both corners instead of 1 and 0.25), hence its tool and every downstream program: a change to the reference of the real lid cut, left to the developer.

## Slices

| Row   | Slice                                                                                                                                                                           | Depends on          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| DF455 | Bézier segment in core: DTO, schemas, the fitter moved to `geometry/2d`, resolve with per-segment memo, invariants, element limit, agent args and primer, `tools/list` measured | –                   |
| DF456 | Shape Editor Curves: type, C1/C2 fields, control-point handles and tangent lines, smooth/corner points, type conversions; ui.md updated                                         | DF455               |
| DF457 | SVG import Keep curves (option, report, re-import); DXF unchanged (SCQ5 later)                                                                                                  | DF455               |
| DF458 | Smooth corners: clothoid construction (with an oracle of sampled curvature and min radius), fillets, rectangle/polygon corners, arcs, room clamp, fields, agent args            | DF455 (fitter move) |
| DF459 | Flexible arc editing: midpoint flip, end drags keep sweep (`Ctrl`/`Cmd` keeps radius), "Use R min" fix on the radius field, centre cross                                        | –                   |

Tests per slice follow [testing.md](../conventions/testing.md): resolver units against an independent sampled oracle (S5's, extended with curvature for DF458), handle maths in `shape-handles.test.ts`, one hidden e2e per Shape Editor slice.

### Implementation (DF455, DF458 core)

Done 2026-12-10 (core and agent API; the fields and handles are DF456).

- **Code:** `src/core/geometry/2d/bezier.ts` (cubic point, derivative, tangents, `bezierEndTangents`, `bezierDegenerate`, `controlPolygonLength`, `fitBezier` with its 4096-entry memo of frozen results) and `clothoid.ts` (`fresnel`, `smoothCornerExtent`, `smoothArcRadius`, `largestSmoothing`, `smoothCornerParts` for the exact curve, `smoothCornerElements` for its fit); both are pure and documented for the Shape Editor. `shape-items.ts` resolves them; `smoothingOf(item)` lists each smoothing's requested and effective value (the field echo "60 % → 35 % fits").
- **Rules beyond the tables above:** `smoothRange` (a smoothing outside 0–1, at the field's path); `filletSmoothArc` (a fillet at a vertex next to a smoothed arc; removed by D-se-5, the fillet trims the transition, [§ 4](#4-fillets-beside-curves-and-smoothed-arcs)); `shapeElementsMax` counts the whole shape (all items), reported on the first item that passes the limit.
- **Room on a short edge:** each smoothed corner may grow into half of what the edge leaves after both corners' circular fillets (`fairShare`); a corner whose neighbour is not smoothed may take all of it. The radius check itself is the circular fillet's (`filletTooLarge` unchanged).
- **Rectangles:** `cornerSmooth` with room from `min(length, width) / 2`; a `round` rectangle has no straight left on its short sides, so its effective smoothing is 0 and its outline is byte-identical. Absent or 0 smoothing keeps every outline byte-identical (tested).
- **Agent API:** `bezier { c1, c2, to }` with no field descriptions, `smooth` on `arc`, `tangentArc` and fillets, `cornerSmooth` on rectangle and polygon (scalars), one primer line. `tools/list` 119 427 → 119 782 chars (+355: `design_shape_add` +322, `design_shape_item_update` +33) of the 120 000 budget.
- **Measured** (`shape.perf.ts`, a busy machine): a 500-Bézier path resolves to 4 000 elements (8 per cubic) in ≈ 126 ms cold; after one handle moves, the memo keeps 499 fits and the resolve is ≈ 17 ms (the crossing test of 4 000 elements dominates). A smooth corner fits in ≈ 0.1 ms.
- **Shape Editor:** a Curve row has no size entry; its end directions (for the next row's angle and a tangent arc) are its control legs (`segmentGeometry`). The fields and handles came with DF456/DF479 ([below](#implementation-df456-df478-df479)).
- **Tests:** `bezier.test.ts`, `clothoid.test.ts` (Fresnel against Simpson, the extents above, the curvature oracle, fit within 0.01 mm, G1 joins, no arc below r − 1 µm), `shape-curves.test.ts` (resolve, invariants with paths, room, DTO round trip, commands), `plan/shape-curves-toolpaths.test.ts` (profile and pocket generate, export G2/G3 and stream).

### Implementation (DF456, DF478, DF479)

Done 2026-12-10 (renderer only; the agent API is unchanged except that `design.shape.item.update` now takes the `cornerSmooth` it already listed).

- **Code:** `viewport/bezier-handles.ts` (pure: shown control points, joins and their smooth/corner state within 0.1°, a control drag that keeps a smooth join, `makeSmooth`, vertex drags carrying their controls, tangent lines), `viewport/corner-marks.ts` (Make corner: a session mark per vertex position, cleared once the join is no longer smooth), `viewport/BezierTangents.tsx`; `shape-handles.ts` and `ShapeView.tsx` only hook them in (handle kind `control`, `seg.<k>.c1`/`c2`). Rows: `modes/design/curve-model.ts` (conversions), `SegmentList.tsx`; Smoothing: `modes/design/SmoothingField.tsx`.
- **Corner marks are not stored** (SCQ2: the geometry is the state): Make corner lasts for the session; `Ctrl`/`Cmd` while dragging is the same break for one drag.
- **Fillets beside a Curve:** a Curve added or converted next to a filleted vertex dropped that fillet in the same edit (one Undo step); since D-se-5 the fillet stays and rounds into the curve ([§ 4](#4-fillets-beside-curves-and-smoothed-arcs)).
- **Smoothing fields:** values are stored as typed (`50%`); a bare number gets `%`. The echo "Smoothing 60 % → 35 % fits" comes from `smoothingOf`. On arc and tangent-arc rows the field sits on its own line under the arc's fields (not after Large arc: the row was too wide), with "min R" (the radius the smoothed arc reaches, `smoothArcRadius`) beside it; (`filletSmoothArc` refusals at the arc's end vertices showed there until D-se-5.)
- **Tests:** `bezier-handles.test.ts`, `BezierHandles.canvas.test.tsx`, `curve-model.test.ts`, `Shape.test.tsx` (`shape curves`), `shape-curves.test.ts` (`cornerSmooth` through `item.update`); hidden e2e `e2e/shape-curves.e2e.ts` (a closed path with a Curve, Make smooth, a smoothed fillet, a profile that generates).

### Implementation (DF457)

Done 2026-12-10: `keepCurves` on `importSvg` and `design.shape.import` and the SVG options dialog's **Keep curves** checkbox, off by default ([D-se-3](#decisions)) until D-se-5 turned it **on**; `src/core/import/svg/keep-curves.ts`; rules in [shapes.md § SVG import](../architecture/shapes.md#svg-import).

- **Kept only when exact:** besides fill-repaired loops and polyline refits, a chain where the importer merged tiny pieces or micro corners, an open path split at `data-level` stops, and a subpath with a Bézier the shape would refuse (`segmentTooShort`, `bezierDegenerate`) keep their fitted elements. The kept outline resolves through the same fitter, so it matches the fitted import within the chord tolerance (tested on the enclosure drawing).
- **Report:** `beziersFitted` counts only the curves fitted at import; `beziersKept` (absent when 0) the kept ones; the dialog shows "Curves kept".
- **Fillets:** a corner between a kept Bézier and a line took no fillet (`filletBezier`, SCQ3) until D-se-5. The enclosure drawing's two sharp cavity corners (X1, D32) are such corners, hence the old default. Re-imports repeat the recorded option (always recorded); a record without it fits.
- **Goldens:** unchanged (the default fitted then; since DF524 the exit flows pass `keepCurves: false`).
- **Agent API:** `keepCurves` arg with a short description (`tools/list` 119 782 → 119 873 chars; budget 120 000).
- **Done by D-se-5:** a fillet beside a Bézier (into the curve's fitted chain), then Keep curves on by default ([§ 4](#4-fillets-beside-curves-and-smoothed-arcs)).

### Implementation (DF521, DF522)

Done 2026-12-10 (core).

- **Code:** `shape-items.ts`: `applyFillets` works on **runs** (one per segment and the closing line; a polygon's sides one element each); `filletRuns` tries `filletCorner` on the two elements at the corner, then every pair of the two runs (pruned once a candidate cuts less than the pair's skipped length); `largestRunFillet` bisects the `max` of `filletTooLarge`. `filletBezier` and `filletSmoothArc` are gone; `smoothNeedsLines` stays.
- **A remainder by its parameter:** a run element whose tangent point is its far end is dropped by the foot's parameter, not only its length (an arc from a point to itself would read as a full circle; seen when a fillet touched a fitted joint).
- **Byte-identical** for corners between lines and plain arcs (the element pair at the corner is tried first with the old construction; the existing shape, fillet and toolpath tests pass unchanged).
- **Tests:** `shape-curve-fillets.test.ts` (R 0.5–16 beside a Bézier arch: radius to 1e-9, G1 to 1e-9 on the outline, ≤ 0.01 mm and ≤ 0.25° against the stored curve, the kept curve within the chord tolerance both ways and part of the unfilleted fit, no gouge; Bézier–Bézier; refusal with `max` that fits and `max + 1 µm` that does not, agreeing with `maxCornerRadius`; tangent join `filletNoCorner`; smoothed arc both ends, its smoothing kept; a 200-curve zigzag with 199 fillets within 3× its sharp resolve), `shape-dfm.test.ts` (the UX report's smoothed arched lid: two `dfm.cornerSharp` and `dfm.noFittingTool`, then fillets at the arch and the 6 mm tool fits).

## Open questions

All settled on the recommendation ([D-scq](#decisions), 2026-12-10); the column keeps its name so links stay valid.

| Id    | Question                                              | Recommendation                                                                                                                                                                                                            |
| ----- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SCQ1  | Name of the kind and its UI label                     | Data and API `bezier` (the industry term, matches SVG/DXF tooling); UI label **Curve** (shorter, no diacritic in a `Select`).                                                                                             |
| SCQ2  | Smooth vs corner points: stored flag or derived?      | **Derived** from the geometry (collinear tangents within 0.1°); drags keep a smooth vertex smooth, `Ctrl`/`Cmd` breaks it, row menu "Make smooth"/"Make corner". No symmetric (equal-length) mode in v1.                  |
| SCQ3  | Fillets at a vertex next to a Bézier                  | Was **Refuse** (`filletBezier`). **Superseded by [D-se-5](#decisions):** the fillet rounds into the curve's fitted chain ([§ 4](#4-fillets-beside-curves-and-smoothed-arcs)).                                             |
| SCQ4  | SVG import: keep Béziers or fit them, and the default | Option **Keep curves**, **on by default** (amended to off by [D-se-3](#decisions) until a fillet beside a Bézier was supported; on again with [D-se-5](#decisions)). Fill-repaired loops and polyline refits stay fitted. |
| SCQ5  | DXF splines as Béziers                                | **Later**: keep the polyline fit now; non-rational cubic splines to Bézier segments under the same option when someone edits a DXF curve.                                                                                 |
| SCQ6  | Smoothing math                                        | **Clothoid transitions + middle arc** (true G2, monotone curvature, no tuning constant, smallest radius = r). Not cubic Figma-style blends, not a superellipse.                                                           |
| SCQ7  | User parameter                                        | One **Smoothing 0–100 %** (stored 0–1 scalar) per fillet, per rectangle/polygon (`cornerSmooth`) and per arc segment; default 0. No shape-wide setting.                                                                   |
| SCQ8  | A smoothed fillet keeps its radius or its extent?     | **Keeps r** (r stays the smallest radius, so tool fit and DFM read as before); the extent grows, and smoothing is lowered to what fits.                                                                                   |
| SCQ9  | Rectangles and polygons get smoothing?                | **Yes** (`cornerSmooth`); obround and circle no. A **superellipse** ("squircle") primitive later, if a whole-shape squircle is wanted.                                                                                    |
| SCQ10 | Smoothing on arc segments                             | Keeps ends and end tangents, middle radius shrinks (shown as "min R"); refused at sweeps ≥ 179° (`smoothSweep`). Smoothing at a fillet next to an arc refused (`smoothNeedsLines`).                                       |
| SCQ11 | Midpoint handle across the chord                      | **Flips `cw`** automatically, with a `chord · 1e-3` dead band; no auto-line.                                                                                                                                              |
| SCQ12 | Dragging an arc end                                   | **Keep the sweep** (= keep sagitta/chord; never invalid); applies to every arc at the vertex; `Ctrl`/`Cmd` keeps the radius, clamped at the half circle.                                                                  |
| SCQ13 | Typed radius below half the chord                     | **Error** (as today) with a one-click "Use R <min>"; never a silent clamp of a typed value. Drags clamp.                                                                                                                  |
| SCQ14 | A draggable centre handle on arcs                     | **No**: show the centre as a cross while selected; the midpoint handle is on the cut line, where it is read.                                                                                                              |
| SCQ15 | Calling it "G2"                                       | **No**: "Smoothing" / "smooth corner" in the UI and help; "curvature-continuous" in docs. G2 is the G-code arc.                                                                                                           |
