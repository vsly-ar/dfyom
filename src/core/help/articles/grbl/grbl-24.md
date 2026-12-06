---
title: $24 Homing locate feed rate
section: GRBL settings
aliases: $24
grbl: 24
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$24` is the speed of [[homing]]'s second, slow approach to each switch, in mm/min. That touch sets machine zero, so a slow, steady speed makes it repeatable.

| Unit   | GRBL default | Typical       |
| ------ | ------------ | ------------- |
| mm/min | 25           | 25–100 mm/min |

## How homing uses it

An axis first searches fast ([[grbl-25|$25]]) until its switch triggers, backs off, then comes back at this speed and stops on the switch. Faster saves a second or two but makes machine zero vary more between homings.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
