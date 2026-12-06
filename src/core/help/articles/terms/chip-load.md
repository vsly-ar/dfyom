---
title: Chip load
section: Terms
aliases: fz, feed per tooth, IPT, chipload
---

The chip load (feed per tooth, fz) is the thickness of the chip each cutting edge takes per revolution:

chip load = feed rate ÷ (spindle speed × flutes)

## Why it matters

Too small a chip rubs instead of cutting: the edge heats, dulls and burns wood. Too big a chip overloads the edge and breaks small tools. The chip also carries the heat away, so a proper chip keeps the tool cool. On a hobby router the usual mistake is a feed too slow for the spindle speed.

## In DFYOM

The presets show each preset's chip load, worked out from its [[feed-rate|feed rate]], [[spindle-speed|spindle speed]] and the tool's [[flute-count|flute count]]. The feeds calculator starts from published chip loads per material and tool diameter and adapts them to the machine's [[machine-rigidity|rigidity]].

## Typical values

| Material     | Up to 3 mm   | 3–6 mm         | 6–12 mm       |
| ------------ | ------------ | -------------- | ------------- |
| Softwood     | 0.08–0.13 mm | 0.13–0.18 mm   | 0.18–0.23 mm  |
| MDF, plywood | 0.08–0.13 mm | 0.13–0.18 mm   | 0.15–0.2 mm   |
| Hardwood     | 0.05–0.1 mm  | 0.08–0.13 mm   | 0.13–0.18 mm  |
| Plastics     | 0.05–0.1 mm  | 0.05–0.1 mm    | 0.08–0.13 mm  |
| Aluminium    | –            | up to 0.025 mm | up to 0.05 mm |

The envelope of the vendor charts the calculator uses (carbide end mills). A light machine starts at the low end with a shallow [[stepdown]]; listen: a steady cut and real chips, not dust, mean the chip load is right.
