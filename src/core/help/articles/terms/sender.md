---
title: Sender
section: Terms
aliases: gcode sender, G-code sender, streamer
---

A sender is the program on the computer that streams gCode to the controller line by line and handles its replies, status reports and realtime commands.

The controller holds only a small buffer, so the sender feeds it as fast as it takes lines, watches for errors and alarms, and sends realtime bytes such as [[feed-hold|feed hold]] and [[overrides]] that act at once. Common senders are gSender, UGS, CNCjs and Candle.

## In DFYOM

Run mode is DFYOM's own sender: it streams the plan's program, follows the [[executing-line|executing line]], and keeps a [[run-journal|run journal]] for recovery. You can also export the program and run it through another sender; the [[tool-change|tool change]] then stops at an `M0` and the zeroing is up to you. The settings dialog can copy a `$` line for pasting into another sender.
