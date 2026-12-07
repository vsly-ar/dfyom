---
title: Overrides
section: Terms
aliases: feed override, spindle override, rapid override, override
---

Overrides scale the running program's [[feed-rate|feed]], [[spindle-speed|spindle speed]] and [[g0|rapids]] without changing the program. GRBL applies them at once.

## Feed

10–200 %, in steps of 10 %. Lower it when the cut sounds harsh or the machine chatters; raise it when the chips are dust and the cut is easy. The machine's [[max-rate|max rate]] caps it.

## Spindle

10–200 %. The spindle's max speed caps it, and its minimum usable speed sets the floor. Not offered when the speed is set by hand on the router, or in laser mode ([[grbl-32|$32]]).

## Rapids

25, 50 or 100 % of the [[g0|G0]] rate. Slow rapids help on the first run of a new program.

## How long they last

Until you reset them or the program ends. A speed you found with an override belongs back in the plan, so the next run starts there.
