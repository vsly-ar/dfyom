---
title: Machine in the Library
section: Library
aliases: machine, machine profile
---

The machine profile tells DFYOM what your router can do. Plans check every toolpath against it, the feeds calculator starts from it, and Run uses it to move safely.

## Machine tab

- [[travel|Travel]] X, Y and Z: how far each axis moves.
- **Spindle nose to table** and [[spoilboard]] thickness: what fits under the spindle ([[spindle-nose]]).
- [[touch-plate|Touch plate]] and [[probe]] settings: how Run sets Z zero.
- [[homing-corner|Homing corner]], [[pull-off]] and [[soft-limits|soft limits]]: how the machine finds its zero.
- [[tool-change|Tool change]] position and the [[tool-setter|tool setter]].
- [[gcode-units|gCode units]] and the [[grbl|controller]].

## Motion tab

- [[max-rate|Max rate]] per axis, also the [[g0|rapid]] speed.
- [[acceleration|Acceleration]] and [[junction-deviation|junction deviation]]: run-time estimates.
- [[g2-g3|Arc tolerance]] and [[steps-per-mm|steps per mm]].

## Spindle tab

- [[spindle-speed|Max and min spindle speed]], the [[pwm|PWM]] range and the [[vfd|VFD]] or router.
- [[machine-rigidity|Rigidity]] and spindle power: how hard the feeds calculator pushes.

Most of these numbers are in your controller already: import its [[settings-dump|$$]] list.
