---
title: Mark
section: Design
aliases: laser mark, mark operation, burn a logo
---

A mark is a shape the laser draws on a face: it removes no material and needs no tool.

## In DFYOM

**Add › Mark** places a mark on the face, a 20 × 10 rectangle to start with. Its shape is any [[shapes|shape]]: a rectangle, a circle or a named shape with open paths, such as an imported logo. For a logo choose **Import drawing…** in the **Shape** list: the mark then draws all of it. Hold **Ctrl** over the view to move the mark. It has no depth: it lies on its **On** face.

The machine's [[laser-head]] draws it in Plan, after everything the spindle cuts in its setup. A setup that cuts nothing and only marks works too.

## Several shapes

A mark draws up to 1000 shapes as one: a line-art logo is one shape per open line, and the mark keeps them where they were drawn. **Position**, **Scale**, **Rotation** and **Mirror** are of all of them together. **Drawn shapes** lists them: **Edit shape** opens the chosen one, **Remove from mark** takes it out and leaves it in the part. **Add shape** draws one more; what is there stays in place.

## Fill

**Outline** traces the shape's edges and paths. **Fill** covers its areas with parallel lines, then traces the open paths beside them, which have no area. A mark of open paths alone can only be traced.

Power, speed, passes and the line interval belong to the mark's [[laser-passes|laser pass]] in Plan; changing Fill switches that pass and keeps its shared values.

## Checks

- A mark that reaches past its face is drawn only where the face is.
- A cut that takes away the face under a mark (a facing or pocket from the same side) takes the mark with it; mark the floor or move the mark.
