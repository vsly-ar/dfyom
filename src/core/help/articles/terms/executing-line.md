---
title: Executing line
section: Terms
aliases: current line, running line
---

The executing line is the gCode line whose motion the machine is carrying out right now.

It lags behind the last line the controller acknowledged: GRBL accepts lines into its planner buffer ahead of the motion, so "ok" for line 500 may come while the tool is still on line 480. A sender works out the executing line from the buffer and the position.

## In DFYOM

Run's gCode panel highlights the executing line, and the header names its role and operation ("Ramping into pocket1"). **Follow** keeps it in view; scrolling the list turns that off. Operation status follows it, and when a run stops, the executing line at standstill becomes the [[stop-line|stop line]] that a later [[resume-from-line|resume]] starts from.
