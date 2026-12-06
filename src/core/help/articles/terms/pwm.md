---
title: PWM
section: Terms
aliases: PWM range, spindle PWM
grbl: 30, 31
---

PWM (pulse-width modulation) is the signal a GRBL board uses to set the spindle speed: an on-off signal whose on-time share stands for the speed.

GRBL maps `S` between [[grbl-31|$31]] (lowest output) and [[grbl-30|$30]] (full output). Set a separate controller range in DFYOM only when your speed controller was set up for other numbers than the spindle's real [[spindle-speed|speeds]].
