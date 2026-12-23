---
title: Tool changes in a setup
section: Plan
aliases: tool run, tool runs, minimum stickout
---

A setup's tool changes list each tool in the order it is used, with what it cuts and where its Z is touched off.

## Tool runs

A tool run is the consecutive operations of a setup cut with one tool. The first starts with the setup, each later one with a [[tool-change|tool change]]: the program stops, the operator changes the tool and sets its Z, then starts again. Fewer tool runs mean fewer stops; the [[plan-passes#pass-order|pass order]] decides how many there are.

## Stickout

Each row shows how far to set the tool out of the collet: the plan's [[stickout]] for it, the same at every change to that tool. Its (i) says what decides the number: the deepest cut, a clamp under the collet nut or spindle body, or the tool itself. "Exact" means no longer and no shorter, because a laser's focus counts from that tool's tip.

## Z reference

**Z from** names the [[z-reference-surface|Z reference surface]] the operator touches off Z on for each tool run, and a spot on it. The default is the up face while it is still flat at a spot (on an [[stock#flatness|uneven stock]] the floor of a facing comes first); else the floor of the last facing; else the largest flat floor, with a warning to check it. Choose another eligible surface, or drag the spot, when the default does not suit. The choice counts when the program is made: the toolpaths stay as they are, so there is nothing to apply. The program writes each tool's Z relative to its surface, so the operator always puts Z0 on the named surface at the named spot, by hand or with a [[touch-plate|touch plate]].
