---
title: Passes
section: Plan
aliases: pass, pass list, pass order
---

A pass is one stage of an operation's cut, such as roughing, clearing or finishing the walls, with its own parameters.

## The pass list

The Passes tab lists the selected operation's passes in machining order. Each row has an enable box, the pass type, its tool when it differs from the operation's, **⧉ n** when the pass is [[shared-passes|shared]] by n operations, and **Off** when it is switched off. Click a row to show its parameters beside the list; `[` and `]` step to the previous and next pass.

## Pass types

| Pass                                   | What it cuts                                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roughing                               | Most of the material with a larger tool, leaving stock for the operation's own tool: [[roughing]].                                                                      |
| Clearing                               | The area of a pocket level by level; called **Facing** in a facing operation.                                                                                           |
| Walls                                  | The finishing ring along the walls, removing the [[finishing-allowance\|finishing allowance]]; for a profile through the stock also its last level, which cuts it free. |
| Floor                                  | A last pass over the floor.                                                                                                                                             |
| Profile                                | The cut along an outline.                                                                                                                                               |
| Skin pass                              | The [[onion-skin\|onion skins]] that hold the parts, always last in the setup.                                                                                          |
| Drilling                               | The holes.                                                                                                                                                              |
| Chamfer                                | The bevel along an edge or round a hole.                                                                                                                                |
| Engraving                              | A groove along a line.                                                                                                                                                  |
| Witness mark                           | A small V-bit mark for alignment: [[alignment-aids]].                                                                                                                   |
| Laser line, Laser fill                 | Nothing: the laser draws a line or fills an area: [[laser-passes]].                                                                                                     |
| Texture, Decorative raster, Crosshatch | A pattern in a floor or a faced surface, with its own tool: [[decorative-finishes]].                                                                                    |

Each pass type has its own [[pass-strategy|strategy]] fields.

## Switching a pass off

Clear a pass's box to switch it off: it cuts nothing and stays in the list to switch on again. An operation always keeps its cutting pass, so that box cannot be cleared, unless a [[laser-passes|laser pass]] draws it instead; to leave the whole operation out, switch it [[plan-mode#off-in-this-plan|off in this plan]]. A pass that is already cut in the piece is not switched off but [[plan-operations#mark-one-pass-as-cut|marked as cut]], so its material counts as gone.

## Rework

A pocket a run already cut and that was edited since (wider, deeper) is cut again for the difference only. Its Clearing row then shows **Rework**: the levels above the old floor are air and are left out, the tool goes down fast to just above the old floor and clears only the last 0.5 mm of it again (in case Z zero was set a little differently this time), and everything below it when the pocket is deeper. A pocket widened by no more than the [[finishing-allowance|finishing allowance]] per side leaves the added ring to the Walls pass; widened more, the levels above the old floor cut only along the added walls. When several runs cut the pocket (each edit run and marked), the old pocket is all of them together, each as deep as that run cut. The tooltip shows the depth the clearing starts at.

## Adding a pass

**Add pass** offers the default passes the operation no longer has and the optional floor pass, grouped as **Machining**, **Finishing**, **Decorative** and **Drilling**, each pass type with its own icon. A machine with a laser head also has **Laser**. A floor pass is offered for pockets and facings, not for a pocket that goes through; so are the [[decorative-finishes|decorative finishes]].

## Removing a pass

Right-click a pass and choose **Remove pass**, or press Delete on it. The operation's cutting pass, a surface finish's only pass and the skin pass stay. A shared pass is removed from this operation only; the others keep it. **Add pass** brings the pass back with default values, and undo with its own.

## Pass order

The setup's **Pass order** lists every pass of the setup in the order the program cuts them. **Move earlier** and **Move later** (Alt+↑ and Alt+↓) move the selected pass, and with it the passes of its operation that must stay after (or before) it, such as a clearing's walls; **By operation** returns to the order of the operations, separating shared passes that stand in the way; the split button on a shared row separates that pass; **Share where safe** joins passes of the same type and tool where the order allows ([[shared-passes#share-where-safe|shared passes]]). A move is refused when a walls or floor pass would come before the cut it finishes, or before the passes of an operation it starts from ("Needs … first").

A new plan orders its passes for the fewest [[tool-change|tool changes]]. A pass with its own tool, such as a roughing or a slope finish, may then stand apart from its operation. When another order of an existing plan would save tool changes, a note on the setup says how many; **Group by tool** takes that order.

## Toolpath numbers

Under a pass's parameters, the numbers of its generated toolpath: time, the serial wait (shown only when the machine would wait a second or more for lines over a 115200-baud USB link, on top of the time; very short lines at a high feed cause it), cut length (fed moves), rapid length, levels (cutting depths), plunges and ramps (entries straight down, and fed down while moving), retracts and holes. X, Y and Z give the tool tip's lowest and highest position in work coordinates, so you can compare them with the machine's travel. When the operation has more passes, its totals show beside the pass's. **Outdated** means the plan changed since the toolpath was generated; **Not generated** means there is none yet. **Nothing to cut** means the toolpath is there but has no moves of this pass: the cuts before it left nothing for it, or its tool does not fit (the checks then name what stays uncut).

## Metrics

Under the toolpath numbers, how well the operation cuts, measured on its whole toolpath against the stock each earlier operation leaves:

- **Air**: the share and length of fed moves that remove less than 0.01 mm³ per mm, and their time. Low is good.
- **Removed**: the material the operation removes.
- **Load**: the removal rate on cutting moves; **CV** is its variation (standard deviation over mean). Low CV is a constant load.
- **Engagement**: measured on adaptive passes: mean, p95 and max against the limit; **over** is the share above it.
- **Sharp turns**: direction changes over 30° between fed moves, per metre of feed. Fewer is smoother.
- **Arcs**: the arcs' share of the feed (G2/G3 instead of short lines).
- **Stay-down**: the share of the travel between cuts done staying down instead of over a retract.

A roughing pass's operation shows its own line. **Measuring** means the stock is still being simulated. A tilted setup's operations are measured on the stock as the setups before them left it.
