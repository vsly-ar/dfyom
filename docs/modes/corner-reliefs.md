# Dogbone and T-bone corner reliefs on pockets and profiles

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 5; not built yet; decisions [CRQ1–CRQ7](#open-questions)) · Candidate: [features.md § Candidate features](features.md#candidate-features) row 7 · Built from: the split joints' T-bones ([split-parts.md § Implementation (4d)](split-parts.md#implementation-4d)) · Related: [hole-slots-and-round-corners.md § Round corners](hole-slots-and-round-corners.md#round-corners-df120), [hex-recess.md](hex-recess.md) (corner relief of a hexagon by widening) · Terms: [Dogbone, T-bone, Corner relief](../glossary.md)

A router leaves its radius in every inside corner seen from the top. A square-cornered part (plywood tenon, inlay, a square nut, a second part's square corner) then does not go into the pocket. A **corner relief** cuts past the corner so the square mate fits: a **dogbone** along the bisector, a **T-bone** along one wall (hidden on the other).

## Summary

- An optional **`reliefs`** setting on **pockets** and **profiles** (inside profiles, and the concave corners of outside profiles). Off by default.
- The relief is **geometry**: a circle of radius `r + clearance` (r = the operation's tool radius) subtracted at each chosen corner, as the split joints add their T-bones (`keyItems` → `circlePath`, [`src/core/design/split/keys.ts`](../../src/core/design/split/keys.ts)). The existing pocket and profile toolpaths then reach into it with no new toolpath code: the circle is wider than the tool, so the offset contour has a small loop there (the split's test "every inside corner ≥ tool radius" proves it for Ø3, Ø6 and Ø6.35).
- Design, simulation, deviation and DFM see the relief because it is part of the removal region.

## Model

| Field               | Kind / values                                                                            | Default                                                           |
| ------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `reliefs.kind`      | `dogbone` \| `tbone`                                                                     | `dogbone`                                                         |
| `reliefs.corners`   | `all` (every sharp inside corner) or a list of corner indices of the shape's loops       | `all`                                                             |
| `reliefs.tboneWall` | Per corner (T-bone): `longer` \| `shorter` \| `a` \| `b` (the wall the notch runs along) | `longer` (the notch hides in the longer wall, as a tenon's cheek) |
| `reliefs.clearance` | Length ≥ 0, added to the tool radius                                                     | 0.05 mm / 0.002″                                                  |

- Absent `reliefs` = off; old records stay byte-identical, no `schemaVersion` change (pre-alpha rule).
- **Which corners:** a corner of the cut boundary where the material side's angle is under 180° minus 5° (a sharp inside corner seen from the tool) and whose design radius is below `r`. Corners already rounded to ≥ r get none. A rectangle with `cornerRadius` > 0 or Round gets none.
- **Radius:** `r + clearance` from the **resolved tool** (design `tool` field, D16; in Plan the plan operation's tool). A tool change regenerates the reliefs. Without a resolved tool, the finding `dfm.reliefNoTool` and no reliefs.
- **Centre:** dogbone: on the bisector at `r + clearance` from the vertex, so the circle passes through the corner. T-bone: on the chosen wall at that distance from the vertex (split-parts' rule).

## Where it applies

| Operation                 | Corners relieved                                              | Notes                                                                                         |
| ------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Pocket (any shape)        | The loop's inside corners; islands' corners are convex (none) | Pattern cells: a pattern's pocket takes `reliefs` for every cell ([patterns.md](patterns.md)) |
| Profile `inside`          | The opening's corners                                         | A mortise or a slot for a square part                                                         |
| Profile `outside`         | The outline's concave corners (an L part's inner corner)      | So the part's own inside corner takes a square mate                                           |
| Profile `on`, Line, holes | None                                                          | No sides to fit                                                                               |
| Split joints              | Unchanged (own T-bones)                                       | Shares the circle code                                                                        |

## Checks (DFM)

| Rule                    | When                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.reliefNoTool`      | `reliefs` set but no tool resolved                                                                                                        |
| `dfm.reliefBreaks`      | A relief circle reaches another loop, an island, the stock edge or another operation's wall within `r` (a thin wall or a hole through it) |
| `dfm.reliefUnneeded`    | Info: `reliefs` on but no corner qualifies (all rounded ≥ r)                                                                              |
| existing corner warning | Unchanged for corners left without a relief ("the corner keeps radius r")                                                                 |

## UI (sketch)

Pocket and profile inspectors, accordion **Corners** (where Round lives): a select **Relief: None | Dogbone | T-bone**, then (when on) "Corners: All | Pick" (Pick: click corners in the viewport; each shows a relief marker) and, for T-bones, a per-corner wall flip on the marker. The (i) tip shows both relief kinds as small drawings.

## Agent API

`reliefs` on `design.pocket.add/update`, `design.profile.add/update` and the pattern commands (one optional object in their schemas, ≤ 0.2 K of `tools/list`). `design.operation.get` lists the relieved corners (index, point, kind).

## Builds on

- `circlePath` and the T-bone centres in [`split/keys.ts`](../../src/core/design/split/keys.ts) (move `circlePath` to a shared geometry helper).
- Removal regions and the shape resolution ([shapes.md](../architecture/shapes.md)); corner detection as the DFM corner check does today.
- Pocket and profile toolpaths unchanged ([plan-v0.3.md](plan-v0.3.md)); corner peels and rest machining see the circle as part of the region.

## Slices and effort

Overall **S–M** (2 slices).

| Slice | Scope                                                                                                                      | Effort |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | ------ |
| CR1   | Model, corner detection, dogbone and T-bone circles, pockets and inside profiles, DFM, agent args, Corners select with All | S–M    |
| CR2   | Outside profiles' concave corners, picked corners and the per-corner T-bone wall in the viewport, patterns                 | S      |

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
