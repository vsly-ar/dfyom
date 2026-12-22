---
title: Coordinates
section: Getting started
aliases: coordinate tool, coordinate pin, pins, read coordinates, point coordinates
---

The coordinate tool reads where a point is: its X, Y and Z in the frame the mode works in. It is in the main toolbar beside Measure, in Design, Plan and Run, and in the Shape Editor's toolbar; `C` turns it on and off while the view has focus.

## Reading a point

Point at the part, the stock or a shown reference: the point under the pointer [[snap|snaps]] as Measure's points do (corners, edge midpoints, circle centres; hold Alt to read it freely) and its coordinates show beside it, for example `Work · mm  X 12.500 Y −3.000 Z 0.000`.

Point at an edge of the part and it lights up with its points: its ends and middle, and for an arc its centre and quadrants. Move onto one to read it, click to pin it. An arc stays lit while you move to its centre.

- **Design** reads the part's own frame (**Part**), from its part zero.
- **Plan** reads the shown setup's work coordinates (**Work**): from its [[work-zero|work zero]], along the setup's axes, also when the view shows the setup turned or upside down as it sits on the machine. Moving the work zero changes the readings.
- **Run** reads the controller's work coordinates, as the [[dro]]'s Work column shows them once the work zero is set there; while connected a second line gives the **Machine** coordinates of the same point.
- The **Shape Editor** reads X and Y in the shape's own frame, the numbers its End X and End Y fields take.

Values are in the project's units, with the DRO's decimals (3 in mm, 4 in inch).

## Pins

Click to pin the point: a small cross with a label. Pin as many as you like; the newest is selected. Click a label to copy its coordinates (`X 12.500 Y -3.000 Z 0.000`) and paste them into a field or a note. Delete removes the selected pin, **Clear pins** in the banner removes all, and Escape ends the tool. Pins are not saved with the project.

Pins made in Design stay on the same spot of the part when you switch to Plan or Run, and read there in that mode's frame.
