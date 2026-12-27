---
title: Tool in the Library
section: Library
aliases: tool, tools, tool library
---

A tool in the Library is a cutter you own, with its sizes and its cutting presets. Plans pick tools from it and check every cut against their sizes. Every field has an (i): hover it for a short tip, **More ›** for its article. **Group by** above the list puts the tools under their type or their [[shank-diameter|shank diameter]].

## Geometry

- [[tool-type|Type]]: the shape of the end; it decides which sizes show.
- [[tool-diameter|Diameter]] (DC), [[corner-radius|corner radius]] (RE), [[v-angle|included angle]] and tip diameter, [[point-angle|point angle]].
- [[flute-length|Flute length]] (LCF), [[stickout#max-and-min|max and min stickout]] and [[shank-diameter|shank diameter]].
- [[flute-count|Flutes]]: the feed follows from them.
- A [[tapered-ball-end-mill|tapered ball end mill]] has its tip, taper angle and large end.
- A corner rounding end mill has its radius and pilot (below).
- A brush has its bristle length and wire, and no flutes (below).

The drawing beside the fields shows the dimension of the focused field.

## Corner rounding end mill

A corner rounding end mill (a round-over bit) has a concave quarter round on its flank: run along an edge, it leaves a [[chamfer#fillet|fillet]] of its **Radius** in one pass. **Diameter** (DC) is across its widest cutting part, **Pilot diameter** the flat or bearing below the radius, which rides in the air beside the edge (0 when it has none). A fillet takes the corner rounding end mill of its radius; without one, Plan cuts the round with a ball end mill in rings.

## Brush

A brush gives a flat face a grain (a brushed surface finish) and is offered for nothing else: it cuts nothing, so no stock is taken off for it. Use an end brush, bristles pointing down.

- **Diameter** is the brush's, **Bristle length** the free length from the ferrule to the tips.
- **Bristles** and **Wire diameter** serve the warnings and the estimated force. Stainless wire for aluminium: carbon steel leaves specks that rust.
- **Max speed** is the maker's. The brush normally drags with the spindle off; it may only turn when this is known.

**Set Z0 by hand:** spindle off, a sheet of paper under the bristles, lower until the paper just drags. Never use a tool setter or touch plate: the bristles bend before the plate answers, and the Z0 comes out too low.

## Presets

[[cutting-presets|Cutting presets]]: [[spindle-speed|spindle speed]], [[feed-rate|feed rate]], [[plunge-rate|plunge rate]], [[stepdown]] and [[stepover]] per [[material-class|material class]], with the [[chip-load|chip load]] worked out.

## Details

[[overall-length|Overall length]], [[tool-material|tool material]] and coating, notes, and a [[tool-holder#a-tool-in-its-own-holder|holder of its own]].
