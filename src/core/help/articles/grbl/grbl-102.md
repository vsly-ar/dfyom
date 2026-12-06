---
title: $102 Z steps per mm
section: GRBL settings
aliases: $102
grbl: 102
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$102` is how many motor steps move Z by 1 mm ([[steps-per-mm|steps per mm]]). [[grbl-100|$100]] is X, [[grbl-101|$101]] Y.

| Unit     | GRBL default | Typical                                                          |
| -------- | ------------ | ---------------------------------------------------------------- |
| steps/mm | 250          | 320–400 steps/mm (4–5 mm screw) · 200 steps/mm (8 mm lead screw) |

## How it is worked out

Steps per mm follow from the drive: motor steps per turn × [[microstepping|microsteps]] ÷ the distance one motor turn moves the axis.

| Drive                                     | Calculation  | Steps per mm |
| ----------------------------------------- | ------------ | ------------ |
| 5 mm lead ball screw (1605), 8 microsteps | 200 × 8 ÷ 5  | 320          |
| 4 mm lead ball screw (1204), 8 microsteps | 200 × 8 ÷ 4  | 400          |
| 8 mm lead screw (Tr8×8), 8 microsteps     | 200 × 8 ÷ 8  | 200          |
| GT2 belt, 20-tooth pulley, 8 microsteps   | 200 × 8 ÷ 40 | 40           |

## Calibrating it

Jog the axis exactly 100 mm and measure how far it really moved. The new value is the old one × 100 ÷ the measured distance. Measure over a long move, with a steel rule or a dial indicator; belts may need a second round after tensioning.

## In DFYOM

The library machine's [[steps-per-mm|Steps per mm]] mirrors it. DFYOM does not cut with it; it keeps it so a later `$$` import notices a reset controller or a changed drive. A changed value moves every axis by a different amount, so home again after writing it.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
