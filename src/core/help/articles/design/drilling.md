---
title: Drilling
section: Design
aliases: drill operation, drilled hole
---

A drilling makes round holes with a drill or an end mill, blind or through.

## In DFYOM

One drilling is one hole: its centre on the [[face-target|face]], its diameter and its bottom. Plan groups holes of the same diameter into one pass, with a drill bit of that size or an end mill boring a helix.

## Diameter

The hole's finished diameter. A drill bit of exactly this size drills it; otherwise an end mill smaller than the hole bores it. For a screw, a [[bolt-hole|bolt hole]] sizes the hole from the screw.

Typical: 3.4 mm (M3 clearance) · 5.5 mm (M5) · 6.35 mm (1/4″).

## Bottom

**Through** goes past the opposite face with the [[breakthrough]]. **Flat** stops at the depth with a flat floor (end mill only). **Drill point** stops at the depth with the drill's cone below it. **Spot** is a V-bit's cone on the centre.

## Depth

Measured from the face down to where the hole is still its full diameter. Deeper than 5 × the diameter needs peck drilling or a long drill.

## Spot

A small cone on the hole's centre, plunged with a V-bit. It guides the drill that follows, so the hole starts where it should.

Set it by its diameter at the surface or by its depth: each gives the other through the V-bit's angle. It is never wider than the V-bit's cutting edge. For many centres, make [[clones]] of one spot; Plan cuts them in one operation, before the holes on the same centres.

The size holds where the surface is as high as the design says. On rough stock, face it first.

Typical: a little narrower than the drill, 0.5–1.5 mm deep.

## Point angle

The drill tip's [[point-angle|point angle]], for a Drill point bottom. Typical: 118° (general-purpose HSS) · 135° (split point).
