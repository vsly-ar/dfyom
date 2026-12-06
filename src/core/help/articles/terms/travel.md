---
title: Travel
section: Terms
aliases: work envelope, max travel
grbl: 130, 131, 132
---

Travel is how far each axis can move from end to end, in mm. Plans check that the stock and every toolpath fit inside it.

GRBL's values ([[grbl-130|$130]], [[grbl-131|$131]], [[grbl-132|$132]]) are only real when [[soft-limits|soft limits]] are set up; otherwise jog the machine from end to end and measure. A 3020 router has about 300 × 200 × 50 mm.
