---
title: Tool setter
section: Terms
aliases: tool length sensor, tool sensor
---

A tool setter is a fixed switch or plate on the table. After a [[tool-change|tool change]], Run touches the new bit on it to find the tool length difference, so Z zero stays right without touching the stock again.

## In DFYOM

**Setter X and Y** are its centre in [[machine-coordinates|machine coordinates]]. In Run, **Use current position** fills both from where the spindle is (homed, idle). Your [[touch-plate|touch plate]] laid off the stock works as a tool setter too.

## Placing it

A corner of the table outside the stock, where no toolpath goes. Fix it there (a shallow pocket, tape): it must not move during a setup, or every later tool is zeroed wrong. Calibrate the Z work area first, so a missed probe cannot run into the bottom of Z.
