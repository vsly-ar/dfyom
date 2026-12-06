---
title: $26 Homing switch debounce delay
section: GRBL settings
aliases: $26
grbl: 26
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

A short wait for a bouncing switch to settle during homing.

| Unit | GRBL default | Typical                          |
| ---- | ------------ | -------------------------------- |
| ms   | 250          | 250 ms (GRBL default); 25–250 ms |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[homing|Homing]]; all settings: [[grbl-settings|GRBL settings]].
