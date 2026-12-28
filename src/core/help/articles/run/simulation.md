---
title: Simulation
section: Run
aliases: simulate, virtual machine, practice
---

The simulation is a GRBL 1.1 machine inside DFYOM with a simulated stock. You practise the whole run there: connect, home, jog, zero, probe and cut. Nothing is sent to a machine, and no machine needs to be connected.

## How it behaves

It emulates the plan's [[library-machine|machine]]: its [[travel]], [[max-rate|rates]], [[soft-limits|soft limits]] and probe. It starts not homed, as a real machine after switching on; **Restart simulation** starts it that way again. **Time scale** runs it faster than real time.

## The simulated stock

The simulated machine cuts a simulated stock with the tool in its spindle, along every move: program lines, jogs, probes and Go to. Cutting forces, deflection, chatter, workholding strength and chips are not simulated, so a clean simulation does not prove a real cut. **Zero at stock corner** sets the work zero where the setup puts it, as jogging and zeroing on the real stock would; its label names that zero: **Zero at part front-left corner** (or another part corner) for a zero on the part, **Zero as planned** for an offset or a point. **Reset stock** starts again from raw stock; the machine, homing and work zero stay. At the change to a [[plan-setups#tilted-setups|tilted setup]] the stock is laid on its fixture with the cuts so far and drawn as it lies; the colour modes and practice errors apply to flat setups only. Before a run, Plan shows the same cut for one operation or pass: [[plan-simulation|Plan simulation]].

## Findings and quality

Findings list what a real cut would have shown: a rapid or a stopped spindle in material, a feed beside the stock (usually a wrong X/Y zero), the tool through the stock's bottom. The run is not stopped. Their count shows on the banner over the 3D view; a click on it opens the list. **Start run?** shows the latest crash (through the bottom, a rapid, a stopped spindle or the holder in material) with **Reset stock**, so a zero set too low is seen before the next run. **Quality** sets the grid the stock is cut on: finer shows V-bit lines and small slots better and needs more memory; changing it lays the stock raw again.

## Practice

**Start** is the raw stock, or the stock as cut so far (the operations marked cut in Design). **Practice errors** lay the stock a few millimetres off and slightly twisted, again at every setup change, and give each tool after the first its own length, so probing and the touch-off after a [[tool-change|tool change]] matter; off, everything is exact. **Colours** show the material, the deviation from the part (over-cut red, material left blue) or the tool that cut each spot. **Lay stock at work zero** moves the simulated stock so the setup's zero lies at the current work zero. **Simulate a lost connection** pulls the simulated cable mid-run, to rehearse [[resume-from-line|recovery]]; the stock keeps its cuts and place across the reconnect, as a real stock would.

A simulated run is not saved. While DFYOM is open you can stop it and resume it; once DFYOM closes, it is gone. A run on a real machine is saved as it goes, and offered again after a crash or a restart.
