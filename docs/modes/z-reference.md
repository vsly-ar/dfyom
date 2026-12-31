# Z reference surface per tool change

Status: accepted (proposed 2026-11-24 for hardening [DF69](../plans/archive/log-2026-11.md#df69); the user answered [Q81–Q92](#open-questions-for-the-user) on 2026-11-24 ("Q81-92 ok") and took every recommendation). **Implemented:** the references, spots and findings (`src/core/plan/z-reference.ts`, `src/core/geometry/flat-patch.ts`), `plan.operation.update { zRef }`, the export (header, rapid to the spot, the two lines, per-run Z shift, `src/core/post/grbl/post.ts`), `plan_get` `toolRuns[].zRef`, the machine field, Run's tool-change dialog text, the setup inspector's "Z from" column with its picker, the plan viewport's highlight of the reference surface with its draggable touch-off spot, and the operation inspector's "Z from" field with the spot's X and Y; with the machine lane merged (M4 Probe Z), Run's "Move to touch-off spot", Probe Z on the surface, the run scene's `s` correction with the surface and spot shown at the wait, and the virtual plate on the surface (Z3, [notes](#implementation-notes-df69)). **Not yet:** choosing a surface by picking it in the viewport (DF670 adds a dialog to pick and confirm a surface the rules reject, [§ Bridged touch-off](#bridged-touch-off-df670)). [§ Implementation notes](#implementation-notes-df69) lists where the code differs from the text below · Source: the user's real cut, TG #246 · Base: [grbl.md § Output dialect](../architecture/grbl.md#output-dialect) (tool change, first tool, after the `M0`), [grbl.md § Setup header (DF58)](../architecture/grbl.md#setup-header-hardening-df58), [run-v0.1.md § Work zero](run-v0.1.md#work-zero-and-the-soft-limit-check), [plan-v0.2.md § Setups](plan-v0.2.md#setups-from-face-directions), [plan-v0.2.md § Material left for later cuts (DF61)](plan-v0.2.md#material-left-for-later-cuts-df61), [run-machine.md § Probing and re-zero (M4)](run-machine.md#probing-and-re-zero-m4) · Related drafts: [alignment.md](alignment.md) (AL2), [proposal-multi-setup-alignment.md](../plans/proposal-multi-setup-alignment.md) (Q61), [workholding.md](workholding.md) · Terms: [glossary.md](../glossary.md)

## Problem

The user's words (2026-11-24, after a real cut): "it should be possible in the plan mode to set a new Z0 at any surface that was already "cut" (previously in the plan). Why: if using a vacuum table or other type of workholding that doesn't use any top surface and the top surface was faced (or otherwise cut), it makes it almost impossible to precisely re-zero Z after a tool change in the setup."

What happens today:

- A setup's program has **one Z0: the up face** (the stock top in the setup frame; [grbl.md § Setup header](../architecture/grbl.md#setup-header-hardening-df58), AL2).
- At every tool change the operator **re-zeroes Z** for the new tool's length: DFYOM's sender guides "zero Z with `G10 L20 P1 Z0`" ([grbl.md](../architecture/grbl.md#output-dialect), tool change in DFYOM), the tool-change dialog offers "Set Z zero here" and "Probe Z" with the touch plate (contact = Z plate thickness, M4). Other senders pause at the `M0` and leave it to the operator.
- All of these assume the **stock top is still there** under the tool. After a facing (the first operation of most setups on rough stock) it is not, and with a vacuum table or tape, which hold the bottom face, no uncut piece of the top is left anywhere (with clamps an operator can at least keep a corner under a clamp uncut): the faced floor is 0.5 mm lower, a pocket floor 7.19 mm lower. Zeroing on them as "Z0" cuts that much too deep; doing it right means working out the offset by hand and typing it into the sender (after a probe, from the probe's retract height). That is the "almost impossible" of the report.

## Proposal in brief

1. Every **tool run** of a setup (the setup's first tool and every tool change) has a **Z reference surface**: a flat, upward-facing surface that exists when that tool starts, chosen in Plan mode, by default by a [rule](#default-rule).
2. Each Z reference has a **touch-off spot** (X, Y) on that surface where the plan guarantees a flat, reachable patch big enough for the tool or the touch plate.
3. **Plan, toolpaths, simulation and the UI stay in the setup frame** (Z0 on the up face, AL2). The **exported program** writes each tool run's Z relative to its reference surface, so the operator always does the same thing in any sender: **put Z0 on the named surface at the named spot** ("Zero Z" or the sender's touch-plate probe). Recommendation, [§ Program frame](#program-frame-recommendation-per-tool-z0-at-export).
4. The gCode tells the operator where (comment lines before the tool-change marker, the move to the spot at the clearance height before the `M0`); DFYOM Run moves there, probes, and draws the surface and the spot.
5. Findings check that the surface exists, is flat at the spot and is not cut away before the tool that uses it.

## Terms

| Term                | Meaning                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool run            | The consecutive operations of a setup cut with one tool; a setup's first tool run starts with the setup, every later one with a tool change ([grbl.md](../architecture/grbl.md#output-dialect), tools numbered by first use). |
| Z reference surface | The surface the operator touches off Z on for a tool run; a [surface id](../glossary.md) (`stock.top`, `facing1.floor`, `pocket2.floor`, `profile3.floor` for a step).                                                        |
| Touch-off spot      | The X, Y (setup frame) on the Z reference surface where the operator touches off.                                                                                                                                             |
| Reference level `s` | The surface's Z in the setup frame (0 for the up face, −0.5 for a 0.5 mm facing); always ≤ 0.                                                                                                                                 |
| Flat patch          | The part of the surface that is still at its level when the tool run starts: its region minus everything cut lower over it before then.                                                                                       |

## Z reference per tool run

### Eligible surfaces

A surface may be a tool run's Z reference when, **at the start of that tool run** (machining order: earlier setups, then earlier tool runs of this setup):

- it faces **up in this setup** (normal = the setup's up direction): the setup's up face, or the floor of a facing, pocket or blind profile (step, groove) of the setup's direction;
- it **exists** (one a run left: [below](#the-floor-a-run-left-df1334)): the up face always (until cut over the spot); a floor only once its operation has run (in an earlier tool run of this setup, or in an earlier setup of the same direction, [plan-v0.2.md § Merge, split, reorder](plan-v0.2.md#merge-split-reorder));
- it is **flat**: cut by a tool with a flat bottom (flat end mill, facing / surfacing bit; not ball, V, chamfer or drill), and not a fillet or tab top;
- it has a **flat patch** large enough for a [touch-off spot](#touch-off-spot).

Not eligible: side faces, chamfers, hole bottoms, surfaces of later tool runs, the spoilboard / table top (Q88), and in-air levels.

The **reference level** `s` is the surface's level in the setup frame from the surface table ([design-v0.2.md § Surface table per direction](design-v0.2.md#surface-table-per-direction)): the floor depth below its `on` level, chained. Floors are cut exactly to their depth (the generators' rule "the deepest cut exactly at the target depth", [plan-v0.1.md § Toolpath generators](plan-v0.1.md#toolpath-generators-task-210); allowances are on walls only), so the plan level is the cut level. Nominal values; tolerances do not move it.

The flat patch reuses the 2D coverage model of the material bands ([plan-v0.2.md § Material left for later cuts](plan-v0.2.md#material-left-for-later-cuts-df61)): the surface's region (the whole face for a facing or the up face, the pocket region, the step's slot clipped to the stock) minus the regions of every operation **before this tool run** that cut below the surface's level over it (pockets, steps and grooves on it, holes and through profiles through it, openings of earlier setups), clipped to the stock face; engraved lines and what a plan cuts beside the design: [Grooves](#grooves-df1620). No in-process stock model is needed.

### Default rule

Absent a choice, each tool run's Z reference is, in order:

0. On an [uneven stock](#an-uneven-stock-df1132) only: **the floor of a facing** already cut.
1. **The up face (`stock.top` of the setup)** while it has a flat patch for a spot: it is Z0 already, so nothing changes for the operator and every plan without a facing exports as today (byte-identical gCode, [§ Exported gCode](#exported-gcode)).
2. Else **the floor of the most recent facing** of the setup's direction before this tool run (the faced top), when it has a flat patch. A region facing's floor ([DF145](design.md#facing-region-hardening-df145)) does not count here; it can still win rule 3 or be chosen.
3. Else **the largest flat patch** among the eligible floors, as a **warning** (`zRef.chosen`: "Tool 3 touches off on Pocket 1 floor; check it"), so the operator's attention goes to a choice DFYOM made on an unusual surface.
4. No eligible surface (everything cut away or not flat): **error** `zRef.none`, the setup's export and `run.job.start` are blocked until the user chooses (Q84).

The setup's **first** tool run gets the up face by rule 1 in every normal plan (nothing has cut it yet in this setup; a through opening of an earlier setup leaves the rest of the face). The default is derived on every read, never stored, so a design edit or a reorder updates it; a **chosen** reference is stored and checked (Q83).

### The floor a run left (DF1334)

A whole face that a run cut and that was edited deeper since is cut again for the difference ([cut-state.md, C4](cut-state.md#cutting-only-the-difference-c4)). What stands in the machine is the face as last cut, at its old depth, so that floor is what the first tool is zeroed on: surface `<operation id>#asCut.floor`, "Facing 1 floor as last cut", at the as-cut level. The program shifts Z by that level like for any other floor, so its depths stay the design's.

- **Kept by the run mark** (`flatFloors`): the operations whose floor the run left flat and whole. All of these must hold: the last run was a real one that ran to its end, of the plan as it still is (`planHash`), and its setup alone cuts the operation (the rule of [DF1319](cut-state.md#which-tool-cut-a-line-df1315)); it finished every pass of it, none skipped or taken as done by hand; each pass had a flat end mill. Code: `finishedFlat` (`src/core/run/finished-floors.ts`).
- **What runs cut is gone from the start:** the as-cut removals lower the patches before the plan's first operation, and an as-cut floor also loses what the operations still marked cut take, wherever the plan has them. So a spot is never in a pocket the run cut.
- **In the default rule** a whole facing's as-cut floor counts as the earliest facing (rule 2), any other's by rule 3. Once the recut has cut it away, later tools have the new floor.
- **Not known, so refused:** a mark by hand or without `flatFloors`, a run of the mark that no longer has its place (DF250), a cut through Line (which side is gone is not known). The error `none` then names the operation and says that the height is not known. No height is guessed. A floor of an earlier run (`earlier`) is never offered.
- A stored choice of such a floor is `cutAway` once cut again, `missing` when it is no longer known.

### A tilted setup (DF1562)

Status: implemented (hardening DF1562, 2026-12-27) · Code: `FlatSurface.plane`, `FlatPatches.slanted` and `highest` in [`flat-patch.ts`](../../src/core/geometry/flat-patch.ts), `computeSteps` in [`z-reference.ts`](../../src/core/plan/z-reference.ts)

Z0 is right only on a surface that lies **level in the setup**: on an oblique one the height differs with every millimetre of the spot. A surface belongs to one attitude of the stock:

- **A setup on a face** takes that stock face and the floors cut from it. A floor on a user plane is never offered.
- **A tilted setup** takes only the floors cut on **its own plane** (a facing, a pocket), at their depth below the plane. The stock faces, their floors and the floors on other planes are never offered. The default rule is the same; the spot is in the tilted setup's frame.
- **Nothing level left in a tilted setup** (always so for its first tool): Z0 is on the plane, as the header says. The tool change repeats it and names no surface; from the second tool run on the info finding `onPlane` says so. `ToolRunZRef.onPlane.below` is the height of the stock's highest point above the plane:

  ```text
  (Set Z0 on the plane: 34.20 below the stock's highest point)
  (DFYOM TOOL CHANGE 2: Flat 6, 6 mm flat, stickout 42 mm)
  M0 ;Install T2 Flat 6, 6 mm, then zero Z on the plane
  ```

- **The highest point is the one earlier cuts left:** after a facing of the top it is lower than the raw stock's corner, and Z0 counted from there with the raw height would be too deep. The header, the tool change and Run's setup-change prompt use the height left (`SetupHeader.tilt.left`); with nothing known above the plane they name only the hinge edge. What is not known to stand is not counted, so a doubt gives a Z0 that is too high, never too deep. Where the header's Z0 line does not say the whole height, `(Raw stock: 34.202 mm above the plane)` follows it, for what must stay over the stock ([the air pass of the file](run-air-pass.md#zeros-on-other-surfaces-df1557)).
- **Nothing level left in a setup on a face** (a facing on a plane took the whole top): the error `none` names the cuts on the plane and says to machine this setup before them.
- **A stored choice that is not level** (made before DF1562, or by an agent) is the error `notLevel`, also when confirmed (`manual`) and for a spot stored without a surface: it stops the export and Start run and lists the level surfaces left. It is never replaced silently.
- **"Below the plane" (DF1573):** Run names a floor of a tilted setup by its depth below the plane ("Pocket 2 floor, 3.00 below the plane"). The program's `Z0 for tool` line keeps `below the stock top`: every version of the app, also an installed older copy, reads the depth by these words. After a start at a line, whose lead-in has no header, Run repeats the program's words.
- **Sloped floors** are no surface to touch off on in any setup, also where the slope is parallel to the setup's plane; a slot's floor on a plane is not offered either (its region is known only within the face).
- **Cuts that are not parallel to a surface** (one of the two on a user plane) take from it the section of the box round the cut, open upwards: at least what the cut takes. A cut-off on a plane frees no side; the spot after it is a warning (`cutOff`).

**Programs from before DF1562.** They could ask for Z0 on an oblique surface; replayed on the stock the cuts came out up to 14 mm too deep, or tens of mm too high. No other check sees it: the overcut, holder and travel checks measure the toolpaths in the setup's frame, and the wrong level is added after them, with the operator's Z0. A program kept in the app is never run after an update: kept programs live only as long as the app runs, and a start from the run journal compares the program's hash with a new export (`programChanged`). **A gCode file exported earlier cannot be recognised**: export a plan with a tilted setup again before running its file.

Tests: `src/core/post/tilted-zero.test.ts` (exported programs replayed on the stock with Z0 on the surface they name), `src/core/plan/tilted-z-reference.test.ts`.

## Touch-off spot

- **Where:** inside the flat patch, at least the **clearance radius** from its boundary: max(tool radius, plate half-size) + 1 mm, where the plate size is a new optional machine field `probe.plateSize` (the largest extent of the plate; Q87). Without a plate size the tool radius + 1 mm is used and the hint says "the plate must lie flat on the surface".
- **Default spot:** the centre of the **largest inscribed circle** of the flat patch eroded by the clearance radius (the point farthest from any wall), rounded to 1 mm (0.05 in) and kept inside; ties → the one nearest the setup's work zero. For a faced top this is the middle of the part's largest uncut area, away from pockets and holes.
- **Tiles** ([tiling.md](tiling.md#ownership-and-clipping)): a tile's patches are first cut to the range it owns along its axis, inside its reach, so the spot (and a stored one, checked) lies where that tile cuts and the machine reaches. Found in the IM10 agent run ([research](../research/2026-12-01-im10-import-agent-run.md)): the V-bit's spot of a top tile fell in the stock's far waste, a move 116 mm past the 3020's Y travel. The patches see what each tile **actually cut** (TG #559): a tile's operation lowers the patches and leaves its floor only over its clipped range (clearing: owned range and seam; paths and holes: owned range and lead), and a floor cut by several tiles grows with each. So tile 2's first tool, before its own facing, touches off on the raw top it still has, not on tile 1's facing floor (which until TG #559 counted for the whole face). A tile's stored spot is its own, in its WCS: tile copies follow the surface, not the spot ([tiling.md § Tile copies follow tile 1](tiling.md#tile-copies-follow-tile-1)).
- **Chosen spot:** `at: [x, y]` in the setup frame; must lie in the eroded patch (`zRef.spotNotFlat` otherwise). Stored with the chosen reference, or alone to move the default surface's spot.
- **After a cut-off** (hardening DF151, plate dogfood F3): a through Line that cuts the stock in two ([engraved-patterns.md § Cutting the part out](engraved-patterns.md#cutting-the-part-out-along-a-line)) frees its offcut. When a one-sided chamfer names the side kept (SL4 `edgeSide`), every surface of the setup's direction loses the offcut's side (split at the centreline) for the tool runs after the Line, so the default spot lands on the part, never on the loose piece; the rule chain then runs on what is left (on a faced band this is rule 3 with its `chosen` warning). With no side named, the spot is kept and flagged (`cutOff`, below). The Line's slot itself is off the patches like any [groove](#grooves-df1620).
- **Reachable:** within the machine's travel like every move (sizes in Plan; Run checks it at the live work zero), and [clear of the workholding](#clear-of-the-workholding-df1592).

**The search** (`spotInArea`): a coarse lattice, then every grid point round its best points. A step of one grid width changes the distance to the boundary by one grid width at most, so a point that cannot come within a tie of the best is not measured, and the measuring stops at the distance a neighbour allows (DF1463: on a sheet of 20 parts with copies, whose operations had no tool and so were a tool run each, the search was nine tenths of 68 s of findings). The spot is the one measuring every point finds.

### Clear of the workholding (DF1592)

Status: implemented (2026-12-28) · Code: `src/core/plan/workholding/spot-clearance.ts`, `freeSpot` and `heldReferences` in `z-reference.ts`

Until then a spot could lie on a clamp or a screw head: the flat patches know cuts only.

- **The rule is the [collision check](workholding.md#collision-check)'s own**, asked with the tip on the surface at the spot: the tool or its shank, the collet nut and the spindle body at the plan's stickout keep the setup's margin from every item they hang low enough to meet. The touch plate, where the machine names its size, must lie flat beside every item that stands above the surface.
- **A default spot in the way of nothing stays.** Else the best place of what the items leave is taken by the same search, on the same surface.
- **No place left on it:** the next surface of the [default rule](#default-rule) with a free place. With none, or on a surface the user chose, the reference stays and has no spot: warning `noFreeSpot`, `zRef.blocked` for agents (`at` is then not to be used), no move in the program, and at its pause `(Touch off Z: the workholding leaves no free place on the stock top)`. Run says "no spot clear of the workholding".
- **The user's own spot** is never moved: error `spotBlocked` names the item, its `fix` a free place.
- **Run's place on the stock top** ([below](#the-place-on-the-stock-top-df978)) follows the same rule.
- **While it is dragged** (DF1598, 2026-12-28) a spot in the way of an item is drawn in `--danger`, and its chip names the item ("X 82 mm Y 30 mm · Screw 1 in the way"), so the error is seen before the drop; a chosen spot in the way looks the same at rest. It is not held off: it may be dropped there, with `spotBlocked`. The viewport asks the check's rule as plain data (`spotKeepOut`: the items with the distance each needs; `zRefs[].outline.keepOut` of `plan.warning.list`).
- **Per setup:** each setup and each tile has its own items and its own spots. Items stand in the setup frame, spots count from the work zero.
- **Cost:** the flat patches and the usual spots are kept without the workholding ([commands.md](../architecture/commands.md#kept-without-the-workholding)); a moved clamp costs a check per spot (11 ms for three tool runs on a plan of 50 pockets), and a new search only for a tool run with a spot in its way (70 ms with all three; `clamp-move.perf.ts`).
- **Not covered:** a bed bolt without a position is no obstacle ([bed-hole-pattern.md](bed-hole-pattern.md#bed-bolt-a-screw-on-a-hole)).

Tests: `touch-off-workholding.test.ts`; the dragged spot in `ZRef.test.tsx`.

## Program frame (recommendation: per-tool Z0 at export)

The plan keeps one frame per setup. The question is what the **exported program** asks the operator to do at a tool change whose reference level `s` is not 0.

|                                                    | **A. Setup frame in the program**                                                                                                            | **B. Per-tool Z0 at export (recommended)**                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Program Z                                          | Z0 = up face throughout                                                                                                                      | Each tool run's Z shifted by −`s`: Z0 = its reference surface                                        |
| Operator, any sender                               | Set Z = −0.50 at the spot: type `G10 L20 P1 Z-0.50` in the console, or after a touch-plate probe work out the offset from the retract height | "Zero Z" at the spot, or the sender's own touch-plate probe: the same action as at every tool change |
| Habit error (operator zeroes on the surface as Z0) | Cuts `s` too deep: 7.19 mm into a pocket floor, possibly a crash                                                                             | Correct                                                                                              |
| Forgotten re-zero                                  | Wrong by the tool length difference (both)                                                                                                   | Same, plus `s`: shallower (air), never deeper                                                        |
| DFYOM Run                                          | Set Z / Probe Z write `s` (+ plate thickness)                                                                                                | Unchanged: Set Z zero / Probe Z at the surface (contact = plate thickness, as M4)                    |
| Reading the gCode                                  | Z values match the design                                                                                                                    | Z values of later tools differ from the design by `s`; each run's comment states it                  |
| Goldens                                            | Unchanged                                                                                                                                    | Unchanged while every reference is the up face (`s` = 0)                                             |

**Recommendation: B.** Most hobby senders (gSender, Candle, UGS) offer "Zero Z" and a touch-plate probe that both set Z0, and few make "set Z to a value" easy, so A turns the safe habit into the dangerous mistake. B keeps every operator action identical across tool changes; the shift is a pure Z translation of the tool run at export (like the alignment draft's `shiftToolpath` in X/Y, after AL-D), applied to every Z word of the run, including `clearanceZ` and the retract after the `M0` (clearance = stock top + `clearanceHeight` − `s`, the same physical height). Nothing upstream of the post changes: toolpaths, the input hash, the simulation, DF61 bands, DF64 links and DF68 headroom stay in the setup frame. Only the export and Run's drawing of the live position (the run scene adds `s` of the current tool run) know the shift.

Under B, AL2 still holds for the setup: the setup's frame, its work zero, the alignment step and the first tool's Z0 are on the up face. A later tool run's program Z0 moves to its reference surface; this amends AL2's wording for the export only (Q82).

## Exported gCode

**Header** (amends [grbl.md § Setup header](../architecture/grbl.md#setup-header-hardening-df58)): the Z0 line stays when every tool run uses the up face. Otherwise it reads `(Z0 on the top face for tool 1; later tools: see each tool change)`, and each tool line of the header gains its reference when it is not the up face: `(Tool 2: 6 mm flat end mill, Z0 on Facing 1 floor)`.

**Tool change** (amends the tool-change block of [grbl.md § Output dialect](../architecture/grbl.md#output-dialect)): after the retract and before the marker, a rapid to the spot at the clearance height (Q85) and two comment lines; then the marker and `M0` as today, and the restated modes and retract in the new tool run's frame. Example (the user's case: faced 0.5 mm, clearance height 10 mm):

```text
M5
G0 Z10
G0 X120 Y45
(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)
(Touch off Z here, X120 Y45: set Z0 on that surface)
(DFYOM TOOL CHANGE 2: 6 mm flat end mill)
M0
G90 G94 G17 G21
G54
G0 Z10.5
```

- **DF63 coordination:** DF63 (in progress) puts the tool (number, name, Ø, type) in the `M0` line's comment and the line before it, because gSender shows that comment at the pause. The Z instruction follows DF63's form: if the `M0` line's comment has room within 70 bytes, it ends with `, Z0 on Facing 1 floor`; the two lines above always carry the depth and the spot ([a long surface name](#a-long-surface-name-df1552) is cut). The [marker rule](../architecture/grbl.md#output-dialect) is DF63's to amend; this doc adds lines only before the marker.
- **Text:** surfaces by their labels as the Plan list shows them ("Facing 1 floor", "Pocket 2 floor", "Step 1 floor"; the up face "the top face"), levels as a positive distance below the stock top in program units, coordinates as the program writes them (in the WCS, so with the alignment draft's free zero they follow it). Each line through `commentLine` (printable ASCII, ≤ 70 bytes).
- **First tool:** with `firstToolLoaded` (no `M0`) and the up face as reference, nothing changes. If the first tool's reference is not the up face (Q84), the first tool change pauses like any other, with the same lines.
- **Plans whose references are all the up face:** no new lines, no move to a spot: every existing golden is unchanged (Q85 for the spot move on those). Exception: a pause on the stock top after a facing ([below](#the-place-on-the-stock-top-df978), DF996).

### A long surface name (DF1552)

Run reads the depth back from `(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)`: it is where Z0 of that tool lies. Until DF1552 the line was cut at its end, so a surface name of more than about 27 characters took the depth with it, and Run counted from the stock top. Code: [`zero-line.ts`](../../src/core/post/grbl/zero-line.ts) (written and read in one place).

- **The post** cuts the surface's name, never the depth or `below the stock top`. A line that fits is written as before. The same holds for the header's `Z0 for tool 1 on …`, a tool's diameter, a workholding item's place and the holder's sizes.
- **A plan's own program** does not depend on the text: the export hands Run each tool change's level (`ProgramToolChange.level`, `programToolChanges`), also through a start at a line.
- **A file exported before** is read where the number is certain: it is still whole on the cut line, and the pause's message or the header (for the tool's first run) names the same surface in full, so what follows the name is the depth and not a part of a longer name.
- **Otherwise the file is refused** (rule `zeroLevel`, with its line: "export the program again"), for a cut and an air pass, from the start and from a line; so is a file whose `Z0 for tool` line does not belong to the next tool change. The machine host checks once more before it streams. Refused rather than run with the level unknown: besides the tool setter's re-zero and Keep this tool, every height counted from the stock top depends on it (Go to, the outline trace, quick cuts), and a new export is all it takes.
- **The dialog's (i)** then says to export the program again, not to change lines in the CAM post (DF1573).
- **No `Z0 for tool` line:** the tool is zeroed on the stock top, as ever.

## DFYOM Run

- **Tool-change dialog** (and the setup-change prompt for the first tool run): "Tool change 2: 6 mm flat end mill · Z0 on Facing 1 floor (0.50 below the stock top) at X 120 Y 45". A **"Move to touch-off spot"** button (rapid at the clearance height, then X Y; confirmed like every motion, [run.md § Safety](run.md#safety), rule 3) when the machine is not already there (the program's rapid put it there); then "Probe Z" and "Set Z zero here" as today.
- **Probe Z** (M4, `run.machine.probeZ`) is unchanged under B: the contact is Z = plate thickness on the surface. Under A it would take `surfaceZ` and write `G10 L2 P1 Z<prb.z − plateThickness − s>`.
- **Run scene:** the reference surface highlighted (its flat patch tinted) and the spot marked with a crosshair; the tool marker at WPos + `s` of the current tool run.
- **Virtual machine:** the host lays the virtual plate on the reference surface (plate top = the setup-frame stock top + `s` + plate thickness), so the e2e flows probe on a faced floor.
- **Resume** (M5): a resumed run starts at a tool change, so its tool run's reference and lines come with it.

### A floor clear of the whole plan (DF1692)

The spot on a floor is chosen clear of every cut the plan has, in later setups too, when there is such a place with the same room for the plate (`clearSpot` in `src/core/plan/z-reference.ts`); else it is the usual one. `ToolRunZRef.floor` says which operation cuts the floor and whether the spot is clear of all. A floor that is cut deeper or cut away later has no such spot. Run names a spot on a floor [only when it is](run-operations.md#a-floor-the-run-has-cut).

### The place on the stock top (DF978)

Status: implemented (hardening DF978, user TG #1123, 2026-12-20) · Code: `src/core/plan/touch-off.ts` (`touchOffPlaces`, `setupTouchOffs`), `withPlace` in `src/core/run/grbl/sender.ts`

A part faced inside a larger stock keeps the **uncut stock top** as its reference: the facing's floor is the reference only when it qualifies by the [default rule](#default-rule). The program said nothing for the stock top (until DF996), so the dialog named no place, and zeroing on the faced surface cuts the facing's depth too deep. Run now names the place for the stock top too, from the plan:

- **The spot** is one no cut reaches before or during the tool run, with room for the tool, so it is still there when the run is stopped. The usual spot is kept when it passes that test; else the default spot rule is applied to what the run leaves of the stock top (`lastingSpot`), unless only a worse place is left (no room for the plate).
- **One spot everywhere (DF1607):** that choice is made with the Z reference itself, so the program's rapid and pause, Plan and Run name the same place. Until then only Run looked at the run's own cuts: the file went to X13 Y12 on the edge the outline cuts, while the window said X17 Y16.
- **Where none lasts** (the run cuts the whole face), and for a spot chosen by hand that the run cuts: the program's spot counts until the run starts.
- **The faced surface** is the latest facing of that face with some floor left (region facings included), with its depth: "on the uncut stock top at X100 Y20 · not Facing 2 floor, 0.4 mm lower". "Uncut" is written only when the spot passed the test and there is a faced surface to mix it up with; else "on the stock top at X100 Y20".
- **Where:** the tool-change card, its (i), Probe Z's plate text, the tool setter's re-zero, "Move to touch-off spot", the spot in the run scene (a tool that comes back shows its own run's), and in the setup-change prompt the fact **Touch off Z** and Probe Z's text for the setup's first tool run. A first tool that zeroes on another surface reads "_surface_ · _spot_ · at tool change 1" there, since the program waits for it.
- **Only in the run of a new piece (DF1692;** [floors](run-operations.md#a-floor-the-run-has-cut) **apart):** in every other run, and in the windows before a start, the spot is left out: "find a spot that is still uncut" ([run-operations.md](run-operations.md#where-a-wait-names-a-spot)).
- **No claim without a plan:** an external file, a program without the plan's geometry, and a tilted setup (its Z0 is on the plane, not on the stock) name no place.
- **Operations cut in sections** (passes apart) count by the section, as the program cuts them.
- **In the program (DF996),** for other senders: a pause after a facing whose run zeroes on the stock top says `zero Z on stock top if uncut` on its `M0` line, and before the marker:

  ```text
  (Touch off Z here, X80 Y30, if uncut: set Z0 on the stock top)
  (Touch off Z: not on Facing 1 floor, 0.40 lower)
  ```

  It is the plan's state at that pause: "if uncut" needs the program's own spot (where it has moved to) uncut then, else "stock top". What an earlier run cut in the piece the program cannot know, so it does not claim the spot is uncut (DF1692). A facing that comes later, or none, adds nothing. Motion is unchanged. Words and room: [grbl.md § Pause messages](../architecture/grbl.md#pause-messages-hardening-df63).

- **DFYOM's Run** streams these lines only in the run of a new piece, for a floor the run has cut, or a file from its first line ([DF1692](run-operations.md#where-a-wait-names-a-spot)). It does not read that text. The place travels beside the program (`ProgramToolChange.place`, then `jobStart` to the machine host); a lead-in's tool wait names no spot (DF1692).

Tests: `touch-off.test.ts`, `sender.test.ts`, `recovery.test.ts`, `RunMode.run.test.tsx`.

## Checks

Findings in `plan.warning.list` (`plan.zRef`, `params.setupId`, `params.planOperationId` of the tool run's first operation), derived per call; errors block the setup's export and `run.job.start` like every error finding:

| Rule          | Severity | When                                                                                                                                              |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notYetCut`   | error    | The chosen surface is cut in this tool run, a later one, or a later setup: it does not exist when the tool starts                                 |
| `cutAway`     | error    | An operation between the surface's cut and this tool run cuts lower over the spot (a pocket in the faced top, a hole) or removes the whole patch  |
| `notFlat`     | error    | The surface is not eligible: side face, cut by a non-flat tool, fillet, tab top, wrong direction                                                  |
| `spotNotFlat` | error    | The chosen spot lies outside the flat patch eroded by the clearance radius                                                                        |
| `spotBlocked` | error    | The chosen spot is too close to a workholding item ([DF1592](#clear-of-the-workholding-df1592))                                                   |
| `noFreeSpot`  | warning  | The workholding leaves no place on the surface: no spot is named                                                                                  |
| `missing`     | error    | The chosen surface is gone (its operation removed by a rebuild)                                                                                   |
| `notLevel`    | error    | The chosen surface or spot does not lie level in the setup: it belongs to another plane or face ([DF1562](#a-tilted-setup-df1562))                |
| `onPlane`     | info     | A later tool of a tilted setup has no level surface: Z0 is on the plane                                                                           |
| `none`        | error    | No eligible surface for the default rule (rule 4)                                                                                                 |
| `chosen`      | warning  | The default rule fell to rule 3 (an unusual floor)                                                                                                |
| `cutOff`      | warning  | The default spot of a tool run after a cut-off whose kept side no one-sided chamfer names: it may be on the loose offcut (DF151)                  |
| `small`       | info     | The flat patch fits the tool but not `probe.plateSize`: touch off by hand (paper or feeler), or choose another surface                            |
| `inert`       | info     | A stored reference sits on an operation that no longer starts a tool run (after a reorder or tool change); it is ignored, `fix` removes it        |
| `bridged`     | info     | The spot's touch plate lies across cuts smaller than half of it ([DF670](#bridged-touch-off-df670)): check it lies flat                           |
| `manual`      | warning  | A surface or spot the user confirmed although the rules reject it (`params.over` 1: the spot lies over a cut) ([DF670](#bridged-touch-off-df670)) |

"Cut away before the tool that uses it" is `cutAway`; a surface cut away **after** its tool run is fine (the tool has touched off already).

`none` on an operation that has no tool (`plan.check` `noTool` or `plan.toolUnresolved`) is left out of the list (hardening DF543, UX audit 3 H3): with no tool there is nothing to touch off, and with the cuts before it toolless too no surface exists, so it only repeated the missing tool (a plan made before Add starter tools showed it on the tray's bottom pocket, on a facing's floor). `dropShadowedNoTool` in `tool-resolution.ts`.

## Agent API (compact)

No new tool (the `tools/list` size budget, [llm-api.md](../architecture/llm-api.md#exposure-commands-and-queries-as-mcp-tools)); one argument on an existing command and one summary field:

- **Store:** the reference belongs to the tool run's first operation (a run that a pass's own tool starts: [DF1131](#a-run-that-starts-with-a-passs-own-tool-df1131)): `plan.operation.update { zRef?: { surface?: string, at?: [x, y] } | null }` (`surface` absent = the default surface with a chosen spot; `null` = back to the default). Allowed where `plan.operation.update` is; validated as `model.invariant` for an unknown surface id (**hardening DF195:** the refusal names the surfaces the run can touch off on; a floor named by the plan operation that cuts it, `planOp-13.floor`, is taken and stored as its design operation's floor, `facing1.floor`, which tile copies and rebuilds keep). The plan operation record gains `zRef?` (optional: no `schemaVersion` change). A reorder carries it with the operation; if the operation no longer starts a tool run the finding `inert` says so (Q83).
- **Read:** `plan.get`'s summary gains per setup `toolRuns: [{ tool, operations, zRef: { surface, label, level, at, chosen } }]` (`tool` = its number and name; `level` = `s` in project units; `chosen` false for a default; **hardening DF195:** `candidates`, the ids of every eligible surface of the run, a region facing's floor included, which is never the default but may be chosen). The same list feeds DF66's inspector; `detail: "full"` adds each run's flat patch area.
- **Fix suggestions:** the `zRef.*` findings carry a `fix` with the default surface and spot, and `params.candidates` (up to five eligible surfaces with their spots) so an agent can choose without another query.
- **Run:** nothing new for agents: `run.job.continue` at the tool change as today; on the virtual machine `run.machine.probeZ` or `run.workZero.set { axes: ['z'] }` at the spot.

## UI

- **Plan, setup inspector:** DF66's tool-change list (tool, operations, in order) gains a **"Z from"** column: the surface label and level ("Facing 1 floor · −0.50"); a default reads in the secondary text colour, a chosen one in the primary. Clicking it opens a picker of the eligible surfaces (label, level, patch size) with "Default" on top; a findings icon on the row as in the operation list.
- **Viewport:** selecting a row (or hovering the picker's entries) highlights the surface's flat patch and the spot crosshair on the part; the spot can be dragged within the patch (snaps to 1 mm), which stores `at`. A surface not eligible is never offered; picking a surface in the viewport while the picker is open chooses it when eligible.
- **Operation inspector:** an operation that starts a tool run shows the same "Z from" field in its tool group.
- **A choice that cannot be used** is named with its reason, "Top face · not level" (or not flat, not cut yet, cut away; DF1573); its finding says more. "No flat surface" is only a run with nothing to choose.
- **When it counts (DF1215):** a choice changes the exported program only, never a toolpath, so no Apply appears. The field says so once a surface or spot is chosen ("Used at export"), the menu over its surfaces, and the field's (i) in full. Before, the user took the missing Apply for a change that did not count and set it back.

## Implementation notes (DF69)

Where the implementation settles or differs from the proposal above:

- **Machine field:** `probe.plateSize` is the flat optional length `probePlateSize` on the machine (Library, Z height group, "Touch plate size"), like the other machine fields.
- **Flat surfaces:** the up face and the floors of facings, pockets and blind profiles of the setup's direction, cut with a **flat end mill** (facing and surfacing bits are flat end mills in the library). Through profiles have no floor. Cuts from the opposite direction lower a patch only where they reach through to this face (holes, openings, deep pockets); cuts from the sides take the strip of the face they cross ([below](#cuts-from-the-sides-df952)).
- **Spot:** the best point of a grid in the WCS (1 mm, 1.27 mm = 0.05 in on inch machines) by its distance to the patch boundary; ties go to the one nearest the middle of the patch, then nearest the work zero. The clearance radius is max(tool radius, plate size / 2) + 1 mm; a patch that fits only tool radius + 1 mm gives the spot with `small`.
- **In Plan's 3D view** the surface is filled for a selected setup, a hovered "Z from" or tool change, and while the spot is dragged; a selected operation shows its run's spot only, because its own surfaces are marked (DF1124, [ui.md](../conventions/ui.md#plan-mode-task-37)).
- **Findings:** `plan.zRef` findings are listed by `plan.warning.list` and block the setup's export (`plan.check`, so `run.job.start` too). They do not block toolpath generation, and a stored `zRef` never makes a toolpath stale (it is out of the input hash). Their `params` carry `setupId`, `surface`, `fixSurface`, `fixAt` ("x,y") and `candidates` ("id x,y; …", up to five), as strings because finding params are flat.
- **Data source:** `plan.warning.list` returns `zRefs`: per tool run its first operation, tool number, reference (surface, label, level, spot, patch area, `small`, `top`, `chosen`, rule) and the eligible candidates. `plan_get`'s summary and the inspector read it from there; `toolRuns[].zRef` has `{ surface, label, level, at, chosen }` in project units, `null` when the run has no reference.
- **Header:** `(Z0 on the top face for tool 1, later tools: see each tool change)` (a comma: `commentLine` drops `;`); when tool 1 itself uses another surface, `(Z0 for tool 1 on <label>: see the first tool change)`. The tool lines: `(Tool 2: Flat 6, dia 6 mm, Z0 on Facing 1 floor)`.
- **Tool change, after DF63:** the rapid to the spot comes after `M5` and the clearance retract and **also when every reference is the up face** (Q85: the goldens gain this one line per tool change, nothing else). The two comment lines come only for a surface other than the up face. DF63's pause line ends `, then zero Z on <label>` when that fits in 70 bytes, else `, then zero Z` as before; the comment lines above carry the depth and the spot.
- **DFYOM Run:** the sender reads the two comment lines before the marker; the tool-change dialog shows the surface, level and spot. The tool change (`run.status.get` `job.toolChange`) carries them as text (`surface`, `spot`) and as numbers: `level` (mm, setup frame, < 0) and `at` (the spot in work coordinates, mm), read from the same lines (program units from the last `G20`/`G21`); in a plan's own program the level comes from the export ([below](#a-long-surface-name-df1552)).
- **Zero level (Z3):** the machine host keeps `zeroLevel`, the level of the surface G54 Z was last set on: a tool change's `level` becomes the run's level, and a Z zero or Probe Z during a run records it; a Z zero set outside a run is on the stock top (0), as is a prepared one; over a new connection see [below](#the-zero-level-over-connections-df1558). `run.status.get` reports it when not 0. A run that ends leaves it as it was: G54 Z is still on that surface (a next run that would start at once on that zero is [refused](#the-zero-level-over-connections-df1558)).
- **Run scene:** the tool marker, the playback and the travel box are drawn at WPos + `zeroLevel` (the setup frame). At a tool-change wait onto a surface other than the top, the scene shows that run's flat patch and spot (from `plan.warning.list` `zRefs`, the setup's run with that tool number, not draggable). During streaming no surface is shown.
- **Move to touch-off spot:** in the tool-change dialog when the run's spot is known and the machine is more than 0.01 mm off it in X or Y (the program's rapid put it there; the operator jogged away to change the tool). Confirmed ("Move to the touch-off spot?", rule 3), then two `run.machine.jog { to }` in machine coordinates: Z up to the setup's clearance height above the stock top of the current zero (G54 Z − `zeroLevel` + clearance, capped at the machine top: −pull-off while homed, hardening DF214, [run-goto.md](run-goto.md#the-move-safe-order); it was MPos 0, the Z switch itself), only if lower, at the Z jog feed; then X Y at that height at the XY jog feed. Z never moves down. A longer new tool sits lower than the old one at the same height: the confirmation says so. No new command or tool (jogs; the `tools/list` budget is unchanged).
- **Probe Z on the surface:** unchanged in the host (contact = plate thickness, B); the confirmation names the surface ("Put the touch plate on Facing 1 floor under the bit…").
- **Virtual plate:** before a probe on the virtual machine the plate top is G54 Z − `zeroLevel` + the run's level + plate thickness (the stock top of the current zero, down to the run's surface), else 10 mm below the tool as before.
- **Resume (M5) inside a tool run:** the resumed program's tool change carries the run's reference even when the resume starts at a later operation of the run (`toMachiningProgram` keeps the run's `zRef` from its first operation). A start at a line: the lead-in repeats the run's lines ([run-recovery.md](run-recovery.md#the-lead-in), hardening DF718).
- **Viewport outline:** `plan.warning.list` `zRefs[].outline` carries, for the run's reference, the flat patch and the area the spot may lie in (the patch eroded by the clearance radius) as polygons in the setup WCS (arcs as chords within 0.05 mm, mm to 0.001), the clearance radius, the spot grid and the workholding in the way of a spot ([DF1598](#clear-of-the-workholding-df1592)); `null` without a reference. It is for the viewport only: agents' results leave it out (`plan_warning_list` `detail: "full"` and `plan_get` keep the compact shape above).
- **Which run the viewport shows:** the run whose tool-change row is hovered or focused, or whose "Z from" is hovered; else the selected plan operation's run; else, with a setup selected, the setup's first run; nothing with no selection. One run at a time, so the spot to drag is never ambiguous.
- **Spot drag:** the spot moves on the surface's plane under the pointer, snapped to the spot grid (1 mm, 1.27 mm on inch machines) and kept in the eroded patch (the nearest allowed grid point when the pointer leaves it); releasing commits one `plan.operation.update { zRef: { surface?, at } }` (the chosen surface kept, the default surface's spot alone otherwise), one undo step; `Escape` cancels; read-only plans do not drag. The keyboard way is the operation inspector's X and Y.
- **Operation inspector:** the first operation of a tool run shows "Z from" (the same menu as the tool-change row) and the touch-off spot's X and Y in its Tool group; entering one commits `{ zRef: { surface?, at } }` with the other kept, and a moved spot offers "Use default spot". Choosing a surface in the menu resets its spot to that surface's default. Other operations of the run show nothing (their run's reference is set on its first operation).

## The zero level over connections (DF1558)

Status: implemented (hardening DF1558, DF1571, 2026-12-27) · Code: [`zero-level.ts`](../../src/core/run/zero-level.ts) (pure), its store [`persistence/zero-level.ts`](../../src/main/persistence/zero-level.ts), `followZero`/`sendZeroLevel` in [`client.ts`](../../src/core/run/host/client.ts), `setLevel`/`levelStatus` in [`host.ts`](../../src/core/run/host/host.ts)

A run may end with Z0 on a floor. GRBL keeps that G54 Z over a new connection and a restart of the app, but not which surface it is on. Taking it for the stock top put everything counted from there too low by the floor's depth: with a floor 3 mm down, Go to, Trace outline, Check alignment, the alignment points, the scratch outline and the virtual stock (X/Y zero, laser aim) stood 2 mm over the stock instead of 5, and a tool setter reference measured then made the next re-zero 3 mm too deep.

- **Kept with its G54 Z and its machine:** the app keeps `{ machine, workZeroZ, level, surface, at }` in `<appData>/zero-level.json` (a virtual machine's in memory only), also for a zero on the stock top (level 0). It is not part of a project or library. An older app ignores the file. The first version that has it (DF1558) knows only levels below 0, so zeros on the stock top stand in a list of their own (`onTop`) that it skips; it reads the rest, and its own file is read as before.
- **Taken again only while G54 Z is still that one** (within 0.001 mm) on the same machine (library entry or port), right after the connect.
- **Every copy of the app counts (DF1571):** DFYOM and [DFYSM](../conventions/packaging.md#a-second-copy-of-the-app) each keep their own file and read the others' at every connection to a real machine (`otherCopies`; a data folder of its own reads none). The newest record of the machine counts. A new record's time is always after every record of that machine seen at the connection, so a clock set back cannot make an old one the newest. An older version, which writes no file, is not noticed.
- **Otherwise the level is not known** (`run.status.get` `zeroLevelUnknown`): the newest record is of a lower surface and G54 Z is another one now, so something else set it, on a surface nobody told. The record stays, so the next connection does not take the stock top either. After a zero on the stock top, one set by something else is taken for the stock top too, unless an older record of a lower surface has just this G54 Z.
- **Lost records are not "none" (DF1571):** a damaged or unreadable file (this copy's or another's) makes every machine without a record in it not known, unless the newest readable record has the live G54 Z. The app writes `lost` into its new file, so each such machine asks for one Z zero. A record that cannot be saved empties the file, with the same effect. No file at all is a first use.
- **Until Z zero is set again**, what counts from the stock top is refused or waits with **Set Z zero** (`run.state`, rule `zeroLevelUnknown`): Trace outline, Check alignment, the alignment points, quick cuts, the scratch outline, Frame and Focus check of the laser part, and measuring or restoring a tool setter reference. Go to, the move to the touch-off spot and Resume's way lift to the machine top. The workholding is outlined, not checked.
- **Set outside DFYOM in the same connection** (a pendant, another sender) after such a run: noticed in the next status report or `$#`, then the same.
- **The console:** `G10 L20` sets Z0 at the tool, as Set Z zero does: on the stock top. `G10 L2` types a number, which says nothing of the surface: not known.
- **A start that does not wait for its first tool** (the tool is still in the spindle, or a file's first tool) cuts with the zero as it is. It is refused while that zero is on a lower surface than the first tool needs, or not known: every cut would be deeper by the difference (rules `zeroLevelOther`, `zeroLevelUnknown`; `zeroRightFor`). The refusal names both surfaces, in the dialog "The run did not start". It holds for the same program again, an operation with the tool kept, and an air pass. A start at a line and a resume wait at the tool, where Z is to be set. A zero on the stock top, on the surface the first tool needs or on a higher one starts as before, and so does a program that is not DFYOM's (no tool-change marker says anything of its zero).
- **A quick cut** needs Z0 on the stock top: from a floor it would cut too deep and cross the stock below its top. Refused the same way. The scratch outline gives the stock top itself (`top`) and runs from any known zero. To cut from a faced floor, set Z zero on it again.
- **At a tool change** Continue puts the level on the tool's surface when Z was set there, also from a pendant, or was said to be right; [a zero on a lower surface](run.md#the-z-zero-after-a-tool-change-uxr4) needs more than that word (DF1570).
- **A machine no copy has a record of** keeps Z0 = the stock top.

### Before Start is pressed (DF1572)

Status: implemented (hardening DF1572, 2026-12-27) · Code: `startZeroOther` in [`zero-level.ts`](../../src/core/run/zero-level.ts), [`StartZero.tsx`](../../src/renderer/src/modes/run/StartZero.tsx), [`not-started.ts`](../../src/core/run/not-started.ts)

The refusal came only after Start was pressed, and the inspector then read "started" and "Run failed" although nothing had moved.

- **One rule:** `run.job.check` returns `zeroNeeded`, the surface that `startZero` gives for exactly the program the start would stream (whole, from an operation, at a line, a file, an air pass). "Start run?" compares it with the live status by the host's own `zeroRightFor`, so the screen and the refusal cannot disagree. The host still checks at the start. A program that waits at its first tool returns none.
- **Lower or not known:** the [first section](run.md#why-start-waits-alpha-uxr8) names the surface Z0 is on and the one the first tool needs, and Start is off. **Set Z zero…** closes the dialog and goes to the Position panel's Z zero button; it sets nothing itself. The setup change has those buttons in the dialog, so there it is the reason beside Start.
- **Higher:** the same two surfaces as a warning; Start stays free, as at the host. The cuts would end too high, unless Z0 was touched off there by hand, which counts as the stock top.
- **Refused before anything moved:** an error from before the first line reached the machine carries `notStarted` in its context. Run then says "Run did not start" and "Nothing moved.", shows no progress and asks nothing about lost power. After an error where that is not certain (a lost connection during the start) it stays "Run failed".

Tests: `src/core/run/commands.zero-level.test.ts` (what the check returns is refused, and only that), `StartZero.test.tsx`.

Tests of the level: `src/core/run/commands.zero-level.test.ts` (emulator: reconnect, restart, pendant, console, start), `src/main/persistence/zero-level.test.ts`, `src/renderer/src/modes/run/zero-level-gates.test.ts`.

## Cuts from the sides (DF952)

An outline cut from the top whose slot runs off the stock takes the stock's side there: a later Front setup finds no raw front face where the slot passed. The flat patches therefore count the cuts of **every** direction, in machining order:

- **What a cut from a side takes:** seen from the cut's own face a surface is a line. Where the cut's region covers the 0.02 mm of material just under that line, it takes the surface from the cut's face down to its floor (a through cut: the whole height). The strip is a rectangle; the rest of the surface stays, and the touch-off spot and the drawn patch follow it. Cut floors lose what crosses them in the same way.
- **Not counted:** a cut from a side whose region is not known leaves the surfaces it crosses as they are, so no spot is refused on a guess. A cut on a user plane is counted ([DF1562](#a-tilted-setup-df1562)).
- **Nothing left:** the run has the error `none`; when earlier setups took the whole up face and no floor is left, the message names the operations and says to machine this setup before them.
- **Loose offcuts are not known:** a spot may still lie on the waste beside an outline that an earlier setup cut free. `plan.cutoutBeforeSetup` warns about that order.
- **The setup's X/Y zero** reads the same state of the stock's sides: [`zeroCutAway`](alignment.md#validity-already-cut-and-reachable).

Code: `FlatPatches.crossed` and `stockFace` in [`flat-patch.ts`](../../src/core/geometry/flat-patch.ts), [`zero-cut-away.ts`](../../src/core/plan/zero-cut-away.ts). Tests: `src/core/plan/zero-cut-away.test.ts`, `src/core/geometry/flat-patch.test.ts`.

## Grooves (DF1620)

Status: implemented (2026-12-28) · Code: `grooveBand` in [`groove-band.ts`](../../src/core/geometry/groove-band.ts), `FlatSurface.spoiled` and `FlatPatches.spoil` in [`flat-patch.ts`](../../src/core/geometry/flat-patch.ts), [`spoiled.ts`](../../src/core/plan/spoiled.ts)

Until then a Line left the flat patches as they were, so the next tool could be zeroed in an engraved groove or in the slot of a cut-off, and cut too deep by the groove's depth. Now **every cut made before the run is off the patch a spot is looked for on**.

**Two patches per surface.** An engraved face still stands: it is only no place for a spot where a groove is. So a surface has the `patch` (for spots) and, where the two differ, `spoiled.whole`, the surface without the cuts that only spoil it:

| Read                 | By                                                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `patch`              | the spots, a chosen or dragged spot (`spotNotFlat` in a groove, as anywhere off the patch), the drawn outline, a tilted setup's height left                             |
| `whole` (`standing`) | whether a surface is there at all, [a zero cut away](alignment.md#validity-already-cut-and-reachable), the raw top's findings, a facing's floor for the touch-off place |

A face engraved all over is therefore never "cut away": without room for a spot the run has the error `none`, and the surface can be picked and confirmed ([DF670](#bridged-touch-off-df670)).

**A groove's band** is as wide as the plan's tool is at the surface's height: a V-bit, a ball or a tapered ball by the depth, a flat its diameter; on a floor below the line's face it is narrower, and nothing below the groove's bottom. A through Line takes both faces.

- Up to 16 lines and 400 elements of an even depth: the exact bands, united by the 2D library.
- More lines, or a depth that changes along them (patterns, texts): the bands are **stamped on square cells** (0.4 mm, coarser on large work: at most 250,000 cells). Every cell a groove touches counts as cut, and so does a gap too narrow for the free disc a spot needs (1 mm round it). Uniting hundreds of crossing bands in the library takes up to 3 s; stamping takes some ms.
- Bands are kept by their content (`keptByContent`): an edit elsewhere does not draw them again.

**The plate lies across narrow grooves** as it does across holes: when every groove on the surface is at most half the plate wide, the [bridged spot](#bridged-touch-off-df670) is looked for on `whole`; the spot itself stays 1 mm clear of every groove, and half of the plate rests on material. Where neither the plate nor the tool has a place clear of the grooves, a **flat end mill** may lie across them in the same way (grooves at most half its diameter): touched off by hand, info `small`. So a witness mark in the only corner left does not stop an export.

**What each cut takes from the spots:**

| Cut                                                                      | Off the patch                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Facing, pocket, hole, profile slot, opening, chamfer                     | its region at the face; a profile's whole slot, tabs included (they are lower than the face); corner reliefs with the pocket |
| Line, text, engraved pattern, cut-off, layer joint                       | the grooves' bands                                                                                                           |
| [Sloped floor](sloped-floor.md)                                          | of each surface the part of the region where the slope is below it, down to its deepest point                                |
| Witness mark, registration hole ([aids](alignment.md))                   | the mark as wide as it is at the face; the hole through both faces                                                           |
| Decorative pass deeper than 0.05 mm                                      | the whole floor it works on: it has no flat place left                                                                       |
| Adaptive roughing of an outside profile                                  | the slot as wide as it may [reach into the offcut](../plans/proposal-adaptive-clearing.md#ac7b-implementation-notes)         |
| Operation cut already, though the plan has it later                      | all it cuts, from the plan's start                                                                                           |
| Mark, laser mark or laser line, brushed or perlage surface finish, brush | nothing: the surface stays at its height to 0.05 mm                                                                          |

Tests: `src/core/plan/touch-off-stock.test.ts` replays the toolpaths of parts with each of these cuts and compares the stock under the tool, at the spot and at every place it may be dragged to, with the level the program assumes; `src/core/geometry/groove-band.test.ts`.

## Bridged touch-off (DF670)

Hardening [DF670](../plans/archive/log-2026-12.md#df670) (user, 2026-12-12): "improve Z-touch off to be able to pick a surface even if it already has some already-cut features on it for the Z-probe (it's bigger than M5/M6 holes, it won't fall through them). At least as a semi-manual solution when there's no touch-off surfaces error." A face drilled all over (a bed or fixture plate's M5/M6 holes on a tight grid) left no spot clear of every hole with room for the tool, so a later tool run had no surface (`none`) and the error had no way out: the "Z from" menu offered no surface.

**Automatic: the plate bridges small holes.** A touch plate lies across a hole much smaller than itself, flat on the material around it. Per surface, when the patch has no spot for the plate (the clearance radius of [§ Touch-off spot](#touch-off-spot)), before falling back to the tool's room (`small`):

1. **Bridged patch:** the patch with every hole of a piece filled (a cut lower inside it: a hole, a counterbore, a small pocket) whose box is at most **half the plate** across, with any island inside it. Cuts that reach the patch's edge (notches) and larger cuts (pockets, openings) stay.
2. **Spot area:** the bridged patch eroded by half the plate + 1 mm (the whole plate lies on it), cut to the real patch eroded by 1 mm (the spot itself, where the plate's middle goes, is on material, clear of every cut by the margin). The spot is that area's farthest grid point from its boundary, as always, so it sits as far from the holes as it can.
3. **Contact:** at least **half of the plate's round footprint** (Ø the plate size) at the spot rests on material (`BRIDGE_SOLID`), else the surface does not qualify this way.
4. **Plate size:** the machine's `probePlateSize`; unset, **25 mm** (`BRIDGE_PLATE_DEFAULT`: a small plate, so cuts up to 12.5 mm are bridged, M5/M6 clearance holes and their counterbores). Only for a plate (`probe.kind` `zPlate` or `xyzPlate`, or no probe settings): the bit (`tool`) or a 3D probe touches the surface itself and could fall into a hole, so nothing is bridged for them.

Such a surface is a candidate like any other (`bridged: true` in `candidates` and the reference), the default rule runs unchanged over the candidates, and the reference carries the info `bridged` ("Tool 2 touches off on the top face with the touch plate across cuts: check it lies flat on the material around them"). A surface with a spot for the plate clear of every cut never changes (plans that touched off there keep their surfaces, spots and gCode); one that had room for the tool only (`small`, touch off by hand) now takes a bridged spot for the plate when it has one. The "Z from" menu says "touch plate across cuts" on such an entry; the viewport draws the bridged spot area, so a drag stays where the plate lies flat.

**Semi-manual: pick and confirm.** When no surface qualifies anyway (a probe that bridges nothing, holes too dense or too large), the user picks one:

- **Stored:** `zRef { surface?, at?, manual: true }` on the tool run's first operation ("confirmed"). The surface must exist for the run (an upward surface with any flat patch left: the up face, a cut floor); then the rules' refusals (`cutAway`, `spotNotFlat`, `none`) become one **warning** `manual`, worded for where the spot is: over a cut ("…touches off at X49.5 Y31.5 over a cut in the top face, as you chose: the touch plate must lie across the cut, flat on the material around it", `params.over` 1) or on material next to cuts. A spot DFYOM accepts anyway (a candidate's spot area) needs no warning. Without `at` the spot is the candidate's, else the point of the patch farthest from its cuts. A surface that does not exist (not cut yet, cut away entirely, not flat, missing) keeps its error: there is nothing to put the plate on. Agents see it as `manual: true` in `plan_get`'s `toolRuns[].zRef` and confirm with `plan_operation_update { zRef: { surface, at, manual: true } }`.
- **Kept and withdrawn:** an update that names the same surface (or none, as before) keeps the confirmation, so moving the spot (drag, X and Y) does not drop it; `manual: false`, `null` or another surface withdraws it.
- **Pickable surfaces:** `plan.warning.list` `zRefs[].pickable` lists, for a run with a Z reference **error** or a confirmed choice only, every upward surface of the run that exists: label, level, a suggested spot, area, `eligible` (a candidate already) and its flat patch as polygons (setup WCS; for the dialog's live check, left out of agents' results). Empty otherwise, so the list costs nothing on a plan without the error.
- **UI:** the error on "Z from" (inspector) has the fix **Pick surface**, and the "Z from" menu (inspector and tool-change row) has **Pick surface…** while the run has pickable surfaces. The dialog "Touch-off surface" ((i): what it does): **Surface** (the pickable surfaces, "Flat patch 1 200 mm², cut features" for one the rules reject), **Touch-off X** and **Y** (the suggested spot), **Over a cut** at once beside X when the spot is off the flat patch (its (i): the plate must lie across it), then **Touch off here** (one `plan.operation.update`, one undo step) or Cancel. Afterwards the viewport draws the surface with its holes and lets the spot be dragged anywhere on its outline, holes included.
- **Run:** a run refused for the `none` error lists it with "Show in Plan" ([run.md](run.md), DF550), which selects the run's operation, where the fix is. With a confirmed reference the export and the tool-change dialog are as for any chosen reference; the warning stays in the plan's findings.

Code: `bridgedPatch`, `solidShare`, `spotInArea`, `filledPatch` (`src/core/geometry/flat-patch.ts`); `bridgedSpot`, `suggestedSpot`, the `manual` branch and `pickable` in `src/core/plan/z-reference.ts`; `zRef.manual` in `plan.dto.ts` and `plan.operation.update`; `ZRefPickDialog.tsx`, `ZRefButton` (`ToolChanges.tsx`), `ZRefFields.tsx`. Tests: `flat-patch.test.ts` (Ø6 holes on a 9 mm grid filled for a 25 mm plate, a 40 × 20 pocket kept, the solid share), `z-reference-bridged.test.ts` (the drilled plate's top stays the reference with the spot clear of every hole, a bit probe bridges nothing (`none` and its pickable top), a pocket wider than half the plate is not bridged, a confirmed choice turns `none` into `manual`, over a cut `over: 1`, a moved spot keeps it, `manual: false` withdraws it, the export at the spot), `ZRefPick.test.tsx` (the fix and the menu entry open the dialog, Over a cut, the one update, the warning after it; axe).

## A run that starts with a pass's own tool (DF1131)

Status: implemented (hardening DF1131, user TG #1159, 2026-12-22, at the machine). One operation can start two tool runs: its clearing with the 1/4" end mill and its slope finish with the V-bit. The reference was stored on the operation only, so the V-bit's run offered its surfaces and refused each choice, and always touched off on the uneven raw top.

- **Which runs:** every run whose first step is a pass with a tool of its own: a roughing (`<op>_rough`), a slope finish or another decorative pass (`<op>_slope`, `<op>_texture`, …), a skin pass (`<op>_skin`). A laser pass has no Z reference.
- **Stored** on the pass's target for that operation (`passes[].targets[].zRef`), the same record as an operation's; the operation's own `zRef` is only for the run its cutting passes start. Neither changes the other. Plans saved before keep their choices as they are (an optional field, no migration).
- **Set** with the run's own id, as `toolRuns[].operations` and `zRefs` list it: `plan.operation.update { planOperationId: '<op>_slope', zRef }`, alone; the pass's tool, feeds and stickout are edited on the operation (`passes`). A finding about such a run names the operation and the field `passes.slope.zRef`; its choice still goes to `<op>_slope`.
- **Used** through the plan as it is machined (`machiningDTO` gives the choice to the pass's operation), so the default rule, the findings, the export's shift, the pause text, Run and the cut keys treat it as any run's.
- **When the plan changes:** the choice goes with its target. A pass regrouped, or joined into another's, so that it no longer starts a run: ignored, with the info `inert`; separated again, it applies again. A pass removed takes its choice along; one switched off keeps it. A rebuild keeps it and reads the level from the new design; a surface that is gone is the error `missing`, which stops the export. A moved work zero moves the spot with it, as for an operation.
- **A roughing's floor** (`pocket1_roughing.floor`), offered to the run after it, can be chosen too: the surface ids are checked against the plan as machined.
- **UI:** "Z from" is a menu on such a row of the setup's tool list, the spot is dragged in the viewport, and "Z from" with the spot's X and Y stands beside the pass's tool in the operation's inspector (`PassZRef.tsx`).

Code: `ownPassTarget` (`src/core/plan/passes/roughing.ts`), `updatePassZRef` and `editedZRef` (`src/core/plan/commands.ts`), `zRefHolders` (`plan.dto.ts`). Tests: `z-reference-own-pass.test.ts` (each run's own choice; locked once cut; the program's Z from a floor and from the stock top against the toolpath's depth; regrouped, joined, removed, rebuilt), `ToolChanges.test.tsx`, `ZRef.test.tsx`.

## An uneven stock (DF1132)

Status: implemented (hardening DF1132, user TG #1159, 2026-12-22) · Field: [library.md § Flatness](../architecture/library.md#flatness-df1132)

The user: "let's add a checkbox or dropdown to the stock to indicate that it's flat to X (with some options) and prefer NOT to use the stock for zeroing Z when it's noticeably uneven, like mine." Their part was faced inside a larger stock, so uncut top was left and rule 1 kept it. Each tool then took Z0 at another height of a warped plate; they probed the faced surface instead and typed the difference in.

**Which stock:** `flatness` `0.2`, `0.5` or `uneven` counts as **uneven**. `0.05`, `0.1` and a stock whose flatness is not known keep the [default rule](#default-rule) as it is: same surfaces, same gCode.

**The rule on an uneven stock,** for a tool run of a setup on the stock's top or bottom face, before rule 1:

- **The latest facing's floor** of that face, cut before the run (whole-face facings first, then region facings; never a sloped one), with a spot. In a program the facing's floor and the raw spot of the first tool are then tied by one cut, so later tools share one surface.
- **The plate must lie on it:** a floor with room for the tool but not the plate (`small`) does not replace a raw top that has room for the plate.
- **No facing before the run** (the setup's first tool, the other side of a flipped stock, a tile's first tool): rules 1–4 as always. Faces count by their own direction, so the faced side is a reference in its setup and the raw one is not improved by it.
- **Other floors** (pockets, steps) stay a choice: they are often narrow or deep, and rule 3 warns about them for that reason.
- **Not for** side setups (the field says nothing about the edges) or tilted ones (their Z0 is on the plane).

**A choice made by hand stays:** a chosen surface, the raw top included, and a confirmed one. A spot moved without a surface belongs to the surface it lies on: a spot on the raw top keeps the raw top.

**What the raw top may be off** is said where Z zero is taken on it and the stock is uneven: "uneven up to 0.5 mm", "uneven over 0.5 mm" for `uneven`. It stands in Run's pre-flight (a **Touch off Z** row, only on an uneven stock, for the setup's first tool), the setup-change prompt's row, the tool-change card and the text beside its Probe Z, and as a note at Plan's touch-off spot in the operation inspector. What it means for the first cut is behind the (i). `TouchOffPlace.raw` carries it (`off` in mm, `over`).

**The checks follow the surface:** the reach of the touch-off spot, the pause's place and the Z shift read the run's reference, whichever rule found it. The faced floor is lower than the raw top, so a long tool needs no more room above it; the Z headroom estimate still counts from the stock top.

**A hole, an engraving or a laser line on the raw top** keeps its planned Z; Plan says how far off it may come out ([findings](#findings-on-a-raw-uneven-top-df1235-df1236)). The exported pause text does not name the unevenness.

Code: `rawOff` (`src/core/library/stock.ts`), `unevenFace` and the `faced` default in `src/core/plan/z-reference.ts`, `raw` in `src/core/plan/touch-off.ts`, `TouchOffFact.tsx`, `topPlaceText` in `messages/run.ts`. Tests: `z-reference-flatness.test.ts`, `ZRef.test.tsx`, `RunMode.run.test.tsx`, `StockMemory.test.tsx`.

### Findings on a raw uneven top (DF1235, DF1236)

Status: implemented (2026-12-23)

Z0 is set at one spot of the raw top. Elsewhere the top may stand higher or lower, by at most the stock's flatness. Plan says where that matters, with the code `plan.rawTop`, a warning (the laser's is a note). It changes no height and no depth by itself.

| Rule            | Where                                                                                           | When                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `heightLow`     | the setup                                                                                       | its retract height, or its clearance height, is less than the flatness + 1 mm |
| `facingShallow` | a facing                                                                                        | its depth is less than the flatness (`uneven`: 0.5 mm or less)                |
| `firstPassDeep` | a facing, pocket, profile or Line that starts on the raw top (DF1332); one per setup            | its first pass + the flatness is more than the stepdown + 10 % + 0.2 mm       |
| `grooveUneven`  | an engraved Line on the raw top cut with a V-bit, ball or tapered tool (DF1237); one per setup  | always: its width changes with the depth                                      |
| `holeUneven`    | a blind hole (its depth) or a spot (its width) drilled into the raw top (DF1237); one per setup | always                                                                        |
| `laserUneven`   | a laser pass on the raw top (DF1237); a note; one per setup                                     | always                                                                        |

**When there is a finding.** What the setup says is the truth, so all of these must hold:

- the stock says it is [uneven](#an-uneven-stock-df1132) (`0.2`, `0.5` or `uneven`). Not known and flatter stocks give none;
- the setup is on the stock's top or bottom face, not on a side and not tilted;
- an operation of the setup's program cuts into the raw face itself (a Line that starts on it included). What an earlier setup, an earlier operation or a run already cut there is not raw. So a facing that is cut already ends the finding.

`uneven` means more than 0.5 mm, how much is not known: it counts as 0.5 mm and the text says "more than".

**Travel height (`heightLow`).** The 1 mm is the travel check's own margin (`TRAVEL_MARGIN`, [safe-links.md § Material check](safe-links.md#material-check-df224)): on an uneven stock that check counts the raw top [the flatness higher](safe-links.md#an-uneven-raw-top-df1331), raises the moves it can below the clearance height and refuses the rest. This warning stays: heights that fit need no raised moves. The default heights (10 mm and 2 mm) are enough for every flatness. The finding names the height, the flatness and the height needed. **Raise to 1.5 mm** sets the retract height, rounded up to 0.1 mm or 0.01 in, and the clearance height one step above it where it would not stay higher: one `plan.setup.update`, one undo step. A tile's copies have the first tile's heights, so only that one says it.

**Raw spots (`facingShallow`).** The top may be lower than the touch-off spot by the flatness, and a facing less deep does not reach it there. It is said for a floor that is still there when the setup ends: a deeper facing over it takes the raw spots too. A sloped facing gives none: it may run out on purpose.

**First pass (`firstPassDeep`) has its own words,** because it is another fault with another cure. Too shallow a facing leaves a bad face and needs more depth. Too deep a first pass overloads the tool and needs a smaller stepdown, also in a facing that is deep enough in all. The first pass counted is the program's (its levels, less the floor pass's allowance). The allowance of 10 % + 0.2 mm is the one the export's depth check uses ([run-operations.md](run-operations.md#starting-past-an-unfinished-operation-hardening-df691), `depthAllowed`), so a stock flat to 0.2 mm never gives it. A stepdown entered below the automatic or the preset's one is compared with that one: it leaves room.

**Every cut that starts on the raw top** (DF1332): a pocket, a profile or a groove meets the higher metal as a facing does. A setup has **one** such finding, not one per operation: it stands on the operation that is over by most and counts the others ("The same goes for 2 more operations of this setup"). With that one's stepdown made smaller it moves to the next. Not judged: a chamfer (its load is the edge's), a drill or a bore (its size is, below), a sloped floor, and a cut that starts on a floor and reaches under raw top beside it.

Both name their numbers and have no fix: the depth belongs to the design, and how much smaller a stepdown should be is the user's choice.

**Sizes measured from the surface** (DF1237, 2026-12-27). A hole's depth and an engraving's width count from the surface, and the cut stays at its planned Z: where the raw top stands higher the hole is deeper and the groove wider, where it is lower shallower and narrower, or nothing is cut. The finding names the size where Z0 is set and the least and the most elsewhere. One of each per setup, on the operation that is off by most, with the number of the others. Not judged: a through hole, a flat end mill's groove (one width at every depth), a chamfer. The program is not changed and not refused: the depth is no danger, and both ways out (a facing first, **Follow the surface map** in Start run?) are the user's.

**The laser** is a note, not a warning: it cuts no metal, and how far out of focus a module still draws well is not known. A witness mark gives none (it only has to be seen). A surface map does [not move the laser](../architecture/grbl.md#laser-marks), so the note offers the facing alone and stays in Start run? with a map.

**With a surface map.** Whether a run follows [the map](run-surface.md#following-the-map) is chosen in **Start run?**, so Plan cannot know it and keeps its findings. Start run? leaves them out while **Follow the surface map** is ticked: every move below the clearance height then follows the measured top. A clearance height that is too low stays, because moves at it are not shifted.

Code: `rawTopFindings` (`src/core/plan/raw-top.ts`), `heightsFix` in `finding-fixes.ts`, `surfaceMapCovers` in `PlanChecks.tsx`. Tests: `raw-top.test.ts`, `finding-causes.test.tsx`, `ToolChanges.test.tsx`, `SurfaceMapDialog.test.tsx`.

## Relations

- **AL2 / Q61 ([alignment.md](alignment.md), accepted 2026-11-24):** the setup's Z0 stays on the up face, and the alignment cycle's zero (X/Y free, AL-D) is untouched. This doc only changes what the operator touches off for each later tool. The X/Y of a spot are in the WCS like every number in Run, so they follow the setup's zero: moving the zero (`plan.setup.update { zero }`) shifts stored spots (`zRef.at`) by the same amount, so each stays on the same place of the stock.
- **Vacuum table, tape, glue (surface hold, [workholding.md](workholding.md)):** the motivating case. Nothing holds the top, so after a full facing no original top is left; rule 2 picks the faced floor. With clamps the operator might keep an uncut corner under a clamp, but that corner is no flatter than the raw top.
- **Raw top vs faced floor:** the faced floor is a better reference than the raw top (flat, cut by this machine), so rule 2 does not wait for the top to vanish completely: a top with only small uncut scraps fails the patch size and falls to the facing.
- **DF63** (tool on the `M0` comment): the text format is shared, [above](#exported-gcode). **DF65** (no change at a setup boundary): a carried-over tool still needs the new setup's Z0 (the stock was moved), so the setup's first tool run keeps its reference and its pause. **DF66:** the list this doc's column lives in. **DF68** (Z headroom): computed in the setup frame, unaffected by the shift. **DF64** (lower safe links): the move to the spot uses the clearance height.
- **M4 / M5 (machine lane):** the probe and the resume carry over unchanged under B.

## Not covered (later)

- **Tool length sensor** (a fixed tool setter: measure each tool's length offset against the sensor and carry Z over without touching the part). It needs no surface at all and is the industry answer for vacuum tables; it is listed out of scope in `run-machine.md` (Q89).
- **Table / spoilboard reference** (Z = −stock thickness): only as good as the measured thickness (Q88).
- **Z pads:** leaving a small uncut pad on purpose for zeroing (like the tiling idea "islands for marks" in [proposal-multi-setup-alignment.md](../plans/proposal-multi-setup-alignment.md#ideas-from-the-user-after-the-answers)): not needed while cut floors qualify.
- **Probing the spot automatically** at the start of a tool run (a `G38.2` in the program): GRBL programs can probe, but a missing plate alarms mid-program; DFYOM's guided probe at the wait covers it.

## Phases (sketch)

| Phase | Content                                                                                                                     | Depends on          |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Z0    | This doc accepted; amendments to grbl.md (header, tool change), run-machine.md (dialog), plan-v0.2.md (record)              | Q81–Q92             |
| Z1    | Core: eligible surfaces, flat patch, default rule, spot, findings; `zRef` on `plan.operation.update`; `plan.get` `toolRuns` | DF61 coverage model |
| Z2    | Export: per-run shift, header and tool-change lines, spot move; goldens for a faced plan                                    | Z1, DF63            |
| Z3    | Run: dialog text, move to spot, run scene, virtual plate on the surface; e2e on the emulator (done)                         | Z2, machine lane    |
| Z4    | Plan UI: "Z from" column and picker, viewport highlight and spot drag                                                       | Z1, DF66            |

**Testing:** the default rule on plans with no facing (unchanged gCode), a full facing (rule 2), a pocket on the faced top under the default spot (spot moves), a facing cut away by an opening; each finding; the export shift checked on the emulator (a two-tool program, the second touching off on a faced floor with the plate: every motion end point in setup-frame Z equals the unshifted program's); the e2e probe at a tool change on the faced floor.

## Open questions for the user

1. **Q81 – Scope.** A Z reference surface and touch-off spot per tool run (first tool and every tool change), chosen in Plan mode from flat, upward surfaces that exist when the tool starts. _Recommendation:_ yes, as above.
2. **Q82 – Program frame.** B: the plan stays in the setup frame (Z0 on the up face, AL2), the export shifts each tool run's Z so its reference surface is Z0 and the operator always "zeroes Z" there; A would keep Z0 on the up face in the program and ask the operator to set Z = −0.50. _Recommendation:_ B (safe with every sender's Zero Z and touch-plate probe; AL2's wording amended for the export only).
3. **Q83 – Default rule and storage.** Up face while it has a patch; else the most recent facing floor; else the largest flat patch with a warning; else an error. Default derived on every read; a choice stored on the tool run's first operation, reported `inert` when a reorder moves it off a tool-run start. _Recommendation:_ yes.
4. **Q84 – No surface / first tool off the up face.** When no eligible surface exists, block export until the user chooses; allow the first tool run's reference to be another surface (then the first tool pauses like a tool change). _Recommendation:_ yes to both.
5. **Q85 – Move to the spot before the `M0`.** The exported program rapids to the spot at the clearance height before the tool-change pause, so the operator changes the tool and touches off right there; only for tool runs whose reference or spot is not the default up face? _Recommendation:_ move to the spot at **every** tool change once this ships (one habit, and the up face's default spot is flat by construction), accepting that the goldens change once; if you prefer the tool change at a fixed front position, keep the move off and rely on the comment.
6. **Q86 – Spot rule.** Centre of the largest inscribed circle of the flat patch eroded by max(tool radius, plate half-size) + 1 mm, rounded to 1 mm; draggable in the viewport. _Recommendation:_ yes.
7. **Q87 – Plate size.** A new optional machine field `probe.plateSize` (beside "Plate thickness") so the spot leaves room for the plate. _Recommendation:_ yes, optional; without it only the tool radius counts and the hint says the plate must lie flat.
8. **Q88 – Table as a reference.** Offer the spoilboard / vacuum table top (Z = −stock thickness) as a reference? _Recommendation:_ no for now: it is only as accurate as the measured thickness, and a cut floor is always available after a facing.
9. **Q89 – Tool length sensor.** A fixed tool setter removes the need for any surface; keep it out of this doc and the machine lane for now (a separate draft when you have one on the machine)? _Recommendation:_ yes, later.
10. **Q90 – Exported text.** Two comment lines before the marker ("Z0 for tool 2: Facing 1 floor, 0.50 below the stock top" / "Touch off Z here, X120 Y45: set Z0 on that surface"), a short suffix on DF63's `M0` comment when it fits, and the header's tool lines naming non-default references. _Recommendation:_ yes.
11. **Q91 – Agent API.** `zRef` on `plan.operation.update`, `toolRuns` in `plan.get`'s summary, candidates in the findings; no new tool. _Recommendation:_ yes.
12. **Q92 – UI.** "Z from" column with a picker in DF66's tool-change list, the surface and spot highlighted in the viewport, spot drag. _Recommendation:_ yes, built with DF66 (phase Z4 after Z1–Z3 if DF66 slips).
