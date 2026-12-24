---
title: Surface finish
section: Design
aliases: circular graining, decorative face, dial finish, finish operation
---

A surface finish gives a flat face a look and leaves the face where it is. Its look is perlage: overlapping turned spots, cut 0.05 mm deep with an end mill, as on a watch movement.

## In DFYOM

**Add › Surface finish** puts one on the selected face, or on the top. **On** is a stock face or the flat floor of a facing or a pocket. A finish has no depth, nothing can start on it, and depths measured from its face stay as they are.

## Area

**Whole face** covers the face up to its edges. **Shape** covers one [[shapes|shape]] on it: a rectangle, a circle, a shape of the part, or one from a drawing. The spots that cross the shape's edge are cut up to it. On a floor with walls the tool keeps clear of them, and of the clamps, so a narrow rim there stays plain.

## In Plan

The finish has one pass, [[decorative-finishes#perlee|Perlée]], with a flat end mill the plan already uses. It comes after the setup's other cuts, so no chip scratches it, and before the cut that frees the part. **Max depth**, **Spot Ø**, **Pitch** and **Angle** are set there.

## What the spots look like

The simulation shows full discs. The end of a flat end mill is ground hollow, so on the machine each spot is a set of rings and arcs. How they look depends on the tool's end, how square the spindle stands to the table and the metal: cut one in scrap first, with the face [[facing|faced]] by the same setup.

## Checks

- A facing that lowers the face, or a pocket that takes all of it, takes the finish with it: put the finish on the new floor.
- A shape that lies wholly outside the face finishes nothing.
