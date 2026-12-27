# Run: GRBL settings from the app

Status: accepted (the user asked for it: hardening [DF233](../plans/archive/log-2026-12.md#df233); the choices below were delegated), implemented ([§ Implementation](#implementation)) · Rules: [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine), [§ 2](run.md#2-who-may-command-a-real-connection-q50) · Where: Run's Machine settings tab ([ui.md § Run settings](../conventions/ui.md#run-settings-v05-rv2)) · Snapshot and backups: [library.md § Controller settings snapshot](../architecture/library.md#controller-settings-snapshot-df231) · Catalogue: `src/core/run/grbl/settings-catalog.ts` · Terms: [glossary.md](../glossary.md) (settings write, settings backup)

The user (Telegram 2026-12-06): "Writing GRBL settings - no problem, we can eventually manage the GRBL settings from the app like gSender does, it will be a nice feature to have for the users." and, the same day, "let's add the GRBL settings sooner". Work area calibration's **Apply…** of the `$13n` lines (hardening DF266, [run.md § Work area calibration](run.md#work-area-calibration-df221)), the DF232 linear-scale calibration's `$10n` write ([proposal-dro-calibration.md DRQ2](../plans/proposal-dro-calibration.md#questions-for-the-user), DR6) and the coming laser support (`$32`, `$30`/`$31` switched for a laser job) use this write path.

gSender's Firmware tool was looked at for the idea only (a table of settings with descriptions, edit values, import/export a file, restore defaults); nothing of its code or UI is taken.

## Goals and not goals

- **Goals:** edit GRBL 1.1's `$` settings in Run's controller table with units and ranges from the catalogue; write them in one confirmed batch, each `$N=v` waiting for its `ok`/`error:N`, then read `$$` back and show per row what took; a dated backup of the previous `$$` on the library machine before every write on a real machine, and **Restore…** from it; export and import a settings file; after a write, the library machine's snapshot follows and the user is offered the mapped machine fields; guard rails for the settings DFYOM depends on; one core path (`run.settings.write`, `writeSettings`) later features reuse.
- **Not goals:** `$RST=$`/`$RST=*`/`$RST=#` (restore firmware defaults or erase EEPROM: DFYOM does not know the build's defaults, and a restore from a backup does the useful part); `$N=` start-up lines (the [Console](run-console.md) refuses them too; a `$n=v` typed there goes through this write path); grblHAL/FluidNC extra settings (shown read-only); writes during a run, a probe, a jog or homing; writing settings an agent chose on a real machine.

## Rules

### When a write may happen

- **Connected**, the controller **Idle or in Alarm** (GRBL accepts `$` writes only then, `error:8` otherwise), **no job** (run, homing, probing, calibration, repeatability, surface map) and no "Unlock and back off". Refused with `run.state` (rule `notIdle`, `data.state`); the UI shows the short label "Machine busy" with its (i).
- **Real machine:** the connection has a **library machine** (the chosen machine, or the library machine the plan's copy came from) so the backup can be kept; refused otherwise (`run.state`, rule `noBackup`). The backup must be written before the first `$N=` goes out; a backup that cannot be written refuses the write (as DF221's pending restore).
- **Virtual machine:** writes go to the emulator for the session (its settings come from the machine at every connect, so a reconnect undoes them); no backup is kept and the library is not touched.
- **Who:** `run.settings.write` is a machine command (`machine: true`): the UI on any connection, agents and the CLI on the virtual machine only (`permission.denied` on a real connection, [run.md § 2](run.md#2-who-may-command-a-real-connection-q50)).

### Values

Each change is `{ n, value }`; the batch holds 1–40 changes, each setting once (`duplicate`). Checked before anything is written (`input.malformed`, one issue per change at `changes.<i>.value`, all reported at once):

| Rule                   | What                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknownSetting`       | Not a GRBL 1.1 setting of the catalogue (`$0`–`$32`, `$100`–`$132` as listed): a fork's own setting is shown, never written.                                                 |
| `range`                | Outside the catalogue's range (below; `data.min`, `data.max`, `data.unit`).                                                                                                  |
| `integer`              | A whole number setting (`$0`, `$1`, masks, booleans, `$26`) with decimals.                                                                                                   |
| `precision`            | More than 3 decimals: GRBL prints 3 in `$$`, so the read-back could never match.                                                                                             |
| `statusReport`         | `$10` other than 1 or 3: DFYOM reads positions as MPos on every report; with WPos (`$10` bit 0 off) MPos is only known after a `WCO`, which GRBL prints every 10–30 reports. |
| `softLimitsNeedHoming` | `$20=1` while `$22` is (or becomes) 0: GRBL refuses it with `error:10`.                                                                                                      |
| `noChanges`            | Every change equals the controller's value (nothing to write).                                                                                                               |

Ranges (GRBL 1.1's own limits where it has one, else sane bounds a typo trips): `$0` 3–255 µs; `$1` 0–255 ms; `$2`, `$3`, `$23` masks 0–7; `$4`–`$6`, `$13`, `$20`–`$22`, `$32` 0/1; `$10` 0–3 (and the rule above); `$11` 0–10 mm; `$12` 0.0001–10 mm; `$24`, `$25` 1–100,000 mm/min; `$26` 0–65,535 ms; `$27` 0–100 mm; `$30` 0–1,000,000 rpm, `$31` 0–1,000,000 rpm; `$100`–`$102` 0.001–100,000 steps/mm; `$110`–`$112` 1–1,000,000 mm/min; `$120`–`$122` 0.1–100,000 mm/s²; `$130`–`$132` 1–100,000 mm.

### Warnings

Not refusals: listed in the confirm dialog (the only place with sentences), one line per kind naming its settings (`$130 $131 $132`, DF1510), and returned as `warnings: { n, kind }[]`, one per setting:

| Kind        | Settings                    | Says                                                                                                                                                           |
| ----------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `homeAgain` | `$23`, `$27`, `$100`–`$102` | The machine frame or the step scale changes: the position is unverified after the write (runs wait for `$H`, as after a back-off, DF143).                      |
| `travel`    | `$130`–`$132`               | Soft limits and the settings check use the travel; the machine's travel in the library may then differ.                                                        |
| `homingOff` | `$22=0`                     | Homing off: DFYOM runs only on a homed machine, so runs are refused (and GRBL also turns soft limits off).                                                     |
| `limitsOff` | `$20=0`, `$21=0`            | Soft or hard limits off: nothing stops a move past the travel but DFYOM's own check.                                                                           |
| `signals`   | `$2`–`$6`                   | Inverted step, direction, enable, limit or probe signals: an axis may move the wrong way, a limit or the probe may read as pressed. Keep a hand on the e-stop. |
| `stepIdle`  | `$1`                        | `$1=255` keeps the motors powered; a low value can let axes drift when they stop.                                                                              |
| `inches`    | `$13=1`                     | Reports in inches (DFYOM reads both; settings stay mm).                                                                                                        |
| `laserMode` | `$32`                       | Laser mode: moves do not stop for spindle speed changes; only for a laser.                                                                                     |

The `travel` line leaves out "the library may then differ" when every travel written is the library machine's own value ([Write to controller…](run-machine.md#library-machine-differs-df264)) or is written to the library machine in the same step ([Apply…](run.md#work-area-calibration-df221), DF266).

### The write

1. **Order:** ascending by number, except `$22=1` first (soft limits need homing on) and `$22=0` last.
2. **Backup** (real machine): the controller's current `$$` (as last read on this connection) is added to the library machine's backups, newest first, at most **10** (the oldest dropped); not added again when the newest backup holds the same settings.
3. **One line each:** `$N=v` (at most 3 decimals) to its reply. `ok` → sent; `error:N` → that row fails with GRBL's error text, and the next row is still sent (settings are independent). Anything else (the connection lost, an alarm, a reset) stops the batch: the rows not sent say so.
4. **Read back:** `$$` once after the last line. Each row: **written** (the read value equals the asked one, within 0.0005), **differs** (`ok`, but `$$` shows another value: the controller clamped or truncated it), **error** (`error:N` and its text), **not sent**. The read-back becomes the connection's settings (the settings table, the settings check, the envelope: travel, homing mask, pull-off, soft limits; `$13` inch reports, `$32` laser mode and the `$H` time limit follow it).
5. **After:** a `homeAgain` row written while homed leaves the position unverified. On a real machine the read-back is stored as the library machine's controller settings snapshot (`source: 'write'`, DF231's rule: only when it differs). `RunStatus.settingsWrites` counts the writes of the connection, so every window reads `$$` again.

The result: `{ results: { n, from, to, status, readBack?, error? }[], settings?, warnings, backup?: { savedAt }, controllerSettings?: 'saved' | 'unchanged' | 'notSaved', positionUnverified? }`. A batch whose rows all failed is still an `Ok` result (the rows say why); a refusal before the first line is an `Err`.

### The library machine's fields

After a write on a connection with a library machine (and, since DF264, at every connect and library change: [run-machine.md § Library machine differs](run-machine.md#library-machine-differs-df264)), the tab compares the read-back with the machine (the [`$$` import](../architecture/library.md#grbl--import)'s preview). When mapped fields differ it shows a notice "Library machine differs: $110 maxFeedRate.x" with **Update library machine**, which applies those changes through `library.machine.settings.import` (the import's own rules, e.g. `$30`/`$31` only for a gCode spindle). **A prompt, not automatic:** DFYOM never changes a machine to match the controller silently ([run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine)); plan copies change only with `plan.libraryItem.update`. The connection's notice also offers the other way, the library machine's values into this tab's pending changes and confirmation ([DF1481](run-machine.md#library-machine-differs-df264)); its backup's reason is `edit`.

## Backups and restore

- **Where:** the library machine's optional `controllerSettingsBackups` (bookkeeping like DF231's snapshot: not a value, never in plan copies, ignored by the "library changed" compare and the machine key; returned by `library.machine.get`/`.list`, output schemas only). Each backup: `{ settings, savedAt, reason: 'edit' | 'restore' | 'file', port?, version? }` (`reason`: what the write that followed was). At most 10. **Optional, no migration**, no `schemaVersion` change.
- **Restore…** (real or virtual, whenever the library machine has backups): a dialog lists the backups (date, reason, how many settings differ from the controller now); choosing one and **Use this backup** puts the differing settings into the pending changes (unknown settings skipped), then the usual **Write N settings** confirms. A restore is a write like any other, so it is backed up first and can itself be restored.

## Settings file

- **Export…** saves the controller's current `$$` as a text file `<machine>-grbl-settings-<date>.txt`: a first line `; DFYOM GRBL settings · <machine> · <ISO time>`, then one `$N=v` line per setting in ascending order (GRBL's own `$$` format, which UGS and most senders paste and load).
- **Import…** reads a `.txt` (or any text) with the `$$` import's tolerant parser (`parseSettingsText`: sender prefixes, descriptions, blank lines and comments are ignored): the settings that differ from the controller and are GRBL 1.1 settings become pending changes (`reason: 'file'`); unknown ones are skipped and counted. Nothing is written until **Write N settings**.

## UI

In Run's Machine settings tab, the controller settings table ([ui.md § Run settings](../conventions/ui.md#run-settings-v05-rv2)):

- **Editable while connected:** the Controller column of every GRBL 1.1 setting is a text field with the unit after it; unknown settings stay text. A value that differs from the controller is **pending** (the row tinted `--info-subtle`, `data-pending`, the old value struck through; distinct from the `--warning-subtle` of a row that differs from the library machine, DF229 HL2); an invalid one shows a short label ("3–255 µs", "Whole number", "MPos needed") under the field and is not pending.
- **Bar above the table:** the pending count chip ("2 pending"), **Write 2 settings** (primary), **Discard**, **Restore…**, **Import…**, **Export…**. When writing is refused, Write is disabled and a short chip says why ("Machine busy", "No library machine", "Invalid values") with its (i) holding the sentence.
- **Pending list** under the bar: one line per change "$110 X max rate 5000 → 4000 mm/min" with a remove button.
- **Confirm dialog** "Write 2 settings to the controller?": the old → new rows, the warnings, and on a real machine "The current settings are saved as a backup on <machine> first." Confirm **Write 2 settings** (danger), Cancel focused.
- **Results:** after the write each row shows a chip (Written · Differs 4000.5 · error:3 · Not sent) until the next edit; a status line "2 written · 1 failed".
- **Help:** the table's (i) is a help tip whose More › opens the article `grbl-settings-write` ("Writing GRBL settings": the write, guard rails, backups and restore, the library prompt; `src/core/help/articles/grbl/`); every `grbl-<N>` article and `grbl-settings` link to it instead of saying DFYOM never writes settings.
- The read-only use of the table (the Library window's Controller tab, DF231) is unchanged.

## Core API

`src/core/run/grbl/settings-write.ts` (pure, plus a runner over a port):

- `checkSettingChanges(changes, current)` → the ordered changes to write or `input.malformed` with every issue; `settingWarnings(changes)`.
- `writeSettings(port, changes, current)` → per-row results and the read-back; `port` is `{ command(line), readSettings() }`, so the host, a test or a later feature runs the same sequence.
- `settingsFileText(settings, header)` and `settingsFileChanges(text, current)` for the file.

The machine host's action `writeSettings { changes }` runs `writeSettings` on the open connection (state checks, then the envelope and flags from the read-back); main's `run.settings.write { changes, reason? }` adds the checks, the backup and the snapshot. A later feature (the laser job switching `$32`, the DF232 calibration's `$10n`) calls `run.settings.write` from its own command or the host action with its own confirmation.

## Agent API

`run.settings.write` is an agent tool on the **virtual machine** (so simulations and tests can switch `$32` or a rate like the app); on a real connection the permission policy refuses it for every non-UI source ([llm-api.md](../architecture/llm-api.md)). Agents read the settings with `run.settings.check {}` (unchanged). Measured in [§ Implementation](#implementation).

## Implementation

Hardening DF233, built 2026-12-06.

- **Core:** `settings-catalog.ts` (ranges), `settings-write.ts` (checks, warnings, order, runner, file), `library/controller-settings.ts` (`ControllerSettingsBackupSchema`, `addSettingsBackup`, source `write`), `library-item.ts` (the optional `controllerSettingsBackups`), `Library.backupControllerSettings`; `GrblSender.readSettings()` (`$$` again, `$13` and the `$H` limit follow); host action `writeSettings`; `MachineClient` keeps the read-back; command `run.settings.write`; `RunStatus.settingsWrites`.
- **Emulator:** already took `$N=` in Idle and Alarm (`error:8` otherwise, `error:3` unknown, `error:4` negative, `error:10` soft limits without homing); added `error:6` for `$0` below 3 µs, as GRBL.
- **UI:** `ControllerSettingsTable.tsx` (the optional `edit`: fields, pending and invalid rows, results), `ControllerSettingsEditor.tsx` (bar, pending list, confirm, Restore…, Import…/Export…, the library prompt), `MachineSettingsGroup.tsx` (re-reads `$$` on `settingsWrites`), `run-store.ts` (the settings check again on `settingsWrites`), the Library window's caption "Written …" for `source: 'write'`.
- **tools/list:** 115,026 → 115,711 chars (+685, 155 → 156 tools; budget 120,000) for `run_settings_write`.
- **Tests:** `settings-write.test.ts` (checks, `$10`, order, warnings, the runner: `error:N`, a lost connection, a read-back that differs, the file), `library.test.ts` (backups: newest first, 10 kept, same settings not added, kept by an update), `emulator/settings.test.ts` (`$0` below 3), `commands.test.ts` (`run.settings.write` through the real host: virtual without backup, the envelope and `settingsWrites`, refused while jogging, `$10`, nothing to write; serial with backup, snapshot and restore; `noBackup`; permission), `RunMode.test.tsx` (edit, invalid label, pending list, confirm old → new, results, axe), `e2e/run-grbl-settings.e2e.ts` (loopback serial: edit `$110`, write, read back, the snapshot and a backup, restore it).
