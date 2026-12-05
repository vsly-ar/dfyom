# Bed hole pattern: placing the stock and bolts on the machine's holes

Status: accepted (by delegation, 2026-12-05: BQ2–BQ12 went unanswered for 10 min, D99, so the recommended options are **accepted by delegation**; the user may veto; BQ1, the user's real bed layout, stays open and is data only; proposed 2026-12-05 for hardening [DF198](../plans/hardening.md#intake-user-feedback-goes-here) slice SP5, [stock-placement.md SQ4](stock-placement.md#open-questions) (a): "later, in its own doc"; [BQ1–BQ12](#questions-for-the-user); **BH1 done** 2026-12-05 on the recommendations, at the developer's request, [Implementation notes (BH1)](#implementation-notes-bh1); **BH2 done** 2026-12-05, [Implementation notes (BH2)](#implementation-notes-bh2); **BH3 done** 2026-12-05, [Implementation notes (BH3)](#implementation-notes-bh3)) · Base: [stock-placement.md](stock-placement.md) (placement, reach, SP1–SP4 built), [library.md § Machine](../architecture/library.md#machine), [workholding.md](workholding.md) (items, obstacles, keep-out, collision check), [workholding-library.md](workholding-library.md), [run-workholding.md](run-workholding.md) (Run scene, the guard), [run-goto.md](run-goto.md), [tiling.md](tiling.md) (push, step, TL-K) · Terms: [glossary.md](../glossary.md)

## Summary

Many desktop routers hold the stock with bolts into a **pattern of holes** in the bed or spoilboard (threaded inserts or T-nuts). The holes are fixed to the machine, so they decide where the stock can sit, where the bolts are, and how far a tile push can go. Today DFYOM knows none of it: the stock placement is typed or taken from Run ([stock-placement.md § How it is set](stock-placement.md#how-it-is-set)), a bed bolt is a hand-placed `screw` item in the setup frame (DF213's bolt), and a tile push is any length.

This doc adds:

1. a **bed hole pattern** on the library machine (rectangular grids, extra holes, holes left out; hole size, thread, the bolt used), in the same frame as the placement;
2. the holes drawn in Plan's and Run's 3D views;
3. **picking the stock placement from the holes**: a stock hole over a bed hole, or a stock edge against a bolt line;
4. **bed bolts** as workholding items on a named hole: obstacles placed through the placement in Plan, and at the hole's machine position in Run;
5. **tile pushes in whole pitches**, so the stock's holes land on bed holes again after each push.

Examples use the user's shop (a 3020-class router; bolt holes in the spoilboard, a 260 mm bolt span on the stock, 40/20 mm pitch; screws placed on the pattern; tile pushes in multiples of 20 mm). These are examples and defaults in tests, never hardcoded: a machine without a pattern behaves exactly as today.

## Problem

- **Placement.** On the user's 3020 the stock is bolted through its own drilled holes into the bed's holes, so its X position is fixed by the pattern (DF198: stock X 0…277.2 reachable). The user measures where the corner ended up, or sets the zero and saves it from Run (SP4). The plan cannot say "bolted on holes B and O" before the stock is on the machine.
- **Bolts.** Each bolt is an obstacle (head Ø 10, top ≤ 8 mm with the washer on the user's machine). Entered as a `screw` at a setup-frame `center`, it is right only while the placement is; on a pushed tile the bolt stays in its bed hole while the stock moves under it. DF213: the user widened a stock hole around a bed bolt, and the guard's bolt was where they had typed it, not where the hole is.
- **Pushes.** A tile's step is `window − overlap` ([tiling.md § Layout](tiling.md#layout)); the user keeps pushes to multiples of 20 mm by choosing the overlap by hand so the stock's holes re-register on the pattern. TL-K already notes "placeholders until the bed's hole pattern is known".

## Goals and non-goals

Goals:

- One optional machine field describing the bed's holes, editable in the library and in Run's Machine settings, measurable with the spindle.
- Placement picked from holes, stored as today's numbers ([stock-placement.md § Model](stock-placement.md#model)): no new placement model.
- Bed bolts as ordinary workholding obstacles, so keep-out, links, the collision check and the Run guard need no new geometry ([workholding.md § Obstacles](workholding.md#obstacles), WH-B).
- Tile steps in whole pitches when the machine has a pattern.
- Minimal `tools/list` growth (≤ 0.4 K; 118,232 of 120,000 today).

Non-goals:

- No automatic placement or bolt layout (DFYOM suggests, the user chooses; as [stock-placement.md § Goals and non-goals](stock-placement.md#goals-and-non-goals)).
- No T-slot (continuous slot) model: a slot is not a hole pattern. A slotted bed is out of scope (a later `slots` kind could reuse the frame; [Not yet](#not-yet)).
- No detection of where bolts really are (no camera, no probing of bolts), as [run-workholding.md § Goals and not goals](run-workholding.md#goals-and-not-goals).
- No machine-wide permanent fixtures in the first slices ([BQ5](#questions-for-the-user)).
- No change to the stock's own holes as a design feature: a pre-drilled stock hole is a point the user names when picking, not geometry.

## Model

### Frame

Hole positions are **hole centres** in the **placement frame**: machine X/Y measured from the travel's left (X min) and front (Y min) ends, exactly as the stock placement ([stock-placement.md § Model](stock-placement.md#model), SQ1 (a); [BQ2](#questions-for-the-user)). So the placement and the holes add without conversion, the numbers do not depend on the homing corner or a forced origin, and a hole may lie outside the travel (a bed longer than the reach). Machine coordinates follow with the placement's rule: `machine = travelMin(axis) + position`.

### Machine field `bed`

| Field              | Kind / type                                                                     | Invariants                                                                          | Meaning                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bed.grids`        | array (0–4) of `{ at: [x, y], pitch: [px, py], count: [nx, ny] }` (lengths, ≥1) | pitch > 0; count 1–100; ≤ 2,000 holes in all; at least one grid or extra hole (BH1) | Rectangular grids of holes: the front-left hole of the grid at `at`, then `nx` columns `px` apart along +X and `ny` rows `py` apart along +Y. Two grids describe a staggered or mixed-pitch pattern |
| `bed.extra`        | array of `[x, y]` (lengths)                                                     | finite; ≤ 200                                                                       | Single holes off the grids (an import from a list, a hand-drilled hole)                                                                                                                             |
| `bed.omit`         | array of hole labels                                                            | each names a grid hole                                                              | Grid holes that do not exist (a clamp rail over them, a broken insert)                                                                                                                              |
| `bed.holeDiameter` | length                                                                          | > 0                                                                                 | Drawn; the "stock hole over a bed hole" pick shows the clearance                                                                                                                                    |
| `bed.thread`       | string ≤ 20 chars, optional                                                     | –                                                                                   | Display only ("M6"), as workholding-library's `thread`                                                                                                                                              |
| `bed.inserts`      | boolean, optional (false); comes with BH8, not in BH1                           | –                                                                                   | Flush metal threaded inserts at the spoilboard top: breakthrough over a hole is flagged (slice [BH8](#slices), [BQ10](#questions-for-the-user))                                                     |
| `bed.bolt`         | `{ headDiameter, headHeight }` (lengths)                                        | > 0                                                                                 | The bolt used in the holes, washer included: the obstacle a bed bolt becomes. User example: head Ø 10, height 8                                                                                     |

- **Absent** = no pattern: every flow below is hidden and every check is today's.
- **Labels** ([BQ4](#questions-for-the-user)): columns lettered A, B, … (then AA, AB, …) by distinct hole X from the left, rows numbered 1, 2, … by distinct Y from the front, over the union of all grids and extra holes (positions equal within 0.05 mm share a column or row). A hole's label is its column and row: "C3". Labels come from positions, so a hole has one label whatever grid it came from; a staggered pattern simply leaves some column-row pairs empty.
- **Derived:** `bedHoles(machine) → { label, x, y }[]`, pure, in `src/core/library/` (headless).
- **Persistence:** part of the machine record and so of the plan's machine copy ([plan-v0.1.md § Plans are snapshots](plan-v0.1.md#plans-are-snapshots)): a library edit reaches a plan through the existing "update the machine copy". Pre-alpha: an optional field, no `schemaVersion` bump, no migration ([migrations.md](../conventions/error-handling/migrations.md#pre-alpha-exception-no-data-preservation-yet)).
- **Units:** lengths ([quantities.md](../architecture/quantities.md)), stored in mm, shown in the project's (or Run's) units.

**Worked example** (user shop, layout to be confirmed by [BQ1](#questions-for-the-user)): a spoilboard 200 mm deep (the Y travel) with M6 holes on a 20 × 20 mm grid, the first hole 16.8 mm from the travel's left end and 10 mm from its front end: `grids: [{ at: [16.8, 10], pitch: [20, 20], count: [15, 10] }]`, labels A1…O10 (columns at X 16.8…296.8, rows at Y 10…190). The DF198 stock (288 wide, turned 90°) is pre-drilled with two bolt columns 260 mm apart (13 pitches), 14 mm in from its long edges, rows at 13 + 20k mm: its hole (14, 13) over B2 (X 36.8, Y 30) gives the placement X 22.8, Y 17, and its other column then sits over column O. With a 40 mm column pitch instead, 260 mm is 6.5 pitches: two columns 260 apart cannot both sit on one 40 mm grid, which a second grid offset by 20 mm (or the 20 mm grid) resolves. This is what BQ1 asks.

### Bed bolt: a `screw` on a hole

A setup's workholding `screw` item ([workholding.md § Model](workholding.md#model)) gains an optional **`hole`** (a bed hole label) instead of `center` ([BQ5](#questions-for-the-user)):

- **Position in Plan:** the hole's position less the setup's placement, in the setup frame: `u = hole.x − placement.x`, `v = hole.y − placement.y`. Needs both placement axes; on an unplaced axis the item has no position: warning `plan.workholding.bedUnplaced` ("Screw 2 sits in bed hole C3, but the stock's X placement is not set: it is not checked"), no obstacle.
- **Size:** `headDiameter` and `top` default from `bed.bolt`. `top` is derived ([BQ11](#questions-for-the-user)): on the stock top (`headHeight`) when the hole lies under the stock footprint (the bolt goes through a stock hole), on the spoilboard (`headHeight − T`) outside it (a bolt as an end stop or a clamp stud). An explicit `top` overrides.
- **Obstacle:** the existing `screw` prism (a circle of `headDiameter` from −∞ to `top`): keep-out, links, clearance height, the collision check and W5's held pieces take it unchanged.
- **Library items:** a workholding library `screw` item can stand for the bolt (head, height, thread); with `libraryItemId` its properties win over `bed.bolt`, as for any placed item ([workholding-library.md § Setup item](workholding-library.md#setup-item)).
- **Invariants:** `hole` and `center` not both (`model.invariant`, rule `oneOf`); a label that the plan's machine copy does not have is a finding, not an invariant (the copy can change): warning `plan.workholding.noBedHole` ("Screw 2 names bed hole C3, which the machine's bed does not have").
- **Why a `screw`, not a new kind:** physically it is a hold-down screw through the stock into the bed ([glossary](../glossary.md)); a new kind would duplicate the obstacle, the inspector and the agent schema.

### Run: bolts at the hole, not at the zero

In Run, a bolt on a hole is placed from the **hole's machine position** once the machine is homed, not through G54 ([BQ6](#questions-for-the-user)): converted into the setup frame the way the tool marker is (WPos plus the setup's work zero, [run-workholding.md § Trust](run-workholding.md#trust-what-the-guard-knows)), from `travelMin + hole`. Every other item still follows G54 (it is fixed to the stock). When the stock sits elsewhere than planned, the clamps move with it and the bolts stay in their holes: the scene and the guard show where the bolt really is. The guard's state table is unchanged (it still needs G54 for the tool's Z); unhomed, a bed bolt is drawn outlined at its planned position like the other items.

## Flows

### 1. Define the pattern (library and Run)

- **Library window › Machine**, group **Bed holes** (below the travel and work area): grid rows (First hole X/Y, Pitch X/Y, Columns, Rows; "Add a grid", up to 4), **Extra holes** (a list; "Paste" takes lines of `x, y` or `x;y` in the project's units, a CSV file through the same paste), **Left out** (labels, or click a hole in the preview), Hole Ø, Thread, Flush inserts, Bolt head Ø and height. A 2D preview of the travel rectangle (and the marked work area dashed) with the holes and their labels on hover, so a wrong pitch shows at once.
- **Run › Machine settings › Bed holes** ([ui.md § Run settings](../conventions/ui.md#run-settings-v05-rv2)), the same fields through `library.machine.update`, plus measuring with the spindle (slice [BH7](#slices)), as the tool setter's "Use current position" ([run-tool-setter-outline.md](run-tool-setter-outline.md)):
  1. home; jog a V-bit or the pointer over the centre of the front-left hole; **Use current position** fills the first grid's First hole (`MPos − travelMin`); refused unhomed;
  2. optionally jog over a far hole (the last of the first row, then of the first column) and **Check**: DFYOM compares with the typed pitch and count ("The far hole is 0.3 mm left of where pitch 20 × 14 puts it"), offers the pitch that fits, and warns when the pattern is skewed against the axes by more than 0.2 mm over its span (the model is axis-aligned: square the spoilboard or accept the error).

### 2. See the bed

- **Run 3D scene:** the holes as rings (`holeDiameter`) on the spoilboard top, in the machine frame, within the travel box ([run.md § Run mode presentation](run.md#run-mode-presentation-df46)); a hole carrying a planned bolt is filled. Shown with or without a plan, once the machine is known; hidden with a view toggle (the scene's layer menu).
- **Plan 3D view:** for a setup placed on both axes, the holes on the spoilboard top around the stock (setup frame through the placement), drawn with SP4's travel and reach outline ([stock-placement.md § Implementation notes (SP4)](stock-placement.md#implementation-notes-sp4)), clipped to the travel. Placed on one axis only: the hole columns (X placed) or rows (Y placed) as faint lines across the stock, since the other coordinate is unknown. Unplaced: nothing. Holes under the stock are drawn through it (the stock's ghost opacity), so a stock hole can be lined up.

### 3. Pick the placement from the holes

In the setup inspector's **On the machine** group ([stock-placement.md § UI sketch](stock-placement.md#ui-sketch)), **Pick from bed holes…** (shown when the plan's machine has a pattern) opens a small panel beside the fields, with the Plan view in a pick mode that shows every hole within reach of the stock:

| Pick                                                                                         | Sets      | Rule                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stock hole over a bed hole** (bolt through the stock): a stock point `(u, v)` + a bed hole | X and Y   | `placement = hole − (u, v)`. The stock point is typed, or picked from a Drilling or Bolt hole of the setup (its centre)                                                                                                                           |
| **Edge against a bolt line**: an edge (left/right/front/back) + a column or row              | that axis | left: `placement.x = column.x + standOff`; right: `column.x − standOff − L`; front/back likewise with rows and W. `standOff` defaults to `bed.bolt.headDiameter / 2` (the washer touches the edge; editable, e.g. the shank radius under a fence) |
| **Corner into two bolts**: a corner + a column and a row                                     | X and Y   | the two edge rules                                                                                                                                                                                                                                |

- The panel previews the stock at the picked placement (the reach strip updates live, SP4's tint), shows the clearance between the stock hole and the bed hole's Ø, and **Apply** sets the placement (one undo step, `plan.setup.update { placement }`). The pick itself is not stored ([BQ7](#questions-for-the-user)): the readout names a match instead ("X 22.8 · stock hole (14, 13) over B2" when a stock-point pick or an edge rule reproduces the stored numbers within 0.05 mm).
- **One hole over:** with a pattern, the placement fields get **◀ ▶** steppers that move the placement by one pitch on that axis ("Move the stock one hole left"), so trying the next hole is one click.
- The existing `fixAt` fixes (SP4: "Move the stock to X 12 mm") offer, with a pattern, the nearest whole-pitch placement that also fits ("Move the stock one hole left: X 2.8 mm") next to the exact value, since a bolted stock moves by pitches.

### 4. Bolts on the holes as obstacles

- **Plan, workholding:** the Add menu gains **Bolt in a bed hole** (when the plan's machine has a pattern): adds a `screw` with `hole` at the free hole nearest the stock's front-left inside its footprint; its inspector shows **Hole** (a select by label, and a viewport pick of a hole) instead of Center, with the derived head Ø and top. Existing `screw` items keep `center` (own position, fixed to the stock: a wood screw into the spoilboard).
- **Plan checks:** unchanged rules over the new prisms ([workholding.md § Collision check](workholding.md#collision-check)): a profile through a bolt is an error, a facing leaves it uncut and says so, links hop over it. Plus `bedUnplaced` and `noBedHole` above.
- **Machine frame vs setup items** (the distinction this doc introduces):

| Item                                 | Fixed to  | Plan position          | Run position                    | On a pushed tile                                                                        |
| ------------------------------------ | --------- | ---------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| Clamp, vise, block, `screw` (center) | the stock | setup frame as entered | through G54                     | copied unchanged (TL-K)                                                                 |
| `screw` on a `hole` (bed bolt)       | the bed   | hole − placement       | hole's machine position (homed) | per [BQ9](#questions-for-the-user): the same stock spot, hole label shifted by the push |
| Bed hole without a bolt              | the bed   | drawn only             | drawn only                      | –                                                                                       |

- **Run:** the setup-change dialog's item picture ([workholding.md § Program and Run](workholding.md#program-and-run)) lists the bolts by hole ("Bolts in B2, B10, O2, O10"); the scene and the guard use the machine position above; SP4's drift notice names the bolts it affects ("The stock sits 6.000 mm further right than planned: the bolts in O2 and O10 are 6.000 mm closer to the cut than in the plan"), since there the plan's keep-out and the real bolt differ.

### 5. Tile pushes in whole pitches

- **Step** ([BQ8](#questions-for-the-user)): when the plan's machine has a pattern, tiling rounds the step **down** to a whole multiple of the pattern's pitch along the tiled axis (the smallest pitch of the grids on that axis; extra holes do not count): `step = floor((window − overlap) / pitch) × pitch`, so the overlap grows by the remainder, never shrinks. Info `plan.tiling` rule `stepToPitch` on tile 1 ("Push 140 mm (7 holes of 20 mm) instead of 145 mm, so the stock's holes land on the bed's holes again; overlap 50 mm"); when the rounding adds a tile, the message says so. A step smaller than one pitch keeps today's step with a warning (`stepUnderPitch`).
- Examples: the 3020's 300 mm X travel, margin 5, overlap 50 → window 290, step 240 (12 × 20, unchanged). The DF184 layer along the 200 mm Y travel with overlap 45 → step 145 → **140**, overlap 50.
- **Tile copies' bolts** (per [BQ9](#questions-for-the-user) (a)): a copy keeps each bed bolt at the same spot on the stock, so its hole label moves by `k × step / pitch` columns or rows in the push's direction (the stock moves towards −axis): after a −Y push of 140 mm (7 rows) the bolt in O10 on tile 1 is in O3 on tile 2. A shifted label off the pattern (a row in front of or past the 200 mm spoilboard, a left-out hole) keeps the item without a position and warns `plan.workholding.noBedHole` on that tile (the bolt in B2 would fall 5 rows in front of row 1: "Screw 2 would sit in front of the bed after the push: move it to another stock hole or remove it"). A copy's bolt can be moved by the user (it is that tile's list, TL-K).

## UI sketch

**Library window › Machine › Bed holes**

```text
Bed holes                                                         (i)
  Grid 1   First hole X [ 10 ] Y [ 10 ]  Pitch X [ 20 ] Y [ 20 ]  Columns [ 15 ] Rows [ 10 ]   ✕
  [+ Add a grid]
  Extra holes   (none)            [Paste…]
  Left out      (none)            click holes in the preview
  Hole Ø [ 6.5 ]  Thread [ M6 ]   [ ] Flush threaded inserts
  Bolt   Head Ø [ 10 ]  Height [ 8 ]  (washer included)
  ┌ preview: travel 300 × 200, work area dashed, 150 holes, labels on hover ┐
```

- (i): "The bolt holes in your bed or spoilboard, measured from the travel's left and front ends to each hole's centre. Plan picks the stock's placement from them, places bolts in them and pushes tiles by whole holes."

**Plan, setup inspector › On the machine** (SP4's group, with a pattern)

```text
On the machine                                    (i)
  Stock left edge   [◀][ 22.8 ][▶] mm from the X travel's left end
  Stock front edge  [◀][ 17.0 ][▶] mm from the Y travel's front end
  Reach on the stock: X −22.8 – 277.2 mm (right 10.8 mm out) · Y −17 – 183
  On the bed: stock hole (14, 13) over B2
  [Pick from bed holes…]  [Take from Run]  [Clear]
```

**Pick panel**

```text
Pick from bed holes
  (•) Stock hole over a bed hole   ( ) Edge against a bolt line   ( ) Corner into two bolts
  Stock hole   u [ 14 ]  v [ 13 ]   or pick a hole of this setup  [⌖]
  Bed hole     [ B2 ▾ ]  or click a hole in the view                [⌖]
  Clearance: bed hole Ø 6.5, stock hole Ø 6.5 (as drilled: unknown)
  Placement: X 22.8 · Y 17.0     Reach: X −22.8 – 277.2 · Y −17 – 183
  [Apply]  [Cancel]
```

**Plan, workholding inspector, a bed bolt**

```text
Screw 2  · bed bolt
  Hole     [ O10 ▾ ] [⌖]      (O10: X 296.8, Y 190.0 on the bed → u 274.0, v 173.0 on the stock)
  Head Ø   10 mm (bed bolt)    Top  Z 8 (on the stock)
```

**Run › Machine settings › Bed holes:** the library group, plus "Use current position" on Grid 1's First hole and **Check a far hole** (homed only).

## Agent API

Budget: `tools/list` 118,232 of 120,000 ([llm-api.md](../architecture/llm-api.md#implementation-task-310)); this design spends **≤ 0.4 K** and adds no tool ([BQ12](#questions-for-the-user)).

- **Machine field:** `library.machine.{add,update}` values gain `bed` (`{ grids, extra?, omit?, holeDiameter, thread?, inserts?, bolt }`; one description line, "Bed bolt holes from the travel's left/front ends", no field descriptions; ≈ 0.3 K). `library.machine.get` shows it and the derived `holes: { label, x, y }[]` (output schema only).
- **Bed bolt:** `plan.workholding.set` items gain `hole` (string, "Bed hole label, instead of center"; ≈ 50 chars).
- **Placement:** no new argument. An agent reads the holes (`library.machine.get`, or `plan.get`'s machine copy) and sends `plan.setup.update { placement }` with numbers; `plan.get` for a placed setup adds `bedMatch` (the readout's match, output schema only).
- **Tiling:** no new argument; `stepToPitch`, `stepUnderPitch`, `bedUnplaced`, `noBedHole` come through `plan.warning.list`.
- **Run:** no new command; measuring is UI composition of `run.machine.jog` and `library.machine.update`, and motion on a real connection stays UI only ([run.md § 2](run.md#2-who-may-command-a-real-connection-q50)).
- **Rejected:** a `plan.setup.placeOnHoles` tool (≈ 0.6 K for arithmetic an agent does in one line; the readout confirms it).

## Safety

| Risk                                                                                  | Mitigation                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Pattern typed or measured wrong**: bolts drawn and guarded where they are not       | The library preview and Run's far-hole Check; the guard's line already says it checks "as placed in Plan"; the Run scene draws the holes in the machine frame, so a jog over a hole shows a mismatch at once |
| **Bolt in another hole than planned**                                                 | The setup-change dialog lists the holes; the guard cannot see it ([run-workholding.md § Trust](run-workholding.md#trust-what-the-guard-knows)); unchanged                                                    |
| **Stock placed elsewhere than planned**: plan's keep-out clears a bolt that is closer | Run places bolts by the machine frame, so the guard is right where the plan is not; SP4's drift notice names the bolts; the pre-flight still decides what may run                                            |
| **Unplaced axis**: a bed bolt with no position                                        | No obstacle and warning `bedUnplaced` (never a silent "clear"); Add › Bolt in a bed hole asks to set the placement first when an axis is unplaced                                                            |
| **Push not a whole pitch** (overlap edited after tiling, an old plan)                 | `stepToPitch` reapplies on every tiling update; a tile copy's bolts whose stock spot falls between holes warn `noBedHole`                                                                                    |
| **Breakthrough over a flush insert** (steel or brass at the spoilboard top)           | With `bed.inserts`, a through cut whose breakthrough passes over a hole ring (Ø of the hole + 4 mm) warns (slice BH8); without it nothing changes                                                            |
| **Measuring unhomed**                                                                 | "Use current position" and Check are refused unhomed (positions count from power-up), as the tool setter                                                                                                     |
| **Agents**                                                                            | No machine motion added; agents edit the library and plans only                                                                                                                                              |

## Tests

- **Core, pure:** `bed-holes.test.ts`: grids to holes, labels (A…Z, AA; equal positions within 0.05 mm share a column; two grids staggered; extra holes join the lettering; omitted holes gone), invariants (counts, the 2,000 cap, a bad `omit` label), the user example (20 × 20, 15 × 10, first at 16.8/10: B2 at X 36.8 Y 30, O at X 296.8). `placement-pick.test.ts`: the three pick rules, the stand-off, the match readout (within 0.05 mm), the nearest whole-pitch `fixAt`.
- **Workholding:** a `screw` with `hole` gives the prism at hole − placement; `top` on the stock vs on the spoilboard; `bedUnplaced` with one axis unplaced; `noBedHole` after a machine copy update removes the hole; keep-out and the collision check of a profile through a bed bolt (the existing checks with the new prism); `hole` with `center` refused.
- **Tiling:** `stepToPitch` (145 → 140, 240 unchanged, an added tile, `stepUnderPitch`); tile copies shift the label by `step / pitch`; a label off the bed warns on that tile only; an unplaced plan or a machine without a pattern: goldens byte-identical.
- **Run:** the guard with the stock 6 mm off its placement: a bed bolt at the hole's machine position, a clamp through G54 (`jog-guard.test.ts`); the drift notice names the bolts; the scene's rings in the machine frame on both homing corners and a forced origin.
- **Renderer:** the library group and preview, paste, left-out by click; the pick panel's three modes, Apply, the steppers, the readout; the bed bolt inspector; axe on each.
- **Hidden e2e** (`DFYOM_HIDE_WINDOWS=1`): a 3020 with the example pattern; pick "stock hole (14, 13) over B2" (placement X 22.8, Y 17), add two bolts, tile along Y (step 140); connect the virtual machine, home, set the zero 6 mm off: the bolts stay at the holes, the clamps move; renders `df198-bed-{light,dark}.png`.
- **Agent:** `tools/list` measured and logged in llm-api.md (≤ +0.4 K); `shape.test.ts` summary of a bed bolt.

## Slices

Priority order. Each slice keeps `npm run check` green, updates this doc (an implementation section) and the hardening DF198 row, and can merge on its own; the doc moves to `accepted` when BQ1–BQ12 are answered.

| Slice | What                                                                                                                                                                                                                                                                   | Done when                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| BH1   | **Model:** machine `bed`, invariants, `bedHoles` and labels; `library.machine.{add,update,get}`; the Library window group with the preview and paste; glossary terms final (**built provisionally** 2026-12-05, [notes](#implementation-notes-bh1); `tools/list` +766) | Core tests; renderer tests with axe; `tools/list` logged (≤ +0.3 K)                              |
| BH2   | **See the bed:** rings in the Run scene (machine frame) and the Plan view (through the placement; columns/rows on one placed axis) (**built** 2026-12-05, [notes](#implementation-notes-bh2); `tools/list` +0)                                                         | Scene tests on both homing corners and a forced origin; Plan view with one and two placed axes   |
| BH3   | **Pick the placement:** the pick panel (three modes), the ◀ ▶ steppers, the match readout, whole-pitch `fixAt`; `plan.get` `bedMatch` (**built** 2026-12-05, [notes](#implementation-notes-bh3); `tools/list` +0)                                                      | `placement-pick.test.ts`; panel tests with axe                                                   |
| BH4   | **Bed bolts in Plan:** `screw.hole`, position through the placement, derived `top`, `bedUnplaced`, `noBedHole`, Add › Bolt in a bed hole, the Hole field and pick; `plan.workholding.set` `hole`                                                                       | Workholding tests above; goldens of plans without `hole` byte-identical                          |
| BH5   | **Bed bolts in Run:** machine-frame position in the scene and the guard, the setup-change dialog's hole list, the drift notice naming bolts                                                                                                                            | `jog-guard.test.ts` with an off-placement stock; the hidden e2e's Run part                       |
| BH6   | **Tiling:** `stepToPitch`, `stepUnderPitch`, tile copies' bolts shifted by the push                                                                                                                                                                                    | Tiling tests above; the hidden e2e                                                               |
| BH7   | **Measure in Run:** Machine settings › Bed holes, "Use current position", Check a far hole (pitch fit, skew warning)                                                                                                                                                   | Emulator test: jog to two holes, the first hole and pitch filled within 0.01 mm; refused unhomed |
| BH8   | (after BQ10) **Flush inserts:** breakthrough over a hole ring warns                                                                                                                                                                                                    | A through profile over a hole with `inserts` warns, without it nothing                           |
| BH9   | **The user's machine:** the pattern measured, a plan placed from holes, bolted and cut; recorded in the DF198 row                                                                                                                                                      | The user's check                                                                                 |

## Not yet

- T-slot beds (continuous slots), fixture plates with dowel holes as registration ([glossary: Registration hole](../glossary.md)), a skewed (rotated) pattern.
- Toe clamps whose stud sits in a bed hole (the clamp's `at` and `reach` snapped to a hole); permanent fixtures on the machine (a fence, bolts left in) as obstacles for every setup ([BQ5](#questions-for-the-user) (b)).
- The guard on bed bolts before G54 is set (it needs the bed's machine Z for the tool's height).

## Questions for the user

Numbered BQ for this doc. "BQ1 ok" takes the recommendation; "all ok" takes every one.

1. **BQ1 – Your bed's layout.** "260 mm span, 40/20 mm pitch" can be read as (a) holes on a 20 × 20 mm grid in the spoilboard, and 260 mm is the span of the stock's two bolt columns (13 holes); (b) columns 40 mm apart in X, rows 20 mm apart in Y (then 260 mm = 6.5 columns: two grids or the stock's columns on half-pitches); (c) something else (a photo or the positions of a few holes). _Recommendation: tell us which;_ the model takes any of them (grids, extra holes, left-out holes), and the doc's examples assume (a) until you say.
2. **BQ2 – Frame of the hole positions.** (a) **From the travel's left/front ends to each hole's centre, as the stock placement (SQ1).** (b) Machine coordinates (negative, homing-corner dependent), as the tool setter's spot. _Recommendation: (a);_ placement and holes then add directly, and a rule on the bed measures both.
3. **BQ3 – Pattern shape.** (a) **Up to 4 rectangular grids, plus extra holes and left-out holes.** (b) One grid only. (c) A list of holes only (pasted or imported). _Recommendation: (a);_ one grid is the common case, two cover staggered or mixed pitches, and the list catches the rest.
4. **BQ4 – Hole names.** (a) **Column letter and row number from the front-left, derived from positions ("C3").** (b) Grid indices ("grid 1, 3/2"). (c) No names, positions only. _Recommendation: (a);_ short, readable in the setup-change dialog and on a marker-labelled spoilboard.
5. **BQ5 – Where bed bolts live.** (a) **As setup workholding `screw` items with a `hole`; nothing on the machine but the holes.** (b) Bolts as permanent machine fixtures, obstacles in every setup. (c) Both. _Recommendation: (a) now, (b) later if you keep bolts or a fence on the bed between jobs;_ bolts change per job, and the setup's list is where Plan and Run already look.
6. **BQ6 – Bolt position in Run.** (a) **At the hole's machine position (homed), whatever G54 says; other items through G54.** (b) Through G54 like every item. _Recommendation: (a);_ a bolt stays in its hole when the stock sits a few mm off, and DF213 showed the guard should know where the bolt really is.
7. **BQ7 – What a pick stores.** (a) **Only the placement numbers; the readout names the match.** (b) The pick itself (stock point and hole), re-resolved when the pattern changes. _Recommendation: (a);_ one placement model for typed, Run and picked values, and a changed pattern must not silently move the stock in the plan.
8. **BQ8 – Tile steps in whole pitches.** (a) **Automatic when the plan's machine has a pattern: the step rounded down to a multiple of the pitch, the overlap grows, an info says so.** (b) A tiling option, off by default. (c) Never (the user picks the overlap). _Recommendation: (a);_ it is what you do by hand today, it never shrinks the overlap, and it costs no agent argument.
9. **BQ9 – Bolts on tile copies.** (a) **Same spot on the stock: the hole label moves by the push; a warning when it falls off the bed.** (b) Same bed hole (the bolt stays, the stock moves under it). _Recommendation: (a);_ the bolts go through the stock's holes, which move with the stock, as TL-K copies every other item.
10. **BQ10 – Flush threaded inserts.** (a) **A machine flag; with it, through cuts whose breakthrough passes over a hole warn (slice BH8).** (b) Not modelled. _Recommendation: (a), late;_ a 0.5 mm breakthrough into a brass insert dulls or breaks a bit, and the flag costs one field. Say whether your holes have inserts at the top.
11. **BQ11 – Bolt height.** (a) **Derived: on the stock top when the hole is under the stock, on the spoilboard beside it; an explicit top overrides.** (b) Always typed. _Recommendation: (a);_ the same bolt is 8 mm above the stock top through it and 8 mm above the spoilboard as an end stop.
12. **BQ12 – Agent API.** (a) **No new tool: the machine `bed` field and `hole` on workholding items (≤ 0.4 K); placement stays numbers.** (b) A `plan.setup.placeOnHoles` tool. _Recommendation: (a);_ `tools/list` has 1.8 K left and the pick is one subtraction.

## Implementation notes (BH1)

Built 2026-12-05 on the recommendations (taken by delegation, D99; BQ1 open) (BQ2 (a) frame, BQ3 (a) grids + extra + left out, BQ4 (a) labels, BQ12 (a) no new tool). BQ1 (the user's layout) is open: nothing in the code knows the user's bed; the doc's 3020 example is a test fixture only. A different BQ1 answer is data (another grid, a second grid, extra holes), not code; a different BQ2–BQ4 answer reworks `bed.ts` and the form only (no plan, Run or tiling code uses the pattern yet).

- **Model** (`src/core/library/bed.ts`, shape `bed.dto.ts`; the machine field `bed`, [library.md § Machine](../architecture/library.md#machine)): `checkBed` inside the machine's invariants (`maxGrids`, `positive` pitch, `count` 1–100 whole, `maxExtra`, `maxHoles` over grid holes + extra holes, `noHoles`, `unknownHole` for an `omit` label that is not a grid hole, `positive` hole Ø and bolt sizes, thread 1–20 characters). A fractional count is a shape error (`input.malformed`). Holes may lie outside the travel (negative or past it).
- **Deviations from the model table** (decided here, revisit with the answers):
  - `grids` may be empty when `extra` has holes (BQ3 (c), a list only, then needs no change); "at least one hole" replaces "1–4 grids".
  - `inserts` is **not** in BH1: it does nothing before BH8 (BQ10 open), so a switch would mislead; BH8 adds it.
  - `bolt` and `holeDiameter` are required, as the table says; a new pattern in the form fills them (M6 / 1/4 in sizes from the [UI sketch](#ui-sketch)).
- **Labels and holes:** `bedHolesMm(pattern)` (pure, mm) and `bedHoles(Option<Bed>)` / `Machine.bedHoles()` give `{ label, x, y }[]`, front row first, left to right. Columns and rows cluster distinct X / Y positions over grids and extra holes (a new cluster when a value is more than 0.05 mm past the cluster's first value); letters A…Z, AA… (bijective base 26). A hole on two grids, or on a grid and in the extra list, is one hole (the grid's). Left-out holes are removed after labelling, so labels do not move when a hole is left out.
- **Labels move when holes are added** (found while building, a consequence of BQ4 (a)): an extra hole left of column A or in front of row 1, or an edited grid, renames holes ("B2" becomes "C3"). The Library form keeps the left-out holes in place across such edits (`withOmitFollowing`, by position within 0.05 mm; a hole that no longer exists drops out). An agent's `library.machine.update` stores `omit` as sent. **BH4 must handle the same for a bolt's `hole`** (a plan's machine copy updated with an extra hole renames the bolt's hole): either store the bolt by position and show the label, or re-resolve labels on a copy update; worth a word in BQ4.
- **Agent API:** `library.machine.add` values gain `bed` (the shape with one description line, no field descriptions; the update tool's sketch does not list it); `library.machine.get` adds `holes` (output schema only). `tools/list` **118,232 → 118,998 (+766)**, over the doc's ≈ 0.3 K estimate: the nested shape (grid object, the `[x, y]` pair shared in `$defs`, the count pair, the bolt object, `required` lists) costs more than the description. Not trimmed further: every remaining key is a field of the model, and the budget keeps 1,002 chars. Library command input takes tuples now (`valuesInputSchema` / `valuesFromInput` map `z.tuple`).
- **Library window** (`BedHolesGroup.tsx`, `BedPreview.tsx`, helpers `bed-form.ts`): the **Bed holes** accordion in the Machine tab right below Travel (a fourth tab would break [inspector-layout.md § Tabs](../conventions/inspector-layout.md#tabs), at most three), closed by default while the machine has no pattern (summary "None", else "150 holes"), forced open by a problem. Without a pattern: a note and **Add a hole pattern** (one 20 mm (1 in) grid, first hole 10 mm (1/2 in) in, as many holes as fit the travel, at most 100 per axis: a starting point to measure, not a preset). With one: a bordered block per grid (First hole X/Y, Pitch X/Y, Columns, Rows; remove), **Add a grid** (up to 4; the next starts half a pitch further in, a staggered start), Extra holes (count and **Paste…**: a dialog with the list as `x, y` lines, `;`, tab or spaces also separate, units may be written, a CSV header line and `#` comments are skipped, **Read a CSV file…** fills the text; bad lines are named and block Apply; Apply replaces the list), **Left out** (labels typed, committed on blur or Enter, or a click on a grid hole in the preview), Hole diameter, Thread, Bolt head Ø and height, the preview, **Remove the hole pattern**. Run's Machine settings do not show the group yet (BH7).
- **Preview:** an SVG of the travel from above (front at the bottom), the marked work area dashed (the usable range Plan uses, `Machine.usableRange`), every hole as a dot sized to the hole Ø (a minimum size for tiny holes), left-out holes as dashed rings; hover names the hole in the caption ("B2 · X 36.8 mm · Y 30 mm") and colours it with the accent; the image's name counts the holes and the travel.
- **Tests:** `bed-holes.test.ts` (labels incl. AA/AD, the 0.05 mm rule, staggered grids, extra holes, left out; invariants; round trip; extra holes alone), `commands.test.ts` (add from strings, get's `holes`, issue paths, a quantity syntax error's path), `bed-form.test.ts` (new pattern, next grid, paste parser, list text round trip, labels, left-out following, work area), `LibraryWindow.test.tsx` (the group end to end with axe: add, preview, left out by click and label, Paste, Save and `get`, a count refused, the 2,000-hole group error, Remove). No hidden e2e in BH1 (the doc's e2e needs BH3–BH5); captures of the group were taken hidden for review.

## Implementation notes (BH2)

Built 2026-12-05 on the accepted recommendations (D99; BQ1 open: the doc's worked example is the test fixture `exampleBedValues`, nothing in the code knows the user's bed; the pattern stays editable in the Library window).

- **Run scene** ([`run-bed.ts`](../../src/renderer/src/modes/run/run-bed.ts), `machineBedHoles` in [`plan-info.ts`](../../src/renderer/src/modes/run/plan-info.ts), [`useRunScene.ts`](../../src/renderer/src/modes/run/useRunScene.ts)): the pattern of the library machine (the shop's), else the plan's machine copy; without a plan the machine chosen in Run. Each hole inside the controller's travel at `travelRange(envelope, axis)[0] + hole` (so both homing corners of the default build and a forced origin homing to − come from the envelope, [stock-placement.md § Model](stock-placement.md#model)), into work coordinates less the work zero, exactly as the travel box (`RunEnvelope`). Shown whenever the travel box is (connected with a reported envelope; with or without a plan); unhomed the holes stand where the travel box stands, both counted from power-up. Z: in a simulation the laid stock's bottom (the virtual bed, whatever G54 Z is); else the spoilboard top under the setup's stock (−thickness, as the tool setter's disc without a reference, so right once Z zero is on the stock top; before that the rings may float, a known limit until the machine knows its bed's Z); without a plan the travel's bottom. (The first captures put the rings at −thickness while only X/Y zero was set, so they floated over the simulated stock and read as drilled holes: the simulation's own bed Z fixed it.)
- **Plan view** ([`bed-overlay.ts`](../../src/renderer/src/modes/plan/bed-overlay.ts), [`usePlanScene.ts`](../../src/renderer/src/modes/plan/usePlanScene.ts)): the plan's machine copy. Placed on both axes: every hole inside the copy's travel at `hole − placement` in the setup frame, less the work zero (the WCS the layer draws in), at the stock's bottom. Placed on one axis: the hole columns (X placed) or rows (Y placed) as lines across the stock and SP4's 10 mm overrun (`bedLines` in core `bed.ts`: per column letter / row number its first hole's position). Unplaced, no machine or no pattern: nothing. Drawn with SP4's travel and reach outline.
- **Drawing** ([`BedLayer.tsx`](../../src/renderer/src/viewport/BedLayer.tsx), `RunScene.bed`): one `lineSegments` of 20-segment rings of the hole Ø (≤ 2,000 holes, one draw call) in the grid colour (`--vp-grid-major`, the travel box's: the machine's own lines, no accent, no new token), drawn twice: depth-tested, and through the stock at 0.3 opacity, so a hole under the stock can be lined up (Plan, and Run without a simulation); in Run while a simulated stock is drawn the through pass is left out (`through: false`), since rings on its top read as holes drilled in the part (review of the first captures), and the depth-tested rings stay visible around the stock; the one-axis lines at 0.3 opacity. Never picked.
- **Toggle:** the viewport's Views menu gains **Bed holes** (`menuitemcheckbox`, on by default, kept across Plan and Run like the toolpath legend's groups; not persisted) while the scene has holes ([ui.md § Viewport](../conventions/ui.md#viewport-task-35)); `ui/Menu` items gained `toggle` (with `checked`: `menuitemcheckbox` instead of `menuitemradio`). The doc's "layer menu" does not exist; the Views menu is the scene's one menu.
- **Deviations / later:** "a hole carrying a planned bolt is filled" waits for bed bolts (BH4/BH5). Holes outside the travel are not drawn in either scene (the doc says "within the travel box" for Run and "clipped to the travel" for Plan; a hole beyond the travel cannot take a bolt the tool must clear anyway, revisit with BQ1 if a longer bed matters). Run converts with the work zero (G54) like the travel box, not `MPos − WPos` like the tool marker: the two differ only with a G92 offset, and the holes must sit inside the drawn travel box; BH5's bolts (the guard) follow the doc's tool-marker rule.
- **Agent API:** none (drawing only); `tools/list` unchanged.
- **Tests:** [`run-bed.test.ts`](../../src/renderer/src/modes/run/run-bed.test.ts) (back-right and front-left homing of the default build, a forced origin homing to − and to +, the work zero, the travel clip, the library machine before the copy), [`bed-overlay.test.ts`](../../src/renderer/src/modes/plan/bed-overlay.test.ts) (both axes: B2 under the stock point (14, 13), O2 260 mm right; X only: 15 columns; Y only: 10 rows; the zero shift; the travel clip; nothing unplaced, no machine, no pattern; the ring vertices), [`bed-scene.test.tsx`](../../src/renderer/src/modes/run/bed-scene.test.tsx) (through the app: Plan unplaced, X placed, both placed; Run connected on both homing corners and a forced origin; a simulation drops the through pass), `bed-holes.test.ts` (`bedLines`), `Viewport.test.tsx` (the Views menu's Bed holes toggle with axe; not offered without holes); hidden e2e [`bed-holes.e2e.ts`](../../e2e/bed-holes.e2e.ts) (a 3020 with the example pattern, the board placed at X 22.8, Y 17; the toggle in Plan off and on; Run homed with X/Y zero at the stock corner, the toggle there; `DFYOM_BH2_SHOTS=<dir>` writes `bh2-plan` and `bh2-run`, light and dark).

## Implementation notes (BH3)

Built 2026-12-05 on the accepted recommendations (D99; BQ1 open: the doc's worked example is the test fixture, nothing in the code knows the user's bed; BQ7 (a): only the placement numbers are stored).

- **Core** ([`placement-pick.ts`](../../src/core/plan/placement-pick.ts), pure): `holeOverPlacement` (`hole − (u, v)`), `edgePlacement` (left `line + standOff`, right `line − standOff − L`, front/back with W), `CORNER_EDGES` (a corner is its X edge and its Y edge), `defaultStandOff` (bolt head Ø / 2), `bedMatch` (both axes placed: the first stock point over a bed hole within `MATCH_TOLERANCE` 0.05 mm; else per placed axis an edge against a column or row, left/front before right/back, the stand-offs in order), `bedMatchText` (mm, for agents) and `wholePitchPlacement` (`p + k × pitch`, the smallest |k| ≠ 0 inside the interval of placements that fit). In [`bed.ts`](../../src/core/library/bed.ts): `bedLineLabels` (columns and rows with their labels; `bedLines` now derives from it) and `bedPitch` (the smallest pitch of the grids repeating along the axis, extra holes ignored: BH6's step uses it too).
- **Whole-pitch `fixAt`:** the placement findings (`outsideReach` setup- and operation-level, `zeroOutsideReach`; Plan and `plan.export`) on a machine with a pattern add the params `fixPitchAt` and `fixHoles` (signed pitches) next to `fixAt` when a whole pitch lands inside the fit (`machinePitch`). The setup inspector's Findings offer it as a second button beside the exact one ("Move the stock to X 12 mm", "Move the stock one hole left: X 2.8 mm"), hidden when both are the same value; `WarningList` items gained `moreFixes`. Without a pattern the params are unchanged.
- **Setup inspector › On the machine** ([`Placement.tsx`](../../src/renderer/src/modes/plan/Placement.tsx), [`BedPick.tsx`](../../src/renderer/src/modes/plan/BedPick.tsx), helpers [`bed-pick.ts`](../../src/renderer/src/modes/plan/bed-pick.ts)), only while the plan's machine copy has a pattern with a hole in the travel: the placement fields get **◀ ▶** (icon buttons "One hole left/right", "One hole to the front/back"; one pitch from the current value; on a placed axis with a pitch, not on a read-only plan or a tile copy); the readout **On the bed** with the match ("stock hole (14, 13) over B2", "left edge against column A · front edge 3 mm from row 1", or "Off the holes"); **Pick from bed holes…** opens the panel inline in the group, below the readout (the inspector is one column: "beside the fields" became below them). The panel: a segmented Pick (Stock hole / Edge / Corner, the full names as accessible names), then per mode the stock hole X/Y (typed, or **Hole of the stock**: the holes of earlier setups, the alignment sources of kind hole, since a stock is bolted through holes that already exist) and the **Bed hole** (a select by label with its position; defaults to the hole nearest the current placement plus the stock point), or the **Edge** with its **Column**/**Row** and the **Stand-off** (default the bolt head's radius), or the **Corner** with a column and a row; the **Bed hole** Ø and thread; **Placement** and **Reach** of the pick (live, "Incomplete" until it is complete); **Apply** (primary; one `plan.setup.update { placement }` with the axes the pick sets, the other axis kept) and **Cancel**. Labels, values and chips only; the explanations are the (i) texts (`planMessages.bedPick`, checked by `copy.test.ts`'s Plan panel groups).
- **Preview and marked holes:** while the panel is open its placement is the plan store's `placementPreview`; the Plan view draws the holes and SP4's reach outline at it (the stock stays put in the setup frame, the holes and the travel move). The holes the shown placement matches are **marked** in the view (`BedOverlay.marked`, a double ring in the `--aid` colour drawn through the stock; the accent stays on Apply only): with a stock hole match the bed holes under the known stock points, with an edge match the column's or row's holes along that edge. Previewing, the pick in progress decides the marks.
- **The match without a stored pick:** BQ7 (a) stores numbers only, so a typed stock point would be forgotten at once. The plan store keeps, per setup and for the session, the last applied pick's stock point and stand-off (`bedPicks`, never saved): the readout and the marks try them first, then the stock's holes and the default stand-off. An agent's `bedMatch` uses only what the plan holds (earlier setups' holes, the default stand-off).
- **Agent API:** `plan.get`'s `reach` entries gain `bedMatch` (string, mm: "stock point 14, 13 mm over B2", "left edge 5 mm from column A; front edge 5 mm from row 1"), absent without a pattern or a match; the agent summary passes it on. Output schema only: `tools/list` **115,069** chars, unchanged (the `plan.get` output schema +69 chars).
- **Deviations / later:** the sketch's [⌖] viewport picks (a stock hole, a bed hole in the view) are not built: the selects and the marked preview cover the pick, and BH4's bolt Hole field needs the same bed-hole pick in the view (built there once). The clearance line shows the bed hole's Ø and thread only: the stock hole's drilled Ø is not known to the pick (alignment sources carry no Ø). Steppers step from the current value, on holes or not (a bolted stock moves by pitches either way).
- **Tests:** [`placement-pick.test.ts`](../../src/core/plan/placement-pick.test.ts) (the three rules on the worked example: (14, 13) over B2 → X 22.8, Y 17; edges at the bolt radius and an edited stand-off; the corner; lines and pitch; the match within 0.05 mm, edges, nothing off the holes; `wholePitchPlacement`; the findings' `fixPitchAt` (DF198 board at 22.8: `fixAt` 12, one hole left X 2.8); in a plan, `plan.get` `bedMatch` present and absent), [`BedPick.test.tsx`](../../src/renderer/src/modes/plan/BedPick.test.tsx) (the panel's three modes with the preview, Apply and the remembered pick, Cancel, a hole of the stock; steppers; the readout; `placementBed`, `matchText`, `bedMarks`; axe on each), `bed-overlay.test.ts` (the marked holes), `WarningList.test.tsx` (`moreFixes`), `copy.test.ts` (Plan panel groups); hidden e2e [`bed-pick.e2e.ts`](../../e2e/bed-pick.e2e.ts) (the example 3020 in Plan: (14, 13) over B2 applied, the readout, one hole left (the same stock hole now over A2) and back, a corner into two bolts with `plan.get`'s `bedMatch`; `DFYOM_BH3_SHOTS=<dir>` writes `bh3-pick-{hole,edge,corner}` and `bh3-plan`, light and dark).
