---
title: gCode units (G20, G21)
section: Terms
aliases: G20, G21, units, inch, millimetre
---

`G21` tells the controller that the numbers in the program are millimetres; `G20` that they are inches.

## In DFYOM

DFYOM writes one of them at the start of every program, from the machine's **gCode units**. Keep mm unless your sender needs inch programs. GRBL's own settings are always in mm, whatever the program uses; [[grbl-13|$13]] only changes how positions are reported.
