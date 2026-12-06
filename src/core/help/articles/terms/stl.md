---
title: STL
section: Terms
aliases: STL file, mesh file
---

STL is a 3D file format that describes a surface as a mesh of triangles, in binary or text form.

## In DFYOM

An STL file can be a [[reference-model]]. It stores bare numbers without a unit, so DFYOM guesses millimetres or inches from the stock size and lets you change it ([[reference-model#source-unit]]). It also has no exact circles or flat faces, only triangles: levels and holes are recovered from the mesh within a small tolerance, and Compare needs a threshold so the facets do not show as deviations.

## Closed meshes

A good STL is closed (watertight). A mesh with gaps still shows and gives levels, but Compare can only compare heights.
