---
title: $0 Step pulse time
section: GRBL settings
aliases: $0
grbl: 0
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$0` is how long each step pulse lasts, in microseconds (µs). For every step a motor should take, [[grbl|GRBL]] sends its stepper driver one short electrical pulse.

| Unit | GRBL default | Typical |
| ---- | ------------ | ------- |
| µs   | 10           | 3–20 µs |

## What it does

A driver only counts a pulse that is long enough for its input. Too short, and the driver misses steps: the axis ends up short of where GRBL thinks it is. Very long pulses limit how many steps per second GRBL can send, which caps the highest speed.

## When to change it

Almost never. Most hobby drivers work with the default. If an axis loses position only at high speed and the wiring is fine, check the driver's datasheet for its minimum pulse width and set `$0` a little above it. GRBL does not accept less than 3 µs.

## In DFYOM

DFYOM does not use this value. Its controller table shows it, and you can change it in Run.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
