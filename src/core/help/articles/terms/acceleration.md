---
title: Acceleration
section: Terms
aliases: accel
grbl: 120, 121, 122
---

Acceleration is how quickly an axis speeds up and slows down, in mm/s². A machine rarely cuts at its full feed: short moves and corners spend their time speeding up and slowing down.

## In DFYOM

With your values, DFYOM estimates run times the way GRBL plans its moves; without them, estimates are rough. Set all three axes or none. GRBL's settings are [[grbl-120|$120]] to [[grbl-122|$122]].

## Typical values

100–500 mm/s² for X and Y on hobby routers, Z often lower. GRBL's default of 10 mm/s² is a placeholder, far too low; if your `$$` shows 10, the controller was never tuned.
