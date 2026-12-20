---
title: Stickout
section: Terms
aliases: stick-out, stick out, tool stickout, max stickout, min stickout
---

The stickout is how far the tool hangs out of the [[er-collet|collet]], measured from the face of the collet nut (the spindle nose) to the tool's tip.

## In DFYOM

Plans check that the stickout reaches the deepest cut and that the holder and spindle stay above the stock and clamps; the Z headroom check uses it with the [[spindle-nose|nose-to-table]] distance. The tool's max stickout is the default; a plan may set its own per tool. With no max entered, plans use the [[flute-length|flute length]].

## Max and min

A tool in the Library has the range it can be set to. Leave both empty and the form shows the computed values:

- **Max stickout**: the farthest out, with enough shank left in the collet. Computed: [[overall-length|overall length]] minus 3 times the [[shank-diameter|shank diameter]], but at least the flute length.
- **Min stickout**: the farthest in. Computed: flute length plus 1 mm, so the collet stays off the flutes, or overall length minus [[collet-depth|collet depth]] when the shank stops at the end of the bore before that. It shows once the collet depth is entered, and reads "Per machine" when your machines differ.

Where they conflict, the flutes give way to the max, and the max to the end of the bore.

## Typical values

The flute length plus 2–5 mm, so the collet grips the shank and not the flutes. A tool bends with the cube of its stickout: twice the stickout bends eight times as much. Keep it as short as the cut allows.
