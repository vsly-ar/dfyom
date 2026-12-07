---
title: Surface speed
section: Terms
aliases: cutting speed, vc, SFM, m/min
---

Surface speed is how fast the cutting edge moves through the material, in metres per minute (or surface feet per minute, SFM).

With the tool's diameter it gives the [[spindle-speed|spindle speed]]: rpm = surface speed × 1000 ÷ (π × diameter in mm). A material has a surface speed it cuts best at, so a larger tool turns slower. Machining charts for metals give a surface speed per material; router-bit charts for wood and plastics usually give a fixed spindle speed instead.

## In DFYOM

The feeds calculator works the spindle speed out from the surface speed for metals: see [[feeds-and-speeds#the-calculation]]. **Surface speed** is in the calculation of a plan operation's feeds (**Show calculation**), at the values used. For a ball or bull-nose tool cutting shallow it uses the [[effective-diameter|effective diameter]].

Typical: aluminium 150–300 m/min (500–1000 SFM); brass about 150 m/min.
