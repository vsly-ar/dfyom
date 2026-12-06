---
title: Homing corner
section: Terms
aliases: home corner, homing direction
grbl: 23
---

The homing corner is where X and Y go when the machine [[homing|homes]]: the corner with the limit switches. Z always homes up.

## In DFYOM

It must match your controller's [[grbl-23|$23]] setting; otherwise DFYOM's 3D view and travel checks are mirrored. The `$$` import fills it from `$23`.

## Finding yours

Look where the [[limit-switch|switches]] sit, or home the machine and see which corner it goes to. Most GRBL machines home to the back right, GRBL's default; check yours rather than assume.
