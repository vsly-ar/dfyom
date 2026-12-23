# Dogbone and T-bone corner reliefs on pockets and profiles

Status: accepted (2026-12-13: the user took every recommendation; decisions [CRQ1–CRQ7](#open-questions)); CR1 and CR2 built 2026-12-14 · Candidate: [features.md § Candidate features](features.md#candidate-features) row 7 · Built from: the split joints' T-bones ([split-parts.md § Implementation (4d)](split-parts.md#implementation-4d)) · Related: [hole-slots-and-round-corners.md § Round corners](hole-slots-and-round-corners.md#round-corners-df120), [hex-recess.md](hex-recess.md) (corner relief of a hexagon by widening) · Terms: [Dogbone, T-bone, Corner relief](../glossary.md)

A router leaves its radius in every inside corner seen from the top. A square-cornered part (plywood tenon, inlay, a square nut, a second part's square corner) then does not go into the pocket. A **corner relief** cuts past the corner so the square mate fits: a **dogbone** along the bisector, a **T-bone** along one wall (hidden on the other).

## Summary

- An optional **`reliefs`** setting on **pockets** (a pattern's too) and **profiles** (inside, and the concave corners of outside ones). Off by default.
- The relief is **geometry**, a part of the removal region. The pocket and profile toolpaths reach into it with no code of their own; design, simulation, deviation, DFM and material bands see it because they read the region.
- Its radius follows the cutter.

## Model

Type and record: [`src/core/design/reliefs.ts`](../../src/core/design/reliefs.ts), `ReliefsDTO` in [`part.dto.ts`](../../src/core/design/part.dto.ts).

| Field                 | Kind / values                                                                      | Default          |
| --------------------- | ---------------------------------------------------------------------------------- | ---------------- |
| `reliefs.kind`        | `dogbone` \| `tbone`                                                               | `dogbone`        |
| `reliefs.corners`     | Absent: every sharp inside corner; else a list of corner indices                   | absent (`all`)   |
| `reliefs.tboneWall`   | The wall a T-bone's notch runs along: `longer` \| `shorter` \| `a` \| `b`          | `longer`         |
| `reliefs.cornerWalls` | Single corners' own wall: `[{ corner, wall }]`                                     | none             |
| `reliefs.clearance`   | Length ≥ 0, added to the tool radius                                               | 0.05 mm / 0.002″ |
| `reliefs.cutDiameter` | Only in a run mark's as-cut copy: the Ø that cut it ([below](#the-cutters-radius)) | –                |

- Absent `reliefs` = off; old records stay byte-identical, no `schemaVersion` change (pre-alpha rule).
- **Corner index:** the index, over all the outline's loops, of the wall that **starts** at the corner. A rectangle's: 0 front left, 1 front right, 2 back right, 3 back left. Wall `a` arrives at the corner, `b` leaves it. `longer` and `shorter` on equal walls (within 1e-4 mm) take `a`.
- **A picked index the shape no longer has** as a sharp inside corner is ignored and reported (`dfm.reliefGone`); it is not dropped from the record, so undoing the shape's change brings the relief back.

## Geometry

[`src/core/geometry/relief.ts`](../../src/core/geometry/relief.ts); the circle and T-bone centre are shared with the split's keys ([`2d/circle.ts`](../../src/core/geometry/2d/circle.ts)).

- **Which corners:** sharp vertices only (design radius 0, a turn over 5°) with the air inside. A rounded corner gets none, also one rounded under the tool radius: the round is drawn, so it is meant, and the corner warning still names what the tool leaves. Corners narrower than 30° get none (the slot into them would be longer than the cut).
- **Islands get none**, not even the notch of an L-shaped island.
- **Radius** R = tool radius + clearance, the clearance at least 0.01 mm, so the offset contour always has a loop to follow.
- **Dogbone:** centre on the bisector at R from the vertex, so the circle passes through the corner. **T-bone:** on the chosen wall at R from the vertex.
- **Corners under 90°, or with a curved wall:** the circle alone can be out of the cutter's reach. There the relief is the slot the cutter sweeps from its place in the corner to the relief's centre.
- `relief.bare` keeps the outline without reliefs. These read it: tool fit and the automatic tool choice (less the relieved corners), chamfers and edge breaks (they follow the **unrelieved** edge), tabs, stock-edge cuts, sloped floors, and where the user placed the operation.
- A relieved operation's shape is a `region`; its wall surfaces are numbered along the relieved outline.

## The cutter's radius

One rule, so that everything reading the region agrees ([`design/relief-tools.ts`](../../src/core/design/relief-tools.ts), [`plan/relief-tools.ts`](../../src/core/plan/relief-tools.ts)). It is set on the loaded operation, never stored:

1. An **already-cut** operation: the Ø it was cut with, from its run mark, which keeps it under the same condition as [a Line's tool](cut-state.md#which-tool-cut-a-line-df1315) (DF1319); not known, the next rules.
2. In a **plan**: the tool the plan gives the operation.
3. Else the design operation's own tool.

- A tool change in Plan changes the region that plan cuts, and so its solid, simulation, deviation and findings. Design keeps showing the design's tool.
- A **roughing** and an **onion-skin** operation have their owner's reliefs, with the owner's radius. A larger roughing or skin tool does not reach into them: the finishing tool cuts them.
- Without a tool: `dfm.reliefNoTool` and no reliefs.

## Where it applies

| Operation                 | Corners relieved                                         | Notes                                               |
| ------------------------- | -------------------------------------------------------- | --------------------------------------------------- |
| Pocket (any shape)        | The outline's inside corners; islands none               | Pattern pockets: every cell ([below](#patterns))    |
| Profile `inside`          | The opening's corners                                    | A mortise or a slot for a square part               |
| Profile `outside`         | The outline's concave corners (an L part's inner corner) | So the part's own inside corner takes a square mate |
| Profile `on`, Line, holes | None (`reliefs` refused)                                 | No sides to fit                                     |
| Split joints              | Unchanged (own T-bones)                                  | Shares the circle code                              |

### Tabs and onion skin

- **Tabs** keep their places and their width along the outline without reliefs: the band goes straight across the slot from that outline and on to the relief's wall (`tabOutline` in `tab-hold.ts`, for the solid and the toolpath). Built on the relieved outline it would turn with the relief's arc and not reach across. A tab over a relieved corner stands in the relief too; nothing is cut deeper there. No finding: the tab is drawn.
- **Onion skin** ([onion-skin.md](onion-skin.md)): the relief stops at the skin's top in the main passes and goes through in the skin pass.

### Patterns

`reliefs` on a pattern gives every cell its reliefs, those on a fold's plane too. Corners cannot be picked (`corners` and `cornerWalls` are refused): the cells come from a rule, so an index would move with the spacing.

1,305 square cells (5,220 reliefs, the limit is 2,000 cells): outline 0.06 s, warnings 0.3 s, measured 2026-12-14; neighbours come from a bucket grid (`2d/box-grid.ts`).

### Clones and mirrors

A copy has its source's reliefs. A mirror runs its outline the other way: picked indices are mapped and walls `a` and `b` swapped. Where `longer` or `shorter` is a tie, the mirror names the wall, so it stays the true mirror image.

### Split parts

A piece keeps the reliefs of the source corners it still has, with the source's T-bone walls. Corners the cut or a joint makes get none. A corner up to one tool Ø past the line stays, as its relief reaches into the piece.

## Checks (DFM)

| Rule                    | When                                                                                                                                                                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.reliefNoTool`      | `reliefs` set but no tool resolved                                                                                                                                                                                                                                                  |
| `dfm.reliefBreaks`      | A relief leaves less than the tool radius to another part of the outline, another loop's relief, the stock edge or another cut of the same face. One finding per operation, with the worst corner. Also when reliefs would cut an outside profile's part in two: those are left out |
| `dfm.reliefGone`        | A picked corner is no longer a sharp inside corner                                                                                                                                                                                                                                  |
| `dfm.reliefUnneeded`    | Info: `reliefs` on but no corner qualifies                                                                                                                                                                                                                                          |
| existing corner warning | Unchanged for corners left without a relief ("the corner keeps radius r"); none for corners that take one, also while there is no tool. With reliefs on, a sharp corner left out only warns, in Design and Plan: it does not keep a tool from being chosen                          |

Not checked: two reliefs of one loop close to each other, and cuts from other faces. Edges are sampled every 10°, so a wall can read about 0.02 mm thick.

## UI

Pocket, inside and outside profile inspectors, accordion **Corners** (where Round lives):

- **Relief:** None | Dogbone | T-bone; its (i) draws both. The field's illustration is the same drawing of the choice, the relief in amber, a dogbone while there is none (DF1195; one geometry, `ui/icons/field/cornerRelief.ts`).
- **Notch wall** (T-bone): Longer | Shorter; choosing one drops the walls set at single corners.
- **Relieved:** All | Pick. Pick starts from all corners and starts picking; **Pick corners** starts it again. The 3D view draws a ring at every sharp inside corner, amber where it has a relief; a click adds or removes it. A relieved T-bone has a second ring on its other wall, which moves the notch there. One undo step per click; Escape, Done or another selection ends.
- With Pick or a T-bone the corners are also a list of check boxes by name ("Front left" on an unrotated rectangle on the top face, else "Corner 5"), with the notch's wall (X or Y, else 1 or 2) for a T-bone, so all of it works from the keyboard. Changing the pick drops corners that no longer exist.
- Before Apply chooses a tool there is no radius: no relief is drawn, `dfm.reliefNoTool` says so, and the rings take a Ø6 cutter's place.
- **Clearance.**

A pattern has the same accordion without picking.

## Agent API

`reliefs` on `design.pocket.add/update`, `design.profile.add/update` and `design.pattern.add/update`: `{ kind, corners: "all" | [i], tboneWall, cornerWalls, clearance }`, `null` for off; a value not given keeps the old. `design.operation.list` lists each operation's sharp inside corners (`reliefs`: index, point in the face frame, and for a relieved one its kind and wall). Cost in `tools/list`: [llm-api.md](../architecture/llm-api.md).

## Testing

- `geometry/relief.test.ts`: corners and centres by hand. `design/corner-reliefs.test.ts`: findings, refusals, args, tabs slid past a relieved corner.
- `plan/corner-reliefs.test.ts`: reads the **program's text** ([`plan/relief.fixture.ts`](../../src/core/plan/relief.fixture.ts)), sweeps the cutter over a 0.1 mm grid and compares with reliefs computed by the test itself: the square mate fits with Ø3, Ø6 and Ø6.35 in both kinds, and nothing outside the relieved region is cut.
- `plan/corner-reliefs-combinations.test.ts`: onion skin, tabs, finishing allowance, roughing with a larger tool, adaptive, side face, inch project, chamfer, mirrored clones, patterns, split, a corner that is gone, cut state.
- `plan/stock-consistency.test.ts`: the simulated cut agrees with the claims for a pocket cut with another tool than the design's, and for one recut deeper.
- `e2e/corner-reliefs.e2e.ts`: dogbone, T-bone with a flipped wall, picked corners.

## Slices

| Slice | Scope                                                                                                                      | State            |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| CR1   | Model, corner detection, dogbone and T-bone circles, pockets and inside profiles, DFM, agent args, Corners select with All | built 2026-12-14 |
| CR2   | Outside profiles' concave corners, picked corners and the per-corner T-bone wall in the viewport, patterns                 | built 2026-12-14 |

## Open questions

Answered 2026-12-13: the user took the recommendation of every row.

| Id   | Question                                     | Options                                                                                              | Recommendation                                                                                                                  |
| ---- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| CRQ1 | Geometry or toolpath?                        | (a) relief circles in the removal region; (b) a toolpath excursion into each corner                  | **(a):** reuses the split's proven method; DFM, simulation and deviation see it                                                 |
| CRQ2 | Default kind                                 | (a) dogbone; (b) T-bone                                                                              | **(a)** for pockets (symmetric, no choice to make); T-bone when the relief must hide in a wall                                  |
| CRQ3 | Relief radius                                | (a) tool radius + clearance 0.05 mm; (b) a typed radius                                              | **(a):** follows the tool; a typed radius invites one smaller than the tool                                                     |
| CRQ4 | Default corners                              | (a) all sharp inside corners; (b) none until picked                                                  | **(a):** the common case (mortises, inlays); Pick for exceptions                                                                |
| CRQ5 | Outside profiles                             | (a) in CR2; (b) never                                                                                | **(a):** an L-shaped part needs it to mate with a square corner                                                                 |
| CRQ6 | Should Plan suggest reliefs?                 | (a) no; (b) a finding on a pocket whose corner radius is < r and that is marked "fits a square part" | **(a) now:** DFYOM cannot know the mate; the corner warning already names the radius left                                       |
| CRQ7 | Small-tool corner clean-up as an alternative | (a) out of scope (rest machining with a smaller tool exists); (b) offer it beside reliefs            | **(a):** rest machining already does it; reliefs are for when square corners matter and a smaller tool is too slow or too short |
