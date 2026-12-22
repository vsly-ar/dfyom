---
title: Line
section: Design
aliases: line operation, V-groove, engraved line, groove, slot, cut line, depth level, SVG levels
---

A line cuts a groove or a slot along a path, at a constant or changing depth.

## In DFYOM

A line engraves a [[v-angle|V-bit]] groove along a straight line, an arc or every loop and open path of a [[shapes|shape]]. The deeper a V-bit goes, the wider the groove: a 90° V-bit cut 1 mm deep leaves a groove 2 mm wide.

## Engrave or cut

**Engrave** makes a groove, by default with a V-bit; a ball or flat end mill works too. **Cut** makes a slot with straight walls, as wide as its flat end mill. **Tool** on auto takes the largest one that reaches the depth and turns the path's arcs.

A line is as wide as its tool. For a slot of a stated width, use a [[profile]] with **Side** On line: a smaller tool clears it.

## Geometry

**Straight** is a line from a start point to an end point; **Arc** passes through a third point between them; **Shape** follows a named shape, placed by its centre (**Position u**, **Position v**). Points are measured from the face's front-left corner and may be formulas. **Convert to shape** keeps a straight line or arc as a named shape to edit in the [[shape-editor|Shape Editor]].

## Parallel to an edge

Places a straight line across the whole face at a **Distance from edge**. When a one-sided [[chamfer]] keeps one side of the line, **Distance to** chooses whether the distance reaches the part's wall or the line's centre.

## Depth modes

**Constant**: one depth along every line. **Start → end**: the depth changes evenly from **At start** to **At end**, for a groove that fades out. **From SVG levels**, engraved only: each path's level from an imported SVG sets its depth between **Deepest** (black, level 1) and **Shallowest** (white, level 0); **Blend** smooths the step where two joined lines have different levels.

Typical: 0.5–2 mm with a 60° or 90° V-bit on wood and plastic.

## Through

A cut can go through the stock: a slot as wide as the tool. Along an open line it parts the stock, a [[cut-off]]; along a closed shape it frees the piece inside. Both sides must be held: they come apart on the last pass.

**Add tabs** keeps the piece inside a closed shape in place: [[tabs]] spaced evenly round every loop, with the count, width and thickness of a profile's. For tabs at chosen places, use a [[profile]] with **Side** On line.
