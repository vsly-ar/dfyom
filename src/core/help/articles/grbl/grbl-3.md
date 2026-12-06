---
title: $3 Step direction invert
section: GRBL settings
aliases: $3
grbl: 3
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Flips the direction of single axes (a bit mask: X 1, Y 2, Z 4). The fix when an axis moves the wrong way.

| Unit     | GRBL default | Typical                   |
| -------- | ------------ | ------------------------- |
| bit mask | 0            | 0 · depends on the wiring |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
