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
