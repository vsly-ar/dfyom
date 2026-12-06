---
title: $23 Homing direction invert
section: GRBL settings
aliases: $23
grbl: 23
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$23` sets which way each axis searches for its switch during [[homing]]. By default every axis homes in its positive direction: X to the right, Y to the back, Z up, so X and Y end in the back right corner.

| Unit     | GRBL default | Typical                         |
| -------- | ------------ | ------------------------------- |
| bit mask | 0            | 0 (back right) · 3 (front left) |

## The value

A set bit makes that axis home in its negative direction: X counts 1, Y 2, Z 4.

| Value | X and Y home to | Z    |
| ----- | --------------- | ---- |
| 0     | back right      | up   |
| 1     | back left       | up   |
| 2     | front right     | up   |
| 3     | front left      | up   |
| 4–7   | as 0–3          | down |

## In DFYOM

The library machine's [[homing-corner|Homing corner]] mirrors bits 0 and 1. DFYOM machines home Z up, so the `$$` import skips a value with the Z bit set. A wrong corner mirrors the 3D view and the travel checks.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
