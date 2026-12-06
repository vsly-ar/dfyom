---
title: Hard limits
section: Terms
aliases: hard limit
grbl: 21
---

With hard limits on, pressing any [[limit-switch|limit switch]] stops the machine at once with an alarm. They catch what [[soft-limits|soft limits]] cannot, such as a lost position.

After a hard-limit alarm, home again before cutting. GRBL's setting is [[grbl-21|$21]].
