---
title: Tool change
section: Terms
aliases: M0, M6, tool change position
---

On most hobby routers you change bits by hand. DFYOM's program stops with `M0` at each tool change; you swap the bit, set it out by the [[stickout]] shown, re-zero Z (with the [[touch-plate|touch plate]] or a [[tool-setter|tool setter]]) and continue.

**The first tool:** DFYOM remembers the last tool you confirmed with **Continue**, also after a restart. When a run starts with another tool, or DFYOM does not know which one is in, the run stops for it before it cuts. A file, a quick cut or a stopped tool change makes it not known.

**Z travel after the change:** DFYOM checks the program up to the next tool change at the zero you set. When it would go past the end of the [[travel]], **Continue** stays off and the dialog says by how much. A bit that sticks out too little puts Z zero too low: pull it out by the length shown and touch off again.

## Tool-change position

Before the stop, the spindle goes to the tool-change position, given in [[machine-coordinates|machine coordinates]] (`G53`), so it is the same place whatever the work zero.

- **Tool-change Z**: the height it rises to. 0 is the Z switch at the top; lower is negative. Unset, the top of Z less the [[pull-off]]: room for a long bit and the plate. It is never below the clearance height.
- **Tool-change X and Y**: where it waits, for example the front centre of the table where you can reach the collet. Set both or neither; unset, the spindle stays above the touch-off spot.

With a tool setter, **Wait for tool changes here too** puts the wait right above it.
