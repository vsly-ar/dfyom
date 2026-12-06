---
title: Machine coordinates
section: Terms
aliases: G53, MPos, machine position, machine zero
---

Machine coordinates count from machine zero, the point [[homing]] finds. They do not move when you set a work zero on the stock.

In gCode, `G53` makes one move in machine coordinates; DFYOM uses it for the [[tool-change|tool change]] position, so the spindle goes to the same place whatever the work zero. Z 0 is the top; lower is negative. The stock's own zero is the [[work-coordinates|work zero (G54)]].
