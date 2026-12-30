# Hardening: the backlog of open items

Status: accepted (the living list; its plan of November 2026 is [closed](archive/hardening-plan.md)) · Order of work: [next.md](next.md) · Last updated: 2026-12-26

**Open items only**, one line each: id, severity, area, gate, what is wrong. The id links to the detail (cause, cases, recommendation), kept once per area in [backlog/](backlog/). Done items are in the [log](#the-log). The [docs lint](../../scripts/docs-lint.mjs) checks this page in `npm test`, or alone with `node scripts/docs-lint.mjs`: complete rows, ids used once, details that exist, nothing done left here, and the sizes (next.md 6 KB, this page and each area 40 KB, a row 260 characters).

## Feedback rule

User decision 2026-12-13. **Feedback is planned before it is built.**

1. **Record.** Every finding or wish gets a row with its [severity](#severity). No code yet, however small it is.
2. **Plan.** Propose a place: a stage of [alpha.md](alpha.md) or [next.md](next.md), "later", or "drop" with the reason. Tell the user in one line; the user can move it. Related items go into one batch.
3. **Build** when its stage comes, docs first as usual: a failing test before the fix where possible.

**Urgent is the only exception, and only the user calls it:** the user says it is urgent or that it blocks the cutting they are doing now. Then it is fixed at once, ahead of the current stage, and the app is reinstalled the same day if it is not open (`npm run install:local`, [packaging.md](../conventions/packaging.md)).

If a finding could hurt the machine, the workpiece or data and the user did not call it urgent, ask "Is this urgent?" and keep working on the current stage meanwhile. A break caused by work in progress (red CI, a regression not yet released) belongs to that work and is fixed with it.

## Severity

| Value | Meaning                                                              |
| ----- | -------------------------------------------------------------------- |
| S1    | Blocks the golden path, or risks the machine or data                 |
| S2    | Wrong result, or confusing with a workaround                         |
| S3    | Polish                                                               |
| S4    | Minor: noticed, no harm                                              |
| S?    | Never rated; only for rows from before 2026-12-26 (up to DF1435, KI) |

## Gate

When the item is due, then after a comma what it waits for. The first word is one of:

- **alpha 0–7**: that stage of [alpha.md](alpha.md).
- **stage 0c–9**: that stage of [next.md](next.md), after the alpha.
- **machine**: needs the real machine. **check**: built, needs a person's look. **decision**: needs the user's answer.
- **open**: no stage yet. **any**: fits into any batch. **later**, **on request**, **blocked**.

## Add a row

1. Get the id: `node scripts/docs-lint.mjs --next-id` (`--next-id 5` for a block of five). It is one above every id the docs name. Branches that work side by side agree on blocks; the check finds an id used twice after the merge.
2. Add one line to its area below, sorted by id, with an empty line around it.
3. Add `### DF…` with the text to `backlog/<area>.md`, also sorted by id.

From other docs link to this page with the id in the link text, never to `backlog/`: details leave when they are done.

## Finish a row

1. Delete its line here.
2. Move its `### DF…` block to the top of `## Entries` in this month's log and add a last paragraph `done YYYY-MM-DD: what was done, tests` (or `closed` or `dropped`, with the reason).
3. If a part is left, keep the row, shorten its detail to the rest, and head the log entry `### DF… (part)`; or give the rest a new id.

A new month gets a new file `archive/log-YYYY-MM.md`; add it to [the log](#the-log). To change a row's stage, change its gate here, nowhere else.

## Open items

### Design

- [DF91](backlog/design.md#df91) · S2 · Design · machine · Split parts 4b: hand fit of the joint coupon and the puzzle joint; 4f: laps at crossings and on shape lines (later)

- [DF92](backlog/design.md#df92) · S3 · Design · later · Patterns: grooves, special generators, structure read-out, size gradients; a real cut

- [DF126](backlog/design.md#df126) · S3 · Design · on request · Clones mirror M3

- [DF147](backlog/design.md#df147) · S2 · Design · check, waits on the user · Look at the simple Line in the installed app

- [DF802](backlog/design.md#df802) · S3 · Design · any · The shape picker's "Used by N" does not count Lines

- [DF815](backlog/design.md#df815) · S? · Design · any · The help article on formulas gives an example that design fields refuse

- [DF874](backlog/design.md#df874) · S? · Design · open · A profile of several outlines marks only its first outline's tab tops and findings

- [DF1264](backlog/design.md#df1264) · S? · Design · stage 4a, parked · SVG artwork for engraving and laser etching

- [DF1266](backlog/design.md#df1266) · S? · Design · stage 4a, parked · An SVG element hidden by a class is imported

- [DF1333](backlog/design.md#df1333) · S4 · Design · open · Bodies imported as one group cannot be fitted or turned again as a whole

- [DF1371](backlog/design.md#df1371) · S? · Design · stage 4a, later · Tabs for a pattern's Outline cut through

- [DF1409](backlog/design.md#df1409) · S3 · Design · later · Compare still takes more CPU than before DF1398 on some parts

- [DF1414](backlog/design.md#df1414) · S3 · Design · open · One step that puts a spot on the centre of every selected hole

- [DF1416](backlog/design.md#df1416) · S4 · Design · open · The geometry knows no spot and reads it as a drill point at depth 0

- [DF1420](backlog/design.md#df1420) · S2 · Design · later · The solid library can return a wrong solid without an error at a film

- [DF1421](backlog/design.md#df1421) · S3 · Design · later · A part with an edge of more than two faces changes when Compare reads its mesh

- [DF1423](backlog/design.md#df1423) · S3 · Design · later · Compare reports a match although the reference has a closed hollow inside

- [DF1453](backlog/design.md#df1453) · S3 · Design · later · A copy's cut on a user plane outside its outline gives no keep-out box

- [DF1454](backlog/design.md#df1454) · S3 · Design · later · Parts nested into each other's bounding boxes are refused

- [DF1459](backlog/design.md#df1459) · S3 · Design · later · The disabled "Split part…" entry shows its normal tooltip beside the reason

- [DF1467](backlog/design.md#df1467) · S3 · Design · later · Recreate keeps rows ticked that cut less than 0.1 mm³ into the model

- [DF1472](backlog/design.md#df1472) · S3 · Design · later · The outline mismatch check covers only unturned rectangles

- [DF1474](backlog/design.md#df1474) · S2 · Design · later · A new part on a shared stock starts on top of the first when it does not fit beside it

- [DF1493](backlog/design.md#df1493) · S3 · Design · later · The default margin of a split does not know the outline's slot

- [DF1494](backlog/design.md#df1494) · S3 · Design · later · Compare can miss a difference when an open reference mesh lacks part of its top faces

- [DF1520](backlog/design.md#df1520) · S3 · Design · later · A reference mesh with T-junctions reads as open

- [DF1522](backlog/design.md#df1522) · S4 · Design · later · Sharp inside corner findings count corners in the waste

- [DF1524](backlog/design.md#df1524) · S4 · Design · later · DXF import does not report overlaps that become a hole

- [DF1544](backlog/design.md#df1544) · S3 · Design · later · Designing 20 parts with copies on one stock is slow

- [DF1547](backlog/design.md#df1547) · S4 · Design · later · Detached pieces of an old framed split get no warning

- [DF1554](backlog/design.md#df1554) · S4 · Design · later · Features near the hinge of a plane are refused though they fit

- [DF1555](backlog/design.md#df1555) · S4 · Design · later · Clones mirrored about another Clones follow it one command late

- [DF1556](backlog/design.md#df1556) · S4 · Design · later · Carry a facing of an area over to the pieces of a split

- [DF1619](backlog/design.md#df1619) · S4 · Design · later · Two gaps in the match with the model

- [DF1622](backlog/design.md#df1622) · S4 · Design · later · A new item from a side view goes on the top face

- [DF1642](backlog/design.md#df1642) · S4 · Design · later · Small things around slopes and splitting

- [DF1648](backlog/design.md#df1648) · S4 · Design · later · Tab positions of a split part are dropped on its pieces

- [U8](backlog/design.md#u8) · S? · Design · open · Grid row end (zigzag-last cell): keep or change

- [KI4](backlog/design.md#ki4) · S? · Design · later · Align a named shape to the reference; rotation and fillet handles; point-to-edge measure

- [KI5](backlog/design.md#ki5) · S? · Design · later, if the user's SVGs fail · SVG import: quadratic fill repair, `use` and `<style>`

- [KI11](backlog/design.md#ki11) · S? · Design · later · Engraved patterns: Vine at its defaults reports a merge

### Plan

- [DF146](backlog/plan.md#df146) · S2 · Plan · check, waits on the user · Look at clone groups in the installed app

- [DF184](backlog/plan.md#df184) · S2 · Plan · machine · The first real tiled cut (jewellery box)

- [DF198](backlog/plan.md#df198) · S3 · Plan · machine · Bed holes BH9: the pattern measured, a plan placed from holes, bolted and cut

- [DF259](backlog/plan.md#df259) · S1 · Plan · check, waits on the user · Look at the clipped facing in the installed app

- [DF281](backlog/plan.md#df281) · S2 · Plan · later · A part as a fixture for another part; needs a doc

- [DF892](backlog/plan.md#df892) · S? · Plan · stage 7 · Stock size apart from part size; PF7 is done, PF8 later

- [DF920](backlog/plan.md#df920) · S3 · Plan · stage 6 · A finding's subject is link-styled text

- [DF923](backlog/plan.md#df923) · S4 · Plan · stage 6 · The Simulation panel's Show group is a column of ten switches

- [DF924](backlog/plan.md#df924) · S3 · Plan · stage 6 · The inspector's property grid clips labels and values

- [DF927](backlog/plan.md#df927) · S? · Plan · stage 7 · A plan of several parts takes a changed, run-marked unit whole, not its difference

- [DF928](backlog/plan.md#df928) · S? · Plan · later · No filter or grouping by part in a plan of several parts

- [DF929](backlog/plan.md#df929) · S? · Plan · stage 7 · A reference is not compared with a plan of several parts

- [DF967](backlog/plan.md#df967) · S3 · Plan · later · Design and Plan disagree about a hole deeper than any drill reaches

- [DF973](backlog/plan.md#df973) · S4 · Plan · later · False corner warning on a frame side that opens into the waste

- [DF1100](backlog/plan.md#df1100) · S3 · Plan · stage 2 · "Finishing pass rubs" ignores an entered speed or feed in wood and plastic

- [DF1239](backlog/plan.md#df1239) · S3 · Plan · open · A finalized plan's passes cannot be marked as cut

- [DF1240](backlog/plan.md#df1240) · S4 · Plan · open, waits on a real case · Skin, laser, tiled and combined passes cannot be marked as cut

- [DF1250](backlog/plan.md#df1250) · S? · Plan · stage 3 · The tool list and tool-change count hold the run of a pass that cuts nothing

- [DF1323](backlog/plan.md#df1323) · S4 · Plan · later, after the test cut (DF1044) · Should the slower-than-offset note say that a higher load would win?

- [DF1369](backlog/plan.md#df1369) · S4 · Plan · later, not planned · A long Z from text runs past the inspector's right edge

- [DF1400](backlog/plan.md#df1400) · S? · Plan · later · The touch-off spot of a pass with its own tool cannot be chosen in a later tile

- [DF1401](backlog/plan.md#df1401) · S? · Plan · later · "In process" draws necks, corners and tilted tiles as cut

- [DF1441](backlog/plan.md#df1441) · S3 · Plan · later · A plan draws every V groove at 60°

- [DF1443](backlog/plan.md#df1443) · S3 · Plan · later · `optimize-job` does not compare its programs with the design

- [DF1447](backlog/plan.md#df1447) · S3 · Plan · later · A drill's entered peck depth is not compared with a suggestion

- [DF1456](backlog/plan.md#df1456) · S3 · Plan · later · Cuts left out of a split piece are told only in Design

- [DF1466](backlog/plan.md#df1466) · S3 · Plan · later · A tile mark may fall in the cut slot with a large tool

- [DF1469](backlog/plan.md#df1469) · S2 · Plan · later · The plan knows only the frame of a part it leaves out

- [DF1471](backlog/plan.md#df1471) · S3 · Plan · later · "Part cut free" in Plan has no way to the tabs

- [DF1515](backlog/plan.md#df1515) · S3 · Plan · later · Plan has its own copy of the held-toolpaths logic

- [DF1540](backlog/plan.md#df1540) · S4 · Plan · later · HSS end mills have no feeds data

- [DF1546](backlog/plan.md#df1546) · S3 · Plan · later · The first selection of a drilling after opening takes 1.1 s at 41 copies

- [DF1550](backlog/plan.md#df1550) · S4 · Plan · later · Editing a note during Optimize ends the search

- [DF1553](backlog/plan.md#df1553) · S3 · Plan · later · A layer joint past the block is refused at export as a travel collision

- [DF1560](backlog/plan.md#df1560) · S4 · Plan · later · Region by region as the default between thick walls

- [DF1567](backlog/plan.md#df1567) · S3 · Plan · later · Holding and turning a round bar

- [DF1568](backlog/plan.md#df1568) · S4 · Plan · later · Round bar: what the interface still treats as a box

- [DF1597](backlog/plan.md#df1597) · S3 · Plan · alpha 6 · The default speed in plywood is far below the range of a router

- [DF1602](backlog/plan.md#df1602) · S4 · Plan · later · The Adjust popover covers the fields below it

- [DF1609](backlog/plan.md#df1609) · S4 · Plan · later · No advice when the second side is hard to hold

- [DF1625](backlog/plan.md#df1625) · S3 · Plan · later · A pattern of 2000 cells takes 36 s to generate

- [DF1646](backlog/plan.md#df1646) · S4 · Plan · later · A grouped "Past the travel" card has no ways out

- [DF1672](backlog/plan.md#df1672) · S2 · Plan · alpha 6, being built · Applying plan changes and rebuilding toolpaths freezes the app

- [U6](backlog/plan.md#u6) · S? · Plan · machine, after a wood cut · Defaults reviewed against the first real cuts: wood feeds, stepdown, tabs, chamfer feeds

- [U7](backlog/plan.md#u7) · S? · Plan · later, only if the user minds · A second Flat 6 run on the lid costs a manual tool change

- [KI3](backlog/plan.md#ki3) · S? · Plan · later · No in-process stock; plan-only edits lost on rebuild; ghost of the current part

- [KI7](backlog/plan.md#ki7) · S? · Plan · later · The export estimate is 9–16 % under the virtual run

### Toolpaths

- [DF401](backlog/toolpaths.md#df401) · S3 · Toolpaths · machine, needs a real cut · Feed by engagement on ramps, helices, the offset fallback and wide Lines

- [DF402](backlog/toolpaths.md#df402) · S3 · Toolpaths · later · Pocket walls raised on straight light stretches

- [DF416](backlog/toolpaths.md#df416) · S4 · Toolpaths · later, when a part has it · Air-cut trimming at a through cut seen from the other face

- [DF417](backlog/toolpaths.md#df417) · S4 · Toolpaths · later, when a part has it · Air-cut trimming for side setups

- [DF418](backlog/toolpaths.md#df418) · S4 · Toolpaths · later · Trim the remaining passes; one trim shared with adaptive

- [DF715](backlog/toolpaths.md#df715) · S3 · Toolpaths · later, when a real part needs it · A rim across a step is refused for every tool

- [DF716](backlog/toolpaths.md#df716) · S3 · Toolpaths · later, when a real part needs it · A fillet across a slope leaves a step on its uphill side

- [DF905](backlog/toolpaths.md#df905) · S? · Toolpaths · stage 6 · Step layers on slopes: feed rating, Add margin's search, grid allowance

- [DF934](backlog/toolpaths.md#df934) · S? · Toolpaths · later, measured · Adaptive's air at cutting feed at the heads of its passes

- [DF969](backlog/toolpaths.md#df969) · S3 · Toolpaths · later · A slot at an angle to the part frame leaves its end's corners in the part

- [DF985](backlog/toolpaths.md#df985) · S? · Toolpaths · stage 2, design accepted · More side entry and steady engagement where the stock allows

- [DF1000](backlog/toolpaths.md#df1000) · S4 · Toolpaths · later · A framed pocket stays closed at the frame wherever tabs hold the part

- [DF1001](backlog/toolpaths.md#df1001) · S4 · Toolpaths · later · A region facing without a frame runs rows off the stock in air

- [DF1031](backlog/toolpaths.md#df1031) · S? · Toolpaths · stage 2, measured · Side passes' low returns turn up and down their legs instead of the air in front

- [DF1040](backlog/toolpaths.md#df1040) · S2 · Toolpaths · later · Trochoidal passes in closed channels between D and 2 D

- [DF1044](backlog/toolpaths.md#df1044) · S2 · Toolpaths · machine · The adaptive test cut (AC3t), before adaptive is the default

- [DF1050](backlog/toolpaths.md#df1050) · S2 · Toolpaths · machine, waits on the user's run · The time model is checked only at aluminium feeds: a pace check at wood feeds

- [DF1060](backlog/toolpaths.md#df1060) · S3 · Toolpaths · machine, after DF1044 · A follow-up test cut at 100 and 120 % if 80 % is clean

- [DF1081](backlog/toolpaths.md#df1081) · S4 · Toolpaths · later · A pocket open into the waste far from the stock's edge enters its rings inside

- [DF1082](backlog/toolpaths.md#df1082) · S4 · Toolpaths · later · The pieces of a rest across an earlier cut still helix in the metal

- [DF1086](backlog/toolpaths.md#df1086) · S3 · Toolpaths · later · Tabs over a sloped floor cut from the other face end thicker than set

- [DF1154](backlog/toolpaths.md#df1154) · S? · Toolpaths · stage 2a · OP5: depth, width, entry and order by time for flat pockets, facings and rests

- [DF1156](backlog/toolpaths.md#df1156) · S? · Toolpaths · stage 2a, after the test cut (DF1044) · OP7: side passes that cut both ways

- [DF1159](backlog/toolpaths.md#df1159) · S? · Toolpaths · stage 2a · The time estimate behind a slope's stepdown and stepover is off by 0.3–1.7

- [DF1208](backlog/toolpaths.md#df1208) · S3 · Toolpaths · open · Small plans with a sloped pocket generate slower because of rival toolpaths

- [DF1301](backlog/toolpaths.md#df1301) · S? · Toolpaths · later · A hole's own countersink and mouths on user planes have no edges in the evaluation

- [DF1313](backlog/toolpaths.md#df1313) · S? · Toolpaths · later · A fillet made larger after a run cut it is cut in full again

- [DF1345](backlog/toolpaths.md#df1345) · S3 · Toolpaths · later · A bevel wider than the gap to a wall is cut only on straight, level stretches

- [DF1353](backlog/toolpaths.md#df1353) · S3 · Toolpaths · open, low priority, waits on the user for the order · The notes' trials compare equal pockets each on their own

- [DF1355](backlog/toolpaths.md#df1355) · S? · Toolpaths · stage 0c · Decorative facing patterns: built; the user's tries on scrap are left

- [DF1367](backlog/toolpaths.md#df1367) · S? · Toolpaths · stage 0c · A soft polishing point as a tool for perlage

- [DF1368](backlog/toolpaths.md#df1368) · S4 · Toolpaths · stage 0c, only when the user has one · Other brushes: tapered, cup and small wire wheels

- [DF1413](backlog/toolpaths.md#df1413) · S3 · Toolpaths · later · A 3 mm bevel is refused in a new plan but exported as a recut

- [DF1417](backlog/toolpaths.md#df1417) · S3 · Toolpaths · later · A whole edge a little wider than the V-bit's radius is refused with short flutes

- [DF1427](backlog/toolpaths.md#df1427) · S? · Toolpaths · stage 2a · Rings wider than half the tool clear rectangles and circles sooner; the default does not know the outline

- [DF1428](backlog/toolpaths.md#df1428) · S? · Toolpaths · stage 2a · Choose the entry by time: a ramp is sooner than the helix in some pockets

- [DF1429](backlog/toolpaths.md#df1429) · S? · Toolpaths · stage 2a · The automatic clearing stays offset where adaptive is quicker

- [DF1437](backlog/toolpaths.md#df1437) · S3 · Toolpaths · open · Bevels beside stock an earlier operation left are refused, not planned around

- [DF1438](backlog/toolpaths.md#df1438) · S3 · Toolpaths · open · A refusal beside a slope no tool fits says that a later operation cuts it

- [DF1446](backlog/toolpaths.md#df1446) · S3 · Toolpaths · later · A tight pocket keeps its preset's stepdown in metal

- [DF1460](backlog/toolpaths.md#df1460) · S3 · Toolpaths · later · Touching slopes are cleared one by one, which leaves a fin between them

- [DF1464](backlog/toolpaths.md#df1464) · S3 · Toolpaths · later · A sloped facing leaves the ball a deep sliver where a closed side meets the stock's edge

- [DF1468](backlog/toolpaths.md#df1468) · S3 · Toolpaths · later · The shank check is slow where many pockets are much deeper than the flutes

- [DF1470](backlog/toolpaths.md#df1470) · S3 · Toolpaths · later · Report the near-touch defect of the 2D library upstream

- [DF1492](backlog/toolpaths.md#df1492) · S3 · Toolpaths · later · The post at the end of a valley is told, not removed

- [DF1495](backlog/toolpaths.md#df1495) · S3 · Toolpaths · later · A rim chamfer on a sloped pocket that starts at its surface cuts nothing

- [DF1496](backlog/toolpaths.md#df1496) · S3 · Toolpaths · later · A tapered ball stays its full shank radius off a wall that rises only a little over the slope

- [DF1670](backlog/toolpaths.md#df1670) · S1 · Toolpaths · alpha 6, being built · A chamfer on several top edges cut into a pocket floor, with no finding

- [DF1671](backlog/toolpaths.md#df1671) · S1 · Toolpaths · alpha 6, being built · A chamfer shown in the 3D model was mostly not cut

- [DF1677](backlog/toolpaths.md#df1677) · S3 · Toolpaths · alpha 6, design first · Sloped tabs, on by default

- [DF1678](backlog/toolpaths.md#df1678) · S2 · Toolpaths · alpha 6, design first · Metal: open the profile right through beside each tab before the break-through

- [KI1](backlog/toolpaths.md#ki1) · S? · Toolpaths · machine, watched in real cuts · Chamfer feeds have no published chart; the power check over-estimates cone cuts

- [KI2](backlog/toolpaths.md#ki2) · S? · Toolpaths · later · `dwell` strategy for plunged chamfers

- [KI9](backlog/toolpaths.md#ki9) · S? · Toolpaths · later · Edge chamfers E4a: corner lift, patches and bounds with mitres

- [KI10](backlog/toolpaths.md#ki10) · S? · Toolpaths · later · Edge chamfers E4b: circular through edges, tab gaps, flip alignment against the width

- [KI12](backlog/toolpaths.md#ki12) · S? · Toolpaths · later · `leadRadius` strategy parameter

- [KI14](backlog/toolpaths.md#ki14) · S? · Toolpaths · open · The air feed left on DF246 and DF249 is no band decision (SM-7's exit)

- [KI15](backlog/toolpaths.md#ki15) · S? · Toolpaths · open · A recut has no pass that reads the true stock (SM-8)

### Run

- [DF172](backlog/run.md#df172) · S3 · Run · machine · Tool setter TS4: checks on the real machine; R5–R8 ideas later

- [DF226](backlog/run.md#df226) · S3 · Run · alpha 6, on the machine · Air cut with a skip and a resume on the real machine (RO6)

- [DF227](backlog/run.md#df227) · S3 · Run · on request · The holder in the run simulation (SM9)

- [DF232](backlog/run.md#df232) · S3 · Run · blocked, waits on the linear scale · Axis calibration with a linear scale

- [DF711](backlog/run.md#df711) · S? · Run · any · No air pass is offered for the second setup at a setup change

- [DF801](backlog/run.md#df801) · S3 · Run · any · After a start at a line, an air pass never offers Keep this tool

- [DF992](backlog/run.md#df992) · S? · Run · alpha 6, design drafted · Run only one operation or pass

- [DF1444](backlog/run.md#df1444) · S3 · Run · later · Start at a line inside a cut shows two warnings about the same plunge

- [DF1449](backlog/run.md#df1449) · S3 · Run · later · The progress of an operation can go back when the run is held

- [DF1473](backlog/run.md#df1473) · S3 · Run · later · No machine setting for a machine that does not home

- [DF1488](backlog/run.md#df1488) · S3 · Run · later · A safety door that lifts Z (GRBL parking) could hide the prompt of an M0

- [DF1499](backlog/run.md#df1499) · S3 · Run · later · The depth below the stock is not shown for tilted setups

- [DF1500](backlog/run.md#df1500) · S3 · Run · later · Progress read after a feed hold is lower than the value that triggered it

- [DF1506](backlog/run.md#df1506) · S3 · Run · open · How the Position panel shows the last digit

- [DF1516](backlog/run.md#df1516) · S3 · Run · later · After a stopped run "Start run?" scans the program once more

- [DF1517](backlog/run.md#df1517) · S2 · Run · later · A held jog goes on when the app's main process dies

- [DF1566](backlog/run.md#df1566) · S3 · Run · later · Zero and probing on a round bar

- [DF1574](backlog/run.md#df1574) · S4 · Run · later · A long serial port path runs past its column in Pre-flight

- [DF1575](backlog/run.md#df1575) · S3 · Run · later · The laser test's tip height ignores the surface Z0 is on

- [DF1576](backlog/run.md#df1576) · S4 · Run · later · Heights and floors on a tilted plane could be used better

- [DF1577](backlog/run.md#df1577) · S4 · Run · later · The plan scene builds its placement again at every frame

- [DF1582](backlog/run.md#df1582) · S4 · Run · later · Two places on a tilted plane still name the surface poorly

- [DF1601](backlog/run.md#df1601) · S4 · Run · later · The edge shading of shallow cuts is missing in two views

- [DF1623](backlog/run.md#df1623) · S4 · Run · later · The live Deviation colours ignore the length of a tab and the depth of an aid

- [DF1645](backlog/run.md#df1645) · S4 · Run · later · Small things in the tool-change window

- [DF1649](backlog/run.md#df1649) · S3 · Run · alpha 6 · A start the machine refuses drops the last run's program from the gCode panel

- [DF1650](backlog/run.md#df1650) · S3 · Run · alpha 6 · After a crash the last run lacks what it finished

- [DF1651](backlog/run.md#df1651) · S3 · Run · alpha 6 · Go to: pick X and Y in the view, snapping as the Coordinates tool does

- [DF1662](backlog/run.md#df1662) · S2 · Run · alpha 6 · A character lost on the serial line could change a number in a jog

- [DF1663](backlog/run.md#df1663) · S1 · Run · alpha 6 · The controller's answer to a jog gets lost, cause unknown

- [DF1665](backlog/run.md#df1665) · S2 · Run · alpha 6 · The start windows don't show that they are checking: it looks like the run can't start

- [DF1667](backlog/run.md#df1667) · S4 · Run · alpha 6 · G and Ctrl/Cmd+G don't open Go to while the floating Jog panel is open

- [DF1668](backlog/run.md#df1668) · S1 · Run · alpha 6, being built · A sleep key puts the computer to sleep during a run

- [DF1669](backlog/run.md#df1669) · S2 · Run · alpha 6, being built · Resuming after an alarm is held up by the alignment

- [DF1673](backlog/run.md#df1673) · S3 · Run · alpha 6, design first · Anchor mark: a shallow mark to find X and Y zero again

- [DF1674](backlog/run.md#df1674) · S3 · Run · alpha 6, design first · Active run state, and the panels of Run in a better order

- [DF1675](backlog/run.md#df1675) · S2 · Run · alpha 6, design first · Set the current tool and confirm its Z0, to skip a needless tool change

- [DF1676](backlog/run.md#df1676) · S3 · Run · alpha 6, design first · Quick slots: switch between machine and work coordinates

- [DF1679](backlog/run.md#df1679) · S3 · Run · alpha 6 · Right after a hard limit the status still says homed

- [DF1680](backlog/run.md#df1680) · S1 · Run · alpha 6 · A calibration that loses its reports leaves the limits off

- [DF1681](backlog/run.md#df1681) · S2 · Run · alpha 6 · The calibration may go 20 mm past a switch by rapid

- [DF1682](backlog/run.md#df1682) · S2 · Run · alpha 6 · Limits that are off are not mentioned at a connect

- [X1](backlog/run.md#x1) · S? · Run · machine · The lid cut through DFYOM's serial sender, measured against the drawing

### Laser

- [DF234](backlog/laser.md#df234) · S3 · Laser · stage 4, on the machine · Laser: the first marks, measured and tried on the user's machine

- [DF781](backlog/laser.md#df781) · S? · Laser · stage 4 · External laser files do not run

- [DF784](backlog/laser.md#df784) · S? · Laser · stage 4 · An exported program run as a file names its laser marks by their first line

- [DF790](backlog/laser.md#df790) · S? · Laser · stage 4, when a job needs it · No laser marks, lines or fills on tiled or tilted setups

- [DF791](backlog/laser.md#df791) · S? · Laser · stage 4, waits on the module mounted and measured · The library has no size of the laser module and the spindle body

- [DF821](backlog/laser.md#df821) · S? · Laser · stage 4 · A restart before Save loses the laser calibration's last test

- [DF822](backlog/laser.md#df822) · S? · Laser · stage 4 · The Focus and Grid tests do not switch an air assist on

- [DF823](backlog/laser.md#df823) · S? · Laser · stage 4, waits on the module mounted · The distance between the module's pointer and its beam is not known

- [DF833](backlog/laser.md#df833) · S? · Laser · stage 4 · The module check reads the link into an operation at its end only

- [DF834](backlog/laser.md#df834) · S? · Laser · stage 4 · A setup that mills nothing reads as toolless in two places

- [DF835](backlog/laser.md#df835) · S? · Laser · stage 4 · A text cannot be marked

- [DF836](backlog/laser.md#df836) · S? · Laser · stage 4 · The Laser chip is missing on two Add mark buttons

- [DF837](backlog/laser.md#df837) · S? · Laser · stage 4 · Design's 3D view draws a filled mark as its outline only

- [DF838](backlog/laser.md#df838) · S? · Laser · stage 4, when a job needs it · Marks across a split level, on user planes and side faces are not tested

- [DF853](backlog/laser.md#df853) · S? · Laser · stage 4 · A plan of laser marks only shows the No tools notice

- [DF1267](backlog/laser.md#df1267) · S? · Laser · stage 4a, parked · Laser paths go out as short straight lines, not arcs

### App

- [DF37](backlog/app.md#df37) · S? · App · later · Machine types (router, fixed gantry, mill) that affect rigidity; a simplified 3D machine

- [DF186](backlog/app.md#df186) · S3 · App · decision, waits on the user · Code mode C7: re-measure after the default listing is decided (CQ9; paid runs); C6 later

- [DF701](backlog/app.md#df701) · S? · App · stage 9, waits on a design · Materials engine: built-in material presets as a starting point for beginners

- [DF839](backlog/app.md#df839) · S? · App · stage 4 · `tools/list` has 0.68 K of room left

- [DF1105](backlog/app.md#df1105) · S3 · App · open · The simulation tasks' inputs still strip keys they do not list

- [DF1176](backlog/app.md#df1176) · S? · App · alpha 0 · Design commands and one evaluation step exceed their speed budgets

- [DF1219](backlog/app.md#df1219) · S? · App · open, DF1260 first, then DF1263 · An edit in Plan mode of a large project keeps the main process busy

- [DF1251](backlog/app.md#df1251) · S4 · App · open · Pointer coordinates on a through hole's rim once read the bottom rim

- [DF1260](backlog/app.md#df1260) · S? · App · open, with DF1219 · KE4: commands evaluate plain records; about 0.5 s of work left per clamp move

- [DF1263](backlog/app.md#df1263) · S? · App · open, after DF1260 · KE7: a worker with a project copy; an ADR first

- [DF1328](backlog/app.md#df1328) · S3 · App · open, with DF1219 · The first findings of an opened plan search every touch-off spot on the main thread

- [DF1432](backlog/app.md#df1432) · S3 · App · open, with DF1263 · Findings asked for while toolpaths generate block the main thread

- [DF1442](backlog/app.md#df1442) · S3 · App · open · The tools/list budget has 23 characters left

- [DF1489](backlog/app.md#df1489) · S3 · App · later · The save history cannot be opened or restored in the app

- [DF1490](backlog/app.md#df1490) · S3 · App · open · Settings a version does not know are dropped at its next write

- [DF1491](backlog/app.md#df1491) · S3 · App · later · `dfyom tools | head` ends with a stack trace

- [DF1535](backlog/app.md#df1535) · S3 · App · alpha 6 · The app speaks English only

- [DF1543](backlog/app.md#df1543) · S4 · App · later · Settings worth adding

- [DF1549](backlog/app.md#df1549) · S4 · App · later · Lists do not mark what has a note

- [DF1559](backlog/app.md#df1559) · S4 · App · later · Menus and popovers may take the focus back late

- [DF1561](backlog/app.md#df1561) · S4 · App · later · More unit tests reach the 15 s limit on a busy machine

- [DF1579](backlog/app.md#df1579) · S4 · App · later · Warning codes are not one shared list

- [DF1580](backlog/app.md#df1580) · S4 · App · later · Other one-shot CLI results are still full

- [DF1590](backlog/app.md#df1590) · S3 · App · later · No command compares two programs or plans

- [DF1647](backlog/app.md#df1647) · S3 · App · alpha 6 · A failed check may still name the wrong reason outside the export

- [U9](backlog/app.md#u9) · S? · App · stage 6 · Design review in one batch for the S3 findings and U1–U8 visuals

- [KI6](backlog/app.md#ki6) · S? · App · later · Rotated reference's conservative box; ghost mesh copy and edges on the renderer

- [KI8](backlog/app.md#ki8) · S? · App · later, if hit · Stale lock after sleep, a crashed lock's retry, library changes by another instance

- [KI13](backlog/app.md#ki13) · S? · App · later · Plan checks are in English with canonical units

- [KI16](backlog/app.md#ki16) · S? · App · open, waits on the user · The tri-dexel sweep costs 4–5 times the Z family alone

### Tests

- [DF855](backlog/tests.md#df855) · S? · Tests · stage 6 · `ViewportDock.test.tsx` fails under load: the `status` element is not found

- [DF872](backlog/tests.md#df872) · S? · Tests · stage 6 · The heaviest core tests near the 60 s timeout fail under load

- [DF1241](backlog/tests.md#df1241) · S4 · Tests · open · The dock tabs e2e test fails when run with `DFYOM_SHOTS`

- [DF1448](backlog/tests.md#df1448) · S3 · Tests · any · No check finds a mocked module in a test that T1 runs without isolation

- [DF1498](backlog/tests.md#df1498) · S3 · Tests · later · No app test for a zero of another setup after a reconnect or a gCode file

- [DF1523](backlog/tests.md#df1523) · S3 · Tests · later · The commit hook does not name the heavy tests it skips

- [DF1617](backlog/tests.md#df1617) · S4 · Tests · later · The slow window test depends on the load of the computer

- [DF1657](backlog/tests.md#df1657) · S4 · Tests · alpha 6 · A joints test comes close to its time limit

- [DF1666](backlog/tests.md#df1666) · S4 · Tests · alpha 6 · The test windows run outside the memory and CPU limits of the test jobs

- [1.3](backlog/tests.md#13) · S? · Tests · check, waits on the user's review · Real-machine row and section of testing.md drafted, not reviewed

- [X3](backlog/tests.md#x3) · S? · Tests · open, after X1 · Health runs: docs to `implemented` and the closing of the hardening plan

## The log

One file per month, newest first: [2026-12](archive/log-2026-12.md), [2026-11](archive/log-2026-11.md). To find an item: `grep -rn "### DF123" docs/plans`. History besides it: the [closed parts of this plan](archive/hardening-plan.md) and the [stages up to the alpha](archive/stages-2026-12.md).
