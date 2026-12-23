---
title: Clones
section: Design
aliases: clone, copies, mirror row, clone path, path row
---

Clones repeat holes, pockets and other cuts along rows, by count and spacing or mirrored.

## In DFYOM

Select the cuts to repeat and add Clones: the cuts become its **source**, and its **rows** say where the copies go. Every copy is an instance of the same operations, so an edit of the source (a deeper pocket, another screw size) follows on every copy. A Clones holds up to 20 rows and 100 instances.

## Source

The source is the holes, pockets, features or groups that are repeated at every position. A cut inside the source keeps its references: a drilling on a pocket floor lands on each copy's floor.

## Rows

Rows are worked through in order, each starting from where the row before ended:

- **Grid**: columns and rows at a spacing; the start counts as the first position.
- **Offset**: a number of clones, each one step further along both axes.
- **Direction**: clones along a line at an angle, a distance apart.
- **Arc**: clones on an arc about a centre, a given angle apart.
- **Point**: one clone at a coordinate, a jump with no path between.
- **Along a path**: positions along one of your [[shapes]], by spacing or spread evenly by count, after a start distance.

The labels use the face's own axes (X and Y on the top face). A negative spacing goes the other way.

## Mirror

A **mirror row** adds the mirror image of every instance placed before it, across a line parallel to one of the face's axes. A source and 3 clones, then a mirror row, make 8 instances; a second mirror row on the other axis makes the four quadrants. Mirror rows come last.

The line runs through the part's centre by default (of its frame, where it has one inside the stock), through the centre of an operation or feature's footprint (it follows when that one changes), or at a coordinate. Lettering in a mirrored engraving reads mirrored.

A mirrored copy is turned round with its place: outlines, tabs, a sloped floor and single chamfered sides are all mirrored. Turn **Flip** off to mirror only the place: the copies keep the direction of the original, so lettering stays readable, and several operations cloned together keep their layout.

## Skipped and duplicate clones

Any single clone can be skipped from its inspector: nothing is cut there, and the others keep their numbers. A clone on the same spot as an earlier one is marked a duplicate and not cut twice. A mirrored copy that lands exactly on its original (a hole centred on the line) is dropped silently and counted as on the line.
