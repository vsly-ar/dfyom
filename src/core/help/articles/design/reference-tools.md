---
title: Reference tools
section: Design
aliases: levels, section, find holes, reference section
---

Reference tools read a reference model: its levels, a section outline, its holes and slopes, as shapes and operations.

## In DFYOM

The tools sit under the [[reference-model]] in the Reference panel. They read the model, never change it, and add nothing until you ask: a level sets a depth, a section becomes [[shapes]], a hole becomes a Bolt hole or a Drilling. What you add is an ordinary shape or operation, independent of the reference afterwards.

## Read from

**Read from** chooses the face the tools look from: a face of the stock (Top, Bottom, the sides) or the face of a plan's setup. Depths are measured down from that face, and only what is open towards it counts: a floor hidden under an overhang is an undercut.

## Levels

**Levels** lists the model's flat floors by depth, with their area and how much of each is visible from the face. Choose one to put the section just inside it, 0.01 mm below the floor, which is the outline a pocket to that depth cuts. A level marked **Undercut** cannot be reached from this side; read it from the opposite face or a second setup. Hover a level for its depth at full precision.

## Section

The section cuts the model at **Section depth** below the face and lists the loops it finds: **Outlines** are the outer edges of material, **Cavities** are holes and pockets in it. **Loops** chooses which of them are listed and made into shapes. Each loop shows its size and how well lines and arcs fit it, such as "12 elements, within 0.01 mm".

**Create shape** makes one shape with its holes, or one shape per outline. The new shape is in the face's coordinates, so **Place as drawn** in a pocket or profile puts it where the section lies ([[shapes#placing-a-shape]]).

## Inside corners

A model's pockets often have sharp inside corners, which no end mill can cut ([[inside-corner-radius]]). **Round sharp inside corners to** rounds them in the new shapes, by default to the radius of the smallest end mill in the Library: 0.8 mm for a 1/16″ end mill, 1.6 mm for a 1/8″ one. The chips show the corners the section has: "r 0 × 4" means four sharp ones. Turn it off to keep the section exactly as the model is, for example to compare.

## Inset from

**Inset from** measures how far the section's outline lies inside or outside a shape you made from a section of this face, such as a lid's outline: "4.82 mm inside, sides 4.81–4.83 mm". **Create offset** then makes an [[offset-curve|offset]] of that shape by the measured distance, linked to it, so a lip or a groove follows when the outline changes.

## Holes

**Holes** finds round holes along the face's normal and groups them by size: diameter, countersink or counterbore, depth or through, and the pattern they form, such as "grid 2 × 2" or "6 on a circle Ø 40". Add a group as a **Bolt hole** (with its countersink or counterbore) or as a **Drilling**. A group whose mouth lies below the face needs a floor there first: add the facing or pocket that makes that floor, then add the holes on it. A chip says when no tool in the Library is small enough.

## Slopes

**Slopes** turns a flat tilted face of the model into a sloped pocket. Choose **Pick a face** and click the face in the 3D view: its angle and depth are read from the model. **Add sloped pocket** adds a [[face-target#planes|plane]] with that angle, the face's outline as a shape, and a [[pocket#sloped-floor|pocket]] with a sloped floor on it. **Add plane** adds only the plane, for operations of your own.

A chip says why a face cannot be cut this way. **Curved** is one facet of a round surface. **Askew** falls towards no edge of the stock; a plane tilts about one edge. **Over 80°** is too steep from this side: change **Read from**. To get every slope of the model at once, use **Recreate operations…**.

## Compare

**Compare** colours the part where it differs from the reference: red where material is missing (the design cuts away what the reference has), blue where the part has material the reference does not ([[missing-material|missing and extra material]]). Turn on **Show on the part** to draw it in the 3D view and list the regions, each with its worst [[geometric-deviation]] and the operation that cuts it. It updates after each edit.

**Threshold** is the deviation that still counts as equal, so the facets of the mesh and rounding leave the part neutral: 0.05–0.2 mm is typical. Regions that are fillets by design, such as the inside corners you rounded, are listed as such. When the mesh is not closed, Compare compares heights only and leaves walls and undercuts out.
