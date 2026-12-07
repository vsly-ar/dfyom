---
title: Touch-off spot
section: Terms
aliases: touch off spot, touch-off point
---

A touch-off spot is the X, Y on a Z reference surface where the plan keeps a flat patch for the bit or the touch plate.

## In DFYOM

Each [[z-reference-surface|Z reference surface]] has one. Plan shows it in the 3D view, where it can be dragged, and describes it as "Touch off at X … Y …, flat patch …"; it warns when the patch is too small for the plate. At the tool change, Run's **Move to touch-off spot** brings the bit over it before [[probe-z|Probe Z]].

The [[touch-plate|touch plate]]'s size sets how much room the spot keeps; with no size set, none is kept.
