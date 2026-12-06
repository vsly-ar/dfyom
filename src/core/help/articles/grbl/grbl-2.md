---
title: $2 Step pulse invert
section: GRBL settings
aliases: $2
grbl: 2
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$2` flips the step signal of single axes, for drivers that expect the pulse the other way round (low instead of high).

| Unit     | GRBL default | Typical           |
| -------- | ------------ | ----------------- |
| bit mask | 0            | 0, rarely changed |

## The value

`$2` is a bit mask: add the numbers of the axes to flip.

| Value | Flipped axes |
| ----- | ------------ |
| 0     | none         |
| 1     | X            |
| 2     | Y            |
| 3     | X and Y      |
| 4     | Z            |
| 5     | X and Z      |
| 6     | Y and Z      |
| 7     | X, Y and Z   |

## When to change it

Only when a driver's manual says so. A wrong value makes an axis stutter or not move at all. To change which way an axis moves, use [[grbl-3|$3]] instead.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
