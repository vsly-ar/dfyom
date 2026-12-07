---
title: Setter height
section: Terms
aliases: tool setter height, setter reference
---

The setter height is where the tool setter's contact lies in the setup's coordinates, with the stock top as zero.

## In DFYOM

A [[tool-setter|tool setter]] sits at a fixed spot off the stock. Once per setup, with Z zeroed on the stock, the current tool is probed on the setter and DFYOM keeps the setter height. At every later [[tool-change|tool change]] the new tool is probed on the setter, and G54 Z is set from that height.

The height is the same for every tool, since each tool's length is in both measurements, and the plate's thickness cancels out. So no stock surface is needed after the first tool: it works on a vacuum table, after a facing, or when resuming after a broken bit. The 3D view marks the setter height on the setter's disc.
