---
title: Tool changes in a setup
section: Plan
aliases: tool run, tool runs, minimum stickout
---

A setup's tool changes list each tool in the order it is used, with what it cuts and where its Z is touched off.

## Tool runs

A tool run is the consecutive operations of a setup cut with one tool. The first starts with the setup, each later one with a [[tool-change|tool change]]: the program stops, the operator changes the tool and sets its Z, then starts again. Fewer tool runs mean fewer stops; the [[plan-passes#pass-order|pass order]] decides how many there are.

## Minimum stickout

How far the tool must stick out of the collet to reach the deepest cut of its run without the collet nut touching the stock: the deepest cut plus 5 mm, more where a clamp would come under the collet nut or spindle body. This is what the cut needs; the plan's recommended [[stickout]] also keeps the collet off the flutes and counts the tool's other runs.

Typical: the deepest cut + 5 mm.

## Z reference

**Z from** names the [[z-reference-surface|Z reference surface]] the operator touches off Z on for each tool run, and a spot on it. The default is the up face while it is still flat at a spot; else the floor of the last facing; else the largest flat floor, with a warning to check it. Choose another eligible surface, or drag the spot, when the default does not suit. The program writes each tool's Z relative to its surface, so the operator always puts Z0 on the named surface at the named spot, by hand or with a [[touch-plate|touch plate]].
