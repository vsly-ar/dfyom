# Clones mirror: mirrored copies of the instances across a line

Status: accepted (2026-11-26; hardening [DF126](../plans/hardening.md#intake-user-feedback-goes-here), the user's TG #413 "when creating clones, I'd like a mirror option that mirrors previous instances across a selected reference – typically part's center in X or Y axis, but selecting other feature's center as reference would be useful too."; [Q161–Q166](#questions-for-the-user) take their recommendations, accepted by delegation D78) · Extends: [features.md § Clones](features.md#clones) (rows, numbering, checks) and [§ Clones v2: groups](features.md#clones-v2-groups-df40) · [Slopes, and the Flip switch](#slopes-and-the-flip-switch-df1194) (DF1194) · Related: [design-v0.3.md § Placing a shape on a face](design-v0.3.md#placing-a-shape-on-a-face) (the named shape's `mirror` flag), [roughing.md § Implementation (R5)](roughing.md#implementation-r5) (roughing in Clones), [split-parts.md](split-parts.md), [llm-api.md](../architecture/llm-api.md) (`tools/list` budget) · Terms: [glossary.md](../glossary.md)

Clones v1 places only **translated** copies: every instance keeps the source's orientation (D30, [features.md § Properties](features.md#properties) "rotation"). A symmetric part (a pair of handles, a left and a right bracket slot, four corner pockets of a box lid) needs **mirrored** copies, which a translation gives only when the source is itself symmetric. This doc adds a mirror to Clones: one new path row kind, `mirror`, that appends a mirror image of every instance placed so far.

## What "mirror previous instances" means

- **A `mirror` row** in the Clones `rows` takes every instance placed before it (the source and the instances of the rows above, skipped ones excepted) and adds its mirror image across one line. The count doubles: a source plus 3 clones along X, then a mirror row, is 8 instances. Two mirror rows (X, then Y) give the four quadrants: 1 + 3 → 8 → 16.
- **The line** is parallel to a face frame axis ([Q162](#questions-for-the-user)): `flip: 'u'` mirrors across the line u = c (left ↔ right; on the top face X), `flip: 'v'` across v = c (front ↔ back; Y). `c` comes from the reference: the part's centre (default), another operation's or feature's centre, or a coordinate ([Reference](#reference)).
- **Mirror rows come last** ([Q166](#questions-for-the-user)): a path row (`grid`, `offset`, `polar`, `arc`, `point`, `along`) after a mirror row is refused (`model.invariant`, rule `clonesMirrorLast`, "Move the mirror rows to the end"). The reference point that path rows walk is not moved by a mirror row. So the rows read as "place, then mirror", with no question of what a later row repeats.
- **Numbering stays stable** (D30): a mirror row has one position per position number before it, in the same order (the mirror of 1, of 2, …), so the source's mirror is the first. The mirror of a skipped position is skipped too and keeps its number; the row's own `skip` skips single mirror positions. Adding a path row above a mirror row renumbers the mirror's positions (as adding positions to any earlier row renumbers later rows today).
- **Limits** are unchanged: a mirror row counts as one of the 20 rows, its positions count toward the 100 instances per Clones (`clonesLimit`), so 1 + 49 clones then a mirror is the most.

Not chosen: a feature-level `mirror` property applied after all rows ((2) in Q161), which says the same as a trailing mirror row but needs its own UI and schema; a separate Mirror feature kind ((3)), which would copy Clones' span, ids, follow and checks.

## Reference

The line's coordinate `c` along the flipped axis, in the Clones' [face frame](design-v0.2.md#face-frame):

| Reference             | Arg              | `c`                                                                                                                                                                                                                                                                                          |
| --------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Part centre (default) | neither field    | Half the size of the part's face along the axis: the [part frame](../plans/proposal-stock-and-part.md)'s, or the whole stock's without one (the face frame's origin is that face's lower-left corner). Follows its changes as patterns do. See [DF1206](#the-parts-centre-df1206).           |
| A feature's centre    | `about: '<id>'`  | The centre of the referenced operation's or feature's **footprint bounding box** ([features.md § Checks and DFM](features.md#checks-and-dfm) defines the footprint): a hole's drilling centre, a pocket's shape centre, a Clones' whole span (a bolt circle's centre). Follows edits (Q163). |
| A coordinate          | `at: '<length>'` | The entered length (an expression is allowed, as row fields).                                                                                                                                                                                                                                |

- `about` names an operation or feature on the Clones' face that is not one of this Clones' instances (`clonesMirrorRef`: "… is not on this face" / "… is one of its own clones"). It may be a source operation: mirroring a pocket and its drilling across the drilling's centre is valid. A facing (no footprint) is refused. A Clones nested in another (G2) never offers the outer Clones (whose instances include its own): the inspector lists the outer source's items in its place (DF686).
- **Following** ([Q163](#questions-for-the-user)): an edit of the referenced operation or feature re-runs this Clones' expansion in the same command (`design.clonesFollow` gains the reference as a dependency beside the source). Removing the referenced operation or feature is refused while a mirror row names it (`clonesMirrorRef`, naming the Clones and the row: "change mirror row 1 of Clones 1 first").
- **Implemented (M1):** `about` may also come after the Clones in design order ([Implementation (M1)](#implementation-m1)).
- **Not offered:** the Plan's work zero or a setup datum (Design does not know setups, so a design would change with a plan); a line at any angle (later, M3 below: the transform below generalises, but rotated anchors and the picker are extra work no request needs yet).

## How an instance is mirrored

An instance is a copy of each source operation under a transform. Today it is a translation of the position parameters (`instanceOf` in `src/core/design/clones/clones.ts`, `POSITION`). With mirrors it becomes **a translation followed by up to two flips** (`flipU`, `flipV`; a flip in u and v together is a 180° turn). Per operation:

| Geometry                                                           | Mirrored instance (flip in u across u = c; v likewise)                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Positions (`center`, `shape.center`)                               | u′ = 2c − u.                                                                                                                                                                                                                                                                                                                                                       |
| Drilling, circle pocket/profile, chamfer, counterbore, countersink | The position only: rotationally symmetric.                                                                                                                                                                                                                                                                                                                         |
| Rectangle (also a slot's rounded rectangle, DF119)                 | Rotation θ → −θ (a rectangle is symmetric under a half turn, so this holds for both flips); the anchor's u point swaps (min ↔ max; a v flip swaps v), since `center` is the anchor of the placed box. `round` and the sizes are kept.                                                                                                                              |
| Named shape (pocket, profile, Line path)                           | `mirror` toggles; rotation θ → −θ for a u flip, 180° − θ for a v flip (the named placement flips the shape frame's x before rotating: reflection ∘ R(θ) ∘ F = R(−θ) ∘ F² for u). Anchor swapped as for rectangles. `scale` kept.                                                                                                                                   |
| Profile `side`, depth, slot width, tab `count`/width/thickness     | Unchanged: inside stays inside.                                                                                                                                                                                                                                                                                                                                    |
| Profile `tabs.positions` (distances along the loop)                | Mapped so each tab sits on the mirror image of its source tab (a mirrored loop runs the other way from the mirrored start point: s → L − s where the resolved loop keeps its winding). The M1 test checks the tab points, not the formula.                                                                                                                         |
| One-sided chamfer `edgeSide` (DF147 SL4)                           | The mirror image of the kept side: one flip swaps left and right along an open path (a Line, a profile `on` along an open named path), since the path runs the same way from its mirrored start; a closed loop keeps its side (left is inside along the counter-clockwise loop, which a flip keeps); both flips (a half turn) keep it. Tested in `mirror.test.ts`. |
| Sloped floor (DF1194)                                              | The plane stays, the slope is mirrored: across the hinge's axis it falls from the opposite edge ([below](#slopes-and-the-flip-switch-df1194)).                                                                                                                                                                                                                     |
| Pattern feature (owned cell shape)                                 | Its pocket's placed owned shape mirrors as a named shape does; the pattern's own `flip` (P5) is untouched.                                                                                                                                                                                                                                                         |
| Facing                                                             | Unchanged (no footprint).                                                                                                                                                                                                                                                                                                                                          |

**Cut direction stays climb without a stored "reverse".** The generators derive the ring direction from the cut side and the strategy, not from how a loop was drawn: a profile's rings are clockwise round an outside edge for climb (`profile.ts`: `cw = outside === (direction === 'climb')`), edge chamfers and v0.4 rings likewise ([edge-chamfers.md](edge-chamfers.md)), and closed Lines keep climb as profiles ([engraved-patterns.md](engraved-patterns.md)). A mirrored loop has the opposite winding, which these generators already normalise. M1's done criteria assert it on the toolpath (an outside profile and a pocket of an asymmetric named shape, mirrored: same climb sense as the source) instead of trusting it.

**Engravings and lettering** ([Q164](#questions-for-the-user)): a Line or an engraved pattern is mirrored like every other operation, so SVG lettering in a source reads mirrored on the far side. DFYOM has no text operation yet (single-line fonts are [engraved-patterns.md E5](engraved-patterns.md#slices), later); a label that must read correctly on both sides is two operations, or a later per-row switch (M3).

## Instances on the mirror line

A mirrored copy that lands on its original (its position within 0.001 mm of it, and its geometry symmetric about the line: a hole, a circle, an unrotated rectangle or one at 90°, centred on the line) is **dropped silently**: no warning, it keeps its number, and the read-out counts it ("2 on the line") ([Q165](#questions-for-the-user)). A symmetric centre feature on the axis is the normal case for a symmetric part, so `dfm.cloneDuplicate` would be noise. An asymmetric shape on the line is not a duplicate: its mirror is generated, and if the two overlap by more than touching they get the usual `dfm.cloneOverlap` info note. A copy that lands on another instance (not its own original) is a duplicate as today (`dfm.cloneDuplicate`).

## Clones of Clones, groups, split pieces, roughing

- **Groups (G1).** The whole group is mirrored as one: every member operation gets the instance's transform, and references inside the source map to the same instance's copies (a drilling on a pocket floor lands on the mirrored pocket's floor).
- **Clones of Clones (G2).** A mirror row may sit in the inner or the outer Clones. An outer mirror mirrors the inner instances' copies like any member operation; an inner mirror is repeated by the outer path. Ids are unchanged (`<clonesId>_<n>_<source operation id>`, G3); two levels at most.
- **Split pieces.** Nothing new: a mirrored instance is ordinary operations by the time the split maps them onto pieces ([split-parts.md](split-parts.md); a named shape's `mirror` flag and a rectangle's rotation are already handled there).
- **Roughing (R5).** A roughing operation is a source operation with its owner, so it gets the same transform as its owner's instance; `roughingOf` is mapped as R5 does. The step-major order puts every roughing instance, mirrored ones included, before every owner instance: one tool change.
- **Plan and cut order.** No Clones logic in Plan (D34). Within one source operation the mirrored copies follow the originals in path order (1, 2, …, then the mirror of 1, of 2, …); a shorter travel order stays a later plan optimisation. Program comments name the position as today (`(Clones 1 #5)`).
- **Checks.** `dfm.cloneOutsideStock` and `cloneOverlap` read the mirrored footprints ([`footprint.ts`](../../src/core/design/clones/footprint.ts) gains the transform). A mirror about the part's centre of a source inside the part stays inside, so the common case raises nothing.

## UI

Layout per [inspector-layout.md § Per-inspector target layout](../conventions/inspector-layout.md#per-inspector-target-layout) (Clones: Group Source · Group Rows, one card per row · Findings); field steps per its [step assignment](../conventions/inspector-layout.md#step-assignment-per-field) (the coordinate is `xy`).

- **Add row menu** gains **Mirror** (icon: two shapes facing across a dashed line). It appends the row at the end, below any mirror rows; dragging a path row below a mirror row is not allowed (the drop target is hidden, the refusal is the agent's only path).
- **The mirror row's card:** "Mirror" segmented control "Left ↔ right" / "Front ↔ back" (the axis names follow the face, as the other rows' u/v labels do; on the top face with "X" / "Y" beside them); "About" select: **Part centre** (default), **Feature centre**, **Coordinate**. Feature centre shows a select of the operations and features on the face (names as in the operation list) and a **Pick** button that enters a viewport pick ([ui.md § Selection and picking](../conventions/ui.md#selection-and-picking)): hovering an operation draws its centre, a click takes it, Esc cancels. Coordinate shows a length field. One (i) tip: "Adds a mirror image of every instance above, across the line." The card's read-out: "Mirrors 6 · 2 on the line".
- **Instance read-out** (the feature's): "1 + 9 clones = 10 instances · 2 on the line · 1 skipped".
- **Viewport:** selecting the Clones draws the mirror line dashed across the whole face with a small label ("Mirror · part centre"), the mirrored instances' numbers, and their skipped spots as ghosts (click toggles the skip, as today). While a draft is open the mirrored copies are ghosts until confirmed.
- **When creating clones:** Make Clones… opens the draft with the Add row menu, so "Mirror" is offered as the first row: mirroring a single pocket across the part's centre is Make Clones… → Mirror → Create (two clicks after the menu). An instance's inspector says "Clone 5 of Pocket 2 · mirrored".

## Agent API

No new tool. `design.clones.add`, `.update` and `.preview` take one more row kind in `rows`:

```json
{ "kind": "mirror", "flip": "u", "about": "hole3" }
```

- `flip`: `'u' | 'v'` (the coordinate that changes side), required. `about?`: an operation or feature id; `at?`: a length (a quantity string); at most one of the two (`input.malformed`, rule `oneOf`); neither = the part's centre. `keep: true`: only the place is mirrored, nothing is turned ([DF1194](#slopes-and-the-flip-switch-df1194)). `skip` as for other rows.
- `design.clones.preview` returns each position's `mirrored: { u?: true, v?: true }` and the dropped on-line positions (`onLine: number[]`), in the output schema (not in `tools/list`).
- Budget: the row kind, its three fields and one description ("Mirror every instance above across u = c or v = c; c = stock centre, about's centre or at") are estimated at **≈ 0.25 K** on the three tools' shared row schema; measured in M1 against 116.7 K of the 120 K ([llm-api.md](../architecture/llm-api.md#implementation-task-310)).
- Persistence: a new value of the stored `rows` union; no format change, no `schemaVersion` bump (pre-alpha).

## Questions for the user

Numbering continues after Q160. "Q161 ok" takes the recommendation; "all ok" takes every one.

1. **Q161 – Mirror as what?** (1) **A `mirror` row kind** that mirrors every instance placed before it. (2) A `mirror` property of the Clones feature, applied after all rows. (3) A separate Mirror feature. _Recommendation: (1)._ It is literally "mirror the previous instances", reuses the row list, skip, numbering and the Add row menu, and two rows give quadrants; (2) says the same with a second UI, (3) duplicates Clones.
2. **Q162 – The reference.** (1) Stock centre only. (2) **Stock centre (default), another operation's or feature's centre, or a coordinate; lines parallel to X or Y.** (3) (2) plus a line at any angle through the reference. _Recommendation: (2)._ It covers your three cases (part centre in X, in Y, another feature's centre) and a typed coordinate for the rest; the angled line is cheap in the transform but needs rotated anchors and a second pick, so it waits for a request (M3).
3. **Q163 – A feature reference: follow or snapshot?** (1) **Follows the referenced operation or feature** (its footprint's bounding-box centre; edits re-run the mirror, removing it is refused while used). (2) Copies its centre as a coordinate when picked. _Recommendation: (1)._ Parametric is the point of Clones (edits flow to instances); a snapshot silently goes stale when the referenced pocket moves.
4. **Q164 – Engravings and lettering.** (1) **Mirror everything,** Lines and engraved patterns included (a true mirror image). (2) Lines and engraved patterns keep their orientation (only their placed box moves to the mirrored place). (3) A per-row switch "Mirror engravings", default on. _Recommendation: (1)._ Decorative engravings on a symmetric part should be symmetric, and DFYOM has no text operation yet; (3) can be added later (≈ 0.05 K) if mirrored lettering comes up.
5. **Q165 – Instances on the mirror line.** (1) **Drop the mirrored copy silently when it equals its original** (position and symmetric geometry), keep its number, count it in the read-out. (2) Drop it with the `dfm.cloneDuplicate` warning. (3) Refuse the row. _Recommendation: (1)._ A hole or pocket on the centre line is normal for a symmetric part; a warning there would always fire. Asymmetric shapes on the line are still mirrored, with the overlap note if they overlap.
6. **Q166 – Rows after a mirror row.** (1) Allowed; they repeat only the source, as rows do today. (2) Allowed; they repeat everything placed so far. (3) **Not allowed: mirror rows come last** (`clonesMirrorLast`). _Recommendation: (3)._ (1) makes a later row ignore the mirrored copies, (2) changes what every row means; with mirrors last the path reads "place, then mirror", and any order of mirrors (X then Y) is still possible.

## Slices

Each slice keeps `npm run check` green, updates this doc (an implementation section), [features.md § Clones](features.md#clones) (a pointer in Properties) and the [hardening plan](../plans/hardening.md) DF126 row, and can merge on its own. The doc's status moves to `accepted` when the questions are answered.

| Slice | What                                                                                                                                                                                                                                                                                                                                                                                                           | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Size        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| M1    | **Core and agent.** `mirror` in `ROW_FIELDS` and the row schemas; `path.ts` positions carry their flips (stable numbers, skipped originals); `instanceOf` takes a transform (positions, rectangles, named shapes, Line paths, tab positions); references (stock, `about` with follow and the removal refusal, `at`); `clonesMirrorLast`, `clonesMirrorRef`; on-line drop; mirrored footprints; preview fields. | Tests: an asymmetric named pocket and an outside profile mirrored in u and in v (resolved geometry equals the reflected source within 0.001 mm; toolpath climb sense equal to the source's); tabs on the mirrored points; quadrants (8 → 16) with stable ids after a skip; on-line hole dropped, asymmetric shape on the line kept; reference follow, removal refused, undo one step; a group, a Clones of a Clones, a roughed pocket (R5 order, one tool change), a split piece; limits. Headless exit via `dfyom batch`: two handle pockets mirrored across the stock centre, planned and exported, run on the virtual machine. Goldens byte-equal; `tools/list` measured (≤ 0.3 K). | M: ≈ 2 days |
| M2    | **UI.** Mirror in Add row, the mirror card (segmented control, About, Pick, coordinate), read-outs, the viewport mirror line and ghosts, the instance's "mirrored" note, Make Clones… with a mirror first row.                                                                                                                                                                                                 | Component tests with axe (card fields, pick, read-outs, no drop target below a mirror row); hidden e2e: Make Clones… → Mirror on a pocket, change About to a hole picked in the viewport, export; light and dark captures for the user's review.                                                                                                                                                                                                                                                                                                                                                                                                                                       | S: ≈ 1 day  |
| M3    | **Later, each on its own request:** a line at any angle through the reference; the "Mirror engravings" switch (Q164 (3)).                                                                                                                                                                                                                                                                                      | –                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | later       |

## Implementation (M1)

Done in DF126 M1. Code: [`clones/mirror.ts`](../../src/core/design/clones/mirror.ts) (references, the flipped rotation, tabs and shape flags), [`clones/path.ts`](../../src/core/design/clones/path.ts) (the mirror row's positions with their flips, `onLine`), [`clones/clones.ts`](../../src/core/design/clones/clones.ts) (`ROW_FIELDS.mirror`, `instanceOf` with the transform, `clonesMirrorLast`), [`clones/footprint.ts`](../../src/core/design/clones/footprint.ts) (`flipFootprint` for the checks). Tests: `clones/mirror.test.ts`, `plan/clones-mirror.test.ts` (climb sense, R5 order), `main/cli/exit-criteria.clones-mirror.test.ts` (headless exit; golden `exit-criteria-clones-mirror-handles.nc`).

Decisions made while implementing (D78 delegation):

- **The transform** is p′ = s·p + t per instance (s = ±1 per axis); a mirror row across u = c maps (s, t) to (−s, 2c − t), so two rows compose without special cases and a flip in u and v is the half turn. Offsets are rounded to 0.001 mm as before.
- **`about` may be before or after the Clones** in design order: its footprint centre is read as a value (the expansion gets the operations after its block, `ExpansionContext.after`, and the expansion caches key on every operation record when a mirror row names a reference). Nothing owned references it, so the design order rules (references point backwards) are not touched. Removal or a move to another face of the reference is refused by the Clones follow (`clonesMirrorRef`, "change mirror row 1 of Clones 1 first"); its edits re-run the expansion in the same command (one undo step).
- **Outside profiles were refused as Clones sources** when M1 was built (the v0.4 rule; allowed since FR5, [features.md § Outlines side by side](features.md#outlines-side-by-side-fr5)); the climb test uses an **inside** profile and a pocket of the asymmetric L instead of an outside profile. Both keep the source's winding sign on the finish passes.
- **Tabs:** `tabs.positions` are mapped onto the mirrored loop (closest point of the mirrored source tab point, its arc length on the resolved loop); count-based tabs (no positions) are left alone, since the generator spaces them evenly on any winding. Mapping needs the 2D layer: without it (the load's consistency check, which compares roles only) positions are kept as an approximation.
- **Line paths** (`paths.N.center`) are now translated by Clones as all other positions; before M1 a Line path's position was not moved (a latent bug no golden exercised). Their rotation and `mirror` flag follow the named shape rule.
- **The mirror of a position that was not placed** (skipped, on its own line, or a duplicate) gets the same kind and keeps its number; the row's own `skip` skips single mirror positions.
- **On the line:** a copy within 0.001 mm of its original is dropped only when the source is symmetric about that axis (circles, holes, a rectangle at 0°/90°/180°, a named shape symmetric in its outline); the preview lists them as `onLine`. Duplicate detection keys on position plus the flips that matter (a symmetric axis is ignored).
- **Limits:** `arrange` skips its instance-count check when mirror rows exist (the expansion counts the doubled positions and refuses with `clonesLimit`); 1 + 49 then a mirror is the most.
- **Viewport:** until M2 the on-line positions have no marker and a mirror row draws no line; the row icon reuses the point row's (both done in [M2](#implementation-m2); on-line positions still get no marker).
- **`tools/list`** measured 116,699 → 116,989 characters (+0.29 K, ≤ 0.3 K): the row kind with `flip`, `about`, `at` and the shortened description "mirror (last rows): flip all before in u|v across at, about centre or stock centre".
- No golden changed; no `schemaVersion` bump (a new value of the stored `rows` union).

## Implementation (M2)

Done in DF126 M2. Code: [`CloneRowList.tsx`](../../src/renderer/src/modes/design/CloneRowList.tsx) (Add row → Mirror, the mirror card, the move refusal), [`ClonesInspector.tsx`](../../src/renderer/src/modes/design/ClonesInspector.tsx) (`useMirrorContext`, `mirrorRefusal`, the read-out, the instance's Mirrored fact), [`clones-view.ts`](../../src/renderer/src/modes/design/clones-view.ts) (`insertIndex`, `mirrorsLast`, `mirrorRefs`, `mirrorReadout`; the stored path now resolves mirror lines), [`clone-path.ts`](../../src/renderer/src/viewport/clone-path.ts) and [`ClonePath.tsx`](../../src/renderer/src/viewport/ClonePath.tsx) (the line, its label, reflected ghosts), [`useClonesScene.ts`](../../src/renderer/src/modes/design/useClonesScene.ts), [`OperationList.tsx`](../../src/renderer/src/modes/design/OperationList.tsx) (instance rows), icon `row-mirror`. UI rules: [ui.md § Clones](../conventions/ui.md#clones) and [§ Clone path in the viewport](../conventions/ui.md#clone-path-in-the-viewport). Tests: `ClonesMirror.test.tsx` (axe), `clones-view.test.ts`, `clone-path.test.ts`; hidden e2e `e2e/clones-mirror.e2e.ts` (a pocket, Make Clones… with its offset row, Add row → Mirror about the stock centre in X: 4 instances at u 20, 35, 80, 65; the line's label, the mirrored rows; light and dark captures with `DFYOM_M2_DIR`).

Decisions made while implementing (D78 delegation):

- **Axis names** (the user's DF127): the "Mirror in" control names the flipped face axis as the viewport's frame arrows do, "u (+X)" / "v (+Y)" (`frameAxisLabel` of the face frame), instead of "Left ↔ right" / "Front ↔ back": left and right depend on the view, the axis does not. The (i) says what the row adds.
- **Row order:** a path row added while mirror rows exist goes above them (not at the end, which would be refused); a drag or `Alt+↑/↓` that would put a path row below a mirror row is refused before any command (the shake and "Mirror rows come last: …", the list's existing refusal pattern) rather than hiding the drop target. `clonesMirrorLast` from the core (the agent) is shown under the row's head.
- **About → Coordinate** starts at the line's current place (so switching does not move it); **Feature centre** starts at the first item of the list. Its list: top-level operations and features on the same stock face that cut an area, not the Clones itself; for a stored Clones its own source items instead of its unit (mirroring about the source's centre is allowed).
- **Pick:** the existing surface pick (`PickRequestState`): the items' surfaces are eligible and a click takes the item that owns the surface. Hovering draws the surface highlight, not the item's centre (the doc's "draws its centre" is left for later; the label on the line names the item once picked).
- **Read-outs:** "· N on the line" shows (also 0) while the Clones has a mirror row, before "· N skipped"; the card's read-out omits "on the line" when there are none.
- **Make Clones…** keeps its offset first row (the draft opens with Add row next to it); a mirror-only Clones is Add row → Mirror, then remove the offset row. The two-click path of § UI would need a different first row for some sources, which no request asks for.
- **Navigator:** a mirrored instance row shows the `row-mirror` icon after its name instead of the word (the position text already fills the row); its accessible name says "mirrored". An on-line copy reads "On the mirror line" with no Skip button (nothing to skip); its instance inspector says so.
- **The renderer's stored path** (inspector, navigator, viewport) now resolves the mirror lines from the part's box and the renderer's 2D port (before M2 it placed them at 0).
- No `schemaVersion` bump, no core change.

## The part's centre (DF1206)

Written before the [part frame](../plans/proposal-stock-and-part.md), this doc called the default "the stock face's centre". The two are one until a part is smaller than its stock and off its centre. The expansion then already placed the copies about the part's centre (features are expanded in the frame's box, `partBoxStock`), but the draft, the drawn line, the instance positions and the overlap check used the stock's, and the label said so.

- Every reader now takes the part's box: `design.clones.preview`, `storedClonePath`, `cloneInstances`, the line's length. An agent's row without `about` or `at` and the UI's new row are the same stored row.
- `clonesWarnings` walks the path in the part (`SpanGeometry.framed`) and moves the instances onto the stock (`instancesOnStock`): the footprints are in stock coordinates.
- **Rows in projects** keep their clones where they were: the stored row and its expansion did not change.
- **No "Stock centre" choice:** it never placed anything there. A line through the stock's centre is a **Coordinate**.

## Slopes, and the Flip switch (DF1194)

Status: accepted by delegation, 2026-12-22, with all recommendations; FL1–FL3 implemented 2026-12-22 (hardening [DF1194](../plans/hardening-log.md), the user: "when mirroring an operation/feature, add a "flip" option (along the same axis that is used to mirror)", so that a sloped pocket and its mirrored twin need not be drawn twice).

### The problem, as measured

| Case                                                  | Before                                                                                                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Position, rotation, anchor, named shape, tabs, relief | Mirrored ([How an instance is mirrored](#how-an-instance-is-mirrored)). "Place mirrored" and "shape mirrored" both exist and always go together           |
| **A sloped pocket in any Clones**, mirrored or not    | **Refused** (`slopeKind`, "a sloped floor is for a blind pocket…"): `checkSlope` allows no owned operation, and a clone instance is owned                 |
| A sloped pocket centred on the mirror line            | Its copy is dropped as "on the line" (`sourceSymmetry` reads the outline only), so nothing is refused and nothing is made, though the slopes would differ |
| The slope's direction, once the refusal is gone       | Copied, not mirrored: `instanceOf` keeps the plane id, so the copy would fall the same way as its source                                                  |

So the user's case needs no option at all: it needs the slope to be mirrored like everything else. The option is for the opposite wish, a copy that is **not** turned round (lettering, a part that must point the same way), which [Q164](#questions-for-the-user) left for later.

### Design

- **FL-A: a mirrored instance's slope is mirrored, always.** A flip along the axis the slope's hinge lies across (`flip: 'u'` with `uMin`/`uMax`, `'v'` with `vMin`/`vMax`) swaps the hinge for the opposite one; a flip along the other axis leaves it. Same angle, same depth: the depth is read at the shallowest point ([SF2](sloped-floor.md#decisions-stated-assumptions)), which is mirrored too.
- **FL-B: clone instances may be sloped.** `slopeKind` refuses other owned operations (patterns, holes) as before.
- **FL-C: Flip on the mirror row,** on by default. Off: only the place is mirrored. Each instance is moved, unturned, so that the centre of its footprint box lands on the mirrored centre; a group moves as one, by the box of the whole group.

Alternatives, not chosen:

- An option that turns the slope, off by default: a mirror image that is not one stays the default.
- A generated plane per mirrored instance: planes the user did not make in every plane list.
- The hinge as a field of the pocket: a second way to say what the plane says.

### Data and commands

- **Instance record:** `slopeFlip?: 'u' | 'v' | 'uv'` beside `slope`: the face axes the instance is mirrored in, written by the expansion only (no command takes it). A clone of a clone toggles each axis. Absent = not mirrored. The draft had a boolean (`slopeTurned`); the axes stay right when the plane's hinge moves to another edge, and tell the slope pass which margin sides change places. A split piece keeps it (its operations have no owner).
- **One reader:** `slopeHinge(op, plane)` in [`design/plane.ts`](../../src/core/design/plane.ts), used wherever a slope's hinge is read: `withSlope` ([`geometry-input.ts`](../../src/core/design/geometry-input.ts)), `slopeDeepest`, the calculator's pair (`slopeWork`), the plane sheets and the Slope field of the renderer. The geometry and the toolpath read the gradient; only the margin sides are mapped (`flippedSide`).
- **Row:** `keep?: true` on the `mirror` row ("only the place"); `flip` is taken, it names the axis. No new tool.
- **`tools/list`:** `keep` with its words and the shortened `rows` description of `design.clones.add`: 119,547 → **119,522** characters (−25), 478 free.

### Rules

- `sourceSymmetry` counts a slope as asymmetric along its hinge axis, so a sloped pocket centred on the line gets its mirrored copy. The two overlap fully: `dfm.cloneOverlap` as for any asymmetric shape on the line.
- With Flip off a copy whose centre is on the line is its original: dropped, counted "on the line". The centre is that of the source's footprint box ([`sourceCentre`](../../src/core/design/clones/mirror.ts)); a copy an earlier mirror row turned stays turned, and a copy that is not turned reads as a plain clone (no `mirrored`).
- Duplicate detection keys on the turned slope as on the other flips.
- **A clone group's slope passes** (one plan operation, [DF146](features.md#implementation-df146)): the calculator's pair is timed on every instance and the longest slope counts; Add margin searches one margin that clears them all.
- Slope pass edges: a margin set for one side (`uMin`, …) is shared by all instances of a source; on a turned instance it goes to the opposite side.
- An operation **on** a plane (`on: 'plane1'`) stays on it, as today.

### UI

The mirror card gets one switch, **Flip**, under "Mirror in"; (i): "Off: the copies keep the direction of the original, only their place is mirrored." ([`CloneRowList.tsx`](../../src/renderer/src/modes/design/CloneRowList.tsx)). The ghosts, the numbers and the navigator follow it: an unturned copy has no "mirrored" mark. A mirrored sloped instance's inspector shows its Slope read-only with the hinge it falls from. Nothing else.

### Edge cases and tests

- Pocket sloped along u, mirrored in u, in v, in both: the removed volume equals the source's, and the floor heights are the reflected ones (closed form, as `sloped-floor.test.ts`).
- A translated clone of a sloped pocket works; a sloped cell of a pattern is still refused.
- A Clones of a Clones, both mirrored in u: turned twice = not turned.
- Editing the plane's angle changes both; changing its hinge from `uMin` to `uMax` changes both.
- A sloped pocket on the line; a slope breakout ([SF8](sloped-floor.md#decisions-stated-assumptions)) mirrored; its roughing and its slope pass in plan order (one tool change).
- Flip off: an asymmetric named shape and a text keep their orientation; a group keeps its layout.

### Build order

| Slice | What                                                                                                               | Size       |
| ----- | ------------------------------------------------------------------------------------------------------------------ | ---------- |
| FL1   | FL-A and FL-B: the refusal lifted, the turned slope, `slopeHinge`, symmetry and duplicates. Solves the user's case | S: ½–1 day |
| FL2   | FL-C in the core and the agent API; the shorter `rows` text                                                        | S: ½ day   |
| FL3   | The Flip switch, ghosts and the instance read-out                                                                  | S: ½ day   |

### Open questions

1. **FLQ1 – Is the slope mirrored without asking?** _Recommendation: yes_ (FL-A). No existing project changes: a cloned slope could not be made before.
2. **FLQ2 – Build the Flip switch now or on request?** _Recommendation: now,_ after FL1: small, asked for by name, and texts need it.
3. **FLQ3 – Flip off per row or per operation of a group?** _Recommendation: per row._ A label among mirrored pockets is its own Clones.
