---
title: Stock setup
section: Design
aliases: part stock, stock dialog, set up the part
---

The stock setup picks the block a part is cut from: a Library stock or the part's own sizes and material.

## In DFYOM

Part setup › **Stock** opens the dialog. The stock is the block you clamp; the part is the area of it you cut the part from, 9 mm (0.35″) in from each side by default: room for the outline's slot and a frame that its tabs hold on to. **Part zero** is the part's front-left top corner: X to the right, Y to the back, Z up, so the stock lies between 0 and its thickness below zero.

## From the Library

**From library** copies a [[stock]] block of the Library into the part. The part keeps its own copy: later changes in the Library do not change it until you update it. **Not selected** lets you type sizes and material for this part alone.

## Size and material

Length (X), width (Y) and thickness (Z) are the block as you measure it, not the finished part. Measure the thickness with calipers in several places: sheet goods are rarely their nominal size (18 mm plywood is often 17.5–18.3 mm). The [[material-class|material class]] sets the feeds and speeds in Plan; the material name is only shown. **Flatness** says how even the raw faces are; on an uneven piece later tools touch off Z on the facing's floor ([[stock#flatness|Flatness]]).

## The part on the stock

The **Part** group sets the part's length and width and where it sits: **Centred** keeps it in the middle when the stock changes, **At corner** places its front-left corner at Corner X and Corner Y from the stock's. Every operation is measured from part zero, so moving or resizing the part carries the operations with it. The part as large as the stock is the whole block, as before.

The stock around the part is waste: the 3D view draws it lighter. With the part selected in a top view, drag its handles to move or resize it; the sides snap to the stock's edges and centre, else to the snap grid (hold Alt to drag freely). A part with cut operations stays where it was cut: clear the cut marks to move it. A part smaller than its stock is cut free by an outside profile; the check says so until there is one, and its **Add outline** adds one on the part's border. A new Profile on such a part starts on its border too.

## Several parts on one stock

**New part on this stock…** in the part menu puts another part on the shown part's stock: one sheet, each part in its own frame. It starts beside the parts already there. The part menu lists the parts of a shared stock under it; the 3D view draws the other parts' frames dashed with their names, and a dragged frame snaps to their edges. A change of the stock is every part's on it. The checks say when two parts overlap or a cut reaches into another part. Each part is planned on its own for now.

## Changing the stock

The Stock dialog of an existing part changes its block. Operations keep their values: nothing is moved or clamped, and an operation that no longer fits shows a warning. Undo takes the change back.

## Saving to the Library

**Save to library** keeps the sizes for other projects. With a Library stock chosen and changed, you can update that stock or save the new sizes as a variant of it. It is unavailable while the values match the Library stock.
