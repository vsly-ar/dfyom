---
title: Feed hold
section: Terms
aliases: hold, pause, cycle start
---

Feed hold pauses the program with a controlled deceleration, so no steps are lost and the position stays right. The spindle keeps turning. Cycle start (Resume) continues from the same point.

## In DFYOM

**Feed hold** sits in the toolbar's machine group, and `Esc` triggers it while a program runs, from anywhere in the window. Both work with a dialog open: the dialog stays open under the button, `Esc` closes it as well. **Resume** continues; it is never on a single key, so a stray key press cannot start motion.

## Spindle off while held

While a run is held and the machine stands still, **Spindle off** next to Resume stops the spindle (GRBL's spindle stop, `0x9E`); the spindle readout says **Off · held**. Press it again to start the spindle while still held. **Resume** starts a stopped spindle first and waits about 3 s for it to reach speed, then the cut goes on. It is not offered while the machine is still slowing down, at a tool change or program pause, with the safety door open, or in laser mode. [[app-settings|Stop spindle on feed hold]] in the settings does it on every hold.

The machine's own cycle-start button resumes at once: GRBL turns the spindle on without waiting for it to reach speed. Use Resume in DFYOM after stopping the spindle.

Stop is feed hold followed by a reset: it ends the run but keeps the position, so you can [[resume-from-line|resume from a line]] later.

GRBL's own characters: `!` holds, `~` resumes.
