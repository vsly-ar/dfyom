---
title: Unlock and reset
section: Run
aliases: unlock, $X, soft reset, reset, kill alarm
---

**Unlock** sends GRBL's `$X`: it clears the [[alarm]] lock without [[homing]], so you can jog. **Reset** is GRBL's soft reset (Ctrl-X): it stops everything at once.

## When to unlock

Only to move off a [[limit-switch|limit switch]] or to jog a machine that has no homing switches. The position is not checked: soft limits and runs need homing, so home as soon as you can.

## Reset and unlock

After a hard or soft limit the controller has stopped by itself and takes no command until it is reset. **Reset and unlock** does both in one click, in the dialog of a run it ended and in the navigator's **Homing** section. Nothing moves. The red alarm badge in the toolbar leads there.

## Reset (immediate)

The Run inspector's **Reset** stops the controller at once. If the machine was moving, GRBL raises alarm 3 because steps may be lost, and the machine must be homed again. Stop is gentler: [[feed-hold|feed hold]] first, then reset, so the position is kept.

## Unverified

When the machine backed off a switch without homing, DFYOM marks the position **Unverified**: it may be off by lost steps. Home before cutting.
