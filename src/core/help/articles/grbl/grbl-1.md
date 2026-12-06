---
title: $1 Step idle delay
section: GRBL settings
aliases: $1
grbl: 1
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$1` is how long the stepper motors stay powered after a move ends, in milliseconds. After that, GRBL switches the drivers off and the motors turn freely.

| Unit | GRBL default | Typical                  |
| ---- | ------------ | ------------------------ |
| ms   | 25           | 255 on most routers (on) |

## What it does

A short delay lets the machine settle before the motors go limp. **255** is special: the motors stay powered all the time.

## When to change it

On a router, `255` is the usual choice. Powered motors hold every axis where it is, so nothing drifts between jobs or while you change a bit, and the position GRBL knows stays true. The motors and drivers stay warm; that is normal.

Some drivers also lose their exact [[microstepping|microstep]] position when switched off, so an axis may move by a fraction of a step when they come back on. Another reason to keep them on.

## In DFYOM

DFYOM does not use this value; it assumes the axes do not move between commands.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
