---
title: $131 Y max travel
section: GRBL settings
aliases: $131
grbl: 131
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md | Sungeun K. Jeon, Gnea Research LLC | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

How far Y can move from end to end. Plans check that stock and toolpaths fit inside it.

| Unit | GRBL default | Typical                               |
| ---- | ------------ | ------------------------------------- |
| mm   | 200          | 200 mm (3020) · ≈ 425 mm (Shapeoko 3) |

Your controller's value is in its [[settings-dump|$$]] list; DFYOM reads it, and you can change it in Run › Machine settings ([[grbl-settings-write|Writing GRBL settings]]). More: [[travel|Travel]]; all settings: [[grbl-settings|GRBL settings]].
