---
title: Compare with reference
section: Plan
aliases: over-cut, under-cut, plan deviation
---

Compare with reference simulates every toolpath of the plan and measures the cut stock against the part's [[reference-model|reference model]].

## Comparing with the reference

With nothing selected in Plan, the inspector shows **Compare with reference** after the checks. **Compare** runs the comparison, which may take some seconds and generates any missing toolpaths. A result stays on screen; after an edit it is marked outdated until you compare again.

## Threshold

Places that differ from the reference by more than the threshold count as deviating; smaller differences are ignored.

Typical: 0.1 mm.

## Regions and causes

Deviating places are grouped into regions, largest first. **Over-cut** means the cut went past the reference; **Under-cut** means material is left. Each region names the operation that covers it and, when DFYOM knows one, a cause:

- **Tool radius**: an inside corner the tool is too round for.
- **Workholding**: inside a clamp's keep-out zone.
- **Hole mouth**: a countersink or counterbore the design does not have.
- **Drill point**: the drill's tip.
- **Tab** or **Alignment aid**: material the [[tabs]] keep, or a mark cut into the waste. They are as planned: listed last, and neither counted nor in the statistics.
- **No known cause**: check it.

Choosing a region selects its operation.

The reference has the drawn size. A region of an operation whose walls are cut with a [[fits|size adjustment]] names it beside the value ("adjusted +0.1 mm"): that wall is off the reference on purpose, not a gouge.

## Statistics

The closed Statistics group lists, over the compared area: the mean, 95 % and 99 % of the deviations, the maximum, the worst over-cut and under-cut, the area over the threshold, and the area of the band along vertical walls that is not compared, where a grid cannot measure well. With several faces, one line per face follows. See [[geometric-deviation]].
