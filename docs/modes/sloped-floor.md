# Sloped floors: pockets and facings with an angled floor, cut 3-axis

Status: accepted, [§ Negative depth](#negative-depth-a-slope-that-runs-out-df1196) built 2026-12-22 (2026-12-08, written as draft for hardening [DF280](../plans/archive/log-2026-12.md#df280) and accepted the same day by the orchestrator on the user's behalf: the user asked for it explicitly and accepted the recommendation path "pocket and facing get a Floor option" instead of a new operation; the decisions below are stated assumptions, [questions](#questions-for-the-user) take their recommendations) · Request: user, Telegram 2026-12-08 ("Please also add a Slope operation, which is like an angled pocket. Or maybe better modifying the pocket and facing operations to add the angle options. Roughing + optional finishing with a ball nose or tapered ball nose bit. And I guess finishing can also be done with a V-bit or a taper ball nose bit, if its angle matches the surface angle. Creates tilted plane & surface.") · Builds on: [stock-model.md § The user plane](../architecture/stock-model.md#the-user-plane-design) (planes, `design.plane.set`), [design.md § Pocket](design.md#pocket), [roughing.md](roughing.md), [proposal-plan-workbench.md § Pass model](../plans/proposal-plan-workbench.md#pass-model-core-headless) (pass types, own-tool passes as `<op>_<type>`), [tapered-ball-nose.md](tapered-ball-nose.md), [stock-model.md § Primitives](../architecture/stock-model.md#primitives) (the tool profile) · Terms: [glossary.md](../glossary.md)

A **sloped floor** is a pocket's or facing's floor that is an inclined plane instead of a level one: a ramp, a drafted seat, a bevelled band. It is cut on an ordinary **flat (axis) setup** with 3-axis moves: stepped roughing down the slope, then a **slope finish** pass with a ball, a tapered ball or a V-bit. The same user plane can still be the face of a [3+2 tilted setup](../architecture/stock-model.md#the-tilted-setup-plan) (an operation `on: 'plane1'`); a sloped floor is the other way to reach it, without a fixture.

## Decisions (stated assumptions)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SF1 | **No new operation.** Pocket and facing get a **Floor** option, Flat \| Sloped. A sloped floor references a **user plane** (`slope: 'plane1'`), which gives its tilt and the direction it falls; the plane is created inline from the operation or picked from the part's planes.                                                                                                                                                                                                                                                                                                                                                                              |
| SF2 | **Depth** stays "depth below `on`", read at the floor's **shallowest point** in the operation's region (the outline's point nearest the hinge). The floor is parallel to the plane. A whole-face facing's shallowest point is the hinge edge, so a sloped facing of depth 0 **is the plane** (the bevel a 3+2 facing on the plane cuts). Negative, that point lies above `on` and the floor [runs out in the surface](#negative-depth-a-slope-that-runs-out-df1196).                                                                                                                                                                                           |
| SF3 | **Walls stay vertical** (along the face normal): a sloped pocket is its outline's prism down to the inclined floor. Floor fillets are not combined with a slope (floor radius 0).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| SF4 | **Cut on the flat setup, 3-axis.** No tilted setup, no fixture; the program is ordinary 3-axis G-code. The clearing steps down level by level; the finish is a pass of its own tool.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| SF5 | **Finish = a `slope` pass type**, an own-tool pass like the decorative ones (machined as `<op>_slope`), optional like `floor`. Its method follows its tool: ball, bull nose or tapered ball (ball contact) **raster**; a V-bit or tapered ball whose **flank** lies on the slope **flank passes**. One spacing rule for all ([below](#spacing-one-rule)).                                                                                                                                                                                                                                                                                                      |
| SF6 | **Downstream readers see the flat floor at its shallowest point** (claims, material bands, links, Z reference, as-cut): they all under-claim the removal, which is the safe side (0 for a negative depth, [ND2](#design)). Only the geometry, the toolpath and the depth/reach checks read the slope.                                                                                                                                                                                                                                                                                                                                                          |
| SF7 | **Agent API: one optional arg** `slope` (a plane id; `null` = flat) on `design.pocket.add/update` and `design.facing.add/update`; the finish is `plan.operation.update { passes: [{ type: 'slope' }] }` with existing params (`scallop`, `angle`, `stockAxial`). No new tool ([tools/list budget](../architecture/llm-api.md)).                                                                                                                                                                                                                                                                                                                                |
| SF8 | **Breakout** (hardening DF572, user screenshot 2026-12-11: "I want to cut corner at 45°"; recommendation taken on the user's behalf). A sloped floor may run out **through the stock bottom** (the opposite face): the floor is clipped by the material below `on`, and where its plane lies below the bottom the cut goes through, as a through pocket's does. Only the **shallowest** point (the depth) must end above the bottom: a floor wholly below it is a through pocket, refused. The cut stops `SLOPE_BREAKOUT` (0.5 mm, the through cuts' default breakthrough) below the bottom: the clearing's last level and the slope finish's lowest tool tip. |

## Model

- **Record.** `slope?: PlaneId` on a pocket (`PocketDtoSchema`) and a facing (`FacingDtoSchema`); absent = flat, records and inputs unchanged (goldens byte-identical). Pre-alpha: no `schemaVersion` change.
- **The floor** in the operation's face frame (u, v; z = 0 the stock face, `onZ` the `on` surface): with `d(u, v)` the distance from the plane's hinge edge (uMin: u, uMax: L − u, vMin: v, vMax: W − v) and θ the plane's angle,
  `floor(u, v) = onZ − depth − tan θ · (d(u, v) − d₀)`, `d₀` the least `d` over the region (a facing's whole face: 0).
  The geometry input carries it as `slope: { gradient: [gu, gv], z0 }` (`floor = z0 + gu·u + gv·v`) beside `depth` = the depth at the shallowest point.
- **Validation** (`model.invariant`, design commands and load):
  - A sloped floor is no face target. An operation put on one is refused with the ways out (FT8): put it before the sloped operation, or on the plane.
  - `slopePlane`: the plane exists and its `face` is the direction of the operation's `on` surface; the operation is not itself on a plane.
  - `slopeKind`: not a through pocket, not a roughing pocket, floor radius 0, no feature-owned operation, except a Clones instance ([mirrored with its source](clones-mirror.md#slopes-and-the-flip-switch-df1194), DF1194).
  - `aboveStockBottom` (the existing rule) at the floor's **shallowest** point (the depth: the pocket's and the facing's own depth rules): it must end above the material below `on`. The deepest point may lie below it: the floor breaks out through the bottom (SF8; until DF572 the deepest point was checked, so a corner bevel could never be made).
- **Surfaces.** The sloped floor is **no face target** (`pocket1.floor` of a sloped pocket is refused as `on`, as a through pocket's floor is): later operations stand on flat faces or on the plane itself.
- **Geometry** ([geometry.md](../architecture/geometry.md)): the removal is built as the flat pocket (or facing) at its shallowest floor, then every floor vertex is moved down onto the sloped plane (float64, before the mesh I/O). The walls stay vertical (each wall quad keeps its two top vertices and moves its bottom ones straight down), the floor stays planar: exact. The floor keeps its `floor` label (drawn in Design as the sloped surface). A breakout's floor (SF8) simply continues below the stock bottom: the removal is subtracted from the stock, so the bottom clips it and the cut stock shows the bevel (a 45° bevel's removed volume matches the closed form, `design/sloped-floor.test.ts`).
- **DFM.** The plan's reach checks (`reach` against the stickout, the minimum stickout of DF130: `plan/checks.ts` `slopedBelowTop`) read the deepest cut: the plane's deepest point over the region, at most the material below `on` + `SLOPE_BREAKOUT` (SF8). A breakout's toolpath goes below the stock bottom as a through cut's does, so the workholding's `plan.workholding.breakthrough` (cuts into an item under the stock) reads it from the toolpath like any through cut; a spoilboard takes it.

## Roughing: stepped levels

The pocket's or facing's own clearing (its `clear` pass, and a `rough` pass of its own tool before it) cuts **Z levels** from the cut top down to the deepest point of the floor plus the stock to leave:

- Level `z` clears the region where the floor plus the leave lies at or below `z`: the outline ∩ the half-plane `d ≥ d(z)`. A flat tool at `z` whose edge reaches that line just touches the floor + leave there, and the floor only falls beyond it, so no level gouges.
- Each level is one input of the region pocket generator (offset or adaptive as the pass chooses, its walls finishing on the vertical walls), with `material.top` the level above. The line `d = d(z)` is a closed boundary of the level's region (it is the step's edge), the stock edges stay open (a facing runs past them).
- **Stock to leave on the slope:** the slope pass's `stockAxial` (normal to the slope, default 0.2 mm; 0 without a slope pass), measured vertically as `leave / cos θ`; a `rough` pass adds its own `stockAxial`.
- **Open sides** (DF903): a pocket reaching the stock edge cuts its levels over its open region ([open sides](plan-v0.3.md#open-sides-df61), grown past the edge by the tool's radius + the walls' allowance). Where the slope falls to an open side, a deep level's strip between the step's edge and the stock edge gets narrower than the tool: such a level (its tool-centre region empty) runs instead over the open region grown by `2 (R + allowance)` (`narrowReach`), the tool partly in air past the edge, and is kept when the tool then reaches the stock (a level wholly past the edge is left out). The grown band lies outside the stock only, so the tool keeps its offset from every closed side and from the part; a level whose strip fits keeps the narrower region (no more air than before). Without it the clearing stopped about one tool radius above the edge and the slope pass met the whole lower slope uncut.
- **From the side** (DF985): with adaptive clearing, a level open at the stock's edge and too narrow for adaptive is cut by [side passes](../plans/proposal-side-entry.md#se-c-implementation-notes) from that edge inward, its returns over the retract height, the walls' ring after them on the walls alone; what they cannot cut whole is cut by the rings as before.
- **Beside an earlier cut** (DF1110): where the slope falls into an area an earlier operation cleared, that side is no wall ([§ Beside an earlier cut](#beside-an-earlier-cut-df1110)).
- **Past the part frame** (DF1455): a sloped facing of a framed part clears the waste beside the frame as far out as the slope pass's tool reaches (`slopeReach`, `intoWaste`), under the rules of a flat facing's overshoot ([DF998](../plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998)): not where tabs or a skin hold the part, nor into another part. It goes no deeper there than in the frame. Before, the clearing stopped at the frame and the ball met the waste at its full height: 6.3 mm in one cut at 10° over 50 mm, 11.9 mm at 20° over 40 mm, behind a stepdown of 1.8 mm.
- **Breakout** (SF8): the levels go down to the deepest point + leave, but no lower than `SLOPE_BREAKOUT` below the stock bottom (`breakoutZ`); the last level then cuts through where the plane lies below it.
- **Stepdown and stepover by time** (DF1150): in auto mode a slope cut by side passes alone takes the pair that clears and finishes it soonest within the rating ([OP1](../plans/proposal-optimal-paths.md#depth-and-width-by-time-op1)).
- **From the low end up** (DF1153): where that is clearly sooner, auto mode cuts such a slope in layers, each at its deepest level first and then up the slope in finer steps ([OP4](../plans/proposal-optimal-paths.md#the-other-two-orders-op4)). The steps left are then the fine ones.
- Left after the clearing: steps up to one stepdown tall above the slope + leave. Without a slope pass a finding says so (`slopeSteps`, warning). A slope pass whose tool cannot take a step's corner in one row takes the steps in layers first ([§ Taking the steps](#taking-the-steps-df904)); the clearing's stepdown is not changed for it.

### Shallow slopes (SL7)

A slope that falls less than a stepdown had one level, at its lowest point, where the strip is narrower than the tool: nothing was cleared and the slope pass took the whole fall (2.6 mm at 3° over 50 mm). Such a slope is now cleared in four levels (`SHALLOW_LEVELS` in `requests/slope.ts`), or fewer, as long as each step uncovers a strip the tool fits in (`2 (R + allowance) · tan θ` high) and is no less than the stock to leave. A slope that falls farther keeps its stepdown. The slope pass meets a quarter of the fall and what lies in the last strip. Tests: `slope.shallow.test.ts`.

### Beside an earlier cut (DF1110)

A slope often runs down into a flat pocket cut before it. Its outline ends at that pocket, so the strip of each level closed there and got narrower than the tool: only its ends past the stock's edge were cut, the middle stood its full height and the slope pass met it whole. Now the levels and the slope pass reach into what is already cut (`requests/slope-beside.ts`):

- **What counts as cleared:** the outlines of earlier blind or through pockets and region facings with a flat floor on the same face at or below the level (exact geometry), less what the [truth](#implementation-notes-df280-slice-2) still finds standing there, and `WALL_CLEAR` (0.05 mm) off everything. Not counted: sloped neighbours, operations later in the order, tilted or tiled setups. The room is only as wide as the tool needs, so the earlier pocket's walls and floor are not touched. A level below the neighbour's floor stays closed there, as before.
- **The clearing** takes the strip from the cleared side: [side passes](../plans/proposal-side-entry.md#se-c-implementation-notes) where the level is also open at the stock's edge and adaptive is on, whatever its width; else offset rings at the slot's values, entered from the cleared area. It cuts the step's edge up the slope itself (its region reaches the walls' allowance farther uphill; `within` keeps what is roughed at the wall inside the level), so the walls' ring follows only along the pocket's own walls: none in the air, none along the earlier pocket.
- **The slope pass** may stand its tool's centre over the earlier cut while its tip stays above that floor (a ball's or V-bit's point by the [gap over a finished floor](edge-chamfers.md#a-pointed-tip-over-a-finished-floor-df1683)), and still never below the plane.
- **The neighbour is whole first** (DF1207): until its walls pass the neighbour keeps its wall allowance along the slope, which closes the slope again. So no shared pass puts a slope between the passes of a flat pocket beside it (`plan/slope-neighbours.ts`, outlines whose bounds touch): Share where safe leaves such a pass out, Share with is refused (`dependency`). A plan already shared so is still refused at the export (`cutIntoMaterial`) until it is separated.
- **Left:** a slope that ends below the neighbour's floor keeps the strip there that the tool cannot enter; in a corner between a step and a closed wall the round tool leaves its radius, as anywhere.

### Walls only at walls (DF1152)

When a slope pass follows, a level's walls ring runs only where a vertical wall stands. Along the slope's own step, an open side and an earlier cut there is nothing for it to finish: the clearing cuts the step itself (its region reaches the walls' allowance farther uphill, as [beside an earlier cut](#beside-an-earlier-cut-df1110)), so the slope pass meets the same steps and leave as before, in the same layers.

- **Only where it is quicker.** Beside real walls the ring in runs needs a plunge and a way for each run. It is split only when what it leaves out takes longer than that (`quickerAlone`); else the ring stays whole. So a level without a wall has no ring, and a closed slope keeps its own.
- **As before:** without a slope pass (none, or switched off) the ring is the last cut on the steps and stays; so do a roughing pass's levels and facings.
- **Where the clearing does not fit** (a low strip narrower than the tool with the walls' allowance, cut by neither rings nor side passes) the ring still cuts the step (`leftToRing`, `finishKeepRest`): nothing stands higher than one stepdown for the slope pass.
- **Whether a level is narrow** enough for side passes is judged on the level itself, not on the region grown uphill.
- **A pass that cuts nothing is left out** (DF1160, `idlePasses` and `idleSection` in [`sections.ts`](../../src/core/plan/passes/sections.ts)): cut apart from its clearing, it has no section in the program, so no header line and no tool change; the simulation has nothing to play for it, and Run's Passes list and "Resume at" have no row for it once the toolpath is known. Nothing waits for it: a start past it does not ask whether it is finished, and a start at it starts at what is cut next. Only a pass after one that cuts is left out, so the operation keeps its place and its tool its number.
- Tests: `slope.walls.test.ts`, `idle-section.test.ts`.

## Finishing: the slope pass

`slope` is an optional pass type of a sloped pocket or facing, with its own tool, machined as its own operation `<op>_slope` after the clearing (rank of a finishing pass). Feeds: its tool's (spindle, feed, plunge), as a decorative pass's; a V-bit or tapered ball cuts with its cone (F10/F11 at the full cone, `ap` the stock to leave: [feeds-speeds.md § DF880](../architecture/feeds-speeds.md#cones-on-decorative-and-slope-passes-hardening-df880)).

**By default** (hardening DF299, UX audit 2026-12-08 #3; SFQ3 revised): a new plan, and a rebuild that adds a sloped operation or turns a flat one sloped, give the operation a slope pass when the library has a tool for it (`slopeTool`, [§ Tool rules](#tool-rules-slopetool)); it is placed right after the operation's last pass (`insertPass`), so the machining order is the one an added pass gets. A pass the user removed is not added back by a later rebuild (only fresh or newly sloped operations are considered, `addSlopeFinishes` in `core/plan/build.ts`). Without a fitting tool the operation has no slope pass and shows `slopeSteps` ("Slope left stepped") with the one-click fix **Add slope finish**.

| Param                   | Meaning                                                                                                                                    | Default |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `scallop`               | Target cusp height on the slope, measured normal to it                                                                                     | 0.02 mm |
| `angle`                 | Pass direction: 0 = **across** the slope (along the hinge, constant Z, stepping down the slope), 90 = **along** the slope (up and down it) | 0       |
| `stockAxial`            | The stock the clearing leaves on the slope for this pass (normal)                                                                          | 0.2 mm  |
| `margin`, `marginSides` | DF891: how far short of the chosen sides the pass stops, and those sides ([§ Pass margin](#pass-margin-df891))                             | 0, none |

### A slope finish without a tool (DF1635)

A slope pass that has no tool cuts nothing, so it is none: `slopeSteps` stays, and the clearing goes down to the slope instead of leaving 0.2 mm for it. Until 2026-12-28 the pass silenced the warning, and the slope was cut in steps up to a stepdown too high without a word. `slopeStepsTools` (`plan/passes/slope.ts`) adds to the finding what is missing, from the library:

- **`tool`**: the library tool that fits. The check offers the fix: **Add slope finish**, or **Choose its tool** where the pass is there already.
- **`match`, `widest`**: nothing fits. The check names what to add, a V-bit of the matching angle or a ball no wider than the floor allows, and offers no fix, since the pass would be empty.
- **`pass`**: a slope finish is there, `on` without a tool or `off`. For one that is off the fix is **Turn on slope finish** (DF1641): the button had sent an edit without `enabled`, which changed nothing.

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

- The **tool-centre area**: a pocket's outline inset by the tool's radius (the tool never touches a wall); a facing's region, up to its open edges so the contact reaches them, and off its [closed edges](#closed-edges-of-a-facing-sl1).
- Across: lines along the hinge, from the shallowest to the deepest; along: lines along the fall. Where the area is wider in one part than in another (a deeper pocket cut across the slope gives the tool room there), a row runs along each straight side the walls set, and the rest are spread between them, so the narrower part keeps its outermost row (DF1207: rows spread over the full width left up to 2 mm there). Every row runs the same way, in climb milling ([§ One way, climb](#one-way-climb-df982)).
- Entry of each row: rapids to the retract height, across, and down to 1 mm over the material the truth before the pass holds under the tool (`clearTip`; without a truth the retract height), then a feed down to the row at the plunge rate. No rapid in material.
- **Breakout** (SF8): the tool's tip stops `SLOPE_BREAKOUT` below the stock bottom: the pass leaves out the axis positions whose tip, resting on the plane, would go lower (the area loses the half-plane where `plane + rest offset` is below that; the clearing cut through there). Chosen over running those positions at the clamp height: simpler, no moves in air, and the same surface, since a tool held at the clamp cannot reach lower on the plane either. Left at the foot of the bevel: the plane within `R(1 − cos θ)` (a ball's) of the clamp, i.e. up to `R(1 − cos θ) − 0.5` mm above the stock bottom (a Ø6 ball on 45°: 0.38 mm; a Ø3 ball or a V-bit whose flank matches: none).
- **Walls:** the vertical walls are finished by the clearing's walls pass level by level. At the foot of a wall the slope pass leaves the tool's shape (a ball's radius, a V-bit's cone), as a floor fillet, no higher than the clearing's step there. A note says how high and how far from the wall (`wallFoot`, DF1636, read from the simulated stock: [standing material](safe-links.md#standing-material-df1115)). At a closed low end the clearing cuts one more level where its tool just fits, when that is 0.2 mm or more below the last one: the levels in equal steps stopped up to a stepdown early there. What a Ø `D` flat end mill must leave at that wall is `D · tan θ` plus the leave; a ball alone leaves more. A Ø 6 ball in a 0.5 mm deep pocket at 2° leaves up to 1.2 mm within 2.5 mm of the wall.

### A top edge without a wall (SL6)

A sloped pocket of depth 0 starts at its surface: at its top edge there is no wall, but the slope pass stayed a radius off it, and a strip stood along the edge (0.2–0.3 mm at 12–25°, 2.2 mm at 70°). Past that edge the plane lies above the surface, so a tool resting on it cuts nothing there. The tool's centre now goes as near to that edge as the tool needs to touch the floor there: a ball to R sin θ, a V-bit whose flank lies on the slope no farther than before (`openTop`, `requests/slope-closed.ts`). It keeps its radius off the other edges, off workholding, and off what the design keeps higher beside it (read as for [a facing](#closed-edges-of-a-facing-sl1)). A pocket of any other depth has a wall there and is cut as before. Tests: `slope.shallow.test.ts`.

### Closed edges of a facing (SL1)

A facing's region may end at standing material. The tool's centre ran to that edge as to an open one, so the ball cut up to its radius into the part, as deep as the slope (3.1 × 14.9 mm in a 20° slope 40 mm long). Now each place the centre may stand is checked against the **design** beside the region (`closedCentres`, `requests/slope-closed.ts`):

| Beside the edge                                            | The tool's centre                                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Nothing of the design cut there: a wall up to the face     | Stays its radius off, as in a pocket                                                        |
| A flat floor, or another slope that rises there (a valley) | Goes on as long as the tool, resting on this slope, does not reach into it                  |
| The design is lower there (a ridge), or the stock ends     | Goes up to the edge                                                                         |
| Waste outside the part's frame or outline                  | Goes up to the edge, but not where its tip would cut a tab or a skin; other parts are walls |
| Waste that another face's outline holds the part in        | A wall: its tabs lie at this face                                                           |

It reads the design, not what is cut so far, so the order of the operations changes nothing. The line where a wall is as high as the slope is cut a few µm off its place: the 2D library drops whole pieces, without an error, where two edges lie 1 nm to 10 µm apart, and a slope that starts at its region's edge has its line there. So a region that also reached the stock's edge lost a wall and the ball cut 2.9 mm into it; the two sides of the cut are now added up, and a cut that does not add up keeps the tool out of the whole surface (2026-12-26). A hole, a step or a Line beside the region counts as wall: the safe side. At a closed edge the slope keeps the tool's round, as at a pocket's wall. The pass margin counts from the tool-centre area, so from the wall plus the radius. Tests: `slope.closed.test.ts`.

### One way, climb (DF982)

The rows were cut zigzag: every second one conventional. On a light router the cutter is pushed off the slope in one direction and pulled into it in the other, so neighbouring rows differ in height and finish (the user's 40_clamp slope in aluminium). Every row now runs the same way, the finishing rows and the step layers alike:

- **Which way is climb** (`rowDirection`, `core/toolpath/slope-finish.ts`). The spindle turns clockwise seen from above (M3), so the cutter climbs when the material it takes is on the **right** of its way (as a pocket's walls do, cut counter-clockwise). **Across:** the tool rests on the plane uphill of its axis and the standing step is uphill too, so uphill is on the right. **Along:** the rows go **up** the fall, so the tool meets the slope with its flank and not with its tip, and step from left to right: what is not cut yet lies on the right. The first row along opens the slope on both sides.
- **Between rows** the tool goes straight up to the retract height, across and down by rapids; where it is proven clear only 1 mm up, back over the row and across ([DF1151](../plans/proposal-side-entry.md#staying-down-df1151)). Nothing is fed but a row and its plunge, so no link can meet standing material, in any layer. (A fed link down on the plane cut the closed ends conventionally, up to 0.5 mm deep.)
- **No zigzag option.** A finishing pass that cuts half its rows conventional has no use on these machines, and the time it saved is small.
- **Cost:** one retract, rapid back and plunge per row. The 40_clamp's Bottom setup: 1893 → 1936 s with its 21 rows (1873 s with the 15 that [DF983](#taking-the-steps-df904) leaves).

### Taking the steps (DF904)

Each clearing level leaves a step standing up to one stepdown + the leave above the slope, highest at its corner (2.32 mm on the 40_clamp: 2.04 mm levels + 0.28 mm). A row of the slope pass downhill of a corner meets it within its footprint; a V-bit's cone is short (3.175 mm for a Ø6.35 90° V-bit), so the corner stands over the cone and its shank would rub it: the material check refuses the pass (`cutIntoMaterial`, hardening DF904). Where a step meets a closed end wall the flat tool leaves the corner's round in plan, a step reaching further down the slope (the user's 40_clamp: 1 mm at Front was needed for that alone).

The pass takes the steps itself (hardening DF904, option (b) of the row):

- **Layers.** Before its finishing rows the pass runs **step layers**: its own rows again, lifted above the surface the finishing rows ride on, highest first. Over the truth before the pass (slice 2's `slopeTruth`) the material standing over each finishing row is measured along the row with the **tool's own shape** (`cutTip`: how far the tool would have to rise at each point to cut nothing). Its highest value H is taken in n + 1 **equal bites** of at most `c`, the finish being the last: layer k lies `k · H / (n + 1)` above the finish, n the fewest that fit. At most the cutting height ÷ `c` layers (none higher than the cone). The finishing rows are those without layers, unchanged.
- **No layer in air** (hardening DF983). A layer runs only where the material stands higher than it, with a 1 mm lead at each end; runs less than 10 mm apart are joined, a row with nothing to cut is left out, and since no layer lies above H no layer is empty. Before, layers came every `c` from the finish up, as long as any material stood higher than the plane + lift within R + 2 cells of a row. That test left out the cone's shape: on the 40_clamp the corner rounds at the closed end walls stand 4.1 mm above the plane, but the V-bit, tangent to the wall, passes under them with its cone (they lie 3 mm from its axis, where the cone is 3 mm up). Along the rows the steps stand 1.9–2.0 mm, so the layers at 3.0, 2.5 and 2.0 mm, 9 of the 18 layer rows, cut nothing.
- **Layer depth** `c` (`layerDepth`, `core/toolpath/slope-finish.ts`): the cutting height H (a V-bit's cone, else the flute length) less what a row meets within the check's footprint (`FOOTPRINT_INSET` inside the radius, `r = R − 1 mm`): material up the slope (`r · g`) or left by the layer above's row end at the cone's height there (`s(r)`), the larger; less a cell's rise on the plane or the cone (`0.5 mm · max(g, cone slope)`: the check's cells hold their highest material). A Ø6.35 90° V-bit on 45°: 3.175 − 2.175 − 0.5 = 0.5 mm. A ball's flutes are long, so it gets no layers in practice; a tool without a flute length none.
- **Why no bite is larger than `c`.** A row moves nowhere but along itself and straight down at its start. At every point of it, either the layer above cut there, or it was left out because the material stands no higher than that layer. Both leave at most one bite. The measure errs to the high side (each truth cell counts with the tool's surface where the cell comes nearest to the axis: at most 0.07 mm more at 0.1 mm cells), which can add a layer but never a deeper bite.
- **Why not cap the clearing's stepdown** (option (a)). Measured on the clamp (`e2e/fixtures/clamp-40.dfyom`, Pocket 1): with the stepdown capped the refusal moves to the steps' corners at the closed right end and goes only at 0.5 mm, where the clearing takes 3694 s instead of 739 s (2.13 mm). The layers cost the slope pass 82 s there when built (13 → 95 s, 6 layers; 4 since DF983) and keep the user's stepdown, entered or the calculator's.
- **Still refused** when the clearing leaves more than the layers take (more than the cone + one layer above the slope: an entered stepdown deeper than the slope, a clearing turned off): **Add margin** stays the fallback ([§ Add margin](#add-margin-df891); its search tries the pass without layers, over the same field).
- **Not a check of the clearing:** the layers would also take a slope that was never cleared, bite by bite. What the clearing leaves above one stepdown is refused by [safe-links.md § Standing material](safe-links.md#standing-material-df1115) (hardening DF1115).
- **Noted:** info `slopeLayers` on the slope operation ("Slope steps taken in layers"), param `layers` (how many), from its current toolpath (`Toolpath.slopeLayers`).
- **Feeds:** the pass's own (rated at its stock to leave, [DF880](../architecture/feeds-speeds.md#cones-on-decorative-and-slope-passes-hardening-df880)); a layer takes at most `c` (0.5 mm on the clamp) of a step's corner, a small section beside the finish's full-cone band.
- **Tests:** `plan/passes/slope.layers.test.ts` (a Ø12 90° V-bit behind an entered 4 mm stepdown: layers in equal bites of at most half a millimetre, the same finishing rows, no hit; refused without the layers; the stepdown kept; DF983: on the stock no layer row in air and none meeting more than `c`, also over a slope half cut away before), `plan/slope-margin-fix.test.ts` (the clamp as it stands and with the calculator's stepdown: no refusal, no margin, the note, the setup exports; an entered 6 mm stepdown: refused, Add margin 4 mm at Front clears it).

### The valley of two slopes (SL10)

Two floors that end at one line and rise from it, at least one of them a slope, are cleared one by one. Each flat tool stops above its own slope, so a **fin** stands along the line: about one stepdown plus the tool's radius times the gradient. What becomes of it:

| Floors                                 | The fin                                                                                                                                                                             | Finding (warning)                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Facings (each finish runs to the line) | The first finish that reaches it takes it in one go: 7.2 mm at a 50° slope, Ø6 ball, 1.8 mm stepdown. The finish's own layers do not help: they only keep the cut within the flutes | `valleyCut`: how deep the finish cuts, over what, where, and how much more than one stepdown |
| Pockets (each finish stays inside)     | It stays on the part                                                                                                                                                                | `floorStanding` ([DF1115](safe-links.md#standing-material-df1115)): its height and place     |

`valleysOf` (`src/core/plan/valleys.ts`) finds the lines from the design's regions and floors; `ValleyMeter` (`src/core/toolpath/valley.ts`) reads the finish's own moves against the setup's stock, so it holds whatever the order of the operations. It gives the depth reached over `STANDING_AREA` or more. **At the ends of the line** the clearing leaves a post of about 2 × 2 mm nearly as high as the raw stock, the deepest cut of all (13.6 mm at 35°, 2.7 mm along the line); a cut there that is deeper than along the line is told with its own depth and place, also when the line itself stays silent (DF1485; from 1 mm² on). The field holds each cell at its highest, so the number errs up to 1 mm high. A valley the finish cuts within one stepdown, its ends too, is silent. A slope without a clearing of its own is all finish, valley or not, and is not told here. Clearing touching slopes as one region comes later. Tests: `valleys.test.ts`.

### Pass margin (DF891)

The pass can stop short of chosen sides of its region and leave them to a later operation (hardening DF891, user TG #1048; [proposal-pass-margins.md](../plans/proposal-pass-margins.md), PMQ1–PMQ4 (a)):

- **Params.** `margin` (a length, ≥ 0) and `marginSides`, any of `uMin`, `uMax`, `vMin`, `vMax`: the sides of the tool-centre region's box in the operation's face frame, shown as **Left**, **Right**, **Front**, **Back** as the face sees them. Stored as entered on the slope pass; `plan.operation.update` takes `marginSides` as a comma-separated text (`"uMin,vMax"`, `""` none) and `plan_get` returns the array. Default 0 and no side: nothing changes (byte-identical toolpaths).
- **Toolpath** (`marginBox`, `core/toolpath/slope-finish.ts`): the tool centre stays inside the box of the tool-centre region (a pocket's outline inset by R, a facing's region; taken before the material, the workholding and the breakout cut the area down: `bounds` on the generator's operation) moved in by `margin` on the chosen sides. A pocket's tool edge thus stops `margin` short of its wall, leaving a strip `margin` wide at the cut top. Rows whose line misses the box are dropped and the rest re-spaced over what is left; a row is cut to the box (Liang–Barsky): a side across the rows shortens each, one along them drops rows. A side of any outline is its box's side.
- **Refused** when the margin leaves nothing of an area that had something to finish: error `slopeMarginEmpty` ("Margin leaves no slope to finish") from the request.
- **Noted** while it applies: info `slopeMargin` on the pass field `margin` ("Slope left short"), params `margin` (mm) and `sides`; its (i) says a later operation must cut the strip.
- **Stock:** nothing new: the simulation, Run's stock and the material check sweep the toolpaths, so the strip stands where the margin left it and later operations are checked against it. Design readers keep the flat-at-the-shallowest view (SF6).
- **UI** (PM3): under Stock to leave, **Margin** (a length, default 0 mm shown as the default) and **Margin sides**, four toggles **Left**, **Right**, **Front**, **Back** (`ToggleSet`, any on; each with its tooltip and accessible name; `MarginSides.tsx`), each with (i) and More › to the help article's Slope margin. Each writes its own param (one update); the last side off clears `marginSides`.
- **Add margin** on `cutIntoMaterial` of a slope pass: [§ Add margin](#add-margin-df891).

### Add margin (DF891)

The material check's `cutIntoMaterial` of a slope pass ([safe-links.md § Material check](safe-links.md#material-check-df224)) carries the one-click fix **Add margin** when a margin clears it (PMQ3 (a); `core/plan/slope-margin-fix.ts`):

- **Search.** Over the field as the program leaves it just before the pass (the check's own field, the program up to the pass cut into it), the pass alone is generated again and re-checked: each side alone first (Left, Right, Front, Back), then both ends of an axis (Left and Right, Front and Back); margins in steps of 0.5 mm, up to the tool-centre region's extent across the side (half of it for both ends). The least margin wins, ties in that side order; the pass's own margin and sides are kept (a fix only adds). None clears it: no fix, the finding stays.
- **Why searched, not the side nearest the hit.** The check reports an operation's first hit only. On the 40_clamp ([proposal § The case](../plans/proposal-pass-margins.md#the-case)) that is a row's end, while the whole row runs under the clearing's floor; only the foot's margin (Front, 2.5 mm) clears it. Since [DF903](#roughing-stepped-levels) the clearing cuts every level there, and since [DF904](#taking-the-steps-df904) the pass takes the steps' corners in layers, so the clamp needs no margin; with an entered 6 mm stepdown (the slope left to the V-bit) the fix is 4 mm at Front.
- **Finding params:** `fixMargin` (mm) and `fixSides` (comma-separated) beside the hit's `x y z material role` (flat, as every finding's params); an agent applies them with the same update. Cached with the check (`currentSlopeMarginFixes`).
- **The fix** (`finding-fixes.ts`, DF300): one `plan.operation.update { passes: [{ type: 'slope', params: { margin, marginSides } }] }`, one undo step; label **Add margin**, tooltip "2.5 mm at Front"; a group of such findings gets **All n** as other fixes do.

### Tool rules (`slopeTool`)

- Takes: ball, bull nose, tapered ball, V-bit (chamfer mill). A flat end mill is refused (error, `slopeTool`): it leaves steps.
- The automatic tool (a new slope pass, tool `null`): a V-bit or tapered ball whose flank matches the slope within 1° (largest Ø), else the largest ball or tapered ball whose Ø is at most a third of the region's narrowest side, else (DF1169) the smallest one up to half of it, else none: `slopeNoTool` (error on the pass) naming the slope's angle and the matching V-bit angle (180° − 2θ). Up to a third, the round the ball leaves at the foot of the walls stays a small part of the floor. Up to half, at least half the width is still finished; that is better than a floor left in steps, which a chamfer on its edge [cannot be cut beside](edge-chamfers.md#a-sloped-face-left-in-steps). The tool never cuts below the plane or into a wall at any Ø.
- The finding `slopeFlank` (warning) when a V-bit's flank misses the slope by more than 1°; `slopeReach` (error) when the deepest cut is past the tool's flute length (the existing reach rule).

## Drawing, simulation and Design

- **Design** draws the sloped floor as the removal's floor; its plane is drawn **through the slope** (DF890: the floor's own plane, its heavier line the floor's shallowest line; [proposal-plane-placement.md](../plans/proposal-plane-placement.md#draw-it-through-its-slope)). The inspector's Depth group gets **Floor** Flat \| Sloped; Sloped shows the **Plane** (the part's planes on this face) with **New plane** (a plane on the face, made by `design.plane.set`: DF890, falling toward the stock edge nearest the region, `slope-depth.ts` `nearestEdge`; the front hinge when two edges are as near), **Edit plane** (selects it: the plane inspector's **Falls toward** and angle, [DF890](../plans/proposal-plane-placement.md)) and the plane's angle; help under (i). **DF572:** a new plane's angle fits the operation (`core/design/slope-depth.ts` `fittingSlopeAngle`): the floor falls by half the material left under its shallowest point across its region, in whole degrees from 1° to 15° (15° when the region is not known in design: a rotated or named shape); Sloped with no plane on the face makes one so. A refused update (the floor still does not fit) keeps the chosen plane on screen, so its angle or hinge can be changed and the choice sent again; Flat forgets it.
- **Plan:** the slope pass in the Passes tab (tool, Scallop, Direction Across \| Along, Stock to leave, Margin and Margin sides, each with (i)); the drawing draws its toolpath; the simulation draws the slope from the truth (the tri-dexel's mesh reads inclined surfaces). A finished sloped floor is drawn without its clearing's lines ([slice 3](#implementation-notes-df280-slice-3)).

## Verification

Against the stock truth (as the stock-consistency tests): rough + finish of a sloped pocket on a fixture swept on a fine height field; (a) no point of the truth below the sloped plane by more than the sampling tolerance (no gouge), (b) inside the finish area the material above the plane is within `scallop` + tolerance, (c) no rapid in material, (d) flat floors: every golden byte-identical. The direction (DF982): the volume each row takes on the stock lies right of its way (`plan/passes/slope.climb.test.ts`).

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
- **Walls runs** (`region-pocket.ts` `keptRuns`, `finishKeepTop`): a partial ring's runs are cut short to the material (from the last tool position before it, whose tool reaches none, to the first after it: entries and exits in air); a gap of air between two runs no longer than the plunge it saves is cut through (one entry less; the ring is the walls' own path at that Z, so no gouge); every gap short: the whole ring with its leads. The runs enter from just above the highest material over the level's region (`finishKeepTop`, the truth's conservative top) instead of the retract plane, and cross between runs there when the straight link stays inside the walls' tool-centre region (else over the retract plane): no rapid into material. A run that starts past the stock's edge beside its standing side goes down at the plunge feed instead ([safe-links.md § Beside the stock](safe-links.md#beside-the-stock-df987)).
- **Simulation:** a finished sloped floor (its slope finish cut by the playhead, or shown in the dock) is drawn without its clearing's **and walls'** lines (the walls' level rings cross the slope at each step) and without its roughing operation's (`plan-scene-toolpaths.ts` `slopedFloors`; PW15b's `decoratedFloors` now hides a decorated floor's roughing operation too). An Operation or Pass scope starts from what the earlier operations left: those count as cut (`simCut`; PW15b counted only the scope's own). The e2e's close-ups view from behind, high and from the right (`fromBehind`): a floor falling to the back faces the view, and in the overlap the step where the 10° floor meets the deeper 20° one shows both angles.

**Numbers** (`plan/passes/slope.overlap.test.ts`, swept on a 0.1 mm field):

| Case                                                           | Before                          | Slice 3                                                                   |
| -------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------- |
| Overlap fixture, second pocket (20°): fed in air of fed length | 493 of 2349 mm, 74.8 s          | 387 of 2243 mm, 72.8 s (walls cut in air 153 → 61 mm, plunges 26 → 12 mm) |
| 50 × 30 pocket, 15°, Ø6 clearing + ball Ø6 finish              | clearing 61.8 s (211 mm in air) | with a Ø12 roughing: roughing 41.4 s, clearing 39.7 s (267 mm in air)     |

The overlap's stock left is unchanged (largest difference 0.000 mm), no point below either plane, no rapid into material. What the second pocket still feeds in air is its clipped levels' clearing (offset rings over the material sliver the first slope left; about 170 mm) and links, and the whole rings' leads (65 mm). The rough pass makes the clearing shorter but the total longer on this small pocket with the test's equal feeds: the clearing re-cuts the steps between the roughing's coarser levels at its own stepdown (what is left for the finish is the clearing's steps either way).

## Negative depth: a slope that runs out (DF1196)

Status: accepted by delegation, 2026-12-22, with its recommendations; **built** ([ND-1](#implementation-nd-1), [ND-2](#implementation-nd-2), [ND-3](#implementation-nd-3); hardening [DF1196](../plans/archive/log-2026-12.md#df1196), the user: "allow negative depth for sloped pockets if possible"). Amends SF2 and SF6.

### What it means

The depth is read at the floor's shallowest point (SF2). Negative, that point lies **above** the surface the pocket starts from (`on`): the floor meets the surface inside the outline, at the **run-out line**, `|depth| / tan θ` from the shallow end. Beyond it the pocket cuts as any sloped pocket; before it there is nothing to cut.

- **Cut:** everything inside the outline above the floor plane, as always. The floor formula of [§ Model](#model) stays; only its sign is freed.
- **At the run-out line:** no wall. The slope ends in the surface with a feather edge.
- **Example:** depth −2 mm at 15° over a 20 mm pocket runs out 7.46 mm from the shallow end and is 3.36 mm deep at the other.

**Why not just draw the pocket shorter, at depth 0?** The solid is the same, the cut is not: the slope pass keeps the tool inside the outline, so with an outline that ends at the run-out line the last tool radius of the slope is left as steps. With an outline that goes past it, the tool passes over the line and finishes the slope to its edge.

### Design

| #   | Decision                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ND1 | **Depth may be negative when the floor is sloped,** pocket and facing alike. A flat floor keeps its rules (pocket > 0, facing ≥ 0)                                                                                                                                      |
| ND2 | **Readers of a flat depth get `max(0, depth)`;** the slope's `z0` is computed from the real depth. SF6 stays true: they under-claim                                                                                                                                     |
| ND3 | **Something must be cut:** the deepest point over the region lies below `on` (`slopeCutsNothing`, at `depth`, with the depth at which it starts to cut). Read from the resolved outline, so rotated and named shapes count                                              |
| ND4 | **Material above `on` inside the outline** (a pocket on an earlier floor whose outline reaches over the higher step) is cut down to the plane, before the run-out line too, as every pocket cuts what stands in its outline. The preview shows it, being the real solid |

Alternatives, not chosen: a "Runs out at" distance field (a second way to give the depth; it becomes a read-out instead); depth read at the deep end (changes every sloped pocket's meaning); the outline trimmed to the run-out line by itself (loses the finish past the edge).

### What the model needs

- **Geometry:** measured on the present kernel. With the input's `depth` clamped to 0 and `z0` from the real depth, `sloped()` in [`geometry/operations.ts`](../../src/core/geometry/operations.ts) needs no change: at 15° over 20 × 10 mm, depths 0, −1, −2 and −4 remove 535.898, 354.559, 210.539 and 34.463 mm³, the closed form to 0.0002. Passing the negative depth through fails ("loft levels must go downward"), so the clamp in `withSlope` ([`geometry-input.ts`](../../src/core/design/geometry-input.ts)) is the whole change.
- **Toolpath** ([`toolpath/requests/slope.ts`](../../src/core/toolpath/requests/slope.ts)): the stepped levels already keep to the side of the plane that is below each level, and start at `on`. The slope pass is limited to where material stands; without a stock model it must be cut at the run-out line plus one tool radius. `surface` uses the clamped depth.
- **Entries:** a level's area is open towards the run-out line only in the air above `on`; the entry rules stay (ramp or helix inside the level's area).
- **Checks:** the roughing depth check, `fittingSlopeAngle`, `slopeDeepest` ([`slope-depth.ts`](../../src/core/design/slope-depth.ts)) and `slopedBelowTop` ([`plan/checks.ts`](../../src/core/plan/checks.ts)) take the signed depth for the plane and the clamped one for "how far below `on`".
- **Drawing:** the preview shows the solid; no wall is drawn before the run-out line.
- **`dfm.cornerSharp`** and wall findings only where a wall exists: corners before the run-out line are not cut.

### UI

- The Depth field accepts a minus when the floor is Sloped. A read-only fact under it, only when negative: **Runs out** `7.46 mm`.
- In the view the outline before the run-out line is dashed.
- Switching to Flat with a negative depth: the field shows the refusal; nothing is changed silently.
- The (i) of Depth and the help article [`pocket.md`](../../src/core/help/articles/design/pocket.md) say what a negative depth does.

### Agent API

`depth` of `design.pocket.*` and `design.facing.*` takes a negative quantity string; no new arg. The rule goes in the primer's slope line and the refusal, so `tools/list` stays as it is (0; a description on the field would cost ≈ 40 characters).

### Edge cases and tests

- Volumes against the closed form at 0, −1, −2, −4 mm; at the depth where nothing is cut any more: refused.
- A rotated rectangle and a circle (the run-out line crosses the arc); a breakout (SF8) with a negative depth: the slope goes from surface to underside.
- A whole-face facing: the bevel starts away from the hinge edge.
- A pocket on an earlier floor beside a higher step (ND4).
- Toolpath: the finish reaches the run-out line (heightmap: no step left at the edge), no feed move above `on` further than one tool radius past the line, every entry in the level's area.
- An expression that turns negative after a parameter change; a flat pocket still refuses it.

### Build order

| Slice | What                                                                                            | Size       |
| ----- | ----------------------------------------------------------------------------------------------- | ---------- |
| ND-1  | Rules ND1–ND3, the clamp, volumes, findings, SF2 and SF6 amended                                | S: ½–1 day |
| ND-2  | Toolpath: levels, slope pass past the run-out line with and without a stock model, reach checks | S: 1 day   |
| ND-3  | Field, Runs out, the dashed outline, help                                                       | S: ½ day   |

### Implementation (ND-1)

- **Rules** (`design/validate.ts`): a sloped pocket's or facing's depth has no lower limit of its own; `checkRunOut` refuses one at which nothing is cut (`slopeCutsNothing`: the deepest point less than 0.001 mm below `on`) and names the depth it starts at. The floor's fall comes from `slopeFall` (`design/slope-depth.ts`); a rotated or named shape's from its placed bounds (`ShapeFacts.bounds`), which need the 2D port: a check without it passes, as the other shape facts do.
- **The clamp** (`flatDepth`, `design/operation.ts`): the geometry's `depth`, the `.floor` surface, claims, feeds and reach of flat readers take `max(0, depth)`; `slope.z0` comes from the real depth.
- **Findings:** sharp and small corners are named where a wall stands only. A chamfer of the outline has no edge before the run-out line (`edge-height.ts`).
- **Tests:** `design/sloped-floor.test.ts` (volumes at 0, −1, −2 and −4 mm, a rotated rectangle, a circle, a breakout, a whole-face facing, a step in the outline, an expression that turns negative, the refusals).

### Implementation (ND-2)

- **Mark:** the geometry's `slope.runsOut`, set for a negative depth only, so every other sloped floor keeps its input and program.
- **Clearing** (`slopeRoughRequest`): the levels start at `on` and keep to the plane's low side, as before. Where the stock before the operation stands higher in the outline (ND4), they start at its top (`stepTop`), so the step is cleared in steps down to the plane and the finish meets its allowance only.
- **Slope finish** (`slopeRequest`): its tool-centre area ends one tool radius past the run-out line; with a step in the outline it goes as far as the step stands.
- **Reach and checks** read the signed depth for the plane (`slopeDeepest`), the clamped one for how far a flat reader sees. The rest-material estimate of a slope beside a flat floor (`slope-pair.ts`) skips a floor that runs out.
- **Tests:** `plan/passes/slope.run-out.test.ts`, on a height field: with and without the stock before it, a ball and a V-bit on its flank, a whole-face facing, a step; no step left at the line, nothing cut before it or below the design, no rapid in material, entries in the level's own area, no finding after generating.

### Implementation (ND-3)

- **Field:** Depth took a minus already; the core's rules decide. **Runs out** (`RunOutReadout`, `SlopeField.tsx`) stands under it in pockets and facings, also in a plan copy, from `runOutDistance` (`design/slope-depth.ts`). Flat with a negative depth is refused at Depth and the floor stays Sloped.
- **View** (`runOutSides`, `outline.ts`): the selected operation's outline is parted at the run-out line, solid where the slope cuts and dashed before it. The outline at the floor's shallowest level is not drawn: it would hang above the surface.
- **Help:** the (i) of Depth, [`pocket.md`](../../src/core/help/articles/design/pocket.md), [`facing.md`](../../src/core/help/articles/design/facing.md); the primer's slope line.
- **Tests:** `modes/design/SlopeRunOut.test.tsx`, `outline.test.ts`, `e2e/sloped-floor.e2e.ts` (to a generated plan).

### Open questions

1. **NDQ1 – Facings too?** _Recommendation: yes._ Same model, same clamp; it makes the bevel that leaves a flat land.
2. **NDQ2 – How far may the depth go below 0?** _Recommendation: as far as something is still cut_ (ND3), no other limit.
3. **NDQ3 – The finish past the run-out line: how far?** _Recommendation: one tool radius,_ enough to leave no step; not the whole outline.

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
