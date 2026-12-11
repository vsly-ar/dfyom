---
title: Acceleration
section: Terms
aliases: accel
grbl: 120, 121, 122
---

Acceleration is how quickly an axis speeds up and slows down, in mm/s². A machine rarely cuts at its full feed: short moves and corners spend their time speeding up and slowing down.

## In DFYOM

DFYOM estimates run times the way GRBL plans its moves, with your values or, without them, 200 mm/s² on X and Y and 100 mm/s² on Z (the virtual machine runs the same, so a simulated run matches the estimate). Your own values make the estimate match your machine. Set all three axes or none. GRBL's settings are [[grbl-120|$120]] to [[grbl-122|$122]].

## Typical values

100–500 mm/s² for X and Y on hobby routers, Z often lower. GRBL's default of 10 mm/s² is a placeholder, far too low; if your `$$` shows 10, the controller was never tuned.
