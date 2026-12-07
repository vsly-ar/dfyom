---
title: Surface map
section: Terms
aliases: height map, stock map, probed height map, mesh, Z compensation
---

A surface map is a grid of probed heights on the stock top, so a program can follow a surface that is not flat.

It works like a 3D printer's bed levelling mesh: only the differences between points matter, and between the points the height is interpolated.

## In DFYOM

**Map stock surface…** in Run probes a grid on the setup's stock top, inset by a margin and skipping points under the workholding, and shows it as a heat map with its lowest, highest and range. With **Follow the surface map** ticked in the pre-flight, the run's Z follows the map, so an engraving or a cut in thin sheet keeps its depth on warped stock. It is off by default.

A map belongs to its setup and stays valid across tool changes and new Z zeros, but not a new X/Y zero. A run follows a map only when its range is within the **Surface map limit** in the app settings. A map of the bed itself is a [[bed-map|bed map]].
