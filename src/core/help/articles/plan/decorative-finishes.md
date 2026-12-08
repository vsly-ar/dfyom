---
title: Decorative finishes
section: Plan
aliases: texture, decorative raster, crosshatch, scallop, seed, tooled finish
---

A decorative finish cuts a pattern into a pocket's floor or a faced surface: a hand-tooled texture, even rows (a raster) or two crossing sets of rows (a crosshatch). It is a [[plan-passes|pass]] of its own with its own tool, cut after the operation.

Add one with **Add pass** on a pocket that does not go through, or on a facing.

## Tools

A decorative pass needs a rounded or pointed tool, so the rows blend into each other:

- **Texture**: a ball end mill or a [[tapered-ball-end-mill|tapered ball end mill]].
- **Decorative raster**: those, or a bull-nose end mill.
- **Crosshatch**: those, or a V-bit.

A flat end mill is refused: it leaves square steps. **Auto** picks the library tool of the first allowed type, the Ø nearest 6 mm.

## Depth

**Max depth** is the deepest the pattern cuts below the surface; **Min depth** is the shallowest, as a share of the max. Between them the depth wanders along the rows (raster, crosshatch) or from stroke to stroke (texture). At 100 % every row is cut at the max depth.

The pattern never cuts closer than 0.5 mm to the part's bottom: a deeper max depth is an error. Deeper than a ball's radius is a warning, as the cut then gets vertical sides.

Typical: texture 0.5 mm, min 50 %; raster and crosshatch 0.3 mm, min 100 %.

## Pitch and scallop

**Pitch** is the distance between rows or strokes. Left empty, it follows from the **Scallop**, the ridge height left between two rows, and the tool's profile at the depth. A pitch wider than the cut at the min depth leaves flat bands between the rows, and the plan warns.

The pattern keeps the tool clear of the pocket's walls and its floor fillet; **Edge margin** keeps it further in.

## Texture

A texture is rows of short scooped strokes: each dips in and comes out again, like a gouge cut. **Stroke length** is the longest stroke, **Shortest stroke** the shortest as a share of it. **Overlap** runs strokes into the next row; **Variation** makes each stroke's length, depth, turn and place wander. At 0 % variation the pattern is regular.

## Raster and crosshatch

A raster is parallel rows at the **Angle** from the X axis, cut back and forth. A crosshatch adds a second set of rows at the **Second angle** (default: the angle + 90°).

## Seed

A texture's or a wandering depth's randomness grows from the **Seed**: the same seed cuts the same pattern again, on any computer. Left empty, each pass gets its own seed; enter another to try a different pattern.

## Limits

The 3D view and the simulation show the pattern at their cell size: strokes much finer than about 0.25 mm read as a rough surface there. The operation drawing shows the toolpath itself, with its pitch and max depth. Decorative passes cannot be shared or take a cutting preset yet.
