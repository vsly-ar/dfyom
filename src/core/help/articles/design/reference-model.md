---
title: Reference model
section: Design
aliases: reference, STL reference, STEP reference, ghost, reference ghost
---

A reference model is a 3D model shown beside the part to design against.

## In DFYOM

The reference is drawn as a translucent ghost on the stock. It never changes the part and is never cut: it is a template you design against, measure and compare with. The [[reference-tools]] read it for floors, outlines and holes, and Compare colours the part where it still differs from it.

A part can have several references; with more than one, the **Reference** field at the top of the panel chooses which one the panel shows and edits. Each can be shown or hidden, replaced with a new file while keeping its placement, or removed.

## Importing

**Import model…** reads an [[stl|STL]] mesh or a STEP solid. A STEP file opens the model dialog first, and then becomes a mesh like an STL. Very large meshes work but make the tools and Compare slower; a warning says so.

## Source unit

An STL file stores bare numbers without a unit. DFYOM guesses millimetres or inches by comparing the model's size with the stock, and says so under **Source unit** and in a warning. If a 40 mm part shows up 25.4 times too big or too small, switch the unit. STEP files carry their unit, so nothing is guessed.

## Scale and anchor

**Scale** is a uniform factor applied on top of the source unit: 1 keeps the size from the file, 0.5 makes a half-size model, 2 doubles it. The **anchor** is the point of the model's box that stays where it is when the scale changes, such as the bottom-left-front corner or the centre of the top. Fit to stock also uses it: it puts that point on the same point of the stock.

## Rotation

Rotation turns the model about the part's X, Y and Z axes, in that order, in degrees. Most models need only quarter turns, so each axis has buttons for −90° and +90°. A part modelled standing up usually needs 90° about X to lie flat on the stock.

## Position

**Position** is where the corner of the model's box with the smallest X, Y and Z sits in the part's coordinates, after rotation and scale. Position 0, 0, 0 puts the model's box at the stock's front-left-bottom corner.

## Fit to stock

**Fit to stock…** places the model in one step:

- **Scale to fit** scales it to the largest size that fits the dimensions ticked under **Fit within**; the tightest one sets the scale. Leave it off to keep the scale and only move the model.
- **Margin** keeps that much free on each side in X and Y, typically 0–5 mm, so a profile has room around the part. Z is not reduced.
- **Height** chooses whether the model's top, centre or bottom lines up with the stock's: top for a part cut from the top face, bottom for one that sits on the bed.

Fitting places the reference once. If you change the stock afterwards, the reference stays where it is; fit again to follow.

**Size stock to model** does the opposite: it makes the stock the model's size plus a margin on every side (by default the smallest flat end mill plus 4 mm, 10 mm without one), keeps the stock's thickness when the model fits in it, and centres the model. It is also the fix on a "Sticks out of the stock" warning. When the model fits, the warnings line says how much is free on the narrowest side.

## See through stock

**See through stock** draws the stock translucent, so a reference inside the stock shows through it. Turn it off to judge the stock and the cuts on their own.

## Warnings

The panel lists what to check:

- **Sticks out of the stock**: the model is larger than the stock or placed partly outside it.
- **Unit guessed**: see Source unit above.
- **Mesh not closed**: the STL has gaps; levels and holes still work, Compare compares heights only.
- **Many triangles**: the tools work, but slower.
- **Hole smaller than any tool**: no drill or end mill in the Library fits a hole of the model.
- **No flat face**: the model has no flat floor to read levels from.
