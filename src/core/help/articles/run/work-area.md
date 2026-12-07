---
title: Work area
section: Run
aliases: Z work area, usable travel, Z depth limit
---

The work area is the part of the [[travel]] the bit can really reach. Run checks jogs, probes and programs against it, so a move never runs into the bottom of Z or the table.

## Z work area

The Z travel the controller reports is the carriage's; with a bit in, the lowest safe point is higher. The work area calibration jogs the bit down to just above the table (or spoilboard) and stores that height for the machine. [[probe-z|Probe Z]] and the [[tool-setter|tool setter]] stop above it.

## Between the stop switches

On a machine with a switch at both ends of an axis, [[work-area-calibration|work area calibration]] finds the far end by itself.

## Without it

Run uses the full travel from the [[library-machine|Library machine]] and the controller's [[soft-limits|soft limits]].
