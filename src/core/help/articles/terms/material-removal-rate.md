---
title: Material removal rate
section: Terms
aliases: MRR, removal rate, Q
---

The material removal rate is the volume of material a cut removes per minute: [[stepover]] × [[stepdown]] × [[feed-rate|feed rate]].

It measures how productive a cut is. Multiplied by the material's unit power (the power it takes to remove one unit of volume per minute) it gives the [[cutting-power|cutting power]] the spindle must deliver.

## In DFYOM

The feeds calculator checks that power against the [[spindle-power|spindle power]] and lowers the stepdown, then the feed, when it is too much: see [[feeds-and-speeds#the-calculation]]. A plan operation's calculation shows the **Material removal rate** at the values used, beside the cutting power and the [[spindle-load|spindle load]].

Typical: a Ø 6 mm slot 3 mm deep at 1,500 mm/min removes 27 cm³/min.
