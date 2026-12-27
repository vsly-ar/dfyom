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

### DF906

Found with DF690 (2026-12-18): after DF690 a status push still re-renders every visible component that reads the whole `status` (about 40 `useRun((s) => s.status)`; the Run inspector, the 3D view's scene, the closed Start run? dialog, which computes its checks per push): about 150 ms a render in a window slowed 6×, now paced (half the window's time) but still the DRO's lag there (up to ~0.7 s). Narrow them to the fields they show; CI's DRO lag 3.2 s (run 50419585094), so `run-slow-frames` bounds the DRO at 5 s until this is done

Partly done 2026-12-26 (with PF4): the closed Start run? dialog no longer computes per push and the path search no longer walks the whole remaining path. Measured on a 42-pocket sheet, slowed 3×, over 10 s: frames 70 → 134 and 142, longest wait for a push 288 → 152 and 110 ms, DRO lag about 0.55 → 0.25 s; Feed hold and Stop reached main within 10 ms before and after, so PF4's 1.9 to 3.0 s was not reproduced. Left: about 70 readers of the whole `status` in 49 files (counted by search, shares not measured); narrow those always on screen first: `RunInspector`, `useRunScene`, `RunNavigator`. The 5 s bound stays until then.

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

### DF1475

User 2026-12-26 (Telegram, "for later, not important right now"). The fields of Quick cuts get the dropdown adjustments that other fields have.

Doc: [run.md](../../modes/run.md)

### DF1476

User 2026-12-26 (Telegram, "for later, not important right now"). Set the work position to a typed value where the spindle stands, for example in a dialog that opens with a click on "Work" in the Position panel. Today "=0" sets an axis to zero only, and a click on a value opens Go to.

Doc: [run-goto.md](../../modes/run-goto.md)

### DF1477

User 2026-12-26 (Telegram, "for later, not important right now"). For work at the machine with a wireless keyboard, away from the PC. Today Run has keys for start, stop, go to zero, probe Z and home, besides jogging. Which actions, and which keys are safe to press by accident, is to be decided first.

Doc: [ui.md § App hotkeys](../../conventions/ui.md#app-hotkeys-df677)

### DF1478

User 2026-12-26 (Telegram, "for later, not important right now"). The Position panel shows for example 9.999 where 10 is meant. Not looked into yet. Supposed cause: the machine position and the work offset are each rounded to 0.001 in the reports, and the work position is their difference. A real difference, such as a motor step that does not fall on the value, must stay visible.

Doc: [run-v0.1.md](../../modes/run-v0.1.md)

### DF1479

User 2026-12-26 (Telegram, "for later, not important right now"). An empty coordinate shows an error. It should keep the current value: 33 / 25 / empty does not move Z.

Doc: [run-goto.md](../../modes/run-goto.md)

### DF1480

User 2026-12-26 (Telegram, "for later, not important right now"). After the first automatic scan and after Refresh, the port last used by the current machine should be selected when it is there. The user has to refresh and open the list to see whether it has appeared. `portChoice` (`run-store.ts`, DF363) is meant to do this: find out first why it does not for the user, for example an adapter without a serial number that comes back under another path.

Doc: [run-machine.md](../../modes/run-machine.md)

### DF1481

User 2026-12-26 (Telegram, "for later, not important right now"). After an edit of a machine in the Library, Run says that the library machine differs and offers only Update library machine, which undoes the edit. Offer the other direction too: write the library's values to the controller, through the checks, backup, confirmation and read-back of the settings write. That write exists in Run › Machine settings (DF233), one typed value at a time; the user knew only the Console, so its place needs a look as well.

Doc: [run-machine.md § Library machine differs](../../modes/run-machine.md#library-machine-differs-df264), [run-grbl-settings.md](../../modes/run-grbl-settings.md)

### DF1488

From reading the code with DF1483 (2026-12-26), not tried: on a controller built with parking, an open door lifts Z. At an M0 whose prompt has not shown yet, the position then looks as if the program had not arrived, and Resume could pass the M0. Parking is off in standard GRBL, and the emulator does not model it.

Doc: [run.md § A pause that meets a program pause](../../modes/run.md#a-pause-that-meets-a-program-pause-df683)

### DF1497

Quick cuts: with no machine chosen no spindle limit applies, so Suggest feeds gave a 1 mm tool 97 021 rpm. The automatic fill waits for a machine since UXR13; the button does not. Refuse, or say that no limit is known. Found with UXR13 (2026-12-26).

### DF1499

SF8 shows in Start run? how far the program goes below the stock, for untilted setups only. Also untested: that it stays silent for an air pass.

### DF1500

Seen while testing the Run items of alpha stage 2 (2026-12-26), not investigated.

### DF1502

Measured 2026-12-27 after PF3: this is work outside the export; the first opening takes 5 s. DF1435 (the export blocks the main process) is related.

### X1

The lid through DFYOM's serial sender ([Exit criteria](../archive/hardening-plan.md#exit-criteria)), measured against the drawing; dated note

M1–M6, X0
