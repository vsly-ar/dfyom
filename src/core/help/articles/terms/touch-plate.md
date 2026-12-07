---
title: Touch plate
section: Terms
aliases: Z plate, probe plate, touch off, plate thickness, touch plate thickness
---

A touch plate is a metal plate of known thickness you lay on the stock. The bit moves down slowly until it touches the plate, which closes an electrical circuit, and the controller notes that height.

DFYOM subtracts the plate thickness to put Z0 on the stock top. A corner plate can also find X and Y. See [[probe]] and [[probe-settings|Probe settings]].

## Size

**Touch plate size** is the widest side of the plate. Touch-off spots on the stock keep this much room beside the part, so the plate lies flat on stock that is still there. Unset, no room is kept. Plates are usually 20–60 mm.

## Thickness

**Touch plate thickness** is printed on the plate or measured with a caliper. Simple circuit-board plates are about 1.6 mm, aluminium blocks 10–20 mm. Without it, Run offers no Probe Z. A wrong value puts every cut too deep or too shallow by the error, so measure it, do not guess.
