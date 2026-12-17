---
title: Fits and cut size
section: Plan
aliases: size adjustment, measured size, wall size, bearing seat, press fit, bore lap, helical bore
---

A wall drawn with limits is cut at the middle of its limits, and a size adjustment corrects it after you measure a test cut. The design keeps the size you drew; only the toolpath moves.

## Cut size

The size the walls are cut at: the middle of the limits written in the field, plus the size adjustment. A bearing seat drawn as `22 +0.02/+0.01` is cut at 22.015. A size with a symmetric [[tolerance]] such as `22 ±0.1`, or with none, is cut at its value; the part's general tolerance never moves a wall.

Sizes across walls move: a circle's diameter, a rectangle's length and width (each by itself), and the sizes of a shape's items. Positions, corner radii and depths do not. A depth whose value lies outside its own limits gets a finding: depths are cut at the written value.

The walls pass shows the cut size under **Size adjustment**, with the limits beside it.

## Size adjustment

One signed length on the operation's walls pass: **wanted minus measured**, for holes and outer contours alike. Measured 21.96, wanted 22.015: enter `+0.055`. Each wall moves by half of it. At most ± 0.5 mm; empty is 0.

A roughing pass follows the adjusted wall, so the [[finishing-allowance|finishing allowance]] stays what it says. Edge breaks follow the drawn edge: above 0.1 mm of adjustment a note says their width changes. A drilled hole's size is the drill's: bore it with an end mill to adjust it. Copies of a feature share one plan operation, so they share its adjustment.

Typical: 0 · ± 0.01–0.1 mm on a hobby router.

## Bores

A hole bored by an end mill (helical boring) is cut to its limits like a pocket. When its diameter has a written tolerance it gets a walls pass by itself: the helix leaves the [[finishing-allowance|finishing allowance]], then a lap runs down the whole wall at the cut size, each turn at most the finishing stepdown and no steeper than the bore's helix angle, and one circle at the bottom. Entering a size adjustment adds the walls pass to any bore; **Add pass** brings back one you removed. An end mill too big to leave the allowance plunges at the centre and the lap cuts what is left: a note says how much.

## Measured

**Measured…** beside the cut size asks for the measured and the wanted size and adds their difference to the adjustment already there. The new cut size may lie outside the limits: that is the correction, not an error.

Measure before you unclamp the part: a part clamped again is off by more than a fit. Cutting the first part 0.1 mm small leaves room to correct.
