# Plan mode

Status: implemented · Terms: [glossary.md](../glossary.md) · Before: [Design](design.md) · After: [Run](run.md)

Plan turns a designed part into programs for one machine: how the stock lies and is held, which tool cuts what, in which order, at which feeds and speeds. It checks and simulates the result and writes G-code for GRBL 1.1.

This page is the entry to the mode: what it does today and where each part is described. What is planned is in the [plans](../plans/next.md), not here.

## Flow

1. **Create the plan.** It takes a copy of the part, the stock, the machine and the tools ([plans are snapshots](plan-v0.1.md#plans-are-snapshots)). A part can have several plans. The status says what may still change: a draft follows the design; a finalized plan is read-only.
2. **Setups.** One per direction the part is cut from. Give each its [workholding](workholding.md), work zero and, if wanted, its place on the machine.
3. **Tools, feeds and speeds.** Chosen from the library by the tool each operation asks for; every choice can be changed.
4. **Passes.** Design has operations, Plan has the passes that cut them: roughing, walls, floor, drilling, finishes. A pass can serve several operations.
5. **Generate, check, simulate.** Toolpaths are generated in the background; the checks and the simulation read the result.
6. **Export or run.** One program per setup, as a file or straight in [Run](run.md).

## Setups

| Part                    | What it is for                                                                        | Details                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Setups from faces       | One setup per direction; order, merge, split; the setup change                        | [plan-v0.2.md](plan-v0.2.md)                                                                      |
| Tilted setup            | The stock on a sine vise, angle plate or wedge, for operations on a tilted plane      | [stock-model.md § Setup frames](../architecture/stock-model.md#setup-frames-and-32-sm-10)         |
| Work zero and alignment | Where X0 Y0 is; points, marks and holes to line the stock up again after it is turned | [alignment.md](alignment.md)                                                                      |
| Z reference             | The surface on which each tool is touched off                                         | [z-reference.md](z-reference.md)                                                                  |
| Workholding             | Clamps, vise, screws, blocks, fixture plate; toolpaths keep clear of them             | [workholding.md](workholding.md), library items: [workholding-library.md](workholding-library.md) |
| Place on the machine    | The stock on the travel or on the holes of the bed                                    | [stock-placement.md](stock-placement.md), [bed-hole-pattern.md](bed-hole-pattern.md)              |
| Tiling                  | Stock longer than the travel, pushed along between setups (experimental)              | [tiling.md](tiling.md)                                                                            |

## Tools, feeds and passes

| Part                                           | What it is for                                                          | Details                                                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Plan record, tools, basic passes               | Status, tool choice, facing, pocket, drilling and profile passes, order | [plan-v0.1.md](plan-v0.1.md)                                                                                                             |
| Clearing with islands, profiles on any outline | Offset rings, lead arcs, G2/G3                                          | [plan-v0.3.md](plan-v0.3.md)                                                                                                             |
| Chamfers, machining order, tool changes        | V-bit passes; which tool runs when                                      | [plan-v0.4.md](plan-v0.4.md)                                                                                                             |
| Passes and presets                             | Passes shared by operations, feeds level, cutting presets, the drawing  | [proposal-plan-workbench.md](../plans/proposal-plan-workbench.md)                                                                        |
| Feeds and speeds                               | The calculator and its limits                                           | [feeds-speeds.md](../architecture/feeds-speeds.md)                                                                                       |
| Roughing                                       | A bigger tool clears the bulk; a suggestion when it saves time          | [roughing.md](roughing.md), [rough-suggestion.md](rough-suggestion.md)                                                                   |
| Time                                           | Depth, width and order chosen by time; adaptive clearing (experimental) | [proposal-optimal-paths.md](../plans/proposal-optimal-paths.md), [proposal-adaptive-clearing.md](../plans/proposal-adaptive-clearing.md) |
| Links and lifts                                | How the tool travels between cuts, and when it stays down               | [safe-links.md](safe-links.md), [cleared-moves.md](cleared-moves.md)                                                                     |
| Finishes                                       | Patterns on a faced surface, perlage, brushing                          | [covering-finish.md](covering-finish.md), [surface-finish.md](surface-finish.md)                                                         |
| Slopes, skins, tapered tools                   | Sloped floors, onion skin, tapered ball end mills                       | [sloped-floor.md](sloped-floor.md), [onion-skin.md](onion-skin.md), [tapered-ball-nose.md](tapered-ball-nose.md)                         |
| Fits                                           | Cut size from the written limits, corrected by a measured part          | [fits.md](fits.md)                                                                                                                       |
| Laser passes                                   | Laser lines and fills (experimental)                                    | [laser-passes.md](laser-passes.md)                                                                                                       |
| Already cut                                    | A program for the new work only                                         | [cut-state.md](cut-state.md)                                                                                                             |

## Simulation / prediction

What Plan checks before a program leaves it. It knows only what is entered: a clamp that is not in the setup, or a holder without a size, is not checked.

- **Simulation** of an operation, a pass or a setup, on the stock as earlier cuts leave it ([proposal-plan-simulation.md](../plans/proposal-plan-simulation.md)). Setups from the side cannot be simulated yet.
- **Collisions** with workholding ([workholding.md](workholding.md)), of the holder with the stock and the workholding ([tool-holder.md](tool-holder.md)), and of a laser module beside the spindle ([module-clearance.md](module-clearance.md)).
- **Overcut:** a program that would cut into the designed part ([stock-model.md § Overcut check](../architecture/stock-model.md#overcut-check)).
- **Deviation** of the simulated cut from the reference model ([deviation.md](deviation.md)).
- **Machine limits:** travel, Z headroom, feeds, spindle range ([grbl.md § Export checks](../architecture/grbl.md#export-checks)).

Cutting forces, deflection, chatter and the strength of the workholding are not predicted.

## Output

G-code for GRBL 1.1, one program per setup, with the setup and tool changes explained in comments ([grbl.md § Output dialect](../architecture/grbl.md#output-dialect)). A finding that is an error stops the export. For an overcut alone, **Continue anyway** writes the program all the same.

Below the mode: [the stock model](../architecture/stock-model.md), [background work](../architecture/workers.md), [commands](../architecture/commands.md). Screen rules: [ui.md § Plan mode](../conventions/ui.md#plan-mode-task-37).

## Limits today

- Three axes, also with the stock tilted on a fixture. No simultaneous 4th or 5th axis.
- Copies of a part are made in Design (Clones); Plan does not arrange or nest parts.
- Coolant, air and dust outputs are never switched; [coolant-outputs.md](coolant-outputs.md) is a draft.
