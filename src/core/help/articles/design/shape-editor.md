---
title: Shape Editor
section: Design
aliases: shape editor window, segments
---

The Shape Editor draws and edits a shape's segments in a window of its own.

## In DFYOM

The Shape Editor opens from a shape's row in the navigator, or with Edit on an operation's [[shapes|shape]]. It has the part's shapes on the left, a flat view of the chosen shape in the middle and its items and fields on the right. Every change is one undo step and shows at once in the project window, on every operation that uses the shape.

The flat view shows the shape in its [[shapes#shape-frame|shape frame]], or flat on the face an operation places it on. **Show items** draws each item's own outline, so a subtracted circle is visible as a circle and not only as a hole.

## Segments

A path item is a start point and a table of segments, one row each:

- **Type**: a **Line** goes straight to its end point; an **Arc** curves to it with a radius; a **Tangent arc** curves on in the direction of the segment before, so the joint has no kink ([[tangent-arc]]).
- **End X**, **End Y**: where the segment ends, in the shape frame. The next segment starts there.
- **Radius**: the arc's radius. It must be at least half the distance between the arc's ends; exactly half is a half circle.
- **Direction**: whether the arc turns clockwise (CW) or counter-clockwise (CCW) from its start to its end.
- **Large arc**: two arcs of one radius join the same two ends, a short one and a long one; this takes the long one.

A cell that does not apply to the type stays empty. In a narrow window each segment takes two lines, so numbers of four digits and three decimals fit without scrolling.

## Fillets

A fillet rounds the corner at a segment's end point into the next segment with an arc of the given radius ([[fillet]]); 0 keeps the corner sharp. **Fillet at start** rounds the corner where a closed path's closing line meets the first segment.

Fillets are how a path gets the inside corners a tool can cut: an end mill cannot cut an inside corner tighter than its radius ([[inside-corner-radius]]). Use at least 1.6 mm for a 1/8″ (3.175 mm) end mill and 3.2 mm for a 1/4″ one; a little more than the tool radius lets the tool turn without slowing at every corner.

## Handles and keys

The view has handles for each item: the centre, the size, the corner radius, and for a path its start point, every segment's end point and every arc's radius. Drag a handle, or Tab to it and press the arrow keys: 1 mm a step, Alt for 0.1 mm, Shift for 10 mm. Escape cancels a drag. A field with a formula has a locked handle: remove the formula to drag it. A path with more than 20 segments shows the handles of the selected segment only.

In the segment table, arrow keys move between cells, Enter edits a cell and Enter again commits it, Alt+↑ or Alt+↓ moves a row, and Delete on the # cell removes it (with undo). Right-click a row, or press Shift+F10 on a cell, for its menu.

## Importing a drawing

**Import drawing…** reads an SVG or a DXF file and makes shapes from its closed and open outlines; curves become lines and arcs within a small tolerance. A report lists what was read and what was skipped, such as text or images, which you convert to outlines in the drawing program first. See [[import]].
