---
title: $122 Z acceleration
section: GRBL settings
aliases: $122
grbl: 122
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

How quickly Z speeds up and slows down. Run-time estimates follow it the way GRBL plans its moves.

| Unit  | GRBL default | Typical                                         |
| ----- | ------------ | ----------------------------------------------- |
| mm/s² | 10           | 100–500 mm/s²; GRBL’s 10 mm/s² is a placeholder |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[acceleration|Acceleration]]; all settings: [[grbl-settings|GRBL settings]].
