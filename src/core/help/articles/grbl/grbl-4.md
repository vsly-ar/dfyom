---
title: $4 Invert step enable pin
section: GRBL settings
aliases: $4
grbl: 4
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$4` flips the signal that switches the stepper drivers on. By default GRBL enables the drivers with a low signal and disables them with a high one.

| Unit   | GRBL default | Typical |
| ------ | ------------ | ------- |
| on/off | 0            | 0 (off) |

## When to change it

When the motors never hold (you can turn them by hand while the machine should be powered), or hold only while GRBL thinks they are off, the drivers expect the opposite signal: set `$4=1`. Many boards wire the drivers enabled all the time; then this setting does nothing.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
