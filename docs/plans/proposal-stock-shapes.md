# Proposal: a stock that is not a box

Status: accepted (2026-12-27; [decisions](#decisions)), SH1–SH5 implemented ([§ Implementation](#implementation)) · Tracked as [DF1532](hardening.md#open-items) (shape) and [DF1531](hardening.md#open-items) (form) · Builds on: [library.md § Stock](../architecture/library.md#stock), [stock-model.md](../architecture/stock-model.md), [alpha.md stage 4](alpha.md#stage-4--file-rules-and-ids)

**In short.** _Form_ is a label. _Shape_ is geometry. The first shape is a **round bar lying flat, axis along X**. Every shape keeps its bounding box, and code that has not learned the shape goes on using the box. That is safe wherever the box only means "there may be material here". It is not safe wherever the box means "there **is** material here": touching off, probing, clamping, tabs, the finished part. Those places are taught the shape, or refuse it.

Line numbers are those after SH3. The table was found by reading; what was run since is under [Implementation](#implementation).

## The rule: when the box is safe

The real bar lies inside its box, so the box claims too much material, never too little.

| The code asks…                                     | Box instead of bar                                       | Safe?   |
| -------------------------------------------------- | -------------------------------------------------------- | ------- |
| May I move here at rapid? Is this cut in air?      | Says no too often: slower                                | **yes** |
| How much does the tool engage? How deep is a step? | Says more than real: slower                              | **yes** |
| Where do I touch or probe the material?            | A place in the air, or on a slope: **wrong zero**        | **no**  |
| What holds the part?                               | Clamps, tabs, skin and tape where there is nothing       | **no**  |
| Where may a clamp stand?                           | A clamp on a bar reaches further in than on a flat edge  | **no**  |
| Where is the stock's highest or lowest point?      | A box corner that is not there, once the stock is tilted | **no**  |
| What is left of the part?                          | Corners that were never there                            | **no**  |

"Safe" holds only with a correct zero. A Z0 set too low removes the clearance from every safe move.

Numbers used below, radius R, Ø 50 mm as the example:

| What                                                         | Formula              | Ø 50 mm                                   |
| ------------------------------------------------------------ | -------------------- | ----------------------------------------- |
| Surface below the crown (the highest line) at y off the axis | R − √(R² − y²)       | 10 mm off: 2.1 mm lower; 20 mm off: 10 mm |
| Side touch at depth d below the crown: how far off the box   | R − √(R² − (R − d)²) | 3 mm deep: 13.1 mm                        |
| Width of a flat faced h deep; also of the material h high    | 2√(2Rh − h²)         | 2 mm: 19.6 mm; 0.3 mm: 7.7 mm             |
| Box corner above the bar, tilted by a about the bar's axis   | R(cos a + sin a − 1) | 45°: 10.4 mm                              |
| Largest square section                                       | R√2                  | 35.4 mm                                   |

## Where the code assumes a box

Grades: **A** wrong or dangerous motion, or a part that comes loose · **B** wrong part, or a refusal or permission that is wrong · **C** wrong picture, number or text · **S** safe, only slower. Paths are under `src/core/` unless they start with `renderer/` (`src/renderer/src/`).

### A · Dangerous

| #   | Place                                                                                                                                                             | With a round bar                                                                                                                                                                                                                                                                                     | Test that proves it right                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | **Z0 on the top.** `geometry/flat-patch.ts:295`, `599`; `plan/z-reference.ts:674`; `plan/touch-off.ts:64`; `post/grbl/post.ts:490`, `787`                         | The whole top counts as flat. The default spot is the middle of the largest free circle: on the crown while nothing is cut, beside it after a cut in the middle. Z0 is then too low by the drop, so every cut is too deep; from 20 mm off (Ø 50) a rapid at the default 10 mm clearance hits the bar | Ø 50, pocket in the middle: the spot is on the crown line or there is none. After facing 2 mm the patch is 19.6 mm wide, not 50                                   |
| A2  | **Probing X/Y.** `run/probe-routines.ts:373` (Z first), `415` (side at `surface − depth`, 3 mm by default); `run/xy-zero.ts:35`, `49`, `57`                       | The side touch meets the curve 13.1 mm inside the planned edge. Z first, near the edge, lands low or misses. A corner of the box is in the air, and it is the default work zero                                                                                                                      | Virtual machine with a round stock (C3): Y from both flanks gives the axis within the probe's tolerance; one flank alone and a corner are refused before any move |
| A3  | **Clamps and vise.** `plan/workholding/items.ts:473`; `held.ts:89`; `arrange.ts:167`, `286`; `obstacles.ts:44`                                                    | A vise passes with any stock above the jaws less than the thickness. Above R the jaws grip below the widest line and push the bar up and out. Toe clamps are placed on box edges in the air; a real one reaches in towards the crown, where the travel check does not expect it                      | Protrusion R refused, R − 1 accepted. Auto-arrange places nothing on a long side. A strap over the crown is an obstacle at its real place                         |
| A4  | **Tabs, onion skin, tape, pins.** `geometry/tab-hold.ts:111`; `geometry/tab-scrap.ts`; `toolpath/requests/profile.ts:75`; `plan/workholding/held.ts:145`, `221`   | A tab or skin at the box's bottom exists only near the lowest line: 0.3 mm of skin is 7.7 mm wide. Tape holds a line, not a face. The check says "held", the part comes loose                                                                                                                        | A through profile 30 mm wide on Ø 50 with bottom tabs: `partLoose` fires on the round, not on the box                                                             |
| A5  | **Turning the bar over.** `plan/aids.ts:203`, `779`; `plan/pin-holes.ts:395`, `441`; `plan/setup-header.ts:264`                                                   | "Flip about X" is an exact instruction for a box. A bar has no face that fixes its turn, so side 2 is cut at an unknown angle. Pin holes and marks near the box edges lie in the air                                                                                                                 | Two setups without a flat or pins: error. With a facing of setup 1 as the seat of setup 2: none                                                                   |
| A6  | **Tilted setups.** `stock/frames.ts:128` (eight corners), `geometry/plane.ts:88`, `322`; `post/grbl/post.ts:464`; `plan/posed-size.ts:48`; `toolpath/tilt.ts:150` | "Z0 on the plane: N below the stock's highest point" counts from a box corner that is not there: Z0 too low by up to 10.4 mm (Ø 50, 45° about the axis). "Down to the lowest material" goes below the bar into the fixture. The hinge edge does not exist                                            | First: refused. Later: highest and lowest point of the bar equal the closed formula at 0, 15, 45, 80°                                                             |
| A7  | **Drilling and plunging on the slope.** `toolpath/requests/drilling.ts:39`; plunges and ramps of all generators                                                   | Motion is right, the drill starts on a slope and wanders or breaks. A 60° slope counts as a flat face                                                                                                                                                                                                | A hole 15 mm off the axis warns; the same hole inside a facing's flat does not                                                                                    |
| A8  | **Surface map.** `run/surface-probe.ts`; `post/height-map.ts:269`; `renderer/modes/run/SurfaceMapDialog.tsx:178`                                                  | A wide map is refused (range over 1 mm). A narrow one near the crown passes, and the program then follows the curve: a floor that should be flat comes out round                                                                                                                                     | A map on an unfaced round top is refused, whatever its range                                                                                                      |
| A9  | **Laser.** `plan/laser-marks.ts:558`; `plan/laser-work.ts:109`, `322`                                                                                             | The focus stays at the height of the up face; the beam is out of focus beside the crown, and "over the stock" includes air beside the bar, so the beam reaches the table                                                                                                                             | A mark outside a machined flat is refused                                                                                                                         |
| A10 | **One snapshot for two stocks.** `stock/keys.ts` (`hashStock`); `plan/in-process-stock.ts` (its key); `plan/metrics.ts` (the volumes' key)                        | The keys hold only the three sizes. After changing block to round bar of the same size, the box's kept stock is used: checks and picture of the wrong stock                                                                                                                                          | Keys of a block 100 × 50 × 50 and a bar Ø 50 × 100 differ; block keys stay as they are                                                                            |
| A11 | **Quick cuts, scratch outline, check alignment.** `run/quick-cuts.ts:481`; `run/scratch-outline.ts:195`; `run/check-alignment.ts:72`                              | Quick cuts know a thickness only; "into the spoilboard" is right on the axis only. A 0.1 mm scratch along the outline cuts air, and a user who lowers Z to see it lowers the zero. Pointing below the top beside the edge is safe, but both long sides look wrong by the same amount                 | Scratch outline of the stock refused; check alignment's angle from two touches on one flank equals the real turn                                                  |

### B · Wrong part or wrong answer

| #   | Place                                                                                                                                                                        | With a round bar                                                                                                                                               | Test that proves it right                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| B1  | **The part itself.** `geometry/operations.ts:176` (`stockSolids`), key in `geometry/evaluate.ts:387` and `operation-cache.ts:32`                                             | Part = box − cuts. The finished part shows corners that never existed                                                                                          | Volume of an uncut bar = πR²L within the mesh tolerance; a block's mesh is byte-identical                                         |
| B2  | **Part on stock.** `design/frame-findings.ts:74`; `geometry/dfm.ts:928`; `design/workpiece.ts`                                                                               | A part frame 45 × 45 on Ø 50 passes, although only 35.4 × 35.4 fits. Nothing says that the part's corners are missing                                          | New finding "part reaches outside the bar" at 36 × 36, none at 35 × 35, with the missing depth                                    |
| B3  | **Stock edges and corners.** `geometry/stock-edge.ts`; stock corner and edge breaks in `design/part.dto.ts`                                                                  | A chamfer along a long edge that does not exist cuts air, or a groove if the depth reaches the bar                                                             | Refused on a round bar's long edges                                                                                               |
| B4  | **Through depth.** `geometry/through-depth.ts`; `toolpath/requests/profile.ts:146`                                                                                           | Through cuts go to the box's bottom. Right for a bar on a table; the last part beside the axis is air                                                          | A through pocket on and off the axis: nothing left standing                                                                       |
| B5  | **The truth stock.** `stock/z-dexel.ts:147`; `stock/side-family.ts:68`; `stock/tri-dexel.ts`; `run/sim/column-map.ts:172`                                                    | Every ray starts full. Overcut, rest and standing-material checks run on material that is not there. Overcut compares with the part, so it is right once B1 is | An uncut bar in all three ray families: volume within one cell of πR²L. A cut along the crown removes the closed formula's volume |
| B6  | **Split, model stock, tiling, shared stock.** `design/split/blanks.ts:33` (asks for a block already); `design/model-stock.ts:48`; `plan/tiling.ts`; `design/shared-stock.ts` | Splitting offers blocks only: right. Tiling along X stays right apart from its zero (A2). Several parts on one bar work only along X                           | Bars never offered as a blank; a tiled bar refused until A2 is proven                                                             |

### C · Pictures, numbers, texts

| #   | Place                                                                                                                                                 | With a round bar                                                                                                                            | Test that proves it right                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| C1  | **3D view.** `renderer/viewport/Viewport.tsx:197`; `sim-surface.ts`; `SimStockLayer.tsx`; `ShapeView.tsx:517`; `renderer/modes/design/outline.ts:211` | Box outline, snaps to box edges and corners. The simulated stock is drawn from a top and an underside per cell, so it becomes round with B5 | Screenshot of a bar in Design, Plan and Run; no snap to a long edge                             |
| C2  | **Metrics.** `plan/metrics.ts:365`                                                                                                                    | The raw volume counts 27 % too high, so "left over" is wrong                                                                                | A bar faced to its axis: removed = half its volume                                              |
| C3  | **Virtual machine.** `run/xy-zero.ts:71`; `run/sim/column-map.ts`                                                                                     | The virtual stock is a box, so every probing test on it passes and proves nothing. **Comes before A2**                                      | A probe straight down at y off the axis touches at the drop of the formula                      |
| C4  | **gCode header.** `post/program.ts:253`; `post/grbl/post.ts:438`                                                                                      | "Stock 100 × 50 × 50", zero at a corner, "within the stock outline"                                                                         | Header of a bar names Ø and length, the axis and the crown; a block's program is byte-identical |
| C5  | **Library, stock copy.** `library/stock.ts`; `renderer/library/form.ts:356`; `plan/stock-copy.ts:75`; `plan/snapshot.ts`                              | Three sizes; a change of shape at equal sizes reads as "other values", though it changes every cut                                          | Block to bar reports a stock change that makes the toolpaths outdated                           |
| C6  | **CLI and agent tools.** `design/commands.ts` (`STOCK_VALUES`); `library/commands.ts`; budget in `agent/tools.ts:87`                                  | "Own block" only. The tool list is almost full (46 characters free at the last logged count)                                                | `library.stock.add` takes a bar through CLI and MCP; the budget test passes                     |
| C7  | **Copies in Plan** (after 0.7, [formats.md B1](alpha/formats.md))                                                                                     | A placement `{at, rotation}` assumes a sheet. On a bar only X is free, and no rotation but 180°                                             | With that work: a copy off the axis is refused                                                  |

### S · Safe with the box, only slower

No change needed in the first version. One test covers them all: **the programs for a bar and for its box are the same moves**, and the box's program replayed on the round truth cuts nothing at rapid.

- Heights, links, travel: `toolpath/stock-heights.ts:195`, `toolpath/beside-stock.ts`, `run/jog-guard.ts`, holder checks. Outside the box is never called cut air by mistake: `stock/air-trim.ts:174`.
- Facing: `toolpath/requests/facing.ts:60`, `toolpath/requests/cover.ts`: rows over the full width, the outer ones in air at first.
- Roughing, adaptive and rest material: the engagement is overrated, never underrated.
- Travel and Z room: `plan/placement.ts`, `plan/z-headroom.ts`, without a tilt.

## The data model

**Recommended:** `shape` stays the discriminant and becomes a union. Each shape stores its own sizes, and the model gives every reader the bounding box.

| Shape      | Stored                                             | Box (X × Y × Z)              |
| ---------- | -------------------------------------------------- | ---------------------------- |
| `block`    | `length`, `width`, `thickness`, as today           | the same                     |
| `roundBar` | `length`, `diameter`, `axis: 'x'` (only value now) | length × diameter × diameter |

- **One truth.** `Stock` keeps `length`, `width`, `thickness` as getters of the box, so the safe readers need no change. The bar stores no width or thickness that could disagree with its diameter. Code that reads the stored values directly stops compiling, which finds it.
- **One geometry contract.** Core gets one interface with four answers: the material along a ray (seeds the truth), the solid (seeds the part), the top at (x, y) with its slope, and the flat patches of a face. The unsafe places above ask it; nobody asks "is it round?".
- **A gate.** One function lists what this version cannot do with a shape. Export, Start and the simulation's claims read it, so a shape without support is refused, not treated as a box.
- **Keys** hash the shape only when it is not a block: existing keys and programs stay the same.
- **Form** is a separate optional field, `form`: `sheet`, `plate`, `flatBar`, `strip`, `block`, `offcut`, `roundBar`. No calculation reads it. The app suggests it from the sizes and stores it only when the user picks or accepts it. Shape `roundBar` allows the forms `roundBar` and `offcut` only.

**Later shapes** are new values of the union, not a new layout: hexagon bar (`acrossFlats`, `axis`, flat or corner up), tube (`diameter`, `wall`), standing bar (`axis: 'z'`), a stock from a model (asset and its box). All answer the same four questions. A ray through a tube has two pieces of material; the ray store can hold that, the drawing by top and underside cannot show the bore.

**Older files:** `shape: 'block'` without `form` means exactly what it means today; no conversion, same programs. **Older apps:** an unknown `shape` fails to load today, but reads as damaged and offers a reset; an unknown `form` is **silently deleted**. Both are closed by [A1 and A2](alpha/formats.md), which therefore come first.

| Alternative                                | Why not                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Only the label, the bar stays a box        | Every row of group A stays, with a label that makes it look supported                                               |
| A box plus automatic "already cut" corners | Works for the simulation, but zero, clamps, tabs and faces still see the box; the cut would show up as work to do   |
| Width and thickness stored too, equal to Ø | Works with fewer changes; two truths, and every edit must keep three numbers equal                                  |
| Every stock is a mesh                      | Covers all shapes, but no exact crown, axis or flat to touch or clamp; large files. Fits later as one more shape    |
| A free cross-section pulled along X        | Hexagon and tube in one, but the user would draw a circle to say "Ø 50", and clamping rules need to know what it is |

## What the first version refuses or warns about

| Case                                                                                  | Answer                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Z0                                                                                    | Crown line or a machined flat; any other spot refused. Header and Run say "on the highest line"               |
| Y0                                                                                    | On the axis, from both flanks at the same Z: the middle is exact at any depth. One flank or a corner: refused |
| X0                                                                                    | At a bar end, probed on the axis                                                                              |
| Work zero on a box corner                                                             | Refused; the default is the axis at the left end                                                              |
| Setups from ±Y and ±Z                                                                 | Allowed: the same picture for a bar                                                                           |
| Setups on the ends (±X), tilted setups and planes                                     | Refused                                                                                                       |
| Next setup turned without a flat to sit on or pins                                    | Error ([question 4](#open-questions))                                                                         |
| Vise with the widest line above the jaws; toe clamps on a long side; tape, vacuum     | Refused as holding; screws through the bar and a vise count                                                   |
| Tabs or skin at the bottom                                                            | Count only where the bar has material there                                                                   |
| Part outside the bar                                                                  | Warning with the place and depth                                                                              |
| Hole or plunge on a slope over 5° at its rim                                          | Warning: face a flat first (the 5° is a proposal, not measured)                                               |
| Surface map, laser, scratch outline of the stock                                      | Refused unless the whole area is a machined flat                                                              |
| Chamfer on long stock edges, splitting onto a bar, tiling, several parts across a bar | Refused                                                                                                       |
| Clearances, links, step-down, feeds                                                   | The box, unchanged: slower, never closer                                                                      |

## Build steps

**Before the format closes** (stage 4). [formats.md A7](alpha/formats.md) is right that a later shape is only an addition once A1 exists. So only SH1 is a must; SH2 and SH3 belong there because they save a version step.

| Step                   | Content                                                                                                              | Proven by                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **SH1** Strict stock   | A1 and A2 cover stock values everywhere they are stored: library, part, the plan's design copy                       | An unknown field or shape is refused as newer in each of the three, and nothing is offered for reset    |
| **SH2** Form           | The field, suggestion, library and agent argument                                                                    | Round trip; old file without `form` unchanged; changing it leaves every toolpath up to date             |
| **SH3** Shape and gate | The union, the box getters, keys (A10), `roundBar` creatable behind Experimental; Plan refuses to export or start it | Block programs byte-identical over the fixed set of projects; a bar loads, saves and cannot be exported |

**May follow, in this order.** Each step removes its lines from the gate.

| Step                                  | Content                                                                                           | Closes              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------- |
| **SH4** Round in Design               | Geometry contract, part solid, view, "outside the bar", stock edges                               | B1, B2, B3, C1      |
| **SH5** Round truth                   | Rays seeded in all families, metrics, the "same moves as the box" test                            | B4, B5, C2, S       |
| **SH6** Virtual bar                   | The virtual machine's stock is round, for touch and probe                                         | C3                  |
| **SH7** Zero                          | Crown spot, flats clipped to the bar, axis zero, two-flank probing, header, map                   | A1, A2, A8, A11, C4 |
| **SH8** Holding                       | Vise, clamps, tabs, skin, turning over, entry on a slope                                          | A3, A4, A5, A7      |
| **SH9** Open the gate                 | Export and Start for a bar with ±Z and ±Y setups; library and agents complete                     | C5, C6              |
| Then an air pass, then a cut on scrap | Only the user can do this                                                                         |                     |
| Later                                 | Ends, tilted setups, laser on a flat, tiling, copies along a bar, second shape, shorter air moves | A6, A9, B6, C7      |

SH7 and SH8 must both be in before SH9: each alone would allow a program with a wrong zero or a loose part.

## Decisions

By the user, 2026-12-27: Form and Shape are two fields; the first shape that is not a box is a round bar lying flat, axis along X; introducing and testing the concept matters more than the exact shape. Question 1: **(b)**, file shape and gate, design and simulation, **no gCode for a round bar in 0.7** (SH1 to SH6). Taken as recommended, still open to change: question 2 (a) `diameter` stored, question 5 (a) (built with SH2). Questions 3 and 4 belong to SH7 and SH8 and are not needed for (b).

## Implementation

- **SH1** and **SH2**: [file-versions.md](../architecture/file-versions.md), [library.md § Form](../architecture/library.md#form-df1531).
- **SH3** (DF1532): [library.md § Shape](../architecture/library.md#shape-df1532), [ui.md § Experimental](../conventions/ui.md#experimental). The gate is one function, `refuseStockShape` (`core/plan/stock-gate.ts`), asked by every command that writes a program or moves the machine for a plan.
- **SH4**, **SH5** (DF1532): [library.md § Shape](../architecture/library.md#shape-df1532). Shape and formulas are in one file, `core/geometry/stock-shape.ts`. Tests compare the volume of the bar and of a cut of its crown with the circle's segment in the part's solid and in all three families of rays, and the moves on a bar with those on a block of its box, turned over too.
- **SH6**, the half (b) needs: a simulated stock (`ColumnMap`) starts round. The stock the virtual machine is **probed** on stays a box: nothing can be probed on a bar yet, so it comes with SH7.
- **Table A**, what each place does with a bar now:

| #   | State                                                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Refused: no program, so no touch-off for one; Run's zero dialogs say why                                                                |
| A2  | Refused: Set X/Y zero does nothing on a bar                                                                                             |
| A3  | Refused by the gate. The clamp checks in Plan still count the box, and `plan.stockShape` stands beside them                             |
| A4  | As A3                                                                                                                                   |
| A5  | As A3                                                                                                                                   |
| A6  | Refused in Design: no tilted plane, no cut from an end                                                                                  |
| A7  | Refused by the gate; a drill on the slope has no warning of its own yet                                                                 |
| A8  | Refused: no map on a bar                                                                                                                |
| A9  | Refused by the gate, also the laser test                                                                                                |
| A10 | Taught: the shape is in every key, a block's keys are unchanged                                                                         |
| A11 | Scratch outline and check alignment refused. Quick cuts belong to no plan and stay possible: with a bar the thickness counts as unknown |

- **B3** and **B6** are refused by the commands ([library.md § Shape](../architecture/library.md#shape-df1532)).

## Open questions

| #   | Question                                      | Options                                                                                                                                        | Recommendation                                                                                       |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | How much of the bar goes into 0.7?            | (a) SH1 to SH3: form, file, gate · (b) also SH4 to SH6: design and simulate, no export · (c) all                                               | **(a)** in stage 4, (b) if time is left. (c) needs a real cut as proof and would hold up the release |
| 2   | What does a bar store?                        | (a) `diameter`, box derived · (b) width and thickness, which must be equal                                                                     | **(a)**: one truth, and the compiler finds direct readers                                            |
| 3   | Where is the default work zero?               | (a) axis at the left end, Z0 on the crown · (b) the box's front-left corner as today, set through the axis · (c) Z0 on the axis, as on a lathe | **(a)**: the only place that can be touched. (c) suits a rotary axis later                           |
| 4   | Turned over with nothing that fixes the turn? | (a) error, no export · (b) warning · (c) error with "Continue anyway", as for an overcut                                                       | **(c)**: a round part with one-sided work can be right, but the user must say so                     |
| 5   | Is a suggested form stored?                   | (a) only when picked or accepted · (b) always, filled in on save                                                                               | **(a)**: a later, better suggestion then also reaches old stocks                                     |

## Not verified

- No test, simulation or program was run; every effect is read from the code and calculated.
- How the user's vise holds a bar, and whether V-blocks are at hand: they are not a workholding item today.
- The slope limit for drilling (5°).
- That the drawing by top and underside looks acceptable at the bar's widest line, where the surface is vertical.
