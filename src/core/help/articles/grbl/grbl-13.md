---
title: $13 Report in inches
section: GRBL settings
aliases: $13
grbl: 13
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Reports positions in inches; settings stay in mm. Not the program’s units: DFYOM writes G21 or G20 itself.

| Unit              | GRBL default | Typical |
| ----------------- | ------------ | ------- |
| on (1) or off (0) | 0            | 0 (mm)  |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[gcode-units|gCode units (G20, G21)]]; all settings: [[grbl-settings|GRBL settings]].
