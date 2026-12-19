# Proposal: placing, setting and drawing a Plane by the way it slopes

Status: implemented (2026-12-18, PP1–PP3; accepted 2026-12-18, PLQ1–PLQ4 taken as (a): no reply in 10 min to TG #1071; hardening [DF890](hardening-log.md#intake-rows), see [Implementation](#implementation)) · Stage: 6, the UX round ([next.md](next.md)) · Builds on: [stock-model.md § The user plane](../architecture/stock-model.md#the-user-plane-design), [§ SM-10e implemented](../architecture/stock-model.md#sm-10e-implemented), [sloped-floor.md § Model](../modes/sloped-floor.md#model) and [§ Drawing, simulation and Design](../modes/sloped-floor.md#drawing-simulation-and-design) · UI: [ui.md](../conventions/ui.md) · Terms: [glossary.md](../glossary.md)

The user's report (TG #1048, the 40_clamp part): a Plane takes 0–90° only, so a slope that falls the other way must be hung on the opposite edge. It cuts right, but the plane is drawn from that opposite edge, nowhere near the slope.

## The case

The clamp is a 100 × 40 × 10.1 mm aluminium block. On the bottom setup a 45° bevel runs along the back edge: the pocket **Slope** (`pocket1`, 70 × 13 mm, centred 1 mm in from that edge in the bottom face's frame, `on: facing2.floor`, depth 0, `slope: 'plane1'`). The floor must deepen **toward** the back edge and break out there (SF8). A plane goes into the stock beyond its hinge, so it falls **away** from the hinge: the user had to put the hinge on the **front** edge (`plane1`: face `−z`, hinge `vMax`, which is the part's front, 45°). The floor is right, since a sloped floor takes only the plane's tilt and fall direction and anchors itself at its own shallowest point (`floor(u, v) = onZ − depth − tan θ · (d − d₀)`). The plane is drawn as its section of the stock from the back edge: a 45° sheet that leaves through the top face about 10 mm in from the front, more than 20 mm from the bevel it describes.

## What exists

| Area        | Today                                                                                                                                                                                                     | Missing                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Record      | `UserPlane` `{ id, name, face, hinge, angle }` (`core/design/plane.ts`, `part.dto.ts`); `planeIssues` keeps the angle in (0°, 90°) (rule `planeAngle`, `PLANE_ANGLE_MIN/MAX` in `core/geometry/plane.ts`) | Nothing: four hinges × (0°, 90°) already give every fall direction    |
| Geometry    | `planeFrame`/`planeHinge` turn the face frame about the hinge edge, into the stock; `planeSection` is the section from the hinge to where the plane leaves the stock                                      | A section through any point (the slope's), not only through the hinge |
| Sloped use  | `core/geometry/slope.ts` (`SlopeFloor`), `core/design/slope-depth.ts` (`fittingSlopeAngle`): the plane gives the gradient only; the floor's position is the operation's                                   | –                                                                     |
| Command     | `design.plane.set` (`core/design/plane-commands.ts`): `face`, `hinge`, `angle` (0°–90° exclusive), defaults `+z`, `vMin`, 15°                                                                             | A way to say the direction it falls                                   |
| Inspector   | `PlaneInspector.tsx`: Face, **Hinge** (the edge, named by the part side: `plane-view.ts` `hingeLabel`), Angle; read-out "Top · 15° · Front edge" (`planeReadout`)                                         | The fall direction, which is what the user thinks in                  |
| Slope field | `SlopeField.tsx`: Floor Flat \| Sloped, Plane, **New plane** (the default hinge `vMin`, angle from `fittingSlopeAngle`), Edit plane                                                                       | A new plane that falls toward the edge the slope is at                |
| Drawing     | `PlaneLayer.tsx` over `plane-view.ts` `planeOverlay`: the section (datum fill and outline), the hinge edge heavier, the angle arc and chip at the hinge's middle on the selected plane                    | Drawing a plane where its slopes are                                  |

## Design

### Options considered

| Option                      | Placing and setting                                                   | Drawing                                                  | Verdict                                                                                 |
| --------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Signed angle (−90° to 90°)  | A negative angle turns the face beyond the hinge **out** of the stock | No section beyond the hinge: nothing to draw or stand on | Refused: a 3+2 face would lie in the air; for a slope it only renames "the other hinge" |
| Full range (0° to 180°)     | Past 90° the plane goes under the face, through the side              | A plane past the side face                               | Refused: no fixture tilts past 90°; a side face is already a face                       |
| **Flip** switch             | Moves the hinge to the opposite edge, same angle                      | Still from the hinge                                     | Works, but the user still has to think in hinges                                        |
| **Falls toward** an edge    | The edge it goes down toward (= the opposite of the hinge)            | Unchanged by itself                                      | **Taken:** the words the user used; no data change                                      |
| **Drawn through its slope** | –                                                                     | The floor's own plane, at the slope                      | **Taken** with Falls toward: fixes what the user saw                                    |

### Say where it falls, not where it turns

The inspector replaces **Hinge** with **Falls toward**: the edge the plane goes down toward, named by the part side ("Front edge"). It is the hinge's opposite edge, so the record does not change: `hinge` stays stored, the UI and the agent read and write `toward = opposite(hinge)`. Angle stays 0°–90° exclusive: with four edges to fall toward, a signed or full-range angle adds nothing a sloped floor needs, and a plane that rises out of its face has no section to stand on ([PLQ1](#questions-for-the-user)).

- Read-out: "Bottom · 45° · falls toward front" (`planeReadout`).
- On a 3+2 plane (operations `on: 'plane1'`) the same choice reads right too: the face beyond the hinge goes down, toward the named edge.
- A small fall arrow on the drawn plane points toward that edge (in the drawing, not as text).

### Draw it through its slope

A plane that sloped floors use is drawn **through the slope** ([PLQ2](#questions-for-the-user)):

- The drawn sheet is the floor's own plane: the plane moved along its normal so that it passes through the selected (else the first) sloped operation's shallowest line (`d₀`, `onZ − depth`). Its section of the stock is clipped as today, so it runs through the bevel and out of the stock beside it.
- The heavier line is that shallowest line (where the slope starts), the angle arc and chip sit at its middle, the fall arrow points down the slope.
- Selecting a sloped operation draws its plane through it; selecting the plane draws it through each of its slopes (one sheet per offset, up to 4, then the first only).
- A plane with no sloped floor (only 3+2 operations, or none) is drawn from its hinge as today: there its position is the face the operations stand on.

Core gains `planeSectionAt(plane, stock, offset)`: the plane at a signed offset along its normal clipped by the stock box (a convex polygon, 3–6 corners), float64; `planeSection` stays its `offset = 0` case for the DFM readers.

### A new slope's plane falls toward its edge

**New plane** in the slope field makes the plane fall toward the stock edge nearest the operation's region (the clamp: the back), instead of always taking the default hinge (`vMin`). A region as near one edge as the other keeps the default.

### Existing parts

No data change and no `schemaVersion` bump: every stored plane is **read as it is** ([PLQ3](#questions-for-the-user)). The clamp's `plane1` (hinge on the front) now reads "falls toward back" and is drawn through the bevel. Nothing is reset; goldens of toolpaths and meshes stay byte-identical (the floor, frame and section at offset 0 do not change).

## UI rules

- [ui.md](../conventions/ui.md): neutral chrome, the accent only on the selected plane; no sentences on screen, the help under (i) ("The edge the plane goes down toward") with More › to the Planes article.
- **Falls toward** is a `Select` of the four edges of the face (part-side names), as the Hinge select today; the fall arrow uses `--vp-selected`, drawn only on the selected or hovered plane.
- Motion: the sheet moves to the selected slope with the construction surfaces' fade (`--motion-base`; at once under reduced motion).
- Picking: the moved sheet's border is picked as today (SM-10f), so a click on the sheet at the slope selects the plane.

## Agent API

`design.plane.set` gains an optional `toward` (`uMin`, `uMax`, `vMin`, `vMax`: the edge it falls toward), exclusive with `hinge` (both given: `input.malformed`, rule `towardAndHinge`). `hinge` stays for compatibility and 3+2 fixtures ([PLQ4](#questions-for-the-user)). `design.get`'s planes carry `toward` beside `hinge`. No new tool: the tools/list budget is unchanged; the primer (`core/agent/primer.ts`) says "a slope falls toward `toward`".

## Questions for the user

| #    | Question                            | Options (recommended first)                                                                                                                                                                |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PLQ1 | How to set which way a plane slopes | (a) **Falls toward** an edge, angle 0°–90°; (b) a signed angle (−90° to 90°) about the hinge; (c) a **Flip** switch beside Hinge                                                           |
| PLQ2 | Where a slope's plane is drawn      | (a) through its slope (the floor's own plane) when sloped floors use it, else from the hinge; (b) always from the hinge, with an arrow at each slope; (c) only the slope's floor, no sheet |
| PLQ3 | Planes in existing parts            | (a) read as they are: same record, new labels and drawing, nothing reset; (b) reset every plane (and its slopes) after your OK                                                             |
| PLQ4 | The agent's word for it             | (a) add `toward` beside `hinge`; (b) replace `hinge` with `toward` (a record change, so existing planes reset)                                                                             |

## Slices

| Slice | What                                                                                                                          | Tests                                                                                                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PP1   | Falls toward: inspector, read-out, `toward` in `design.plane.set` and `design.get`, the help article, glossary "Falls toward" | Core: `toward` ↔ `hinge` both ways, `towardAndHinge`; renderer: the select writes the opposite hinge, read-out; one undo step; axe                                                               |
| PP2   | Draw through the slope: `planeSectionAt`, the moved sheet, start line, arc and fall arrow; hinge drawing kept for 3+2 planes  | Core: the section at an offset (corners on the stock box, offset 0 = `planeSection`); renderer: the clamp's sheet passes through the bevel's shallowest line; e2e hidden captures light and dark |
| PP3   | New plane falls toward the nearest edge                                                                                       | Core: the nearest edge for the clamp's region (back), a centred region keeps the default hinge; goldens byte-identical                                                                           |

## Implementation

Built 2026-12-18 as PP1–PP3. Where the design above was decided otherwise while building, it says so.

- **PP1 Falls toward.** `oppositeEdge` (`core/geometry/plane.ts`); `design.plane.set` takes `toward` (it writes `hinge = oppositeEdge(toward)`; both given: `input.malformed`, rule `towardAndHinge`). The agent read is `design.part.get` (the proposal's "`design.get`"): its planes carry `toward` beside `hinge`, not stored. tools/list: the hinge's description shortened to make room, **119,961 of 120,000 chars**. The inspector's **Falls toward** select (four edges by part side), the row, header and viewport summary read "Bottom · 45° · falls toward back" (`plane-view.ts` `fallText`). Plan's setup rows and Run's setup change keep naming the **hinge** edge: there it says how the stock lies on the fixture. Tests: `plane-commands.test.ts`, `PlaneInspector.test.tsx` (the clamp's plane, the select writes the opposite hinge, one undo step, axe).
- **PP2 Drawn through its slope.** Core: `planeSectionAt` and its frame form `sectionPolygon` (the stock box cut at w = offset, a CCW polygon), `slopeOffset` (a sloped floor's w on its plane). Renderer: `plane-sheets.ts` reads each sloped floor from the geometry input (`slope` and its shallowest z, so rotated and named shapes count too) and picks the sheets (`shownSheets`: the selected operation's; the selected plane's distinct offsets up to 4, else the first; otherwise the first); `plane-view.ts` `planeOverlays` draws each sheet with the floor's shallowest line clipped to the sheet as the start line, the arc and chip at its middle, and a fall arrow (`PlaneLayer`, on the selected or hovered plane, `--vp-selected`). The viewport carries `data-plane-sheets` ("plane1@slope") for tests. A moved sheet fades in again (the fade is keyed by the sheets). Tests: `plane-section.test.ts` (offset 0 = `planeSection` for every face, hinge and four angles; 3–6 corners on the box; the clamp's floor on the sheet), `plane-sheets.test.ts` (the clamp built through the commands: the start line is the bevel's shallowest line), hidden e2e `plane-placement.e2e.ts` (the clamp fixture; `DFYOM_DF890_SHOTS`, `DFYOM_DF890_FILE`).
- **PP3 New plane.** `slope-depth.ts` `nearestEdge`: the edge with the least gap to the region's box (u and v ranges by `slopeRange`), undefined on a tie or an unknown region; `SlopeField` sends `toward` then, else the default hinge, and fits the angle to that hinge. Tests: `slope-edge.test.ts` (the clamp's pocket: `vMin`, the back, so hinge `vMax` as the user set it; a right-hand pocket `uMax`; a centred pocket and a whole-face facing undefined). No toolpath, mesh or record changes: goldens unchanged.
- **Captures** (40_clamp, 1280 × 800, light and dark): `.continuous/research/shots-df890/` `before-*` (base 41223e01) and `after-*`: `plane` (iso, the plane selected), `plane-right` (the right view: the sheet edge-on through the bevel, before at the front edge), `slope` (the Slope pocket selected).
- **Design review (U9 batch 2, 2026-12-19):** the selected (or hovered) sheet takes the selection's light tint (`MIX.selected`, 0.25) instead of the pick hover's 0.4, at which the sheet through the clamp's bevel was a large amber fill (ui.md decision 18); a selected plane's navigator row has the selected operation row's wash and accent edge instead of the part name's underline. [Findings](../research/2026-12-19-design-review-plan-revamp.md).
