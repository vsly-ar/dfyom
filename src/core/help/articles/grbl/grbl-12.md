---
title: $12 Arc tolerance
section: GRBL settings
aliases: $12
grbl: 12
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

How far the short straight pieces GRBL cuts [[g2|arcs]] with may stray from the true arc.

| Unit | GRBL default | Typical                                 |
| ---- | ------------ | --------------------------------------- |
| mm   | 0.002        | 0.002 mm (GRBL default), rarely changed |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[g2-g3|Arcs (G2, G3)]]; all settings: [[grbl-settings|GRBL settings]].
