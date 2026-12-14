---
title: Machine in the Library
section: Library
aliases: machine, machine profile
---

The machine profile tells DFYOM what your router can do. Plans check every toolpath against it, the feeds calculator starts from it, and Run uses it to move safely. Every field has an (i): hover it for a short tip, **More ›** for its article.

## Machine tab

- [[machine-rigidity|Rigidity]]: how hard the feeds calculator pushes.
- [[travel|Travel]] X, Y and Z: how far each axis moves.
- **Spindle nose to table** and [[spoilboard]] thickness: what fits under the spindle ([[spindle-nose]]).
- [[touch-plate|Touch plate]] size and thickness, and the [[probe-settings|probe settings]]: how Run sets zero.
- [[homing-corner|Homing corner]], [[pull-off]] and [[soft-limits|soft limits]]: how the machine finds its zero.
- [[tool-change|Tool change]] position and the [[tool-setter|tool setter]].
- [[bed-holes|Bed holes]]: the bolt holes in the bed, for placing stock and clamps.
- [[gcode-units|gCode units]] and the [[grbl|controller]].

## Motion tab

- [[max-rate|Max rate]] per axis, also the [[g0|rapid]] speed.
- [[acceleration|Acceleration]] and [[junction-deviation|junction deviation]]: run-time estimates.
- [[arc-tolerance|Arc tolerance]] and [[steps-per-mm|steps per mm]].

## Spindle tab

- [[spindle-control|Spindle control]]: a manual dial or by gCode.
- [[spindle-speed|Max and min spindle speed]], the [[pwm|PWM]] range and the [[vfd|VFD]] or router.
- [[spindle-power|Spindle power]]: the feeds calculator's power check.
- [[tool-holder|Holder]]: the collet nut and spindle body, checked against clamps.

## Laser tab

A [[laser-head|laser head]] beside the spindle: the module, its measured offset and focus, its output and its presets.

## GRBL settings

A field that mirrors a [[grbl-settings|GRBL setting]] shows its code after the label, such as **Pull-off `$27`**; the code opens the setting's article. Most of these numbers are in your controller already: import its [[settings-dump|$$]] list.
