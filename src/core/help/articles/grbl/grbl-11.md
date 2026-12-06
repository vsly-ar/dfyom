---
title: $11 Junction deviation
section: GRBL settings
aliases: $11
grbl: 11
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$11` sets how fast [[grbl|GRBL]] takes the corner between two moves: how far from the sharp corner the path may round off to keep its speed.

| Unit | GRBL default | Typical       |
| ---- | ------------ | ------------- |
| mm   | 0.010        | 0.005–0.02 mm |

## What it does

GRBL never stops at every corner. From the angle between two moves, the [[acceleration]] and this value, it works out the highest speed it can keep through the corner. A **larger** value allows faster corners with softer edges and more jolt on the frame; a **smaller** one slows down for sharper corners and longer run times.

## When to change it

Rarely. Lower it if a light machine skips steps in tight corners; raise it a little for faster jobs with many short moves on a stiff machine. Change it in small steps.

## In DFYOM

The library machine's **Junction deviation** mirrors it; DFYOM's run-time estimates and the simulation plan corners the same way.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
