---
title: Set X/Y zero
section: Run
aliases: XY probe, edge finding, corner finding, probe XY
---

Set X/Y zero finds a stock edge or corner and sets [[work-coordinates|G54]] X and Y so the plan's zero lands right.

## Edge or corner

Pick the edge or corner the plan's zero sits on (front left is usual). Then either probe it or touch it with the bit.

- **Probe**: with an XYZ corner plate or a 3D [[probe]], Run moves to the side, touches, backs off and touches slowly; it adds the plate wall or the ball radius from the [[probe-settings|probe settings]].
- **Touch**: jog the bit against the edge (a sheet of paper as feeler), then set. Run adds half the bit's diameter.

## Undo

After a set, **Undo zero change** puts G54 back to where it was.
