---
title: $32 Laser-mode enable
section: GRBL settings
aliases: $32, laser mode
grbl: 32
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$32` switches [[grbl|GRBL]] to laser mode: the spindle output drives a laser, and the machine keeps moving through `S` changes instead of pausing for the spindle to change speed.

| Unit   | GRBL default | Typical             |
| ------ | ------------ | ------------------- |
| on/off | 0            | 0 (off) on a router |

## On a router

Keep it off. A spindle needs those pauses to come up to speed; in laser mode the cutter could enter the material before it spins fast enough.

## In DFYOM

DFYOM's programs are for routers. In laser mode the spindle speed overrides are off, and the write confirmation warns before you turn it on.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
