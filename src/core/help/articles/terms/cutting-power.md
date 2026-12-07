---
title: Cutting power
section: Terms
aliases: Pc, power at the cutter
---

Cutting power is the power the spindle delivers into the cut: the [[material-removal-rate|material removal rate]] times the material's unit power.

Harder materials need more power per cubic millimetre: steel several times what aluminium needs, wood and plastics less.

## In DFYOM

A plan operation's calculation shows the **Cutting power** and compares it with the power the spindle can give at that speed ([[spindle-load|spindle load]]). With the [[spindle-power|spindle power]] set on the Library machine, the feeds calculator lowers the depth, then the feed, when a cut needs more; a feed you entered yourself only warns, **Spindle power exceeded**. Without it the power check is skipped. For wood and plastics the unit power is a cautious estimate, so the check errs towards shallower cuts.
