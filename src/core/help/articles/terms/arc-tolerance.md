---
title: Arc tolerance
section: Terms
aliases: arc accuracy
grbl: 12
---

Arc tolerance is how far the short straight pieces [[grbl|GRBL]] cuts an [[g2-g3|arc]] with may stray from the true arc.

## In DFYOM

The Library machine's **Arc tolerance** mirrors [[grbl-12|$12]]; unset, GRBL's 0.002 mm.

## Typical values

0.002 mm, GRBL's default, is far finer than wood, plastics or aluminium show. It is rarely changed: a larger value only helps a program full of small arcs that runs slower than it should.
