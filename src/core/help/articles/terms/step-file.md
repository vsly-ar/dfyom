---
title: STEP
section: Terms
aliases: STEP file, .step, .stp, ISO 10303
---

STEP (ISO 10303, files `.step` or `.stp`) is the exchange format for 3D CAD models; it holds exact solids, one or more bodies per file.

## In DFYOM

[[import|Import]] turns each chosen body into a [[reference-model|reference model]]: a ghost on the stock to design against, never changing the part. **Recreate operations…** reads it from both faces and suggests the 2.5D operations that cut it.

## Bodies

An assembly holds one body per part. Import the ones you cut; each may go into its own part with its own stock.
