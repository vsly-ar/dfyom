---
title: $25 Homing search seek rate
section: GRBL settings
aliases: $25
grbl: 25
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Speed of homing’s fast search for the switch.

| Unit   | GRBL default | Typical                                    |
| ------ | ------------ | ------------------------------------------ |
| mm/min | 500          | 500 mm/min (GRBL default); 500–2000 mm/min |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[homing|Homing]]; all settings: [[grbl-settings|GRBL settings]].
