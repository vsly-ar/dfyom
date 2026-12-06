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

## In DFYOM

The Library machine's **Pull-off** mirrors `$27`; unset, DFYOM assumes 1 mm. It also sets the default tool-change height: the top of Z less the pull-off ([[tool-change#tool-change-position|tool-change position]]).

## Typical values

1–3 mm. Raise it when homing ends in an alarm with the switch still pressed; keep it small otherwise, since every millimetre of pull-off is travel you no longer reach on that side.
