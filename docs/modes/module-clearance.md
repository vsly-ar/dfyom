# Laser module beside the spindle while milling

Status: implemented (2026-12-14, hardening DF832)

A laser module hangs beside the spindle all the time, also while the spindle cuts. When its nozzle hangs lower than the tool needs, it meets the stock or a clamp. The laser's own moves have [their checks](alignment.md#the-way-checks); this page is the check of the **milled** operations of a plan whose machine has a [laser head](../architecture/library.md#laser-head). Without one nothing here applies. Code: `src/core/plan/module-clearance.ts`.

## Where the module is

From the laser head's values and the operation's stickout, in mm:

- nozzle above the tool's tip = `stickout − focusBelowNose + focusDistance` (negative: below the tip). Stickout 30, focus 45 below the nose, nozzle 21 above the focus: 6 mm above the tip, so a cut deeper than 6 mm in uncut stock meets the module.
- sideways at `offset` from the spindle axis, in machine X and Y whatever the setup's rotation or flip.
- 40 mm wide around the beam (`LASER_CLEARANCE.moduleRadius`): the same assumption as the way checks, as the library has no size of the module ([DF791](../plans/hardening.md#open-items)). It is taken as solid from the nozzle upwards.

## What it is checked against

Every move of the setup's program, links and rapids at the clearance height included, at the move's lowest Z:

- **Stock:** the [truth of the face](tool-holder.md#holder-against-the-stock), swept in machining order, so a wide cavity that is already cleared has room for the module. The module reaches places the tool never visits, so it usually stands over uncut stock.
- **Base:** the surface the stock lies on, at the stock's underside, as in the way checks.
- **Workholding:** every [item](workholding.md#obstacles) of the setup, at its top.
- **Tilted setups:** against the stock box as left by the earlier setups. What the setup itself removed is not counted, so this is never more than a warning; the base is not checked.

The check needs current toolpaths, like the holder's. 2 mm (`LASER_CLEARANCE.margin`) are kept, sideways and below.

## Findings

Code `plan.laser`, one per setup and rule (SF7; one per operation taught people to skip them): of the worst operation, an error before a warning, at its worst move. With others `params.more` counts them and `params.operations` names all of them, the worst first.

| Rule              | Severity | When                                                                                                                       |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `moduleStock`     | error    | The nozzle goes below the material (or the base) under the module                                                          |
| `moduleStock`     | warning  | It clears, but by less than 2 mm; or the setup is tilted                                                                   |
| `moduleClamp`     | same     | The same against the workholding; the items are named                                                                      |
| `moduleUnchecked` | warning  | `focusDistance` is not entered and the module would hit if its nozzle hung at the focus, the lowest it can. Once per setup |
| `moduleUnchecked` | info     | `offset` or `focusBelowNose` is not entered: where the module is, is not known. Once per setup                             |

- An error refuses the export and run of its setup (`plan.check`); the toolpaths still generate.
- Only a known collision is an error. A guess never blocks, and a module that clears even at its lowest says nothing.
- Each finding gives how much is missing and the stickout that clears by 2 mm (the recommended one when a shorter one was set), or that the tool does not go that far.

**A setup that mills nothing** ([laser-passes.md](laser-passes.md#a-setup-that-mills-nothing-df831)) has nothing to check: no finding, not even `moduleUnchecked`, and **Laser module** is not offered for it. A `moduleOff` stored there is ignored: the header has no line for it and the program no stop to mount the module.

### In the recommended stickout (SF7)

A plain part with all defaults was refused, because the [recommended stickout](plan-v0.1.md#stickout-in-the-plan-df945) did not count the module. It does now (`moduleNeed` in [`stickout.ts`](../../src/core/plan/stickout.ts)):

- **Need** of an operation = its deepest cut + the highest thing the module can pass over + `focusBelowNose − focusDistance` + 2 mm. Things: the uncut stock (Z0), a workholding item, else the base under the stock. Where the module passes is the operation's outline moved by `offset`, 22 mm wider; a cavity cut before is not known yet, so it can ask for more than the moves need.
- **Only when the tool goes that far out.** Else a longer tool still meets the stock and only bends more: the recommendation stays short and the finding says so.
- **Not with the module taken off** (below), nor while a value of the module is missing.
- The reason is `module` (`stickoutReason`), and the (i) of the stickout says that taking the module off lets the tool go out less: a longer tool bends more, so that stays the better answer for deep or hard cuts.

## Module taken off

Whether the module is mounted is a fact only the operator knows. It is stated per setup, since each setup has its own program and its own stop: `moduleOff: true` (`plan.setup.update { moduleOff }`), in Plan the setup's **Laser module** field. Absent = mounted, the side that warns.

- The setup's findings above go away, and the recommended stickout no longer counts the module there: where that changes a tool's stickout, its toolpaths are outdated; else they stay current.
- The program's header tells the operator to take the module off before milling, and Run shows it before the start.
- A setup that also draws with the laser stops (`M0`) before the head change to have the module put back on and its focus checked, after the stop to take the tool out when there is one. The laser's own checks always count the module as mounted.
- As [split files](../architecture/grbl.md#split-files) the milling file has no such stop: the laser file's header says it.
- A split setup and the tiles of a tiled one copy the statement; a merged setup keeps it only when every merged one had it.

## Speed

The clamps are read exactly only where a move's bounds meet an item's. The truth is swept once for the holder and the module. A coarse map of the highest material decides most moves; only a move that could be worse than the worst so far is read cell by cell. When no part of the holder comes below the stock's top, the module alone is checked, with 0.5 mm cells instead of the holder's, well inside the 2 mm that are kept. Measured by `npm run perf` (`module-clearance.perf.ts`).
