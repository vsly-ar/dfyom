# Coolant outputs: air blast, mist and dust extraction (M7/M8)

Status: draft (2026-12-09, from the feature research of 2026-12-09, candidate 9; **not confirmed by the user, do not implement yet**; open questions [COQ1–COQ8](#open-questions)) · Amends on acceptance: [grbl.md § Output dialect](../architecture/grbl.md#output-dialect) ("coolant: never emitted"), [library.md § Machine](../architecture/library.md#machine) · Run: [run.md](run.md), [run.md § Spindle stop during a feed hold](run.md#spindle-stop-during-a-feed-hold-df243) · Shares the outputs with: [proposal-laser.md](../plans/proposal-laser.md) (`airAssist`) · Resume already restores `M7`/`M8`: [grbl.md § Resumed programs](../architecture/grbl.md#resumed-programs-hardening-df129), `src/core/run/recovery.ts` · Terms: [Air blast, Mist coolant, Dust extraction](../glossary.md)

GRBL has two coolant outputs: **flood** (`M8`, pin A3 on an Arduino CNC shield) and **mist** (`M7`, pin A4, only when GRBL is built with `ENABLE_M7`; `$I` then lists `M` in `[OPT:…]`). `M9` turns **both** off. Hobby machines put a relay on them for compressed **air blast** (aluminium chips), a **mist** sprayer, a **dust extractor** or a **vacuum table**. DFYOM never emits them today. This design says which output drives what, when the program switches it, and what happens on a pause or Stop.

## Summary

- **Machine setting:** what each output drives (`flood`, `mist`: none, air blast, mist, flood, dust extraction, vacuum table, laser air assist) and whether it runs **per pass** or for the **whole program**.
- **Per pass on/off** for per-pass devices (air blast, mist, flood), defaulting from the tool's cutting preset (material), shown in Plan's pass panel. Whole-program devices (dust extraction, vacuum table) need no per-pass choice.
- **Emitted** at program start, around tool changes and pauses, and at the end, by rules below. A machine with no outputs set emits nothing, so every golden stays byte-equal.
- **Run:** toggles in the Spindle tab and the status `A:` field; a pause and the hold's "Spindle off" switch per-pass devices off; Stop is GRBL's reset (everything off).

## Machine setting

`machine.outputs` (library machine, [library.md § Machine](../architecture/library.md#machine)):

| Field          | Kind / values                                                                                 | Default                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `flood.device` | `none` \| `airBlast` \| `mist` \| `flood` \| `dustExtraction` \| `vacuumTable` \| `airAssist` | `none`                                                                                                                                                                   |
| `mist.device`  | as `flood.device`; only offered when the connected controller reports `M` in `$I` options     | `none`                                                                                                                                                                   |
| `<pin>.scope`  | `pass` (on while chosen passes cut) \| `program` (on from the program start to its end)       | from the device: air blast, mist, flood → `pass`; dust extraction, vacuum table → `program`; air assist → laser passes ([proposal-laser.md](../plans/proposal-laser.md)) |
| `<pin>.delay`  | Seconds of dwell after switching on (a vacuum pump building up)                               | 0; vacuum table 3 s                                                                                                                                                      |

- **Controller check:** on connect, a `mist` device on a controller without `M` in `[OPT:…]` is a `settingsMismatch`-class finding `mistOutputMissing` (GRBL would answer `error:20` to `M7`); the run is refused until it is fixed.
- The laser proposal's `airAssist: 'M8' | 'M7'` becomes "the pin whose device is `airAssist`": one model for both.

## Per pass

- Each cutting pass gets `outputs?: { [device]: boolean }` for the machine's `pass`-scope devices, shown in the pass panel as switches ("Air blast"). Default from the pass's resolved **cutting preset** (the tool and material, [library.md § Cutting presets](../architecture/library.md#cutting-presets-library-kind-v07-pw12)): a preset gains `coolant?: { airBlast?, mist?, flood? }`; starter aluminium presets set air blast on.
- A shared pass uses one value for its targets. No per-operation field beside the pass (the pass is the unit of machining, [proposal-plan-workbench.md](../plans/proposal-plan-workbench.md#ripple-passes-as-the-unit-of-machining)).

## Emission rules (post)

| Moment                                    | Lines                                                                                                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program start                             | After the header modes: `program`-scope pins on (`M8` and/or `M7`), then their `delay` as `G4 P<s>`, then `M3 S…` as today                                                   |
| A pass starts that wants a `pass` device  | After the spin-up dwell, before the first move down from the clearance: `M8`/`M7`                                                                                            |
| A pass ends and the next does not want it | At the clearance, before the link: `M9`, then the `program`-scope pin on again on the next line (see [COQ3](#open-questions))                                                |
| Tool change                               | `M9` with the `M5` before the marker (no mist or air on the user's hands), then `program`-scope pins on again on the next line; `pass` devices resume after the next spin-up |
| Program pause (`M0`)                      | As a tool change (`pass` devices off before, back after)                                                                                                                     |
| Program end                               | `M9` with `M5` before `M30` (`M30` also turns them off in GRBL)                                                                                                              |
| Air pass                                  | None ([run-air-pass.md](run-air-pass.md))                                                                                                                                    |

- **`M9` turns both pins off.** GRBL has no "flood off" alone. When one pin is `program` scope (vacuum table), switching the other off writes `M9` followed at once by the `program` pin's `M8`/`M7`: the line is executed in sync with motion at the clearance, so the gap is one planner sync (a few ms), shorter than a relay's drop-out. [COQ3](#open-questions) asks whether that is acceptable or whether a pass device should then stay on until the end.
- One coolant word per line (GRBL refuses two words of modal group 8 in one block).
- The program header lists the outputs used: `(Outputs: flood = air blast per pass, mist = dust extraction)`.

## Run

- **Status:** parse GRBL's `A:` field (`F` flood, `M` mist) into `RunStatus.outputs`; the Spindle tab shows each configured device with its state.
- **Manual toggles** (`run.machine.output { pin, on }`, UI only like `run.machine.spindle`, Q229): in Idle the host sends `M8`/`M7`/`M9`; during a run or hold it sends GRBL's real-time toggles `0xA0` (flood) and `0xA1` (mist), which switch one output alone.
- **Feed hold:** GRBL keeps both outputs on. The hold's **Spindle off** toggle (DF243) also switches `pass`-scope devices off and Resume restores them with the spindle; `program`-scope devices stay on (a vacuum table keeps holding the parts).
- **Stop and alarms:** GRBL's reset turns everything off, the vacuum table too. The end card after a Stop says "Vacuum table off: the parts are free" when a `vacuumTable` pin is set, and offers its toggle.
- **Lost connection and recovery:** a reconnect resets the board (outputs off); the recovery lead-in restores `M7`/`M8` from the line's parsed state (already built, RC2).
- **Virtual machine:** the emulator tracks `M7`/`M8`/`M9` and the real-time toggles, reports `A:F`/`A:M`, answers `error:20` to `M7` when its `$I` options lack `M`, and turns both off at reset and `M2`/`M30` ([grbl.md § Virtual machine](../architecture/grbl.md#virtual-machine-task-38) amendment).

## Builds on

- Post: [`src/core/post/grbl/post.ts`](../../src/core/post/grbl/post.ts) (spindle and tool-change emission), golden tests unchanged without outputs.
- Resume state: `Coolant` in [`src/core/run/recovery.ts`](../../src/core/run/recovery.ts) and the journal's `coolant` (RC2).
- Hold spindle toggle (DF243), machine library form, cutting presets (PW12), pass panel (PW).

## Slices and effort

Overall **S–M** (2 slices).

| Slice | Scope                                                                                             | Effort |
| ----- | ------------------------------------------------------------------------------------------------- | ------ |
| CO1   | Machine `outputs`, `$I` check, post rules, per-pass switch with preset defaults, emulator support | S–M    |
| CO2   | Run: status `A:`, manual toggles (line and real-time), hold and Stop behaviour, end-card note     | S      |

## Open questions

| Id   | Question                                                | Options                                                                                                                                      | Recommendation                                                                                       |
| ---- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| COQ1 | What do the user's outputs drive?                       | Ask: flood pin, mist pin (and whether GRBL has `ENABLE_M7`)                                                                                  | Ask once; until then defaults `none`, so nothing changes                                             |
| COQ2 | Granularity of the on/off choice                        | (a) per pass, default from the cutting preset; (b) per tool; (c) per operation                                                               | **(a):** the pass is the machining unit; the preset carries the material's habit (air for aluminium) |
| COQ3 | `M9` switches both pins off                             | (a) `M9` + the `program` pin again on the next line; (b) a `pass` device stays on to the end once used when the other pin is `program` scope | **(a):** the gap is a few ms at a sync; (b) if the user's vacuum relay chatters                      |
| COQ4 | Dust extraction during tool changes                     | (a) stays on (program scope); (b) off during the change                                                                                      | **(a):** fewer relay cycles; the user can toggle it in the dialog                                    |
| COQ5 | Feed hold                                               | (a) outputs as GRBL leaves them, `pass` devices off with "Spindle off"; (b) all off at every hold                                            | **(a):** a vacuum table must keep holding; air keeps clearing chips while the user looks             |
| COQ6 | Run toggles during a run                                | (a) real-time toggles `0xA0`/`0xA1` allowed in Run and Hold; (b) Idle only                                                                   | **(a):** turning air on mid-cut when chips pack is the main use                                      |
| COQ7 | Vacuum table off after Stop                             | (a) say so and offer the toggle; (b) switch it back on automatically after the reset                                                         | **(a):** DFYOM never switches outputs on by itself outside a program                                 |
| COQ8 | Files ([DF93](run.md#run-an-external-g-code-file-df93)) | (a) stream their `M7`/`M8`/`M9` as written (today); (b) map them through the machine setting                                                 | **(a):** a file's author decided; the pre-flight lists the outputs it uses                           |
