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

A toolpath whose inputs changed is drawn as last generated and marked outdated until it is generated again. An operation with no toolpath yet shows **No toolpath** with **Generate toolpaths** under it, or, when an error keeps Generate from cutting it (no library tool fits, say), that error: fix it from the operation's findings. See [[plan-mode#toolpaths]].

## Engagement overlay

For an [[pass-strategy#clearing-strategy|adaptive]] pass, the **Engagement** button in the drawing's toolbar colours each cutting move by the engagement angle measured along it when the toolpath was made, against the pass's limit (the angle of its optimal load; the legend gives it):

- **Light**: up to half the limit, such as the end of a pass running out into cleared ground. The feed is raised there so the chip stays the same.
- **Under** and **At limit**: the steady cut the pass is built for.
- **Over**: more than a degree over the limit, mostly in tight corners of the loop round the walls. The feed is lowered there.

Each band's share of the cut length is beside it. Offset clearing has no measured engagement, so the button shows only for adaptive passes.

## Explain overlay

The **Explain** button in the drawing's toolbar marks how the shown pass runs:

- where each kind of entry first goes into the material, named (**Helix**, **Ramp**, **Plunge**, **Lead-in**, **Lead-out**); the legend counts them;
- arrows along the cuts for the feed direction;
- ticks at every stepover across the rows at the deepest level, each gap's value where there is room.

With **Show why** on in the [[app-settings#show-why|settings]] the drawing opens with it on. The engagement angle of an adaptive pass is the [[plan-drawing#engagement-overlay|Engagement overlay]].
