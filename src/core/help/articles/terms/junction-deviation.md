---
title: Junction deviation
section: Terms
aliases: cornering
grbl: 11
---

Junction deviation sets how fast [[grbl|GRBL]] takes the corner between two moves: how much it may round the corner to keep its speed.

## In DFYOM

Run-time estimates and the simulation plan corners with it. Unset, DFYOM uses GRBL's default of 0.010 mm.

## Typical values

Larger is faster with softer corners; smaller is slower and sharper. 0.005–0.02 mm is usual ([[grbl-11|$11]]).
