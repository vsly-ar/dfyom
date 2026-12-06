---
title: Soft limits
section: Terms
aliases: soft limit
grbl: 20
---

With soft limits on, [[grbl|GRBL]] refuses any move that would go past the machine's [[travel]] and stops with an alarm before the machine hits its ends.

## What they need

[[homing|Homing]], so GRBL knows where the machine is, and the right travel values. GRBL's setting is [[grbl-20|$20]]; homing is [[grbl-22|$22]].

## In DFYOM

The Library machine's **Soft limits** switch says whether your controller has them on; unset, DFYOM assumes on. DFYOM also refuses jogs and programs outside the travel. While soft limits are off, GRBL never uses its travel values, so the `$$` import skips them.

Turn them on in any machine with homing switches. Unlike [[hard-limits|hard limits]], they stop before the move, so no position is lost.
