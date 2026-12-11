# Sloped floors: pockets and facings with an angled floor, cut 3-axis

Status: accepted (2026-12-08, written as draft for hardening [DF280](../plans/hardening.md#intake-user-feedback-goes-here) and accepted the same day by the orchestrator on the user's behalf: the user asked for it explicitly and accepted the recommendation path "pocket and facing get a Floor option" instead of a new operation; the decisions below are stated assumptions, [questions](#questions-for-the-user) take their recommendations) · Request: user, Telegram 2026-12-08 ("Please also add a Slope operation, which is like an angled pocket. Or maybe better modifying the pocket and facing operations to add the angle options. Roughing + optional finishing with a ball nose or tapered ball nose bit. And I guess finishing can also be done with a V-bit or a taper ball nose bit, if its angle matches the surface angle. Creates tilted plane & surface.") · Builds on: [stock-model.md § The user plane](../architecture/stock-model.md#the-user-plane-design) (planes, `design.plane.set`), [design.md § Pocket](design.md#pocket), [roughing.md](roughing.md), [proposal-plan-workbench.md § Pass model](../plans/proposal-plan-workbench.md#pass-model-core-headless) (pass types, own-tool passes as `<op>_<type>`), [tapered-ball-nose.md](tapered-ball-nose.md), [stock-model.md § Primitives](../architecture/stock-model.md#primitives) (the tool profile) · Terms: [glossary.md](../glossary.md)

A **sloped floor** is a pocket's or facing's floor that is an inclined plane instead of a level one: a ramp, a drafted seat, a bevelled band. It is cut on an ordinary **flat (axis) setup** with 3-axis moves: stepped roughing down the slope, then a **slope finish** pass with a ball, a tapered ball or a V-bit. The same user plane can still be the face of a [3+2 tilted setup](../architecture/stock-model.md#the-tilted-setup-plan) (an operation `on: 'plane1'`); a sloped floor is the other way to reach it, without a fixture.

## Decisions (stated assumptions)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SF1 | **No new operation.** Pocket and facing get a **Floor** option, Flat \| Sloped. A sloped floor references a **user plane** (`slope: 'plane1'`), which gives its tilt and the direction it falls; the plane is created inline from the operation or picked from the part's planes.                                                                         |
| SF2 | **Depth** stays "depth below `on`", read at the floor's **shallowest point** in the operation's region (the outline's point nearest the hinge). The floor is parallel to the plane. A whole-face facing's shallowest point is the hinge edge, so a sloped facing of depth 0 **is the plane** (the bevel a 3+2 facing on the plane cuts).                  |
| SF3 | **Walls stay vertical** (along the face normal): a sloped pocket is its outline's prism down to the inclined floor. Floor fillets are not combined with a slope (floor radius 0).                                                                                                                                                                         |
| SF4 | **Cut on the flat setup, 3-axis.** No tilted setup, no fixture; the program is ordinary 3-axis G-code. The clearing steps down level by level; the finish is a pass of its own tool.                                                                                                                                                                      |
| SF5 | **Finish = a `slope` pass type**, an own-tool pass like the decorative ones (machined as `<op>_slope`), optional like `floor`. Its method follows its tool: ball, bull nose or tapered ball (ball contact) **raster**; a V-bit or tapered ball whose **flank** lies on the slope **flank passes**. One spacing rule for all ([below](#spacing-one-rule)). |
| SF6 | **Downstream readers see the flat floor at its shallowest point** (claims, material bands, links, Z reference, as-cut): they all under-claim the removal, which is the safe side. Only the geometry, the toolpath and the depth/reach checks read the slope.                                                                                              |
| SF7 | **Agent API: one optional arg** `slope` (a plane id; `null` = flat) on `design.pocket.add/update` and `design.facing.add/update`; the finish is `plan.operation.update { passes: [{ type: 'slope' }] }` with existing params (`scallop`, `angle`, `stockAxial`). No new tool ([tools/list budget](../architecture/llm-api.md)).                           |

## Model

- **Record.** `slope?: PlaneId` on a pocket (`PocketDtoSchema`) and a facing (`FacingDtoSchema`); absent = flat, records and inputs unchanged (goldens byte-identical). Pre-alpha: no `schemaVersion` change.
- **The floor** in the operation's face frame (u, v; z = 0 the stock face, `onZ` the `on` surface): with `d(u, v)` the distance from the plane's hinge edge (uMin: u, uMax: L − u, vMin: v, vMax: W − v) and θ the plane's angle,
  `floor(u, v) = onZ − depth − tan θ · (d(u, v) − d₀)`, `d₀` the least `d` over the region (a facing's whole face: 0).
  The geometry input carries it as `slope: { gradient: [gu, gv], z0 }` (`floor = z0 + gu·u + gv·v`) beside `depth` = the depth at the shallowest point.
- **Validation** (`model.invariant`, design commands and load):
  - `slopePlane`: the plane exists and its `face` is the direction of the operation's `on` surface; the operation is not itself on a plane.
  - `slopeKind`: not a through pocket, not a roughing pocket, floor radius 0, no feature-owned operation (slice 1).
  - `aboveStockBottom` (the existing rule) at the floor's **deepest** point in the region: it must end above the material below `on`.
- **Surfaces.** The sloped floor is **no face target** (`pocket1.floor` of a sloped pocket is refused as `on`, as a through pocket's floor is): later operations stand on flat faces or on the plane itself.
- **Geometry** ([geometry.md](../architecture/geometry.md)): the removal is built as the flat pocket (or facing) at its shallowest floor, then every floor vertex is moved down onto the sloped plane (float64, before the mesh I/O). The walls stay vertical (each wall quad keeps its two top vertices and moves its bottom ones straight down), the floor stays planar: exact. The floor keeps its `floor` label (drawn in Design as the sloped surface).
- **DFM.** The depth checks (tool reach, flute length, `aboveStockBottom`) read the deepest point.

## Roughing: stepped levels

The pocket's or facing's own clearing (its `clear` pass, and a `rough` pass of its own tool before it) cuts **Z levels** from the cut top down to the deepest point of the floor plus the stock to leave:

- Level `z` clears the region where the floor plus the leave lies at or below `z`: the outline ∩ the half-plane `d ≥ d(z)`. A flat tool at `z` whose edge reaches that line just touches the floor + leave there, and the floor only falls beyond it, so no level gouges.
- Each level is one input of the region pocket generator (offset or adaptive as the pass chooses, its walls finishing on the vertical walls), with `material.top` the level above. The line `d = d(z)` is a closed boundary of the level's region (it is the step's edge), the stock edges stay open (a facing runs past them).
- **Stock to leave on the slope:** the slope pass's `stockAxial` (normal to the slope, default 0.2 mm; 0 without a slope pass), measured vertically as `leave / cos θ`; a `rough` pass adds its own `stockAxial`.
- Left after the clearing: steps up to one stepdown tall above the slope + leave. Without a slope pass a finding says so (`slopeSteps`, warning).

## Finishing: the slope pass

`slope` is an optional pass type of a sloped pocket or facing, with its own tool, machined as its own operation `<op>_slope` after the clearing (rank of a finishing pass). Feeds: its tool's (spindle, feed, plunge), as a decorative pass's.

**By default** (hardening DF299, UX audit 2026-12-08 #3; SFQ3 revised): a new plan, and a rebuild that adds a sloped operation or turns a flat one sloped, give the operation a slope pass when the library has a tool for it (`slopeTool`, [§ Tool rules](#tool-on-the-plane-no-gouge-by-construction): a ball or tapered ball no wider than a third of the narrowest slope width, else a V-bit whose flank matches); it is placed right after the operation's last pass (`insertPass`), so the machining order is the one an added pass gets. A pass the user removed is not added back by a later rebuild (only fresh or newly sloped operations are considered, `addSlopeFinishes` in `core/plan/build.ts`). Without a fitting tool the operation has no slope pass and shows `slopeSteps` ("Slope left stepped") with the one-click fix **Add slope finish**.

| Param        | Meaning                                                                                                                                    | Default |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `scallop`    | Target cusp height on the slope, measured normal to it                                                                                     | 0.02 mm |
| `angle`      | Pass direction: 0 = **across** the slope (along the hinge, constant Z, stepping down the slope), 90 = **along** the slope (up and down it) | 0       |
| `stockAxial` | The stock the clearing leaves on the slope for this pass (normal)                                                                          | 0.2 mm  |

### Tool on the plane (no gouge by construction)

The tool's lower surface is its profile `s(ρ)` ([tool-profile.ts](../architecture/stock-model.md#primitives)). On a plane of slope `g = tan θ` its tip, with the axis over `(u, v)`, rests at

`tip(u, v) = floor(u, v) + max over 0 ≤ ρ ≤ R of (ρ · g − s(ρ))`

(the plane rises at most `ρ g` within radius ρ, uphill). This is exact for any profile: a ball touches at `R(1/cos θ − 1)` above its tip's point, a flat end mill at `R g`, a V-bit whose flank slope equals θ along its whole flank. No point of the tool is below the plane.

### Spacing: one rule

Between two neighbouring passes the cusp is computed numerically from the profile, so ball, tapered ball, bull nose and V-bit share one rule:

- **Across** (passes at constant Z, `t` the horizontal distance uphill of a pass): the gap above the plane is `gap(t) = off + s(|t|) − t g` with `off` the rest offset above. Passes `p` apart leave `max over 0 ≤ t ≤ p of min(gap(t), gap(t − p))`; the pass spacing is the largest `p` whose cusp × cos θ (normal) ≤ `scallop`.
- **Along** (passes down the slope, `t` sideways): `gap(t) = off + min over a of (s(√(t² + a²)) − a g)`; the cusp is `gap(p / 2)`.
- **Flank passes.** A V-bit with included angle 2α has a flank sloping at 90° − α; when that equals θ, `gap(t) = 0` over the whole flank (`0 ≤ t ≤ R`) and the spacing is the flank's width: one pass per `R` of slope (horizontal) instead of a ball's few tenths. A tapered ball's cone does the same at its taper (90° − taper angle per side). Near a match (within a degree or two) the rule still holds: the spacing shrinks until the cusp is within `scallop`; far from it the V-bit leaves tip marks a hair apart, which is a finding (`slopeFlank`, warning, with the matching angle).

### Passes

- The **tool-centre area**: a pocket's outline inset by the tool's radius (the tool never touches a wall); a facing's region grown by the radius on its open (stock-edge) sides so the contact reaches the edge.
- Across: lines along the hinge, from the shallowest to the deepest, zigzag; along: lines along the fall, zigzag. A link between neighbouring passes stays down on the plane when the straight link lies in the area, else it retracts.
- Entry: a rapid to the clearance and retract heights, then a feed down to the first point at the plunge rate (the clearing left at most one step there). No rapid in material.
- **Walls:** the vertical walls are finished by the clearing's walls pass level by level. At the foot of a wall the slope pass leaves the tool's shape (a ball's radius, a V-bit's cone), as a floor fillet; documented, not a finding.

### Tool rules (`slopeTool`)

- Takes: ball, bull nose, tapered ball, V-bit (chamfer mill). A flat end mill is refused (error, `slopeTool`): it leaves steps.
- The automatic tool (a new slope pass, tool `null`): a V-bit or tapered ball whose flank matches the slope within 1° (largest Ø), else the largest ball or tapered ball whose Ø is at most a third of the region's narrowest side, else none: `slopeNoTool` (error on the pass) naming the slope's angle and the matching V-bit angle (180° − 2θ).
- The finding `slopeFlank` (warning) when a V-bit's flank misses the slope by more than 1°; `slopeReach` (error) when the deepest cut is past the tool's flute length (the existing reach rule).

## Drawing, simulation and Design

- **Design** draws the sloped floor as the removal's floor (the plane drawn as today). The inspector's Depth group gets **Floor** Flat \| Sloped; Sloped shows the **Plane** (the part's planes on this face) with **New plane** (a plane on the face, front hinge, made by `design.plane.set`), **Edit plane** (selects it: the plane inspector's hinge and angle) and the plane's angle; help under (i). **DF572:** a new plane's angle fits the operation (`core/design/slope-depth.ts` `fittingSlopeAngle`): the floor falls by half the material left under its shallowest point across its region, in whole degrees from 1° to 15° (15° when the region is not known in design: a rotated or named shape); Sloped with no plane on the face makes one so. A refused update (the floor still does not fit) keeps the chosen plane on screen, so its angle or hinge can be changed and the choice sent again; Flat forgets it.
- **Plan:** the slope pass in the Passes tab (tool, Scallop, Direction Across \| Along, Stock to leave, each with (i)); the drawing draws its toolpath; the simulation draws the slope from the truth (the tri-dexel's mesh reads inclined surfaces). A finished sloped floor is drawn without its clearing's lines ([slice 3](#implementation-notes-df280-slice-3)).

## Verification

Against the stock truth (as the stock-consistency tests): rough + finish of a sloped pocket on a fixture swept on a fine height field; (a) no point of the truth below the sloped plane by more than the sampling tolerance (no gouge), (b) inside the finish area the material above the plane is within `scallop` + tolerance, (c) no rapid in material, (d) flat floors: every golden byte-identical.

## Overlapping slopes and operations over a slope

Added 2026-12-08 (user, Telegram, via the orchestrator):

- **Two or more sloped pockets on one face that overlap** (different angles, the same top setup) are allowed: the floor where they overlap is the **lower of the planes** (the removals unite). Each pocket's roughing and finish rest on its own plane, so neither cuts below its own plane, and the union is the lower one. Optimised planning: the second pocket plans **against the truth after the first** (as [SM-10h](../architecture/stock-model.md) does for tilted setups): its levels start at the material left, its roughing skips what the first removed (rest machining), its finish skips the air; the measure is its air feed (SM-11).
- **Operations on the face "in the air" above a slope** (a flat pocket on `stock.top` whose area overlaps a sloped region) are placeable: validation does not refuse an operation because part of its area is already below its `on` surface. It plans against the truth: skips the air, stops at its own floor or the slope, whichever is lower (the removal's union).
- **Later:** a pattern's or engraved pattern's lattice and lines may span adjacent planes (the top and a slope sharing the hinge edge) through an unfolded coordinate (the slope's distance from the hinge measured along it).

Slice 1 builds the first two **correct** (no gouge below either plane, the floor the lower of them, nothing refused), with the downstream readers' flat-at-the-shallowest view (SF6): the second pocket still clears what the first cleared above its own plane (air). **Slice 2** makes it **optimal**: a sloped operation's clearing and finish read the truth after the earlier operations (the plan's tri-dexel truth over the region, as SM-10h's `TiltTruth`), start each level at the material left and drop the levels' regions and the finish passes that only cut air; the fixture below (10° and 20° overlapping, a flat pocket over both) is the measure.

## Implementation notes (DF280 slice 1)

Built 2026-12-08 on a branch (hardening DF280).

- **Model and geometry** (`geometry/slope.ts`, design `slope` on pocket and facing, `validate.ts` `checkSlope`, `operations.ts` `sloped`): as above. The geometry input's `slope: { gradient, z0 }` is in the operation's face frame; `depth` stays the shallowest point's (SF6).
- **Roughing** (`toolpath/requests/slope.ts` `slopeRoughRequest`, called from the pocket's and the facing's request when the target has a slope): one region-pocket input from the cut top down to the shallowest point + leave over the whole region, then one per level (equal steps of at most the stepdown down to the deepest point + leave), each over the region ∩ the half-plane `slope(p) + leave ≤ z` with its material top the level above. Pockets keep their walls pass and clearing (offset or adaptive); a facing's levels ramp (3°) with no allowance; open sides grow past the stock edge. Slice 1 leaves out on a sloped operation: the `rough` pass of its own tool, the `floor` pass, workholding keep-outs and partial-cover splits (the optional passes offer only `slope`); [slice 3](#implementation-notes-df280-slice-3) adds all but the `floor` pass.
- **Leave:** the slope pass's `stockAxial` (normal; default 0.2 mm) reaches the clearing through the operation's settings (`OperationSettings.slopeLeave`, also in the machining view where the pass targets `<op>_slope`), so the clearing's hash moves with it; absent without a slope pass (the clearing goes to the plane, `slopeSteps` warns).
- **Slope pass** (`slope` in `PASS_TYPES` and `DECOR_TYPES`: the decorative passes' own-tool machinery, `<op>_slope`; the decorations' optional-pass list leaves it out): params `scallop` (0.02 mm), `angle` (0 across, ≥ 45 along), `stockAxial` (0.2 mm); request `slopeRequest` (the decor request's kind, `operation.slope` set), generator `toolpath/slope-finish.ts` (`restOffset`, `slopePlan`, `generateSlopeFinish`). The cusp across the slope takes the least gap over every pass, not only the two neighbours: on a slope a ball's contact is uphill of its axis.
- **Tool rules** (`plan/passes/slope.ts`): `SLOPE_TOOLS` ball, tapered ball, V-bit, bull nose; `slopeTool` (error) on another type, `slopeFlank` (warning, with the matching V-bit angle) when a V-bit misses the slope by more than 1°; the automatic tool `slopeTool()` (a matching V-bit or taper first, else the largest ball no wider than a third of the narrowest side); `slopeSteps` (warning) on a sloped floor without a slope pass.
- **Design UI:** the Depth group's **Floor** Flat \| Sloped and **Plane** (the face's planes, **New plane**), `SlopeField.tsx`, help under (i) and the pocket article's _Sloped floor_ section. **Plan:** the Passes tab offers _Slope finish_ (the decorative pass's panel: tool, Scallop, Angle, Stock to leave).

**tools/list:** 119,783 chars (budget 120,000): the `slope` arg on four design tools and the pass type in the pass enums.

**Numbers** (`plan/passes/slope.test.ts`, swept on a 0.1 mm height field):

| Case                                            | Result                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 50 × 30 pocket, 15°, ball Ø6                    | after the roughing ≥ 0.19 mm above the plane everywhere (leave 0.2 / cos θ less the cell); after the finish never below the plane (−0.005 mm tolerance), cusp × cos θ ≤ 0.02 + cell; no rapid into material                 |
| 40 × 16 pocket, 45°, time                       | rough 61.1 s; finish ball Ø6 40.7 s (22 passes); V-bit 90° Ø12 flank 6.6 s (2 passes)                                                                                                                                       |
| Spacing, ball Ø6 on 15°, scallop 0.02           | 0.670 mm horizontal (closed form 2√(2Rh − h²) cos θ)                                                                                                                                                                        |
| 10° and 20° overlapping + flat pocket over both | never below the lowest plane; fed in air (slice 1, no truth): first pocket 141 of 1331 mm, its finish 3 of 1282, second pocket 983 of 2780 mm, its finish 3 of 1318, the flat pocket 308 mm (all in air) — slice 2's target |

## Implementation notes (DF280 slice 2)

Built 2026-12-08 on a branch (hardening DF280): the overlap made optimal, the Design view, the pass direction.

- **The truth** (`plan/tilt-truth.ts` `slopeTruth`, `toolpath/slope-truth.ts`): on an axis setup, a pocket or facing that is sloped, or follows a sloped operation on the same face, gets `slopeTruth` (the earlier operations swept with `simulateStock`, read as a height field: `upper` conservative, `sample` at cell centres), attached by `withTiltTruth` as SM-10h's `TiltTruth`; not in the hash (the chained input hash covers the earlier operations). Parts without a sloped operation never build it (`mayReadSlopeTruth`), so flat and axis goldens are untouched.
- **Roughing against it** (`slopeRoughRequest`): each level keeps only the region where the truth stands above the level (`materialIn`, grown by the tool radius + leave + two cells, so the conservative side), starts at the highest truth over it, and is dropped when nothing is there. A clipped level is two inputs: the clearing on the clipped region (`roughing`, no rings) and the walls on the real region with `finishKeep` (only the wall runs that touch material; a whole ring as before, a partial one cut run by run, plunged and retracted). An operation wholly in air is one `air` input: an empty toolpath.
- **Finish against it** (`slopeRequest`): the finish area is the tool-centre area ∩ the material above the plane by more than `scallop` (so a floor already finished by an earlier slope is not cut again).
- **Flat operations over a slope** (`flatAgainstTruth`, from the pocket's and the facing's requests): the band top is lowered to the highest truth over the region; with no material in it, an `air` request (no moves).
- **Worker schemas.** Two slice-1 bugs found by parsing the requests as the workers do: the region pocket's inputs were capped at 3 (a sloped pocket with more levels failed in the app; now 1000), and `PartGeometryInputSchema` had no `slope` (the geometry worker dropped it, so the **Design view drew a flat floor** although `evaluatePart` cut the slope; now `{ gradient, z0 }` on pocket and facing, the design test parses its input).
- **Design view:** the inclined floor is drawn (the fix above). Seen from the default view (front, above), a floor falling away from the front edge hides behind the near rim: its far wall is what shows; the e2e capture views from the right, where the end wall shows the profile.
- **Pass direction:** the slope pass's `angle` is shown as **Direction** Across \| Along (`StrategyGroup` `slope`; Along stores 90°, Across clears it), with (i) linking the pocket article's _Sloped floor_.
- **Sloped facing:** a test on the cut stock (whole face, 10°, depth 0.5, ball Ø6): every level without a wall allowance (a facing has no walls; `finishAllowance` 0), the request parses, after the roughing the stock is at least the leave above the plane in steps of at most 3 mm, after the finish never below the plane and within the scallop away from the edges.
- **"Tool rubs"** on the sloped e2e: `feeds.rubbing` from the feeds calculator (`chipLoadWarnings`), on the pocket's clearing and the slope pass alike, before any slope pass exists: the e2e's wood preset (1200 mm/min at 18,000 rpm, 2 flutes: fz 0.033 mm) is under hardwood's data minimum (0.0762 mm). Correct, the fixture's preset; not a slope finish issue.

**Numbers** (the overlap fixture of `plan/passes/slope.overlap.test.ts`, swept in machining order on a 0.1 mm field; fed in air of fed length, time):

| Operation             | Slice 1 (claims)       | Slice 2 (truth)        |
| --------------------- | ---------------------- | ---------------------- |
| First pocket (10°)    | 141 of 1331 mm, 40.2 s | the same (first)       |
| its slope finish      | 3 of 1282 mm, 66.1 s   | the same               |
| Second pocket (20°)   | 983 of 2780 mm, 81.9 s | 493 of 2349 mm, 74.8 s |
| its slope finish      | 3 of 1318 mm, 68.2 s   | the same               |
| Flat pocket over both | 308 of 262 mm\*, 9.3 s | 0 (no moves), 0 s      |
| Total in air          | 1438 mm                | 641 mm                 |

\* The air counts every fed move (ramps and plunges too), the fed length is the toolpath's cut length. The stock left is the same (largest difference 0.000 mm); no point below either plane, no rapid in material. What the second pocket still feeds in air is mostly its walls' runs, their leads and plunges, and the clipped levels' clearing margin (radius + leave + two cells); each partial walls run retracts, so its time falls less than its air.

## Implementation notes (DF280 slice 3)

Built 2026-12-08 on a branch (hardening DF280): what slice 1 left out, the overlap's walls air, the simulation close-up.

- **Roughing pass of its own tool** (`persisted.ts` `optionalPassTypes`: a sloped pocket offers `rough` and `slope`; a facing, as a flat one, only `slope`). The pass expands as for a flat pocket into `<op>_rough` over the roughing pocket (PW8), which keeps the `slope`: `checkSlope`'s `slopeKind` takes a roughing pocket with an owner (`roughingOf`). Its clearing steps down the slope as the owner's does (`slopeRoughRequest`), leaving the slope pass's stock (its settings find the owner's slope pass) plus its own floor stock (`roughingFloor`, vertical), with no finishing ring (`roughing`: the walls keep its wall stock). The owner's clearing then plans against the truth after it (slice 2's `slopeTruth`): its levels cut only where material is left (the step slivers between the roughing's coarser levels, the corners the larger tool missed); a level whose material only lies where its tool does not fit clears nothing there, its walls' runs take it. `slopeSteps` is said once (on the owner, not on its roughing).
- **Workholding** (WH-D as a flat pocket's, [workholding.md](workholding.md#keep-out-in-toolpaths)): each level's region goes around the keep-out zones that reach down to the level (`keepOutRegion` at the level's Z); a level left too narrow for the tool clears nothing; the request reports per item the largest area left (`plan.workholding.unmachined`). The slope finish's tool-centre area loses the zones grown by the tool's radius.
- **Partial cover:** a sloped operation reads the truth after **any** earlier operation (`readsSlopeTruth`; slice 2: only after one on its own face), so what another setup cut through is skipped as a flat pocket's partial-cover split skips it, level by level.
- **Walls runs** (`region-pocket.ts` `keptRuns`, `finishKeepTop`): a partial ring's runs are cut short to the material (from the last tool position before it, whose tool reaches none, to the first after it: entries and exits in air); a gap of air between two runs no longer than the plunge it saves is cut through (one entry less; the ring is the walls' own path at that Z, so no gouge); every gap short: the whole ring with its leads. The runs enter from just above the highest material over the level's region (`finishKeepTop`, the truth's conservative top) instead of the retract plane, and cross between runs there when the straight link stays inside the walls' tool-centre region (else over the retract plane): no rapid into material.
- **Simulation:** a finished sloped floor (its slope finish cut by the playhead, or shown in the dock) is drawn without its clearing's **and walls'** lines (the walls' level rings cross the slope at each step) and without its roughing operation's (`plan-scene-toolpaths.ts` `slopedFloors`; PW15b's `decoratedFloors` now hides a decorated floor's roughing operation too). An Operation or Pass scope starts from what the earlier operations left: those count as cut (`simCut`; PW15b counted only the scope's own). The e2e's close-ups view from behind, high and from the right (`fromBehind`): a floor falling to the back faces the view, and in the overlap the step where the 10° floor meets the deeper 20° one shows both angles.

**Numbers** (`plan/passes/slope.overlap.test.ts`, swept on a 0.1 mm field):

| Case                                                           | Before                          | Slice 3                                                                   |
| -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------- |
| Overlap fixture, second pocket (20°): fed in air of fed length | 493 of 2349 mm, 74.8 s          | 387 of 2243 mm, 72.8 s (walls cut in air 153 → 61 mm, plunges 26 → 12 mm) |
| 50 × 30 pocket, 15°, Ø6 clearing + ball Ø6 finish              | clearing 61.8 s (211 mm in air) | with a Ø12 roughing: roughing 41.4 s, clearing 39.7 s (267 mm in air)     |

The overlap's stock left is unchanged (largest difference 0.000 mm), no point below either plane, no rapid into material. What the second pocket still feeds in air is its clipped levels' clearing (offset rings over the material sliver the first slope left; about 170 mm) and links, and the whole rings' leads (65 mm). The rough pass makes the clearing shorter but the total longer on this small pocket with the test's equal feeds: the clearing re-cuts the steps between the roughing's coarser levels at its own stepdown (what is left for the finish is the clearing's steps either way).

## Later

- A ball **waterline** finish (constant-Z contours along the walls' foot) and pencil passes for the wall fillets.
- Sloped floors on features (holes, patterns), floor fillets with a slope, a slope on a through pocket's island.
- A finer stepdown for the last levels (smaller steps for the finish to take).
- Presets for the slope pass (its feeds are its tool's today).

## Questions for the user

| #    | Question                                                                       | Recommendation (taken)                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SFQ1 | Depth of a sloped pocket: at the plane's hinge, or at the pocket's shallowest? | The pocket's shallowest point (SF2): a ramp can start at 0 inside a pocket; a facing at depth 0 is the plane.                                                            |
| SFQ2 | Finish method by default                                                       | Across the slope (constant Z); flank passes picked automatically when a V-bit or taper matches the slope.                                                                |
| SFQ3 | A slope pass added automatically?                                              | Revised 2026-12-08 (DF299, UX audit #3): yes when the library has a tool for it; else `slopeSteps` with the fix **Add slope finish**. Was: optional like the floor pass. |
