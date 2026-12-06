---
title: DXF
section: Terms
aliases: Drawing Exchange Format, .dxf, DXF layer
---

DXF (Drawing Exchange Format) is AutoCAD's exchange format for 2D drawings: lines, arcs, polylines and splines on named layers.

## In DFYOM

[[import|Import]] reads a DXF into shapes, one per layer by default. CAM drawings often name the cut in the layer ("PROF_17_00": a pocket 17 mm deep), and DFYOM suggests the operations from those names. Depth in Z is ignored: a DXF is 2D.

## Units

A DXF may say its unit; when it does not, mm is usual, sometimes inches. Pick it in the import options.

## DWG

DWG is AutoCAD's own format and cannot be read. Save it as DXF in your CAD program and import that.
