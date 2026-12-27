# Alpha review: engine, files and process

Status: accepted · Last updated: 2026-12-25

Findings of the review of 2026-12-25 on main at b4ad5fa7c; the order of work is in [alpha.md](../alpha.md). Severity runs from 0 to 10. A row is deleted when its fix is merged. "Source" and two-digit numbers name review reports that are not kept in the repository.

## 1. Cuts into the part or the piece (one safety batch)

### SL1 · The finish pass of a sloped region facing cuts past its closed edges

sev 10 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes (18, and again)
The tool centre may run to the edge of the region even where that edge is a wall. The ball then cuts up to one tool radius into the part, to the full slope depth, and the program exports without a warning. Inset the region at closed edges and run out only at open ones; until then refuse a sloped region facing with a closed side. `src/core/toolpath/requests/slope.ts:862` · 04

### SP1 · SP3 · On a part with a frame, split pieces get their holes in the wrong place, and split lines are measured from the stock

sev 9 · gate: safety-before-DFYSM (refuse), then breaking-window (repair) · effort S for the refusal, M for the repair · breaks yes (the stored position of a line changes meaning on framed parts) · tracked no · checked yes
A piece's outline is placed in stock coordinates but its other operations in part coordinates, so they are off by the frame's corner. Split lines are counted from the stock corner, although the accepted design says from the part. New parts made in the app have a frame, so this is the normal case. Refuse to split a framed part now; then map everything from part coordinates and check levels, dowels and curved lines too. `src/core/design/split/pieces.ts` (`mapOperation` against `outlineOperation`), `split/layout.ts:258` · 08

### DIR1 · A part planned alone can cut through a neighbour's copies

sev 8 · gate: safety-before-DFYSM · effort S · breaks no · tracked no (DF918 is a different gap) · checked yes
Two parts share a stock and one has Clones. Planning only the other part keeps out of the first part's frame, but not of its copies outside that frame, and nothing warns. Keep out of everything the other part's operations cut or occupy. Do not wait for placements. `src/core/plan/plan-parts.ts:316` · 00

### SL2 · Nothing tells the user that a program cuts into the designed part

sev 8 · gate: safety-before-DFYSM · effort M · breaks no · tracked no · checked yes
The app reports material left standing, but not material removed that the design keeps. The comparison that finds it runs only when a reference model is loaded. Plan's Metrics already subtract the design's volume from the simulated stock, so a negative remainder is known and shown without an alarm (UXP12). Compare the simulated plan with its own design after generation, and make overcut above a small limit an error that stops export, with Continue anyway. This guards every later change, so build it first. A plan comparison once reported a false 108 mm in the slot beside the part (AI12); cure that with it, or export is blocked for nothing. `src/core/design/reference-compare-plan.ts`, `src/core/plan/metrics.ts:376` · 04

### TP1 · A hole barely larger than the end mill is plunged to full depth in one go

sev 8 · gate: safety-before-DFYSM · effort S–M · breaks no · tracked no · checked yes
When the hole is less than 0.2 mm larger than the tool, the tool goes straight down without lifting, off centre, and no circle finishes the wall. Slightly larger holes get a steep spiral. In aluminium this can pack chips and break a small end mill (judgement, not a test), and the hole comes out at the tool's size. Plunge at the centre, peck in metal, finish with a circle where there is room, and warn. `src/core/toolpath/drilling.ts:18`, `:243` · 07

### SF3 · A dismissed warning stays silent when its facts change

sev 7 · gate: safety-before-DFYSM · effort S · breaks no (old dismissals can simply be lost) · tracked no · checked yes
A dismissal remembers the kind of warning and the operation, but no values. After dismissing a 0.5 mm change of stock, a stock 18 mm thicker goes unmentioned in the plan, the export and the pre-flight. Put the deciding values into the key, and never allow "stock changed" to be dismissed. `src/core/plan/finding-key.ts` · 06

### SF6 · A start at a line can plunge into uncut stock without asking

sev 7 · gate: safety-before-DFYSM · effort S · breaks no · tracked no (DF691 and DF694 are the neighbouring cases) · checked yes
With no record of an earlier run, a start in the middle of an operation is accepted with a mild note. It is refused only when the user has said that the piece is new. Without a record, ask the same question. `src/core/run/job.ts:1500` (`lineStart`) · 06

### SP4 · Adding a split line moves names and plans to another piece

sev 7 · gate: safety-before-DFYSM (message), then breaking-window (ids) · effort S + M · breaks yes (identity of pieces) · tracked no · checked yes
Pieces are known by their number, and a new line renumbers them. The plan made for one piece then belongs to another, without a message, so the wrong piece may be cut. Say at once which plans moved; then give lines, levels and pieces permanent ids. `src/core/design/split/commands.ts:185` · 08

### SF1 · EX13 · An exported program with a tool change needs a homed machine and does not say so

sev 6 · gate: safety-before-DFYSM (the note) · effort S · breaks no · tracked no · checked yes (the output; the crash is reasoned, not shown)
Each tool change lifts in machine coordinates. On a machine that was not homed this can be a rapid move into the stock. DFYOM's own sender refuses such a run, so only exported files are affected, and the README does require homing. Add a header line and an export note. A "does not home" value for the machine, with a lift in work coordinates, can come at any later time. `src/core/post/grbl/post.ts:792` · 06, 16

### TP4 · SF10 · The app suggests roughing aluminium with a six-flute finishing mill, then warns against it

sev 6 · gate: safety-before-DFYSM · effort S · breaks no · tracked no · checked yes
"Add roughing" ranks tools by size and time only. It names a tool that the plan then says will clog, and the large time saving makes the advice tempting. Never suggest a tool that raises a warning in the same operation. `src/core/plan/rough-suggestion.ts`, `src/core/plan/passes/rough-tool.ts` · 07, 06

### SF4 · Typed feeds and depths far beyond the suggestion get a mild warning or none

sev 6 · gate: safety-before-DFYSM · effort M · breaks no · tracked no · checked in part (plunge rate only)
A plunge nine times the suggested one passes silently, because it is compared only with the machine's maximum. A cut that needs seven times the available power is a normal, dismissible warning. Compare plunge and depth with the suggestion, and ask for an explicit override beyond about twice the available power. `src/core/plan/checks.ts:857` · 06

### SL10 · Two slopes that meet in a valley leave a thin fin for the finishing ball

sev 6 · gate: safety-before-DFYSM (report) · effort M · breaks no · tracked no · checked in part (each slope is handled by itself)
Each slope is cleared alone and leaves its allowance at the shared line. The ball meets this fin at up to 7.6 mm depth and finish feed, which could break a small ball. The final surface is right. Report the depth of the ball's cut now, and clear touching slopes as one region later. · 04

## 2. Slopes

### SL4 · SP13 · Splitting a part across a slope gives pieces that cannot be planned, for a wrong reason

sev 6 · gate: before-DFYSM (refuse) · effort S to refuse, M to repair · breaks no · tracked no · checked yes
Pieces keep the reference to the plane but not the plane. Planning then fails with a message about the stock copy. Side-face operations and region facings are left out of pieces, and only Design says so. Refuse the split with the real reason, and repeat in the piece's plan what is missing. Later copy the plane and recompute the depth. `src/core/design/split/pieces.ts` (`PiecePlan` has no planes) · 04, 08

### SL7 · Very shallow slopes are not cleared, so the finishing ball does the roughing

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
When the whole fall is less than one stepdown, nothing is cleared and the ball takes up to 2.6 mm. The app says that nothing was cut but offers no fix. Always make enough levels to leave the finish only its allowance. · 04

### SL12 · FT8 · After sloping the top, nothing can be placed on it, and the message is wrong

sev 5 · gate: before-DFYSM (messages) · effort S for the messages, M for the function · breaks no · tracked no · checked no
Pockets, holes and text on `stock.top` are refused with "must be a stock face", although it is one. A line on the stock top above a slope is accepted and cuts only air, without a finding. Name the way out ("make this before the sloped facing, or put it on the plane") and report a line that meets no material. Placing operations directly on the slope can come after 0.7. · 04, 09

### DIR8 · A plain slope in a reference model is not recognised

sev 5 · gate: alpha · effort M · breaks no · tracked no · checked no
The finder offers only the outline and describes the slope as a notch for a tapered ball, although a plane and a sloped facing recreate it exactly. This sends agents the wrong way in a main use case. Find flat tilted faces and return plane, angle and region ready to use. The same code can serve "Plane from this face" (UXD-03) and the slope half of AI16. · 00

### SL3 · About half of the slope finishing time is lifting and returning

sev 4 · gate: alpha · effort M · breaks no · tracked DF1156 (both ways), DF1031 (clearing) · checked no
By an own replay, 53 % of the finishing time was rapids and lifts, and about two thirds of the lifts were not needed (clamps ignored). Cutting one way only is deliberate (DF982), but the high lift is not: the project's own proposal already asks for a return 1 mm above the row. Build that low return first; it needs no test cut. `docs/plans/proposal-optimal-paths.md` (Links) · 04

### SL6 · A sloped pocket that starts at the surface leaves a strip along its top edge

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
The tool stays one radius away from an edge that has no wall. A strip of 0.2 to 0.3 mm remains at ordinary angles, and 2 mm at 70°, without a finding. This is the opposite mistake to SL1: decide "wall" or "open" per edge from the material beside it, and fix both together. · 04

### SL9 · Material left at the foot of a slope is reported only sometimes

sev 4 · gate: alpha · effort M · breaks no · tracked no · checked no
A ball cannot reach the corner between the slope and a wall. The document calls this "not a finding", but one case is reported and a similar one with more material is not. Always report it with its height and offer a smaller tool. `docs/modes/sloped-floor.md:105`, `src/core/plan/standing-material.ts` · 04

### SL8 · The automatic finish tool ranks tapered balls by their thick end

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes
On a 70° slope the planner takes a tapered ball with a 1 mm tip instead of a 3 mm ball. That took 2.5 times as long and left more material. Rank by the radius that touches the slope, or by time. `slopeTool()` in `src/core/plan/passes/slope.ts` · 04

### SL11 · Several slope messages and descriptions are wrong

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
Nearly every sloped export warns about a Z feed that the app wrote itself. A tile reports material that the next tile cuts. The command that describes pass types gives wrong defaults for the slope pass. Fix the texts, and limit upward moves to the machine's Z rate. · 04

### SL5 · A slope can only fall straight towards one of the four stock edges

sev 4 · gate: later · effort L · breaks no, if a second form of the plane record is added · tracked no · checked yes
A slope at an angle to the edges, or in a rotated pocket, cannot be described. The choice was deliberate, with other forms foreseen (STQ6). Add a second way to define a plane later, and keep "edge and angle". `src/core/design/part.dto.ts:671` · 04

## 3. Plan and Design: copies, ids, passes

### DIR2 · A new operation can inherit a deleted one's id and settings

sev 7 · gate: breaking-window · effort S–M · breaks yes · tracked no · checked yes
The next id is the highest in use plus one, so a redrawn pocket gets the old name. It then silently loses its plan settings, or takes over the tool of a different pocket. Cut marks can go wrong in the same way (reasoned). Keep a counter per part and list the settings that a rebuild dropped. `nextNumber`, `src/core/design/commands.ts:1103` · 00

### DIR4 · DIR5 · DIR10 · DIR12 · A whole part cannot be placed several times or rotated

sev 5 · gate: breaking-window · effort L · breaks yes · tracked no · checked in part (ids, findings)
Copies exist only as Clones inside the part. They cannot turn. A two-sided part needs one Clones per face, with the direction reversed on the back. Copies outside the part's own area pass without a note, and operations of a second part get ids shifted by 10,000. Let the plan hold the real stock and the placed copies. `src/core/plan/plan-parts.ts:305`, `src/core/design/frame-findings.ts` · 00

### DIR6 · SP5 · One copy or one split piece cannot be marked as cut

sev 5 · gate: breaking-window · effort M · breaks yes · tracked no · checked no
A single spoiled copy cannot be marked or left out without changing the design. For a split piece, a command reports success but stores nothing, and Run drops the mark without a word. Keep marks per placed copy. Before that, let the command refuse and Run say so (S, before-DFYSM). `src/renderer/src/modes/run/CutMarks.tsx` · 00, 08

### DIR7 · An operation can have only one pass of each type, and no depth range

sev 5 · gate: later · effort M · breaks no (one rule is lifted) · tracked no · checked yes
A short tool above and a long one below cannot be combined in one deep pocket, nor can two clearing passes with different settings. The file already has free pass ids and a reserved, empty `reach` on each target, so this can be added without breaking files. It is the first ability to build after the window. `src/core/plan/plan.dto.ts:478`, `:736` · 00, 07

### DIR3 · UXP14 · Rebuilding a settled plan throws away every plan edit

sev 4 · gate: alpha · effort M · breaks no · tracked in part ("Later") · checked yes
After a design change the only way on is to discard all plan edits, also those on operations that did not change. Undo exists. Show the differences and accept them per operation; name the edits that would be lost, and say in the export that the design has changed. `src/core/plan/commands.ts:393` · 00, 02

### DIR9 · Curved surfaces cannot be made, and the documents rule them out

sev 4 · gate: later (the written decision: alpha) · effort L · breaks no · tracked no · checked no
The use case names 3D surfaces, but two documents exclude them. Write the answer down now. If yes, add one finishing pass from a reference after 0.7. · 00

## 4. Toolpaths and automatic choices

### TP2 · An engraved 6, 8 or 9 makes later chamfers disappear

sev 5 · gate: before-DFYSM · effort S–M · breaks no · tracked no · checked no (cause suspected)
With the default single-line font these three digits make the chamfers after the text cut nothing, and the outline gets a narrow slot and a small tool. The message says the edge does not exist, although it does. Repair the region step for these strokes, and separate "could not be read" from "no such edge". `src/core/geometry/part-edges.ts` · 07
Done 2026-12-26: the cause was the groove's solid, not the waste filter: a stroke that crosses itself made it inside out ([removal solid](../../modes/engraved-patterns.md#implementation-e1)), and the 2D band of some strokes failed ([offsetPath](../../architecture/shapes.md)). Edges that cannot be read from a broken solid leave the chamfer as drawn.

### FT4 · A slot pattern running off the stock asks for a 1 mm cutter

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
Cells are clipped at the stock edge, and the planner then looks for a tool that fits the clipped corners, although the ends are open air. Export is refused. This hits heatsink fins, the natural use of a pattern. Let cells run past a stock edge like an open pocket side. `src/core/design/pattern/layout.ts` · 09
Done 2026-12-26: a cell runs 1 mm past the stock edge without corners ([boundary and clipping](../../modes/patterns.md#boundary-and-clipping)). With the corners gone, an open-ended slot also accepted a cutter wider than itself; the width is checked now ([open sides](../../modes/plan-v0.3.md#open-sides-df61)).

### FT5 · An engraved pattern without lines makes the whole part fail to evaluate

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
If no line fits the area, the app shows a mild warning and the part's geometry fails. A motif of one straight horizontal or vertical line always ends this way. Treat an empty pattern as nothing to cut, and accept boxes without width. `src/core/design/engraving/resolve.ts` · 09
Done 2026-12-26 ([findings](../../modes/engraved-patterns.md#implementation-e1)).

### FT1 · A rounded pocket floor needs a bull nose of exactly that radius

sev 6 · gate: later (the check in Design: alpha) · effort M (S for the check) · breaks no · tracked in part (Q16) · checked yes
A smaller ball or bull nose could cut the fillet in steps, but the app refuses it. Design accepts such a pocket and the documents promise it, so the user learns it only in Plan. Say it in Design now; add stepped passes after 0.7. `src/core/geometry/tool-fit.ts:284`, `src/core/design/validate.ts:555` · 09

### TP3 · Thin aluminium outlines get the 1/8" tool and take nearly twice as long

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes
The rule finds the fastest wider tool, then times a different tool in that slot, counts an extra lap and gives up. Compare each tool in a slot of its own width and leave out tools the plan would warn about. `src/core/design/slot-time.ts:101` · 07

### TP5 · Separate cells and letters are cut level by level, and the faster order is not mentioned

sev 4 · gate: alpha · effort S–M · breaks no · tracked no · checked no
Finishing each cell first took 30 % less time on a honeycomb. Level order is deliberate, because it protects thin walls, but the plan does not state its price. Show the saving as a suggestion, and make cell order the default only where the walls are thick. `docs/modes/pattern-presets.md:58` · 07

### TP7 · With a matching drill in the library, an end mill is still chosen

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
Diameters within 6 % count as equal and the shorter tool wins, which leads straight to TP1. Rank a drill of the hole's own size first. New drills also have no feeds data (UXP1). · 07

### TP8 · Large holes are refused instead of offered as a round pocket

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
A hole wider than twice the tool says that no tool fits and advises buying one. A round pocket cuts it with the tools at hand. Name that way out. · 07

### TP6 · A shallow pocket over a deeper, already cut one feeds through air

sev 3 · gate: later · effort M · breaks no · tracked DF418, priority too low for this case · checked no
Three nested pockets took 37 % longer when designed deep first. Trim the rings to the stock that is left, or suggest shallow before deep. · 07

### TP9 · TP10 · TP11 · Smaller toolpath points

sev 3 · gate: later · effort S–M each · breaks no · tracked near DF1399–DF1407 (TP9) · checked no
The amount left in sharp corners is not stated. Tiled pockets lift for every ring at the tile edge. The automatic order warns about itself when one chamfer covers the outline and a pocket. · 07

## 5. Adaptive clearing (stays an option in 0.7)

### AD1 · The planned test cut does not test the passes the app now chooses

sev 5 · gate: alpha (before the user spends the hour) · effort S · breaks no · tracked DF1044 (the cut, not this gap) · checked yes
The test program enters narrow stepovers by hand, on purpose, while a normal plan now takes wider and shallower ones. A clean cut would prove something else. Add one or two pockets with the app's own values. `src/core/plan/ac3t-test-cut.test.ts:41` · 05

### AD7 · In wood, many adaptive moves may be too short for the controller

sev 4 · gate: alpha · effort S · breaks no · tracked DF1050 · checked no (the effect is suspected)
A quarter to a half of the moves in oak last less than 10 ms. Whether the machine stutters is not known. Run the short program in air that DF1050 already proposes. · 05

### AD2 · AD9 · At the starting load adaptive is usually slower, and the app says so only beyond twice the time

sev 4 · gate: later · effort M · breaks no · tracked DF1429 · checked no
In aluminium seven of eight pockets took longer than with rings, and rests gain nothing. Show both times beside the choice whenever both are known. · 05

### AD4 · AD5 · AD6 · AD8 · AD12 · Before adaptive can become the default

sev 3 · gate: later · effort S–M each · breaks no · tracked no · checked no
The stepover in wood is too narrow for shapes other than rectangles. "Both ways" switches off the choice by time. A drilled hole is not used as the entry. Rests with a small tool read above their limit; this is unproven and needs one test case. Large pockets take up to a minute to generate; judge that with the performance report. · 05

## 6. Warnings and export

### SF5 · AI10 · The export returns an empty warning list for plans that have warnings

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
Open power, chip-load and loose-piece warnings are missing from the result, so an agent or script sees a clean plan. Further cases are eight "finishing pass rubs" warnings and a touch-off warning. Return the count and codes of all open warnings with every export and check. The contradiction in the export dialog (UXP17) has the same cure. `src/core/post/plan-export.ts:2233` · 06, 13

### SF7 · Recommended stickouts are refused by the app's own laser-module check

sev 5 · gate: before-DFYSM · effort M · breaks no · tracked no · checked no
With the laser fitted, a plain part with all defaults could not be exported. Most other profiles carried a milder form of the warning, which teaches people to skip it. Include the module's height in the recommendation and show one finding per setup. · 06

### SF8 · SF9 · Two facts are missing from the pre-flight

sev 4 · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
Through cuts go 0.5 mm below the stock, and nothing says "use a spoilboard" when no base is declared. The note that no clamps are declared does not reach the pre-flight. The rule that undeclared things are air stays. Show both as plain facts. · 06

### FT12 · Some refusals do not say what to do

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
Examples: a raw pattern error for a wrong edge name, advice to clone something that cannot be cloned, and an unknown face without a list of valid ones. List valid names in every such answer. Numbers refused as input are AI1, and the first mistakes of an agent are AI6 (both). · 09

## 7. Splitting (experimental in 0.7; only the safety rows above are urgent)

### SP7 · SP8 · "Split part…" and "Split to fit…" do not help with a long part

sev 5 · gate: alpha · effort S · breaks no · tracked no · checked yes (SP7)
The first split is always one level at half the thickness, so a long panel becomes two equally long boards. "Split to fit…" is disabled without a library stock, although the command works with the machine's travel alone. Start with the lines the app can already suggest, and offer "Fit the machine's travel". `src/renderer/src/modes/design/split-view.ts:136` · 08

### SP9 · The suggestion counts on a turned piece, but the plan does not turn it

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
Export refuses safely, but does not mention that turning would help. Turn the setup, or name the setting in the message. · 08

### SP10 · Nothing helps to choose between splitting and tiling

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked no
A long part shows only "exceeds the travel". Offer both ways in one message. · 08

### SP12 · False warnings on good splits

sev 4 · gate: alpha · effort S · breaks no · tracked no · checked yes (sliver)
Any 18 mm board with a 10 mm margin is called a sliver, because its thickness is compared with twice the margin. Once UXD-10 corrects the margin, this warning appears on every such split, so fix both together. `src/core/design/split/findings.ts:501` · 08

### SP6 · SP15 · Pieces cannot share one board or differ from each other

sev 4 · gate: later · effort L · breaks yes, but mechanical · tracked PF8 · checked no
Each piece needs its own blank, clamping and zero. Tabs can be changed only for all pieces together. Both become possible once a plan can place several parts. · 08

### SP11 · SP14 · Joint layout and assembled view

sev 3 · gate: later · effort M · breaks no · tracked no · checked no
One feature near the line removes the whole finger or lap joint. No view shows the joined result. The advice of 09 to extend splitting no further applies. · 08

## 8. Features after the alpha

### FT2 · Copies can move and mirror but never turn

sev 5 · gate: later · effort M · breaks no · tracked D30 ("much later") · checked no
Slots or numbers round a centre must be drawn one by one. The need is common enough to move forward. Use the same angle field as placed copies. · 09

### FT3 · There is no V-carving

sev 4 · gate: later · effort L · breaks no · tracked Stage 8 · checked no
Classic signs and sharp inlays cannot be made. It is the one feature that all three compared programs have. First item after 0.7; list it openly as missing. · 09

### FT7 · FT11 · Open lines cannot be repeated or offset; whole features and parts cannot be duplicated

sev 3 · gate: later · effort M each · breaks no · tracked no · checked no
A ruler needs fifty separate paths, and a variant of a part means copying the project. Duplicating a part is the cheapest useful step. · 09

### 09 "Cut, merge or hide" (no id) · Take out or freeze what nobody uses

sev 3 · gate: alpha · effort S · breaks yes for one command argument · tracked DF693 · checked no
Remove the hidden "Stop and start next". Fold decorative facing and brush options into one closed group. Add no more pattern generators, decorative finishes or split joints. Chamfer against edge break is in [formats](formats.md). · 09

## 9. Files, versions and the stable copy

### EX1 · DIR13 · An older app silently deletes data it does not know

sev 8 · gate: breaking-window (first item) · effort M · breaks yes (the rule for files) · tracked no · checked yes
Unknown fields in most records are dropped on opening, and the next save writes the file without them. The older app would also calculate without them. The first released reader decides this and cannot be repaired later. Refuse unknown fields and values as "made by a newer version", and raise the file version for every addition. `src/core/project/layout.ts`, `src/core/design/part.dto.ts` · 16, 00

### EX2 · Newer files are called "earlier" and offered for discarding

sev 7 · gate: before-DFYSM · effort S–M · breaks no · tracked no · checked yes
A file with a higher version is refused safely, but with an unclear text. A file of the same version with unknown content is offered for "Discard and start fresh". The version is read only after the list of files, so some newer files fail before it. Read the version first, give "newer" its own text, and never offer a reset for it. `src/main/persistence/archive.ts:480`, `src/renderer/src/messages/project.ts:107` · 16
Done, but for a file of the same version with unknown content: nothing in it tells a newer file from an old one ([persistence.md](../../architecture/persistence.md#open)); it needs version 2 (stage 4).

### EX4 · Two installed versions overwrite each other's saves

sev 7 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
The lock lives in each app's own data folder, and saving does not look whether the file changed on disk. The checksum needed for this is already stored. Compare it and ask. `src/main/persistence/storage.ts:512` · 16
Done: a save compares first and asks ([persistence.md](../../architecture/persistence.md#changed-on-disk-ex4)).

### EX6 · A renamed copy of the app would still use the main app's data

sev 7 · gate: before-DFYSM · effort M · breaks no · tracked no · checked yes
The data folder of the CLI and the agent connection is a fixed name, independent of the product name. Put name, folders, menu entry and agent names in one place and build DFYSM from it. `src/main/persistence/paths.ts:26` · 16
Done: `package.json` is the one place, for the app, the CLI, the agent connection and the scripts ([packaging.md](../../conventions/packaging.md#app-identity)). DFYSM itself is not built.

### EX3 · EX7 · Migrations are not connected to the documents

sev 6 · gate: alpha · effort M–L · breaks no · tracked no · checked yes (EX7 suspected)
The runner exists, but a step sees only the manifest and its result is thrown away; the library has no plan at all. Connect it for projects, the library copies inside them and the library, and prove it with one trivial step. Each step must also recompute or void the stored hashes it affects. Keep one real project per release as a test, and fail the checks when a saved shape changes without a new version. The "no migrations" rule in CLAUDE.md must be lifted by the user first. `src/core/project/layout.ts:189`, `src/main/library/fs-storage.ts:189` · 16

### EX5 · One bad value resets all settings, including machine measurements

sev 6 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
Any invalid entry loads the defaults, and the next change overwrites the file. Calibration and bed maps are lost with it. Fall back per field and keep the unreadable file as a copy. Moving the measurements to their own file can follow. `src/main/settings/store.ts:47` · 16
Done: per field, and per entry in lists and tables; the file is kept and the user told ([persistence.md](../../architecture/persistence.md#files-that-cannot-be-read)). The measurements stay in the settings file.

### EX12 · An unreadable run record is deleted

sev 5 · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes
After a crash and an app update, the data for resuming the cut may be removed, with only a log entry. Keep the files and tell the user. `src/main/persistence/run-journal.ts:104` · 16
Done: moved aside and told, the pending soft limit and spindle settings too ([persistence.md](../../architecture/persistence.md#files-that-cannot-be-read)).

### EX14 · Electron and the geometry kernel need a fixed update step

sev 4 · gate: public · effort S per release · breaks no · tracked no · checked no
The app opens files from strangers once it is public, so browser fixes matter. Make the update part of each release. · 16

### DIR11 · EX15 (conversion part) · Left-over roughing fields in the design types

sev 2, trivial · gate: breaking-window · effort S–M · breaks no in practice · tracked no · checked yes
These fields are removed whenever a project loads, so files saved now should not hold them. Delete the conversion with file version 2 and keep the internal fields out of the saved type. `src/core/project/roughing-drop.ts` · 00, 16

## 10. Development process (first batch; it speeds up all others)

The common scale measures harm to users, so these rows rank low on it by definition. They are kept because of the measured loss of time: agents spend about 60 % of their running time on tests or waiting.

### DP3 · Three of four merges conflict, nearly always in the version number or the plan tables

sev 2 (internal; do first) · gate: before-DFYSM · effort S · breaks no · tracked no · checked yes (the hook)
Take the version bump out of the commit hook, and show the commit hash in builds (DU11). Subagents report their plan rows, and the main session writes them once per batch. `.githooks/pre-commit` · 14

### DP1 · DP2 · DP5 · Full test suites run here, at the same time, and again in CI

sev 2 (internal; do first) · gate: before-DFYSM · effort S–M · breaks no · tracked DF855, DF872 (symptoms) · checked yes (`heavy` has no queue; CI can be started on a branch)
Overload makes tests slow and makes some fail, which leads to reruns. Agents run only targeted tests; the merge branch must pass CI before main moves. Add a queue for the full suites that still run here, and rerun failed files once, listing "failed twice" apart. · 14

### DP4 · Agents wait by polling, and each poll is a full model call

sev 2 (internal; do first) · gate: before-DFYSM · effort S · breaks no · tracked no · checked no
One script that starts a job, blocks and prints a short result; no fixed `sleep` in agent prompts. · 14

### DP10 · Leftover worktrees, branches and temporary files

sev 2 (internal) · gate: before-DFYSM · effort S · breaks no · tracked no · checked in part (44 worktrees)
Old copies fill memory-backed storage and slow the machine. Remove merged and clean ones by script, and look at the four doubtful folders first. · 14

### DP7 · Agents pay for long documents

sev 2 (internal) · gate: alpha · effort L · breaks no · tracked no · checked no
The plan tables and the state file are the most read files. Shorten them together with the plan clean-up (PL2 and PL3 in 10). · 14

### DP6 · DP8 · No supported way to run core code, compare programs or take a screenshot

sev 2 (internal) · gate: alpha · effort M · breaks no · tracked DF1241 (one symptom) · checked no
Half of the sessions wrote throwaway tests into `src`. Add a small set of developer scripts with the first stage that needs them. The comparison of exported programs between two builds is also the main safety net for the model change. · 14

### DP9 · DP12 · DP14 · EX11 (rule only) · Small repairs to checks

sev 2, trivial · gate: alpha · effort S each · breaks no · tracked no · checked yes (DP9, DP12)
One format cache per checkout. No full CI for changes to documents only, and no cancelling on main. The hook runs only the affected tests. A check that forbids new import cycles. · 14, 16

### DP11 · A few test files hold most of the unit time

sev 2 (internal) · gate: later · effort M · breaks no · tracked DF872 (part) · checked no
Shorten the 25 longest and keep the full safety sweeps in a nightly run. · 14

## Dropped

- SL13: a thin strip where a slope runs out through the bottom; under 3, and already reported by the app.
- AD10: adaptive on a whole face; a documented non-goal with a workaround.
- AD11: fixed settings are right; only the parameter table and the status of `proposal-adaptive-clearing.md` need a correction, with the document work.
- DP13: splitting large files; it causes few conflicts, so do it only where the model change rewrites them.
- FT13: threads; the user's decision of 2026-12-15, and tapping by hand covers it.
- EX8: a place for extensions; nothing writes there yet, and it can be added later once EX1 is fixed.
- EX9: a new tool type or operation touches many files; internal, due when the first one is planned.
- EX10: a second controller; postponed on purpose until somebody owns one.
- Parts of kept rows: EX11 (untangling the core; only the rule against new cycles is kept), EX15 (names of stickout and inch, see [formats](formats.md)).
