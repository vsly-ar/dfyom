---
title: Stickout
section: Terms
aliases: stick-out, stick out, tool stickout, max stickout, min stickout, recommended stickout
---

The stickout is how far the tool hangs out of the [[er-collet|collet]], measured from the face of the collet nut (the spindle nose) to the tool's tip.

## In DFYOM

A plan recommends one stickout for each tool, enough for all its cuts in all setups: the deepest cut plus 5 mm, more where a clamp would come under the collet nut or spindle body, rounded up to a whole millimetre (1/16″). It is never below the tool's min or above its max. Feeds, the simulation and the holder and [[spindle-nose|Z headroom]] checks all use it.

The exported program and Run's tool change name the same number. It reads "exact" where a laser's focus counts from that tool's tip: then no longer and no shorter.

You can set another one under **Tool setup**, or beside a pass's own tool: it then counts for that tool in the whole plan. Empty the field, or choose **Use recommended**, to go back. It can't be shorter than where the shank stops in the collet bore (overall length minus [[collet-depth|collet depth]]).

A cut deeper than the tool's max is an error: use a longer tool. When a cut only just fits the max there is little room under the nut; enter the collet nut size in the [[tool-holder|holder]] to have it checked exactly.

## Max and min

A tool in the Library has the range it can be set to. Leave both empty and the form shows the computed values:

- **Max stickout**: the farthest out, with enough shank left in the collet. Computed: [[overall-length|overall length]] minus 3 times the [[shank-diameter|shank diameter]], but at least the flute length.
- **Min stickout**: the farthest in. Computed: flute length plus 1 mm, so the collet stays off the flutes, or overall length minus [[collet-depth|collet depth]] when the shank stops at the end of the bore before that. It shows once the collet depth is entered, and reads "Per machine" when your machines differ.

Where they conflict, the flutes give way to the max, and the max to the end of the bore.

## Typical values

The flute length plus 2–5 mm, so the collet grips the shank and not the flutes. A tool bends with the cube of its stickout: twice the stickout bends eight times as much. Keep it as short as the cut allows.
