# Covering finish

Status: accepted (2026-12-24, slices FP1–FP3 and FP6, DF1356–DF1358, DF1361) · Proposal: [proposal-facing-patterns.md](../plans/proposal-facing-patterns.md) · Code: [`passes/cover.ts`](../../src/core/plan/passes/cover.ts), [`cover-findings.ts`](../../src/core/plan/cover-findings.ts), [`requests/cover.ts`](../../src/core/toolpath/requests/cover.ts), [`toolpath/cover.ts`](../../src/core/toolpath/cover.ts)

A pattern as the finish of a facing or a [pocket's floor](#on-a-pockets-floor): its [floor pass](plan-v0.1.md#the-floor-levels-own-pattern-df1002) cuts the whole face down to its size in crosshatch or rings instead of rows. It is a value of the floor pass's own **`floorPattern`**, next to `zigzag` and `oneWay`: `crosshatch`, `rings`, `outlineRings`.

## Size

- **Leave** (`floorAllowance`; with a covering pattern 0.05 mm by default, 0.02–0.3, less than the depth): the facing's levels stop this far above the face and the pattern cuts at the face, as every floor pass does.
- The leave belongs to the floor pass. Switched off, deleted or set to rows, the facing cuts to the face by itself.
- A pattern the plan refuses is an error on the facing: nothing of it is generated until the pattern is changed.
- The leave never stays behind. What the pattern's tool cannot reach but the clearing's can, the clearing itself cuts to size ([beside walls](#beside-walls-and-clamps)).

## Coverage

- Every full set of the pattern covers the face alone. Rows are at most one stepover apart. They run until the tool centre is half a stepover past the outline, so the flat end passes over every corner, whatever the outline's shape.
- **Stepover**: the floor pass's own. Default 40 % of the tool Ø, at most 90 % of the tool's flat Ø; rows with a bull nose keep that limit too.
- The tool then reaches past the outline by its radius and half a stepover: the **reach**. What stands there is kept off as [below](#beside-walls-and-clamps).
- On a part with a frame, the waste beside it stands at the stock's face. The facing's overshoot grows to the reach there, so the pattern does not run into it.

## Crosshatch

- Two sets at the same Z, `angle` (45°) and `angle2` (`angle` + 90°), at least 15° apart, measured from the machine's X.
- `bothWays`: `on` (default) steps to the next row at the feed; `off` cuts every row from the same side and lifts between rows.
- A row that starts a set or follows a lift starts beside the stock when the tool is clear there: no stock, no clamp, inside the machine's travel. Otherwise it ramps along its row at 3°.
- The way down is always at the plunge rate, from the retract height or, over what the levels before have cut, from 2 mm above it.

## Rings

`floorPattern: rings`: closed circles about one centre, one stepover apart, cut from the inside out ([`toolpath/rings.ts`](../../src/core/toolpath/rings.ts)).

- **Centre**: the middle of the face's bounds, moved by `centreX` and `centreY` (machine axes, default 0, at most 1000 mm). It may lie outside the face.
- The first ring has a radius of half a stepover, so the flat end passes over the centre: nothing stands there. A small eye stays visible. The last ring reaches the farthest corner.
- Rings are true arcs (`G2`/`G3`). Where a ring leaves the area it is cut into arcs that end where the rows would.
- **Direction**: the facing's own; climb runs counter-clockwise, with the uncut face on the tool's right.
- **Entry**: a ramp of 3° along the ring itself. An arc that starts at the edge starts beside the stock when the tool is clear there within 2 × Ø.
- **Links**: from a whole ring the tool leaves along the tangent, at depth, until it is on the next ring, which cuts over the step. Each step starts where the last one ended, so they never line up. Between clipped arcs the tool lifts to 2 mm above what the levels before have cut.

## Outline rings

`floorPattern: outlineRings`: round rings in the middle that morph, ring by ring, into the outline of the face ([`toolpath/outline-rings.ts`](../../src/core/toolpath/outline-rings.ts)).

- **Blend**: c is the centre, ρ its distance to the nearest edge, B(θ) the distance to the outline along the ray at θ. Ring t (0 < t ≤ 1) is `r(θ, t) = t · [(1 − w) · ρ + w · B(θ)]` with `w = t^morph`. **Morph** (`morph`, 0.5–4, default 2): higher keeps the rings round for longer. At 1 the change is even and the corners show from the fourth ring; at 2 the middle stays round.
- Rings never cross: B ≥ ρ, so r grows with t on every ray.
- **Levels**: on the ray to the farthest point of the outline the rings are evenly spaced by at most the stepover; on every other ray they are closer. The first ring lies within half a stepover of the centre, as with `rings`. So no point of the face is more than half a stepover from a ring.
- **The last ring is the outline itself**, whatever its shape, corners and narrow places included; the tool overhangs the edge by its radius. That is within the reach the checks keep open.
- **Centre**: the point that sees the whole outline and lies farthest from it, the middle one where several do. In a convex outline that is the centre of the largest inscribed circle. It is not adjustable.
- Entry, direction and links are those of [rings](#rings). The step to the next ring goes on round by at least 6° and by four times its width, a quarter of the ring at most.
- **Moves**: rings are fitted with lines and arcs within 0.01 mm of the curve, and the levels keep that much of the stepover. On 100 × 60 mm at 900 mm/min a program has about 490 of them, the shortest 0.2 mm. Its densest 15 moves, what GRBL's planner holds, need about 6 blocks a second at the default and 17 at morph 0.5.

| Outline                                                    | What happens                                                                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Convex                                                     | Exact                                                                                                                                 |
| Concave, but one point sees the whole outline (L, T, plus) | Exact. Rings bunch up at the inner corner                                                                                             |
| No such point at least half a stepover inside (U, C)       | The rings of its convex hull, clipped to the area and linked above the face, then one along the outline. The note `coverHull` says so |
| Several pieces                                             | Each has its own rings                                                                                                                |
| A hole                                                     | The rings of the outer outline stop at it; what stands in it is not looked for, so it is not crossed at depth                         |

## Beside walls and clamps

FP6 (DF1361). **What stands** is read from the plan, in machining order, as the [region stack](../architecture/stock-model.md#the-region-stack-sm-7) does; only what the setup and the plan contain counts:

- material beside the face that no earlier operation has cut down to it: a wall, an island, the waste where a facing [stops at its frame](../plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998);
- workholding whose top and margin are above the face, with its margin;
- the frames of other parts.

What the clearing's tool cannot enter (inside corners, gaps) stands too, so a smaller floor tool never meets full-depth stock there.

**The pattern** keeps its centre the tool's radius and an allowance off all of it: 0.1 mm, or 4 % of the flat Ø where that is less. **One contour** then runs along it at the tool's radius, at the same Z, in the facing's direction. It cuts what the clipped pattern leaves.

- **Size** holds right up to the wall. A point the contour does not pass over lies at least the flat radius from it, so half a stepover (at most 45 % of the flat Ø) never leads into the strip the pattern keeps off. Inside corners keep the tool's radius, as after every floor pass.
- **The mark**: along the wall a plain track one tool Ø wide, over the ends of the pattern: a frame. The tool's side runs at the wall's line, where the clearing already ran, and only the leave is cut there.
- **At a wall** a stroke starts on a 3° ramp along itself, never by a plunge, and stops without a dwell. The contour cuts over both ends. A ring cut by a wall is linked by a lift. With workholding on the face the lift goes to the clearance height, else to the retract height.
- **Outline rings** follow the outline of what the pattern may reach: the face's edge where it is open, the kept-off line at a wall. Beside walls they stay whole.
- **Under a clamp** nothing is cut: the stock stays there as high as the clearing leaves it. The check `plan.workholding.unmachined` names the clamp and the area. The clearing goes round it [as without a pattern](workholding.md#keep-out-in-toolpaths), with an overshoot of at least the reach.
- **A larger floor tool** does not reach as far into corners and narrow places as the clearing's. The clearing cuts those places to size in a level of its own; the note `coverRest` gives their area.

## On a pocket's floor

FP6. The floor pass of a blind pocket takes the same `floorPattern`; without one its rows are the offset rings of a pocket.

- **Order** as always: clearing, walls, floor. Clearing and walls stop the leave above the floor; the pattern and its contour are the pass **Floor**.
- **Walls** stand all round: the pattern keeps off them as [above](#beside-walls-and-clamps), islands too, and one contour runs along the pocket's wall and round every island at the size of the wall. It takes the leave and, over that height, the walls' allowance.
- **An open side** at the stock's edge is run past as on a facing, without a contour there. One that opens into the waste of a framed part gets the contour, since the waste stands.
- **Corner radius**: the tool's own stays along the wall, as after every floor pass. A pocket with a floor radius takes a bull nose with that radius ([tools](plan-v0.1.md)); the contour forms the fillet and the pattern covers the flat floor inside it with the flat end.
- **Clamps** in the pocket are gone round, as on a face.
- **Down** to the floor: rapid to 2 mm above what the pocket's own levels have cleared, then as beside a wall.
- Crosshatch rows run **both ways**: `bothWays` in a pocket is its adaptive clearing's.
- **No tool of its own**: the floor pass of a pocket cuts with the pocket's tool (`floorTool`).
- **Switched off, deleted or set to Offset**, the pocket comes to its depth as without a pattern.
- A [surface finish](surface-finish.md) on the same floor comes after every cut and gives the look; the floor pattern still cuts to size below it. No finding.

## Feeds

Those of the [floor pass](../plans/proposal-plan-workbench.md): the facing's cutting values, with the leave as the stepdown and the stepover above, and the floor pass's own entries over them. The material, holder and engagement checks read it as the cutting pass it is.

## A tool of its own

- The floor pass of a facing may have its own **tool** (`tool` of the pass): a flat or bull nose end mill. Empty: the operation's. It works for rows too, with the leave of the pass.
- It is a tool run of its own, as a roughing pass is: in the plan's [machining view](roughing.md#model) `<op>_floor` cuts the floor level alone, at the pass's place in the order, with its own feeds, stickout and Z reference.
- The facing leaves the allowance only when that pass is cut. Refused, or marked as cut already, the facing goes to the face.
- The run touches off on the facing's floor as it stands then: the leave above the face.
- Not on a pocket's floor or in a tiled setup (`floorTool`); the leave must be less than the facing's depth (`floorLeave`).

## In Plan

- **Finish pattern** is in the facing's own parameters (its pass **Facing**; a pocket's: **Clearing**) and in the group of its pass **Floor**: small pictures drawn by the pattern's own generator, the name under each. **Lines** is the facing's rows, **Offset** a pocket's rings.
- A pattern adds the floor pass, or switches it on, and is set in one command, so one undo takes it back. An entered floor allowance outside the pattern's range goes back to the default. Lines sets the rows of a new facing again: one way in metal, else as the clearing.
- With a covering pattern the group **Floor** follows with all of its settings: Floor tool (a facing's only), Stepover, Floor allowance (the leave), then the pattern's own: Angle and Second angle, with Both ways under More, Centre X and Centre Y, or Morph. With a tool of its own also Stickout and Z from.
- Speed and feeds of the floor pass are in its **Floor feeds** group; a pass with its own tool shows the values of its own run.
- The drawing shows the pass with its own tool as a roughing pass is shown: its own toolpath.

## When it is refused

Errors (`plan.check`) on the facing or pocket.

| Rule            | When                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `coverRoom`     | The tool fits nowhere on the face between what stands, or a pocket has no room for the pattern inside its contour |
| `coverFace`     | The face or floor is sloped, on a tilted plane or cut in tiles; a through pocket (`throughFloor` too)             |
| `coverTool`     | The tool has no flat end                                                                                          |
| `coverLeave`    | The leave is outside 0.02–0.3 mm, or not less than the facing's depth                                             |
| `coverStepover` | The stepover is over 90 % of the flat Ø                                                                           |
| `coverAngles`   | The two angles are less than 15° apart                                                                            |
| `coverCentre`   | The rings' centre is moved more than 1000 mm (a larger radius loses accuracy in the controller)                   |

Notes, not errors: `coverHull` ([outline rings](#outline-rings) follow the convex hull) and `coverRest` (the clearing cuts to size [what the floor tool does not reach](#beside-walls-and-clamps)).

## Limits

The look depends on the machine's tram, the tool's end grind and the material ([what makes it visible](../plans/proposal-facing-patterns.md#what-makes-a-flat-end-mills-pattern-visible)). The simulation shows the rows, not the sheen. Cut a test piece.
