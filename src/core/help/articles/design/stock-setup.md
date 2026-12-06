---
title: Stock setup
section: Design
aliases: part stock, stock dialog, set up the part
---

The stock setup picks the block a part is cut from: a Library stock or the part's own sizes and material.

## In DFYOM

Part setup › **Stock** opens the dialog. A new part starts as the whole stock; every operation removes material from it. **Part zero** is the top face's front-left corner: X to the right, Y to the back, Z up, so the stock lies between 0 and its thickness below zero.

## From the Library

**From library** copies a [[stock]] block of the Library into the part. The part keeps its own copy: later changes in the Library do not change it until you update it. **Not selected** lets you type sizes and material for this part alone.

## Size and material

Length (X), width (Y) and thickness (Z) are the block as you measure it, not the finished part. Measure the thickness with calipers in several places: sheet goods are rarely their nominal size (18 mm plywood is often 17.5–18.3 mm). The [[material-class|material class]] sets the feeds and speeds in Plan; the material name is only shown.

## Changing the stock

The Stock dialog of an existing part changes its block. Operations keep their values: nothing is moved or clamped, and an operation that no longer fits shows a warning. Undo takes the change back.

## Saving to the Library

**Save to library** keeps the sizes for other projects. With a Library stock chosen and changed, you can update that stock or save the new sizes as a variant of it. It is unavailable while the values match the Library stock.
