---
title: Spindle in Run
section: Run
aliases: start spindle, stop spindle, spindle presets
---

The Spindle tab starts and stops the spindle by hand, outside a program, for example to face the stock with a jog.

## Speed

The slider and the presets set the [[spindle-speed|spindle speed]] in rpm. They start at the expected tool's planned speed, and during a run they show the speed the program commands; **Use** takes the planned speed again. Hobby routers run 10,000–24,000 rpm.

## Start and stop

**Start spindle** asks for a confirmation and works only while the machine is idle. With a [[laser-head|laser]] on the machine it reminds you to switch the laser's supply off. **Stop spindle** never asks. While the spindle turns, the jog feed becomes the **cutting jog feed**.

## When it is not offered

During a run the program controls the spindle. A spindle whose speed is set by hand ([[spindle-control]]) is switched at the router. In laser mode ([[grbl-32|$32]]) there is no spindle control: switch to spindle mode in the Connection section first.
