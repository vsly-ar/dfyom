---
title: Setting the work zero
section: Run
aliases: work zero, zero, zeroing, set zero, origin
---

The work zero tells the machine where the stock is: the point of the stock that is X 0 Y 0 Z 0 in the plan. DFYOM keeps it as [[work-coordinates|G54]].

## The zero buttons

In the [[dro|Position]] table, **=0** beside an axis makes the current position work 0 for that axis. Nothing moves. **→0** after a work value goes to that axis's zero: X and Y raise Z to the [[safe-height|safe height]] first; Z moves only Z.

## By probing

- Z: [[probe-z|Probe Z]] touches the bit on a [[touch-plate|touch plate]] on the stock.
- X and Y: [[set-xy-zero|Set X/Y zero]] finds a stock edge or corner.

## Go to work zero

The navigator's Go to work zero rises to the safe height, then moves over the work zero, so you can see that it lines up with the stock corner. Its (i) shows the path in the 3D view.

## Quick slots

[[quick-slots|Quick slots]] keep up to four work zeros and four positions per machine.

## Stock on the machine

Once X and Y are zeroed, the Position panel shows where the stock corner sits on the machine against the setup's planned placement. **Save as the setup's placement** stores it in the plan, so Plan checks the cut against where the stock really is.

A zero you set moves the placement along. When it lands 2 mm or more from where the stock was planned or last cut, Start run? says so in its Placement row: "X moved 18.6 mm". Fine when you moved the stock. Else check the zero before you start: the clamps are drawn with the stock, so the simulation does not show one that stayed where it was.

## Zero at home corner

A work zero still at machine 0 is a warning: set it where the setup puts it on the stock.
