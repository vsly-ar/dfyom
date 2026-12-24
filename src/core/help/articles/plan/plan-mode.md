---
title: Plan mode
section: Plan
aliases: plan, plans, plan status, finalized plan
---

Plan mode turns a design into cuts: it picks the tools, the feeds and the order, splits the work into setups and writes the gCode.

## Plans and their status

A part can have several plans. Each has a status that says what may still change:

| Status         | What it means                                                                          |
| -------------- | -------------------------------------------------------------------------------------- |
| Draft          | Follows the design: it rebuilds after design edits and takes Library changes.          |
| Settled design | Keeps its copy of the design; plan-only edits (tools, feeds, order) are still allowed. |
| Finalized      | Read-only; ready to export and run.                                                    |
| In use         | A run has used it; it never steps back. Duplicate it to change anything.               |
| Archived       | Read-only and not exported.                                                            |

## Read-only plans

A finalized, in-use or archived plan shows its values but takes no edits. To change an in-use plan, duplicate it and edit the copy.

## Following the design

A plan holds a copy of the design. A draft plan keeps it current; the other statuses keep their copy and say when the design has changed since. **Rebuild** takes the current design and discards the plan-only edits, after asking. **Update from library** takes changed tools and presets from the Library.

## Machine

A plan names the machine it is for, as a copy of the [[library-machine|machine in the Library]]. The machine's [[travel]], max feeds, spindle range and power shape the checks and the [[feeds-and-speeds#adapted-to-the-machine|feeds]]. A plan without a machine cannot check travel or feed limits and cannot export.

## The navigator

The list holds the plan's [[plan-setups|setups]], each with its [[plan-operations|operations]] in machining order. Selecting a setup opens its [[plan-workholding|workholding]], [[stock-placement|placement]], [[alignment-aids|alignment]], [[tool-changes|tool changes]] and [[tiling]]; selecting an operation opens its [[plan-tool|tool]], [[feeds-and-speeds|feeds and speeds]], [[plan-passes|passes]] and their [[pass-strategy|strategy]]. With nothing selected, the inspector shows the plan's checks and the [[deviation|comparison with the reference]].

## Canvas views

The canvas control switches the main view:

- **Drawing**: the [[plan-drawing|drawing view]] of the selected operation's toolpaths with dimensions.
- **Simulation**: [[plan-simulation|the simulated cut]].
- **3D**: the stock, the part and the toolpaths in space. The selected operation's surfaces are marked; pointing at a row previews its surfaces.
- **Split**: two views side by side.

## The part in the 3D view

**Finished** and **In process** beside the canvas views choose the part the 3D view draws:

- **In process** follows the selection. An operation: the part once it is cut, with everything before it cut too, earlier setups included. A setup: the part once all its operations are cut. Faces still raw have the stock's colour. Operations marked cut are always cut. With nothing selected it is the finished part.
- **Finished** always draws the finished part. A surface that a later operation cuts away is only there in process.

In process leaves out what the operations so far do not cut: the other tiles of a tiled setup, and regions of a pocket or facing the tool does not fit into. Otherwise both draw the part as designed; what the toolpaths really leave, in corners for example, is in the [[plan-simulation|simulation]]. Click a surface to select the operation that cuts it.

## Toolpaths

Toolpaths are generated in the background from the plan's inputs and kept until an input changes. An operation with an error is skipped and gets no toolpath until fixed; the others still generate, so you can preview and simulate them. Each setup's export waits only for its own errors. A toolpath whose inputs changed is shown as last generated and marked outdated until it is generated again. The Toolpaths group chooses what the views show. Once every toolpath is up to date it shows the **plan time**: the whole plan, every setup, without tool changes (the split per setup under its (i)).

## Plan metrics

With nothing selected, the plan's Metrics sum its program (operations already cut left out): air, removed material, sharp turns, arcs, retracts, stay-down and the largest engagement. **Leftover** is the simulated stock after the whole plan less the design part: tabs, allowances no finish removes and keep-outs are in it, so a plan that cuts the design exactly reads near 0. Each operation's metrics are in its Passes tab ([[plan-passes#metrics|Metrics]]).

## Export

Export writes one gCode program per setup, with the tool changes the operator needs. An error in a setup's checks blocks its export; warnings do not. After exporting one setup of several, **Export all setups…** writes every setup's program beside the file you choose, named `<name>-s1.nc`, `<name>-s2.nc`, … in machining order. If some of those files are already there, it asks once before replacing them.

## Checks

One cause on several operations is one check naming them; **Show the operations** lists them. Where the fix is clear the check offers it, for all of them at once: **Use 12000 rpm** (a speed past the machine's spindle range), **Use recommended feed** (a tool that rubs at too low a feed), **Add slope finish** (a slope left stepped). Each fix is one undo step.

## Plan copy

A plan keeps its own copies of the tools, presets and machine it uses, so a Library edit does not change a plan behind your back. **Update from library** takes the Library's current values.

## Off in this plan

An operation can be switched off for one plan only: it stays in the design and in other plans, but this plan does not cut it. **Off in design** means the design itself has the operation disabled, so no plan cuts it.

For the first steps, see [[getting-started]].
