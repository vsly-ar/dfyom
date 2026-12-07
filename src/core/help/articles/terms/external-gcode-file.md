---
title: External gCode file
section: Terms
aliases: gcode file, run gcode file, nc file, external program
---

An external gCode file is a program from another CAM, or an earlier export, that you run in Run mode without a project.

## In DFYOM

**Run gCode file…** in the File menu, or in the Run inspector of a window without a project, opens a `.nc`, `.gcode`, `.ngc`, `.tap`, `.cnc` or `.gc` file. It runs through the same [[sender]], dialogs and stops as a plan, after DFYOM's own checks: a card lists its lines, units, tool changes, extent and findings with their line numbers, and the 3D view previews it.

- `M6` becomes DFYOM's [[tool-change|tool change]], so the run waits at each one.
- Words GRBL cannot run safely here are refused per line, such as `G28`, `G92`, `G10`, `G55`–`G59` and canned cycles; the message says what to change in the post.
- The extent is checked against the soft limits at the live [[work-coordinates|work zero]] (G54), so set it first.
