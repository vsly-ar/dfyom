---
title: $5 Invert limit pins
section: GRBL settings
aliases: $5
grbl: 5
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$5` flips all [[limit-switch|limit switch]] inputs. GRBL holds each input high and reads it as **pressed when it goes low**, which suits normally-open switches wired to ground.

| Unit   | GRBL default | Typical                                     |
| ------ | ------------ | ------------------------------------------- |
| on/off | 0            | 0 for normally-open · 1 for normally-closed |

## Normally open or normally closed

- **Normally open** (NO): the switch closes when pressed. Use `$5=0`.
- **Normally closed** (NC): the switch opens when pressed. Use `$5=1`. NC switches are safer: a broken wire looks like a pressed switch, so the machine stops instead of running on.

## How to check

With the machine idle, press each switch by hand and watch the controller's status (the `Pn:` field lists the inputs it sees as active). If a switch reads active while untouched and inactive while pressed, flip `$5`. A wrong value stops [[homing]] at once, or worse, lets it drive into the frame.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
