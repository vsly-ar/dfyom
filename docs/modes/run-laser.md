# Run: the laser head

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slices LZ3 and LZ4 of [proposal-laser.md](../plans/proposal-laser.md#7-slices); the program's laser part: [grbl.md § Laser marks](../architecture/grbl.md#laser-marks)) · Facts: [proposal-laser.md § 1](../plans/proposal-laser.md#1-grbl-11-laser-facts) · The machine's laser: [library.md § Laser head](../architecture/library.md#laser-head) · Rules: [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine) · Code: `src/core/post/grbl/head-change.ts`, `src/core/run/laser-switch.ts`, `src/core/run/laser-stretch.ts`, `src/core/run/host/head-keeper.ts`, `src/core/run/host/host.ts`

A laser on GRBL 1.1 uses the spindle's output: `$32=1` turns laser mode on and `$30`/`$31` become its `S` range. A run that uses both heads switches these three settings at each **head change** and leaves the controller as it was. Assumed: standard GRBL 1.1 with one PWM output. No second output and no other command is used, whatever `wiring` says ([§ 2.1](../plans/proposal-laser.md#21-wiring-a-separate-signal-not-a-separate-connector)).

## The marker

`(DFYOM HEAD CHANGE n: laser <name>)` and `(DFYOM HEAD CHANGE n: spindle)`, a comment line of its own. `headChangeLine` writes it and `parseHeadChange` reads it, both in `head-change.ts`: the post and the sender share that file. A `$` line never stands in a program.

## Program check

`headChanges(lines)`, in the checks of a file run and again in the machine host before a start. Refused with `run.program` (`noLaser`: `run.noLaser`), one issue per line:

| Rule                | When                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headMarker`        | A line meant as a marker that does not read: it would stream as a comment                                                                                                                                       |
| `headOrder`         | Two changes to the same head in a row, or a start at a line inside a laser stretch (its lines would run with the spindle)                                                                                       |
| `headOff`           | No `M5` before the change                                                                                                                                                                                       |
| `headTool`          | A tool change while the laser is the head                                                                                                                                                                       |
| `headConstantPower` | `M3` in a laser stretch: it fires at a standstill                                                                                                                                                               |
| `headSpeed`         | The first spindle start after the laser has no `S`: the modal one is the laser's power                                                                                                                          |
| `noLaser`           | The connected machine has no laser head                                                                                                                                                                         |
| `laserStretch`      | A laser stretch with `G91`, `G18`/`G19`, a machine or other work coordinate move (`G53`–`G59`, `G28`, `G30`) or an offset (`G10`, `G43.1`, `G92`): [the steps](#laser-steps) could not tell where its marks are |

An air pass of a program with head changes is refused (`run.airPass`, rule `airPassHead`). The host also refuses (`run.state`) a controller without `$30`–`$32` (`noLaserMode`) or built without `V` (`noVariableSpindle`).

A program may end in the laser head: the run changes back by itself before it ends.

When the connected machine's laser has another `S` range, offset, focus or air than the plan's machine copy, the plan is refused (`run.laserDiffers`): the program's power and positions were computed for the plan's. The connection's laser is the library machine's as it is now ([run-machine.md](run-machine.md#edits-of-the-connected-machine-df1229)).

## Laser safety

A program with a laser stretch asks for the **Laser safety** list at every run; the ticks are kept nowhere:

- Goggles for the laser's wavelength on everyone in the room (over 700 nm: the beam is invisible)
- Enclosure or shield closed
- Air assist and extraction on: only when the machine has an air output
- The supply line of [the dialog](#the-dialog) stays the dialog's: it is true only at the head change

`run.job.check` says `laser` (name, wavelength, air) when the program has a laser stretch, and the pre-flight and the setup change show the list, in a simulation too. **Start run** waits for the ticks, asked again at every opening. "Stop and start next" has no list: on a real connection it is refused for an operation with the laser. `run.job.start { laserSafety: true }` carries them; on a real connection main and the host each refuse a start without it (`run.state`, rule `laserSafety`). Only the window can start a run there, so an agent or the CLI cannot say it. The virtual machine has no beam and asks nothing of an agent.

## The switch

The sender stops streaming before the marker, waits until every line is answered and a new report says Idle, and the run is in phase `headChange`.

| Stage       | To the laser                                                                                                                                                                                                                          | To the spindle                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `confirm`   | Waits for the operator; nothing is written                                                                                                                                                                                            | –                                                                                                                          |
| `switching` | Main saves the [record](#the-restore); the host compares it with the controller's `$$`; a new report must say Idle; `M5 S0`, then `$G` must answer `M5`; the settings that differ, in the order `$32=1`, `$30`, `$31`; `$$` read back | At once, without asking: `M5 S0` confirmed, then `$30`, `$31`, `$32=0`, those that differ; `$$` read back; the record goes |
| `laser`     | Laser mode confirmed, output off: [the steps](#laser-steps), until **Start laser**                                                                                                                                                    | –                                                                                                                          |
| `power`     | –                                                                                                                                                                                                                                     | Waits for the laser's supply to be ticked off; skipped with a confirmed separate signal                                    |

- **The work zero over the wait (DF1226).** Nothing in DFYOM sets a zero at a head change, so before the head goes on `$#` is read and G54 must be the one the program has streamed with (rule `workZeroChanged`), with no [leftover offset](run-machine.md#leftover-offsets-df1205). Asked at three clicks: the switch to the laser (nothing is written yet), **Start laser** (before `$G` confirms the output off, which stays the last check) and **Continue with spindle**. With a confirmed separate signal the way back asks nothing, so there it waits in stage `power` when the zero is another. A refusal changes nothing: put the zero back, or Stop, whose settings are restored as ever. A program that ends in the laser head moves nothing more, so its end is not checked. A leftover offset shows in the dialog with **Clear**, which works in every stage while no switch and no step is under way.
- **Order:** `$32=1` is written first and `$32=0` last, so a controller left half way always says laser mode and no run starts on it.
- **Not confirmed** (a line refused, the read-back missing or different): the run ends with `run.settings` through the controlled stop, and the settings are [restored](#the-restore). Nothing of the laser stretch is sent.
- **Pause** during the wait holds it: the change is refused until Resume. **Stop** ends the run; a switch under way writes nothing more after the line it is at, then restores.
- These writes make no settings backup and no library snapshot ([DF233](run-grbl-settings.md#the-write)): they are the run's, and undone by it.

## The dialog

Every head change of a machine whose signal is not confirmed separate (`laserNeedsPowerCheck`) has a tick: **Spindle power off** on the way to the laser, **Laser power off** on the way back. Main and the host each refuse a change without it (`run.state`, rule `powerOff`), so a window that forgets it changes nothing. The button is not the dialog's default: no key confirms a head change. The text says to switch the supply off, never to unplug.

**Who may tick.** On a real connection only a person in the window: `run.job.headChange { jobId, n, line?, powerOff }`, `machine: true` and not an agent tool. [§ 5.1](../plans/proposal-laser.md#51-who-may-do-what) left the tick open; the safer reading was taken, as DFYOM cannot see which device has power. `run.job.continue` is refused there (rule `headChange`), from the window too. On the virtual machine there is no supply: `run.job.continue` ends a head change for every source, and `job.wait` names it (`waiting.kind: 'headChange'`).

## Laser steps

The same for marks, [lines and fills](laser-passes.md#run): below, a mark is anything the laser draws.

In stage `laser` the controller is in laser mode with the output confirmed off, and nothing of the stretch is sent. The dialog offers what checks the marks before they burn. One command for all, `run.job.laser { jobId, n, step }`: window only, as `run.job.headChange`.

| Step        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frame`     | Jogs around the rectangle of the stretch's marks, output off, at the stretch's own travel height, where the [way checks](alignment.md#the-way-checks) were made (not focus + 5 mm as [§ 5.2](../plans/proposal-laser.md#52-pre-flight-framing-and-focus) planned: a clamp may be higher). The pointer beam shows the path                                                                                                          |
| `focus`     | Up to the travel height, over the start of the first mark, down to its focus height                                                                                                                                                                                                                                                                                                                                                |
| `focusHere` | The height the user jogged to becomes the focus: the difference to the first mark's height moves every mark of this stretch; the travel height stays. From 1.5 mm lower (the way checks keep 2 mm) up to the travel height (rule `focusRange`), and inside the travel. Nothing is stored and no work zero changes: the lines not yet sent are rewritten, all marks or none: a Z that cannot be read refuses it (rule `laserFocus`) |
| `testFire`  | A cross of 2 mm around the spot the user jogged to, with the power and speed of the first mark: `M4`, two `G1` strokes, dark links, `M5 S0`, then `$G` must say `M5`                                                                                                                                                                                                                                                               |
| `start`     | **Start laser**: `$G` must say `M5`, the power override is 100 %, and the stretch streams                                                                                                                                                                                                                                                                                                                                          |

- **Jogging** works in this stage (step, hold, go-to), each move with the output confirmed off first ([DF771](#refusals-in-laser-mode)). Nothing else does: no work zero, no probe, no spindle.
- **Jog step:** small at first, 1 mm or the last one when smaller (0.01 in in inch projects). It belongs to this wait, for the dialog, the pad and the hotkeys alike; the step the Jog panel remembers stays.
- **Stickout:** the dialog shows "Stickout 27 mm · exact" and the tool the focus height counts on, from the program's comment ([grbl.md](../architecture/grbl.md#laser-marks)); nothing for a program without it.
- **Test fire is bounded:** the cross lies inside the travel and the work area, and takes at most 10 s (rule `testFireTooLong`: below 24 mm/min). GRBL runs the strokes at the feed override, so its time counts the override read right before the fire (DF1227): at 50 % the limit is 48 mm/min; above 100 % is not counted on. While it fires DFYOM changes no feed override (rule `laserBusy`). All its lines go out at once and end with `M5`, so a window, main process or cable that fails then leaves no laser on. Stop and Esc hold the motion, then reset; Pause does the same. A cross that is not confirmed off ends the run.
- **Stopping a step:** Stop in the dialog (`run.machine.jogCancel`) ends Frame or Focus check and leaves the run waiting. During a test fire there is only the run's Stop.
- **Refused** while the run is paused (`paused`), while another step runs (`laserBusy`), and for a step the program does not say enough for (`laserSteps`): an external file without its own X and Y, or without a travel height above the focus; a first mark at a height said before the stretch has no focus step, as it could not move with the others.
- **Closing the dialog while it fires** stops the run; the beam never stays on behind a closed dialog. A click beside the dialog does not close it then.
- **In a [calibration test](run-laser-calibration.md)** there is no `focusHere`; the Offset test has `measure` instead and a test fire with the power and speed entered.
- **On the virtual machine** the window has the same steps. `run.job.continue` switches and starts in one, for every source.

**Override.** The spindle override scales the laser's power, so every head change resets it to 100 %. In laser mode it is called **Power** and goes no higher than 100 % (rule `laserPower`). GRBL reports its overrides only now and then, so in laser mode a step up, a target and the checks before a test fire and Start laser first ask until a report says them, and one change waits for the one before: two quick +10 % at 90 % end at 100 %, not at 110 %.

**In Run's lists** a mark's card and row name the laser, not the tool beside it ([run-operations.md](run-operations.md#model)). **Current tool** stays the tool in the spindle, which the jog guard goes by, until a stop has it taken out for the laser: then it names the laser too ([run.md](run.md#the-current-tool-in-bold-df216)). In a setup that mills nothing (DF831) the [laser's leg](laser-passes.md#a-setup-that-mills-nothing-df831) takes Z0 by default: Current tool is none, the pre-flight's tools say **None · laser leg** and the setup change's start card says to lower the leg, touch off or probe Z there and raise it. A setup that names a tool instead asks for it as a first tool and waits at it when another tool is in the spindle. The spindle never starts. The focus check of the first laser work is the same.

The first Spindle row of the DRO says **Laser** with its `S` while laser mode is on.

**Tool in the spindle.** After the pause that asks for the tool to be taken out for the laser, DFYOM no longer knows what is in the spindle: the next program waits at its first tool.

**LASER** stands in the status bar, in the warning colour, as long as the controller is in laser mode.

## Before a spindle run

**Before a spindle run** on a machine with a laser, the pre-flight and the confirmations of a spindle start, a quick cut, a calibration cut and a stock outline scratch show the line **Laser power off**, under the same condition, in simulations too. It is a reminder, not a tick ([§ 3.3](../plans/proposal-laser.md#33-the-shared-output-interlock)). When the plan says the [module is taken off](module-clearance.md#module-taken-off) for a setup that mills, the pre-flight and the setup change also show **Laser module: Take off before milling**.

## The restore

Before the first write main saves the controller's own `$30`, `$31`, `$32` with the machine to `<appData>/head-restore.json`, written durably; a record that cannot be saved refuses the switch (rule `headNotRecorded`). One record per machine. It goes only when a `$$` read-back has the spindle's values again, or when the user presses Keep.

| Case                                              | What happens                                                                                                                                                                                                               |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop, alarm, failed switch, disconnect, app quit  | The host restores before the run is over (a critical alarm is reset first; the machine stays locked). Not confirmed: main asks once more, then offers it                                                                   |
| Lost connection, app or host crash                | The record stays. The next connect to the same machine, also an automatic one, restores it when the controller still says `$32=1`, and says so                                                                             |
| The next connect finds `$32=0` with another range | Somebody wrote it since (the switch writes `$32=0` last): offered, not written                                                                                                                                             |
| The controller already has the spindle's values   | The record goes, nothing is written                                                                                                                                                                                        |
| Another machine is connected                      | Nothing: its record stays for its own. The same machine is the same kind of connection and the same library machine, or the same machine key when one has no library machine ([DF237](run.md#work-area-calibration-df221)) |

- A restore writes only in Idle or Alarm; it waits up to 5 s for one of them, else it fails and is offered. In Idle it turns the output off first: a controller that kept power over a lost connection may still have it on.
- **Offered:** the connection shows **Spindle settings not restored** with **Restore** and **Keep** (`run.head.restore { keep }`, window only on a real connection). Until one of them no run starts (rule `headRestorePending`).
- **Limit:** two controllers used as one library machine cannot be told apart; a record could then reach the other one. GRBL has no serial number.
- A virtual machine keeps its `$30`–`$32` over a lost connection, as EEPROM does.
- Without a store (headless) a real controller is not switched at all.

## Laser mode at connect

`$32=1` without a record: nothing is written. The connection shows **Laser mode on ($32=1)** with

- **Switch to spindle mode:** lists the lines, asks, then writes through `run.settings.write` (backup and read-back). The lines come from `run.settings.check` (`spindleMode`): the machine's `$30`/`$31` where they differ, and `$32=0` last; a manual spindle's range is not written.
- The spindle's `$30`/`$31` still in the controller are not offered as the laser's range by "Library machine differs" or the `$$` import ([library.md](../architecture/library.md#grbl--import), hardening DF782). Runs stay refused for `$32`.
- **Keep:** the notice stays, without the choice, until the next connect.

## Refusals in laser mode

In laser mode (rule `laserMode`), on the virtual machine as on a real one (hardening DF770): every plan, file, quick cut and calibration run, and the Spindle panel. A real plan run is refused by the [settings check](run-machine.md#settings-check) first. The host checks every start itself.

**Moves never fire the laser (DF771).** GRBL keeps the modal `M3`/`M4` and `S` in a jog. So in laser mode the host sends `M5 S0` and asks `$G` before anything moves, and refuses the move (rule `laserOn`) unless the answer says `M5`; in Alarm, where GRBL refuses `M5`, it only asks. This covers homing, every jog (step, hold, go-to, quick slots, hotkeys, agents: one action), probing, the tool setter, probe routines, surface maps, work area calibration, the virtual machine's preparation, and the back-off from a limit switch. It is asked again at every move from standstill, as an offline pendant may have turned the output on; a jog queued on a running one goes by the answer before it. A release, Stop or hold during the question drops the move (`op.aborted`).

## Files

An external file with markers runs as a program with head changes. Without markers it runs with the spindle, so:

- **Looks like a laser job** (`looksLikeLaserFile`: `M4`, or `S` changing three times inside feed moves; never with `M6`): `run.job.check` says `laserFile` and the file check shows a warning. It is a guess, so it refuses nothing.
- **With `$32=1`** every file is refused, a laser job too: its safety list and steps would need a program DFYOM knows to be a laser's from its first line (hardening DF781).

## Testing

`head-change.test.ts` (marker, program check), `host/head-switch.test.ts` (main and host on the emulator, over a loopback serial line and the virtual connection: switch and back, every [restore](#the-restore) case, the record before the first write, lying and refusing controllers, every move of [DF771](#refusals-in-laser-mode)), `commands.laser.test.ts` (who may confirm, refusals, `spindleMode`, `laserFile`), `main/persistence/head-restore.test.ts`, `LaserHead.test.tsx` (the window), `e2e/run-laser-head.e2e.ts`. LZ4: `laser-stretch.test.ts` (reading, shifting, the cross), `host/laser-steps.test.ts` (safety, the zero over the wait, every step, its limits and its stop, over the loopback serial line), `e2e/run-laser-marks.e2e.ts` (mill, switch, mark, switch back). The motion tap proves the beam: power only in feed moves of a laser stretch, and no spindle run with `$32=1`. LZ5: [run-laser-calibration.md](run-laser-calibration.md#testing).
