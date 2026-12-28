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

### DF1645

The tool-change window covers the place of contact in the view (left open from DF1634).

### DF1653

`endedRecord` in `src/core/run/launch.ts` takes `finished` of a stopped run from its operation record (the executing estimate), not from the planner bound that [cut-state.md](../../modes/cut-state.md#implementation-c2) prescribes, so the offer may list one operation more after a restart. By reading, it cannot list uncut material: the estimate is a lower bound, at most a line off on the emulator, and an operation ends with its retract. The estimate is not measured on the real machine.

### DF1654

`interruptedLaunch` in `src/core/run/launch.ts` lists an operation cut in sections twice in `lastRun.operations`, so `resumeChanges` may say that the operations were reordered. Found by reading the code with DF1650, not reproduced.

### DF1658

Work area calibration can see a limit switch up to about 200 ms late; its back-off and its rapid feed allow 100 ms (`SEEK_LATENCY_MS`). Cause: when the regular status poll (every 200 ms) is still unanswered, `freshStatus` in `src/core/run/grbl/sender.ts` sends no `?` of its own, does not accept that poll's answer, and so waits for the next regular poll. The axis goes further onto the switch than planned, with hard limits off, and the calibration can end with "still pressed after backing off". Found by reading the code, not reproduced on its own. Recommended: ask again as soon as the outstanding answer is in; test it on fake timers with a poll outstanding.

It probably also explains why the DF780 test in `src/core/run/host/reconnect.test.ts` ("leaves a real one alone") mostly fails when run alone (7 of 8 on 2026-12-28): at 5× on real timers it bears about 175 ms of machine time, 35 ms on the clock. A stall of the computer does the same (DF431), so move that test to fake timers too.

### DF1659

After "The machine lost power" the marks that run already made in Design stay: automatic ones of a run to its end, or accepted offers ([run-recovery.md](../../modes/run-recovery.md#what-a-run-cut-before-the-power-went-df1652)). The operator must find them alone. Recommended: the dialog lists that run's marks, with "Unmark".

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
