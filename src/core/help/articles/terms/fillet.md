---
title: Fillet
section: Terms
aliases: fillets, rounded corner
---

A fillet is a rounded transition where two edges or surfaces meet, in place of a sharp corner.

## In DFYOM

In a shape, a fillet is an arc of a given radius at a corner: a rectangle's corner radius rounds all four corners, and each segment of a path can round the corner at its end ([[shape-editor#fillets]]). In Compare, a region left by a corner that is round on the part and sharp on the reference is listed as a fillet by design.

## Why inside corners need one

A rotating end mill leaves its own radius in every inside corner. Drawing the fillet into the shape makes the design match the cut, lets a mating part be rounded to fit, and lets the tool go round the corner without slowing down ([[inside-corner-radius]]).

## Typical values

Inside corners: at least the end mill's radius, 1.6 mm for 1/8″ and 3.2 mm for 1/4″. Outside corners can be any size; 0.5–2 mm takes the sharpness off.
