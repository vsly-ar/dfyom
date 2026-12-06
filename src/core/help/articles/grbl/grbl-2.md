---
title: $2 Step pulse invert
section: GRBL settings
aliases: $2
grbl: 2
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Flips the step signal per axis, for drivers that expect it the other way.

| Unit     | GRBL default | Typical                          |
| -------- | ------------ | -------------------------------- |
| bit mask | 0            | 0 (none flipped), rarely changed |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
