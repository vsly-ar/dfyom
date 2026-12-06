---
title: Spindle speed
section: Terms
aliases: RPM, rpm, S, spindle rpm
grbl: 30, 31
---

Spindle speed is how fast the tool turns, in revolutions per minute (rpm; the `S` word in gCode).

The max and min spindle speeds of the machine bound what Plan uses: [[grbl|GRBL]] clips a higher `S` to [[grbl-30|$30]], and DFYOM never writes one below the min. Typical maxima: 12,000 rpm for a 500 W DC spindle, 24,000 rpm for a [[vfd|VFD]] spindle, 30,000 rpm for a trim router.
