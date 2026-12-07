---
title: Bed map
section: Terms
aliases: bed mesh, spoilboard map
---

A bed map is a surface map probed once on the bed, the spoilboard or a fixture plate that stays on the machine, in machine coordinates.

## In DFYOM

**Map bed…** in Run's Machine settings probes it over the work area; it needs a Library machine, a connection and a homed machine, and a clear bed. It is kept with the machine for every later job until it goes stale or you clear it. It goes stale when the homing or the work area changes, or a [[homing-repeatability|repeatability test]] fails; an old map is flagged too, since spoilboards move and get surfaced.

Every probe uses it as a floor: Probe Z, Set X/Y zero and map points stop 1 mm above the bed under them, so a probe never drives into the bed. A run follows it only when you tick it, for thin sheet laid on the bed; thick stock does not follow the bed. A map of the stock top is a [[surface-map|surface map]].
