---
title: Import
section: Design
aliases: DXF import, SVG import, STEP import, import drawing, import model, recreate operations, import report, drawn as seen from, seen from
---

Import brings shapes from DXF and SVG drawings and parts from STEP models into the design.

## In DFYOM

File › Import… (Ctrl/Cmd+I), or drop a file on the window. A drawing ([[dxf|DXF]] or SVG) becomes [[shapes]] of the part; a model ([[step-file|STEP]] or STL) becomes a [[reference-model|reference model]], a ghost on the stock that never changes the part. A DWG has to be saved as DXF first. The imported file stays linked: when it changes, the Imports group in the navigator offers Update.

## SVG and DXF options

- **Unit when the file has none**: DXF files usually count in mm (sometimes inches). An SVG counts in px: 96 px per inch from Inkscape and browsers, 72 px from Illustrator. A wrong unit shows as a part 3.78 or 25.4 times too large or small.
- **Shapes**: how the drawing is split into shapes. One per layer suits a CAM drawing whose layers say what to cut; one per loop gives every closed outline its own shape; one per file keeps it together. Where two filled elements of one SVG shape overlap, the overlap becomes a hole, as in a CAM drawing; the report says so ("2 overlapping elements: their overlap is a hole"). For artwork, join them in the drawing program first, or ungroup them so that each becomes a shape of its own.
- **Fit arcs to dense polylines**: many exports turn arcs into hundreds of short lines. DFYOM replaces them with arcs within 0.01 mm, so the toolpath runs smoothly instead of stuttering through tiny segments.

## Placement and faces

A DXF lands on the stock's top or bottom **face**. **Drawn as seen from** says which side the drawing shows: a bottom drawn as seen from the top (through the part) lands as drawn; one drawn as seen from the bottom is mirrored. **Placement** centres the drawing's outline on the stock, or puts the drawing's origin at the face's centre or its lower-left corner, so two drawings of one part line up.

## Several parts

A DXF may hold several outlines. **Parts** makes one part as drawn, a part per layer or a part per outline, each with its own stock. Automatic makes a part per layer when the layer names give different thicknesses.

## Operations from layers

CAM drawings often name what to cut in the layer: `PROF_17_00` is a pocket 17 mm deep, `CONTORNO_EXTERIOR` the outline. The report's table suggests an operation per layer from its name and geometry, shown as "from the layer name". Check the rows you want, give a depth where one is missing, and **Add operations** adds them in the import's undo step.

## Models

A STEP file may hold several **bodies** (the parts of an assembly); each checked one becomes a reference. **Orientation** says which way it lies: as in the file, one axis up, or Lay flat (largest flat face down). **Turn about Z** turns it on the stock; Automatic lays its longer side along X. **Into** puts the bodies into this part, or each into a new part with its own stock. **Fit to stock**, with several bodies for this part, centres each body on its own or fits all as one group, which keeps their places and heights to each other as in the file; Update keeps them too. **Stock** keeps this part's stock or sizes it to the model: the model's size plus the **margin** on every side in X and Y (by default the smallest flat end mill plus 4 mm, so the outline cut fits; 10 mm without one); new parts are always sized that way. The **stock thickness** is the model's height unless you enter the board's measured thickness.

To start from a model, choose File › Import… or **Import model…** with no project open: DFYOM starts a project and a part named after the file, and the same dialog sizes the stock to the model. An STL asks for its **unit** there, since the file does not say.

## Recreate operations

**Recreate operations…** reads a model from both faces and suggests the 2.5D operations that cut it, in cut order: outline profiles, openings, pockets, steps, slopes, holes, edge chamfers and facings, each with its face, depth and smallest inside radius. Check the ones to add. A suggestion that would cut into the model itself starts unchecked, with the volume it would take under **Overcut**: a cone is read as a straight wall, for example. A slope is a flat face that falls straight towards an edge of the stock: it comes with its [[face-target#planes|plane]] as a pocket with a sloped floor. Slopes at another angle, walls over 80°, undercuts, [[round-over|round-overs]] and [[notch|notches]] are listed as findings to cut another way.

## The import report

After an import the report says what was imported: the elements read and skipped, curves fitted with arcs, corners kept at cusps, micro corners merged, loops repaired or dropped and gaps closed. Check it when a shape looks wrong; Import report in the shape inspector opens it again.
