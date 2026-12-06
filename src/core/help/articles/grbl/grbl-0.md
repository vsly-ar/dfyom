---
title: $0 Step pulse time
section: GRBL settings
aliases: $0
grbl: 0
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

Length of each step pulse sent to the stepper drivers. Raise it only for drivers that miss short pulses.

| Unit | GRBL default | Typical                       |
| ---- | ------------ | ----------------------------- |
| µs   | 10           | 10 µs (GRBL default); 3–20 µs |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[grbl|GRBL]]; all settings: [[grbl-settings|GRBL settings]].
