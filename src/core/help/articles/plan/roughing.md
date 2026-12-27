---
title: Roughing
section: Plan
aliases: rough pass, roughing pass, rest machining, stock to leave
---

Roughing removes most of an operation's material with a larger tool, so the operation's own, smaller tool only cuts what is left.

Pockets, patterns, inside or outside profiles and chamfers along an edge can have a roughing [[plan-passes|pass]]; facings, drillings, round chamfers and grooves do not.

## Roughing tool

The roughing pass has its own tool. **Auto** picks the largest flat or bull-nose end mill in the Library that fits: at most 0.6 × the narrowest width of every operation the pass cuts, since a tool that barely fits only clears a thin line, and larger than the operation's own tool, since any other saves nothing. With none in the Library the pass has no tool and cuts nothing: choose one, or [[plan-passes#removing-a-pass|remove the pass]]. A smaller tool you choose yourself is kept, and the plan says that it saves nothing.

Typical: Ø 6 mm roughing for a pocket finished with Ø 3 mm.

## Stock to leave

What the roughing leaves for the operation's own tool:

- **Walls**: by default the operation's [[finishing-allowance|finishing allowance]], so its clearing rings at that allowance cut air and are skipped. Less than the allowance is a warning.
- **Floor**: by default 0, since a flat end mill cuts the floor to size. A through profile keeps a thin skin above the stock bottom, so nothing comes loose before the operation's own [[tabs]] are there.

Typical: walls 0.2 mm (0.5 mm in wood); floor 0, through profiles 0.5 mm.

## Feeds and stepdown

With the Roughing pass chosen, the feeds below are its own: level, speed, feeds, [[stepdown]] and [[stepover]] for the roughing tool. The operation's cutting pass keeps its values.

A chamfer is roughed in terraces. The stepdown is the most one terrace is high: a smaller one leaves the V-bit less to cut and takes longer. A preset or the feeds level does not change it.

Typical: 0.1 × the tool diameter for a chamfer.

## Rest machining

After roughing, the operation's own tool cuts only what the roughing tool could not reach: the corners, narrow necks and the stock left on the walls and floor. Its row shows "Cuts only what … left". If the roughing pass is switched off, or moved after the operation, the operation cuts everything again. What the roughing removed is worked out from its tool's reach and never overstated, so nothing that must be cut is skipped.

A roughing pass can be [[shared-passes|shared]] by several operations.
