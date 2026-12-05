# Layer joints: a V ridge and groove between glued layers

Status: accepted (proposed, hardening [DF185](../plans/hardening.md#2-dogfood-intake), 2026-12-01; the developer took every recommendation of [LQ1–LQ4](#questions-for-the-user), "LQ ok" 2026-12-01) · Builds on: [features.md](features.md) (A1–A6, owned shapes from [patterns.md](patterns.md#owned-shape-and-operations)), [edge-chamfers.md](edge-chamfers.md) (the bevels, [DF183](../plans/hardening.md#2-dogfood-intake): bevels that reach a step floor), [engraved-patterns.md § Line operation](engraved-patterns.md#line-operation) (the groove), [design-llm-first.md § Offset item](design-llm-first.md#offset-item) (the offset loops) · Related: [split-parts.md § Joints](split-parts.md#joints) (joints between the pieces of one split part; clearance on the socket side) · Terms: [glossary.md](../glossary.md)

The developer (2026-12-01, jewellery box): layers cut from separate boards are glued on each other and aligned by a **90° V-bit joint**: a **ridge** on top of each wall and a matching **groove** under the next layer. Chosen profile: a V ridge **4 wide × 2 tall** with **1 mm glue flats** on each side, and a groove **2.2 deep** under the next layer, cut with a 90° V-bit as a Line along the wall's centre line. Today layer 1 builds the ridge by hand: a facing to the ridge's apex height, two 2 mm step pockets on offset loops made by hand (outline −1, cavity +1) and two 2 × 45° chamfers that meet at the apex (DF183 made that evaluate). The groove would be a V-bit Line on a hand-made centre line. DFYOM should compute the offsets itself.

## Decisions (proposed)

| Id   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LJ-A | A **feature** `joint` ("Layer joint"), not an operation: it only combines operations DFYOM has (pockets, edge chamfers, a Line), [features.md § Rule](features.md#feature-vs-operation). One feature makes one side: **`ridge`** (on the lower layer's wall top) or **`groove`** (under the upper layer). Each layer is its own part; the two sides are two features with the same profile values.                                                     |
| LJ-B | **The wall is named by its outline:** `outline` is the operation whose shape is the wall's outer face (the cut-out profile, or a pocket), `inner` optionally the one whose shape is its inner face (the cavity pocket). Every loop the joint cuts is an **offset of the outline**, so a ridge and a groove made on two layers with the same outline and values line up whatever the inner walls do; `inner` only feeds the wall check ([§ DFM](#dfm)). |
| LJ-C | **Profile by width and angle:** `width` (the ridge's base, 4 mm), `angle` (the V's included angle, which is the V-bit's, 90°), `flat` (the outer glue flat between the outline and the ridge, 1 mm) and `clearance` (extra groove depth, 0.2 mm). The ridge's height follows: h = width / (2 · tan(angle / 2)) = 2 mm. The apex is sharp: the two bevels meet there ([LQ2](#questions-for-the-user)).                                                  |
| LJ-D | **The ridge is cut as the developer cuts it by hand:** two step pockets down to the ridge's base (outside the ridge, inside it) and two bevels from the step edges that meet at the apex. The wall top (the joint's `on` face) is the apex: a facing to the apex height stays the user's operation, as it is for any face.                                                                                                                             |
| LJ-E | **Clearance only on the groove, only in depth** ([split-parts.md § Joints](split-parts.md#joints): the socket side takes it): groove depth = h + `clearance` (2.2 mm), so the ridge seats on its glue flats and never bottoms out. A V deeper by c is wider at the face by 2 · c · tan(angle / 2) (0.4 mm at 90°) and stands c · sin(angle / 2) (0.14 mm at 90°) off the ridge's bevels.                                                               |
| LJ-F | **The groove's V-bit is the joint's angle:** the owned Line requires a V-bit (chamfer mill) of `angle` (an optional `angle` on the Line, set by the joint only); the tool choice takes it, a different angle or another tool type does not fit, so "no V-bit of 90°" is the usual no-tool finding. The bevels already require their angle (chamfer rule `angle`).                                                                                      |
| LJ-G | **Agent API: one folded tool** `design.joint.set` (add without `featureId`, change with it), like `design.split.set` / `plan.alignment.set`, not an add/update pair: `tools/list` has ≈ 0.65 K headroom ([§ Agent API](#agent-api)).                                                                                                                                                                                                                   |

## Model

Feature kind `joint`, id prefix `joint` (`joint1`), label "Layer joint". Stored in `parts/<id>.json` → `features` like every feature (optional record kind, no `schemaVersion` change).

| Field       | Kind                | Default (mm / inch)                                  | Rule                                                                                                                              |
| ----------- | ------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `on`        | face target         | ridge: the outline's face; groove: its opposite face | The outline's direction or its opposite stock face's (a groove under a layer whose outline is cut from the top); else `jointFace` |
| `side`      | `ridge` \| `groove` | `ridge`                                              |                                                                                                                                   |
| `outline`   | operation id        | the part's through outside profile (the cut-out)     | A pocket or profile whose shape is one closed loop (named, rectangle or circle): `jointOutline`, `jointOneLoop`                   |
| `inner`     | operation id or –   | –                                                    | A pocket or profile (`jointInner`); only read by the wall check                                                                   |
| `width`     | length              | 4 / 0.16″                                            | > 0                                                                                                                               |
| `angle`     | angle               | 90°                                                  | 20°–160° (`jointAngle`)                                                                                                           |
| `flat`      | length              | 1 / 0.04″                                            | ≥ 0                                                                                                                               |
| `clearance` | length              | 0.2 / 0.008″                                         | ≥ 0; groove only (kept on a ridge, so switching the side keeps it)                                                                |

- **Offsets.** With d(x) the outline's loop offset inward by x (the 2D port's offset; outward for x < 0): the ridge's outer base is d(`flat`), its inner base d(`flat` + `width`), its apex and the groove's centre line d(`flat` + `width` / 2).
- **Owned shapes** (A1 extended to shapes, as a pattern's cells and a hole's hexagon): `<id>_outerStep`, `<id>_innerStep` (ridge) or `<id>_groove` (groove), read-only, removed with the feature. For a named outline each is made of **offset items** of the outline's shape ([design-llm-first.md § Offset item](design-llm-first.md#offset-item)), so they follow edits of that shape; an inline rectangle or circle gives rectangle or circle items of the offset size (a rectangle's corner radius grows or shrinks with the offset, never below 0). Stored with their items in `parts/<id>.json` like a hex recess's hexagon (the file schema `ShapeDtoSchema` allows items on these three suffixes; until IM10 it refused them, so a project with a joint could not be saved).
- **Placement.** Each owned shape is placed as the outline's shape is: same rotation and mirror, anchored at its centre on the point where the outline's shape frame puts it (the offset's bounding box need not be centred like the outline's, so the centre is read from both resolved shapes; without the 2D port, the outline's own anchor point). On the opposite face the placement is mirrored as E4b mirrors a bottom chamfer's edge (`faceToFace`: (u, v) ↦ (u, W − v), rotation 180° − r, mirror toggled).
- **Follows** the outline: a moved or re-shaped outline re-expands the joint in the same command (one undo step), as patterns follow their boundary ([patterns.md § Implementation (P4)](patterns.md#implementation-p4)). Removing the outline (or an `inner`) while the joint names it is refused: the joint no longer places.

## Expansion

`ridge` → in design order (h = the ridge height; the operations are named by their role's words, "Layer joint 1 · outer step" … "Layer joint 1 · inner bevel", [features.md](features.md#persistence-high-level), B27):

| Role         | Operation                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outerStep`  | pocket on `on`, depth h, owned shape `<id>_outerStep` = d(−8 mm) − d(`flat`): the ring outside the ridge, 8 mm past the outline (`STEP_MARGIN`)                                                                |
| `innerStep`  | pocket on `on`, depth h, owned shape `<id>_innerStep` = d(`flat` + `width`): everything inside the ridge; on a ring the band d(`flat` + `width`) − d(`flat` + `width` + b), b ≥ 8 mm ([§ Rings](#rings-df187)) |
| `outerBevel` | chamfer of `<id>_outerStep`'s inner loop (`loops: [1]`), on `on`, width = `width` / 2, `angle`                                                                                                                 |
| `innerBevel` | chamfer of `<id>_innerStep` (every loop; a band's outer loop, `loops: [0]`), on `on`, width = `width` / 2, `angle`                                                                                             |

- Each bevel is `width` / 2 wide and h deep, so the two meet at the apex and reach the step floors exactly: the DF183 case, which evaluates since its fix ([edge-chamfers.md § Removal solid](edge-chamfers.md#removal-solid)).
- `STEP_MARGIN` 8 mm: the outer step's ring is 9 mm wide with the default flat, so the facing's usual end mill clears it in one pass; outside the outline it is waste the cut-out removes anyway (the hand-built Mirror ridge used the same 8 mm). Not a field.
- The inner step clears the whole inside down h (the hand-built ridge did the same with cavity + 1); a cavity pocket goes on `<id>_innerStep.floor` (Mirror: depth 17) or on the wall top. On a ring it clears a band only ([§ Rings](#rings-df187)).

### Rings (DF187)

IM10 ([report § F8](../research/2026-12-01-im10-import-agent-run.md#findings)): on the box's layers 2 and 3 the inside is a through opening, and the inner step pocketed all of it 2 mm deep before the opening's profile cut it out. Now the inner step is a **band** along the wall when through openings take everything inside it:

- **Openings:** the part's through inside profiles (no roughing) cut from the outline's face, wherever they are in the list (the follow hook re-expands the joint when one is added, changed or removed). `inner` is not needed for it.
- **Wall band b₀:** the wall top left inside the ridge, d(`flat` + `width`) less the openings, measured from the outline (sampled every 1 mm along its boundary, as the wall check): its farthest place − (`flat` + `width`) + 1 mm into the opening, rounded up to 0.5 mm. The Mirror-like 6 mm wall with the default profile: b₀ = 2 (5–7 mm in, the opening at 6).
- **Only when it is safe:** the band is used only when the openings cover all of d(`flat` + `width` + b₀) and that core is not empty; otherwise (a tray's cavity, a small hole in a floor, an opening from the other face, no 2D port) the step clears the whole inside as before, so a cavity pocket on `<id>_innerStep.floor` never starts below a 2 mm lip.
- **Band width b = max(b₀, 8 mm)** (DF199, jewellery box layer 2): a 2 mm band fits no usual end mill, so a deep step (13 mm below the stock top there) got no tool (`dfm.toolNotInLibrary` for a 2 mm end mill, `dfm.reach`). The band overhangs into the opening, which is waste its through profile removes anyway, to the outer step's 8 mm (`STEP_MARGIN`): the end mill that clears the outer step (a 1/4″ or 6 mm one, the usual long tools) fits it, and the tool choice and `dfm.reach` read the owned shape, so they pick the long 1/4″ when the library has one. A fixed width, not the library's tools: the expansion depends on the part only, so a library edit never changes the part's cuts. The Mirror-like ring: the band 5–13 mm in, 7 mm into the opening.
- **Never into material that stays:** everything past b₀ inside the ridge is opening (the safety rule above), so the overhang lies in the opening only. When the band would reach across it (d(`flat` + `width` + b + 1 mm) is empty: no core 2 mm wide is left, e.g. a 14 mm wide opening), the step clears the whole inside: the band clipped to the inside, all of it opening or wall top.
- The band's inner loop lies in the opening, so the inner bevel takes its outer loop only (`loops: [0]`). The finished ring is the same; only the opening's slug keeps its top (but for its outer rim the overhang takes).
- Code: `innerBand` in `src/core/design/joint/joint.ts`; tests in `joint.test.ts` ("a ring: …", "a ring follows its opening", "a tray keeps the whole inside"; DF199: "a deep ring step gets the long 1/4″ end mill", "the widened band stays in the opening", "a narrow opening").

`groove` →

| Role     | Operation                                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `groove` | Line on `on` along owned shape `<id>_groove` = d(`flat` + `width` / 2) (every loop: its centre line), constant depth h + `clearance`, V-bit of `angle` (LJ-F) |

- Field mapping (`fieldOf`): the steps' `depth` → `width`, their shapes → `flat`; the bevels' `width` → `width`, `angle` → `angle`; the groove's `depth` → `clearance`, its path → `flat`.
- **Result** of `design.joint.set` (besides `featureId`, `operationIds`, `warnings`): `height` (h) and, with `inner`, `innerFlat` (the inner glue flat at the wall's thinnest place).

## DFM

| Code                | Severity | When                                                                                                                                                                                                                                                              |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dfm.jointWallThin` | warning  | With `inner`: the inner glue flat, (thinnest wall) − `flat` − `width`, is under 0.5 mm (`JOINT_MIN_FLAT`; below 0 the ridge or groove breaks into the cavity). Parameter `width`, suggestion `atMost` the width that leaves 0.5 mm; marker at the thinnest place. |
| no-tool finding     | as today | No library V-bit of the joint's angle for the bevels or the groove: the existing tool-choice finding (LJ-F), so "V-bit missing" needs no code of its own                                                                                                          |
| owned operations'   | as today | Everything the steps, bevels and Line already check (tool fit, depth, `chamferTooDeep`, …), mapped to the joint's fields                                                                                                                                          |

The wall's thickness is the shortest distance from the inner loop to the outline (sampled every 1 mm along the inner loop, at most 2 000 points), so an uneven wall is judged at its thinnest place. Without `inner` the wall is not checked (the inspector says so).

## Agent API

`tools/list` was 119,345 chars (150 tools) on main at 1abee2da: 655 chars under the 120 K budget, too little for an add/update pair (≈ 1.3 K). One folded tool:

`design.joint.set { partId, featureId?, name?, on?, side?, outline?, inner?, width?, angle?, flat?, clearance? }` — without `featureId` it adds a joint (defaults as [§ Model](#model)), with it it changes that joint (fields not given keep their value; `inner: null` clears it). Removal and moves are `design.feature.remove` / `.move`; listing is `design.feature.list`. Lean schema: no field descriptions (the primer's one line explains side, outline, inner and the defaults). Measured in [§ Implementation](#implementation).

## UI

[ui.md § Layer joint inspector](../conventions/ui.md#layer-joint-inspector):

- **Add → Features → Layer joint** (icon `layer-joint`: two layers in section, a V ridge in a groove; description "A V ridge or V-bit groove along the cut-out, so glued layers line up."): one `design.joint.set` with the defaults (a ridge on the part's cut-out), then selects it. Menu only: the empty list and the face inspector leave it out (`ADD_EXCEPTIONS`). A part without a through outside profile refuses it at the field ("no cut-out profile: name the outline operation").
- **Inspector:** name, **Side** (segmented Ridge / Groove), **Outline** and **Inner wall** (selects of the part's pockets and profiles; Inner wall has "None"), **Width**, **Angle**, **Glue flat**, **Clearance** (groove only), and the read-outs **Height** (h) and **Inner glue flat** (or "Choose the inner wall to check the wall."), the owned operations and the findings, as every feature inspector. Fields commit one `design.joint.set` each (one undo step).
- **Operation list:** the feature row with the joint icon and the read-out "ridge · 4 mm · 90°" (side, width, angle); owned rows show their kind icons.

## Tests

- **Core** (`design/joint.test.ts`, fixture: an oval tray, an 80 × 44 obround outline as a named shape, a 6 mm wall around a cavity that is its offset): the ridge's expansion and owned shapes; evaluation succeeds and the section through the wall is the 4 × 2 V with 1 mm flats (the solid's top at the apex, the flats at h below); the groove's centre line and depth 2.2; refusals (`jointOutline`, `jointOneLoop`, `jointInner`, `jointFace`, `jointAngle`, ranges); `dfm.jointWallThin` on a 5 mm wall; follow (a moved outline moves the joint); a groove on the bottom face mirrored under a top outline; rectangle and circle outlines.
- **Tool fit** (`geometry/tool-fit.test.ts`): a Line with an `angle` takes only a V-bit of that angle.
- **Agent** (`agent/tools.test.ts`): the budget test as is.
- **UI:** `JointInspector` component test with axe (fields, side switch, the read-outs); hidden e2e `layer-joint.e2e.ts` (Add → Layer joint on a part with a cut-out, the owned rows, switch to groove).
- **Dogfood exit:** on a scratch copy of the jewellery box project, the hand-built ridge (facing, two step pockets, two chamfers) replaced by one joint gives the same evaluated geometry within tolerance (volume within 0.1 %, the same section through the wall).

## Slices

| Slice | Content                                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------------- |
| LJ1   | Core: the kind, expansion, owned shapes, follow, `dfm.jointWallThin`, the Line `angle`; `design.joint.set` |
| LJ2   | UI: Add item, inspector, row read-out; component test and hidden e2e                                       |
| LJ3   | Dogfood exit on the Mirror copy; doc, glossary, ui.md, llm-api.md measurements                             |

## Questions for the user

"LQ1 ok" takes the recommendation.

1. **LQ1 – Where the ridge sits on the wall.** (1) At a fixed glue flat from the outline (1 mm), so ridge and groove follow the outline every layer shares. (2) Centred between the outline and the cavity, measured per wall. _Recommendation: (1)._ Your layers share the outline but not always the cavity; (1) needs no measuring and the groove lines up exactly. With a 6 mm wall both give 1 mm flats.
2. **LQ2 – Clearance.** (1) Groove 0.2 mm deeper only (2.2 deep, 4.4 wide). (2) Also a ridge 0.1 mm lower (a flat crest) so the apex never touches. _Recommendation: (1)._ It is your chosen profile; the V seats on the flats with 0.14 mm gap on each bevel.
3. **LQ3 – Agent tool.** One `design.joint.set` (add or change) instead of `design.joint.add` + `.update`. _Recommendation: yes._ The listing has 655 chars left; an add/update pair would need the budget raised.
4. **LQ4 – The groove on the next layer.** (1) One feature per side: you add the groove to the next layer's part yourself, with the same values. (2) The ridge names the next layer's part and makes its groove there too. _Recommendation: (1) now._ Layers are separate parts that may be designed at different times; (2) is a convenience on top of (1) later, once a box of several layers is one project you use often.

## Implementation

LJ1–LJ3 built provisionally on a branch (merge waits for the developer's OK and LQ1–LQ4).

- **Core:** `src/core/design/joint/joint.ts` (the kind: record, invariants, expansion, owned shapes, `fieldOf`, `jointWallThin` in `spanWarnings`, `jointInnerFlat` for the inspector; registered in `BUILT_IN_KINDS`) and `joint/commands.ts` (`design.joint.set`). The owned shape id pattern takes `_outerStep`, `_innerStep`, `_groove`. Placement reads both resolved shapes' boxes through the port (`ExpansionContext.region2d`; the follow hook now passes it to its staleness check, and the joint is in its `FOLLOWING` kinds). `featureKindCommands` gained `folded` (one `.set` tool) and `defaultOn` (a joint's face from its side and outline; an update keeps its face unless the side or outline changes). h is exact at 90° (width / 2), else rounded to 1e-9 mm.
- **Line `angle`:** optional on the Line model and DTO (no `schemaVersion` change); geometry input `vAngle`; tool fit refuses any tool but a chamfer mill of that angle (±0.5°, rules `type` / `angle`); tool choice ranks V-bits by the distance to it, the generalized candidate and the no-tool fallback are V-bits of it.
- **Not built:** `jointOneLoop` (an outline of several loops offsets every loop, which is what a wall needs); the `innerFlat` result field (the inspector computes it; the finding carries it).
- **Removing the outline** while a joint names it is refused by the follow check (`input.malformed`, "layer joint: profile1 does not exist").
- **Measured:** tools/list 119,345 → 119,945 chars (+600, [llm-api.md](../architecture/llm-api.md)).
- **Tests:** `design/joint/joint.test.ts` (8: height, ridge expansion and owned offset items, the ridge equals the hand-built pockets + chamfers in volume, groove on `stock.bottom` mirrored with `vAngle` 90, `dfm.jointWallThin` at width 4.8 on the 6 mm wall, follow, refused outline removal, issues), `geometry/tool-fit.test.ts` (groove fit), `JointInspector.test.tsx` (read-out, Side, the finding at Width, axe), `add-items.test.ts`, hidden e2e `e2e/layer-joint.e2e.ts`.
- **Dogfood exit (jewellery box scratch copy):** pocket3, pocket4, chamfer1, chamfer2 replaced by `design.joint.set { side: ridge, outline: profile1, inner: pocket5, on: facing2.floor }` moved to their place, pocket5 put on `joint1_innerStep.floor`: evaluated volume 2,404,747.47 mm³ against 2,404,747.23 mm³ hand-built with 2 mm bevels (0.24 mm³, 1e-7). A groove on the same part goes on `facing1.floor` (bottom), mirrored, and removes 3,971 mm³ (≈ 4.84 mm² × the 820 mm centre line).
