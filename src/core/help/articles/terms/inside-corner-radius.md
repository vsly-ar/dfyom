---
title: Inside corner radius
section: Terms
aliases: inside radius, internal corner radius
---

The inside corner radius is the radius of a pocket's vertical inside corners, where the material wraps round the tool.

## In DFYOM

A spinning end mill cannot cut an inside corner tighter than its own radius, so every pocket corner and every concave notch of a profile is at least that round. The shape Summary shows a shape's smallest inside radius, the design checks warn when a corner is tighter than the tool, and their fix rounds it with a [[fillet]] ([[shapes#summary]]). The [[reference-tools#inside-corners|section]] of a reference model can round its corners for you.

## Typical values

The tool radius or a little more: 1.6 mm or more for a 1/8″ (3.175 mm) end mill, 3.2 mm or more for 1/4″. About 10 % above the tool radius lets the tool turn without stopping in the corner. Where a mating part needs a sharp corner, round that part to match, or give the corners a [[corner-relief|relief]].
