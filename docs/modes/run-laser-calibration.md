# Run: laser calibration

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slice LZ5 of [proposal-laser.md](../plans/proposal-laser.md#54-calibration-offset-and-a-test-grid)) · Head switch, steps, safety list: [run-laser.md](run-laser.md) · The values: [library.md § Laser head](../architecture/library.md#laser-head) · Code: `src/core/run/laser-tests.ts`, `src/core/run/laser-test-job.ts`, `src/renderer/src/modes/run/LaserTestDialog.tsx`

Three tests measure what a laser head needs before it marks: where the beam is (**Offset**), how high it must stand (**Focus**) and what power and speed suit a material (**Grid**). Each is a run job with head changes, so the switch, the power ticks, the stop, the restore and the safety list are those of [run-laser.md](run-laser.md), unchanged. Opened with **Calibrate…** in Run's [Laser tab](run-laser.md#the-laser-tab).

Order: Offset, Focus, Grid. Focus and Grid are refused (`unmeasured`) until the machine has an offset and a first focus height; the Offset test gives both.

## The reference

At Start the **tool tip stands on the test piece**: it touches the surface with the spindle stopped. The host takes that machine position, so no test depends on G54 or Z0, and a lost position ends the measurement with its run. Every test first raises straight up to the machine's top; all moves between places are made there.

With the tip on a mark at `T` and the beam in focus on the same mark at `L` (both machine positions):

| Value            | Formula                | Sign                                                                                                  |
| ---------------- | ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `offset` X, Y    | `T − L`                | Beam axis minus spindle axis, as [LZ4 uses it](alignment.md#laser-witness-marks): `P = mark − offset` |
| `focusBelowNose` | `L.z − T.z + stickout` | Below the nose is positive; LZ4: `focus Z = surface + focusBelowNose − stickout`                      |

The **stickout** is measured by the user and entered in the dialog: nothing DFYOM stores says how the tool sits now.

## Offset

1. Make a small mark with the tool (a V-bit is best) or use a witness cross. Leave the tip on its centre, touching. Spindle stopped. **Start**.
2. The head rises; the [head change](run-laser.md#the-dialog) asks for the spindle's supply, then switches.
3. Jog the beam to the mark. The module's focus aid or the sharpest spot gives the height. **Test fire** burns the 2 mm cross of LZ4 with the power and speed entered there; the fields start empty.
4. **Beam on mark** takes X and Y. **In focus** takes Z.
5. **Finish** switches back. The dialog asks for the stickout when a height was taken; **Save** writes the values to the library machine.

- **Pointer or cross:** whether the red pointer of a module meets its invisible beam is not known ([facts](../plans/proposal-laser.md#the-users-module-laser-tree-r2)). The reading says whether a test fire was made at that very place (within 0.05 mm); without one it shows **Not fired here**. It is a warning, not a refusal: the Grid shows an offset that is wrong.
- **Implausible readings are refused** (`offsetRange`): under 5 mm (the machine was not moved) or over 300 mm on an axis; the same limit for the focus height (`focusRange`).
- The test fire is bounded as in LZ4 (10 s at most, inside the travel) and by the laser's own `S` range (`laserRange`). Only an Offset test and a [session](run-laser.md#the-laser-tab) take a power from the window; every other program fires with its own.

## Focus

Short lines at stepped heights around the stored focus; the thinnest is the focus. Nine lines of 10 mm, 2 mm apart, 0.5 mm in Z between them, the front one lowest. The front line is 20 mm and the middle one 15 mm long, so they can be counted from either end. Power and speed are the user's. Z moves are dark rapids.

Picking line `i`: `focusBelowNose = line height − surface + stickout`. At the first or last line the dialog says to repeat: the focus may lie beyond.

**Why this and not only In focus:** the manual and the product page of the user's module disagree by 2 mm, and the depth of focus of a 0.03 mm spot is a few tenths.

## Grid

Squares of hatched lines: power rises from left to right, speed from front to back.

- **Bounds are the laser's and the machine's:** power up to 100 % and not under `$31`'s share; speed up to the lower of the machine's maximum feed and `$110`/`$111`. The fields start at even steps through these bounds (20–100 %; a fifth of the top speed to all of it, 5 × 5). They are limits, not advice: DFYOM has no values for a material.
- **Told apart by ticks, not text:** column `i` has `i` short strokes in front of it, row `j` has `j` to its left. They burn first, at the grid's highest power and slowest speed, so they show even where the cells do not. The dialog draws the same picture.
- **Weakest first:** the cells burn in order of power ÷ speed, so a grid that gets too strong can be stopped with the useful cells done. The picker works after a stop too.
- **Line interval:** the laser's spot size, when it is entered; else it is asked.
- **Speed not reached:** a fast cell is too short to reach its speed. `M4` lowers the power with the speed, so the energy per mm is right; the dialog names the speed reached.
- Pick the cell that looks right, name it, choose the material: **Save preset** appends a [laser preset](../architecture/library.md#laser-head) with its power, speed, passes and line interval.

## Where it burns

The marks lie behind and to the right of the tool tip: the tip stands at the front left corner of the area, so the place is seen before anything burns.

| On        | Checked                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stock** | The open plan's setup: the area lies on the stock (`offStock`), the tip is at its height (`tipHeight`), and the [way checks](alignment.md#the-way-checks) of a laser mark: tool, spindle nose and module against the stock, its base and the workholding |
| **Scrap** | The size of the piece behind and right of the tip, entered (`offScrap`); the tool, nose and module against the surface; the user ticks **No clamps in the way**, with the space the heads need shown beside it                                           |

Always: homed, Idle, spindle stopped (`spindleOn`), the [soft limits and the work area](run.md#work-area-rv7), the feed limits. The same build runs in the check and again at Start. **Tool out** adds the stop that asks for the tool to be taken out before the laser (as LZ4's), for a tool that would reach below the focus (`toolInTheWay`).

Focus here is refused in these programs (`laserCalibration`): it would shift the heights that are being measured.

## Who and when

`run.laserTest.check` (moves nothing), `run.laserTest.start` (a job) and `run.laser.calibrate` (writes the library machine; the open connection [follows](run-machine.md#edits-of-the-connected-machine-df1229)) are window commands: `agentTool: false`, 0 characters of `tools/list`. `run.laserTest.start` needs the safety list on a real connection, as every laser run; main and the host each refuse without it. The step `measure` is part of `run.job.laser`, window only too.

**Closing a dialog while it fires** (**Close**, or Esc as everywhere) stops the run: the beam is off and the spindle's settings go back. A click beside the dialog does not close it then. That holds for the steps of every laser run, not only these tests.

**Limit:** the readings and the picture last as long as the window; a restart before Save loses them.

## No trace

A test is not a cut: as an [air pass](run-air-pass.md#no-trace) it leaves the last cut's run record, operation record, program and journal untouched, and makes none of its own (`startJob` in `src/core/run/host/client.ts`; hardening DF1231). A stopped cut can still be resumed after it, also at the next launch. After a Stop, an alarm or a lost connection nothing is offered for the test; the spindle's settings have [their own record](run-laser.md#the-restore).

## Testing

`laser-tests.test.ts` (signs, the closed loop with a planned mark, both programs' goldens in `src/core/run/__golden__/laser/`, refusals), `host/laser-tests.test.ts` (measure, bounds, beam off at stop, hold and lost connection), `commands.laser-test.test.ts` (who may start, checks, saving), `LaserTestDialog.test.tsx`, `e2e/run-laser-calibration.e2e.ts`.
