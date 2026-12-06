---
title: $6 Invert probe pin
section: GRBL settings
aliases: $6
grbl: 6
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$6` flips the [[probe]] input. By default GRBL reads the probe as **touching when the input goes low**: a [[touch-plate|touch plate]] on the probe input and a clip on the grounded bit close the circuit on contact.

| Unit   | GRBL default | Typical                               |
| ------ | ------------ | ------------------------------------- |
| on/off | 0            | 0 for a touch plate · 1 for NC probes |

## When to change it

Some 3D probes and [[tool-setter|tool setters]] are normally closed: they open their contact when touched. Those need `$6=1`.

## How to check

Before probing, touch the plate to the bit (or press the probe) by hand and watch the status: the probe input (`P` in `Pn:`) must show only while touching. If it shows the other way round, flip `$6`. A wrong value makes the probe stop at once or never stop, so check it before every first use.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
