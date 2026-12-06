---
title: Max rate
section: Terms
aliases: max feed rate, max speed, rapid rate
grbl: 110, 111, 112
---

The max rate of an axis is the fastest [[grbl|GRBL]] may move it, in mm/min. It is also the speed of [[g0|rapid]] moves between cuts, so run times follow it.

Keep it below the speed where the motors start to skip steps. Typical: 1500–3000 mm/min for X and Y on a 3020, about 5000 on a belt-driven Shapeoko, Z lower. GRBL's settings are [[grbl-110|$110]] to [[grbl-112|$112]].
