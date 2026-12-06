---
title: $102 Z steps per mm
section: GRBL settings
aliases: $102
grbl: 102
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Motor steps that move Z 1 mm, set by the motor, [[microstepping]] and the screw or belt. DFYOM keeps it to notice a reset controller.

| Unit     | GRBL default | Typical                                                          |
| -------- | ------------ | ---------------------------------------------------------------- |
| steps/mm | 250          | 320 steps/mm (5 mm screw, 8 microsteps) · 40 steps/mm (GT2 belt) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[steps-per-mm|Steps per mm]]; all settings: [[grbl-settings|GRBL settings]].
