---
title: Run mode
section: Run
aliases: run, running a job, cutting
---

Run sends a plan's program to the [[grbl|controller]] and shows the machine while it cuts: it is DFYOM's own [[sender]]. Nothing moves unless you press a button here.

## The usual order

1. Choose the machine (no machine yet: **New machine…** adds one). [[connection|Connect]] to the [[real-machine|real machine]], or to the [[simulation]] to practise.
2. [[homing|Home]] the machine, so positions count from machine zero.
3. [[jog|Jog]] to the stock and set the [[work-zero|work zero]]: X and Y with the zero buttons or [[set-xy-zero|Set X/Y zero]], Z with [[probe-z|Probe Z]].
4. Start the first operation. The pre-flight checks the plan against the machine and the work zero first, and lists the setup's open Plan checks: **Show in Plan** opens them.
5. Watch the [[dro|position]] and the program; [[feed-hold|feed hold]] (`Esc`) pauses, Stop ends the run. Stop is not an [[emergency-stop|emergency stop]]: keep a hand near the machine's own.

## Asking the controller

The [[console|Console]] tab sends one `$` or gCode line while the machine is idle and shows the answer.

## Air pass

**Start run?** offers **Cut** or **Air pass**. An air pass runs the same program above the stock, with the spindle and coolant off, so you can watch it before it cuts: a wrong [[work-zero|work zero]], a clamp in the way or a move past the [[travel]] shows without harm. Every Z is raised by the **lift**; the default keeps the lowest point 2 mm (0.08″) over the stock.

- **Cut** is chosen at first. For a plan that has not run on this machine yet, an air pass first is a good habit.
- A spindle switched by hand stays yours to switch off.
- Tool changes stop it as they stop a cut. The cut after it then waits for its first tool. **Keep this tool** goes on with the tool in the spindle, where its Z zero is high enough for the rest.
- For an opened gCode file, type the **stock top**: its highest point above the work zero. The file does not say it.
- Nothing is recorded as cut. A stopped air pass is not resumed: start another one, at a line if you like.
- **Start the cut** opens the same checks again before anything is cut.

## Operations

The navigator's first section lists one program per setup, run in this order. A plan's rows are its passes; without a plan, an opened gCode file runs under manual control. Each row starts from its own first line, so you can repeat or skip one.

## gCode files

Without a plan, **Open** loads an [[external-gcode-file|external gCode file]] from another program. Run checks it before it runs: lines GRBL refuses, moves outside the [[travel]] and the units. Such a file runs under manual control.

## The tabs under the jog pad

- **Probing**: [[probe-z|Probe Z]], [[set-xy-zero|Set X/Y zero]], the [[tool-setter|tool setter]].
- **Calibration**: the [[run-calibration|checks]] that measure the machine and the stock.
- **Spindle**: [[run-spindle|start and stop the spindle]] by hand.
- **Quick cuts**: [[quick-cuts|small cuts]] without a plan, such as facing the stock.

## While it cuts

[[overrides|Overrides]] scale feed and spindle speed live. A [[tool-change|tool change]], a setup change or a [[program-pause|program pause]] stops the run with its instructions; a setup change starts the next setup once its [[work-zero|work zero]] is set again (or you say the last one still fits), and may ask you to line the stock up on its [[alignment-point|alignment points]]. For a tilted setup the setup change names the fixture and its angle, which edge of the stock is the hinge (on the fixture's low side, and where on the machine), and where X0 Y0 and Z0 go; its picture shows the stock on the fixture. These are the program header's own lines. After a stop, a crash or a lost connection, [[resume-from-line|resume]] picks up the program where it left off.
