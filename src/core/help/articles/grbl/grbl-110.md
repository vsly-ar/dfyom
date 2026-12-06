---
title: $110 X max rate
section: GRBL settings
aliases: $110
grbl: 110
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$110` is the fastest X may move, in mm/min ([[max-rate|max rate]]). [[grbl-111|$111]] is Y, [[grbl-112|$112]] Z.

| Unit   | GRBL default | Typical                                            |
| ------ | ------------ | -------------------------------------------------- |
| mm/min | 500          | 1500–3000 mm/min (3020) · ≈ 5000 mm/min (Shapeoko) |

## What it does

GRBL never moves this axis faster, whatever the program asks. It is also the speed of [[g0|rapid]] moves between cuts, so it sets how long a job spends in the air.

## Finding yours

Raise it step by step while jogging long moves, until the motors stall or skip, then go back by 20 % or more. A belt machine usually runs faster than a screw machine; Z is slower on both. Too high a value loses steps silently: the job continues in the wrong place.

## In DFYOM

The library machine's [[max-rate|Max rate]] mirrors it. Plans flag a [[feed-rate|feed]] above it, and run-time estimates use it for the rapids.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
