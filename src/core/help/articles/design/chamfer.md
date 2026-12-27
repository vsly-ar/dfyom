---
title: Chamfer
section: Design
aliases: edge chamfer, bevel, chamfering, edge fillet
---

A chamfer bevels an edge with a V-bit or chamfer mill; a fillet rounds it over.

## In DFYOM

A chamfer breaks the top edge of an earlier operation: a drilling, a round pocket, a pocket's rim, a profile's outline or a groove. It cuts with a [[v-angle|V-bit]] whose angle matches the chamfer. A chamfered edge looks finished, takes no splinters and lets a screw or a pin find its hole.

## Edge

The operation whose edge is bevelled. Pick it from the list or with the pick button in the view. An edge chamfer stands on its edge's face.

## Width, depth and angle

**Width** is how far the bevel reaches across the face from the edge ([[chamfer-width|chamfer width]]). **Depth** is how far down the wall it goes: enter either one and the other follows through the **Angle**. The angle is measured from the wall, so 45° is the usual square bevel; a 90° V-bit cuts it. **Diameter** shows the chamfer's outer diameter on a round edge (the edge's diameter plus twice the width).

Typical: 0.5–1 mm × 45° to break an edge · 1.5–3 mm as a visible bevel.

## Which side

A through profile's edge has a top and a bottom: **Side** chooses one. The bottom edge is cut from a flipped setup and the bevel stops at the [[tabs]]. A groove's chamfer bevels only one wall: **Side that stays** is left or right looking from the line's start to its end, inside or outside a closed loop.

## Corner lift

Sharp inside corners of a straight-sided edge stay round by the V-bit's tip. **Corner lift** raises the V-bit into each inside corner, so the bevels meet in a crisp mitre.

## On

**On** sets where the bevel is measured from. **Edge height** (the default) takes each edge's real height: under a facing, on a lower floor or along a slope, the bevel follows the edge. Pick a surface to measure every edge from it instead.

## Loops

An edge with several loops (an outline with openings, a rim with [[island|islands]]) lists them; the chamfer bevels the checked ones, at least one.

## Several edges

A chamfer added from **Add › Chamfer** or a row's **Chamfer** item can bevel several edges of one face with one size: name it ("Top chamfers") and add each edge from **Pick edges** or **Add edge** in its **Edges** list. Plan cuts all of them as one operation with one V-bit. Removing an operation drops its edge from the list; **Undo** brings both back. **Make edge break** turns an older single chamfer into one.

## Pick edges

**Pick edges** in the **Edges** list (or **Add › Chamfer**, which starts it at once) lets you click edges in the 3D view: the edge nearest the pointer lights up with its name, a click adds it, a second click removes it. Each loop is its own edge (a rim, an [[island]], a through outline's top or bottom); a groove offers each wall. Edges on every face can be picked: an edge cut from below (a through outline's bottom) is bevelled from the bottom setup. The view shows the part as it is when the chamfer comes, before later operations, and each edge where it really is: on a lower floor, along a slope, or where a hole comes out at the other side. An edge another chamfer already breaks shows its name and cannot be picked.

An edge of an operation further down the list, often the part's outline, can be picked too. Its name says "moves Chamfer 1 below": the click also moves the chamfer below that operation, because an edge has to be cut before it is bevelled. A chamfer in the source of a [[clones]] stays there, so such an edge is dimmed.

A dimmed edge says why when you point at it. "45° · V-bit up to 81°" is an edge too steep for this chamfer's V-bit: set an **Angle** no wider than that. "No wall for a V-bit" is where two faces meet at a slope. "Near side only" is the far edge of a blind cut that opens into another one.

The **Edges** list shows how much of the edge each entry bevels. **Esc** or **Pick edges** again finishes.

Hold **Alt** to pick one side of a rim or an outline instead of the whole loop ("Profile 1 · outline · side 2"; a rounded corner is a side of its own). Where other cuts divide a side, **Alt** picks one stretch of it ("part 1"). Past an outline's corner the bevel runs out into the air; at a pocket's corner it stops and mitres into the next side; into a rounded corner it fades up to the face. Sides are counted along the shape, so an edit that changes the number of sides (rounding a rectangle's corners) asks you to pick them again.

A selected face's **Chamfer all edges** makes one chamfer with every edge on that face now; edges added later are not chamfered by it. Grooves are left out: pick their wall.

## Select edges

The **Edges** button beside the view cube (key **E**) turns clicks in the 3D view into edge selection, as in other CAD programs: a click selects the edge nearest the pointer, **Shift-click** adds or removes one, a click on nothing clears. The inspector then offers **Chamfer** (one chamfer on the selected edges) and **Add to** (an existing chamfer on their face). A chamfer bevels one face's edges only, so with edges on several faces Chamfer waits until you select edges on one face. A Clones copy's edge selects its source and every copy. **Esc** clears the edges, then ends the filter.

## Fillet

**Form** switches a chamfer to **Fillet**: a convex quarter round of one **Radius** on every edge, instead of the bevel ("Top rounds", R 2 mm). **Add › Fillet**, **Fillet** in the selected edges' inspector and a face's **Fillet all edges** start one. A fillet rounds a pocket's rim, a profile's outline and the stock's outline; a drilling's mouth and a groove's wall take a chamfer only, so Pick edges dims them. Plan cuts it with a library corner rounding end mill of the radius in one pass ([[library-tool#corner-rounding-end-mill|corner rounding end mill]]), else with a ball end mill in rings stepped by the pass's **Scallop**; a round over 2 mm is roughed first with a flat end mill. With neither in the library, Radius warns **No rounding tool**: its **New corner rounding end mill…** adds one of that radius to the library.
