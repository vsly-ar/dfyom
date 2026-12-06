---
title: $32 Laser-mode enable
section: GRBL settings
aliases: $32
grbl: 32
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Laser mode: the spindle output drives a laser and moves never stop for S changes. Off on a router; DFYOM’s spindle overrides are off in laser mode.

| Unit              | GRBL default | Typical             |
| ----------------- | ------------ | ------------------- |
| on (1) or off (0) | 0            | 0 (off) on a router |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[pwm|PWM]]; all settings: [[grbl-settings|GRBL settings]].
