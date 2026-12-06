---
title: $22 Homing cycle enable
section: GRBL settings
aliases: $22
grbl: 22
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Enables [[homing]] to the limit switches, which sets machine zero. Soft limits and machine coordinates need it.

| Unit              | GRBL default | Typical                |
| ----------------- | ------------ | ---------------------- |
| on (1) or off (0) | 0            | 1 with homing switches |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[homing|Homing]]; all settings: [[grbl-settings|GRBL settings]].
