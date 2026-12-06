---
title: $21 Hard limits enable
section: GRBL settings
aliases: $21
grbl: 21
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

A [[limit switch]] hit stops everything at once with an alarm.

| Unit              | GRBL default | Typical                           |
| ----------------- | ------------ | --------------------------------- |
| on (1) or off (0) | 0            | 1 with limit switches · 0 without |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[hard-limits|Hard limits]]; all settings: [[grbl-settings|GRBL settings]].
