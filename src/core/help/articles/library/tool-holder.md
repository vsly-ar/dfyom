---
title: Tool holder
section: Library
aliases: holder, spindle body, nut diameter
---

The tool holder is what holds the tool in the spindle: the [[er-collet|collet]], its nut and the spindle or router body above it. DFYOM models it as two cylinders, the nut and the body, so plans can check them against clamps and the stock.

## In DFYOM

Pick your collet system (ER11, ER16, ER20, a trim or plunge router's collet) to fill the sizes, then measure yours and correct them; an edited preset reads "ER11 nut, edited". **None** leaves the holder unchecked. The machine's holder is on its Spindle tab.

## Sizes

- **Nut diameter**: across the hex or round nut at its widest point.
- **Nut length**: from the nut face, where the [[stickout]] is measured, up to the spindle body.
- **Body diameter**: the spindle or router body above the nut, at least the nut diameter.
- **Max shank**: the largest [[shank-diameter|shank]] the collet takes; plans flag a tool with a thicker one. Empty: not checked.
- **Collet depth**: how far a shank goes in from the nut face before it stops; it gives each tool's min stickout. No preset fills it: [[collet-depth#measuring-it|measure yours]].

| Preset      | Nut Ø × length | Body Ø | Max shank |
| ----------- | -------------- | ------ | --------- |
| ER11        | 19 × 12 mm     | 52 mm  | 7 mm      |
| ER16        | 32 × 18 mm     | 65 mm  | 10 mm     |
| ER20        | 35 × 20 mm     | 80 mm  | 13 mm     |
| Trim router | 24 × 20 mm     | 65 mm  | 1/4″      |

## A tool in its own holder

A tool in an extension or a reducing holder sets its own holder under the tool's **Details**: it replaces the machine's nut and body for that tool on every machine. **Machine's holder** keeps the machine's.
