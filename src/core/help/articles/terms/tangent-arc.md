---
title: Tangent arc
section: Terms
aliases: tangent arcs
---

A tangent arc continues in the direction the element before it ends in, so the joint has no corner.

## In DFYOM

In a path's segment table, a tangent arc needs only its end point: the direction it starts in comes from the segment before, and the radius follows from that direction and the end point ([[shape-editor#segments]]). Use it for smooth outlines such as a rounded end on a straight edge. A plain Arc takes an explicit radius and can meet the segment before at an angle.
