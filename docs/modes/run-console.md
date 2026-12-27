# Run: Console

Status: accepted (2026-12-22; hardening [DF1205](../plans/archive/log-2026-12.md#df1205), the user: "add a "Console" to the Run mode to communicate with the controller in g-codes"). **CO1 accepted by delegation and built 2026-12-22** ([leftover offsets](run-machine.md#leftover-offsets-df1205)); **CO2–CO4 accepted by delegation 2026-12-22, all recommendations included; CO2 to CO4 built the same day** · Rules it amends: [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine), [§ 2](run.md#2-who-may-command-a-real-connection-q50), [Q52](../plans/archive/hardening-plan.md), [run-machine.md § Scope](run-machine.md#scope), [run-grbl-settings.md § Goals and not goals](run-grbl-settings.md#goals-and-not-goals) · Where: a tab of Run's dock ([run-layout.md](run-layout.md)) · Sender and emulator: [grbl.md](../architecture/grbl.md)

One line to the controller, its answer, and the app knowing afterwards what changed. In CNC terms this is **MDI** (manual data input).

## Problem

There is no way to ask the controller something or give it a command the app has no button for: read `$#` or `$I`, move to an exact place, clear a `G92`, try a coolant output. Q52 left it out on purpose, for three risks this design answers:

1. **A typed line moves the machine or its zero** with none of the checks the app's buttons make.
2. **It leaves state behind** (`G91`, `G20`, `G55`, `G92`, `M3`) that later moves inherit.
3. **The app's own picture goes stale:** homed, work zero, spindle, settings.

## What exists

| Piece                                                                                                                       | Where                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Send one line, get its replies; refused while a program streams and in a critical alarm; line length and characters checked | `command`, `preflight` in [`grbl/sender.ts`](../../src/core/run/grbl/sender.ts)                                  |
| Read back `$$`, `$G`, `$#`, a fresh status                                                                                  | `readSettings`, `readModes`, `readWorkZero`, `freshStatus`, same file                                            |
| Parse a line from a given modal state into moves                                                                            | `parseBlock` in [`emulator/gcode.ts`](../../src/core/run/grbl/emulator/gcode.ts), used for files too             |
| Travel and workholding checks of a move                                                                                     | [`grbl/envelope.ts`](../../src/core/run/grbl/envelope.ts), [`guarded-jog.ts`](../../src/core/run/guarded-jog.ts) |
| Settings write: catalogue check, backup, confirmation, read-back                                                            | [run-grbl-settings.md](run-grbl-settings.md)                                                                     |
| Home, unlock, spindle, work zero, hold, resume, reset                                                                       | the host's actions, [`host/protocol.ts`](../../src/core/run/host/protocol.ts)                                    |
| Modes put back after a probe                                                                                                | `modalRestore` in [`probe-cycle.ts`](../../src/core/run/probe-cycle.ts)                                          |

**Closed by CO1, console or not:** a run's start compared G54 with the zero the program was checked for (`workZeroChanged`), but no one looked at `G92` or the tool length offset. Now both block a run, a zero and a probe until cleared: [leftover offsets](run-machine.md#leftover-offsets-df1205).

## Design

- **CO-A: one line at a time, only when the machine is still.** Idle, or Alarm for the lines GRBL takes there. Never during a run, a tool-change wait, a probe, a calibration, a jog or homing. The next line waits until the last one's motion has ended and the state is read.
- **CO-B: every line is classified before it is sent** ([below](#classes)), by a pure function. What it cannot classify is refused, not sent.
- **CO-C: motion, zero, spindle and settings lines are named first,** then sent by a second Enter: "X 10 → 60", "Work zero Z −3.2", "Spindle on 12 000". Reads go out at once.
- **CO-D: the state is read again after each line,** and what is left behind is shown. Modes are put back by themselves before the app's next own action; offsets (`G92`, `G43.1`) are not: a run, a zero or a probe is refused while one is active (`workOffsetActive`), with **Clear** as the fix.
- **CO-E: where the app has a guarded way, the line takes it.** `$H`, `$X`, `$n=`, `M3`/`M5` and `G10 L20 P1` call the action the button calls, with its checks and its bookkeeping.

Alternatives, not chosen: a raw pass-through with a warning (the three risks stay); reads only (half the request; it is the first slice instead); a list of ready commands in place of a text field (not a console); each line's modes undone at once (typing `G91`, then `X10`, would not work as everywhere else).

### Classes

| Class       | Lines                                                                                                    | What happens                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read        | `$` `$$` `$#` `$G` `$I` `$N`, `?`                                                                        | Sent at once; also in Alarm                                                                                                                                                                |
| Modes       | `G17`–`G19` `G20` `G21` `G54`–`G59` `G90` `G91` `G94` `G40` `G61` `G80` `F` `S` `G4` (≤ 60 s) `M2` `M30` | Sent at once; leftovers shown                                                                                                                                                              |
| Motion      | `G0`–`G3`, `G53`, `$J=`, bare axis words                                                                 | End point worked out from `$G` and the position; travel and workholding checked as for a jog; named. A feed move with the spindle off says so. Not homed: only incremental moves, as a jog |
| Zero        | `G10 L2`/`L20`, `G92`, `G92.1`–`G92.3`, `G43.1`, `G49`                                                   | Named with the old and the new value                                                                                                                                                       |
| Spindle     | `M3` `M4` `M5` `M7` `M8` `M9`                                                                            | On: named, and the manual spindle of [RV1](run-machine.md#spindle-while-jogging-rv1). In laser mode (`$32=1`) turning on is refused: the laser has its own steps                           |
| Settings    | `$n=v`                                                                                                   | [`run.settings.write`](run-grbl-settings.md#the-write): its checks, warnings, backup and read-back; named and confirmed in the Console's row (old → new), not in its dialog                |
| Own command | `$H`, `$HX`…, `$X`                                                                                       | The app's Home and Unlock, named and confirmed in the Console's row                                                                                                                        |
| Real time   | `!`, `~` alone on the line                                                                               | The app's hold and resume. Reset is the Stop and Reset buttons, never typed                                                                                                                |
| Refused     | `$RST`, `$Nn=`, `$I=`, `$C`, `$SLP`, `G28`/`G30` and `.1`, `G38.x`, `M0`, `M1`, `M6`, anything unknown   | With one reason each: erases settings; runs at every reset; check mode and sleep are states the app does not follow; stored positions; the Probing tab; waits for a resume                 |

A line with several words takes every class it has; the strictest rule wins, and all effects are named (`G91 G0 X10 M3 S8000`).

### Checked twice

The first Enter asks the host, which sends nothing yet: it works the effects out ([in the host](#in-the-host)) on `$G`, `$#` and a status read now and answers with them (`consoleConfirm`). The second Enter carries them back; the host works them out again on a new read and sends only if they are the same (`consoleChanged` otherwise: shown again). What needs no reading (`$H`, `$X`, `$n=`) shows while the user types.

### In the host

The host decides; the renderer's and the command's reading are only for the operator. One action, `console`, in [`host/console.ts`](../../src/core/run/host/console.ts):

1. The text is classified again. What goes to the port is the classifier's own text (comments and spaces gone, upper case), never the typed one.
2. The connection is taken for the line **before anything is awaited** (`Connection.console`): a second line is refused `consoleBusy`, a jog, zero, probe or run `run.busy`. The other way round, a line is refused while any app action runs (`consoleBusy`) and from the moment a run's checks begin until it ends, tool-change waits included (`consoleRunning`). Stop, Reset, hold and the overrides always pass.
3. After a hard or soft limit: `consoleReset`. A fresh status that is not Idle or Alarm: `consoleNotIdle`.
4. The effects are worked out on that state and compared with the confirmed ones: `consoleConfirm`, or `consoleChanged` when they differ.
5. Stopped meanwhile: `op.aborted`, nothing sent. Else the line goes out, and its answer comes back. `M3` and `M4` are first run as Run's Spindle on (its range, override at 100 %, spin-up time), then the line itself.
6. The state is read again ([after a line](#after-a-line)).

What GRBL would refuse is refused before it is sent (`consoleError`, by the emulator's own parser on the controller's modes). Also refused: `M3` against a spindle turning the other way, `M3` without a speed, a G54 zero while `G92` or a tool length is active (`workOffsetActive`, as Set zero). `$n=v` is the one line the host refuses for good (`consoleOwn`): the write needs the library's backup, so the command runs `run.settings.write` itself.

`error:n` is an answer (`error: { code, text }`), not a failure of the command. `!`, `~` and `?` skip the queue and the lock, but not the run check.

### Ways around the classes

| Typed                                                                                   | What happens                                                                                 |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Several commands in a line (`G91G0X10M3`)                                               | Every word is classed; one unknown or refused word refuses the line; all effects are named   |
| An offset and a move in one line (`G92 X0 G0 Y5`)                                       | Refused: which position the move means depends on the order inside GRBL                      |
| Comments `(…)` and `;`                                                                  | Removed first, as GRBL does, and not sent; a bracket without its pair is refused (`G0 X1 (`) |
| Lower case, spaces inside words (`g 0 x 1 0`)                                           | Read as GRBL reads them (`G0X10`), and sent in that form                                     |
| Block delete `/`                                                                        | Refused: GRBL ignores the `/` and runs the rest                                              |
| Line numbers `N10`                                                                      | Taken out; `$N0=` is refused                                                                 |
| `?` `!` `~` inside a line, `0x18`, `0x80`–`0xFF`, other control or non-ASCII characters | Refused: GRBL acts on those bytes wherever they stand                                        |
| Several lines (`\n`, `\r`, U+0085, U+2028)                                              | Refused; the field refuses the paste instead of joining it                                   |
| Over GRBL's line buffer                                                                 | Refused: GRBL would run the part that fitted                                                 |
| `G01`, `G1.0`, `X+.5`, `1e3`                                                            | Numbers are read as GRBL reads them; an exponent is refused                                  |
| A run started in another window while the effects are on screen                         | The second Enter is refused (`consoleRunning`)                                               |
| The machine changed between the two Enters                                              | `consoleChanged`: the new effects are shown and need their own Enter                         |
| An agent or the CLI with ready-made `effects`                                           | `permission.denied` on a real connection before the host sees it                             |

### After a line

| Read   | Always?       | Updates                                                                                                                                                                       |
| ------ | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status | yes           | Wait for Idle after motion, then position, spindle and coolant                                                                                                                |
| `$G`   | yes           | Leftover modes; `S` and `M3` for the manual spindle                                                                                                                           |
| `$#`   | yes           | Work zero, `G92`, tool length; a changed G54 Z drops the tool setter's reference; the zero's level follows [L20 or L2](z-reference.md#the-zero-level-over-connections-df1558) |
| `$$`   | settings only | By the settings write                                                                                                                                                         |

GRBL answers `$#` only in Idle or Alarm, so the read waits for the motion's end. A read that fails marks the state unknown: the next app action reads again and is refused if it cannot.

### Motion

- **Checked** before it is named and again before it is sent: every point of the move, an arc's chords too, within the travel and the [work area](run.md#work-area-rv7) (`run.travel`), and none further into a pressed limit switch. Homed, the travel counts with soft limits off too. Not homed: only `$J=G91` and `G91` moves, unchecked as a jog is.
- **Workholding:** the effect carries points along an arc (`via`); the tab runs them through the guard of the [dialogs' moves](run-workholding.md#go-to-and-the-touch-off-spot), with "Go anyway". The host does not know the clamps, as for a jog.
- **Laser mode:** the output is confirmed off before the move goes out.
- **The answer** comes at the move's end: Idle at the target, or Idle in five reports in a row. The reply limit counts the travel at the slowest override ([grbl.md](../architecture/grbl.md#reply-limits-and-travel-df1220)). `status.console` is true from the moment the line goes out.
- **Stop** (`run.machine.jogCancel`, and Spindle off): a `$J=` ends by a jog cancel, everything else by the controlled stop below; the line answers `op.aborted`. Reset stays a plain reset.

### Leftovers

Compared with the program's modes (`G21 G90 G94 G17 G54`), no offsets, spindle off. Each difference is a chip: `G91`, `G20`, `G55`, `G92 Z −3.2`, `Spindle on`.

- Shown from `status.leftModes` and `status.workOffset`, also when they were there before connecting; `run.console.send` answers `left`. Coolant (`M7`, `M8`) counts too.
- **Restore** (`run.workOffset.clear`) sends the modes back, `M9`, and clears the offsets; it is never a motion. The spindle chip has its own Off.
- `F` and `S` alone are no leftovers: every move of the app and every program states its own.
- **Start-up lines (DF1228).** GRBL runs `$N0` and `$N1` after a reset that does not lock it, and at the end of `$H` (not after `$X`), so `$N0=G55` puts another system in force then. DFYOM reads `$G` after both and puts the program's modes back at once, so the position shown is G54's. Not in an alarm, during a run or while a console line is out: there the modes count as unknown and the next own action reads them first.
- **Read, not remembered (DF1228).** A run's start, a zero and a probe outside a run each read `$G` first, so modes a pendant set since the last answer go back too; if they cannot be read or stay, the action is refused (`modesKept`). A file may name no work system, so it would otherwise run in the one in force.
- While `G55`–`G59` is active the position display would be another system's: the chip is a warning, and the app's next own action goes back to G54 first.

### Alarm, Hold, Door

| State                                     | Console                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| Alarm                                     | Reads, settings, `$H`, `$X`. Everything else refused (GRBL: `error:9`) |
| Critical alarm (`ALARM:1`, `ALARM:2`)     | Nothing: GRBL answers nothing before a reset. The field shows Reset    |
| Hold, Door (a console motion was stopped) | `~` only; Resume and Stop beside the field                             |
| Disconnected, connecting                  | Off, with the shared reason chip                                       |

**Stop always works** and never waits for a line's answer. For a console motion it is the controlled stop of a run (`!`, `Hold:0`, then `0x18`), so the position survives; today Stop without a run is a jog cancel or a plain reset, which would end a `G0` in `ALARM:3`.

## UI

- A **Console** dock tab (`console`, `notDefault`, least width 22 rem): the log above, one input line below, leftover chips and Restore between them.
- **Log rows:** what was sent, then the answer; `error:n` with its short text from `GRBL_ERRORS`, full text under (i). Lines the app sends itself (jog, zero) are not shown by default; a **Show all** switch at the top of the tab.
- **Named effects** appear in a row over the input, not in a dialog: `X 10 → 60 · G0` with **Send** and Esc. Enter again sends. Nothing in the Console opens a dialog.
- **History:** ↑ and ↓, the last 100 lines, for the session; not in the project or the settings.
- Font: the gCode panel's. Input is upper-cased when sent. A pasted text of several lines is refused ("one line"): a program is a [file run](run.md#run-an-external-g-code-file-df93).
- Help: one article (`console`) with the classes; the tab's (i) opens it. No sentences in the tab.

## Data and commands

- **`run.console.send`** `{ line, effects? }` → `{ line, replies, error?, left? }`: `machine: true`, not undoable. A line with effects and no matching `effects` answers `run.state`, rule `consoleConfirm`, with the effects: the caller sends them back to confirm.
- **`run.console.check`** `{ line }` → class, refusal, whether it needs a confirmation: a query, sends nothing. The numbers of a move or a zero depend on the machine and come with the refusal of `run.console.send`, which sends nothing either.
- **Core:** `core/run/console-line.ts` (classifier, headless), `core/run/console-plan.ts` (what a gCode line does on the machine as it is), a host action `console`, `RunStatus.leftModes` for the chips.
- Nothing is stored in the project. No `schemaVersion` change.

### Agents and the CLI

- As [run.md § 2](run.md#2-who-may-command-a-real-connection-q50): allowed on the virtual machine; on a real one `run.console.send` is `permission.denied`, reads included. The policy needs no exception. `run.console.check` sends nothing and is open to all.
- `run.console.send` is **listed**: code mode reaches a machine command no other way (`code-tools.test.ts`). Its room came from `library.machine.settings.import`, now unlisted and named with its arguments in `library.machine.settings.preview` ([the candidates](engraved-patterns.md#room-in-toolslist)): nothing is lost and the budget is unchanged. `run.console.check` is unlisted, named in the primer, and may be called from scripts.

### Log

Each line at `info` in the app's log: the line, its class, its answer, the source. Settings writes log as they do now. The project's action log gets nothing (no document change).

### The simulated machine

The console works the same there, and the 3D view follows its motion. The emulator takes `G55`–`G59`, the planes and `$N` as a real GRBL does ([protocol subset](../architecture/grbl.md#protocol-subset)).

## Edge cases and tests

- Classifier table test: every row above, several words, comments, lower case, no spaces (`G91G0X10`), 80 characters, `N` numbers, `?`/`!`/`~` inside a line.
- Modes across lines: `G91`, then `X10`: the second is motion and incremental.
- `G20`, then `G0 X1`: 25.4 mm in the named effect.
- Leftovers: `G91` left, then a jog, a zero, a probe, a run: each correct. `G92` left: all but the jog refused; also when it was there before connecting.
- `$N0=G55` and `G20 G91` as start-up lines: G54 after homing and after a reset. Modes changed behind the app: read again before a zero, a probe and a run (`commands.console.test.ts`).
- `G10 L2 P1 Z-3` and `G10 L20 P1 Z0`: work zero, setter reference and level follow.
- `M3 S8000`: the spindle chip and Stop know it; a run's start is as with the manual spindle.
- Stop during `G1 X200 F100`: `Hold:0`, reset, still homed. Hold and resume of the same move.
- A lost connection between the line and its answer; an alarm in the middle of a motion (soft limit off).
- A run started from another window while the effects are on screen: refused.
- Permission: agent and CLI on a serial connection refused, on the virtual one allowed.

All on the emulator and the loopback serial; the check on a real machine is the user's, spindle off.

## Build order

| Slice | What                                                                                                                                                             | Size |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| CO1   | Built 2026-12-22: a run, a zero and a probe refuse `G92` and a tool length offset; Clear ([rules](run-machine.md#leftover-offsets-df1205))                       | done |
| CO2   | Built 2026-12-22: classifier, `run.console.check` and `.send` for reads and own commands; the tab with log and history; rules in run.md § 2 and § 7, Q52 amended | done |
| CO3   | Built 2026-12-22: modes, zero, spindle, settings; state read back, leftovers, Restore; `G55`–`G59`, planes and coolant in the emulator                           | done |
| CO4   | Built 2026-12-22: motion with travel and workholding checks, named end point, Hold, Resume, controlled Stop                                                      | done |

Reads (CO2) carry no risk and can be used while the rest is built.

## Open questions

All answered as recommended (by delegation, 2026-12-22).

1. **COQ1 – Motion from the console at all?** _Recommendation: yes,_ named and checked as a jog (CO4), last to be built.
2. **COQ2 – A second Enter for each motion, or once per session?** _Recommendation: each time;_ in Advanced user mode modes and spindle off need none, motion still does.
3. **COQ3 – During a tool-change wait?** _Recommendation: no at first._ The program states its modes again after the wait, but a `G92` or another zero typed there would shift the rest of the cut.
4. **COQ4 – Lines DFYOM does not know (grblHAL, vendor commands): send anyway?** _Recommendation: refuse,_ and add a word when someone needs it.
5. **COQ5 – `G28`/`G30`, `G38.x`?** _Recommendation: refused;_ Go to and Probing do this with checks.
6. **COQ6 – May an agent read (`$$`, `$#`) on a real machine through the console?** _Recommendation: no._ `run.settings.check` and `run.status.get` already answer.
