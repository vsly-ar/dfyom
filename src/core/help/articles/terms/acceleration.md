---
title: Acceleration
section: Terms
aliases: accel
grbl: 120, 121, 122
---

Acceleration is how quickly an axis speeds up and slows down, in mm/s². A machine rarely cuts at its full feed: short moves and corners spend their time speeding up and slowing down.

With your values, DFYOM estimates run times the way GRBL plans its moves. GRBL's default of 10 mm/s² is a placeholder; 100–500 mm/s² is usual. Settings [[grbl-120|$120]] to [[grbl-122|$122]].
