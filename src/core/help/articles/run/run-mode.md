---
title: Run mode
section: Run
aliases: run, running a job, cutting
---

Run sends a plan's program to the [[grbl|controller]] and shows the machine while it cuts. Nothing moves unless you press a button here.

## The usual order

1. [[connection|Connect]] to the machine, or to the [[simulation]] to practise.
2. [[homing|Home]] the machine, so positions count from machine zero.
3. [[jog|Jog]] to the stock and set the [[work-zero|work zero]]: X and Y with the zero buttons or [[set-xy-zero|Set X/Y zero]], Z with [[probe-z|Probe Z]].
4. Start the first operation. The pre-flight checks the plan against the machine and the work zero first.
5. Watch the [[dro|position]] and the program; [[feed-hold|feed hold]] (`Esc`) pauses, Stop ends the run.

## Operations

The navigator's first section lists one program per setup, run in this order. A plan's rows are its passes; without a plan, an opened gCode file runs under manual control. Each row starts from its own first line, so you can repeat or skip one.

## gCode files

Without a plan, **Open** loads a gCode file from another program. Run checks it before it runs: lines GRBL refuses, moves outside the [[travel]] and the units. Such a file runs under manual control.

## The tabs under the jog pad

- **Probing**: [[probe-z|Probe Z]], [[set-xy-zero|Set X/Y zero]], the [[tool-setter|tool setter]].
- **Calibration**: the [[run-calibration|checks]] that measure the machine and the stock.
- **Spindle**: [[run-spindle|start and stop the spindle]] by hand.
- **Quick cuts**: [[quick-cuts|small cuts]] without a plan, such as facing the stock.

## While it cuts

[[overrides|Overrides]] scale feed and spindle speed live. A [[tool-change|tool change]] or a setup change pauses the run with its instructions. After a stop, a crash or a lost connection, [[resume-from-line|resume]] picks up the program where it left off.
