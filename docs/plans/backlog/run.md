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

### DF693

"Stop and start next" (DF226 RO4) is off and hidden since 2026-12-13 (user: "not that useful in practice"): bring it back or remove the code ([design](../../modes/run-operations.md#stop-this-operation-and-start-the-next))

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

### DF1551

After "Start at line 76 where it stopped" the note reads "From the start of pass 2 of Pocket 1 (line 76), where it stopped", though the pass starts at line 74. Only the text is wrong: the start line is the chosen one. Seen 2026-12-27 in `run-recovery-launch.e2e.ts`; `StopNote` in `src/renderer/src/modes/run/StartAt.tsx`.

### DF1557

`liftFile` works out one lift as if every tool were zeroed on the stock top. A tool zeroed on a surface 3 mm down ran 1 mm into the stock with the spindle off (virtual machine, 2026-12-27); Keep this tool in such a file does the same to the next tool.

### DF1558

The machine host starts with zero level 0 although G54 Z is still on the surface the last run used. A tool setter re-zero then came out 3 mm too low (virtual machine, 2026-12-27); from reading, Quick cuts, Go to and the outline trace take the stock top from the same value.

### DF1566

Left from DF1532 (2026-12-27): the top of a bar is a line, not a face: touch plate, probing and work zero need their own way. Until then no program for a bar is exported.

### DF1569

Measured 2026-12-27 with `e2e/run-slow-frames.e2e.ts` (DF690: a window slowed 6 times, 300 ms frames): 11 to 13 frames in 10 s in most runs, but 4 or 5 in 2 of 11, on `main` and on the alpha branch; then the position lags by up to 8.7 s and the test fails. In the measured failure the window still answered a round trip in 436 ms; Feed hold and Stop were not reached. Find what the long frames do, and whether a real slow computer has them.

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
