---
title: Work area calibration
section: Terms
aliases: calibrate work area, work area seek
---

Work area calibration finds where each axis really ends, by moving it from end to end onto its stop switches.

## In DFYOM

Run's Work area dialog moves the ticked axes (X and Y by default, Z only if it has a bottom switch) one at a time at a slow feed onto the switch at each end and back. The far switch becomes the end of the [[work-area|work area]], and the result is saved to the [[library-machine|Library machine]]. It needs a connected, [[homing|homed]], idle machine with homing switches.

Touching a switch with [[hard-limits|hard limits]] on would raise an [[alarm]], so DFYOM turns hard and [[soft-limits|soft limits]] off (`$20=0`, `$21=0`) for the calibration, watches the switches in the [[input-pins|inputs]] itself, and writes the original values back afterwards, also after a Stop or an error. The dialog says whether they are back.

Keep clear and keep a hand on the [[emergency-stop|emergency stop]]. A machine without a switch at the far end marks that end by hand instead.
