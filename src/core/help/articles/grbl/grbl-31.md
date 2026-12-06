---
title: $31 Minimum spindle speed
section: GRBL settings
aliases: $31
grbl: 31
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

The spindle speed GRBL maps to the lowest [[pwm|PWM]] output.

| Unit | GRBL default | Typical                                    |
| ---- | ------------ | ------------------------------------------ |
| rpm  | 0            | 0 rpm (GRBL default) · 6000–8000 rpm (VFD) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[spindle-speed|Spindle speed]]; all settings: [[grbl-settings|GRBL settings]].
