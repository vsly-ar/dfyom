---
title: $30 Maximum spindle speed
section: GRBL settings
aliases: $30
grbl: 30
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$30` is the spindle speed, in rpm, at which [[grbl|GRBL]] gives full [[pwm|PWM]] output. An `S` word at or above it runs the spindle at full speed.

| Unit | GRBL default | Typical                                  |
| ---- | ------------ | ---------------------------------------- |
| rpm  | 1000         | 12,000 rpm (500 W DC) · 24,000 rpm (VFD) |

## Choosing it

Set it to the spindle's real top speed, so that `S10000` means 10,000 rpm. With a [[vfd|VFD]] driven from the PWM output, it must match the speed the VFD runs at full input. A higher `S` in a program is silently clipped to `$30`.

## In DFYOM

For a spindle set **By gCode**, the library machine's [[spindle-speed#max-spindle-speed|Max spindle speed]] mirrors it, or **PWM max** when your speed controller uses another range ([[pwm#controller-range|Controller range]]). A manual router ignores it.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
