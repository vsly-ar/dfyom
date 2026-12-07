---
title: Probe settings
section: Library
aliases: probe kind, probing settings
---

The probe settings of a Library machine tell Run what touches off and how fast. Run offers the probing steps that fit them.

## Probe kind

- **Z touch plate**: a flat [[touch-plate|plate]] on the stock top; finds Z only.
- **[[xyz-corner-plate|XYZ corner plate]]**: a plate that hooks over a stock corner; finds X, Y and Z.
- **The bit on the stock**: no plate; you lower the bit until it just touches (the paper method).
- **3D probe**: a stylus probe in the collet or beside the spindle; finds edges and surfaces.

Most hobby kits come with a Z touch plate.

## Plate wall X and Y

For a corner plate: how far the wall the bit touches sits out from the stock edge the plate hooks on, usually the wall's thickness. Run adds it when it finds X and Y. It is in the plate's manual, often 5–15 mm; or measure it with a caliper.

## Ball diameter

For a 3D probe: the diameter of the stylus ball, often 2 mm (1–4 mm). Edge results are corrected by its radius.

## Seek feed

The speed of the first, searching move toward the plate or the stock: fast enough not to wait, slow enough to stop before pressing hard. 100–200 mm/min is usual; unset, 100 mm/min.

## Slow feed

The speed of the second, measuring touch. Slower gives a more repeatable zero: 10–25 mm/min; unset, 20 mm/min.

## Back-off

How far the bit backs off after a touch, before the slow touch and between moves: 1–3 mm; unset, 2 mm.

## 3D probe on the Z carriage

On when a 3D probe hangs beside the spindle and shares the probe input. Its tip may sit lower than the bit, so Run asks you to lift or remove it before probing with the plate or the [[tool-setter|tool setter]].

GRBL probes with `G38.2`; an input that reads the wrong way round is fixed with [[grbl-6|$6]].
