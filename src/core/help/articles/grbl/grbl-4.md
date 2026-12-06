---
title: $4 Invert step enable pin
section: GRBL settings
aliases: $4
grbl: 4
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Flips the drivers’ enable signal, for drivers that are on when the pin is low.

| Unit              | GRBL default | Typical |
| ----------------- | ------------ | ------- |
| on (1) or off (0) | 0            | 0 (off) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
