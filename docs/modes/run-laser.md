# Run: the laser head

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slice LZ3 of [proposal-laser.md](../plans/proposal-laser.md#7-slices); the post writes no head changes before LZ4, so only external files carry them) · Facts: [proposal-laser.md § 1](../plans/proposal-laser.md#1-grbl-11-laser-facts) · The machine's laser: [library.md § Laser head](../architecture/library.md#laser-head) · Rules: [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine) · Code: `src/core/post/grbl/head-change.ts`, `src/core/run/laser-switch.ts`, `src/core/run/host/head-keeper.ts`, `src/core/run/host/host.ts`

A laser on GRBL 1.1 uses the spindle's output: `$32=1` turns laser mode on and `$30`/`$31` become its `S` range. A run that uses both heads switches these three settings at each **head change** and leaves the controller as it was. Assumed: standard GRBL 1.1 with one PWM output. No second output and no other command is used, whatever `wiring` says ([§ 2.1](../plans/proposal-laser.md#21-wiring-a-separate-signal-not-a-separate-connector)).

## The marker

`(DFYOM HEAD CHANGE n: laser <name>)` and `(DFYOM HEAD CHANGE n: spindle)`, a comment line of its own. `headChangeLine` writes it and `parseHeadChange` reads it, both in `head-change.ts`: the post (LZ4) and the sender share that file. A `$` line never stands in a program.

## Program check

`headChanges(lines)`, in the checks of a file run and again in the machine host before a start. Refused with `run.program`, one issue per line:

| Rule                | When                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `headMarker`        | A line meant as a marker that does not read: it would stream as a comment                                                 |
| `headOrder`         | Two changes to the same head in a row, or a start at a line inside a laser stretch (its lines would run with the spindle) |
| `headOff`           | No `M5` before the change                                                                                                 |
| `headTool`          | A tool change while the laser is the head                                                                                 |
| `headConstantPower` | `M3` in a laser stretch: it fires at a standstill                                                                         |
| `headSpeed`         | The first spindle start after the laser has no `S`: the modal one is the laser's power                                    |
| `noLaser`           | The connected machine has no laser head                                                                                   |

An air pass of a program with head changes is refused (`run.airPass`, rule `airPassHead`). The host also refuses (`run.state`) a controller without `$30`–`$32` (`noLaserMode`) or built without `V` (`noVariableSpindle`).

A program may end in the laser head: the run changes back by itself before it ends.

## The switch

The sender stops streaming before the marker, waits until every line is answered and a new report says Idle, and the run is in phase `headChange`.

| Stage       | To the laser                                                                                                                                                                                                                          | To the spindle                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `confirm`   | Waits for the operator; nothing is written                                                                                                                                                                                            | –                                                                                                                          |
| `switching` | Main saves the [record](#the-restore); the host compares it with the controller's `$$`; a new report must say Idle; `M5 S0`, then `$G` must answer `M5`; the settings that differ, in the order `$32=1`, `$30`, `$31`; `$$` read back | At once, without asking: `M5 S0` confirmed, then `$30`, `$31`, `$32=0`, those that differ; `$$` read back; the record goes |
| `power`     | –                                                                                                                                                                                                                                     | Waits for the laser's supply to be ticked off; skipped with a confirmed separate signal                                    |

- **Order:** `$32=1` is written first and `$32=0` last, so a controller left half way always says laser mode and no run starts on it.
- **Not confirmed** (a line refused, the read-back missing or different): the run ends with `run.settings` through the controlled stop, and the settings are [restored](#the-restore). Nothing of the laser stretch is sent.
- **Pause** during the wait holds it: the change is refused until Resume. **Stop** ends the run; a switch under way writes nothing more after the line it is at, then restores.
- These writes make no settings backup and no library snapshot ([DF233](run-grbl-settings.md#the-write)): they are the run's, and undone by it.

## The dialog

Every head change of a machine whose signal is not confirmed separate (`laserNeedsPowerCheck`) has a tick: **Spindle power off** on the way to the laser, **Laser power off** on the way back. Main and the host each refuse a change without it (`run.state`, rule `powerOff`), so a window that forgets it changes nothing. The button is not the dialog's default: no key confirms a head change. The text says to switch the supply off, never to unplug.

**Who may tick.** On a real connection only a person in the window: `run.job.headChange { jobId, n, line?, powerOff }`, `machine: true` and not an agent tool. [§ 5.1](../plans/proposal-laser.md#51-who-may-do-what) left the tick open; the safer reading was taken, as DFYOM cannot see which device has power. `run.job.continue` is refused there (rule `headChange`), from the window too. On the virtual machine there is no supply: `run.job.continue` ends a head change for every source, and `job.wait` names it (`waiting.kind: 'headChange'`).

**Before a spindle run** on a machine with a laser, the pre-flight and the confirmations of a spindle start, a quick cut, a calibration cut and a stock outline scratch show the line **Laser power off**, under the same condition, in simulations too. It is a reminder, not a tick ([§ 3.3](../plans/proposal-laser.md#33-the-shared-output-interlock)).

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
- **With `$32=1`** every file is refused, a laser job too: DFYOM cannot yet frame or watch a whole laser run (hardening DF781).

## Testing

`head-change.test.ts` (marker, program check), `host/head-switch.test.ts` (main and host on the emulator, over a loopback serial line and the virtual connection: switch and back, every [restore](#the-restore) case, the record before the first write, lying and refusing controllers, every move of [DF771](#refusals-in-laser-mode)), `commands.laser.test.ts` (who may confirm, refusals, `spindleMode`, `laserFile`), `main/persistence/head-restore.test.ts`, `LaserHead.test.tsx` (the window), `e2e/run-laser-head.e2e.ts`. The motion tap proves the beam: power only in feed moves of a laser stretch, and no spindle run with `$32=1`.
