---
title: Engraved pattern
section: Design
aliases: engraving, motif, engraving preset, motif preset
---

An engraved pattern covers a face with a decorative motif of V-bit grooves.

## In DFYOM

The feature places a motif once or repeats it as tiles over an area, and cuts all its lines with one owned [[line-operation|line]], usually with a [[v-angle|V-bit]]. Lid tops, coasters and box sides are typical. The groove follows each line's centre, so a deeper groove is a wider one.

## Motif

- **Preset**: a built-in motif; **Presets…** shows them all, including round ones for round parts.
- **Shapes**: one or more of your [[shapes]] (up to 50), drawn together at the places they were drawn at. **Add shape** takes one of the part, a new one or a drawing's: **Import drawing…** uses all its shapes. An imported SVG keeps its levels: darker strokes are cut deeper.

## Layout

**Single** places the motif once. The lattices (square, staggered, hex, polar) repeat it as tiles; lines that meet at the seams are joined and cut once.

- A **gap** of 0 joins the tiles so the lines run on; a pitch gives the distance from centre to centre instead.
- **Radial** turns each tile on a polar ring to face away from the centre, for rosettes on round parts.
- **Angle**, **origin** and **flip every other tile** work as on a [[pattern]].

## Area

The motif fills the [[face-target|face]] or a closed **boundary** shape on it, less the **margin** (2–10 mm keeps the grooves off the edge). A new engraved pattern starts with a margin of a quarter of the face's shorter side; lower it to widen the motif. **Grooves cut into a feature** marks grooves that cross another feature's walls on the face.

## Placement

A single motif is placed by its **size** (its width; the height follows), **centre** and **rotation**. **Fit to boundary** scales it to the area instead, and **Clip** cuts its lines at the area's edge. Tiles are clipped at the edge, or only whole tiles are kept.

## Depth

**From levels** maps the motif's levels to depths: the darkest lines go to the maximum depth, the lightest to the minimum. **Constant** cuts every groove at one depth. With a 60° V-bit a groove 0.5 mm deep is about 0.6 mm wide; at 90° about 1 mm. Typical depths are 0.3–1 mm; past 1.5 mm the grooves get wide and run into each other.

## Tool

The line picks a V-bit by default; a [[tapered-ball-end-mill|tapered ball end mill]] or a ball end mill also works and leaves round-bottomed grooves.
