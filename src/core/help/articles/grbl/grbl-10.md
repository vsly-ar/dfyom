---
title: $10 Status report options
section: GRBL settings
aliases: $10
grbl: 10
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

What the status report includes: machine or work position, buffer state. DFYOM reads either; leave it as it is.

| Unit     | GRBL default | Typical          |
| -------- | ------------ | ---------------- |
| bit mask | 1            | 1 (GRBL default) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
