---
title: $20 Soft limits enable
section: GRBL settings
aliases: $20
grbl: 20
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

GRBL refuses moves past the [[travel]] with an alarm; needs [[homing]] ($22). DFYOM also refuses jogs and programs outside it.

| Unit              | GRBL default | Typical                               |
| ----------------- | ------------ | ------------------------------------- |
| on (1) or off (0) | 0            | 1 on any machine with homing switches |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads GRBL settings and never writes them. More: [[soft-limits|Soft limits]]; all settings: [[grbl-settings|GRBL settings]].
