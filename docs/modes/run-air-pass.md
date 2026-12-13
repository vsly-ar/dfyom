# Run: air pass (dry run above the stock)

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 7, backlog B13; not built yet; decisions [APQ1–APQ9](#open-questions)) · Run: [run.md](run.md) ("Not yet: dry run", [§ Run an external G-code file](run.md#run-an-external-g-code-file-df93), D8) · Safety: [run.md § Safety](run.md#safety) · Today's manual air pass: [safe-links.md](safe-links.md) Q105 (Z0 set 30 mm up by hand) · Program transforms of the same kind: [run-surface.md § Following the map](run-surface.md#following-the-map), [run-recovery.md § Start from a line](run-recovery.md#start-from-a-line) · Terms: [Air pass](../glossary.md)

Before the first real cut of a program, the user wants to watch it run in the air: the tool follows every move a set height above the stock, spindle off, so a wrong zero, a clamp in the way or a move past the travel shows without cutting anything. Today the user does it by hand: zero Z 30 mm above the stock, run, re-zero, run again (Q105). That is error-prone: forgetting to re-zero cuts 30 mm too high, re-zeroing wrong cuts too deep.

## Summary

- The pre-flight (**Start run?**) gets a choice **Cut | Air pass**. Air pass runs the same program with **every Z raised by a lift**, spindle and coolant off. When it ends, **Start the cut** opens the pre-flight again with Cut chosen.
- **The work offset is never touched.** No `G10`, no `G92` (both stay off the streamed program, [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine)): the host streams a **transformed program** whose Z words carry the lift, as the surface-map follow and the resume lead-in already transform a program before streaming. So nothing must be restored after a Stop, an alarm, a lost connection or a crash, and a forgotten re-zero cannot happen.
- Every gate of a real run applies, to the lifted program (homing, `$$` match, work zero re-read, **soft-limit check on the lifted Z**).

## The lifted program

- **Plans:** the export takes `airPass: { lift }` (`ExportInput`, beside `heightMap` and `resumeFrom` in [`src/core/post/export.ts`](../../src/core/post/export.ts)). Every Z position in the work frame gets `+ lift`: feeds, rapids, arcs (helix ends), the tool-change retract `G0 Z<clearanceZ>`. `G53` moves (the tool-change lift, DF169) are machine coordinates and stay as they are.
- **Spindle and outputs off:** no `M3`/`M4`, no spin-up dwell, no coolant `M7`/`M8` ([coolant-outputs.md](coolant-outputs.md)); a hand-switched spindle's "Set spindle" pauses are left out. The post's rule "no feed move with the spindle off" is lifted for air passes only.
- **Files** ([DF93](run.md#run-an-external-g-code-file-df93)): the prepared file's Z words in `G90` moves get `+ lift`; `G91` Z words (relative) and `G53` lines are unchanged; `M3`/`M4`/`M7`/`M8` are dropped and `S` words kept (harmless). The gCode panel shows the lines as streamed, each lifted Z marked.
- **Headroom:** a lifted Z above the travel top (soft limit, [grbl.md § Z headroom](../architecture/grbl.md#z-headroom-hardening-df68)) is **clamped** to the top less 1 mm when it is a rapid or a retract above the stock (links and clearances only move closer to the top); the pre-flight says "n retracts lowered to the Z top". A **cutting** move (any move below the stock top in the original) that does not fit refuses the air pass (`run.state`, rule `airPassNoRoom`) with the largest lift that fits.

## The lift

- **Default:** the lift that puts the **deepest point** of the program `airGap` above the **stock top** of the setup (work frame): `lift = stockTop − minZ + airGap`, `airGap` 2 mm / 0.08″ by default. For 18 mm plywood zeroed on top with 0.5 mm breakthrough that is 20.5 mm: the whole program runs at least 2 mm over the stock.
- **Files** (no stock known): the stock top is taken as work Z 0 unless the user types it (a field in the pre-flight); the default lift is `−minZ + airGap`.
- **Editable** in the pre-flight (≥ 0). A lift below the default shows the warning "The tool goes n mm into the stock top" and needs the confirm box ticked (a deliberate "touch the surface" pass for a V-bit).
- **Clamps** are above the stock top: the program's own links already clear them ([workholding.md](workholding.md)); lifted, they clear them by more.

## Safety

| Event                                | Behaviour                                                                                                                                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop, reset, alarm                   | As any run ([§ 1](run.md#1-emergency-stop-stop-and-reset)); the work offset was never changed, so nothing to restore                                                                                           |
| Lost connection, crash               | As any run ([§ 6](run.md#6-lost-connection-disconnect-and-reconnect)); recovery offers **Start from a line** only as another air pass (the journal marks the run `airPass`)                                    |
| Tool change                          | The dialog as usual; an extra **Keep this tool** button (air pass only): continue with the tool in the spindle and its Z zero. Safe: the lifted program refers to the zero of the tool actually in the spindle |
| Spindle                              | Never started by the program. The Spindle tab may start it by hand (a user choice, as during any run)                                                                                                          |
| Feed hold, overrides                 | Unchanged; feed override up to 200 % to watch it faster ([APQ4](#open-questions))                                                                                                                              |
| Cut state, `lastRun`, section resume | An air pass marks nothing cut ([cut-state.md](cut-state.md)), does not set `lastRun` and does not clear it                                                                                                     |
| Surface map follow                   | Allowed together: the map's dz first, then the lift ([run-surface.md](run-surface.md#following-the-map))                                                                                                       |
| Agents                               | `run.job.start { airPass }` follows the same policy as a run: refused for agents on a real connection (Q50), allowed on the virtual machine                                                                    |

**Amendment to [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine)** (on acceptance): "Stream a program it did not export" gains the air pass: a plan's program exported with a lift, or an external file streamed with its Z words lifted and spindle and coolant words dropped. Neither writes `G10` or `G92`.

## Simulation and practice

- On the virtual machine and in **Simulate** ([run-simulation.md](run-simulation.md)) the air pass is the same code path: the simulated stock is not touched (the tool stays above it), and the run shows where the tool would go. It is a good first exercise of a new program even without a machine.
- The Run viewport draws the lifted toolpath as streamed (rapids and feeds as usual) and the original one dimmed below it, so the user compares the tool's position with the cut it stands for.

## UI (sketch)

Pre-flight: a segmented control **Cut | Air pass** above the checks; Air pass shows "Lift 20.5 mm · lowest point 2 mm over the stock" with an edit field and the (i) tip. Primary button "Start air pass". The run's status strip reads "Air pass" in the info tone, never the warning tone. At the end: the end card with **Start the cut** (opens the pre-flight, Cut chosen, all checks again).

## Agent API

`run.job.check` / `run.job.start` take `airPass?: { lift?: Length, stockTop?: Length }` (default lift when absent); `run.job.check` answers the resolved lift, the lowest point's gap and the clamped retracts. `RunStatus.job.airPass` while it runs.

## Builds on

- Program transforms before streaming: `ExportInput.heightMap` and `resumeFrom` ([`src/core/post/export.ts`](../../src/core/post/export.ts), [`src/core/post/plan-export.ts`](../../src/core/post/plan-export.ts)), the file analysis [`src/core/run/gcode-file-analysis.ts`](../../src/core/run/gcode-file-analysis.ts).
- Run gates and pre-flight: [`src/core/run/job.ts`](../../src/core/run/job.ts), the soft-limit check, the journal [`src/core/run/journal.ts`](../../src/core/run/journal.ts).
- Tool-change dialog ([run.md § Tool and setup change dialogs](run.md#tool-and-setup-change-dialogs-df206)).

## Slices and effort

Overall **M** (2 slices).

| Slice | Scope                                                                                                                                                     | Effort |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| AP1   | Plans: `airPass` in the export (lift, spindle off, clamp), the gates on the lifted program, pre-flight choice, status, end card, agent args, journal flag | M      |
| AP2   | Files, Keep this tool, recovery as air pass, dimmed original in the viewport                                                                              | S–M    |

## Open questions

Answered 2026-12-13: the user took the recommendation of every row.

| Id   | Question                                    | Options                                                                                                                            | Recommendation                                                                                                                                         |
| ---- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| APQ1 | How to raise the program                    | (a) host-side Z transform of the streamed program; (b) a temporary `G10 L20` work offset, restored after; (c) GRBL check mode `$C` | **(a):** no state on the controller to restore after a Stop, alarm or crash; `G92`/`G10` stay out of programs; (c) moves nothing, so it finds no clamp |
| APQ2 | Default lift                                | (a) deepest point 2 mm over the stock top; (b) a fixed 30 mm (Q105's habit)                                                        | **(a):** always enough and as low as possible, so clamps and the Z top are tested close to the real path; 30 mm often hits the Z top on a 3020         |
| APQ3 | Retracts above the travel top               | (a) clamp them to the top; (b) refuse the air pass                                                                                 | **(a)** for rapids and retracts above the stock (shown); refuse only when a cutting move does not fit                                                  |
| APQ4 | Speed                                       | (a) programmed feeds, override as usual; (b) a faster "air feed" by default                                                        | **(a):** the point is to see the real motion; the feed override covers impatience                                                                      |
| APQ5 | Spindle during the air pass                 | (a) off, always; (b) a switch "Spindle on" for sound and realism                                                                   | **(a):** quieter and safe for hands near the tool; the Spindle tab still starts it by hand                                                             |
| APQ6 | Tool changes                                | (a) full dialog plus Keep this tool; (b) skip them silently                                                                        | **(a):** the air pass also rehearses the tool changes; Keep saves time                                                                                 |
| APQ7 | Offer it automatically                      | (a) the pre-flight preselects Air pass for a plan never run on this machine (no `lastRun` of it); (b) always Cut                   | **(a):** matches Q105's "air pass once, then the virtual machine checks carry it"                                                                      |
| APQ8 | Files                                       | (a) in AP2 with `G91` Z untouched; (b) refuse files that use `G91`                                                                 | **(a):** relative moves start from a lifted point and stay lifted                                                                                      |
| APQ9 | Air pass of quick cuts and calibration cuts | (a) no; (b) yes                                                                                                                    | **(a):** they are short and generated at the live zero; add when asked                                                                                 |
