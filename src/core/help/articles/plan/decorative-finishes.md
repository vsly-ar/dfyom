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

Typical: texture 0.5 mm, min 60 %; crosshatch 0.4 mm and raster 0.3 mm, min 100 %.

## Pitch and scallop

**Pitch** is the distance between rows or strokes. Left empty, it follows from the **Scallop**, the ridge height left between two rows (half the max depth; a crosshatch's 80 %, for crisp diamonds), and the tool's profile at the depth. A pitch wider than the cut at the min depth leaves flat bands between the rows, and the plan warns.

The pattern keeps the tool clear of the pocket's walls and its floor fillet; **Edge margin** keeps it further in.

## Texture

A texture is a hand-tooled surface of overlapping scoops laid like bricks: each scoop bites in near its start and sweeps out flat, like a gouge cut, and every scoop is cut the same way, so the light catches them alike. Each row is shifted half a scoop against the next, so the scoops cover the whole floor.

**Stroke length** is the longest scoop, **Shortest stroke** the shortest as a share of it. **Overlap** is how far each scoop runs into the next one of its row; **Variation** makes each scoop's length, depth, turn (up to 20° at 100 %) and place wander. At 0 % variation the pattern is regular.

Left empty, the texture follows the tool: rows 1.3 × the half width of the deepest scoop apart, scoops 2.5 × their width long, 40 % overlap, 70 % shortest, 30 % variation. With a 6 mm ball at 0.5 mm that is rows 2.2 mm apart and scoops 8.3 mm long.

## Raster and crosshatch

A raster is parallel rows at the **Angle** from the X axis, cut back and forth. A crosshatch adds a second set of rows at the **Second angle** (default: the angle + 90°).

## Feeds

With a decorative pass shown, the **Feeds** tab is its own: its tool's preset or the calculator, its level, spindle speed, feed and plunge rate. A value entered there is the pass's.

## Seed

A texture's or a wandering depth's randomness grows from the **Seed**: the same seed cuts the same pattern again, on any computer. Left empty, each pass gets its own seed; enter another to try a different pattern.

## Limits

The operation drawing shades the pattern under the toolpath (its relief, on a grid of about 0.1 mm), so the look shows before you simulate. The simulation and the 3D view lay the same relief over the floor once the pass is cut; the material itself is simulated at the simulation's cell (about 0.25 mm), so very fine strokes read as a rough surface there. Decorative passes cannot be shared or take a cutting preset yet.
