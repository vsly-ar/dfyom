# Run: air pass (dry run above the stock)

Status: accepted (2026-12-13: the user took every recommendation; drafted 2026-12-09, from the feature research of 2026-12-09, candidate 7, backlog B13; **built**: AP1 2026-12-13 ([Implementation (AP1)](#implementation-ap1)), AP2 2026-12-14 ([Implementation (AP2)](#implementation-ap2)); where an implementation section differs from the design above it, it wins; decisions [APQ1–APQ9](#open-questions)) · Run: [run.md](run.md) ("Not yet: dry run", [§ Run an external G-code file](run.md#run-an-external-g-code-file-df93), D8) · Safety: [run.md § Safety](run.md#safety) · Today's manual air pass: [safe-links.md](safe-links.md) Q105 (Z0 set 30 mm up by hand) · Program transforms of the same kind: [run-surface.md § Following the map](run-surface.md#following-the-map), [run-recovery.md § Start from a line](run-recovery.md#start-from-a-line) · Terms: [Air pass](../glossary.md)

Before the first real cut of a program, the user wants to watch it run in the air: the tool follows every move a set height above the stock, spindle off, so a wrong zero, a clamp in the way or a move past the travel shows without cutting anything. Today the user does it by hand: zero Z 30 mm above the stock, run, re-zero, run again (Q105). That is error-prone: forgetting to re-zero cuts 30 mm too high, re-zeroing wrong cuts too deep.

## Summary

- The pre-flight (**Start run?**) gets a choice **Cut | Air pass**. Air pass runs the same program with **every Z raised by a lift**, spindle and coolant off. When it ends, **Start the cut** opens the pre-flight again with Cut chosen.
- **The work offset is never touched.** No `G10`, no `G92` (both stay off the streamed program, [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine)): the host streams a **transformed program** whose Z words carry the lift, as the surface-map follow and the resume lead-in already transform a program before streaming. So nothing must be restored after a Stop, an alarm, a lost connection or a crash, and a forgotten re-zero cannot happen.
- Every gate of a real run applies, to the lifted program (homing, `$$` match, work zero re-read, **soft-limit check on the lifted Z**).

## The lifted program

- **Plans:** the export takes `airPass: { lift }` (`ExportInput`, beside `heightMap` and `resumeFrom` in [`src/core/post/export.ts`](../../src/core/post/export.ts)). Every Z position in the work frame gets `+ lift`: feeds, rapids, arcs (helix ends), the tool-change retract `G0 Z<clearanceZ>`. `G53` moves (the tool-change lift, DF169) are machine coordinates and stay as they are.
- **Spindle and outputs off:** no `M3`/`M4`, no spin-up dwell, no coolant `M7`/`M8` ([coolant-outputs.md](coolant-outputs.md)); a hand-switched spindle's "Set spindle" pauses are left out. The post's rule "no feed move with the spindle off" is lifted for air passes only.
- **Files** ([§ Files](#files-ap2)) ([DF93](run.md#run-an-external-g-code-file-df93)): the prepared file's Z words in `G90` moves get `+ lift`; `G91` Z words (relative) and `G53` lines are unchanged; `M3`/`M4`/`M7`/`M8` are dropped and `S` words kept (harmless). The gCode panel shows the lines as streamed, each lifted Z marked.
- **Headroom:** a lifted Z above the travel top (soft limit, [grbl.md § Z headroom](../architecture/grbl.md#z-headroom-hardening-df68)) is **clamped** to the top less 1 mm when it is a rapid or a retract above the stock (links and clearances only move closer to the top); the pre-flight says "n retracts lowered to the Z top". A **cutting** move (any move below the stock top in the original) that does not fit refuses the air pass (`run.state`, rule `airPassNoRoom`) with the largest lift that fits.

## The lift

- **Default:** the lift that puts the **deepest point** of the program `airGap` above the **stock top** of the setup (work frame): `lift = stockTop − minZ + airGap`, `airGap` 2 mm / 0.08″ by default. For 18 mm plywood zeroed on top with 0.5 mm breakthrough that is 20.5 mm: the whole program runs at least 2 mm over the stock.
- **Files** (no stock known): the stock top is taken as work Z 0 unless the user types it (a field in the pre-flight); the default lift is `−minZ + airGap`.
- **Editable** in the pre-flight (≥ 0). A lift below the default shows the warning "The tool goes n mm into the stock top" and needs the confirm box ticked (a deliberate "touch the surface" pass for a V-bit).
- **Clamps** are above the stock top: the program's own links already clear them ([workholding.md](workholding.md)); lifted, they clear them by more.

## Safety

| Event                                | Behaviour                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stop, reset, alarm                   | As any run ([§ 1](run.md#1-emergency-stop-stop-and-reset)); the work offset was never changed, so nothing to restore                                                                             |
| Lost connection, crash               | As any run ([§ 6](run.md#6-lost-connection-disconnect-and-reconnect)); nothing is offered to resume; **Start at** a line runs the rest as another air pass ([§ From a line](#from-a-line-ap2))   |
| Tool change                          | The dialog as usual, with an extra **Keep this tool** button (air pass only): continue with the tool in the spindle and its Z zero, where that is safe ([§ Keep this tool](#keep-this-tool-ap2)) |
| Spindle                              | Never started by the program; the Spindle tab refuses during a run, as always                                                                                                                    |
| Feed hold, overrides                 | Unchanged; feed override up to 200 % to watch it faster ([APQ4](#open-questions))                                                                                                                |
| Cut state, `lastRun`, section resume | An air pass marks nothing cut ([cut-state.md](cut-state.md)), does not set `lastRun` and does not clear it                                                                                       |
| Surface map follow                   | Allowed together: the map's dz first, then the lift ([run-surface.md](run-surface.md#following-the-map))                                                                                         |
| Agents                               | `run.job.start { airPass }` follows the same policy as a run: refused for agents on a real connection (Q50), allowed on the virtual machine                                                      |

**Amendment to [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine)** (on acceptance): "Stream a program it did not export" gains the air pass: a plan's program exported with a lift, or an external file streamed with its Z words lifted and spindle and coolant words dropped. Neither writes `G10` or `G92`.

## Simulation and practice

- On the virtual machine and in **Simulate** ([run-simulation.md](run-simulation.md)) the air pass is the same code path: the simulated stock is not touched (the tool stays above it), and the run shows where the tool would go. It is a good first exercise of a new program even without a machine.
- The Run viewport draws the lifted toolpath as streamed (rapids and feeds as usual) and the original one dimmed below it, so the user compares the tool's position with the cut it stands for.

## UI (sketch)

Pre-flight: a segmented control **Cut | Air pass** above the checks; Air pass shows "Lift 20.5 mm · lowest point 2 mm over the stock" with an edit field and the (i) tip. Primary button "Start air pass". The run's status strip reads "Air pass" in the info tone, never the warning tone. At the end: the end card with **Start the cut** (opens the pre-flight, Cut chosen, all checks again).

## Agent API

`run.job.check` / `run.job.start` take `airPass?: { lift?: Length, stockTop?: Length }` (default lift when absent); `run.job.check` answers the resolved lift, the lowest point's gap and the clamped retracts. `RunStatus.job.airPass` while it runs.

## Implementation (AP1)

Answers to the safety questions, checked against the code of 2026-12-13. Code: the transform [`src/core/post/air-pass.ts`](../../src/core/post/air-pass.ts), used by `exportProgram`; the run job [`src/core/run/job.ts`](../../src/core/run/job.ts); what main keeps [`src/core/run/host/client.ts`](../../src/core/run/host/client.ts).

### Program

- **Order:** toolpaths → program → surface map → **lift** → post. Drill cycles are expanded first. Blocks are lifted, not text, so arcs and helices keep their shape (Z is linear along them).
- **Stock top:** Z0 of the setup; on a tilted setup its highest point (`tilt.top`); with a followed map plus the largest height difference of the map, so the gap holds over a high spot.
- **Lowered retracts:** every point becomes `max(z, min(z + lift, top))`. It is never below its original height, at any point of a line or helix, so what the original clears the lifted one clears. The stock top plus the lift must fit under `top`, so nothing at or below the stock top is ever lowered, and at the default lift no move comes closer to the stock than the gap. Else the air pass is refused: `run.airPass`, rule `airPassNoRoom`, with the largest lift that fits.
- **`top`** is the machine top ([`machineTopZ`](../../src/core/run/goto.ts)) less 1 mm at the live work zero. A later tool has another zero: its room is estimated from the stickouts and, for a Z reference off the top face, the depth of that face (the operator may touch the uncut surface). The estimate is not trusted: **Continue** at a tool change checks the highest Z up to the next one against the new work zero, and refuses (`airPassNoRoom`).
- **Spindle:** no `M3`/`M4`, dwell, speed pause or coolant. `M5` follows the modes at the start and after every tool change, before any move: a spindle started by hand would otherwise keep turning. A hand-switched spindle has no command: the pre-flight says to switch it off.
- **Z reference on a floor an operation would have cut:** kept as planned. The floor is not there yet; touching the uncut surface instead only puts the tool higher.
- `G53` lines are unchanged. Tiles, setups and surface maps work as for a cut. `plan.export` has no air pass: a lifted file on a disk could be mistaken for the program.

### The lift, narrower than the design

Below the default lift the start needs `lowLift: true` (the confirm box). A lift that takes the tool more than **1 mm into the stock** is refused (rule `airPassTooLow`): the spindle is off, so a deeper plunge breaks the tool.

### Checks

| Check                                                                                             | Program                                                            |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Material, links, workholding, holder, depth of a start, Z order, travel, reach, Z headroom, feeds | Original; a refusal refuses the air pass too                       |
| Soft limits, tool-change height, work area                                                        | Lifted: blocks. Original: shown as "The cut", does not block       |
| Stock changed and other warnings                                                                  | As for a cut                                                       |
| Homed, Idle, `$$`, plan status, alignment confirmed, work zero re-read                            | As for a cut                                                       |
| Same piece or new piece ([DF694](run-operations.md#the-same-piece-or-a-new-one-hardening-df694))  | Not asked: nothing is taken from the record or added. The cut asks |

**Start the cut** opens the pre-flight, which checks everything again.

### No trace

- `startJob` keeps `lastRun`, the operation record, the run record and the journal of the last cut untouched, and makes none for the air pass. **Departure:** no journal flag. The journal holds one run, so an air pass would overwrite the last cut's, and AP1 has no recovery that reads it.
- After a Stop, an alarm, a crash or a lost connection nothing is offered for the air pass. What the last cut offered before it is still offered. "The machine lost power" after an air pass only forgets the homing.
- The result has no `next`: the simulated stock is not turned and no setup change opens. No "already cut" offer.
- **The tool left in the spindle:** after an air pass that waited at a tool change, the spindle holds a later tool and G54 Z is that tool's. The next plan run therefore waits at its first tool, as after a cut, also after an app restart ([run.md § The tool in the spindle](run.md#the-tool-in-the-spindle-hardening-df712)).
- **The virtual machine** lays the stock lower than before (`laidTopZ` in [`plan-setup.ts`](../../src/core/run/sim/plan-setup.ts)): with the up face 5 mm under the Z top no program cutting through the stock had room for its air pass.

### Refused

`run.job.start`/`check { airPass }` with `from`, `untilOperationEnd` or `keepTool`: `input.malformed`, rule `airPassWhole`; `airPass.stockTop` for a plan: rule `airPassStockTop`. `run.job.skip` during an air pass: `run.state`, rule `airPass`.

### UI

Code: [`AirPass.tsx`](../../src/renderer/src/modes/run/AirPass.tsx), the choice and the job's kind in [`run-store.ts`](../../src/renderer/src/modes/run/run-store.ts).

- **Cut | Air pass** is shown for every start but a resume. Cut is always preselected, also for a plan that never ran on this machine (APQ7, the user's decision, DF1223).
- Under it the lift (project unit; empty: the default), the lowest point over the stock, the retracts lowered and the spindle: "Spindle off", or for a hand-switched one the warning chip "Switch the spindle off by hand". A low lift shows "Low lift" with the confirm box that gates the start; another lift asks again. What the cut would be refused for is listed as "The cut does not fit" and does not block.
- The primary button reads **Start air pass** ("Finalize and start air pass" for a draft on a real machine) and is enabled only by a check of the same kind: a cut's check never lets an air pass start, nor the reverse.
- While it runs: the chip **Air pass** beside the state badge in every state (moving, held, waiting), "Air pass · Z +n" in the Run section, "Air pass" where a cut reads "Cutting" (operation card, gCode panel), "Passed" where a cut reads "Done", and the tool-change dialog's title and cards say the spindle stays off. "Stop and start next" is hidden. Always the info tone.
- The end: **Air pass complete** with **Start the cut** in place of Start run: the pre-flight with Cut chosen, everything checked again. Stopped or failed: "Air pass stopped" / "Air pass failed". "Resume from…" of an earlier cut is hidden in the Run section and the failure dialog until the next run, since it would read as resuming the air pass; that cut's row in the list keeps its own entry.
- The 3D view shows nothing as cut when it ends; what it draws: [§ UI (AP2)](#ui-ap2).
- A setup change that waits keeps waiting through an air pass. It starts the next setup's cut directly, as before: no air pass there yet ([hardening](../plans/hardening.md), DF711).

### Tests

- The streamed lines, read by an independent reader ([`air-pass.fixture.ts`](../../src/core/post/air-pass.fixture.ts)) against the plan's normal export: [`air-pass.test.ts`](../../src/core/post/air-pass.test.ts).
- No trace, spindle, tool changes, checks and refusals through the commands, virtual and loopback serial: [`commands.air-pass.test.ts`](../../src/core/run/commands.air-pass.test.ts).
- The window: [`RunAirPass.test.tsx`](../../src/renderer/src/modes/run/RunAirPass.test.tsx); the whole flow: [`run-air-pass.e2e.ts`](../../e2e/run-air-pass.e2e.ts).

## Implementation (AP2)

2026-12-14. Code: the file transform [`src/core/run/air-pass-file.ts`](../../src/core/run/air-pass-file.ts), the job [`src/core/run/job.ts`](../../src/core/run/job.ts), what main keeps and checks [`src/core/run/host/client.ts`](../../src/core/run/host/client.ts).

### Files (AP2)

- **Line for line.** The raised file has the same line numbers as the file, so sections, tool changes and "Start at" mean the same in both. A raised Z is written anew, rounded up; everything else of a line stays as read. `run.job.start` streams it, `run.job.check` answers it and the gCode panel marks every raised Z (`RunProgram.lifted`).
- **Absolute Z (`G90`)** gets the lift, lowered to the machine top less 1 mm as for a plan, never below its original height. **Relative Z (`G91`)** stays, and only where the tool is known to be exactly the lift higher than the file has it. After a lowered retract, a `G53` Z or a tool change that is not so, and the file is refused (`airPassRelative`).
- **Spindle and coolant:** `M3`, `M4`, `M7`, `M8` become `M5` and `M9`, which also come first at the start and after every wait, before any move. `S` words stay.
- **Nothing goes lower than the stock top plus the gap.** The raised program is read again with the controller's own parser from the machine's position, `G53` moves included. Refused with the line (`run.airPass`): a move lower than that (`airPassBelow`), a move across before the tool is up (`airPassStart`), a move before `G20`/`G21` (`airPassUnits`), a line it cannot read or that would be too long for GRBL (`airPassLine`).
- **At a tool change** the next tool's zero and height are not known beforehand. **Continue** checks them: room under the machine top (`airPassNoRoom`), high enough when the file moves across before it gives a Z (`airPassRaise`), and its `G53` heights over the stock at this zero (`airPassMachineLow`). Refused, the run keeps waiting.
- **Stock top:** a field in the pre-flight and `airPass.stockTop` (mm above the work zero, default 0, for a tilted setup [what the file says](#zeros-on-other-surfaces-df1557)), kept while the file is open. Cut is preselected, as for a plan; the stock top is for the user to say.

### Zeros on other surfaces (DF1557)

A file DFYOM exported may zero a tool on a surface below the stock top (`Z0 for tool 2: … below the stock top`, [z-reference.md](z-reference.md#exported-gcode)). Its Z then count from that surface, so an air pass that took every Z0 for the stock top left the tool in the stock by the surface's depth.

- **One lift, counted from the stock top:** the deepest point is found over all tools with each one's level added, and the gap, the machine top and the checks at Continue are held against the stock top seen from that tool's zero (`zeroLevels`).
- **The stock top field** counts from the zero of a tool zeroed on the stock top.
- **Keep this tool** follows the plan's rule: not offered with the zero on a lower surface than the next tool's, nor at a first wait.
- **A tilted setup** has its Z0 on the plane, with stock above it. Its height comes from the file's own header (`fileStockTop`): the `Raw stock: … above the plane` line, else `Z0 on the plane: … below the stock's highest point`, which stands alone only when that is the whole height. The height that earlier cuts left is never used here: it may be too small, which is safe for setting Z0 and not for passing over the stock. The height shows in the Stock top field and can be changed there. A tilted file that does not say it is refused until the stock top is entered (`run.airPass`, rule `airPassStockHeight`).
- **A level that cannot be read** refuses the file before anything is lifted ([DF1552](z-reference.md#a-long-surface-name-df1552)).
- A file without such lines is raised as before.

### From a line (AP2)

- "Start at" (operation or line) works in an air pass of a plan or a file, always to the program's end ("Then" is hidden). The resumed program is the **raised** one; its hash is the raised program's. For a plan, changing the kind or the lift goes back to Beginning, since the lines are another program's; a file keeps the line.
- The lead-in switches nothing on: `M5 M9` after its tool wait, no spin-up. What a cut must prove first (earlier operations finished, same piece) is not asked: nothing is cut.
- **Recovery** offers nothing for an air pass that stopped. Its rest is run by starting another one at a line.

### Keep this tool (AP2)

`run.job.continue { keepTool: true }`; `job.mayKeepTool` says where it is offered, else it is refused (`run.state`, rule `keepTool`).

- The live Z zero belongs to the tool in the spindle. A plan's next tool may be planned to touch **another surface**. With the zero on a lower surface every Z would be too low: not offered. With it on a higher one everything runs that much higher: allowed, and checked against the machine top. `job.airPass.raised` says how much.
- Not offered at a plan's first wait (nobody vouches for the zero) nor at the wait in the lead-in of a start at a line. A file without `Z0 for tool` lines has one zero for all tools: offered at every wait; one with them follows the rule above ([DF1557](#zeros-on-other-surfaces-df1557)).
- The known tool in the spindle stays what it was ([run.md § The tool in the spindle](run.md#the-tool-in-the-spindle-hardening-df712)), so the cut after it asks for the right one. The 3D view draws the program's tool, not the one kept.

### UI (AP2)

- **Viewport:** with Air pass chosen and while one runs, the raised path is drawn as it will run (lowered retracts included), the original dimmed under it. Progress follows the raised one.
- **End of a file's air pass:** "Start the cut", as for a plan.

### Tests (AP2)

[`air-pass-file.test.ts`](../../src/core/run/air-pass-file.test.ts) (the transform and each refusal), [`commands.air-pass.test.ts`](../../src/core/run/commands.air-pass.test.ts) (streamed files, from a line, Keep, Continue), [`air-pass-replay.test.ts`](../../src/core/run/air-pass-replay.test.ts) (exported files raised and replayed on the stock: nothing cut), [`RunAirPass.test.tsx`](../../src/renderer/src/modes/run/RunAirPass.test.tsx), [`run-air-pass.e2e.ts`](../../e2e/run-air-pass.e2e.ts).

## Builds on

- Program transforms before streaming: `ExportInput.heightMap` and `resumeFrom` ([`src/core/post/export.ts`](../../src/core/post/export.ts), [`src/core/post/plan-export.ts`](../../src/core/post/plan-export.ts)), the file analysis [`src/core/run/gcode-file-analysis.ts`](../../src/core/run/gcode-file-analysis.ts).
- Run gates and pre-flight: [`src/core/run/job.ts`](../../src/core/run/job.ts), the soft-limit check, the journal [`src/core/run/journal.ts`](../../src/core/run/journal.ts).
- Tool-change dialog ([run.md § Tool and setup change dialogs](run.md#tool-and-setup-change-dialogs-df206)).

## Slices and effort

Overall **M** (2 slices).

| Slice | Scope                                                                                                                                                  | Effort |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| AP1   | **Built.** Plans: `airPass` in the export (lift, spindle off, clamp), the gates on the lifted program, pre-flight choice, status, end card, agent args | M      |
| AP2   | **Built.** Files, Keep this tool, recovery as air pass, dimmed original in the viewport                                                                | S–M    |

## Open questions

Answered 2026-12-13: the user took the recommendation of every row.

| Id   | Question                                    | Options                                                                                                                            | Recommendation                                                                                                                                                |
| ---- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| APQ1 | How to raise the program                    | (a) host-side Z transform of the streamed program; (b) a temporary `G10 L20` work offset, restored after; (c) GRBL check mode `$C` | **(a):** no state on the controller to restore after a Stop, alarm or crash; `G92`/`G10` stay out of programs; (c) moves nothing, so it finds no clamp        |
| APQ2 | Default lift                                | (a) deepest point 2 mm over the stock top; (b) a fixed 30 mm (Q105's habit)                                                        | **(a):** always enough and as low as possible, so clamps and the Z top are tested close to the real path; 30 mm often hits the Z top on a 3020                |
| APQ3 | Retracts above the travel top               | (a) clamp them to the top; (b) refuse the air pass                                                                                 | **(a)** for rapids and retracts above the stock (shown); refuse only when a cutting move does not fit                                                         |
| APQ4 | Speed                                       | (a) programmed feeds, override as usual; (b) a faster "air feed" by default                                                        | **(a):** the point is to see the real motion; the feed override covers impatience                                                                             |
| APQ5 | Spindle during the air pass                 | (a) off, always; (b) a switch "Spindle on" for sound and realism                                                                   | **(a):** quieter and safe for hands near the tool; the Spindle tab still starts it by hand                                                                    |
| APQ6 | Tool changes                                | (a) full dialog plus Keep this tool; (b) skip them silently                                                                        | **(a):** the air pass also rehearses the tool changes; Keep saves time                                                                                        |
| APQ7 | Offer it automatically                      | (a) the pre-flight preselects Air pass for a plan never run on this machine (no `lastRun` of it); (b) always Cut                   | (a) until DF1223: matches Q105's "air pass once, then the virtual machine checks carry it". **(b) since 2026-12-22, by the user:** less friction at the start |
| APQ8 | Files                                       | (a) in AP2 with `G91` Z untouched; (b) refuse files that use `G91`                                                                 | **(a):** relative moves start from a lifted point and stay lifted                                                                                             |
| APQ9 | Air pass of quick cuts and calibration cuts | (a) no; (b) yes                                                                                                                    | **(a):** they are short and generated at the live zero; add when asked                                                                                        |
