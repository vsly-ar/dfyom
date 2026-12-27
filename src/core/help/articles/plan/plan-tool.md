---
title: Tool in Plan
section: Plan
aliases: plan tool, why this tool, tool setup, starter tools, no tools
---

Each plan operation is cut with one tool from the Library, chosen automatically or by you.

## Tool choice

**Auto** picks the tool in the Library that best fits the operation: its type, diameter and length must suit the kind of cut, the corners and the depth. Choosing a tool yourself locks it; choose **Auto** again to let the plan decide. The rules are Design's [[tool-choice]].

## Why this tool

The (i) beside the tool says why the plan chose it and why other tools were left out: too large for a corner, too short for the depth, the wrong type for the cut.

## Tool preset

The **Tool preset** (the tool's own [[cutting-presets|cutting preset]]) gives the starting [[feeds-and-speeds|feeds and speeds]]. By default the plan takes the preset for the stock's [[material-class|material class]], else one for any material, else the feeds calculator. The Plan dock's Presets tab also lists built-in and saved [[plan-presets|pass presets]].

## Tool setup

How far the tool sticks out of the collet and which holder it sits in matter for depth and clearance. **Stickout** shows the plan's recommended [[stickout]] while it is empty; one you set counts for the tool in the whole plan, and **Use recommended** takes it back. A pass with its own tool has its own field beside that tool. See also the [[tool-holder]].

## Starter tools

With an empty tool library no operation has a tool, and the plan shows **No tools**. **Add starter tools** adds a common first set to the Library: a 6 mm and a 3 mm two-flute flat end mill, a 6 mm drill and a 12 mm 90° V-bit (inch projects: ¼″, ⅛″, ¼″ and ½″). The drill comes with feeds for softwood, hardwood, plywood and MDF, and plastic; in other materials the calculator works them out. The plan is then rebuilt and picks its tools from them; a plan with plan-only edits keeps them, and you choose the tools in the inspector. Edit the tools in the Library to match the ones you own.
