---
title: $27 Homing switch pull-off distance
section: GRBL settings
aliases: $27
grbl: 27
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

[[Homing]] backs off this far to release the [[limit switch]]; machine zero ends there. Too small: homing fails.

| Unit | GRBL default | Typical |
| ---- | ------------ | ------- |
| mm   | 1.000        | 1–3 mm  |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[pull-off|Pull-off]]; all settings: [[grbl-settings|GRBL settings]].
