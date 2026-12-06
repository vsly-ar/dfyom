---
title: Soft limits
section: Terms
aliases: soft limit
grbl: 20
---

With soft limits on, [[grbl|GRBL]] refuses any move that would go past the machine's [[travel]] and stops with an alarm before the machine hits its ends.

They need [[homing]], so GRBL knows where the machine is. DFYOM also refuses jogs and programs outside the travel. GRBL's setting is [[grbl-20|$20]].
