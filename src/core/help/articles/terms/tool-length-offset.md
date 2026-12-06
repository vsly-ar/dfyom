---
title: Tool length offset
section: Terms
aliases: TLO, tool length, G43.1, tool height offset
---

Every bit sticks out of the collet a different length. The tool length offset is that difference between two tools, so Z zero stays at the stock top after a [[tool-change|tool change]].

## In DFYOM

Run measures it on the [[tool-setter|tool setter]]: **Measure** touches the bit in the spindle on the setter while Z zero is known; after the change, the new bit touches the same setter, and Run moves Z zero by the difference. Without a setter, [[probe-z|Probe Z]] on the stock again after each change.

GRBL has `G43.1` for a dynamic offset; DFYOM shifts the work zero instead, so the program and the Position table stay plain.

## Pitfalls

The setter must not move between the two touches. **Check** probes the old bit again before the change: a moved setter shows as drift.
