---
title: Spindle power
section: Terms
aliases: spindle watts, router power
---

Spindle power is the spindle's rated power, in W or kW, from its label or manual.

## In DFYOM

The feeds and speeds calculator estimates how much power each cut needs ([[cutting-power|cutting power]], shown with the [[spindle-load|spindle load]]); when a cut needs more than this, it lowers the depth, then the [[feed-rate|feed]]. Unset, there is no power check.

## Typical values

| Spindle                      | Power      |
| ---------------------------- | ---------- |
| DC spindle (3020-class)      | 300–500 W  |
| Trim router (Shapeoko-class) | ≈ 710 W    |
| [[vfd\|VFD]] spindle         | 1.5–2.2 kW |

The rated figure is input power; the power at the cutter is less, so the check is an estimate on the safe side only when you enter the real rating.
