---
title: $11 Junction deviation
section: GRBL settings
aliases: $11
grbl: 11
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

How much GRBL may round the corner between two moves to keep its speed. Larger is faster with softer corners; run-time estimates use it.

| Unit | GRBL default | Typical       |
| ---- | ------------ | ------------- |
| mm   | 0.010        | 0.005–0.02 mm |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[junction-deviation|Junction deviation]]; all settings: [[grbl-settings|GRBL settings]].
