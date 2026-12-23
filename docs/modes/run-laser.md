# Run: the laser head

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slices LZ3 and LZ4 of [proposal-laser.md](../plans/proposal-laser.md#7-slices); the [Laser tab](#the-laser-tab): DF1230, slices LS1 to LS3 of [proposal-laser-section.md](../plans/proposal-laser-section.md#5-slices); the program's laser part: [grbl.md § Laser marks](../architecture/grbl.md#laser-marks)) · Facts: [proposal-laser.md § 1](../plans/proposal-laser.md#1-grbl-11-laser-facts) · The machine's laser: [library.md § Laser head](../architecture/library.md#laser-head) · Rules: [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine) · Code: `src/core/post/grbl/head-change.ts`, `src/core/run/laser-switch.ts`, `src/core/run/laser-stretch.ts`, `src/core/run/host/head-keeper.ts`, `src/core/run/host/host.ts`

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
- **Test fire is bounded:** the cross lies inside the travel and the work area, and takes at most 10 s (rule `testFireTooLong`: below 24 mm/min). GRBL runs the strokes at the feed override, so its time counts the override read right before the fire (DF1227): at 50 % the limit is 48 mm/min; above 100 % is not counted on. While it fires DFYOM changes no feed override (rule `laserBusy`). All its lines go out at once and end with `M5`, so a window, main process or cable that fails then leaves no laser on. Stop and Esc hold the motion, then reset as soon as it stands (under a second; until DF1230 the hold's 5 s limit had to pass first); Pause does the same. A cross that is not confirmed off ends the run.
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

## The Laser tab

A tab of Run's [dock](run-layout.md#32-what-goes-into-the-dock) after Spindle, there as soon as the chosen library machine or the connection's machine has a laser, connected or not (DF1230). It is never selected by itself. Code: `LaserPanel.tsx`, `LaserFire.tsx`.

| Row                                                  | Shows                                                                                                                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reason chip                                          | Why the buttons wait. During a run the values stay and every button waits                                                                                                                                         |
| Name, wavelength                                     | And, while connected, the mode: **Spindle mode**, **Laser mode** or **Restore pending**. The ways out are under [Connection](#laser-mode-at-connect). In laser mode the tab has a dot                             |
| Offset, Focus                                        | The library machine's values, or **Not measured**, never 0. While connected the offset is the connection's, which the moves and the zero below use. A value typed in the Library looks the same as a measured one |
| **Calibrate…**                                       | The [calibration tests](run-laser-calibration.md)                                                                                                                                                                 |
| Beam                                                 | Where the beam is in work coordinates: the DRO's X and Y plus the offset. Only while homed and with an offset                                                                                                     |
| **Over the point**, **Zero at beam**                 | [Below](#over-the-point)                                                                                                                                                                                          |
| **Marks of the setup**: **Frame…**, **Focus check…** | [Below](#frame-and-focus-check-before-a-run)                                                                                                                                                                      |
| Power, Speed                                         | For the test fire. Empty, or from a **Preset** the user picks; DFYOM suggests none. Kept until the app closes. Beside them how long the cross burns at the present feed override, as a warning above 10 s         |
| **Test fire…**                                       | A **session**, below. Waits while not connected, not homed or not Idle, in laser mode, with a restore pending, during a job and while the spindle turns. It needs no plan, no work zero and no offset             |

**A session** is `run.laserTest.start` with the spec `{ test: 'fire' }`: a program without a move that goes to the laser and ends there. The switch, the record, the restore and the Stop are those of a run, and it leaves [no trace](run-laser-calibration.md#no-trace) in the last cut's records.

1. One dialog has the [safety list](#laser-safety) and **Spindle power off**. **Start** starts the job, and the window answers its first head change with the tick just given, as nothing moved in between. Main and the host check it as any other. If it is refused, the head change's own dialog asks again. **Tool at Z0** warns when a known tool stands at or below the work zero; the user may be beside the stock, so it refuses nothing.
2. In stage `laser`: power and speed (still editable), **Test fire** as often as needed, and the jog pad. Every shot is one click; no key fires. The bounds are those of the [steps](#laser-steps).
3. **Finish** switches back and asks **Laser power off**. Nothing streams and nothing moves.

A session that ends or is stopped says nothing more; one that fails opens the failure dialog.

### Over the point

**Over the point: Spindle | Beam** says which of the two stands over the place the user aims at (`beam = spindle axis + offset`, [signs](run-laser-calibration.md#the-reference)). **Beam** moves the spindle axis by `−offset`, **Spindle** back by `+offset`. The beam stays off: the moves are jogs in spindle mode, no setting is written. Code: `laser-aim.ts` (the steps and the side), `LaserAim.tsx`, `laserMove` in `host.ts`.

- **The way:** up to the setup's clearance over the stock, or to the machine top while the work Z is not known, as [Go to](run-goto.md); then X and Y; and it **stays up**. The user puts the leg up before, jogs down after and looks.
- **One command**, `run.laser.move` (from the window; not an agent tool). The host takes a fresh report and refuses unless the machine is homed, Idle, in spindle mode, with the spindle off, no job, no restore pending, and stands where the window planned from (rule `positionChanged`). Every step is checked against the travel, whether or not GRBL's soft limits are on, against the work area and the pressed switches; none may go down. Then `M5 S0` and `$G` must say that the output is off, because on a shared signal an old `M3 S` lights a powered laser in spindle mode too. Only then the first jog is sent. A refusal has moved nothing.
- **The [jog guard](run-workholding.md)** asks before the first move, with its finding and **Go anyway**. It knows the tool, not the laser module.
- **The side is what has happened, not what was clicked.** The host answers when the machine stands, with the place. At the target the side changes. Stopped while it only went up, or refused: the old side stays. Stopped on the way, or its place is not known: **Stopped on the way**, neither side is selected and Zero at beam waits; either side still goes for the same point.
- **A second click on the same side does nothing.** Jogging and a test fire session keep the side. A connect, homing, a lost or unverified position, Go to, probing, the console and any run set it to Spindle.
- The way back uses the offset it went with, also when the offset was edited in between.
- **Limit:** a user who has jogged the beam onto a spot by hand cannot say so without a click on **Beam**, which moves by the offset. Jog on from there.

**Not fired here** stands beside the switch on the side Beam until a test fire was made within 0.05 mm of this place, since the last homing or connect. The burnt mark counts: a red pointer can stand some millimetres beside the beam. It is a warning, not a refusal.

### Zero at beam

With the side Beam, or where a test fire was just made (within 0.05 mm, whichever side is selected: a beam jogged onto the spot by hand), the beam's place becomes X0 Y0: `run.workZero.set` with X = `−offset.x`, Y = `−offset.y`. Z is not touched and nothing moves. **Undo zero change** beside it (and in the Probing tab) puts the old X and Y back. During a run, also at a head change, nobody sets a zero (DF1226).

What an error `e` = stored offset − true offset does:

| Zero set with | Laser marks land           | Milled cuts land |
| ------------- | -------------------------- | ---------------- |
| Spindle       | off by `−e`                | right            |
| Beam          | **right, whatever `e` is** | off by `+e`      |

The program puts the spindle at `mark − offset`, and the zero was set with the same offset, so the error cancels. It does not measure the offset.

- **Zeroed at beam** shows in the tab while the controller still has that X and Y. The pre-flight and the setup change show **X/Y zero: At the beam** as a warning when the setup also mills, and always for a file, whose cuts are not known.
- **Offset changed** takes its place when the offset is edited afterwards: the marks move by the difference. The pre-flight shows it for a program with a laser part.
- **Limit:** DFYOM knows which zero was set at the beam until the app closes; G54 stays in the controller.

### Frame and Focus check before a run

**Marks of the setup: Frame… | Focus check…** show where the laser marks of the chosen setup land, before any run, in spindle mode with the beam off (DF1230 LS3). Each button checks the setup's program (`run.job.check`, which answers the laser part's rectangle, first mark, heights, Z level and tool) and opens a dialog with the heights, the steps and **Go**. Code: `LaserPart.tsx`, `laserWay` in `laser-stretch.ts`, `laserPartFloor` in `commands.ts`, `laserMove` in `host.ts`.

- **The same way as in a run.** `laserWay` makes the steps for the run's own [Frame and Focus check](#laser-steps) and for these: up, X and Y at the higher of here and the program's travel height, only then down. Frame goes around the rectangle of the marks and ends where it began; Focus check goes down over the first mark to its planned focus. The program's positions have the offset in them, so the beam goes around the marks.
- **The window says no heights.** It sends its steps with the plan, the setup and which of the two it is (`run.laser.move { part }`). Main exports the program again and refuses steps that are not that program's way from there (rule `partChanged`), then gives the host the lowest heights. The host counts them from the work zero of a fresh report, which must be the one main read, and refuses every step that goes across below the travel height, goes down while X or Y moves, or ends lower than the travel height; only the last step of Focus check may go to the focus. Then the checks and the `M5 S0` and `$G` of [Over the point](#over-the-point), all before the first jog.
- **One step at a time.** The next step is sent only when the machine stands at the end of the one before. After Stop, Esc, an alarm or a lost connection no descent follows. Stop works from the click on **Go** to the end, also while the program is still checked and while the machine stands between two steps. The check before the move answers how many stops main has seen, and the move carries that number: a stop that overtakes it changes the number and nothing moves. **Limit:** when the cable fails, GRBL ends the one jog it already has, with the beam off. Until the end no other move, zero or run is taken (`run.busy`).
- **Done is what the host proved**, every step gone to its end (`arrived`), as Frame ends where it began and the place alone says nothing. Else **Stopped at**. Once X or Y has moved, the side of Over the point is Spindle, as after Go to; refused or stopped before that, it stays.
- **The zero** is the controller's own, so a zero set [at the beam](#zero-at-beam) counts: Frame goes around the place where the marks burn, also with a wrong offset. When the offset was edited since, **Offset changed** says so, and Frame shows the moved marks. A plan made with another offset is refused, as its run is.
- **The tool** must be the one the [way checks](alignment.md#the-way-checks) counted on (rule `toolInTheWay`):

| The way checks counted on                 | In the spindle, as DFYOM knows it | Go                                                                     |
| ----------------------------------------- | --------------------------------- | ---------------------------------------------------------------------- |
| The carried tool                          | That tool                         | Yes                                                                    |
| An empty spindle after a tool             | That tool                         | With the tick **No tool in the spindle**: nothing records an empty one |
| An empty spindle, Z0 by the laser's leg   | Anything                          | With the tick                                                          |
| A tool, and the program has only that one | Not known                         | With the tick                                                          |
| A tool, and the program has several       | Not known                         | No: Z0 may be another tool's, and the heights would be wrong           |
| A tool                                    | Another one                       | No                                                                     |

- **They wait**, with the reason beside them, for what [Test fire](#the-laser-tab) waits for, and for: a chosen setup with laser marks, a finalized plan on a real machine, a work zero, after a setup change all three axes of it. A Z0 on another surface than the marks count from is refused (`zeroLevel`).
- **Not for a gCode file:** which tool its heights count on is not known. Its Frame is in the run.

## The watch

At a head change nothing of a run turns the output on but a test fire. So a status report with `S` above 0 in the stages `confirm`, `laser` and `power` ends the run by the controlled stop, whose reset turns the output off (rule `laserWatch`). It covers every job that waits at a head change: runs, calibration tests and sessions. In spindle mode too, because on a shared signal `M3 S` lights a powered laser there at a standstill.

- **Never by the shot that has just ended:** a test fire counts as running until a report that was requested after its `M5` was answered. The line keeps the order, so every report of the shot is before that one. No such report ends the run too.
- Not in `switching`, where the host itself asks `$G` before and after it writes.
- **Limit:** GRBL reports the `S` that it puts out. An `M4` at a standstill puts out nothing and is reported as 0; the watch cannot see it. It is dark, and every move of DFYOM sends `M5 S0` first (DF771).
- **Limit:** it sees what a report says, some tenths of a second later. It ends a beam, it does not prevent one.

## How the beam could be on

What prevents it, and where that is tested. `S`: `host/laser-session.test.ts`, on the emulator over the loopback serial line. `W`: `LaserPanel.test.tsx`, the window. `C`: `commands.laser-test.test.ts`.

| Way                                                                                         | Prevented by                                                                                                                                             | Tested                                              |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A window, main or the computer dies during a shot                                           | All lines of the cross go out at once (under 100 bytes, inside GRBL's 128-byte buffer) and end in `M5`: the controller finishes them alone               | S: lost connection                                  |
| The cable fails half way through those lines                                                | `M4` is dark at every standstill, also without `M5`; the next connect turns the output off before the restore                                            | S: cut after every byte                             |
| Stop, Esc, feed hold, alarm, app quit during a shot                                         | Hold, then a reset as soon as the motion stands; GRBL's reset turns the output off                                                                       | S: each; W: Esc                                     |
| The machine's own hold button during a shot                                                 | `M4` is dark at the standstill; the session waits for Stop                                                                                               | S                                                   |
| The dialog is minimised or closed during a shot                                             | It ends the session. Between shots the output is confirmed off                                                                                           | W                                                   |
| A double click                                                                              | One step at a time (`laserBusy`); no key is the default                                                                                                  | S, W                                                |
| A tick is missing                                                                           | Main and the host each refuse a start without `laserSafety` and a change without `powerOff`                                                              | S, C, W                                             |
| An old `M3` or `M4` is still modal when the beam is moved [over the point](#over-the-point) | `M5 S0` and `$G` before the first jog, in spindle mode too; no `M5` in the answer: nothing moves                                                         | `host/laser-aim.test.ts`                            |
| The same before [Frame or Focus check](#frame-and-focus-check-before-a-run)                 | The same code                                                                                                                                            | `host/laser-aim.test.ts`                            |
| An agent, the CLI or MCP                                                                    | None of the three commands is an agent tool; on a real connection only the window may send them                                                          | C                                                   |
| The controller says a setting was written, and it was not                                   | Every write is read back; a wrong value ends the switch before anything fires. After a shot `$G` must say `M5`                                           | S: a lying read-back, no `M5`, laser mode at Finish |
| A pendant or another sender turns the output on while a run waits                           | [The watch](#the-watch)                                                                                                                                  | S: each stage, with late reports                    |
| Power higher than entered                                                                   | The `S` range is written and read back; the power override is capped at 100 %; a feed override above 100 % can raise `M4`'s power, at most to `$30`      | S: the range; `host/laser-steps.test.ts`            |
| A longer burn than shown                                                                    | The time counts the feed override read just before; DFYOM changes no override during a shot                                                              | `host/laser-steps.test.ts`                          |
| **A spindle start with the laser still powered**                                            | The tick **Laser power off** at Finish and the line before every spindle start. DFYOM cannot see it on a shared signal: this one rests on the user       | The tick: S, W                                      |
| Laser mode left on after a crash, then another sender                                       | The record restores at DFYOM's next connect; another program knows nothing of it. The LASER badge and the tab's dot show it while connected              | S: the restore                                      |
| The controller powers up, resets or is flashed                                              | GRBL turns the output off when it starts. What the pin does before that is the board's: the help says to switch the laser's supply on last and off first | Not testable here; not measured on a board          |
| Somebody else comes near while a session waits                                              | Not preventable; the list, the badge and the dot. The beam is off until a click                                                                          | –                                                   |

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

LS2: `laser-aim.test.ts` (the steps and the side), `host/laser-aim.test.ts` (**the signs in a closed loop** on the emulator: zero at the beam with a wrong stored offset, an exported program run, the marks on the spot and the milled pocket off by `+e`; every refusal, a stop on each step, an alarm), `LaserPanel.test.tsx` and `LaserHead.test.tsx` (the window), `e2e/run-laser-calibration.e2e.ts`.

LS3: `host/laser-aim.test.ts` (**the corners and the heights equal those of the run's own steps** for the same exported program, with an offset in Y only and in both axes; after a zero at the beam with a wrong offset, Frame goes around the burnt marks; the floor, refusals, Stop and a lost connection on the way), `commands.laser.test.ts` (steps that are not the program's, the tool rule), `LaserPanel.test.tsx` (the window), `e2e/run-laser-marks.e2e.ts`.

`head-change.test.ts` (marker, program check), `host/head-switch.test.ts` (main and host on the emulator, over a loopback serial line and the virtual connection: switch and back, every [restore](#the-restore) case, the record before the first write, lying and refusing controllers, every move of [DF771](#refusals-in-laser-mode)), `commands.laser.test.ts` (who may confirm, refusals, `spindleMode`, `laserFile`), `main/persistence/head-restore.test.ts`, `LaserHead.test.tsx` (the window), `e2e/run-laser-head.e2e.ts`. LZ4: `laser-stretch.test.ts` (reading, shifting, the cross), `host/laser-steps.test.ts` (safety, the zero over the wait, every step, its limits and its stop, over the loopback serial line), `e2e/run-laser-marks.e2e.ts` (mill, switch, mark, switch back). The motion tap proves the beam: power only in feed moves of a laser stretch, and no spindle run with `$32=1`. LZ5: [run-laser-calibration.md](run-laser-calibration.md#testing). DF1230: [the table above](#how-the-beam-could-be-on), `laser-tests.test.ts` (the session's program), `e2e/run-laser-calibration.e2e.ts`.
