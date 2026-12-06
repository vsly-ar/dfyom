---
title: $20 Soft limits enable
section: GRBL settings
aliases: $20
grbl: 20
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$20` turns [[soft-limits|soft limits]] on: [[grbl|GRBL]] checks every move against the machine's [[travel]] and refuses one that would go past it, with an alarm, before the machine moves.

| Unit   | GRBL default | Typical                      |
| ------ | ------------ | ---------------------------- |
| on/off | 0            | 1 on any machine with homing |

## What it needs

- [[homing|Homing]] on ([[grbl-22|$22]]=1): GRBL must know where the machine is.
- The right travel in [[grbl-130|$130]] to [[grbl-132|$132]].

## What happens on a limit

GRBL stops feeding and raises an alarm, but the position is kept: no steps are lost, unlike a [[hard-limits|hard limit]]. Unlock and move back inside the travel.

## In DFYOM

The library machine's **Soft limits** mirrors it; unset, DFYOM assumes on. DFYOM also refuses jogs and programs outside the travel. While `$20` is 0, GRBL never uses its travel values, so the `$$` import does not take them.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
