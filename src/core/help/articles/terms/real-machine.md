---
title: Real machine
section: Terms
aliases: serial connection, physical machine
---

A real machine is a controller DFYOM reaches over a serial port, as opposed to the virtual machine of a [[simulation]].

## In DFYOM

On a real machine stricter rules apply, because moves are real: machine-moving commands come from the UI only (agents may read, wait, hold and stop), [[homing]] and other moves ask for confirmation, and DFYOM keeps a backup of the controller's settings on the [[library-machine|Library machine]] before writing new ones. The virtual machine keeps looser rules, since nothing physical moves.

DFYOM's Stop works over the same USB cable as everything else, so a real machine also needs a hardware [[emergency-stop|emergency stop]].
