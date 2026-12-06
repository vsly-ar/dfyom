---
title: $21 Hard limits enable
section: GRBL settings
aliases: $21
grbl: 21
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$21` turns [[hard-limits|hard limits]] on: when any [[limit-switch|limit switch]] is pressed, GRBL stops all motion at once and raises an alarm.

| Unit   | GRBL default | Typical                           |
| ------ | ------------ | --------------------------------- |
| on/off | 0            | 1 with limit switches · 0 without |

## What it does

Hard limits are the last guard when something went wrong: a lost position, a wrong work zero, a crash. The stop is instant, so the motors may skip and GRBL no longer trusts its position: [[homing|home]] again before cutting.

## Pitfalls

Long switch wires near the spindle or motor cables can pick up noise and trigger false alarms. Shielded cable, normally-closed switches ([[grbl-5|$5]]) or a small filter on the inputs help.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
