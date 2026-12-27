---
title: Jog
section: Terms
aliases: jogging, jog step, jog feed, $J
---

Jogging moves the machine by hand, one axis at a time, outside a program. GRBL runs jogs as `$J=` moves, which it can cancel at once and which never leave the [[soft-limits|soft limits]].

## Click or hold

A click jogs one **step**; holding the button jogs until you release it, at the **jog feed**. Typical steps: 10–50 mm to cross the table, 1 mm to approach the stock, 0.1 mm for the last touch. Typical jog feed: 1000–3000 mm/min; Z jogs no faster than its [[max-rate|max rate]]. While the spindle turns, the slower [[cutting-jog-feed|cutting jog feed]] applies.

A held jog also stops when the window loses the focus, closes or stops responding.

## Keys

The jog keys (Settings) move the machine from the keyboard: W A S D with Space (up) and Q (down), the arrow keys, or gSender's keys. A key held for 3 s stops by itself; release it and press again to go on. No key jogs while Shift is held. Each pad button's tooltip shows its key.

## Workholding guard

While the setup has workholding, jogs stop short of clamps and bolts. **Jog past once** lets the next jog or Go to through without the check.

## Go to

`G` or a value in the [[dro|Position]] table opens [[go-to|Go to]]: a move to typed coordinates in work (G54) or machine (G53) coordinates.
