---
title: Laser passes
section: Plan
aliases: laser line, laser fill, laser engraving, laser marking, hatch, laser file
---

A laser pass draws a line or fills an area with the machine's [[laser-head]]. It removes no material, needs no tool and always comes after everything the spindle cuts in its setup.

**Add pass** offers them in the group **Laser** when the plan's machine has a laser head.

A Design [[mark]] is always drawn by the laser: its pass is a laser line or a laser fill, by its **Fill**, and cannot be removed.

## Laser line

For a line or an outline. The laser draws it on the surface **instead** of the cut: adding the pass switches the cutting pass off, and switching the cutting pass on again switches the laser off. When another operation starts from that cut, the cut cannot be left out, and a finding says so.

## Laser fill

For a pocket or a facing: parallel lines over the area.

- **On the floor:** with Clearing on, the pocket is cut and its floor is filled.
- **On the surface:** with Clearing off, nothing is cut and the area is filled where it lies. A pocket that goes through has no floor, so only this is possible.

The values of the lines:

- **Line interval**: distance between the lines. As wide as the burnt line fills the area; wider leaves stripes.
- **Angle**: direction of the lines, from X.
- **Overscan**: the head runs on past both ends of each line with the beam off, so every line burns at full speed. It needs that much room in the machine's travel.
- **Both ways**: every second line runs back. Off is slower.
- **Outline**: also burns the edge of the area, after the lines.

Typical: overscan 1 mm.

## Power and speed

Choose a **Laser preset** of the machine, or enter **Power** and **Speed**. DFYOM suggests neither for a material: find them with the test grid in Run, on scrap of the same material. A value entered in the pass wins over the preset's. **Passes** repeats the drawing; **Focus step** lowers the focus before each repeat.

## Focus and tool

The focus height counts from the tip of the setup's last tool, so the laser's **Offset** and **Focus below nose** must be entered, and that tool must be set to exactly the plan's [[stickout]]. The tool stays in the collet. When it would reach the stock or a clamp beside the beam, **Take tool out first** stops the program so you can take it out. Do not zero again after that.

The surface should be flat: the focus stays at one height, and a finding says when the drawing crosses a step.

## Export

In Run, DFYOM switches to the laser itself. Other senders cannot, and would run the laser's lines with the spindle turning. So an export with laser work always writes two files: the program for the spindle, and a second one ending in **-laser**.

1. Run the spindle's program to its end and keep Z0 as it is.
2. Switch the spindle's power off and put laser glasses on.
3. Send the lines under **Before** by hand, such as `$32=1` (laser mode).
4. Run the laser file.
5. Send the lines under **After**: they end laser mode and bring the spindle's range back.

The same lines stand in the head of the laser file.
