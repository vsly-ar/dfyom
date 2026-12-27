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

### DF1513

Only the key's release ends it; a dongle whose keyboard is out of range or empty may send none, and the jog runs to the travel edge or the jog guard. Try it away from obstacles. A limit for a hold by key is the user's choice. Found with DF1477 (2026-12-27).

### DF1514

The machine host waits for the window to end the jog, and nothing watches the window (no `render-process-gone`, no renewal). Found by reading with DF1477 (2026-12-27).

### DF1516

To find the stop line, about 0.24 s at 41 copies (estimated). Found with DF1502.

### DF1517

Found with DF1514 (2026-12-27). The machine host dies with the main process (measured 0.1 s), so nobody sends the jog cancel; by reading, a held jog then runs to the travel edge. Not tried on a real port.

Direction: send a hold as short queued jogs instead of one long one.

### DF1518

User, 2026-12-27: Alt+1 to 7 the jog steps, Alt+8 the two tool diameter steps in turn, Alt+9 the custom step (held 2.5 s: edit it, Enter confirms and leaves the field), Alt+- and Alt+= the jog feed, Alt+Shift+X/Y/Z set the work zero, Ctrl+Shift+X/Y/Z go to it; Alt+0 stays. Replaces the smaller and larger step keys of DF1477.

Ctrl+Shift+Z is Redo elsewhere: in Run it moves Z, in a text field it stays the field's.

### DF1519

User, 2026-12-27: make the buttons that set a work zero orange, to tell them from →0.

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
