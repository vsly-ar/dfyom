---
title: $26 Homing switch debounce delay
section: GRBL settings
aliases: $26
grbl: 26
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$26` is a short pause during [[homing]], in milliseconds, so a [[limit-switch|switch]] that chatters as it closes has settled before GRBL reads it again.

| Unit | GRBL default | Typical   |
| ---- | ------------ | --------- |
| ms   | 250          | 25–250 ms |

## When to change it

Mechanical switches bounce for a few milliseconds. The default is generous; lower it to make homing a little faster, raise it only if homing fails with a switch that bounces or with noisy wiring.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
