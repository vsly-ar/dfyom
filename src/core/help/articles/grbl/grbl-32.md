---
title: $32 Laser-mode enable
section: GRBL settings
aliases: $32, laser mode
grbl: 32
sources:
  - Grbl v1.1 Configuration, doc/markdown/settings.md (facts checked against it; our own words) | © 2011–2016 Sungeun K. Jeon for Gnea Research LLC; © 2009–2011 Simen Svale Skogsrud | GPL-3.0-or-later | https://github.com/gnea/grbl/blob/master/doc/markdown/settings.md
---

`$32` switches [[grbl|GRBL]] to laser mode: the spindle output drives a laser. The output is on only in cutting moves and off in rapids, and the machine keeps moving through `S` changes on a cutting move instead of pausing for the spindle to change speed. With `M4` the output follows the actual speed, so it fades to nothing at a standstill; with `M3` it stays constant, also at a standstill.

| Unit   | GRBL default | Typical             |
| ------ | ------------ | ------------------- |
| on/off | 0            | 0 (off) on a router |

## On a router

Keep it off. In laser mode a spindle loses its output at every rapid move and gets no time to spin up again, so the cutter enters the material slowing or stopped.

## In DFYOM

DFYOM turns laser mode on only for the laser part of a run and off after it ([[laser-head|Laser head]]). Every run starts with the spindle, so while the controller is in laser mode DFYOM refuses runs, calibration cuts and quick cuts, also in a simulation, and the Spindle panel and the spindle speed overrides are off.

When the connection finds it on, **Laser mode on ($32=1)** shows with two choices. **Switch to spindle mode** writes the machine's spindle values and turns it off, after you confirm. **Keep** leaves it on: you can jog, and DFYOM confirms the output off before every move.

[[grbl-30|$30]] and [[grbl-31|$31]] belong to the laser while `$32` is 1, so DFYOM does not compare them with the spindle's speeds or import them.

## Reading and changing it

Your controller's value is in its [[settings-dump|$$]] list, and Run › Machine settings shows it beside the library machine's. Change it there ([[grbl-settings-write|Writing GRBL settings]]); all settings: [[grbl-settings|GRBL settings]].
