---
title: Work coordinates (G54)
section: Terms
aliases: G54, WCS, work coordinate system, work offset, WPos, work position
---

Work coordinates count from the **work zero** you set on the stock. The program's coordinates are work coordinates, so the cut lands where the zero is. GRBL keeps the work zero as the `G54` offset from [[machine-coordinates|machine coordinates]] (`G53`).

## G54 and G53

- **G54** (work): X 0 Y 0 Z 0 is the setup's work zero (the stock's front-left corner, or a part corner or point the plan names) on the top, as the plan places it.
- **G53** (machine): counts from machine zero, found by [[homing]]; it does not move when you zero.

Work position = machine position − G54 offset. The [[dro|Position]] table shows both.

## Leftover offsets

A controller can hold two more offsets on top of G54: `G92`, and a [[tool-length-offset|tool length offset]] (`G43.1`). DFYOM uses neither. When another program or a pendant left one, Run shows **Leftover offset** with its values: zeroing, probing and runs wait until you press **Clear**. It moves nothing and keeps the work zero.

Most controllers forget both on a reset; some store `G92` like the work zero.

## Kept by the controller

GRBL stores G54 in its memory, so it survives a power cycle. It is only right relative to machine zero, so it becomes valid again after homing. DFYOM shows a stored zero before homing as **Stored zero**.

G55–G59 exist in GRBL too; DFYOM uses G54 only. How to set it: [[work-zero|Setting the work zero]].
