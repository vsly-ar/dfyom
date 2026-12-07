---
title: Drawing view
section: Plan
aliases: plan drawing, section strip, toolpath drawing
---

The drawing view shows the selected operation's toolpaths as a dimensioned plan view, with a section strip below it.

## What it shows

The plan view looks down on the setup; the section strip shows the cut from the side, drawn from the toolpaths. Dimensions are measured on the toolpath, so they show what the program will cut. In a [[shared-passes|shared pass]] the other operations it cuts are drawn dimmed.

## Editing in the drawing

Drag a dimension to move it; double-click it to edit the value; right-click it for **Reset position**. **F** fits the drawing to the view.

## Z scale

Depths are often small beside the part's size, so the section strip can stretch Z, up to 4 × the plan's scale. Its label says how much (for example "Z 2.1:1"); read depths from the dimensions, not by eye.

## Outdated toolpaths

A toolpath whose inputs changed is drawn as last generated and marked outdated until it is generated again. An operation with no toolpath yet shows **No toolpath**. See [[plan-mode#toolpaths]].
