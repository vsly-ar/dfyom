---
title: Stock
section: Library
aliases: blank, workpiece, stock block, stock in the Library
---

The stock is the blank the part is cut from. The Library keeps the blocks you buy or have on the shelf, so a project picks one instead of typing its sizes.

## Size

Length (X), width (Y) and thickness (Z) of the block, as you measure it. Profiles and holes must lie inside it; facing covers its whole top. On a 3020-class bed stock is up to about 300 × 200 mm, unless it is cut in tiles.

## Shape

A **block**, or a **round bar** lying along X with its length and diameter. The round bar is offered while [[app-settings#experimental|Experimental]] is on: you can design a part in it and simulate the cut, but not export or run the plan yet. How to clamp a bar, find its zero and turn it over is not worked out yet.

## Thickness and tolerance

The thickness is the facing amount and the depth of through cuts. Give it a tolerance when the material varies: plywood sold as 18 mm is often 17.5–18.3 mm, so 18 ±0.3. Plans then cut through cuts deep enough for the thickest sheet, and a probe of the real top sets Z0.

## Form

What the piece is called: sheet, plate, flat bar, strip, block, round bar or offcut. DFYOM suggests one from the sizes and the material; pick another if you call it something else, for example **Offcut** for what is left of a plate. The form helps to find, group and name your stock. It cuts nothing differently, and projects do not keep it.

## Flatness

How flat the raw top and bottom are, as you measure them: lay a straightedge on the piece and try feeler gauges under it, or touch off Z at several spots. **Not known** changes nothing. From **within 0.2 mm** on the stock counts as uneven: a tool that comes after a facing touches off Z on the faced floor instead of the raw top (its [[z-reference-surface]]), and Plan and Run say how far the raw top may be off where Z0 is set on it.

The first tool of a setup has no cut surface yet, so its Z0 is the raw top at one spot. Pick a typical spot, not a high or low one, and face deeper than the unevenness. Plan's checks say when a facing is too shallow for it, when its first pass may cut too deep where the top stands higher, and when the setup's travel is too low over it.

## Material

The **material name** is what you buy ("birch plywood", "6061-T6", "cast acrylic"); it is shown only. The [[material-class]] is what the feeds calculator and the tool's [[cutting-presets|presets]] key on.

## Name

A new stock is named after its material and sizes until you type a name. The button at the end of **Name** offers more names, such as "Birch plywood 18 mm" or one with the form. **Group by** above the list puts the stocks under their form or material class.

## Variants

A cut size of a stock can be filed under it as a [[stock-variant|stock variant]]: **New variant** in its editor.
