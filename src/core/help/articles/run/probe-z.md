---
title: Probe Z
section: Run
aliases: Z probe, probing Z, touch off Z
---

Probe Z lowers the bit slowly onto a [[touch-plate|touch plate]] on the stock until the circuit closes, then sets work Z 0 at the stock top: the touch point minus the plate thickness.

## Before you press

- Put the plate on the stock under the bit and clip the lead to the bit or the collet.
- The spindle must be off and the machine homed.
- Probe Z first asks you to touch the plate to the bit, so it knows the probe input works before it moves.

## How it moves

A seek down, a back-off, then a slow touch for the measurement, as set in the [[probe-settings|probe settings]] of the Library machine. It goes down at most to the bottom of the [[work-area|Z work area]] or the [[travel]], then retracts.

## When it fails

GRBL raises [[alarm]] 4 when the probe already touches at the start, and alarm 5 when no touch came within the distance. Check the clip, the plate and the wire, then probe again.

## After a tool change

A new bit has a different length. Probe Z on the plan's [[z-reference-surface|Z reference surface]] again (the stock top, or a faced floor), at its [[touch-off-spot|touch-off spot]], or measure it on the [[tool-setter|tool setter]], which keeps Z zero without the stock top; see [[tool-length-offset|tool length offset]].

## Test probe

While connected, the Probe chip on the [[dro#inputs|inputs line]] of the Position panel shows the probe input live: active while touching. Touch the plate to the bit to check the wiring. Probe Z itself waits for that touch in its dialog, so it is not needed first. Set X/Y zero, Check alignment and Map stock surface ask for a probe test in their own dialogs.
