---
title: $31 Minimum spindle speed
section: GRBL settings
aliases: $31
grbl: 31
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$31` is the spindle speed, in rpm, at which [[grbl|GRBL]] gives its lowest [[pwm|PWM]] output. An `S` below it (but above 0) runs at this lowest output; `S0` switches the spindle off.

| Unit | GRBL default | Typical                     |
| ---- | ------------ | --------------------------- |
| rpm  | 0            | 0 rpm · 6000–8000 rpm (VFD) |

## Choosing it

With a DC spindle on a simple PWM board, 0 is usual. With a [[vfd|VFD]], set it to the speed the VFD runs at its lowest input, so that `S` and the real speed match across the range.

## In DFYOM

For a spindle set **By gCode**, the library machine's [[spindle-speed#min-spindle-speed|Min spindle speed]] mirrors it, or **PWM min** when your speed controller uses another range. DFYOM never writes an `S` below the min spindle speed.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
