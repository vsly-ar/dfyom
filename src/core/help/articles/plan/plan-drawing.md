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

## Engagement overlay

For an [[pass-strategy#clearing-strategy|adaptive]] pass, the **Engagement** button in the drawing's toolbar colours each cutting move by the engagement angle measured along it when the toolpath was made, against the pass's limit (the angle of its optimal load; the legend gives it):

- **Light**: up to half the limit, such as the end of a pass running out into cleared ground. The feed is raised there so the chip stays the same.
- **Under** and **At limit**: the steady cut the pass is built for.
- **Over**: more than a degree over the limit, mostly in tight corners of the loop round the walls. The feed is lowered there.

Each band's share of the cut length is beside it. Offset clearing has no measured engagement, so the button shows only for adaptive passes.
