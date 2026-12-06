---
title: Travel
section: Terms
aliases: work envelope, max travel
grbl: 130, 131, 132
---

Travel is how far each axis can move from end to end, in mm. Plans check that the stock and every toolpath fit inside it.

## In DFYOM

**Travel X, Y and Z** in the Library machine are the size of the box the spindle can reach. Plan warns when a setup's stock or toolpaths leave it, and Run refuses jogs and programs that would go outside it.

## Typical values

| Machine               | X          | Y          | Z        |
| --------------------- | ---------- | ---------- | -------- |
| 3020-class router     | 300 mm     | 200 mm     | 50–60 mm |
| Shapeoko 3 (standard) | 400–425 mm | 400–425 mm | ≈ 75 mm  |

Kits and builds vary; measure yours.

## Measuring it

GRBL's values ([[grbl-130|$130]], [[grbl-131|$131]], [[grbl-132|$132]]) are only real when [[soft-limits|soft limits]] are set up; otherwise they may be GRBL's placeholder of 200 mm. To measure, home the machine, jog each axis carefully to its other end and read the machine position.
