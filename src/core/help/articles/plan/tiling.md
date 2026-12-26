---
title: Tiling
section: Plan
aliases: tile, tiles, push along, tiled setup
---

Tiling cuts a stock longer than the machine's travel in several tiles: cut what the machine reaches, push the stock along, align, cut the next part.

## When to tile

The Tiling section shows when the stock is longer than the travel on X or Y. Tiling pushes along one axis; a stock too long on both is better [[split-parts|split]] or turned 90°. Each tile is a setup of its own, with its own program, workholding and checks.

## Push along

The axis the stock is pushed along, X or Y. Each tile reaches a window of the travel less the margin on each side; the push is the window less the overlap. With a [[bed-holes|bed hole pattern]], the push is rounded to whole hole pitches and the overlap grows to match.

## Overlap and margin

**Overlap** is the length two neighbouring tiles share; the boundary between them lies in its middle. **Margin** is kept free at each end of the window, for the tool radius and slack.

Typical: overlap 50 mm, margin 5 mm.

## Seam

How far a clearing runs past the boundary into the next tile's half, so no ridge is left.

Typical: 0.5 mm.

## Marks

Each overlap gets two aids, cut by the first tile and used by the next to align: [[witness-mark|witness marks]] by default, or [[registration-hole|registration holes]]. They go in the waste, far apart across the stock. **Marks on the part** lets a mark sit on the part where the next tile cuts it away (under a facing or in a deeper pocket).

A border of 3.5 mm round the outline is enough for a mark. **Mark on the part · no waste** means there is none, as on a part without an outline: the mark would stay visible and export asks before it cuts it. Leave a border round the part, or face the stock there.

## Tile copies

Tile 1 holds the operations; the other tiles hold copies that follow it. An edit to an operation in any tile (tool, feeds, strategy, order) applies in every tile. [[plan-workholding|Workholding]] is each tile's own: tiling copies tile 1's items, and you re-clamp after each push. Alignment aids and touch-off spots are each tile's own too.

## Work zero in the tile

A pushed tile is zeroed on its first witness mark: push, jog the V-bit over the mark, set X/Y zero there, then check the second mark. Tile 1 keeps its zero when the machine reaches it; when it lies outside tile 1's window, **Move the zero into the window** puts it at the window's start.
