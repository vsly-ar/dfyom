# Proposal: run one operation or pass

Status: accepted (2026-12-20, accepted 2026-12-29 by delegation, the user can still change it; hardening [DF992](hardening.md#open-items), user TG #1129; [RNQ1–RNQ3](#questions-for-the-user) as recommended; nothing built; slices **RN-a** to **RN-f**) · Stage: 3 ([next.md](next.md)) · "Run this alone" by right click, recommended answers and the first slice: [proposal-run-screen.md § 5](proposal-run-screen.md#5-run-this-alone) · Run: [run.md](../modes/run.md), [run-air-pass.md](../modes/run-air-pass.md), [run-operations.md](../modes/run-operations.md), [run-recovery.md](../modes/run-recovery.md) · Z zero: [z-reference.md](../modes/z-reference.md) · Safety: [run.md § Safety](../modes/run.md#safety)

The user: "in the Run mode, please plan adding an ability to run just one operation or pass. As a mode when starting the Run, next to "Air pass", selecting which shows an operation list or dropdown (on the current setup only)". The likely use is cutting a badly finished pass again on the part that is still clamped.

**In short.** The pre-flight gets **Whole setup | One operation** beside **Cut | Air pass**, and a list of the setup's operations and passes to pick one from. The export makes a program of that operation or pass alone, with the re-entry a resume has today, and the program ends after it. Most of it exists. Three things stand in the way, and each would give a wrong cut or a wrong record if skipped:

1. **The surface the tool was zeroed on may be gone.** After a full run the stock top a tool was to touch may be faced away. Touching the lower surface instead cuts too deep by the difference ([§ Z zero](#the-tool-and-its-z-zero)).
2. **A finished run proves nothing today.** Once every operation is done, the record is read as "the next start may be a new piece", so cutting one again would be planned as if nothing before it were cut ([§ Earlier operations](#earlier-operations)).
3. **One pass done is not the operation done.** The run's end counts by operation and would offer a pocket as cut after its clearing alone ([§ The record](#the-record-afterwards)).

## What exists and is reused

| Piece                                | Where                                                                                                                                                                                  | Use here                                                                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Cut \| Air pass**                  | `RunKindChoice` in [`AirPass.tsx`](../../src/renderer/src/modes/run/AirPass.tsx), `PreflightDialog` in [`RunDialogs.tsx`](../../src/renderer/src/modes/run/RunDialogs.tsx)             | The new choice stands beside it. An air pass refuses `from` today (`airPassWhole`, [`job.ts`](../../src/core/run/job.ts))               |
| **Start at an operation or pass**    | `resumeFrom` in [`plan-export.ts`](../../src/core/post/plan-export.ts), the re-entry in [`export.ts`](../../src/core/post/export.ts) ([M5](../modes/run-machine.md#section-resume-m5)) | The safe start. It has no end: it always runs to the end of the setup                                                                   |
| **Start at a line, "Stop after"**    | `untilOperationEnd`, the lead-in and lead-out in [`recovery.ts`](../../src/core/run/recovery.ts) ([RO5](../modes/run-operations.md#implementation-ro5))                                | Already runs one operation in a roundabout way. Not the base: it cuts text lines, so nothing in them can be planned for the stock today |
| **Passes as units**                  | `machiningSections`, `sectionToolpath` in [`sections.ts`](../../src/core/plan/passes/sections.ts)                                                                                      | Takes one pass out of an operation and gives it an entry and exit                                                                       |
| **What is proven cut**               | [`earlier-cuts.ts`](../../src/core/run/earlier-cuts.ts), [DF691](../modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691)                                     | What must be cut before the chosen one                                                                                                  |
| **Same piece or new (DF694)**        | [`piece.ts`](../../src/core/run/piece.ts), [`PieceChoice.tsx`](../../src/renderer/src/modes/run/PieceChoice.tsx)                                                                       | Asked whenever the start counts on the record                                                                                           |
| **Already-cut offer (DF703)**        | [`cut-marks.ts`](../../src/core/run/cut-marks.ts) ([C2](../modes/cut-state.md#implementation-c2))                                                                                      | The offer after the run; real and simulated runs stay apart                                                                             |
| **Changed stock (DF702)**            | `plan.stockChanged`, [run.md § Plan checks](../modes/run.md#plan-checks-before-a-run-df292)                                                                                            | Shown as for any start                                                                                                                  |
| **Tools of the program**             | [`program-tools.ts`](../../src/core/plan/program-tools.ts), [`tool-runs.ts`](../../src/core/plan/tool-runs.ts)                                                                         | Tool numbers in the list stay those of the full program                                                                                 |
| **Tool in the spindle (DF712)**      | [`spindle-tool.ts`](../../src/core/run/spindle-tool.ts), [run.md](../modes/run.md#the-tool-in-the-spindle-hardening-df712)                                                             | Whether the right tool is known to be in                                                                                                |
| **Z reference per tool run**         | [`z-reference.ts`](../../src/core/plan/z-reference.ts); the host's `zeroLevel` ([notes](../modes/z-reference.md#implementation-notes-df69))                                            | Which surface Z0 is on, and which one the live zero was set on                                                                          |
| **Material, holder and soft limits** | [`material-check.ts`](../../src/core/plan/material-check.ts), `holderStockCheck` and `inStandingStock` in `plan-export.ts`, the [export checks](../architecture/grbl.md#export-checks) | Run on the one-operation program                                                                                                        |
| **The run's record**                 | [`operation-record.ts`](../../src/core/run/operation-record.ts), kept in the [journal](../modes/run-recovery.md#what-dfyom-keeps)                                                      | Says what is done, stopped or skipped                                                                                                   |

## The pre-flight

```text
 Run    [ Cut | Air pass ]      [ Whole setup | One operation ]  (i)

 ┌───────────────────────────────────────────────────────────────┐
 │ ○ Facing 1                T1 Flat 25      2:10   ✓ Done 15:02 │
 │ ○ Pocket 1                T2 Flat 6       6:40   ✓ Done 15:02 │
 │    ○ Clearing                             5:20   ✓            │
 │    ● Walls                                1:20   ✓            │
 │ ○ Drilling 1              T3 Drill 3.2    0:45   Not cut      │
 └───────────────────────────────────────────────────────────────┘

 Tool      T2 Flat 6 · 22 mm out
 Z zero    Facing 1 floor · 0.50 below the top                (i)
 Before    Facing 1, Clearing                                  ✓
 Piece     [ Same as the last run | New piece ]

                                      [ Cancel ]  [ Start Walls ]
```

- **A list, not a dropdown.** Tool, time and state decide the pick, and a closed dropdown hides them. About eight rows show, then it scrolls. Arrow keys move, Enter starts only when Start is enabled.
- **Rows** are Run's own pass rows ([run-operations.md](../modes/run-operations.md#summary)) of the current setup, in machining order. An operation with several passes has its own row (all its passes, in order) and its passes indented under it. An operation of one pass is one row. An operation whose passes stand apart in the [pass order](../glossary.md) is listed once, at its first pass.
- **State** comes from the record: Done with its time, Stopped 62 %, Skipped, Not cut. Without a record the column reads "–", never "Not cut", because nothing is known.
- **Not pickable,** shown muted: operations marked already cut in Design (they are in no program, [cut-state.md](../modes/cut-state.md#what-a-cut-operation-means-in-its-plan)) and laser marks (their zero and focus come from the cut before them).
- **One pick.** Several picks raise questions of order, of tool changes and of what stands between them, and the user asked for one. A second run answers the rest, since the record carries on.
- **Nothing is picked at first,** except when opened from a row of the operations list, by a new menu entry **Run only this…**.
- **Start at** and **Then** are hidden in this mode. Start reads "Start Walls", on a real machine "Start Walls on the machine".
- **The 3D view and gCode panel** show the one-operation program; the rest of the setup's toolpath is dimmed, as skipped lines are today.
- Words stay at label length; the sentences are behind each (i) ([ui.md](../conventions/ui.md), [info-tips.md](../conventions/info-tips.md)).
- The choice is not remembered: each pre-flight opens on Whole setup, so a later full run is never cut short by surprise.

## What is streamed

`ExportInput` and `PlanExportOptions` get **`only`** (a plan operation or a pass) beside `resumeFrom`. The export builds the setup as it does now, then streams only the chosen sections. The text of the full program is never cut up. Same plan, same toolpath: the chosen cut's feed moves are those of the full program unless an earlier operation is not proven ([DF691](../modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691)).

1. **Start:** header comments with "Only: Pocket 1 · Walls"; `G90 G94 G17 G21|G20`, `G54`; `M5`; `G53 G0 Z<top>` to the [tool-change height](../architecture/grbl.md#tool-change-position-hardening-df169). The first lift is in **machine** coordinates: the live Z zero may belong to another tool, so no move may use work Z before the wait.
2. **Tool:** to the touch-off spot, the tool-change marker and `M0`. This mode always waits at the tool, as a resume does.
3. **After the wait:** the modes again, up to the clearance height, coolant, `M3 S` and the spin-up dwell (a hand-switched spindle: its pause).
4. **Entry:** `G0 X Y` over the first point at the clearance height, then the operation's own approach, ramp or plunge.
5. **The cut**, then `G0 Z<clearance>`, `G53 G0 Z<top>`, `M5`, `M9`, `M30`.

Program pauses inside the choice stay, such as the one before a [skin pass](../modes/onion-skin.md#run). A chosen operation whose passes use two tools waits at the second one as usual. A followed [surface map](../modes/run-surface.md#following-the-map) applies as for any start.

### One pass out of an operation

Passes of one operation can link at depth: the walls may follow the clearing without lifting. `sectionToolpath` already cuts an operation at pass borders and adds a lift to the clearance height where the neighbour is left out. Two additions:

- **A border on both sides.** `machiningSections` splits at the start of one pass today (`splitAt`); `only` also splits after it.
- **An entry for every first move.** `enter` adds the descent only when the pass begins with a rapid. A pass that begins with a feed move (a link or ramp at depth) would be fed there in a slant from wherever the tool is. `only` gives such a pass its own entry: over its first point at the clearance height, rapid down to 1 mm above what stands there, then at the plunge feed to its start.

The column above that start must be empty. It is, when the passes before it are proven cut, and the material check reads it from the modelled stock. If it is not empty, the pass is refused and the message names the pass to run first. A pass is taken by type, so in a [clone group](../modes/run-operations.md#passes-cut-in-turns-df247) "Walls" is the walls of every copy, each entered from above.

## Safety

### What blocks and what warns

| Situation                                                                     | On screen                           | Effect                                                                              |
| ----------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| The record counts and the piece is not said                                   | Piece, the same one chosen          | None: New piece is one click away (DF694, DF1223)                                   |
| The cut would go deeper than planned, or a rapid would hit standing material  | "Not cut before: Facing 1"          | **Blocks** (DF691 rules, refusal `earlierUnfinished`)                               |
| An earlier operation not proven, but nothing goes deeper or collides          | "Facing 1 not known"                | Warns; the toolpath is planned with that material standing                          |
| No surface left to touch off on                                               | "No surface for Z zero"             | **Blocks**                                                                          |
| The planned surface is gone, another one is used                              | Z zero in the warning tone          | Warns, named again at the tool wait                                                 |
| Whether the surface still stands is not known (no record)                     | "Check surface"                     | Warns                                                                               |
| Z zero not set at the wait, or set on a lower surface than the program counts | Last card of the tool-change dialog | **Blocks Continue** ([below](#the-tool-and-its-z-zero))                             |
| The part may be loose: a cutout, a skin pass or a cut-off is done             | "Part held" checkbox                | **Blocks** until ticked                                                             |
| The choice itself frees the part while others are still to cut                | "Frees the part · 2 left"           | Warns                                                                               |
| X or Y zero differs from the last run's                                       | "X/Y zero moved"                    | Warns: a part clamped again has a new zero, rightly or not                          |
| Stock changed in Design since the plan (DF702)                                | "Stock changed"                     | Warns, as today                                                                     |
| Soft limits, work area, holder, travel                                        | As today                            | **Blocks**, as today                                                                |
| Not homed, not Idle, `$$` mismatch, plan not finalized (real machine)         | As today                            | **Blocks**, every rule of [run.md § 4](../modes/run.md#4-before-a-real-run-streams) |

There is no shortened path for a small job: one operation passes the same gates as a full run, and an agent may not start it on a real machine (Q50).

### The tool and its Z zero

A program's Z counts from the surface its tool touches, and that may differ per tool run. In the plan's order this is settled. Cutting one operation later is another moment: surfaces that existed then may be gone.

**Which surface.** The export finds the reference for the stock **as it is now**:

1. The surface the plan gives this tool run, when it still has a flat patch for the spot. If only the spot is gone, the spot moves on the same surface.
2. Else the [default rule](../modes/z-reference.md#default-rule) over what is left: the up face, the last facing's floor, then the largest floor. The program's Z shifts by that surface's level, as it does per tool run now.
3. Else refused.

Example: Facing 1 takes 0.5 mm off with T1 zeroed on the stock top. Cut again afterwards, T1 touches "Facing 1 floor, 0.50 below the top", and the program cuts at Z 0 instead of Z −0.5. Zeroed on that floor with the old program it would take another 0.5 mm.

**Two readings of the record.** To count on a cut being **made**, it must be proven: same piece, same cut key. To count on a surface **still standing**, the opposite must be safe: any operation the record of this piece has as done, stopped or running may have removed it, also one edited since. A stopped operation's floor is never used as a reference. With no record, nothing is known about later cuts: the plan's surface stays and the row reads "Check surface".

**At the wait.** The dialog names tool, surface and spot, as now. Continue is stricter than today, where a zero not set only warns:

- The tool is the known one, and the live zero is known to be on the program's surface and unchanged: "Z zero kept". Continue is free, so cutting the last operation again needs no new touch-off.
- Otherwise Z must be set or probed during the wait.
- A live zero on a **lower** surface than the program counts from never continues, because every move would be too deep. This is the rule **Keep this tool** has ([AP2](../modes/run-air-pass.md#keep-this-tool-ap2)).

After a reconnect the host takes the zero as being on the stock top without knowing it. For this mode that counts as not known.

**Soft limits in Z.** The check before a start does not cover Z past a tool wait, since the zero is set there ([export checks](../architecture/grbl.md#export-checks)), and here everything comes after the wait. So Continue checks the highest and lowest Z against the new zero, and refuses while the run keeps waiting, as an air pass does for its top.

### Earlier operations

The export already plans a start against what is proven cut and refuses what would go too deep. Two changes:

- **A finished run counts.** `earlierCuts` returns nothing when every operation of the setup's own record is done. For `only` it returns them, and Piece is always asked. A whole-setup start keeps today's rule.
- **Passes of the chosen operation count too.** Walls alone needs its clearing proven, by pass.

Where the record cannot prove it (a file or quick cut ran in between, another computer, a pass edited since), the start is refused wherever it would cut deeper. Marking the operation as already cut in Design works, but needs the plan rebuilt and finalized again. [RNQ1](#questions-for-the-user) asks whether a tick in the pre-flight may say it instead.

An edit to a finishing pass changes the cut key of its whole operation, so "new feed for the walls, then run only the walls" finds its own clearing unproven. RNQ1 (a) covers this. A key per pass would do it without a tick; left for later.

### Cutting it again

- **The same moves.** The program does not know or care that the material is gone; it runs in air or takes what the first cut left. It removes nothing new as long as zero and tool are the same. Nothing is trimmed or sped up for air.
- **What it can fix:** material left by deflection, a stopped or interrupted pass, a feed changed in Plan. **What it cannot:** a surface that is rough at the right depth, where the tool only brushes over it. [RNQ2](#questions-for-the-user) is about that case.
- **A new touch-off shows.** A few hundredths of difference in Z leave a step on a floor cut twice. The (i) of Z zero says so.
- **A changed design** (a deeper or wider pocket) is not this feature: [cutting only the difference](../modes/cut-state.md#cutting-only-the-difference-c4) plans that.

### Tabs, skin and cutouts

- **Tabs** stay: the toolpath lifts over them as before. Whether the user has cut them by hand is unknown, so a finished profile with tabs counts as holding the part, and the (i) says so.
- **Part held:** a checkbox gates Start when the record has a cutout without tabs, a skin pass or a cut-off line as done and no surface hold (tape, vacuum, glue) is modelled. A loose part is thrown by the cutter.
- **Skin pass alone** is a normal pick. It needs its profiles proven; else it is planned from the top in levels, as [onion-skin.md](../modes/onion-skin.md#run) has it.
- **A cutout picked early** is allowed and warned about: the operations left then have a part nobody holds.

### With Air pass

The two choices combine. The one-operation program is lifted like any other, spindle off, and leaves no trace in the record. It asks for neither piece nor earlier cuts, because it cuts nothing. The rule `airPassWhole` is lifted for `only` alone. Z zero works as for the cut, so the air pass tests the same touch-off. At its end **Start the cut** opens the pre-flight with the same pick and checks everything again. On a real machine the air pass is the suggested first step when the reference surface changed or X/Y moved, but it is never forced.

## The record afterwards

| Question                          | Answer                                                                                                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What counts as done               | Only the passes streamed. An operation is done when all its passes are                                                                                                                                                                              |
| The others                        | Keep their state. Never-run ones read skipped, as when a start leaves them out                                                                                                                                                                      |
| A first run with no record before | The record lists **every** pass of the setup, not only the one streamed; else it would read "all done"                                                                                                                                              |
| Cut again, then stopped           | Reads stopped, but its earlier proof stays (`stands`): the material was cut the first time. So later operations are not refused                                                                                                                     |
| Resume after a stop               | From the chosen operation's or pass's start, and again only that one. No stop line at first: the added entry and exit shift the lines, so they are not the full program's                                                                           |
| **Resume from…** of a stopped run | Still offered after a one-operation run in between, read from the record: the stopped run's rows and stop lines are carried                                                                                                                         |
| A later full run                  | Cuts everything, as today; it counts on nothing and skips nothing. To go on after the one operation: Start at the next one                                                                                                                          |
| Already-cut offer                 | Units whose passes the record has all done. `finishedOperations` counts whole operations at the end of a done run and must read passes here. Automatic marking ([DF248](../modes/cut-state.md#mark-as-cut-after-a-run-df248)) follows the same rule |
| Setup change                      | Opens only when the record now has every operation of the setup done. Cutting one again after the setup was complete does not open it                                                                                                               |
| New piece                         | Starts a new record, as DF694 does                                                                                                                                                                                                                  |
| Simulated stock                   | Stays as it is and takes the one cut. The virtual machine has its own record, so a practice run never proves anything on the real one, nor the other way round                                                                                      |
| Journal                           | Keeps `only`, so a crash offers the same one operation again and not the rest of the setup                                                                                                                                                          |

## Decisions

| Id  | Decision                                                                       | Why                                                                                         |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| RN1 | A new export of the chosen sections, not lines cut from the full program       | Z reference, entry and checks must fit the stock as it is now                               |
| RN2 | Exactly one operation or pass                                                  | The request; several need rules for what lies between them                                  |
| RN3 | Always wait at the tool                                                        | A resume does, and the operator is at the machine anyway; with a known zero it is one click |
| RN4 | Z must be set at the wait unless tool and surface are known                    | The wrong surface is the likeliest way to cut too deep here                                 |
| RN5 | Cutting again streams the full toolpath, with no air trimming                  | Trimming would trust the model exactly where the cut is in doubt                            |
| RN6 | Plans only; gCode files keep Start at and "Stop after"                         | A file has no passes, no Z reference and no proof of earlier cuts                           |
| RN7 | `run.job.start` / `run.job.check { only }`, refused with `from` and `fromLine` | One argument, no new tool; undescribed, within the [budget](../architecture/llm-api.md)     |

## Questions for the user

| #    | Question                                                                  | Options                                                                                                                                                                                               | Recommended                                                                                                       |
| ---- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| RNQ1 | DFYOM has no proof that the earlier operations were cut. May you say so?  | (a) yes: a box per operation in the pre-flight, "Cut in this piece", none ticked, for this start only; (b) no: only by marking them already cut in Design                                             | (a). It is your word, as the mark is, but needs no rebuilt plan. A wrong tick can plunge the tool into full stock |
| RNQ2 | Cutting a pass again for a better surface: same depth or a little deeper? | (a) the same moves; a new feed or depth is set in Plan; (b) also a field "Extra depth", 0 to 0.2 mm, for floors and facings, which makes the part that much thinner                                   | (a) first, (b) if the same moves turn out not to be enough                                                        |
| RNQ3 | Where does the choice go?                                                 | (a) a second switch beside Cut \| Air pass, so one operation can also run as an air pass; (b) a third button, Cut \| Air pass \| One operation, as you wrote it, without an air pass of one operation | (a)                                                                                                               |

## Slices

In order. A real machine gets the mode with RN-d, not before: RN-a to RN-c are its safety and have no button.

| Slice | Content                                                                                                                                                               | Tests                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RN-a  | `only` in the export: sections split on both sides, the entry for a pass that begins at depth, machine-coordinate first lift, safe end; existing checks on the result | `plan-export.test.ts`: for every operation and pass of the test part, the virtual machine's cutting moves equal the full program's; no work-Z move before the wait; a heightmap cut up to the pass shows an entry that removes nothing; walls without clearing refused; pockets that stay down, clones in turns, shared pass, drilling, inch. Full programs byte-equal |
| RN-b  | Z reference for the stock as it is; the live zero's surface known or not; Continue's rules and its Z check                                                            | `z-reference.test.ts`: top faced away, spot drilled away, nothing left, a stopped or edited later operation. Host and commands, virtual and loopback serial: Continue refused on a lower zero, without a zero, after a reconnect, past the travel                                                                                                                      |
| RN-c  | `run.job.start` / `check { only }`, the record: finished runs count, all passes listed, proof kept when cut again, done by pass, setup change, journal                | `earlier-cuts`, `operation-record`, `piece`, `cut-marks` tests; `commands.only.test.ts`: full run then one again; one alone on a new piece; a pass alone never offers its operation; stop, crash and resume; a later full run; real and virtual apart                                                                                                                  |
| RN-d  | The pre-flight: switch, list, facts, Part held, Run only this…; gCode panel and 3D view; help article                                                                 | Component tests with axe and keyboard; hidden e2e: full simulated run, Walls again, the record and the stock after it. Screens in light and dark                                                                                                                                                                                                                       |
| RN-e  | One operation as an air pass, Start the cut keeps the pick                                                                                                            | `commands.air-pass.test.ts`: lifted lines against the plain ones, spindle never on, no trace; e2e of air pass, then cut                                                                                                                                                                                                                                                |
| RN-f  | RNQ1 (a): the boxes. Not offered where the design's geometry changed since the recorded cut; the simulated stock is laid with the ticked cuts made                    | Ticked counts as proven for this start only and is not written to the record as done; none ticked refuses as before; changed geometry has no box                                                                                                                                                                                                                       |

After RN-e, a check on the user's machine: an air pass of one operation, then a light pass cut again on scrap, with the floor measured before and after.

## Not covered or not known

- Read from the code and docs, not run: no program was exported for this design.
- Whether a pass in today's generators ever begins with a feed move at depth was not measured; RN-a's test over all passes will show it. The entry is specified either way.
- How far a second touch-off differs from the first on the user's machine is unknown.
- DF987 (a rapid descent 0.3 mm beside standing stock) is fixed in every toolpath, so in these entries too ([safe-links.md § Beside the stock](../modes/safe-links.md#beside-the-stock-df987)); an entry RN-a adds after generation must keep the rule itself, and the material check reports one that does not.
- Later, if asked for: several picks, laser marks, a proof per pass, files.
