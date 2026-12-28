---
title: Alignment aids
section: Plan
aliases: alignment aid, flip alignment, alignment marks, laser witness mark
---

An alignment aid is a small cut made in the waste only so that a later setup, after the stock is flipped or moved, can find where it is.

Aids are cut in one setup and referenced as [[plan-setups#alignment-points|alignment points]] by a later one, so they must run in an earlier setup. They are not part of the design, so a rebuild keeps them. Their feeds come from the calculator for their own small cut.

## Witness marks

A [[witness-mark]] is a shallow V-bit cut: a spot (one plunge) or a short line, by default across an edge so a flipped setup sees the notch on the side face. **Add witness marks** places two in the waste, as far apart as it can, not quite opposite each other: on a board put down the wrong way round at least one is clearly off (10 mm or more). They need a pointed V-bit and are cut last in their setup, so the V-bit is still in for the next setup's alignment.

Typical: mark Ø 1 mm; line 6 mm, 2 mm past the edge.

## Laser marks

Set **Made by** to **Laser** and the machine's [[laser-head]] draws the mark instead of a V-bit: a cross for a spot, a stroke for a line. Nothing is cut, and no tool change is needed. The laser marks the surface only, so a line across an edge leaves no notch on the side face.

Laser marks always come last in their setup. They are drawn at the focus height counted from the tip of the last tool, so the laser's **Offset** and **Focus below nose** and that tool's [[stickout]] must be entered. Without them the setup does not export: an empty value is never taken as 0.

- **Laser preset**, or **Power** and **Speed**: how the mark is burnt. DFYOM suggests neither; test on scrap of the same material first.
- **Take tool out first**: the program stops before the laser so you can take the tool out of the collet. Use it when **Tool in the way** says that the tool would reach the stock beside the beam. Do not zero again: the height still counts from that tool.

An export writes the laser's work to [[laser-passes#export|its own file]].

Typical: cross 2 mm; line 6 mm, ending at the stock's edge.

## Registration holes

A [[registration-hole]] goes through the stock and into the spoilboard, so dowels can locate the stock again after a flip. **Add registration holes** places two in the waste: on the flip axis, one near each end, when the next setup flips the stock; otherwise near opposite corners. Both stay 1 mm clear of every cut of the plan, the outline's slot included; with no such place nothing is added: use larger stock or smaller holes.

A dowel in a cut breaks the tool. Place a hole by hand and DFYOM checks it: a cut into a standing dowel is an error, and the setup does not run. A dowel under a facing must stay below it; the finding gives its highest top.

Two dowels also take a board turned half round, only shifted along the flip axis where the waste has room for unequal holes. Check the turn before you clamp.

They are cut right after facing, before the part is cut free, and need a [[spoilboard]] in the setup's workholding.

Typical: Ø 6.2 mm for a 6 mm dowel (dowel + 0.2 mm), 10 mm into the spoilboard (at most 15 mm).

## Inset

How far in from the stock edge the helpers place the aids, so they stay in the waste and clear of the edge.

Typical: witness marks 4 mm, registration holes 3 mm.
