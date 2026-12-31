# Backlog details: Run

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#run) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: the machine and the run. Do not link here from other docs: a finished item leaves this file.

## Items

### DF172

Tool setter TS4: checks on the real machine ([run-tool-setter-outline.md](../../modes/run-tool-setter-outline.md)); R5–R8 ideas later

Before: [log](../archive/log-2026-12.md#df172-part).

### DF226

Run operations RO6: air cut with a skip and a resume on the real machine

Before: [log](../archive/log-2026-12.md#df226-part).

### DF227

Simulation SM9 (holder in the run simulation)

Before: [log](../archive/log-2026-12.md#df227-part).

### DF232

Axis calibration with a linear scale: on hold until the scale arrives ([proposal](../proposal-dro-calibration.md))

Before: [log](../archive/log-2026-12.md#df232-part).

### DF711

Found with the [air pass](../../modes/run-air-pass.md): a setup change starts the next setup's cut directly, so no air pass is offered for the second setup there (Cancel, then Start run? on the setup offers it)

### DF801

Found with DF718: after a start at a line, an air pass never offers Keep this tool ([run-air-pass.md](../../modes/run-air-pass.md#keep-this-tool-ap2)). The lead-in now names its Z reference, so the waits after it could offer it

### DF992

User (TG #1129): run only one operation or pass: a mode beside Air pass when a run starts, with a list of the current setup's operations. Design: [proposal-run-one-operation.md](../proposal-run-one-operation.md) (accepted, RNQ1–RNQ3 taken as recommended 2026-12-29)

User again, 2026-12-29 (TG #1477): in a tool or setup change and when stopped, a right click on a pass in the list offers "Run this alone".

"Run this alone" by right click, and recommended answers to RNQ1–RNQ3: [proposal-run-screen.md § 5](../proposal-run-screen.md#5-run-this-alone).

### DF1444

Found in alpha 1c (SF6, 2026-12-26): it shows both "The line starts in the material at Z -1.500", the level at the line, and "Not known to be cut … Z −2.000", the level the tool goes on to. Recommended: one notice. The older one and the lead-in steps also write a hyphen for the minus sign.

Doc: [run-operations.md](../../modes/run-operations.md#a-start-in-uncut-stock-sf6)

### DF1449

Seen in the app tests of DF1252 (2026-12-26), not investigated: held late in a pocket, the progress read 77 % after it had reached 85 %, and 88 % after 97 %; at 30 % it did not go back. It may run ahead on long lines.

Doc: [run-operations.md](../../modes/run-operations.md)

### DF1473

Found with SF1 (2026-12-26). Programs lift in machine coordinates at each stop and say so in the header. For a machine without homing the lift would have to be in work coordinates.

Doc: [grbl.md](../../architecture/grbl.md#tool-change-position-hardening-df169)

### DF1488

From reading the code with DF1483 (2026-12-26), not tried: on a controller built with parking, an open door lifts Z. At an M0 whose prompt has not shown yet, the position then looks as if the program had not arrived, and Resume could pass the M0. Parking is off in standard GRBL, and the emulator does not model it.

Doc: [run.md § A pause that meets a program pause](../../modes/run.md#a-pause-that-meets-a-program-pause-df683)

### DF1499

SF8 shows in Start run? how far the program goes below the stock, for untilted setups only. Also untested: that it stays silent for an air pass.

### DF1500

Seen while testing the Run items of alpha stage 2 (2026-12-26), not investigated.

### DF1506

Follows DF1478. For the user to choose: as now (rec), two decimals with the full value on hover, or work position reports of the controller (`$10=0`, which DFYOM refuses today).

### DF1516

To find the stop line, about 0.24 s at 41 copies (estimated). Found with DF1502.

### DF1517

Found with DF1514 (2026-12-27). The machine host dies with the main process (measured 0.1 s), so nobody sends the jog cancel; by reading, a held jog then runs to the travel edge. Not tried on a real port.

Direction: send a hold as short queued jogs instead of one long one.

### DF1566

Left from DF1532 (2026-12-27): the top of a bar is a line, not a face: touch plate, probing and work zero need their own way. Until then no program for a bar is exported.

### DF1574

Row "Target".

### DF1575

Its `tipHeight` check reckons as if Z0 were on the stock top.

### DF1576

Slot floors on a plane are not offered as Z0. The air pass of a plan with a tilted setup lifts higher than needed after a facing (safe, only slower). Quick cuts on a floor zero are refused; they could count their travel from the stock top.

### DF1577

`usePlanScene` makes new placement and frame objects at each playback frame. Measure the cost first.

### DF1582

After a start at a line in a tilted setup Run still says "below the stock top" (the lead-in has no tilt header). A touch-off spot stored without a surface shows only "No flat surface".

### DF1601

DF1595 shades the edges of a shallow cut in the normal simulated stock. The coarser stock of the software renderer and the mesh of a tilted stock do not have it. Its cost on a weak GPU is not measured either.

### DF1623

Compare now checks both since DF1608. Seen 2026-12-28.

### DF1645

The tool-change window covers the place of contact in the view (left open from DF1634).

### DF1651

User wish, 2026-12-28 (TG #1453): a button in the [Go to](../../modes/run-goto.md) dialog that picks the target in the 3D view the way the Coordinates tool does, with its snapping to points of interest. X and Y only: Z stays as typed.

Recommendation: reuse the snapping of the Coordinates tool in Run (`useRunCoordinates.ts`). The dialog steps aside while picking; a click fills in X and Y and brings it back, Escape brings it back unchanged. Picking only fills the fields: the machine moves on the dialog's own button and with its checks, never on the click in the view. Write it into run-goto.md first; check which zero the fields count from.

### DF1653

`endedRecord` in `src/core/run/launch.ts` takes `finished` of a stopped run from its operation record (the executing estimate), not from the planner bound that [cut-state.md](../../modes/cut-state.md#implementation-c2) prescribes, so the offer may list one operation more after a restart. By reading, it cannot list uncut material: the estimate is a lower bound, at most a line off on the emulator, and an operation ends with its retract. The estimate is not measured on the real machine.

### DF1654

`interruptedLaunch` in `src/core/run/launch.ts` lists an operation cut in sections twice in `lastRun.operations`, so `resumeChanges` may say that the operations were reordered. Found by reading the code with DF1650, not reproduced.

### DF1659

After "The machine lost power" the marks that run already made in Design stay: automatic ones of a run to its end, or accepted offers ([run-recovery.md](../../modes/run-recovery.md#what-a-run-cut-before-the-power-went-df1652)). The operator must find them alone. Recommended: the dialog lists that run's marks, with "Unmark".

### DF1662

GRBL lines have no checksum. If the link drops characters, a jog can run with another number (`Z-0.1` read as `Z-01`): the position shown is true, the move is wrong. Found by reading with DF1660, never seen. Decide after DF1663 shows whether characters are lost at all; a first step is to compare where a jog ends with where it was sent, and to say so when they differ.

### DF1663

Four jogs on the real machine were never answered (one on 2026-12-25, three on 2026-12-28); since DF1660 that no longer closes the connection, but the cause is not known. Goal: the connection holds on a busy computer.

Known: the port is a ch341 behind a USB hub; reports kept coming, so the app read on time; the kernel log says nothing; no fault found in our accounting. A loaded computer is a suspicion only: test jobs ran nearly all the time the machine was connected. DF1660's log tells whether the machine moved (`motion`), and counts damaged reports. On 2026-12-29 the user's build without DF1660 stayed connected through a day of runs and repeated jogs while our test jobs were paused: the user finds the disconnects gone, which speaks for the load as cause. Next: read those logs, then load a computer with a spare controller or a serial loopback, never the user's machine at work.

### DF1667

While the floating Jog panel is open, `G` and `Ctrl/Cmd+G` do nothing, because the panel counts as a dialog. Found with DF1661. Decide whether the panel should count for these keys.

### DF1673

User, 2026-12-29 (TG #1476): a quick cut "Anchor mark": a shallow mark (0.2 mm by default) at exact coordinates, typically the work zero, without a move in X or Y, with the current or a chosen tool. In Calibration, to check X and Y zero later (after homing again): cut (opens quick cuts with it chosen), go to it, and adjust the work zero from here after jogging onto the mark. The project keeps the mark's coordinates.

Design: [proposal-run-screen.md](../proposal-run-screen.md).

### DF1674

Built in RS1 to RS4 of [proposal-run-screen.md](../proposal-run-screen.md#9-slices) ([log](../archive/log-2026-12.md#df1674-part)). `e2e/run-active.e2e.ts` passes, and the screenshots at 1280 × 720 and 1920 × 1080 were looked at (2026-12-30). Corrected after them: the Connection chip in an alarm, the pass list's height, the sidebar's own scrolling, facts shown twice, cut override values ([run-layout.md](../../modes/run-layout.md#the-active-run-df1674)). The =0 buttons are yellow (the user, TG #1500, Q250). Left: the full e2e run with the other branches.

### DF1675

Built: the confirmation and its button, RS7 ([Z0 confirmed](../../modes/run.md#z0-confirmed-df1675), [log](../archive/log-2026-12.md#df1675-part)). Left, RS8: set a tool as current, offer to skip the tool change, and the questions it replaces ([proposal-run-screen.md](../proposal-run-screen.md#4-the-current-tool-and-its-z-zero)). RS8 changes when a real cut starts without a wait: a review of its own and a try on scrap first.

### DF1679

Until the reset the status keeps `homed` and the confirmed alignment step, though the position is no longer sure. Found with DF1669, by reading. Also check: "Align in the Run panel" may open another setup's panel while a setup change waits.

### DF1727

Found by the review of DF1692, 2026-12-30. The [ledger](../../modes/run-operations.md#a-floor-the-run-has-cut) can't tell three histories from a piece that only this plan cut, so a run names and drives to a spot on a floor that another cut has lowered. Probe Z asks there ([only a run of a new piece goes down unasked](../../modes/run-operations.md#a-wait-away-from-its-spot)); who says yes without looking gets a Z0 that is too low.

- "New piece" said by mistake and the run stopped before it cut, then "Same": 3 mm. Keep the old ledger until the run of the new piece cuts.
- An earlier run of the plan was zeroed too low in Z, so the facing of this one cuts air: 2 mm. Remember the lowest Z0 that the piece was cut at.
- One setup was cut at two X/Y zeros, then the other setup runs: 19 mm measured by review 8, not reproduced by the test (its part has the spot clear of both cuts). Two zeros in one setup: not known. To reproduce, on the default stock (100 × 60 × 20):
  1. Design: a pocket on `stock.top`, centre 25/30, 16 × 30, depth 19.5; a facing on `stock.bottom`, 1 mm; a drilling on `stock.bottom` at 85/12, Ø 6, flat, depth 4. The bottom is setup 1, the pocket setup 2.
  2. Lay the stock for setup 2, set the X zero 25 mm further (+X) and run setup 2 as "New piece" to its end.
  3. Set the X zero back 25 mm and run setup 2 again with "Same".
  4. Lay setup 1 and run it with "Same": its drill waits at X50 Y30 on "Facing 1 floor", over the misplaced pocket. Yes there gives a Z0 19.00 mm too low.

Its size: `commands.floor-sequences.test.ts` counts such spots in its drawn sequences (`spotWrong`, with `DFYOM_FLOOR_SEQUENCES`). In 750 of them 4 of the 286 spots named in runs that ask were wrong; it asked at each.

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
