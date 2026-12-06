---
title: $27 Homing switch pull-off distance
section: GRBL settings
aliases: $27
grbl: 27
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$27` is how far an axis backs off after [[homing]] touches its [[limit-switch|limit switch]], so the switch is released again. Machine zero ends there.

| Unit | GRBL default | Typical |
| ---- | ------------ | ------- |
| mm   | 1.000        | 1–3 mm  |

## Too small

If the switch is still pressed after the pull-off, GRBL stops homing with an alarm (homing failed to clear the switch), and with [[hard-limits|hard limits]] on, the next move would trip it anyway. Raise it until homing ends cleanly every time.

## Too large

Every millimetre of pull-off is a millimetre of [[travel]] you no longer reach on that side.

## In DFYOM

The library machine's [[pull-off|Pull-off]] mirrors it. Unset, DFYOM assumes GRBL's 1 mm, for example for the default tool-change height just below the top of Z.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
