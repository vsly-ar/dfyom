---
title: Writing GRBL settings
section: GRBL settings
aliases: write settings, settings write, settings backup, restore settings
---

In Run, the **Machine settings** tab lists your controller's [[settings-dump|$$]] while it is connected. Each [[grbl-settings|GRBL setting]] has a field: type a new value and the row turns **pending**. Nothing reaches the controller until you write it.

## Writing

- **Write N settings** opens one confirmation with every change as old → new and what to watch for. Confirm, and DFYOM sends `$N=value` one line at a time, waits for GRBL's `ok` or `error`, then reads `$$` back. Each row shows **Written**, **Differs** (GRBL stored another value), **error:N** (GRBL refused it) or **Not sent**.
- Only while the machine is **Idle** or in **Alarm**, with nothing running, homing, probing or jogging.
- GRBL stores settings in its EEPROM and uses them at once.

## Guard rails

- A value outside the setting's range, a fraction for a whole-number setting, or more than 3 decimals is marked and not written.
- [[grbl-10|$10]] must stay 1 or 3: DFYOM needs the machine position in the status reports.
- Soft limits ([[grbl-20|$20]]) need homing ([[grbl-22|$22]]) on.
- The confirmation warns when a change needs care: [[steps-per-mm|steps per mm]], the homing direction or [[pull-off]] (home again), [[travel]], homing or limits turned off, inverted signals, inch reports, laser mode.

## Backups and restore

On a real machine DFYOM first saves the controller's settings as they were on the library machine, the 10 most recent. **Restore…** lists them; choose one and its differing values become pending, to write the same way.

**Export…** saves the settings as a text file of `$N=value` lines; **Import…** reads such a file (or any `$$` output) into pending changes.

## After a write

When the new values differ from the library machine (for example a [[max-rate|max rate]]), DFYOM offers **Update library machine**. It never changes the machine on its own; plans keep their own copy.

Agents may write settings on the virtual machine only; on a real machine only you can, from the app.
