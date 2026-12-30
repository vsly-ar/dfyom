# Proposal: the Run screen by run state

Status: accepted (2026-12-29, by delegation; RSQ1–RSQ3 and RNQ1–RNQ3 as recommended, the user can still change them; hardening [DF1665, DF1673–DF1676, DF992](hardening.md#open-items), user TG #1473, #1476, #1477; slices RS1–RS9) · Stage: [alpha 6](alpha.md) · Today: [run-layout.md](../modes/run-layout.md), [run.md](../modes/run.md) · Rules: [ui.md § Run-mode safety UI](../conventions/ui.md#run-mode-safety-ui)

One state of the run decides what the Run screen shows. While the program cuts, only what matters then is there. The tool in the spindle and its Z zero become something the user can see, set and confirm.

## 1. The screen today

| Place    | Contents, in order                                                                                                                                                                                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Toolbar  | `MachineToolbar`: `MachineStateBadge`, Feed hold, Resume, Spindle off, `RunStop` (Stop, in every mode, over every dialog)                                                                                                                                                                                                                                    |
| Left     | `RunNavigator`: Operations (plan and setup `Select`, `RunOperations` with `OperationCard` "Pass 3 of 24" and `OperationList`, 5 rows), Connection, Homing, Jog (`JogPad`, pinned at the bottom); then `AlarmPanel`, `DoorPanel`, `LostConnectionWarning`, `ReconnectStatus`, errors                                                                          |
| Right    | `RunInspector`: Position (`LiveDro`: =0, →0, Go to, inputs, G54), `QuickSlots`, workholding line, `ClearanceChip`, `StockCornerLine` ("Planned anywhere", "Comparison only"), `AlignmentPanel`; Run (current tool line, `LiveProgress`, `RecoveryPanel`, `Readiness`, Start run, Resume from…); `RunTools`; `OverridesSection`; Reset (immediate) at the end |
| Under it | `RunDock`: Simulation, Probing, Calibration, Spindle, Laser, Quick cuts, gCode, Console, Machine settings                                                                                                                                                                                                                                                    |
| Windows  | `PreflightDialog` ("Start run?"), `WaitDialog` (tool change, program pause), `HeadChangeDialog`, `LaserStepsDialog`, `SetupChangeDialog`                                                                                                                                                                                                                     |

## 2. Run states

**One definition:** a pure `runView(status, local)` in a new `run-view.ts` beside `machineView()`, and one table `state → panels` that every panel reads. No panel tests `job.phase` for its visibility any more. `local` is what only the window knows: `setupChange`, `probeJobId`. The first match wins:

| #   | State            | From the status                                                                                                |
| --- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | **Disconnected** | `connection.state` not connected, or `connection.lost`                                                         |
| 2   | **Alarm**        | `state` Alarm or Door, or `alarm` set                                                                          |
| 3   | **Tool change**  | `job.phase` `toolChange` or `headChange`; a probe or jog inside it stays here                                  |
| 4   | **Paused**       | `job.phase` `held` or `programPause`, or `state` Hold                                                          |
| 5   | **Stopping**     | `job.phase` `stopping`                                                                                         |
| 6   | **Homing**       | `state` Home                                                                                                   |
| 7   | **Active run**   | `job.phase` `streaming`                                                                                        |
| 8   | **Probing**      | `probeJobId`; a probe started by another window reads as **Busy** (`state` Run or Jog without a job), same row |
| 9   | **Setup change** | `setupChange` waiting                                                                                          |
| 10  | **Stopped**      | the last job ended `stopped` or `failed`, or `lastRun.interruption`                                            |
| 11  | **Finished**     | the last job ended `done`                                                                                      |
| 12  | **Idle**         | the rest                                                                                                       |

Quick cuts, calibration cuts and air passes stream too, so they are active runs.

**What each state shows.** ● open, ○ collapsed but can be opened, ▪ collapsed and locked, – hidden, "off" shown inactive.

| Panel or control                     | Disconn. | Idle, stopped, finished | Active | Paused | Tool change | Setup change | Probing, homing | Alarm |
| ------------------------------------ | -------- | ----------------------- | ------ | ------ | ----------- | ------------ | --------------- | ----- |
| Stop (toolbar)                       | –        | ●                       | ●      | ●      | ●           | ●            | ●               | ●     |
| Feed hold / Resume (toolbar)         | –        | off                     | Hold   | Resume | off         | off          | off             | off   |
| Reset (immediate), Connection's row  | –        | ●                       | ●      | ●      | ●           | ●            | ●               | ●     |
| Connection                           | ●        | ○                       | ○      | ○      | ○           | ○            | ○               | ○     |
| Setup select                         | ●        | ●                       | off    | off    | off         | ●            | off             | ●     |
| Passes                               | ●        | ●                       | ●      | ●      | ●           | ●            | ●               | ●     |
| Tools, Current tool                  | Tools    | ●                       | ●      | ●      | ●           | ●            | ●               | ●     |
| Overrides                            | –        | ○                       | ●      | ○      | ○           | ○            | ○               | ○     |
| Homing                               | off      | ●                       | ▪      | ○      | ○           | ●            | ●               | ●     |
| Jog                                  | off      | ●                       | ▪      | ○      | ●           | ●            | off             | off   |
| Position: numbers, inputs            | –        | ●                       | ●      | ●      | ●           | ●            | ●               | ●     |
| Position: =0, →0, Go to; Quick slots | –        | ●                       | –      | off    | ●           | ●            | off             | off   |
| Workholding and stock corner text    | ●        | ●                       | –      | ●      | ●           | ●            | ●               | ●     |
| Bottom tabs                          | all      | all                     | gCode  | all    | all         | all          | all             | all   |

"●" keeps today's own gates: a shown control can still be refused with its reason.

**Where a wish would hide something needed for safety:**

- **Reset (immediate)** goes to Connection as wished, but into its header row, outside the part that collapses. The row is the first in the left sidebar and stays at the top when it scrolls. If the sidebar is closed, Reset moves into the toolbar beside Stop.
- **Stop and Feed hold** stay in the toolbar and never move. Esc stays feed hold.
- **`ClearanceChip`** hides while neutral. Amber and red stay, in the active run too, and so does the warning that the guard is off.
- **Alarm, door and lost connection** panels go to the top of the left sidebar, under Connection, never into a collapsed part. Homing opens at once.
- **A laser run** keeps the Laser tab beside gCode. **A simulated run** keeps the Simulation tab, which holds its speed.

**Jog in a feed hold.** GRBL refuses to jog in a hold. After a pause Jog and Homing can be opened, but they don't open by themselves: the pad would be all disabled. They return at a tool change, setup change, stop and end. This differs a little from the wish.

**No flicker.** Only the layout waits, never a gate, a button's action or a colour:

- Into the active run: after 0.6 s of streaming. Out of it into Paused: after 1 s, so a short hold moves nothing. Hold and Resume swap at once, in the same place.
- Alarm, lost connection, tool change, setup change and the end: at once.
- Probing and homing change no layout for the first 0.6 s.
- Panels fold with the motion tokens of [ui.md](../conventions/ui.md); with reduced motion they switch.

## 3. Layout

```text
IDLE                                                       ACTIVE RUN
+ Toolbar: state · Hold · Resume · STOP ---------------+   + Toolbar: state · Hold · STOP -----------------------+
| > Connection [OK] [Reset]|            | Position     |   | > Connection [OK] [Reset]|            | Position     |
| v Operations             |            |  X  =0  >0   |   | v Operations             |            |  X           |
|   plan, setup            |            |  Y  =0  >0   |   |   plan, setup (off)      |            |  Y           |
|   pass list (grows)      |  3D view   |  Z  =0  >0   |   |   pass list (grows)      |  3D view   |  Z           |
| v Tools                  |            | Quick slots  |   | v Tools                  |            |  feed, speed |
| v Current tool  [Z0 ok?] |            |  Mach | Work |   | v Current tool   [Z0 OK] |            | Run          |
| > Overrides              |            | Workholding  |   | v Overrides              |            |  Plan   41 % |
| v Homing                 +------------+ Run          |   | - Homing                 +------------+  Pass 3 / 24 |
| v Jog (pinned)           | all tabs   |  Start run   |   | - Jog                    | gCode      |  time left   |
+--------------------------+------------+--------------+   +--------------------------+------------+--------------+

TOOL CHANGE (the window floats over the centre and right, as today)
| > Connection [OK] [Reset]|  Change to                                  |
| v Operations, pass list  |  FLAT 6              <- larger font         |
| v Tools (right click)    |  6 mm · stickout 22  <- smaller font        |
| v Current tool  [Z0 ok?] |  Z zero: jog, probe, =0                     |
| > Overrides  > Homing    |  [status: busy | question | ready]          |
| v Jog (pinned)           |  Skip the tool change          [Continue]   |
```

- **Progress:** the pass's progress goes right below the plan's, as one card in Run. The left list keeps the mark of the running pass.
- **Pass list:** at least 5 rows, then it takes the free height and scrolls by itself. In the active run it gains the space of Jog and Homing. The running pass scrolls into view unless the user has scrolled in the last 10 s.
- **Pass and tool:** hovering, focusing or selecting a pass highlights its tool in Tools. Selection stays, hover goes.
- **Small windows:** under 1280 px the right side is an overlay, as today. Current tool, Overrides and Reset are therefore on the left, always in reach. In a low window Tools collapses first, then the list falls back to 5 rows; Connection's row and the pinned Jog never scroll away.
- **Accordion:** each section folds alone; opening one closes no other. The user's choice is remembered per section in the app settings (`inspectorGroups`), only for the states outside the active run. A state that folds or opens a section doesn't write there, so the user's own arrangement returns. Connection folds on each new connect and opens when it is lost.
- **Bottom tabs:** the active run hides the others (`hidden` in `ViewportDock`) without touching the saved layout. A closed dock stays closed. This changes the rule of [run-layout.md](../modes/run-layout.md) that a run never switches tabs; that text changes with RS4.

## 4. The current tool and its Z zero

**Current tool** (left, under Tools) shows the [spindle tool record](../modes/run.md#the-tool-in-the-spindle-hardening-df712) and a button **Confirm Z0**, then a green chip **Z0 confirmed** whose click takes it back.

**It is a fact about exact values, not a tick.** Main keeps in memory, never in a file, what was confirmed: connection, tool with stickout, G54 X, Y and Z, the [zero level](../modes/z-reference.md) and its surface, plan and setup, tool length offset and the homing it was made under. It stands only while all of them equal the live values. An event nobody thought of therefore clears it too.

| Clears it                   | Events                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The tool                    | another tool set or recorded, tool unknown, a tool-change wait begins, another stickout, laser head in or out                                                  |
| Homing and position         | homing starts (one axis too), homing lost, position unverified                                                                                                 |
| The zero                    | any write to G54: =0, probe, tool setter, Quick slot, undo, console, anchor mark; also when the new Z is the same. G92, tool length, another coordinate system |
| The reference               | another surface or level, level unknown, setup change, new or turned piece, another plan or setup, a changed Z reference in the plan                           |
| The connection              | any alarm, disconnect, lost connection, reconnect, controller restart, "The machine lost power", app restart                                                   |
| A program of unknown effect | a gCode file or console line that moves the zero or names another tool                                                                                         |
| By hand                     | the chip                                                                                                                                                       |

A clean Stop, a feed hold, the end of a program and an ordinary jog keep it. **Not detectable:** a tool that slipped, broke or was swapped by hand without telling the app. The (i) says so.

**Confirming** needs: tool known, homed, position verified, Z zero set, surface known, machine Idle or waiting at a tool change. Nothing confirms by itself, not even a probe.

**It replaces** ([UXR4](../modes/run.md), at start, resume and Continue), when it stands and the tool is the one needed:

- "Z zero is already right" and "Z was set before the start".
- "The zero was set with another tool" (`zeroTool`).
- The wait at the first tool, by the skip below.

**It never replaces:** a lower, other or unknown surface (`zeroOther`, `zeroLevelUnknown`) and the refusal for the same tool; Z travel (`zeroMisses`); a work offset or homing check; any X/Y or alignment question; the zero at a setup change; which piece is on the machine; unfinished earlier passes and overcut; laser focus; air pass checks; the check that the probe is connected. These are about something else than "this tool's tip is at Z0".

**Skipping the tool change.** When the current tool is the one needed, Start, Resume and Continue offer **Skip the tool change** beside **Wait at the tool**; waiting is preselected. If Z0 isn't confirmed yet, the choice reads **Tool and Z0 are right** and confirms both. The host checks again when the program starts, as it does for [`keepTool`](../modes/run-operations.md#implementation-ro4): tool, stickout and confirmation, else it waits at the tool. Later tool changes always wait. A quick cut since the stop refuses `keepTool` today; a confirmation made after that cut lifts it.

**Set as current.** Right click on a tool in Tools, or its menu button, in a tool change, setup change, idle or stopped, with the spindle off. It clears the confirmation. In a tool change, Continue still asks for the tool the program needs: another one can't satisfy it. Setting and confirming are commands of the user's window only; agents can't call them on a real machine.

## 5. "Run this alone"

The design is in [proposal-run-one-operation.md](proposal-run-one-operation.md). The right click on a pass is its way in; the entry is named **Run this alone** instead of "Run only this…".

- **Stopped, finished, idle:** opens "Start run?" with that pass chosen.
- **Tool change:** the waiting run has to end first. One confirmation names both: "End this run and run Pocket 2 alone?" **Resume from…** stays possible afterwards from the record.
- **Setup change:** passes of the setup now on the machine only. The waiting change stays and comes back afterwards.
- **Paused:** not offered; Stop first.

| Question | Recommended                                                                                                                                                                       |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RNQ1     | (a) a tick per earlier pass that was cut. In a later slice; until then only [proven](../modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691) cuts count |
| RNQ2     | (a) the same moves, no extra depth                                                                                                                                                |
| RNQ3     | (a) the second switch "Whole setup, One operation" beside "Cut, Air pass"                                                                                                         |

**Smallest safe slice:** RN-a to RN-c and the menu entry. A whole pass, not a level; earlier cuts proven by the record; always waits at the tool; the program ends after the pass with the spindle off, up at the top. Everything not proven is refused with its reason. The simulation first, then the real machine.

## 6. Anchor mark

**The cut.** A new kind in [Quick cuts](../modes/run-quick-cuts.md), 0.2 mm deep by default, 0.05 to 1 mm. It goes straight down where the tool stands: Z up, spindle on, down, up. No X or Y move is in the program. The point defaults to the work zero; if the tool isn't over it within 0.02 mm, the cut is refused and **Go to** is offered. Tool: the current one or a chosen one, with the usual tool change; V-bits are allowed here. It needs homing, work zero, and Z0 for that tool on the surface being marked. The (i) says that a pointed tool gives the best mark and that a pass that cuts there removes it.

**The project keeps** one mark per setup: work X/Y, machine X/Y, machine, tool, depth, date. An optional field of the project document, written by one command after the cut has finished, so nothing is migrated. Without an open project the mark is cut but not kept, and the panel says so.

**In Calibration,** a row "Anchor mark" with its coordinates and:

- **Cut…** opens Quick cuts with it chosen.
- **Go to** uses [Go to](../modes/run-goto.md) at the safe height, X/Y only. It doesn't go down.
- **Adjust work zero from here…** after the user has jogged onto the mark. The new G54 X/Y is the machine position minus the mark's work X/Y.

**Against adjusting by mistake:**

- A window shows ΔX, ΔY and both zeros, before and after, and asks. No change happens without it.
- Z never changes. Homed, Idle, position verified, same machine and same setup are required.
- Over 2 mm it needs an extra tick; over 10 mm it is refused: that is not a homing error, set the zero in the ordinary way.
- The zero must be unchanged since the window opened, else it computes again.
- **Undo zero change** takes it back. It clears Z0 confirmed, as every zero change does.

## 7. Start windows (DF1665)

Today `PreflightReason` shows nothing while the check runs, so a disabled Start is all there is. One `StartStatus`, right beside the button and of fixed height, replaces it in "Start run?", the setup change and the tool change. It always shows exactly one of:

| State    | Shows                                              | Button           |
| -------- | -------------------------------------------------- | ---------------- |
| Busy     | spinner, what is checked, progress when known      | off, "Checking…" |
| Question | the open question; a click leads to it (as DF1656) | off              |
| Refusal  | the reason and the way out                         | off              |
| Ready    | green check                                        | on               |
| Starting | spinner, "Starting"                                | off              |

It comes from one pure function; a disabled button with no status can't be expressed. Busy appears after 150 ms and stays at least 400 ms. Questions that are open show during the check too, so the user can answer meanwhile.

RS5 begins with screenshots of every state and with timing the check on a large plan, then decides what can run before the window opens. A check made early counts only for the same program, zero and machine state, and the host still checks at the start.

## 8. Smaller wishes

- **Yellow =0:** main has them orange since 2026-12-27 (DF1519), asked for by the user to tell them from →0. That is newer than the version the user runs. It meets the purpose, not the exact colour: yellow is the accent, the colour of motion and nearly that of warnings. RSQ1.
- **Quick slots (DF1676):** a switch **Machine | Work** in the header, remembered in the app settings. It changes only the labels; the slots stay stored in machine coordinates. Work needs a work zero. The Zero slots are themselves G54 offsets and always read in machine coordinates.
- **Tool change window:** the tool's name takes the large font, diameter and stickout the small one. The head and setup change windows do the same.

## 9. Slices

Each one ships alone, with its docs. Tests are unit and component tests unless named; an e2e uses the virtual machine.

| Slice   | What                                                                                                            | Files                                                                                                    | Tests                                                                                                           | Needs              |
| ------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------ |
| **RS1** | Tool name large, facts small; Connection collapses to "OK" with Reset in its row, at the top; =0 colour by RSQ1 | `RunDialogs`, `Run.module.css`, `RunNavigator`, `RunInspector`                                           | Reset shown with Connection and with the sidebar closed; opens when lost                                        | –                  |
| **RS2** | `runView()`, the panel table, the delays; nothing looks different yet                                           | new `run-view.ts`, `machine-state.ts`                                                                    | every phase × GRBL state gives one state; Stop and Reset in every column; a 0.5 s hold changes nothing          | –                  |
| **RS3** | Left and right in the new order, one progress card, taller list, pass highlights tool                           | `RunNavigator`, `RunInspector`, `RunOperations`, `RunProgressView`                                       | order, highlight by hover and keyboard, list height at 720 px                                                   | RS1                |
| **RS4** | The active run hides and folds; only gCode below                                                                | `RunNavigator`, `RunInspector`, `RunDock`, `QuickSlots`, `Dro`                                           | e2e: run, short hold, long hold, tool change, stop, alarm; saved layout unchanged                               | RS2, RS3           |
| **RS5** | `StartStatus` in the three windows; the check measured                                                          | `PreflightBlocker`, `RunDialogs`, `SetupChangeDialog`, `run-store`                                       | each state; never disabled without a status                                                                     | –                  |
| **RS6** | Quick slots Machine, Work                                                                                       | `QuickSlots`, `quick-slots.ts`, settings                                                                 | labels in both, inch, no work zero                                                                              | –                  |
| **RS7** | Z0 confirmed: record in the host, then the button. It replaces no question yet                                  | `src/core/run/host/client.ts`, new `z-confirmed.ts`, status schema, `RunInspector` or RS3's Current tool | one test per event in section 4, and any changed value clears it                                                | –                  |
| **RS8** | Set as current, skip the tool change, the replaced questions                                                    | `job.ts`, `client.ts`, `RunDialogs`, `SetupChangeDialog`, `RunTools`                                     | the "never replaces" list, one test each; stale confirmation at start waits at the tool; emulator: no `M0` once | RS5, RS7           |
| **RS9** | Anchor mark: a the cut, b project field and Go to, c Adjust                                                     | `quick-cuts.ts`, `QuickCutsPanel`, `CalibrationPanel`, `document.ts`, a new command                      | program has no X or Y; limits 2 and 10 mm; undo; e2e on the virtual machine                                     | –                  |
| **RN**  | Run this alone, section 5                                                                                       | see its proposal                                                                                         | see its proposal; entry offered only in the states of section 5                                                 | core: –, menu: RS3 |

**In parallel:** RS1, RS2, RS5, RS6, RS7's core, RS9a and RN-a. **One after the other,** since they touch the same files: RS1 → RS3 → RS4, and RS5 → RS8. RS8 changes when a real cut starts without a wait: it gets a review of its own and a try on scrap before it is installed for daily use.

## 10. Questions for the user

- **RSQ1 – colour of =0.** (a) Keep the orange that is already built. (b) Yellow, the same as the accent and close to warnings. _Recommendation: (a), decided on seeing it._
- **RSQ2 – a feed hold.** (a) Jog and Homing stay collapsed and can be opened; GRBL can't jog in a hold anyway. (b) They open by themselves, greyed out. _Recommendation: (a)._
- **RSQ3 – "Run this alone" in a tool change ends the waiting run.** (a) Yes, after one confirmation; Resume from… stays. (b) Offer it only once stopped. _Recommendation: (a)._
