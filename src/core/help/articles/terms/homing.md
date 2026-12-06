---
title: Homing
section: Terms
aliases: home, homing cycle, $H
grbl: 22
sources:
  - Set up the Homing Cycle (gnea/grbl wiki), paraphrased | gnea/grbl contributors | no licence stated; our own words | https://github.com/gnea/grbl/wiki/Set-up-the-Homing-Cycle
---

Homing drives each axis to its [[limit-switch|limit switch]] so the controller knows exactly where the machine is. Z goes up first, then X and Y go to the [[homing-corner|homing corner]].

After touching a switch, the axis backs off by the [[pull-off]] distance; that point becomes machine zero ([[machine-coordinates|machine coordinates]]). Without homing, [[soft-limits|soft limits]] cannot work and positions are only as good as where the machine was switched on.

## When to home

Home after switching the machine on, after an alarm, and whenever the position may have been lost (a stall, a crash, an emergency stop).

## Settings

Homing is enabled by [[grbl-22|$22]]; its speeds are [[grbl-24|$24]] and [[grbl-25|$25]], its direction [[grbl-23|$23]].

## In Run

- **Home** runs GRBL's homing cycle (`$H`); on a real machine it asks first, unless you chose "Don't ask again" for that machine. Runs need it.
- **Home one axis** homes only X, Y or Z (`$HX`, `$HY`, `$HZ`) where the controller supports it; the machine counts as homed once each axis is.
- **Unlock** clears the [[alarm]] lock without homing ([[unlock-and-reset]]); **Reset and unlock** after a hard or soft limit.
- **Home anyway** homes although a limit switch is pressed and DFYOM cannot tell which end it is at. If it is the far end, homing pulls off into it: use it only when you know it is the homing switch.
- A work zero kept by the controller becomes valid after homing ([[work-coordinates|G54]]).
