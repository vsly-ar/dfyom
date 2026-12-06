---
title: $6 Invert probe pin
section: GRBL settings
aliases: $6
grbl: 6
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Flips the [[probe]] input, for probes and plates that open on contact.

| Unit              | GRBL default | Typical             |
| ----------------- | ------------ | ------------------- |
| on (1) or off (0) | 0            | 0 for a touch plate |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[probe|Probe]]; all settings: [[grbl-settings|GRBL settings]].
