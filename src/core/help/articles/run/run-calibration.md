---
title: Calibration tools
section: Run
aliases: calibration, check alignment, trace outline, map surface, repeatability, calibration cuts, alignment check, outline trace
---

The Calibration tab measures the machine and the stock before you trust a cut.

## Check alignment

Probes or touches points on the stock and compares them with the plan, so a stock that sits crooked shows before cutting. Lining up a flipped stock between setups uses [[alignment-point|alignment points]] instead.

## Trace job outline

Moves the bit above the job's outline (where its cuts reach) at a safe height, spindle off, so you see that the cut stays on the stock and clear of the clamps. Scratch outline's Trace first follows the stock or part line it is about to scratch instead.

## Map surface

Probes a grid of points on the stock top (or the bed) and shows how flat it is as a heat map: a [[surface-map|surface map]], or a [[bed-map|bed map]] of the bed. A warped stock or a spoilboard that needs surfacing shows here.

## Homing repeatability

Homes several times and measures how far machine zero moves each time ([[homing-repeatability|homing repeatability]]); a few hundredths of a millimetre is normal. More points to loose switches or lost steps.

## Calibration cuts

Cuts a small test pattern ([[calibration-cut|calibration cut]]) and asks you to measure it, to check the [[steps-per-mm|steps per mm]] and the tool diameter.

## Work area

The [[work-area|work area]] calibration finds how far Z can really go down with the bit in.
