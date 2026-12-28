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

Run replays the program's state up to the start line (units, spindle, feed) without moving, rises to the [[safe-height|safe height]], moves over the start point, starts the spindle and plunges back. **Start at** in the pre-flight picks an earlier line or an operation's start; Run moves a line inside a pass back to a [[resume-point|resume point]]. A stopped operation remembers its [[stop-line|stop line]], also when a resume is stopped again before it cuts.

Each start in the list names its pass, its operation and, in a Clones, the copy it is in: **Pocket 1 × 48 · Walls · copy 12/48 · line 1234**.

## A start in the middle of an operation

When nothing shows that the operation is cut up to the line (another program cut it, no run is remembered, or the line is past the stop), **Start at** says which lines are not known to be cut and how deep the tool goes. Start waits for **Everything before this start is cut**. Tick it only when you have seen that it is: otherwise the tool plunges into full stock. If it is not cut, start at the operation.

## Near where it stopped

After a stop, **Resume at** starts with **Near where it stopped**: a few seconds of cutting before the line the machine was on, where the bit has already cleared its way down. The machine waits at the tool first, so you can set Z zero, and then feeds down slowly from above the stock.

This is the way to correct a zero: stop, set it, resume. What was already cut keeps the old zero, so a small step can stay in the floor. For an exact floor, or after a large change, choose the operation in the list instead.

When X or Y zero moved since the run, the pre-flight says how far: **Work zero differs from the run**. What is left is then cut that far from what was cut before. If you moved it on purpose, start; if a quick cut or a jog moved it, set the zero back first. Z is not compared: you set it at every tool.

The start of the pass and the operations follow in the list. When no safe point lies inside the pass, and after a changed plan, the list has only those.

## Same piece or new

Run remembers what the last run cut, not in which blank, and it cannot see that you clamped another one. A start that counts on that record shows the **Piece**: after a stop, at a stop line, and for the next setup. **Same as the last run** is chosen at first; choose **New piece** when you clamped another blank.

- **Same as the last run**: the finished operations count as cut.
- **New piece**: nothing counts as cut. When the start needs an earlier operation, it names the one to start at. The run begins a new record.

The choice is for this start only.

## After the plan changed

A changed plan exports a new program, so the old line numbers mean nothing in it. **Resume run?** then finds the stop by its operation and pass, never by line, and starts at that pass's first line in the new program: **Starts at** names the pass, the copy and the line, **Mapped** says **By operation**. In a Clones the pass starts again at its first copy; copies already cut are cut again in the air unless you mark them [[already-cut|already cut]]. When the stopped operation is no longer in the plan, nothing maps: choose where to resume.

## An operation changed after it was cut

Make a finished pocket deeper, and the piece still has the old one. The list shows such an operation as **Changed** instead of Done, and a start after it says **Changed since it was cut**. Start waits: use **Start at** the operation, which cuts it again as it is now, or tick **Everything before this start is cut** when the piece is right as it is.

## Cut marks

Operations marked [[already-cut|already cut]] in Design are left out of the program. Every start names them and waits for **Already cut in this piece**: marks may be left from the last one, and a tool that counts on a missing pocket goes into full material. **Clear marks** puts them back in the program.

On a fresh run of a plan that was partly cut, cut marks offer to skip the operations that are already done. An operation stopped near its end shows [[completed-stopped|Completed (stopped)]] and is skipped only if you tick it.

A run to the end marks nothing by itself: the run section lists what it cut with **Mark cut**, for a one-off part. In a batch, leave them: the next blank needs every operation again. **Mark as cut after a run** in the project's settings marks by itself after every real run to the end, with Undo.
