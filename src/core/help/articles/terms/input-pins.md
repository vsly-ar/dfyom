---
title: Input pins (Pn:)
section: Terms
aliases: Pn, Pn:, controller inputs, pin state, inputs line
---

Input pins are the controller's switch inputs; GRBL lists the active ones in each status report after `Pn:`.

## The letters

- **X, Y, Z**: the axis's [[limit-switch|limit switch]]; on most boards both ends of an axis share one pin.
- **P**: the [[probe]] or [[touch-plate|touch plate]] circuit.
- **D**: the [[safety-door|safety door]].
- **H**: the [[feed-hold|feed hold]] button.
- **R**: reset, often wired to the [[emergency-stop|emergency stop]].
- **S**: the cycle start button.

A letter shows only while its input is active: `Pn:PZ` means the probe is touching and the Z switch is pressed.

## In DFYOM

The **Inputs** line under Run's [[dro|Position]] table shows X, Y, Z, Probe, Door, Hold, Reset and Start while connected, each lit while active; hover one for its full name. It is a wiring check without a wizard: press each switch by hand and watch its input light.

An input lit while nothing touches it points to a wiring fault or an inverted input ([[grbl-5|$5]] for the limit switches, [[grbl-6|$6]] for the probe). A sticky limit switch shows here before it raises an [[alarm]].
