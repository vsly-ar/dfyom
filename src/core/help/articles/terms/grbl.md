---
title: GRBL
section: Terms
aliases: controller, grblHAL, FluidNC, firmware
---

GRBL is the firmware on the small board that drives most hobby CNC routers. It reads [[gcode|gCode]] line by line and turns it into motor steps.

DFYOM talks to GRBL 1.1 and compatible firmware such as grblHAL and FluidNC over USB. GRBL's own configuration lives in numbered [[grbl-settings|settings]], which you can list with [[settings-dump|$$]].
