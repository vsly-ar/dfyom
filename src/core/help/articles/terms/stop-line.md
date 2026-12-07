---
title: Stop line
section: Terms
aliases: stopped at line, stop point
---

The stop line is the gCode line a stopped operation stood in when the machine came to rest.

## In DFYOM

When a run stops, Run keeps the [[executing-line|executing line]] at standstill as the stop line, numbered as in the full program, so "line 4,705" means the same line in every later run and in the gCode panel. The operation shows **Stopped at line …**; one stopped past 90 % of its time is [[completed-stopped|Completed (stopped)]]. **Resume from where it stopped…** suggests the [[resume-point|resume point]] at or before it; if the program or file changed since the stop, Run warns that the stop line may point elsewhere now.
