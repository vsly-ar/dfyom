---
title: Pattern presets
section: Design
aliases: heatsink, heat sink, fins, pin fins, radial fins, pattern preset, pin fin
---

Pattern presets fill a pattern's cell, lattice and gap in one step: decorative patterns and heatsinks.

## In DFYOM

**Presets…** in the [[pattern]] inspector opens the dialog. A decorative preset sets the cell, lattice, gap and flip; the area, depth and tools stay as they are. A heatsink preset asks for its sizes first and also sets the margin, the depth and the tool. Nothing stays linked: you can change every value afterwards.

## Decorative presets

Staggered holes, honeycomb, rounded squares, diamonds, triangles, slots, grille, circle grid, waffle, octagons, louvres, speaker grille and lightening holes. Each card shows the cell and the key numbers; arrow keys move between the cards and Enter applies one.

## Heatsinks

A heatsink cut into an aluminium plate takes heat away through many thin fins or pins. The thinner and taller the fins, the more surface, but a fin taller than about 8 × its thickness chatters while it is cut and bends afterwards: the dialog warns about it. Blow the chips out of the slots while cutting (air blast or mist) and use a 1–2 flute end mill.

## Fins and slots

**Straight fins** are parallel slots across the face, open at both ends.

- **Fin thickness**: the metal left between two slots, 1.5–3 mm in aluminium.
- **Slot width**: best a little over the tool's diameter, so a finishing pass runs on both walls. A slot exactly the tool's size is cut in one pass per level.
- **Fin height**: the slots' depth, usually 5–15 mm.
- **Outer wall**: the solid border round the fins.

The tool's flute must be at least as long as the fins are tall, or the shank rubs the fins.

## Pin fins

**Square, round or staggered pin fins** leave a grid of pins standing, open all round. The **channel** between the pins is best the tool's diameter plus 0.5 mm: then the second pass finishes; a channel exactly the tool's size is cut twice, once round each pin.

## Radial fins

**Radial fins** run as slots from a solid **hub** out past the rim of a round part. The fins are thinnest at the hub, so the fin is given there; the **count** defaults to the most slots that keep it. The slots run one slot past the rim, and the part's outline [[profile]] opens them.

## Tools

The dialog offers the Library's flat end mills that fit the slot or channel; with none, it says so. The chosen tool becomes the pattern pocket's tool.
