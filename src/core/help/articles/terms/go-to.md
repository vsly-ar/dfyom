---
title: Go to
section: Terms
aliases: go to coordinates, goto, move to coordinates
---

Go to moves the spindle to typed coordinates, in the work or the machine frame.

## In DFYOM

Click a value in Run's [[dro|Position]] table, or **Go to coordinates…** in the menu: the dialog opens on that axis with the current position filled in, so an axis you leave alone does not move. **Work (G54)** or **Machine (G53)** sets the frame ([[work-coordinates|work]], [[machine-coordinates|machine]]); **Relative** moves by a distance instead. Shortcuts fill the work zero or the machine top. The fields take [[expression|expressions]].

The preview draws the path in the 3D view before **Go**. The move goes in a safe order: Z up first when going up, then X and Y, and never above the machine top. **Stop** or `Esc` stops it. The →0 buttons in the table go to one axis's work zero the same way.
