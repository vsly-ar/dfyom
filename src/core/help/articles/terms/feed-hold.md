---
title: Feed hold
section: Terms
aliases: hold, pause, cycle start
---

Feed hold pauses the program with a controlled deceleration, so no steps are lost and the position stays right. The spindle keeps turning. Cycle start (Resume) continues from the same point.

## In DFYOM

**Feed hold** sits in the toolbar's machine group, and `Esc` triggers it while a program runs, from anywhere in the window. **Resume** continues; it is never on a single key, so a stray key press cannot start motion.

Stop is feed hold followed by a reset: it ends the run but keeps the position, so you can [[resume-from-line|resume from a line]] later.

GRBL's own characters: `!` holds, `~` resumes.
