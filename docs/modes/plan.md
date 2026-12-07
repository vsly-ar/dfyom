# Plan mode

Status: draft · Terms: [glossary.md](../glossary.md)

**Goal:** turn designed parts into a concrete, optimized, simulated manufacturing process using concrete machines and tools.

The v0.1 subset (one setup, tool assignment, pass strategies, toolpaths) is specified in [plan-v0.1.md](plan-v0.1.md). v0.2 (accepted: one setup per approach direction, tools resolved from the design's tool field) is in [plan-v0.2.md](plan-v0.2.md). The v0.7 operation workbench and pass model (accepted 2026-12-06, being built) is in [proposal-plan-workbench.md](../plans/proposal-plan-workbench.md); summary [below](#operation-workbench-and-passes-v07-planned).

## Scope

Initially **3-axis milling / router CNC machines**; keep 4th and 5th axis in mind in the data model.

## Setups

- A plan is a sequence of **setups**.
- In the first setup the user positions the stock, the parts (from [design mode](design.md)) inside it, and **workholding** devices (from a library).
- Within a setup the user plans **probing/zeroing**, **tool changes** and **passes**.
- Later setups do not require selecting stock and positioning parts again.
- Between setups the stock can be **repositioned** and workholding changed.
- The stock can be **cut apart** during the process, producing multiple pieces that are repositioned independently in later setups.

## Optimization (manual and automatic)

- Minimize air-cutting, tool travel and tool changes.
- Share one tool's roughing/finishing passes across multiple operations and parts (v0.7: [shared passes](../plans/proposal-plan-workbench.md#shared-and-separate-passes), planned PW8).
- Possibly rough through the stock for operations on the other side.

## Operation workbench and passes (v0.7, planned)

Accepted by the user 2026-12-06; owned by [proposal-plan-workbench.md](../plans/proposal-plan-workbench.md), progress in [v0.7-plan-workbench.md](../plans/v0.7-plan-workbench.md). What is built today is in the versioned docs ([plan-v0.1.md](plan-v0.1.md) to [plan-v0.4.md](plan-v0.4.md)); this section only says what changes and where it is specified.

| Area                          | Today (built)                                                                                            | Target (planned)                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Slice          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Model                         | A plan operation per design operation, with one flat `strategy`, feeds overrides and locks               | **Design produces operations, Plan produces passes:** each setup owns an ordered list of passes, each with one or more targets ([§ Pass model](../plans/proposal-plan-workbench.md#pass-model-core-headless))                                                                                                                                                                                                                                                               | PW2, PW4       |
| Existing plans                | –                                                                                                        | PW2 derives passes in memory from today's fields (byte-equal goldens guard the refactor); from PW4 (built 2026-12-06, [notes](../plans/proposal-plan-workbench.md#implementation-pw4)) `setup.passes` is the only form and an old plan that fails to load is reset on its own after confirmation, design kept ([§ Passes belong to the setup](../plans/proposal-plan-workbench.md#passes-belong-to-the-setup))                                                              | PW2, PW4       |
| Shared passes and overrides   | Each operation cuts alone (owned roughing operations aside)                                              | A pass may serve several operations; a target may carry [pass overrides](../plans/proposal-plan-workbench.md#pass-overrides); **Separate** gives an operation its own copy ([§ Shared and separate](../plans/proposal-plan-workbench.md#shared-and-separate-passes))                                                                                                                                                                                                        | PW8            |
| Order                         | Plan operations in [machining order v2](plan-v0.4.md#machining-order-v2)                                 | The order of each setup's passes ([§ Order](../plans/proposal-plan-workbench.md#order))                                                                                                                                                                                                                                                                                                                                                                                     | PW7            |
| Roughing                      | A design operation owned by a pocket, profile or pattern ([roughing.md](roughing.md))                    | A Plan `rough` pass, shareable; Design's Roughing toggle retired ([§ Roughing leaves Design](../plans/proposal-plan-workbench.md#roughing-leaves-design))                                                                                                                                                                                                                                                                                                                   | PW8            |
| Selected operation in the UI  | Inspector tabs Cut / Feeds / Design beside the 3D view ([ui.md](../conventions/ui.md#plan-mode-task-37)) | The **operation workbench**: a canvas (Drawing, Simulation, 3D) over a Plan dock with Passes, Feeds, Presets; the inspector keeps the operation level ([§ Layout](../plans/proposal-plan-workbench.md#layout)). PW5 (built on a branch, awaiting X1, [notes](../plans/proposal-plan-workbench.md#implementation-pw5)): the dock with today's params, feeds and preset, the canvas control with a Drawing placeholder and 3D, `W`, `[`/`]`, the 3D focus and click-to-select | PW5            |
| Finishing and drilling passes | A pocket's or profile's finishing pass at the finishing allowance; a drilling's equal pecks              | Separate pass types with their own params and feeds: `walls` (spring pass), an optional `floor` for a pocket or facing (floor allowance), the drill pass's peck schedule (peck decrement, minimum peck) written out, a finishing pass's own spindle speed (`M3 S…` mid-program). PW6 (built on a branch, awaiting X1, [notes](../plans/proposal-plan-workbench.md#implementation-pw6)); finishing stepover, floor pattern and leads later (PW13)                            | PW6            |
| Navigator                     | Operations per setup                                                                                     | An Operations / Passes view: each setup's passes in machining order ([§ Layout](../plans/proposal-plan-workbench.md#layout))                                                                                                                                                                                                                                                                                                                                                | PW8            |
| 2D drawing, simulation        | –                                                                                                        | [Drawing](../plans/proposal-plan-workbench.md#2d-drawing-view) with movable dimensions; [simulation in Plan](../plans/proposal-plan-workbench.md#simulation-in-plan)                                                                                                                                                                                                                                                                                                        | PW9, PW10      |
| Feeds and presets             | Per plan operation ([feeds-speeds.md](../architecture/feeds-speeds.md))                                  | Per pass, with a [feeds level](../plans/proposal-plan-workbench.md#levels) and ranked [cutting presets](../plans/proposal-plan-workbench.md#presets). PW12 (built, [notes](../plans/proposal-plan-workbench.md#implementation-pw12)): the Presets tab ranks built-in and library pass presets, Apply copies one into the pass, Save as preset…, Preset changed with Update                                                                                                  | PW3, PW11–PW12 |

## Simulation / prediction

With exact obstacles, spindle and machine geometry known, predict what can go wrong: **collisions**, **weak structural support** of stock regions at any point in time (e.g. when cutting thin features), etc.

## Output

Each fully planned setup can be **exported as gCode**.

## Open questions

- Toolpath generation: own engine vs. library.
- Simulation fidelity (voxel / dexel / mesh) and performance budget – see [architecture/overview.md#threading](../architecture/overview.md#threading).
- gCode dialects / post-processors per machine controller.
