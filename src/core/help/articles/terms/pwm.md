---
title: PWM
section: Terms
aliases: PWM range, spindle PWM, controller PWM range
grbl: 30, 31
---

PWM (pulse-width modulation) is the signal a GRBL board uses to set the spindle speed: an on-off signal whose on-time share stands for the speed.

GRBL maps `S` between [[grbl-31|$31]] (lowest output) and [[grbl-30|$30]] (full output).

## Controller range

**PWM min** and **PWM max** in the Library machine are for a speed controller set up for other numbers than the spindle's real [[spindle-speed|speeds]]: for example `$30` is 1000 because the controller expects `S0`–`S1000`, while the spindle runs up to 24,000 rpm. DFYOM then writes `S` in that range. Leave them empty in most cases; then `$30` and `$31` are the max and min spindle speeds.
