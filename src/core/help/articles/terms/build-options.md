---
title: Build options (OPT)
section: Terms
aliases: OPT, [OPT:], $I, compile options
---

Build options are the features a GRBL firmware was compiled with, reported in the `[OPT:…]` line of its `$I` reply, with the size of its planner and serial buffers.

Each letter is an option: `Z`, for example, means homing sets machine zero at the homed position, and `L` that the controller does not lock in an alarm at power-up. The two numbers after the letters give the planner's block count and the serial receive buffer in bytes.

## In DFYOM

Run's GRBL settings show a **Controller** box with the firmware version and **Build options**: the letters, each with its meaning, and the buffer sizes ("planner 15 blocks · RX buffer 128 bytes"). **Not reported** means the firmware sent no `[OPT:]` line. A build with homing force origin changes what machine coordinates mean: an axis that homes towards minus then spans 0 to plus its [[travel]].
