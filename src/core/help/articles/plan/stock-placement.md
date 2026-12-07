---
title: Stock placement
section: Plan
aliases: placement, on the machine, stand-off
---

Stock placement says where the stock sits on the machine's table, so the plan can check what the machine reaches.

## On the machine

**Stock left edge** and **Stock front edge** are measured from the left and front ends of the machine's [[travel]] to the stock's front-left corner of the up face, in distances you can measure with a rule. Leave a field blank when the stock can go anywhere on that axis. A negative value means the stock overhangs the end of the travel.

## Reach on the stock

The part of the stock the machine can reach at that placement, per placed axis, less the marked [[work-area|work area]] sides. The plan checks the cut, the work zero and the alignment marks against it and offers to move the stock when the cut runs past it.

## Take from Run

When connected, with the setup's X/Y zero set in Run, **Take from Run** reads the placement from where the zero was set. Run also compares the stock's position with the planned placement.

## Pick from bed holes

With a [[bed-holes|bed hole pattern]] on the machine, pick the hole the stock is set against: as a **Stock hole** (a bolt through the stock), against an **Edge**, or against a **Corner**. The placement is the hole's position plus the stand-off.

## Stand-off

The distance from the hole's centre to the stock edge set against it.

Typical: the bolt head's radius with its washer.

On a tiled setup, the later tiles take their placement from tile 1: see [[tiling]].
