---
title: Steps per mm
section: Terms
aliases: steps/mm, resolution
grbl: 100, 101, 102
---

Steps per mm is how many motor steps move an axis 1 mm. It follows from the motor, the driver's [[microstepping]] and the screw or belt:

| Drive                         | Calculation  | Steps per mm |
| ----------------------------- | ------------ | ------------ |
| 5 mm ball screw, 8 microsteps | 200 × 8 ÷ 5  | 320          |
| 4 mm ball screw, 8 microsteps | 200 × 8 ÷ 4  | 400          |
| GT2 belt, 20-tooth pulley     | 200 × 8 ÷ 40 | 40           |

## In DFYOM

DFYOM does not cut with it; it keeps it so a [[settings-dump|$$]] import notices a reset controller or a changed drive. Set all three axes or none. Settings [[grbl-100|$100]] to [[grbl-102|$102]] explain how to calibrate it.
