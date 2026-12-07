---
title: Emergency stop
section: Terms
aliases: e-stop, estop, emergency stop button, kill switch
---

An emergency stop is a hardware switch that cuts power to the spindle and the motor drives without any software in the way.

It is a large red mushroom button within reach of the operator, which latches when pressed. Software can hang, a USB cable can drop and a controller can keep running its buffer; a switch in the power line stops the machine regardless.

## In DFYOM

DFYOM's **Stop** is not an emergency stop: it is a [[feed-hold|feed hold]] followed by a reset, sent over USB, so it needs a working computer, cable and controller. DFYOM assumes your machine has a real emergency stop within reach, and its warnings say to use it: when the connection is lost while the machine may still be moving, before [[homing]], and before a [[work-area-calibration|work area calibration]].

Many boards wire the emergency stop to GRBL's reset input as well: it then shows as **Reset** in the [[input-pins|Inputs]] line.

## Pitfall

A button that only signals the controller's reset pin stops motion, but may leave the spindle and drives powered. Make sure yours breaks the power, at least to the spindle.
