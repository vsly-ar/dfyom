---
title: Tool in Plan
section: Plan
aliases: plan tool, why this tool, tool setup
---

Each plan operation is cut with one tool from the Library, chosen automatically or by you.

## Tool choice

**Auto** picks the tool in the Library that best fits the operation: its type, diameter and length must suit the kind of cut, the corners and the depth. Choosing a tool yourself locks it; choose **Auto** again to let the plan decide. The rules are Design's [[tool-choice]].

## Why this tool

The (i) beside the tool says why the plan chose it and why other tools were left out: too large for a corner, too short for the depth, the wrong type for the cut.

## Tool preset

The **Tool preset** (the tool's own [[cutting-presets|cutting preset]]) gives the starting [[feeds-and-speeds|feeds and speeds]]. By default the plan takes the preset for the stock's [[material-class|material class]], else one for any material, else the feeds calculator. The Plan dock's Presets tab also lists built-in and saved [[plan-presets|pass presets]].

## Tool setup

How far the tool sticks out of the collet and which holder it sits in matter for depth and clearance: see [[tool-changes#minimum-stickout|minimum stickout]] and the [[tool-holder]].
