---
title: $13 Report in inches
section: GRBL settings
aliases: $13
grbl: 13
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$13` makes [[grbl|GRBL]] report positions and rates in inches. Its settings stay in mm, and the program's units are not changed.

| Unit   | GRBL default | Typical |
| ------ | ------------ | ------- |
| on/off | 0            | 0 (mm)  |

## Not the program's units

Whether a program's numbers are mm or inch is set by the program itself with `G21` or `G20` ([[gcode-units|gCode units]]); DFYOM writes one of them at the start of every program. `$13` only changes what GRBL **reports back**.

## In DFYOM

Leave it at 0. DFYOM shows positions in your chosen units by itself, and its write confirmation warns when you turn inch reports on.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
