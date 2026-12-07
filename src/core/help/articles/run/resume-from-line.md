---
title: Resume from a line
section: Run
aliases: resume, recovery, start at line, start from line, restart job
---

After a stop, a crash, a broken bit or a lost connection, Run can continue the program from where it left off instead of starting over.

## Where it stopped

DFYOM knows which lines the controller acknowledged and which it was executing (the [[executing-line|executing line]]), and keeps them in its [[run-journal|run journal]]. The recovery panel shows that line and how sure it is; lines sent but not yet acknowledged may have run too.

## Before resuming

- [[homing|Home]] if the position was lost.
- Check the [[work-zero|work zero]]: if you ticked that the stock has not moved, Run compares it with the run's; otherwise jog to the stock corner and set X and Y zero again.
- Z zero is set again at the resume's tool wait, if the bit was changed or slipped.
- **Go to the last position** shows that the bit hangs over the cut it was making.

## How it resumes

Run replays the program's state up to the start line (units, spindle, feed) without moving, rises to the [[safe-height|safe height]], moves over the start point, starts the spindle and plunges back. **Start at** in the pre-flight picks an earlier line or an operation's start; Run moves a line inside a pass back to a [[resume-point|resume point]]. A stopped operation remembers its [[stop-line|stop line]].

## Cut marks

On a fresh run of a plan that was partly cut, cut marks offer to skip the operations that are already done. An operation stopped near its end shows [[completed-stopped|Completed (stopped)]] and is skipped only if you tick it.
