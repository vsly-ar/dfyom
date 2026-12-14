---
title: Pattern
section: Design
aliases: lattice pattern, cell pattern, vent pattern
---

A pattern lays many copies of a cell on a lattice over a face and cuts them as one pocket.

## In DFYOM

Vents, grilles, honeycombs and lightening holes are patterns: you give one cell and how the cells are laid out, and DFYOM fills the area. The cells are cut by one owned [[pocket]], so the tool goes from cell to cell without a pass per hole. [[pattern-presets|Pattern presets]] fill the cell, lattice and gap in one step.

## Cell

The [[cell]] is the outline every copy cuts: a circle, a rectangle (with a corner radius), an obround slot, a polygon, or one of your closed [[shapes]].

- A polygon's size is measured across its corners or [[across-flats|across flats]]; a hexagon with 6 sides makes a honeycomb.
- An end mill cannot cut an inside corner sharper than its own radius: a 1/8″ (3.175 mm) end mill leaves at least 1.6 mm. Give the corners that radius or more.
- **Rotation** turns every cell about its own centre.

## Lattice

The [[lattice]] is where the cells go:

- **Square**: aligned rows and columns.
- **Staggered**: every other row shifted half a pitch.
- **Hex**: rows 60° apart, the densest packing for round and hexagonal cells.
- **Polar**: rings about the origin.
- **Radial**: one ring of a given count and radius, each cell turned to face out.

**Angle** turns the whole lattice; **Origin** is where one cell is centred, the centre of the area by default. **Flip every other cell** turns every second cell 180°, so triangles nest.

## Spacing and web

Give the spacing as a **gap** or as a **pitch**. The gap is the [[web]], the wall of material left between neighbouring cells; the pitch is the distance from one cell's centre to the next. A web of 1.5–3 mm holds in plywood and hardwood, 0.8–2 mm in aluminium; thinner webs break or chatter.

## Area and boundary

The cells fill the [[face-target|face]] the pattern is on, or a closed **boundary** shape on it, placed by its centre and rotation. The **margin** keeps the cells this far inside the boundary or the face edge, 3–10 mm on most parts; it can differ across and along the face. A new pattern starts on the middle half of the face (room for four cells across at least) with at most 60 cells; widen the area by lowering the margin. **Cells cut into a feature** marks cells that notch another feature's walls on the face (a pocket, a hole): widen the margin or move the pattern.

## Clip and invert

- **Whole** keeps only the cells that fit inside the area; **Clip** cuts the cells crossing the boundary and drops slivers under 1 mm.
- **Invert** clears everything but the cells, so they stand as [[island|islands]]: pins, bosses or a raised texture.

## Through cells

A **through** pattern cuts every cell through the stock and clears it with the pocket, so no loose piece is left to fly out. How far the tool goes below the stock bottom (the breakthrough) is set in Plan. Otherwise the **depth** is the cells' depth below the face, 1–3 mm for a decorative one.

## Corner relief

**Relief** gives every sharp inside corner of every cell a [[corner-relief|dogbone or T-bone]], so square-cornered parts fit.

## Chamfer

A pattern can add an edge [[chamfer]] round every cell (round every island when inverted), cut with a [[v-angle|V-bit]] after the pocket. Through cells can have their bottom edges chamfered too, cut from a flipped setup. A 0.5–1 mm chamfer at 90° softens the edges of a grille.

## Stacked patterns

A pattern may sit on another pattern's floor: its boundary is then the other pattern's cells, less the margin, and it cuts from that floor down. Its (i) names the pattern it is stacked on.
