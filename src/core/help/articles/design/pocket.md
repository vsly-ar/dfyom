---
title: Pocket
section: Design
aliases: pocketing, recess
---

A pocket clears the area inside a closed shape down to a depth.

## In DFYOM

A pocket has a shape (a rectangle, a circle or a named [[shapes|shape]]), the [[face-target|face]] it starts from (**On**) and a depth below that face. Plan clears it in rings with an end mill, then finishes the walls. Shapes inside the outline stay standing as [[island|islands]].

## Shape and placement

The position fields give the shape's [[face-target#anchor|anchor]] point on the face, in the face's u and v axes (X and Y on the top). A named shape can be mirrored, rotated and scaled about its anchor; a scale of 1 is its drawn size.

## Move and resize in the view

Hold `Ctrl` (`⌘` on a Mac) with a pocket selected: handles show on it. Drag inside the outline to move it, a side or corner to resize it; the opposite side stays, a circle keeps its centre, a named shape only moves. It snaps to the edges and centre lines of the part and to other shapes, else to the grid; `Alt` turns that off. `Escape` drops the drag; one drag is one undo step. A value a formula gives is marked ƒ and stays as it is. A copy follows its original, so move that one.

## Depth and through

**Depth** is measured down from On to the floor. **Through** cuts to the opposite face with the [[breakthrough]], so no skin is left; the depth is kept for when you switch Through off.

A pocket deeper than about 4 × its narrowest size needs a long tool and is slow to clear.

## Corners

A rotating cutter cannot make a sharp inside corner: the corner radius is at least the tool's radius. **Corner radius** sets it; **Round** makes it half the narrowest side, so the ends are fully round and follow size changes. A larger radius lets a larger, faster tool cut the pocket. **Relief** cuts past sharp corners with a [[corner-relief|dogbone or T-bone]], so a square-cornered part fits.

Typical: 3 mm (a 6 mm end mill) · 1.6 mm (1/8″).

## Floor fillet

A rounded edge between floor and walls, for strength or looks. It needs a bull-nose or ball end mill; 0 is a sharp floor edge (a flat end mill). See [[floor-fillet]].

## Sloped floor

**Floor** Sloped makes the floor an inclined plane instead of a level one: a ramp, a drafted seat, a bevel. It is parallel to a [[face-target|plane]] of the part (pick one, or **New plane**: falling toward the stock edge nearest the pocket, the default hinge when it is centred, at an angle that fits the stock, at most 15°; **Edit plane** changes its angle or the edge it falls toward), which gives the angle and the edge it **falls toward**. **Depth** is read at the floor's shallowest point; the floor falls toward that edge from there. A negative **Depth** puts that point above the surface: the slope **runs out** in it, and nothing is cut before that line; under the field **Runs out** says how far from the shallow end it lies. Draw the outline past the line rather than up to it, so the slope pass finishes the slope to its edge. The walls stay vertical. The floor may run out through the stock bottom, as a bevel that takes a corner off: there the cut goes through, 0.5 mm into the spoilboard. Only its shallowest point must stay in the stock.

It is cut on the ordinary top setup, 3-axis: Plan clears it in steps down the slope, then a **Slope finish** pass smooths the steps with a ball, a tapered ball or a V-bit. A V-bit whose flank matches the slope (a 90° V-bit on a 45° slope) finishes it in a few wide passes. Plan adds the slope pass by itself when the library has a tool for it. Without the slope pass the steps stay: a warning says so, with **Add slope finish** when a tool fits; when none does it names the ball or V-bit to add to the library, and a slope pass without a tool cuts nothing. The slope pass's **Direction** is **Across** (the default: each pass level, along the hinge, stepping down the slope) or **Along** (up and down the fall). A **Roughing** pass with a larger tool may step down the slope first; the clearing then takes only what it left. Where the steps stand taller than the slope tool's cutting edge reaches (a V-bit's cone is short), the slope pass takes them first in a few lifted passes over the same rows, each no deeper than the tool can take, then finishes; a note says how many. Clamps over the pocket are cut around, as on a level floor.

Several sloped pockets may overlap, at different angles: where they do, the floor is the lower one. Each is planned against the stock the ones before it left, so a later pocket, its slope pass, or a flat pocket over a slope cuts only the material still there; one wholly in air cuts nothing.

Typical: 5–30°. A floor radius is not combined with a slope.

## Slope margin

The slope pass's **Margin** makes it stop short of chosen sides of the pocket: **Left**, **Right**, **Front** or **Back**, as the face sees them. The tool turns round that far before the side, so a strip of the slope stays uncut there, as the clearing left it, for a later operation to take (often the profile of the other setup). A note on the pass says what it leaves; the simulation shows it. Use it when the slope pass is still refused as **Cut under uncut material**: the clearing left more than the slope tool takes even in lifted passes (a stepdown deeper than the slope, a clearing turned off), so its shank would rub material its cutting edge can't reach. **Add margin** on that warning sets the least margin, in 0.5 mm steps, that clears it. A margin that leaves no slope is refused.

Typical: 0 (none); a few mm on the side where the pass meets material.
