---
title: Spindle control
section: Terms
aliases: manual dial, spindle by gCode
---

Spindle control says who sets the spindle speed.

## Manual dial

You set the speed on the router itself; DFYOM tells you the dial setting at each tool. Usual for trim routers (Shapeoko-class machines), which the controller can only switch on and off, if at all.

## By gCode

The controller sets the speed from the program (`M3 S…`), through its [[pwm|PWM]] output or a [[vfd|VFD]]. Usual for DC and VFD spindles (3020-class machines). The max and min [[spindle-speed|spindle speeds]] then mirror GRBL's [[grbl-30|$30]] and [[grbl-31|$31]].
