---
title: $3 Step direction invert
section: GRBL settings
aliases: $3
grbl: 3
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$3` flips the direction of single axes. It is the fix when an axis moves the wrong way: you jog X+ and the spindle moves left.

| Unit     | GRBL default | Typical               |
| -------- | ------------ | --------------------- |
| bit mask | 0            | depends on the wiring |

## The value

A bit mask like [[grbl-2|$2]]: X counts 1, Y 2, Z 4; add the axes to flip (X and Z: 5).

## Which way is right

Seen from the front of the machine: **X+** moves the spindle to the right, **Y+** moves it away from you (or the table towards you), **Z+** moves it up. Jog each axis a short way and flip those that move the wrong way.

## After changing it

[[homing|Homing]] follows the new direction too. Check that each axis still homes toward its [[limit-switch|switch]] before you run a full homing cycle; if not, fix [[grbl-23|$23]].

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
