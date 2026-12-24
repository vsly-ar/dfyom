---
title: Mark
section: Design
aliases: laser mark, mark operation, burn a logo
---

A mark is a shape the laser draws on a face: it removes no material and needs no tool.

## In DFYOM

**Add › Mark** places a mark on the face, a 20 × 10 rectangle to start with. Its shape is any [[shapes|shape]]: a rectangle, a circle or a named shape with open paths, such as an imported logo. For a logo choose **Import drawing…** in the **Shape** list: **One per file** brings its outlines in as one shape, which the mark then draws. Hold **Ctrl** over the view to move the mark. It has no depth: it lies on its **On** face.

The machine's [[laser-head]] draws it in Plan, after everything the spindle cuts in its setup. A setup that cuts nothing and only marks works too.

## Fill

**Outline** traces the shape's edges and paths. **Fill** covers its area with parallel lines. Open paths have no area: they can only be traced.

Power, speed, passes and the line interval belong to the mark's [[laser-passes|laser pass]] in Plan; changing Fill switches that pass and keeps its shared values.

## Checks

- A mark that reaches past its face is drawn only where the face is.
- A cut that takes away the face under a mark (a facing or pocket from the same side) takes the mark with it; mark the floor or move the mark.
