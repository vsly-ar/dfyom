---
title: Shared passes
section: Plan
aliases: shared pass, share with, own values
---

A shared pass cuts several operations with one tool in one go, so the tool runs through them without a change in between.

## Sharing a pass

A shared pass shows its operations as chips above its fields. Editing a shared pass changes it for every operation it cuts, feeds included. **Share with ▾** on a pass of one operation joins it to a compatible pass: same type, tool and setup and the same pass-wide settings, and an order that stays right: a cut never moves behind its own walls or before an operation it starts from. A pass without such a partner has no **Share with**; change the [[plan-passes#pass-order|Pass order]] to make room for one.

## Own values

Some values can differ per operation inside a shared pass: depth limits, stock to leave and allowances, entry, direction, [[tabs]] and the feed scale; the spindle speed too when the program controls the spindle. The bar shows "n own ↺"; click it to go back to the shared values.

## Separate

**Separate** gives this operation its own copy of the pass, right after the shared one. Edits to it no longer change the others.

In the setup, the split button on a shared row of **Pass order** gives each of its operations its own pass, and **Separate shared passes** in the menu of a tool under **Tools** does so for every shared pass of that tool run. Once an operation shares nothing any more, its passes run together again. **By operation** separates the shared passes that keep an operation's passes apart.

## Share where safe

**Share where safe**, in the setup's [[plan-passes#pass-order|Pass order]], joins passes of the same type and tool where the machining order allows. A sloped pocket is not cut in between the passes of a flat pocket it falls into: that one is finished first. A feeds edit on a pass it joined then changes every operation the pass cuts.
