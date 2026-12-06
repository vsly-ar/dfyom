---
title: $111 Y max rate
section: GRBL settings
aliases: $111
grbl: 111
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Max Y rate, also for [[g0|G0]] rapids. Plans flag a [[feed rate|feed]] above it; run-time estimates follow it.

| Unit   | GRBL default | Typical                                          |
| ------ | ------------ | ------------------------------------------------ |
| mm/min | 500          | 1500–3000 mm/min (3020) · 5000 mm/min (Shapeoko) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[max-rate|Max rate]]; all settings: [[grbl-settings|GRBL settings]].
