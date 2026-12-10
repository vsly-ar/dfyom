---
title: Shapes
section: Design
aliases: shape list, sketch, shape, shape frame, closed contour, open contour, open path
---

Shapes are the outlines operations cut: rectangles, circles, polygons, slots and free paths.

## In DFYOM

A shape belongs to its part and has a name. Pockets and profiles cut it, a pattern or a line operation can follow it, and one shape can serve several operations: edit it once and every operation that uses it follows. The **Shapes** dialog (the Shapes button in the toolbar) lists the part's shapes, each with a small drawing of its outline, its size and how many operations use them; the [[shape-editor|Shape Editor]] draws and edits them. The same drawing shows wherever you choose a shape, such as an operation's Shape field. A dashed frame instead of a drawing means the shape draws nothing yet or does not resolve.

A shape is built from one or more **items**, each a simple outline with its own fields. The Summary under the items gives the area, the size, the number of loops and [[island|islands]], and the smallest inside radius, so you can see before planning whether a tool fits into every corner.

## Kinds of items

- **Rectangle**: length along x, width along y, an optional corner radius that rounds all four corners, and a rotation.
- **Circle**: a diameter.
- **Obround**: a slot with round ends ([[obround]]); the length counts the ends, the width is their diameter.
- **Polygon**: a regular polygon of 3 to 64 sides, sized across its corners or across its flats. A hex nut is sized across flats: an M6 nut is 10 mm across flats.
- **Path**: a start point and a chain of segments (lines and arcs), open or closed; see [[shape-editor#segments|Segments]].
- **Offset**: another shape grown or shrunk by a distance; see Offset below.

Every item but the path has a centre; rotation turns it counter-clockwise about that centre. Any field takes a formula, as other fields do.

## Combining items

Items combine from the top down. The first item always adds; each later one has a **Combine** mode:

- **Add** joins the item to what is above it.
- **Subtract** cuts it away, for a hole or a notch.
- **Intersect** keeps only the overlap.

A rectangle minus a circle in its middle is a frame with a round window: a pocket on it clears the frame and leaves the disc standing as an island. Reorder items by dragging them in the list.

## Shape frame

Shapes are drawn in their own 2D coordinates, the **shape frame**: x to the right, y up, origin where you like. An operation lays the shape onto a face and places it there with its own anchor, offset and rotation, so the same shape can sit on the top face in one operation and on a side in another. Centre and end-point fields are always in the shape frame.

## Start point and closed paths

A path begins at its start point; each segment runs on from the end of the one before. A **closed** path joins its last point back to the start with a straight line and bounds an area a pocket can clear or a profile can go round. An **open** path is a line: a line operation or engraving follows it, a pocket cannot.

The start point also sets where a profile's loop begins, which matters for tab positions and for the numbering of walls and corners in messages.

## Offset

An offset item, or a shape made with **Offset…** from a shape's row menu, lies at a constant distance from another shape's outline: an [[offset-curve]]. It stays linked: edit the source and the offset follows.

Outward grows the source and rounds its outside corners; inward shrinks it. Typical distances are 0.1–0.3 mm for the clearance of a press or slide fit, and 3–10 mm for a border or a lip. An inward offset wider than half the narrowest part of the source leaves nothing, and the item does not resolve. Open paths cannot be offset yet.

## Placing a shape

An operation's **Shape** field picks what it cuts: an inline rectangle or circle typed into the operation, or a named shape of the part. Converting an inline outline to a shape keeps it and lets other operations reuse it.

A named shape is placed on the face by the operation's anchor and offset. **Place as drawn** moves it to its own coordinates instead, so a shape made from a section of the [[reference-tools#section|reference]] lands exactly where that section lies. It applies only to a shape that is unrotated, unmirrored and at scale 1, and does nothing when the shape is already there.

## Summary

When a value makes the shape impossible (a negative size, an arc too short for its radius, an inward offset that eats the whole outline), the Summary shows **Does not resolve**, the bad field is marked in red, and the view keeps the last valid outline until you fix it. Operations that use the shape report it too.
