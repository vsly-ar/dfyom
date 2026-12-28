---
title: Spindle speed
section: Terms
aliases: RPM, rpm, S, spindle rpm
grbl: 30, 31
---

Spindle speed is how fast the tool turns, in revolutions per minute (rpm; the `S` word in gCode).

## Max spindle speed

The fastest the spindle turns. Feeds and speeds stay below it. With a spindle set **By gCode**, [[grbl|GRBL]] silently clips a higher `S` to [[grbl-30|$30]], so plans flag one.

| Spindle                 | Max               |
| ----------------------- | ----------------- |
| 300–500 W DC (3020)     | ≈ 12,000 rpm      |
| 1.5–2.2 kW [[vfd\|VFD]] | 24,000 rpm        |
| Trim router             | 27,000–30,000 rpm |

## Min spindle speed

The slowest speed the spindle runs reliably. DFYOM never suggests or writes a lower `S`, and flags speeds and presets below it; GRBL's matching setting is [[grbl-31|$31]].

**Fill it in for a trim router.** A trim router cannot turn slowly: most stop at about 10,000 rpm, some at 16,000 rpm. The calculator knows this only from the field. Left empty, there is no lower limit: a large cutter or a hard metal can get 5000 rpm, a speed the router's dial does not have, without a warning. With the field filled the speed stays at the minimum, and DFYOM warns where that is too fast for the cutter. Importing GRBL settings with `$31=0` leaves the field empty.

| Spindle     | Min                 |
| ----------- | ------------------- |
| DC spindle  | ≈ 2000–3000 rpm     |
| VFD spindle | 6000–8000 rpm       |
| Trim router | ≈ 10,000–16,000 rpm |

Check your spindle's or router's manual; a trim router's dial marks the range.
