---
title: Homing corner
section: Terms
aliases: home corner, homing direction
grbl: 23
---

The homing corner is where X and Y go when the machine [[homing|homes]]: the corner with the limit switches. Z always homes up.

It must match your controller's [[grbl-23|$23]] setting, otherwise DFYOM's 3D view and travel checks are mirrored. Most GRBL machines home to the back right, GRBL's default.
