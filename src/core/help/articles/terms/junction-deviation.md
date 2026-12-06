---
title: Junction deviation
section: Terms
aliases: cornering
grbl: 11
---

Junction deviation sets how fast [[grbl|GRBL]] takes the corner between two moves: how much it may round the corner to keep its speed.

Larger is faster with softer corners; smaller is slower and sharper. 0.005–0.02 mm is usual, 0.010 mm by default ([[grbl-11|$11]]).
