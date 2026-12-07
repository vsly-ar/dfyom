---
title: Tolerance
section: Terms
aliases: general tolerance, limits, plus minus, upper deviation, lower deviation
---

A tolerance is how far a real size may differ from the drawn one.

## In DFYOM

Any size can carry its own tolerance, typed in the same field: `10 ±0.05` ([[expression|expressions]]). A size without one takes the **general tolerance** of its part (like the tolerance block of a drawing). Plan picks tools and passes that hold the size within it, and DFM checks warn where a tolerance cannot be held.

## General tolerance

The part inspector's **General tolerance (length)** applies to every length of the part without a tolerance of its own. Empty means lengths are exact as drawn. A tight tolerance costs time: finishing passes, a sharp small tool, a measured tool diameter.

## Common values

| Tolerance | Use                         |
| --------- | --------------------------- |
| ±0.02 mm  | Precision fits in metal     |
| ±0.05 mm  | Fine metal parts            |
| ±0.1 mm   | Standard CNC work           |
| ±0.2 mm   | Wood and plastics           |
| ±0.5 mm   | Rough work, wood that moves |

A hobby router holds about ±0.1 mm in good conditions; wood moves more than that with the seasons.
