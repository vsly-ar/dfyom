---
title: $23 Homing direction invert
section: GRBL settings
aliases: $23
grbl: 23
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Which way each axis homes (a bit mask): the [[homing corner]] X and Y drive to. Must match the switches, or the 3D view is mirrored.

| Unit     | GRBL default | Typical                                        |
| -------- | ------------ | ---------------------------------------------- |
| bit mask | 0            | 0 = back right (GRBL default) · 3 = front left |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[homing-corner|Homing corner]]; all settings: [[grbl-settings|GRBL settings]].
