---
title: $122 Z acceleration
section: GRBL settings
aliases: $122
grbl: 122
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$122` is how quickly Z speeds up and slows down, in mm/s² ([[acceleration]]). [[grbl-120|$120]] is X, [[grbl-121|$121]] Y.

| Unit  | GRBL default | Typical                           |
| ----- | ------------ | --------------------------------- |
| mm/s² | 10           | 50–300 mm/s², often below X and Y |

## What it does

A machine rarely moves at full speed: short moves and corners spend most of their time speeding up and slowing down. Higher acceleration makes jobs with many short moves much faster; too high, and the motors skip at the start of a move.

GRBL's default of 10 mm/s² is a placeholder, far too low for a router.

## Finding yours

Raise it while jogging short moves back and forth until the motors skip or the machine shakes, then go back by 20 % or more. Heavy gantries and Z axes carrying a spindle need lower values.

## In DFYOM

The library machine's [[acceleration|Acceleration]] mirrors it (all three axes or none). Run-time estimates follow the way GRBL plans its moves with it; without it, they and the virtual machine assume 200 mm/s² on X and Y and 100 mm/s² on Z.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
