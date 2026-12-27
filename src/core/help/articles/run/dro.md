---
title: Position (DRO)
section: Run
aliases: DRO, digital readout, position table, inputs
---

The Position table is the digital readout: where the spindle is, in [[work-coordinates|work coordinates]] (G54) and [[machine-coordinates|machine coordinates]] (G53), with the current feed and spindle speed.

## Values

Each value is a button that opens [[go-to|Go to]] on that axis. Before [[homing]], positions count from where the controller was switched on; they show muted. While the position is unknown (after an alarm or a lost connection) they show a dash.

## The last digit

After a move to 10 the table can show 9.999 or 10.001. A motor stops only on whole steps: at 800 [[steps-per-mm|steps per mm]] one step is 0.00125 mm, so the axis stops up to 0.0006 mm beside the value. GRBL then rounds the machine position and the work zero to 0.001 mm each, and the work position is their difference. DFYOM shows what the controller reports and does not round it to the value you meant. The difference never adds up over moves; a larger one is a real distance.

## Zero buttons

**=0** and **→0** set and go to each axis's work zero; see [[work-zero|Setting the work zero]].

## Inputs

The inputs line shows GRBL's live [[input-pins|input pins]] (`Pn:`): the X, Y and Z [[limit-switch|limit switches]], the [[probe]], the [[safety-door|door]], and the feed hold, cycle start and reset buttons. A pin that stays active while nothing touches it points to wiring or an inverted input ([[grbl-5|$5]], [[grbl-6|$6]]).

## Workholding and clearance

Under the table, the setup's workholding and the clearance between the bit and the nearest clamp show while a plan is chosen.

## Position options

The table's menu has **The machine lost power…**: if the machine's power went while the controller stayed on USB, the position shown is wrong, so DFYOM marks it lost and asks for homing.
