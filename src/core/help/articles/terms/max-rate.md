---
title: Max rate
section: Terms
aliases: max feed rate, max speed, rapid rate
grbl: 110, 111, 112
---

The max rate of an axis is the fastest [[grbl|GRBL]] may move it, in mm/min. It is also the speed of [[g0|rapid]] moves between cuts, so run times follow it.

## In DFYOM

**Max rate X, Y and Z** mirror GRBL's [[grbl-110|$110]] to [[grbl-112|$112]]. Plans flag a [[feed-rate|feed]] above it, and run-time estimates use it for the rapids.

## Typical values

| Machine           | X and Y          | Z                  |
| ----------------- | ---------------- | ------------------ |
| 3020-class router | 1500–3000 mm/min | 500–1000 mm/min    |
| Shapeoko-class    | ≈ 5000 mm/min    | lower than X and Y |

Keep it below the speed where the motors start to skip steps: a lost step is silent, and the job goes on in the wrong place.
