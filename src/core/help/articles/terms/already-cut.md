---
title: Already cut
section: Terms
aliases: cut operation, mark as already cut, cut mark
---

An operation marked already cut stands for material that is gone from the stock, whoever cut it.

## In DFYOM

**Mark as already cut** in a row's menu, or the **Already cut** switch in the inspector, sets the mark; the row then shows **Cut**. The material may have been cut by a DFYOM program, by hand, or simply been missing when the stock arrived. Plans keep it as removed, so later cuts work on the shape that is really there, and export nothing for it: you can add a chamfer or a pocket on a finished floor without cutting the first pocket again in the air.

A run can set the mark too, with its date (**Cut by a run**): **Mark cut** at the end of a run, or by itself after every real run to the end when the project's **Mark as cut after a run** is on (off by default, for batches). Edited after a run cut it, the operation shows **Changed since the run**, and plans cut only the difference to what the run cut. The mark remembers every run that cut it on this stock (the last few), so an edit is cut only where none of them cut; **Mark as not cut**, **Clear cut marks** or a new stock forgets the earlier runs. Like [[disabled|disabling]], the mark goes on whole features, not on the operations inside them. In a plan, [[plan-operations#mark-one-pass-as-cut|one pass]] can be marked too.
