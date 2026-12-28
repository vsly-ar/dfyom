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

User (TG #1129): run only one operation or pass: a mode beside Air pass when a run starts, with a list of the current setup's operations. Design: [proposal-run-one-operation.md](../proposal-run-one-operation.md) (draft, RNQ1–RNQ3 open)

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

### DF1628

A new run starts with a drill while Z was set with the end mill that is still in: the wait says "Z set before the start" and "Z is already right" goes on without a question. The drill went 11.4 mm through the bottom. The app knows which tool the zero was set with. Found 2026-12-28 in the trial run of an interrupted job.

### DF1629

Stopped in the outline, the finished pocket made 2 mm deeper: Run still ticks it as done, Resume starts at the outline, and starts without the tick "Everything before this start is cut". The note names operations not known to be finished, not that one of them changed. The part ended 2 mm short. Found 2026-12-28 in the trial run of an interrupted job.

### DF1630

X zero set 20 mm off moves the placement in the plan with a small "Placement moved"; Start run? shows nothing. The right zero set after it gives "X off by 18.593 mm". The drawn clamps move with the zero, so the simulation shows no collision. Found 2026-12-28 in the trial run of an interrupted job.

### DF1631

Run and the label in the view show the drill and its stickout while the end mill is in the spindle; the clamp guard may reckon with it. Found 2026-12-28 in the trial run of an interrupted job.

### DF1632

By design no journal is written in a simulation (run-recovery.md), so after a restart nothing is left of the run. Neither the app nor its help says so. Found 2026-12-28 in the trial run of an interrupted job.

### DF1633

At the tool wait of a start or resume a zero 9 mm off was taken without a note; at a tool change the note comes from 5 mm (DF1217). Found 2026-12-28 in the trial run of an interrupted job.

### DF1634

Jog Z+ by 50 near the top does nothing instead of going up to the limit; the tool-change window covers the place of contact in the view; "Go to the last position?" says the bit goes up first, its steps are across, then down; an error shows a raw id ("planOp-538499d5…"). Found 2026-12-28 in the trial run of an interrupted job.

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
