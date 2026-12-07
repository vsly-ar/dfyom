---
title: Feeds level
section: Terms
aliases: level, conservative, aggressive, feeds and speeds level
---

The feeds level is how much of the machine's [[machine-rigidity|rigidity]] a pass uses: the rigidity says what the frame can take, the level how hard to push it.

| Level               | Stepdown | Stepover | Chip load           |
| ------------------- | -------- | -------- | ------------------- |
| Conservative        | 0.6 ×    | 0.75 ×   | unchanged           |
| Semi-conservative   | 0.8 ×    | 0.9 ×    | unchanged           |
| Normal              | 1 ×      | 1 ×      | unchanged           |
| Slightly aggressive | 1.2 ×    | 1.1 ×    | higher in its range |

A gentler level cuts shallower and narrower first and never lowers the [[chip-load|chip load]], so it never [[rubbing|rubs]]. A more aggressive level never goes past the tool maker's data, the flute length or the machine's feed, speed and power.

## In DFYOM

A machine in the Library has a default **Feeds level**; each cutting pass can take its own in the Plan dock's Feeds tab: see [[feeds-and-speeds#feeds-level]]. Typical: Normal; Conservative for a first cut on a new machine or a long, unattended job.
