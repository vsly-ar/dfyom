---
title: Offset curve
section: Terms
aliases: parallel offset
---

An offset curve lies at the same distance from another curve everywhere along it.

## In DFYOM

Offsets are everywhere in toolpaths: a profile's tool centre runs on an offset of the outline by the tool radius, and a pocket's rings are offsets of its outline. As a design tool, an offset item or **Offset…** on a shape makes a new outline a set distance outside or inside an existing one, linked to it ([[shapes#offset]]).

## Corners

Offsetting outward turns sharp outside corners into arcs of the offset distance; offsetting inward keeps outside corners sharp but rounds the inside ones. An inward offset larger than half the narrowest part of the outline makes that part vanish.

## Typical values

0.1–0.3 mm for the clearance between parts that fit into each other, 3–10 mm for a border, a lip or a frame.
