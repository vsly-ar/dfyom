---
title: Pull-off
section: Terms
aliases: pull off, homing pull-off
grbl: 27
sources:
  - Set up the Homing Cycle (gnea/grbl wiki), paraphrased | gnea/grbl contributors | no licence stated; our own words | https://github.com/gnea/grbl/wiki/Set-up-the-Homing-Cycle
---

The pull-off is how far an axis backs away from its [[limit-switch|limit switch]] at the end of [[homing]], so the switch is released again.

Machine zero ends up at that point. If the pull-off is too small, the switch stays pressed and homing fails with an alarm; 1 to 3 mm is usual. GRBL's setting is [[grbl-27|$27]], default 1 mm.
