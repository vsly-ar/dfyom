---
title: Quick cuts
section: Run
aliases: quick facing, surfacing, quick drill, quick slot, quick cut
---

Quick cuts are small cuts made in Run without a plan: **surface** a rectangle flat, **drill** one hole (peck drilling, or a helix for a hole wider than the tool) or cut a **line**, a slot the tool's width from A to B. They run at the [[work-coordinates|work zero]] (G54), so set it first.

## Fields

- **X, Y** (and B for a line): where the cut is; **Here** fills the spindle's work X and Y.
- **Depth** and **Per pass** ([[stepdown]]): how deep in total and per pass.
- **Stepover**: in % of the tool diameter ([[stepover]]); 40–70 % for facing.
- **Pattern** and **Direction** (surface): raster along X or Y, or a spiral; climb, conventional or both ways. **Method** (drill): peck or helix.
- **Suggest feeds** fills speed, feed, plunge and per pass from the [[chip-load|feeds and speeds]] calculator for the tool and the material.
- **Safe Z**: the height for moves between passes.

## Running it

**Preview** draws the path in the 3D view. **Start** runs it through the same pre-flight as a plan; on a real machine it says so.
