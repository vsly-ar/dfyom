---
title: Material removal rate
section: Terms
aliases: MRR, removal rate
---

The material removal rate is the volume of material a cut takes away per minute: width of cut × depth of cut × feed rate.

Multiplied by the material's unit power (the power it takes to remove one unit of volume per minute) it gives the power the cut needs at the tool.

## In DFYOM

The feeds calculator checks the removal rate's power against the [[spindle-power|spindle power]] and lowers the stepdown, then the feed, when it is too much: see [[feeds-and-speeds#the-calculation]].

Typical: a Ø 6 mm slot 3 mm deep at 1,500 mm/min removes 27 cm³/min.
