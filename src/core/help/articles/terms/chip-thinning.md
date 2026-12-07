---
title: Chip thinning
section: Terms
aliases: radial chip thinning, RCTF, axial chip thinning
---

Chip thinning is the chip getting thinner than the chip load when the tool cuts less than half its diameter wide.

At a narrow [[stepover]] the edge enters the material at a shallow angle, so the chip it takes is thinner than the feed per tooth. Too thin a chip rubs instead of cutting. The fix is a higher feed, so the real chip is back at the chip load the material wants. A ball or bull-nose tool cutting shallower than its corner radius thins the chip along its axis in the same way.

## In DFYOM

The feeds calculator raises the feed for chip thinning by itself. A plan operation's calculation shows **Chip thinning** and **Chip load after chip thinning**, and the finishing pass its own **Finishing chip thinning**. A light finishing pass at the machine's feed limit can still [[rubbing|rub]].
