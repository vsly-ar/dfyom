---
title: $22 Homing cycle enable
section: GRBL settings
aliases: $22
grbl: 22
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$22` turns the [[homing]] cycle on. `$H` then drives the axes to their [[limit-switch|limit switches]] and sets machine zero there.

| Unit   | GRBL default | Typical                |
| ------ | ------------ | ---------------------- |
| on/off | 0            | 1 with homing switches |

## What changes

With homing on, GRBL usually starts locked in an alarm after power-up or a reset, until you home (or unlock with `$X`). That is on purpose: it does not know where the machine is yet.

## What depends on it

[[soft-limits|Soft limits]] ([[grbl-20|$20]]) and [[machine-coordinates|machine coordinates]] that mean the same place every time. The homing direction is [[grbl-23|$23]], the speeds [[grbl-24|$24]] and [[grbl-25|$25]], the pull-off [[grbl-27|$27]].

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
