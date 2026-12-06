---
title: $25 Homing search seek rate
section: GRBL settings
aliases: $25
grbl: 25
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$25` is the speed of [[homing]]'s first, fast search for each switch, in mm/min.

| Unit   | GRBL default | Typical         |
| ------ | ------------ | --------------- |
| mm/min | 500          | 500–2000 mm/min |

## Choosing it

Fast enough not to wait for long axes, slow enough that the axis stops before it hits the frame once the switch triggers: the switch needs some travel left after it clicks. Keep it well below the axis [[max-rate|max rate]]. The slow, accurate touch that follows is [[grbl-24|$24]].

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
