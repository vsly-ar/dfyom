# Plan: laser passes

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slice LZ6 of [proposal-laser.md](../plans/proposal-laser.md#7-slices)) · The other laser pass, the witness mark: [alignment.md § Laser witness marks](alignment.md#laser-witness-marks) · The program: [grbl.md § Laser marks](../architecture/grbl.md#laser-marks), [§ Split files](../architecture/grbl.md#split-files) · The run: [run-laser.md](run-laser.md) · Code: `src/core/plan/passes/laser.ts` (model), `src/core/plan/laser-work.ts` (what is drawn), `src/core/geometry/hatch.ts`, `src/core/plan/laser-marks.ts` (the laser's lane: power, checks, toolpath)

Two pass types draw a design operation with the machine's laser head: `laserLine` follows its lines, `laserFill` hatches its area. They share one lane with the witness marks: the same checks, strokes, post blocks and Run steps. Nothing here is a second way to do the same thing.

## Model

| Operation          | Pass        | Draws                                                                              |
| ------------------ | ----------- | ---------------------------------------------------------------------------------- |
| `line`             | `laserLine` | Its paths                                                                          |
| `profile`          | `laserLine` | Its outline itself, not offset by a tool radius                                    |
| `pocket`, `facing` | `laserFill` | The area without its islands; a facing without a region: the stock's whole up face |
| Any other, a slope | –           | Not offered (a sloped floor would leave the focus)                                 |

- **Stored:** the pass with its type and params, nothing else. At most one per operation; no tool, no feeds row.
- **In the machining view** (`machiningDTO` → `expandLasers`) each enabled one is an operation of the laser's lane, with `laser: LaserWork`: `<op>_laserFill` beside the cut, or the operation itself instead of it. Like a mark it is in `setup.operations` but not in `LoadedPlan.operations`, so no tool run, stock or milled toolpath depends on it.
- **Order:** after everything the spindle cuts in its setup, with the marks, in the order of the passes. One switch of the head per setup.
- **Already cut** ([DF694](run-operations.md#the-same-piece-or-a-new-one-hardening-df694)): a run never marks a drawn operation as cut. An operation already cut is not drawn on again.

### Instead of the cut

`laserLine` always takes the place of the cut: a milled line is gone. `laserFill` draws on the floor when the operation is cut, and where the area lies when it is not; a through pocket has no floor, so there it only replaces.

- Adding or enabling a pass that replaces switches the cutting pass off; enabling the cut switches the laser pass off. Switching a replacing laser pass off brings the cut back: an operation is never silently without both (rule `lastCut` as before).
- The design unit leaves the part of the machining view (`LoadedPlan.uncut` keeps it for the drawing), so the simulation and later operations do not count on material that is still there. When another operation starts from that cut, the pass is refused (`keepsCut`).
- Its tool is in no tool run, no tool change and no stickout run (`drawnOperations`, `unmilledTest`).

## Parameters

| Param                    | Pass | Default                                   | Notes                                                                                                         |
| ------------------------ | ---- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `laserPreset`            | both | –                                         | A preset of the plan's machine. An entered value wins over it                                                 |
| `power`, `speed`         | both | the preset's                              | Without either: `noParams`. DFYOM suggests none for a material; the [Grid](run-laser-calibration.md) finds it |
| `passes`, `zStepPerPass` | both | the preset's, else 1 and 0                | As a mark's. Every second pass runs back along the drawing                                                    |
| `toolOut`                | both | off                                       | The fix of `toolInTheWay`, as a mark's                                                                        |
| `lineInterval`           | fill | the preset's, else the laser's `spotSize` | Neither: `noInterval`                                                                                         |
| `angle`                  | fill | the preset's, else 0°                     | Direction of the lines, from X                                                                                |
| `overscan`               | fill | 1 mm                                      | Dark run before and after each line                                                                           |
| `bothWays`               | fill | on                                        | Off: every line burns in the same direction                                                                   |
| `outline`                | fill | off                                       | Also burns the edge, after the lines                                                                          |

## The hatch

- **Area:** half a spot inside the edge, so the burnt line ends at it. Each separate piece has its own rings; even-odd, so islands stay free.
- **Lines** lie on a raster of `interval` centred on the area, so an interval larger than the area still gives one line. A line is cut where the area is, and stops at the stock's edge.
- **Order:** neighbouring lines of one column first, then the nearest next column: a ring around a hole is filled one side after the other, not across the hole at every row.
- **Overscan:** `G1` with `S0` before and after the line at its feed, so the beam is on at full speed only. Links between lines are dark `G0` (the proposal had `G1 S0`: slower, and `G0` is dark by itself in laser mode).
- **Limit:** 40,000 lines in a pass (`LASER_STROKES_MAX`), else `tooDense`, found before the lines are made.

## Checks

Those of the [marks](alignment.md#laser-mark-checks), findings `plan.laser`, plus:

| Rule                          | When                                                               |
| ----------------------------- | ------------------------------------------------------------------ |
| `cutToo`, `throughFill`       | The operation is cut too, and the laser can only replace that cut  |
| `keepsCut`                    | Another operation starts from the cut that the laser would replace |
| `noInterval`, `laserInterval` | No line interval is known; it is 0 or less                         |
| `laserOverscan`               | The overscan is below 0                                            |
| `tooDense`                    | More than 40,000 lines                                             |

The milled operations of the setup are checked against the module too: [module-clearance.md](module-clearance.md).

The way checks and the travel (`outsideReach`, `plan.machine` `travel`) count the overscan: the head really goes there. The surface under a fill is read along its own lines or, for a dense one, a coarser raster of at least 0.5 mm. A setup that mills nothing takes Z0 with the tool named in the plan: [below](#a-setup-that-mills-nothing-df831). Tiled and tilted setups are refused ([DF790](../plans/hardening.md#intake-user-feedback-goes-here)).

## A setup that mills nothing (DF831)

Etching a plain plate: every operation of the setup is drawn, none is cut (no enabled cutting pass). The focus height counts from a tool's tip, so a tool still takes Z0: **the zeroing tool**, the one in the spindle. Its stickout puts the nose, and so the focus, at the height the program assumes. User decision Q260 (2026-12-14).

- **Which tool:** the setup's `zeroTool` (`plan.setup.update { zeroTool, zeroStickout }`; in Plan the setup's **Z0 tool** and **Stickout**). Absent, the default, in this order: the tool left in the spindle by the setups before (the last milled tool of the nearest setup that mills, or that setup's own zeroing tool); else the plan's first milled tool (the next setup's first tool when this one comes first); else the plan's first tool copy (the one a drawn operation keeps for its cut). The plan has no tool at all: `noZero`, as before. A setup that mills something always counts from its last milled tool and ignores `zeroTool`.
- **Stickout:** as for milling (`knownStickout`): the setup's `zeroStickout`, else for a default from a milled setup the stickout of the operation it comes from, else the library tool's. A drawn operation's own stickout does not count: Plan does not show it. Neither: `stickoutUnknown` (field `zeroStickout`), never the flute length.
- **Heights:** exactly those of a milled Z0 with that tool: focus Z = surface + `focusBelowNose` − stickout, the travel height as [the marks'](alignment.md#laser-witness-marks). The [way checks](alignment.md#the-way-checks) and **Take tool out** (`toolOut`) stay: the tool is taken out at the tool-change position without touching Z0.
- **Stored:** `zeroTool: { tool, stickout? }` on the setup, optional (`tool`: the plan's tool copy; a library tool takes a copy). No schema version change; a setup without it behaves as before. A setup that is split copies it; merged ones keep the first one's.
- **The program** ([grbl.md](../architecture/grbl.md#laser-marks)): the zeroing tool is tool 1 with the planned stickout in the header, its tool change marker and, when it is not known to be in the spindle, `M0 ;Install T1 …, then zero Z`; the line `(Laser only: zero Z with T1, the spindle stays off)`. The spindle never starts; then the head change as in every laser program. Saved, it is the laser's file only ([split files](../architecture/grbl.md#split-files)).
- **Module:** nothing is milled, so the [module check](module-clearance.md) says nothing and **Laser module** is not offered.

## Run

As the marks: the [head switch](run-laser.md#the-switch), the [safety list](run-laser.md#laser-safety), [Frame, Focus check, Test fire, Start laser](run-laser.md#laser-steps). Frame goes around everything the laser draws in the setup. No air pass, and no start at a laser pass (`airPassHead`, `laserStart`).

The travel height stands at least 2 mm above the focus (DF830), so the steps can always tell the two apart and **Focus here** has room upwards.

## In the views

- **Passes:** "Laser line" and "Laser fill" in **Add pass**, group Laser, only when the plan's machine has a laser head. An operation drawn instead of cut shows the laser as its head, and only the Passes tab.
- **Decal** (token `--laser`): what the beam burns, on the surface it burns. It grows with the simulation in Plan, and is drawn whole in 3D and in Run. No material is removed.
- **Drawing:** the beam's path, not the spindle's, without a cut width.
- **Time:** the laser's toolpath is timed by the [planner model](plan-v0.1.md) of every other one, acceleration and `S0` runs included; Plan's estimate and `plan_get`'s `seconds` add it.
- **Agents:** `plan.pass.*` with the two types; `plan.operation.list` says `laserFill`, the id to ask `plan.toolpath.get` for.

## Testing

`hatch.test.ts` (holes, necks, angles, an interval larger than the area, order), `laser-passes.test.ts` in `src/core/plan` (model, refusals, checks) and in `src/core/post` (goldens, the oracle: the beam is on only inside a drawn stroke, at constant Z; split files), `laser-scene.test.ts`, `LaserPasses.test.tsx`, `e2e/run-laser-passes.e2e.ts` (Plan to a simulated run). A setup that mills nothing (DF831): `laser-only.test.ts` in `src/core/plan` (the Z0 tool, its defaults and heights, the refusal, the module check) and in `src/core/post` (the program, split, `plan.export`), `e2e/laser-only.e2e.ts` (a plate etch from Plan to the end of a simulated run).
