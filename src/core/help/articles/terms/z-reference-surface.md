---
title: Z reference surface
section: Terms
aliases: Z reference, Z from, re-zero surface
---

The Z reference surface is the flat, upward surface a tool touches off Z on after a tool change: the stock top, or a floor already cut, such as a faced top.

## Why it matters

Every tool change needs Z zeroed again for the new tool's length. Once a facing has cut the top away, or the stock is held from below on tape or a vacuum table, no piece of the original top may be left to touch off on. Zeroing on the faced floor as if it were the top would cut every following pass too deep by the facing's depth.

## In DFYOM

Each tool run of a plan has a Z reference, chosen by a rule or in the setup's **Z from** column, and a [[touch-off-spot|touch-off spot]] on it. The exported program writes each tool's Z relative to its surface, so the operator always puts Z0 on the named surface at the named spot. Run moves there and [[probe-z|probes Z]] on the surface. Plan warns when a reference is not flat or is cut away. In a setup on a tilted plane only the floors cut on that plane are level; without one, Z0 is on the plane itself, and the program says how far below the stock's highest point. A [[tool-setter|tool setter]] avoids the question: see [[setter-height|setter height]].
