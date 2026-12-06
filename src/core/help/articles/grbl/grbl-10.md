---
title: $10 Status report options
section: GRBL settings
aliases: $10
grbl: 10
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$10` chooses what [[grbl|GRBL]] puts in its status reports, the short lines a sender asks for several times a second.

| Unit     | GRBL default | Typical          |
| -------- | ------------ | ---------------- |
| bit mask | 1            | 1 (GRBL default) |

## The value

| Value | Position reported                                  | Buffer state |
| ----- | -------------------------------------------------- | ------------ |
| 0     | work position (`WPos`)                             | no           |
| 1     | [[machine-coordinates\|machine position]] (`MPos`) | no           |
| 2     | work position                                      | yes (`Bf:`)  |
| 3     | machine position                                   | yes          |

## In DFYOM

DFYOM needs the machine position, so `$10` must be **1 or 3**; DFYOM refuses to write 0 or 2 ([[grbl-settings-write|Writing GRBL settings]]). It works out the work position itself.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
