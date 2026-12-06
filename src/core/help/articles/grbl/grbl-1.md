---
title: $1 Step idle delay
section: GRBL settings
aliases: $1
grbl: 1
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

How long the motors stay powered after a move. 255 keeps them on, so an axis cannot drift while idle.

| Unit | GRBL default | Typical                                    |
| ---- | ------------ | ------------------------------------------ |
| ms   | 25           | 25 ms (GRBL default) · 255 on most routers |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
