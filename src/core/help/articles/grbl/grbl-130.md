---
title: $130 X max travel
section: GRBL settings
aliases: $130
grbl: 130
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$130` is how far X can move from end to end, in mm ([[travel]]). [[grbl-131|$131]] is Y, [[grbl-132|$132]] Z.

| Unit | GRBL default | Typical                                 |
| ---- | ------------ | --------------------------------------- |
| mm   | 200          | 300 mm (3020) · 400–425 mm (Shapeoko 3) |

## What it does

GRBL uses this value only for [[soft-limits|soft limits]] ([[grbl-20|$20]]): after [[homing]] it refuses moves beyond it. While soft limits are off, the value is never checked, so it may still be GRBL's placeholder of 200 mm.

## Measuring it

Home the machine, then jog this axis carefully to its other end, stopping a little before the frame or the opposite switch, and read the machine position: that distance (without its minus sign) is the travel.

## In DFYOM

The library machine's [[travel|Travel]] mirrors it; plans check that the stock and every toolpath fit inside it. The `$$` import takes it only while soft limits are on.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
