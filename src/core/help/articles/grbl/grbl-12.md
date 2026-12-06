---
title: $12 Arc tolerance
section: GRBL settings
aliases: $12
grbl: 12
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$12` is how far the short straight pieces [[grbl|GRBL]] cuts an [[g2-g3|arc]] with may stray from the true arc.

| Unit | GRBL default | Typical                  |
| ---- | ------------ | ------------------------ |
| mm   | 0.002        | 0.002 mm, rarely changed |

## What it does

GRBL turns every `G2`/`G3` arc into many tiny straight moves. A smaller tolerance means more and shorter pieces: a truer arc, but at high feeds GRBL may not keep up and slows down. A larger one gives fewer, longer pieces and a slightly faceted arc.

## When to change it

The default is far finer than wood, plastics or aluminium can show. Leave it, unless a program full of small arcs runs slower than it should; then 0.005–0.01 mm is still invisible.

## In DFYOM

The library machine's [[arc-tolerance|Arc tolerance]] mirrors it.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
