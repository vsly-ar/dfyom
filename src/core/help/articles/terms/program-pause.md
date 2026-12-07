---
title: Program pause
section: Terms
aliases: M0 pause, paused by program, program stop
---

A program pause is a plain `M0` in a program: the machine stops and waits until you continue.

GRBL holds the motion, like a [[feed-hold|feed hold]], until cycle start. Programs use it for a step the operator does by hand, such as switching on a router whose speed is set by hand.

## In DFYOM

Run shows **Paused by program** and a dialog with the program's message, taken from the comment before the `M0`: continue when ready. A [[tool-change|tool change]] also stops at an `M0`, but DFYOM marks it as a tool change and opens the tool-change dialog instead.
