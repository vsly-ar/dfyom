# Plan: laser passes

Status: implemented (hardening [DF234](../plans/hardening.md#intake-user-feedback-goes-here), slice LZ6 of [proposal-laser.md](../plans/proposal-laser.md#7-slices)) · The other laser pass, the witness mark: [alignment.md § Laser witness marks](alignment.md#laser-witness-marks) · The program: [grbl.md § Laser marks](../architecture/grbl.md#laser-marks), [§ Split files](../architecture/grbl.md#split-files) · The run: [run-laser.md](run-laser.md) · Code: `src/core/plan/passes/laser.ts` (model), `src/core/plan/laser-work.ts` (what is drawn), `src/core/geometry/hatch.ts`, `src/core/plan/laser-marks.ts` (the laser's lane: power, checks, toolpath)

Two pass types draw a design operation with the machine's laser head: `laserLine` follows its lines, `laserFill` hatches its area. They share one lane with the witness marks: the same checks, strokes, post blocks and Run steps. Nothing here is a second way to do the same thing.

## Model

| Operation            | Pass                                      | Draws                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line`               | `laserLine`                               | Its paths                                                                                                                                                                                                               |
| `profile`            | `laserLine`                               | Its outline itself, not offset by a tool radius                                                                                                                                                                         |
| `pocket`, `facing`   | `laserFill`                               | The area without its islands; a facing without a region: the stock's whole up face                                                                                                                                      |
| `mark` (Design, LZ7) | `laserLine` or `laserFill`, by its `fill` | Its outline and open paths, or its areas with the open paths traced after them ([several shapes](design-mark.md#several-shapes-df1364)); the operation's only pass, kept ([design-mark.md § Plan](design-mark.md#plan)) |
| Any other, a slope   | –                                         | Not offered (a sloped floor would leave the focus)                                                                                                                                                                      |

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

Etching a plain plate: every operation of the setup is drawn, none is cut (no enabled cutting pass). Something must still take Z0. User decision (2026-12-14, replacing Q260's "the tool in the spindle"): **the laser's leg**. The user's module has a retractable metal leg; flipped down onto the stock it holds the module at its recommended focus distance (confirmed by the user, so no offset is stored). The operator, with no tool in the spindle, lowers Z until the leg touches (or probes Z with the leg down), sets Z0 there and raises the leg. **Z0 is then the focus on the surface.** Assumed: the leg, raised, stays above the nozzle.

- **Z0 by:** absent `zeroTool`, the leg (the default). A setup may name a tool instead, for a laser without a leg (`plan.setup.update { zeroTool, zeroStickout }`; in Plan the setup's **Z0 by** under Links and heights: **Laser leg** or one of the plan's tool copies, and then **Z0 tool stickout**; a library tool through the command). That tool is put in only to zero Z; the focus counts from its tip, its stickout the plan's [one for that tool](plan-v0.1.md#stickout-in-the-plan-df945) (`zeroStickout` sets it, for every use of the tool copy; the recommended one of a tool that mills nothing is its min). `null` goes back to the leg. A setup that mills something always counts from its last milled tool and ignores `zeroTool`.
- **Heights:** the leg is taken as a tool whose tip is the focus (stickout = `focusBelowNose`), so the height math is that of a milled Z0: focus Z = surface + `focusBelowNose` − stickout = the surface (0 on the top); the travel height as [the marks'](alignment.md#laser-witness-marks), at least the clearance height. With no tool in the spindle the [way checks](alignment.md#the-way-checks) check the nose and the module only, and there is nothing to take out (`toolOut` is ignored). With a tool: exactly the heights of a milled Z0 with that tool, and `toolOut` as for marks. `focusBelowNose` missing: refused as for every laser mark.
- **Stored:** `zeroTool: { tool, stickout? }` on the setup, optional. No schema version change; a setup without it takes the leg. A setup that is split copies it; merged ones keep the first one's.
- **The program** ([grbl.md](../architecture/grbl.md#laser-marks)): with the leg, no tool and no tool change; the header says `(Laser only: no tool in the spindle, the spindle stays off)` and `(Laser leg down: touch off or probe Z there, then leg up)`, the focus line `(Focus height: Z0, set with the laser leg)` (Run then shows no planned stickout). With a tool: it is tool 1 with its stickout, `M0 ;Install T1 …, then zero Z` unless it is known to be in the spindle, and `(Laser only: zero Z with T1, the spindle stays off)`. Either way the spindle never starts; then the head change as in every laser program. Saved, it is the laser's file only ([split files](../architecture/grbl.md#split-files)).
- **Run:** with the leg, the pre-flight's tools say **None · laser leg** with the steps under its (i), Current tool is none, and the setup change's start card says to lower the leg, touch off or probe Z and raise it; the Focus check still runs at the first laser pass. With a tool: that tool, as a first tool.
- **Module:** nothing is milled, so the [module check](module-clearance.md) says nothing and **Laser module** is not offered.
- The plan has no laser: nothing can take the leg's Z0 (`noZero`). A setup that mills but whose milled operations are all already cut stays refused (`noZero`) as before.

## Run

As the marks: the [head switch](run-laser.md#the-switch), the [safety list](run-laser.md#laser-safety), [Frame, Focus check, Test fire, Start laser](run-laser.md#laser-steps). Frame goes around everything the laser draws in the setup. No air pass, and no start at a laser pass (`airPassHead`, `laserStart`).

The travel height stands at least 2 mm above the focus (DF830), so the steps can always tell the two apart and **Focus here** has room upwards.

## In the views

- **Passes:** "Laser line" and "Laser fill" in **Add pass**, group Laser, only when the plan's machine has a laser head. An operation drawn instead of cut shows the laser as its head, and only the Passes tab.
- **Decal** (token `--laser`): what the beam burns, on the surface it burns. It grows with the simulation in Plan, and is drawn whole in 3D and in Run. No material is removed.
- **A setup of laser work only** (DF1366) plays in Plan's Simulation too: no tool is in the spindle, so none is drawn, the panel's Tool row names the laser, and no move cuts the stock, a focus below the surface neither.
- **Drawing:** the beam's path, not the spindle's, without a cut width.
- **Time:** the laser's toolpath is timed by the [planner model](plan-v0.1.md) of every other one, acceleration and `S0` runs included; Plan's estimate and `plan_get`'s `seconds` add it.
- **Agents:** `plan.pass.*` with the two types; `plan.operation.list` says `laserFill`, the id to ask `plan.toolpath.get` for.

## Testing

`hatch.test.ts` (holes, necks, angles, an interval larger than the area, order), `laser-passes.test.ts` in `src/core/plan` (model, refusals, checks) and in `src/core/post` (goldens, the oracle: the beam is on only inside a drawn stroke, at constant Z; split files), `laser-scene.test.ts`, `LaserPasses.test.tsx`, `e2e/run-laser-passes.e2e.ts` (Plan to a simulated run). A setup that mills nothing (DF831): `laser-only.test.ts` in `src/core/plan` (the leg and a Z0 tool, their heights, the refusal, the module check) and in `src/core/post` (the program, split, `plan.export`), `e2e/laser-only.e2e.ts` (a plate etch from Plan to the end of a simulated run).
