---
title: gCode
section: Terms
aliases: G-code, G code, NC program, program
---

gCode is the text program a CNC controller runs: one move or command per line, such as `G1 X10 F800` (cut to X 10 at 800 mm/min).

DFYOM writes the gCode from your plan and streams it to [[grbl|GRBL]] in Run. Common words: [[g0|G0]] rapid moves, `G1` cutting moves, [[g2-g3|G2 and G3]] arcs, [[gcode-units|G20 and G21]] units, [[tool-change|M0]] pauses.
