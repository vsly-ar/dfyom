# Proposal: a Laser section in Run

Status: accepted by delegation (2026-12-23, LSQ1 and LSQ2 taken as recommended, (a); the user can still change them); LS1, LS2 and LS3 implemented 2026-12-23; open: [LSQ3](#questions-for-the-user), the red pointer · Tracked as hardening [DF1230](archive/log-2026-12.md#df1230) · Builds on: [run-laser.md](../modes/run-laser.md) (switch, safety list, steps, restore), [run-laser-calibration.md](../modes/run-laser-calibration.md) (the tests, a job without a plan), [run-layout.md § 3](../modes/run-layout.md#3-the-dock-under-the-3d-view) (the dock), [run-tool-setter-outline.md](../modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight) (Trace outline), [run-goto.md](../modes/run-goto.md) · GRBL facts: [proposal-laser.md § 1](proposal-laser.md#1-grbl-11-laser-facts) · Last updated: 2026-12-23

The user, with a laser beside the spindle for the first time: "easy to say 'test fire', but I see no such thing in the Run mode or a section for the laser at all". The functions exist, but only inside a run's head change and behind one button of the Calibration tab.

## Summary

1. A **Laser tab** in Run's dock, shown whenever the chosen machine has a laser head, connected or not.
2. **Test fire** without a plan: a **laser session**, a run job with a head change and no moves of its own. The switch, the ticks, the record, the restore and the Stop are today's code, not a second way.
3. **Moves with the beam off need no laser mode**: the beam over the point the spindle stood at and back, and Frame. They are ordinary jogs in spindle mode, so nothing is written to the controller and nothing is ticked.
4. **Zero at beam** sets G54 from the beam. For a setup that only the laser works on, an error in the offset then no longer matters.

## What others do

Read 2026-12-23.

| Tool                                                                                                                                                                                                                                                           | What it offers                                                                                                                                                                                                     | Taken / left                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [LightBurn, Move window](https://docs.lightburnsoftware.com/2.1/Reference/MoveWindow/) and [device settings](https://docs.lightburnsoftware.com/2.1/Reference/DeviceSettings/BasicSettings/)                                                                   | A **Fire** button with a power field, off until enabled in the settings; optional "Laser on when framing". For diode lasers at very low power; its manual forbids it for a beam that cannot be seen (it names CO2) | **Taken:** fire and power side by side, in the window that moves the machine. **Left:** a beam that stays on. A 1064 nm beam is invisible too, so a low-power dot shows nothing and only adds the danger |
| [LaserGRBL, custom buttons](https://lasergrbl.com/usage/custom-buttons/)                                                                                                                                                                                       | User buttons with G-code: once, on and off at two clicks, or while pressed; frame, set zero and laser on/off as examples                                                                                           | **Left:** on until the next click or the release: the "off" is a second message that may never arrive                                                                                                    |
| gSender ([`Spindle/index.tsx`, `LaserControls.tsx`](https://github.com/Sienci-Labs/gsender/tree/master/src/app/src/features/Spindle), [`GrblController.js`](https://github.com/Sienci-Labs/gsender/blob/master/src/server/controllers/Grbl/GrblController.js)) | One tab for spindle and laser with a mode toggle that writes `$30`, `$31`, `$32=1`; Laser On, Laser Test (power, duration), Off. The test is `G1F1 M3 S…`, then `G4 P…`                                            | **Taken:** a tab of its own that is always there, a test bounded in time. **Left:** the toggle (laser mode would stay on with nothing to undo it) and `M3` (below)                                       |

**Why the cross stays the test fire.** By GRBL's [laser mode guide](https://github.com/gnea/grbl/blob/master/doc/markdown/laser_mode.md) and [`gcode.c`, `spindle_control.c`](https://github.com/gnea/grbl/tree/master/grbl), `M3` in a `G1` state burns at a standstill until another line ends it; `M4` is dark at every standstill. The 2 mm `M4` cross of [today's test fire](../modes/run-laser.md#laser-steps) therefore ends by itself even when its `M5` is lost, and its centre is easier to measure than a dot.

## 1. The tab

**Where:** a dock tab **Laser** after Spindle, in the same default pane, never selected by itself. Not in the inspector or the navigator: those are for what is needed during every cut. Not inside Spindle: that panel is refused in laser mode, and a "spindle" label is where the user did not find it.

**When it shows:** the chosen library machine (or, while connected, the connection's) has a laser head. Being connected is not needed: the tab is then there with its values, and its buttons say why they wait. No laser head: no tab, as Simulation is hidden outside a simulation. The laser is added in the Library's machine form.

```text
[ Probing | Calibration | Spindle | Laser • | Quick cuts | … ]     • = laser mode on

[Not connected]                                     ← the shared reason chip, when something waits
IR 2 W   1064 nm                      [Spindle mode] (i)
Offset   X −42.5  Y 18.0 mm          [Calibrate…]
Focus    12.3 mm below nose
Beam     X 10.2  Y 5.0 mm (i)                              LS2
Over the point (i)   [ Spindle | Beam ]   [Zero at beam]   LS2
Power %  [    ]   Speed mm/min [    ]   [Preset ▾]   0.8 s  [Test fire…] (i)
Marks of the setup  [Frame…]  [Focus check…] (i)           LS3
```

| Row           | Shows                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mode chip     | **Spindle mode**, **Laser mode** (warning colour, with the tab's dot), **Restore pending**, or nothing while not connected. The ways out stay under Connection, where they are ([Laser mode at connect](../modes/run-laser.md#laser-mode-at-connect)) |
| Offset, Focus | The library machine's values, or a **Not measured** chip, never 0. A value entered by hand looks the same as a measured one: DFYOM stores no origin                                                                                                   |
| Beam          | Where the beam is in work coordinates: the DRO's X and Y plus the offset. Not shown without an offset                                                                                                                                                 |
| Calibrate…    | Today's **Laser…** dialog, moved here from the Calibration tab. One place, not two                                                                                                                                                                    |

Everything that explains goes under the (i): goggles, what the supply ticks are for, the leg, what a rough offset does. No sentence on screen ([ui.md](../conventions/ui.md#labels-not-sentences-df228)).

**During a run** the values stay and every button waits (reason chip **Running**): the steps of a run belong to its own dialog.

## 2. Actions without a run

| Action                                  | Needs                                         | Laser mode     | Slice       | Recommendation                        |
| --------------------------------------- | --------------------------------------------- | -------------- | ----------- | ------------------------------------- |
| **Test fire**                           | Homed, Idle; no offset, no work zero, no plan | Yes, a session | LS1         | Build first: what the user looked for |
| **Calibrate…** (Offset, Focus, Grid)    | As today                                      | Yes, as today  | LS1 (moved) | Reuse unchanged                       |
| **Over the point: Spindle / Beam**      | Offset                                        | No             | LS2         | Build: aiming by hand needs it        |
| **Zero at beam**                        | Offset, the beam selected or fired here       | No             | LS2         | Build, with the note below            |
| **Frame**, **Focus check** of the setup | Plan, work zero, a laser part                 | No             | LS3         | Build                                 |

### Test fire: the laser session

**Test fire…** opens one dialog with the [safety list](../modes/run-laser.md#laser-safety) and **Spindle power off**. **Start** starts a job whose program is a head change to the laser and the end, with **no move**: the machine stays where it stands. The job waits in stage `laser` with today's steps dialog:

- **Power** and **Speed**, carried from the tab, still editable. They start empty or from a [preset](../architecture/library.md#laser-head) the user picks; DFYOM suggests none. The burn time stands beside them.
- **Test fire**, as often as needed. **Jog** pad in between, small steps, every move dark.
- **Finish** switches back and asks **Laser power off**. Nothing streams at Finish.

The user's own values show what fits: power inside the laser's `S` range (`laserRange`), at most 10 s at the feed override (`testFireTooLong`). The cross is the bound, so there is no duration field.

### Over the point

`beam = spindle axis + offset` ([signs](../modes/run-laser-calibration.md#the-reference)). The switch says which head stands over the point the user is aiming at. **Beam** moves the spindle axis by `−offset`, so the beam comes to where the spindle was; **Spindle** moves back by `+offset`. It is a switch and not two buttons, so a second click on the same side does nothing, instead of moving by the offset again. Jogging keeps the side; a connect, homing or a Go to sets it to Spindle.

- **The way:** Go to's order, with the lift to the safe height, or to the machine top while that is unknown; X and Y; and **it stays up**. DFYOM does not come down by itself: the module, its leg or the tool may be over something else now. The user jogs down and looks.
- **Beam to the work zero** needs no button: Go to work zero, then **Beam**.

### Zero at beam

The beam's place becomes X0 Y0: `run.workZero.set { axes: ['x','y'], values: [−offset.x, −offset.y, 0] }`, an existing command. Z is not touched. **Undo zero change** takes it back.

What a wrong offset does, with `e` = stored offset − true offset:

| Zero set with | Laser marks land           | Spindle cuts land |
| ------------- | -------------------------- | ----------------- |
| Spindle       | off by `−e`                | right             |
| Beam          | **right, whatever `e` is** | off by `+e`       |

The program places the spindle at `mark − offset`, and the zero was set with the same stored offset, so the error cancels. So:

- A **setup that mills nothing** (an etch, [Z0 by the leg](../modes/laser-passes.md#a-setup-that-mills-nothing-df831)): zero at the beam. A rough offset is then good enough.
- A **setup that mills too**: zero with the spindle and measure the offset ([Offset test](../modes/run-laser-calibration.md#offset)). After Zero at beam the pre-flight of such a setup shows the warning **Zero at beam**, its (i) saying that the milled cuts carry the offset's error ([LSQ2](#questions-for-the-user)).
- **It does not measure or improve the offset**, and says so under the (i).
- **A later edit of the offset moves the marks** by the difference: the zero was set with the old one. The chip then reads **Offset changed** until X or Y is zeroed again.
- **Is the beam really there?** The red pointer's place against the invisible beam is unknown. Without a test fire at that very spot (within 0.05 mm, as in the Offset test) the chip **Not fired here** shows. A warning, not a refusal.
- Not inside a session: a run lets nobody set a zero at a head change (DF1226), and that rule stays whole. Finish moves nothing, so the zero can be set right after it.
- **Limit:** which zero was set with the beam is known until the app closes; G54 itself stays in the controller.

### Frame and Focus check

For the chosen setup's laser part, before any run is started:

- **Frame** is [Trace outline](../modes/run-tool-setter-outline.md#r3--trace-outline-in-the-pre-flight) with another outline: the rectangle and the travel height that `laserStretches` reads from the exported program. The program's positions are the spindle axis' and have the offset in them, so the beam goes around the marks. It never goes below that travel height, where the [way checks](../modes/alignment.md#the-way-checks) hold.
- **Focus check** goes over the first mark at the travel height, then down to its planned focus, as in a run.
- Both need the tool the way checks counted on: none (the leg, or taken out) or the carried tool. Another or an unknown one in [Current tool](../modes/run.md#the-current-tool-in-bold-df216) is refused (`toolInTheWay`), as a longer tool would touch.
- One operation's marks alone: not now. A setup frames its marks together in a run too; add it when a setup has groups far apart.

### Focus height

Two ways, both there already; the tab adds none:

- **By the leg:** lower the leg, jog down until it touches, **Set Z zero here**, raise the leg. Z0 is the focus on that surface. This is the user's way and the default of a setup that mills nothing.
- **Measured** (`focusBelowNose`): **In focus** of the Offset test, or the Focus test. Needed for marks in a setup that mills, where Z0 is the tool's.

A button that goes down to the focus without a plan is left out: DFYOM would not know the surface under the beam.

### Left out

| Not offered                                    | Why                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Laser on until clicked again, or while pressed | The off is a message that may be lost; the beam is invisible, so it helps no aiming            |
| Frame with the beam on                         | The same; the module's pointer or its nozzle shows the way                                     |
| A laser mode switch                            | Laser mode would stay on with no end that restores it. The session is that switch, with an end |
| Focus here                                     | It shifts a program's marks; without a program there is nothing to shift                       |
| Start of a run at its laser part               | Refused today (`headOrder`); another subject                                                   |
| Agent, CLI or MCP access                       | [§ 3](#who-may)                                                                                |

## 3. Safety

### Who may

The session is `run.laserTest.start` with a new test `fire`; its steps are `run.job.laser` and `run.job.headChange`. All three are `agentTool: false`, and main and the host each refuse a start without `laserSafety` and a change without `powerOff`. Nothing new appears in `tools/list`. Moves and zeros use the commands that exist, which on a real connection only the window may send.

### How often it is asked

| Tick                                              | When                                                                                                                                                                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goggles, enclosure, air (when the machine has it) | Once per session, in its first dialog; kept nowhere                                                                                                                                                                  |
| Spindle power off                                 | In the same dialog. Today it is asked in a dialog of its own, after a program has moved; here nothing moved in between, so the window sends the head change with the tick just given. The host's checks are the same |
| Laser power off                                   | At Finish, always, unless the separate signal is confirmed                                                                                                                                                           |
| Per shot                                          | Nothing: a tick at each shot is clicked blindly ([LSQ1](#questions-for-the-user))                                                                                                                                    |
| Moves with the beam off                           | Nothing                                                                                                                                                                                                              |

### `$32`, `$30`, `$31`

As in a run, by the same code: main saves the record durably before the first write; the host writes and reads back; [the restore](../modes/run-laser.md#the-restore) covers Finish, Stop, alarm, a failed write, disconnect and app quit at once, and a lost connection or a crash at the next connect. A session starts only from spindle mode with no restore pending. LS2 and LS3 write none of them.

### Refusals

| Case                                                 | Test fire                                                                                                        | Moves, Frame, Focus check, Zero at beam                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Not connected, a run or another job, not Idle, alarm | Refused                                                                                                          | Refused                                                                                         |
| Not homed, position unverified after a limit         | Refused, as every job                                                                                            | Refused: the travel and the lift are not known                                                  |
| Laser mode already on, or a restore pending          | Refused (`laserMode`, `headRestorePending`)                                                                      | Refused: first back to spindle mode                                                             |
| The spindle turns                                    | Refused (`spindleOn`)                                                                                            | Refused: on a shared signal the laser would be firing                                           |
| No `$30`–`$32` or no variable spindle                | Refused                                                                                                          | Allowed                                                                                         |
| Outside the travel or the work area                  | The cross's corners are checked                                                                                  | Every step is checked before the first moves                                                    |
| Offset not measured                                  | Allowed: it burns where the beam is                                                                              | Refused, except Focus check and Frame, which the export refuses already                         |
| Clamps                                               | A jog goes through the jog guard; the cross is ±1 mm at the height the user chose                                | The jog guard and its finding with **Go anyway**; plus the way checks for Frame and Focus check |
| A tool that would touch                              | Work Z at or below 0 with a known tool in the spindle: warning **Tool at Z0** (the user may be beside the stock) | Lift first and stay up; Frame and Focus check by the tool rule above                            |

**Limit:** the jog guard knows the tool, not the laser module or its leg. The moves therefore lift and stay up, and the (i) says **leg up**.

### How the beam could be on, and what prevents it

LS1's table, with its tests, is now [in run-laser.md](../modes/run-laser.md#how-the-beam-could-be-on), and [the watch](../modes/run-laser.md#the-watch) on the reported `S`. LS2's one way, an old `M3`/`M4` still modal when a move starts, is there too. LS3 adds none: Frame and Focus check move by the same code.

### What building LS1 changed

- **The watch covers every job that waits at a head change**, not only a session, and in the stages before the switch and at the way back too: on a shared signal a pendant's `M3 S` lights a powered laser in spindle mode.
- **A missing report after a shot ends the session.** The watch takes over from a report requested after the shot's `M5`; without one nothing says that the output is off.
- **Stop during a shot was slow:** the reset waited for the answers of lines that a hold keeps back, 5 s at most. The beam was dark meanwhile, as the motion stood. It now resets as soon as the machine stands.
- **The watch cannot see an `M4` at a standstill:** GRBL reports the `S` it puts out, which is 0 then.
- **A hidden Laser tab took a pane:** with no laser, moving Spindle away left a pane nobody sees, which counted against the four. Hidden tabs now join the pane beside them ([run-layout.md](../modes/run-layout.md)).
- **DF1231:** a test did overwrite the journal and the program of a stopped cut, as § 4 says. Fixed on its own, before LS1.

### What building LS2 changed

Now in [run-laser.md](../modes/run-laser.md#over-the-point). Against the text above:

- **A command of its own**, `run.laser.move`, in place of a field on `run.machine.jog`: that one is an agent tool and `tools/list` is full, and one command can check every step and prove the output off before the first jog, and answer where the machine stands.
- **A third state.** A move that is stopped half way is over neither point: **Stopped on the way**. The text above had no answer for it.
- **The connection's offset counts**, not the chosen library machine's, which may be another one.
- **Up to Go to's height**, the setup's clearance; the machine top while the work Z is not known.
- **More sets the side back to Spindle:** probing, a console line, any run but the tab's own session.
- **Zero at beam also after a test fire at this place**, without the side Beam: who jogs the beam onto the spot by hand and burns the cross there has the better proof.
- **Zeroed at beam** is the chip's text, as Zero at beam is the button's.
- **Offset changed needs no look at the plan's copy:** a run is refused when that differs from the connected machine's (`laserDiffers`).

### What building LS3 changed

Now in [run-laser.md](../modes/run-laser.md#frame-and-focus-check-before-a-run). Against the text above:

- **A descent of their own.** Focus check has to go down, and Frame too when the machine stands above the travel height, but `run.laser.move` never goes down. It does so only for these two, to heights that main reads from the program and the host checks against its own fresh report.
- **A step at a time.** Over the point sends its two jogs together. Here a lost connection could then have left the descent in the controller.
- **An empty spindle is ticked.** "None" is not something DFYOM records, so the tool rule could not see it.
- **An unknown tool is not always refused:** with one tool in the program an empty spindle, ticked, is safe. With several it is refused.
- **Z0 must be on the surface the marks count from**, and after a setup change set again on all axes. The text above asked only for a work zero.
- **A dialog of its own**, not Trace outline's: shape and height are not free here. The way comes from the run's Frame, not from Trace outline's: it starts at the same corner, not at the nearest.
- **Plan setups only:** a gCode file does not say which tool its heights count on.

## 4. Reuse and changes

| Part     | Reused                                                                                                               | Changed                                                                                                                                                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Program  | `laserTestProgram`, the marker, `laserStretches`                                                                     | A spec `{ test: 'fire' }`: no rise to the machine top, no return marker (a program may end in the laser head)                                                                                                                                                                              |
| Host     | `jobStart`, `headStart`, `switchToLaser`, `testFire`, `switchBack`, `restoreHead`                                    | `laserTest: 'fire'` takes the window's power as `offset` does and refuses `measure`; the watch on `S`; a jog field that proves the output off in spindle mode                                                                                                                              |
| Main     | `HeadKeeper`, `startJob`, the powerOff check                                                                         | **No trace:** a laser test counts as an [air pass](../modes/run-air-pass.md#no-trace) for the records. Today `startJob` gives a calibration test a run record and journals it on a real machine, over the journal of a stopped cut; for a job used this often that must end, for all tests |
| Commands | `run.laserTest.start`, `run.job.laser`, `run.job.headChange`, `run.machine.jog`, `run.workZero.set`                  | `run.job.check` also answers the laser part's rectangle and heights (output only)                                                                                                                                                                                                          |
| Window   | `LaserStepsDialog`, `useLaserSafety`, `LaserSafetyList`, `Measured`, `OutlineTraceDialog`, `goToMoves`, `ReasonChip` | `LaserPanel` in `RunToolPanels.tsx`, the tab in `RUN_DOCK_TABS`, the session's first dialog                                                                                                                                                                                                |

No schema change: nothing new is stored in the project or the library.

**Tests**, by [tier](../conventions/testing.md#when-each-tier-runs):

- `laser-tests.test.ts`: the `fire` program has no move and no burning line.
- `host/laser-steps.test.ts`, over the loopback line: fire, jog, fire, Finish; nothing moves at Start and at Finish; Stop, alarm, lost connection, a lying read-back, each with the restore; a cable cut after every byte of the cross, the beam dark at the end; the watch on `S`.
- `commands.laser-test.test.ts`: refused without the ticks, for an agent and in every state of the table; the last run's record and journal unchanged.
- LS2: the signs in a closed loop: zero at the beam with a wrong stored offset, run a mark, and the emulator's beam is on the spot; the same setup's milled cut is off by `e`. The switch clicked twice moves once.
- LS3: Frame's corners equal those of the run's `frame` step for the same program.
- `LaserPanel.test.tsx`: each state of [§ 1](#1-the-tab), axe. One hidden e2e per slice on the virtual machine.

## 5. Slices

By value for this user; each ships alone.

| Slice                     | Content                                                                                                                                 | Size   | Why here                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------- |
| **LS1** (done 2026-12-23) | The tab (values, mode, Calibrate… moved) and Test fire as a session, without trace: [run-laser.md](../modes/run-laser.md#the-laser-tab) | M      | The user's sentence, answered. Works with a rough offset or none. If it must be split: the tab first |
| **LS2** (done 2026-12-23) | Beam readout, Over the point, Zero at beam: [run-laser.md](../modes/run-laser.md#over-the-point)                                        | S      | Makes the rough offset harmless for etching; almost all of it exists                                 |
| **LS3** (done 2026-12-23) | Frame and Focus check before a run: [run-laser.md](../modes/run-laser.md#frame-and-focus-check-before-a-run)                            | S to M | Good to have earlier than the head change, but a run offers both already                             |

Each slice moves its part of this design into [run-laser.md](../modes/run-laser.md), [run-layout.md](../modes/run-layout.md) and, for LS1, [run-laser-calibration.md](../modes/run-laser-calibration.md) and [run.md § 7](../modes/run.md#7-what-dfyom-never-does-on-a-real-machine) (the switch also happens in a session), with the `laser-head` help article.

## Questions for the user

"LSQ ok" takes every recommendation.

1. **LSQ1 – How often to ask for goggles and shield.** (a) Once per session, until Finish or Stop. (b) Before every shot. _Recommendation: (a);_ a session is a few minutes with you in front of it, and a tick at every shot is soon clicked without reading.
2. **LSQ2 – Zero at beam in a setup that also mills.** (a) Allowed, with a warning in the pre-flight. (b) Refused. _Recommendation: (a);_ marks added to a part already milled need exactly this, and the warning says what the next milled cut would carry.
3. **LSQ3 – Your red pointer.** _First answer (2026-12-23): it probably stands about 2 mm beside the beam, so **Not fired here** stays._ Is it lit when the laser has power and the beam is off, and does it meet the burnt spot? _Recommendation: look at it at the first test fire (LS1);_ nothing waits for the answer. If it does both, Frame shows the way by itself and **Not fired here** can go for your machine.
