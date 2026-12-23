---
title: Console
section: Run
aliases: console, MDI, manual data input, send gCode, command line, terminal
---

The Console sends one line to the controller and shows its answer: **MDI** (manual data input). It is a tab in Run's dock.

## Sending a line

Type it and press Enter; `↑` and `↓` bring back earlier lines. It works while the machine is idle, never during a run or at a tool change. Only lines DFYOM knows are sent.

A line that moves the machine, changes a zero, turns the spindle or writes a setting is **named first**, for example `X 10 → 60 · G0`. Enter again sends it, Esc drops it. If the machine changed in between, the line is shown again.

## What it takes

- **Questions:** `$$` settings, `$#` offsets, `$G` modes, `$I` build, `$N` start-up lines, `?` status.
- **Own commands:** `$H` [[homing|homes]], `$X` [[unlock-and-reset|unlocks]].
- **Hold and resume:** `!` and `~`, alone on the line.

## What it refuses

- `$RST`, `$N0=` and `$I=` erase or store things in the controller.
- `$C` and `$SLP` are states DFYOM does not follow.
- `G28` and `G30` go to stored positions: use Go to. `G38` probes: use the Probing tab.
- `M0`, `M1`, `M6` and `T` belong to a run.
- Several lines at once: open the file and run it instead.

## While it moves

The answer comes when the move has ended. **Hold** and **Resume** pause it; **Stop** ends it and keeps the position. A move beyond the travel or the work area is refused; one that comes near a clamp needs **Go anyway**.

## After an alarm

In an [[alarm]] the controller answers questions and takes `$H` and `$X`. After a hard or soft limit it answers nothing until a reset.
