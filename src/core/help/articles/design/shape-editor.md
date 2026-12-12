---
title: Shape Editor
section: Design
aliases: shape editor window, segments
---

The Shape Editor draws and edits a shape's segments in a window of its own.

## In DFYOM

The Shape Editor opens from a shape's row in the navigator, or with Edit on an operation's [[shapes|shape]]. It has the part's shapes on the left, a flat view of the chosen shape in the middle and its items and fields on the right. Drag the line between two panels to widen one; double-click it to go back to the default width. The widths are remembered. Every change is one undo step and shows at once in the project window, on every operation that uses the shape.

The flat view shows the shape in its [[shapes#shape-frame|shape frame]], or flat on the face an operation places it on. **Show items** draws each item's own outline, so a subtracted circle is visible as a circle and not only as a hole. **Dimensions** shows the shape's overall width and height beside it, and they follow every change. **Measure** (D) gives the distance between two points, **Coordinates** (C) the X Y of a point in the shape frame ([[coordinates]]).

## Drawing with the pen

**Draw** (the pen in the view's toolbar, or P) draws a path point by point. Click to place a corner: a **Line** to it. Press and drag to place a smooth point: a **Curve** to it, its control points pulled by the drag. Each point is one undo step, and snaps like a dragged handle (Alt places it freely, Shift keeps it on 15° steps from the last point). After a smooth point the next segment leaves along its control point; click the smooth point itself to drop that control and make it a corner, so the next segment, or the close, leaves it straight. Click the first point again to close the path; Enter or Escape ends it.

The pen draws on the selected path when it has no segments yet or is open, and goes on from its end; otherwise the first click starts a new path. A path that is the shape's only item stays open until you close it; next to other items it is closed, so it has an area. A new path drawn wholly inside the material is a hole: it is added as **Subtract**, as its item's Add / Subtract switch shows; click **Add** there to keep it as material.

## Segments

A path item is a start point and a list of segments, one row each. A new path is its **Start** row only: **Add segment** (the + of the Segments group) lists **Line**, **Arc**, **Tangent arc** and **Curve**; the chosen segment goes after the selected row, short and placed where it crosses nothing, and the path draws once it has segments (a closed path needs at least two). The Start row stays; any segment can be removed. Each row has:

- **Type**: a **Line** goes straight to its end point; an **Arc** curves to it with a radius; a **Tangent arc** curves on in the direction of the segment before, so the joint has no kink ([[tangent-arc]]); a **Curve** bends freely between its ends, shaped by two control points (see [[shape-editor#curves|Curves]]).
- **End X**, **End Y**: where the segment ends, in the shape frame. The next segment starts there.
- **Radius**: the arc's radius. It must be at least half the distance between the arc's ends; exactly half is a half circle. A smaller radius is not applied: the message under it offers **Use R …**, the half circle.
- **Direction**: whether the arc turns clockwise (CW) or counter-clockwise (CCW) from its start to its end.
- **Large arc**: two arcs of one radius join the same two ends, a short one and a long one; this takes the long one.

Only an arc shows Radius, Direction and Large arc, and only a Curve its control points. Changing the type keeps the end point and the closest shape: a line becomes a straight curve, an arc a curve along it, a curve an arc through its middle. Point at a short label (X, Y, R) for its meaning. Each value has its unit and, while it has focus, a panel with − and + and the step size. A message about a value runs under the whole row. In a narrow inspector the end point takes a second line; wider, it sits beside the type. Drag a row by its grip to reorder.

## By size

The ruler button of a row switches it between its end point and its size:

- **Line**: **L**, its length, and its angle. **A** is the angle counter-clockwise from +X; click it for **Δ**, the turn from the direction the segment before ends in (90 is a left turn, −90 a right turn).
- **Arc**: **θ**, its sweep, how far it turns round its centre (over 180° is the large arc), and **L**, its length along the arc. R keeps the sweep.
- **Tangent arc**: **R** and **θ**.

A size moves the segment's end point; the start and the direction the segment leaves it stay. Later points keep their coordinates, so the next segment changes instead. A new segment starts the way you last chose.

## Curves

A Curve (a cubic Bézier) runs from the end of the segment before to its own end point, pulled towards two control points, **C1** and **C2**: it leaves its start in the direction of C1 and arrives at its end from the direction of C2, and the farther a control point is, the longer the curve keeps that direction. Type the control points in the row, or drag them in the view: with a Curve selected, its control points show as small circles, each joined to its end by a thin line.

Where a Curve meets another segment the joint is **smooth** when both run in the same direction there, and a **corner** otherwise. Dragging a control point at a smooth joint keeps it smooth: the control point on the other side turns with it, or, next to a line or an arc, the control point slides along that direction. Hold Ctrl (⌘ on a Mac) while dragging to make a corner instead. The row's menu has **Make smooth** and **Make corner** for the joint at the segment's end. Moving an end point, by dragging it or typing its X, Y or size, moves its control points with it.

A corner next to a Curve, or next to a smoothed arc, takes a fillet like any other: the fillet rounds into the curve. Turning a segment into a Curve keeps the fillets at its ends; **Make smooth** removes the fillet at that joint, since a smooth joint has no corner.

## Smoothing

**Smoothing** (0 to 100 %) eases a rounded corner in and out of the straight instead of meeting it with a kink, as on a phone's corners. It is on a fillet (under its radius), on a rectangle's or polygon's corner radius and on an arc. 0 % is a plain round corner. A smoothed corner needs more room along its edges; when a corner has less room than the smoothing asks, it uses what fits and the field says so, for example "Smoothing 60 % → 35 % fits". On an arc the ends stay where they are and the middle gets tighter: **min R** shows the smallest radius it reaches, which is what the tool must fit ([[inside-corner-radius]]).

## Fillets

A fillet rounds the corner at a segment's end point into the next segment with an arc of the given radius ([[fillet]]); 0 keeps the corner sharp. A row's fillet button opens its fillet: switch it on for a radius that fits the corner, or type a radius. The selected segment's fillet shows in the view next to the corner it rounds: click its value to type a new radius (Enter applies, Escape cancels), or drag the small diamond on the rounded corner; it stops at the largest radius that fits. A sharp corner at the selected segment's end shows a faint dashed diamond just inside it: drag it to round the corner from nothing, or click it for a radius that fits. **Fillet at start** rounds the corner where a closed path's closing line meets the first segment; it shows in the view while the first segment is selected.

Fillets are how a path gets the inside corners a tool can cut: an end mill cannot cut an inside corner tighter than its radius ([[inside-corner-radius]]). Use at least 1.6 mm for a 1/8″ (3.175 mm) end mill and 3.2 mm for a 1/4″ one; a little more than the tool radius lets the tool turn without slowing at every corner.

## Handles and keys

The view has handles for each item: the centre, the size, the corner radius, and for a path its start point, every segment's end point, every arc's radius and the selected Curve's control points. Point at a handle to see its value, such as a point's coordinates, and under it the keys that work on it (for example Shift 15°, Alt No snap); click a point to select the segment that ends there. While dragging a point, Shift keeps it on 15° steps and Alt places it without snapping. Drag a handle, or Tab to it and press the arrow keys: 1 mm a step, Alt for 0.1 mm, Shift for 10 mm. While dragging, the value beside the pointer and the fields show where the point is; the value turns red where the shape cannot go. Escape cancels a drag. A field with a formula has a locked handle: remove the formula to drag it. A path with more than 20 segments shows the handles of the selected segment only.

An arc's radius handle sits on the middle of the arc: drag it across the straight line between the arc's ends and the arc turns the other way (its Direction changes); it never becomes a straight line. Dragging a point keeps the shape of the arcs that meet there: their radius grows or shrinks with the distance between their ends. Hold Ctrl (⌘ on a Mac) to keep the radius instead; an arc that can no longer reach becomes a half circle. The value beside the pointer shows the arc's radius (R) too. A selected arc shows its centre as a small cross. On a smoothed arc the handle sits on the smoothed curve, and the cross marks the centre of its tightest part, the circle of **min R**. Typed values are kept as typed.

In the view, click another item's outline to select it, and click empty space to clear the segment selection. Delete removes the selected segment, or the selected item when no segment is selected (with undo).

In the segment list, on a segment's number: Alt+↑ or Alt+↓ moves the segment, and Delete removes it (with undo). Right-click a row, or press Shift+F10 on its number, for its menu.

## Importing a drawing

**Import drawing…** reads an SVG or a DXF file and makes shapes from its closed and open outlines; curves become lines and arcs within a small tolerance. A report lists what was read and what was skipped, such as text or images, which you convert to outlines in the drawing program first. See [[import]].
