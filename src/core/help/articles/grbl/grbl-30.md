---
title: $30 Maximum spindle speed
section: GRBL settings
aliases: $30
grbl: 30
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

The spindle speed GRBL maps to full [[pwm|PWM]] output; a higher S is clipped.

| Unit | GRBL default | Typical                                                            |
| ---- | ------------ | ------------------------------------------------------------------ |
| rpm  | 1000         | 12,000 rpm (500 W DC) · 24,000 rpm (VFD) · 1000 rpm (GRBL default) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[spindle-speed|Spindle speed]]; all settings: [[grbl-settings|GRBL settings]].
