---
title: Safety door
section: Run
aliases: door, door open, enclosure switch
---

A safety door input is a switch on the enclosure, wired to GRBL's door pin. Opening the door pauses the program like [[feed-hold|feed hold]] and switches the spindle off.

## In DFYOM

While the door is open, the door panel says so and Resume waits. Close the door, then resume: GRBL restores the spindle, waits for it to reach speed and continues. The inputs line under the [[dro|Position]] table shows the door pin as **Safety door**.

Without a door switch the pin is unused; nothing changes.
