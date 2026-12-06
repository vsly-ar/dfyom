---
title: $5 Invert limit pins
section: GRBL settings
aliases: $5
grbl: 5
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Flips the [[limit switch]] inputs. Normally-closed switches need it.

| Unit              | GRBL default | Typical                                              |
| ----------------- | ------------ | ---------------------------------------------------- |
| on (1) or off (0) | 0            | 0 for normally-open · 1 for normally-closed switches |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[limit-switch|Limit switch]]; all settings: [[grbl-settings|GRBL settings]].
