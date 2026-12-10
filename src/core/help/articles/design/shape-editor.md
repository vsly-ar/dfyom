---
title: Shape Editor
section: Design
aliases: shape editor window, segments
---

The Shape Editor draws and edits a shape's segments in a window of its own.

## In DFYOM

The Shape Editor opens from a shape's row in the navigator, or with Edit on an operation's [[shapes|shape]]. It has the part's shapes on the left, a flat view of the chosen shape in the middle and its items and fields on the right. Drag the line between two panels to widen one; double-click it to go back to the default width. The widths are remembered. Every change is one undo step and shows at once in the project window, on every operation that uses the shape.

The flat view shows the shape in its [[shapes#shape-frame|shape frame]], or flat on the face an operation places it on. **Show items** draws each item's own outline, so a subtracted circle is visible as a circle and not only as a hole. **Dimensions** shows the shape's overall width and height beside it, and they follow every change.

## Segments

A path item is a start point and a list of segments, one row each. A new path is its **Start** row only: **Add segment** (the + of the Segments group) lists **Line**, **Arc** and **Tangent arc**; the chosen segment goes after the selected row, short and placed where it crosses nothing, and the path draws once it has segments (a closed path needs at least two). The Start row stays; any segment can be removed. Each row has:

- **Type**: a **Line** goes straight to its end point; an **Arc** curves to it with a radius; a **Tangent arc** curves on in the direction of the segment before, so the joint has no kink ([[tangent-arc]]).
- **End X**, **End Y**: where the segment ends, in the shape frame. The next segment starts there.
- **Radius**: the arc's radius. It must be at least half the distance between the arc's ends; exactly half is a half circle. A smaller radius is not applied: the message under it offers **Use R …**, the half circle.
- **Direction**: whether the arc turns clockwise (CW) or counter-clockwise (CCW) from its start to its end.
- **Large arc**: two arcs of one radius join the same two ends, a short one and a long one; this takes the long one.

Only an arc shows Radius, Direction and Large arc. Point at a short label (X, Y, R) for its meaning. Each value has its unit and, while it has focus, a panel with − and + and the step size. A message about a value runs under the whole row. In a narrow inspector the end point takes a second line; wider, it sits beside the type. Drag a row by its grip to reorder.

## By size

The ruler button of a row switches it between its end point and its size:

- **Line**: **L**, its length, and its angle. **A** is the angle counter-clockwise from +X; click it for **Δ**, the turn from the direction the segment before ends in (90 is a left turn, −90 a right turn).
- **Arc**: **θ**, its sweep, how far it turns round its centre (over 180° is the large arc), and **L**, its length along the arc. R keeps the sweep.
- **Tangent arc**: **R** and **θ**.

A size moves the segment's end point; the start and the direction the segment leaves it stay. Later points keep their coordinates, so the next segment changes instead. A new segment starts the way you last chose.

## Fillets

A fillet rounds the corner at a segment's end point into the next segment with an arc of the given radius ([[fillet]]); 0 keeps the corner sharp. A row's fillet button opens its fillet: switch it on for a radius that fits the corner, or type a radius. The selected segment's fillet shows in the view next to the corner it rounds: click its value to type a new radius (Enter applies, Escape cancels), or drag the small diamond on the rounded corner; it stops at the largest radius that fits. **Fillet at start** rounds the corner where a closed path's closing line meets the first segment; it shows in the view while the first segment is selected.

Fillets are how a path gets the inside corners a tool can cut: an end mill cannot cut an inside corner tighter than its radius ([[inside-corner-radius]]). Use at least 1.6 mm for a 1/8″ (3.175 mm) end mill and 3.2 mm for a 1/4″ one; a little more than the tool radius lets the tool turn without slowing at every corner.

## Handles and keys

The view has handles for each item: the centre, the size, the corner radius, and for a path its start point, every segment's end point and every arc's radius. Point at a handle to see its value, such as a point's coordinates; click a point to select the segment that ends there. Drag a handle, or Tab to it and press the arrow keys: 1 mm a step, Alt for 0.1 mm, Shift for 10 mm. While dragging, the value beside the pointer and the fields show where the point is; the value turns red where the shape cannot go. Escape cancels a drag. A field with a formula has a locked handle: remove the formula to drag it. A path with more than 20 segments shows the handles of the selected segment only.

An arc's radius handle sits on the middle of the arc: drag it across the straight line between the arc's ends and the arc turns the other way (its Direction changes); it never becomes a straight line. Dragging a point keeps the shape of the arcs that meet there: their radius grows or shrinks with the distance between their ends. Hold Ctrl (⌘ on a Mac) to keep the radius instead; an arc that can no longer reach becomes a half circle. The value beside the pointer shows the arc's radius (R) too. A selected arc shows its centre as a small cross. Typed values are kept as typed.

In the view, click another item's outline to select it, and click empty space to clear the segment selection. Delete removes the selected segment, or the selected item when no segment is selected (with undo).

In the segment list, on a segment's number: Alt+↑ or Alt+↓ moves the segment, and Delete removes it (with undo). Right-click a row, or press Shift+F10 on its number, for its menu.

## Importing a drawing

**Import drawing…** reads an SVG or a DXF file and makes shapes from its closed and open outlines; curves become lines and arcs within a small tolerance. A report lists what was read and what was skipped, such as text or images, which you convert to outlines in the drawing program first. See [[import]].
