---
title: Cell
section: Terms
aliases: pattern cell, cells, whole cells, clipped cells, sliver
---

A cell is the outline a pattern repeats at every position of its lattice.

## In DFYOM

A [[pattern]]'s **Cell** is a circle, a rectangle with a corner radius, an [[obround]] slot, a polygon, or one of your closed [[shapes]]. **Rotation** turns every cell about its own centre; the [[lattice]] places the copies.

Where the cells meet the edge of the area, **Whole** keeps only the cells that fit inside, and **Clip** cuts the cells crossing the boundary to it; clipped pieces under 1 mm wide (slivers) are dropped. **Invert** clears everything but the cells, so they stand as [[island|islands]], such as heatsink pins.

## Pitfall

An end mill cannot cut an inside corner sharper than its own radius: give a cell's corners at least the tool radius, 1.6 mm for a 1/8″ (3.175 mm) end mill.
