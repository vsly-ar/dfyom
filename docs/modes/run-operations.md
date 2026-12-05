# Run: operations in progress, stop and start the next

Status: draft (proposed 2026-12-05 for hardening [DF226](../plans/hardening.md#intake-user-feedback-goes-here); [OQ1–OQ12](#questions-for-the-user) await the user) · Base: [grbl.md § Line map](../architecture/grbl.md#line-map-hardening-df225-r2) (DF225 R2: `lineRoles`, `lineOps`, `toolChanges`), [run-recovery.md](run-recovery.md) (run journal, start from a line, lead-in, [resume points by role](run-recovery.md#resume-points-by-role-hardening-df225-u3)), [run-machine.md § Section resume](run-machine.md#section-resume-m5) (M5), [plan-v0.1.md § Time estimate](plan-v0.1.md#time-estimate) (DF220 A7), [run.md § gCode panel](run.md#gcode-panel-df84) (DF84 executing line), [cut-state.md § Implementation (C2)](cut-state.md#implementation-c2) (finished operations) · Safety: [run.md § Safety](run.md#safety) · Terms: [glossary.md](../glossary.md)

**Draft, not built.** The user (Telegram 2026-12-05): "Let's add operations into the Run mode, so user can see current operation in progress along with the tool, completed and next operations. And a button to stop the current operation and start the next one, marking the current one as either stopped or "completed (stopped)" if the progress was above 90%. Remember the line too where it stopped." Nothing here starts before the user answers [the questions](#questions-for-the-user) (or they are taken by delegation) and the touched docs are updated.

## Summary

- **See the operations.** While a plan runs, the Run inspector shows the setup program's operations in machining order: the **current operation** as a card (label, tool in bold, progress, time left), the ones done above it and the ones to come below it, each with its [operation status](#operation-status). The data comes from the export's line map (DF225): each line's operation (`lineOps`) and the tool changes. External files get operations from their tool changes and operation comments ([§ Files](#files-and-programs-without-a-line-map)).
- **Progress by time.** An operation's progress is the share of its **estimated time** (the A7 planner model, per line) up to the [executing line](run.md#gcode-panel-df84), not the share of its lines: a pocket's long finishing lap is few lines and much time ([OQ1](#questions-for-the-user)).
- **Stop this operation, start the next.** One button stops the cut under control (feed hold, standstill, soft reset: position and homing kept, spindle off), records where it stopped, marks the operation **stopped** or **completed (stopped)** (progress above 90 %), then starts the next operation through the existing operation resume (M5's re-entry: Z straight up, a tool change when the next operation uses another tool, spindle, travel to its start at the safe height) after the usual checks.
- **Remember the stop line.** Each stopped operation keeps its **stop line** (in the original program's numbering) in the run's record and journal, so the operation can be resumed later from there with the [start-from-a-line](run-recovery.md#start-from-a-line) machinery, snapped to the pass start before it.
- **Small API growth.** No new agent tool: the operations and their statuses are output of `run.status.get`; the start of the next operation is `run.job.start { from }` with one new optional flag. On a real machine agents may stop (as today) but not start the next operation (Q50).

## Model

### Operations of a run program

A **run program** is what the run job streams: a setup's full program, or a resumed one (lead-in or M5 re-entry, then the remainder). Its operations come from one core function (headless, `src/core/run/operations.ts`, new):

`programOperations(lines, map | null, timeline) → RunOperation[]`

| Field                   | Meaning                                                                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index`, `id`, `label`  | Index in the export's operations (`lineOps` values); the plan operation id and its label (`JobAbout.operations`). Files: the comment or tool-change label, no id.                                                |
| `tool`                  | Number and name of the operation's tool (from the map's `toolChanges` in effect at its first line; files: the tool change before it).                                                                            |
| `first`, `last`         | First and last line of the operation in the program (1-based, as the gCode panel numbers). Lines with `lineOps` −1 (header, footer, the post's lines before a tool-change marker) belong to no operation.        |
| `seconds`               | Estimated seconds of the operation's lines ([§ Progress](#progress-and-time-left)).                                                                                                                              |
| `originFirst`, `origin` | For a resumed program: the same operation's lines in the **origin program** (the setup's full program it was resumed from, `ResumedOrigin`), so stop lines and statuses are comparable across the jobs of a run. |

The operations are computed once per job in main (with the program, where `MachineClient` already keeps `RunProgram.lineRoles`) and handed to renderers with `window.dfyom.run.program(jobId)` (renderer only, as DF84); the status carries only what changes ([§ Agent API](#agent-api)).

### The run record across jobs

The user's flow spans several run jobs: the first run, a skip (a stop, then a new job from the next operation), a later resume. Today each job replaces `lastRun` and the journal, and only C2's `finished` is carried across a resume ([cut-state.md § Implementation (C2)](cut-state.md#implementation-c2)). DF226 generalises that carry into the **operation record** of a setup program:

- **Key:** plan, setup and `planHash` (as M5 and C2); for a file, its path and SHA-256. A job of the same key carries the record of the job before it; any other run (another setup, plan or file, a changed plan) starts a new record.
- **Content:** per operation of the origin program: `status`, `progress` (0–1 at its end), `stopLine` and `stopAcknowledged` (origin numbering, [§ Stop line](#stop-line)), `startedAt`, `endedAt`, `jobId`.
- **Kept in** `RunStatus.lastRun.operations` (memory) and the [run journal](run-recovery.md#what-dfyom-keeps) as a new optional field `operations` (the journal's own `format: 1` reads it as optional; no project `schemaVersion` is touched, pre-alpha rules hold). Where else it could live: [OQ7](#questions-for-the-user).
- The virtual machine keeps the record in memory (for practising) and writes no journal, as today.

### Operation status

| Status                  | When                                                                                                                                                                                                              | Shown as                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **pending**             | Not reached yet in the current job, and not done or stopped in an earlier job of the record.                                                                                                                      | Muted row, "Up next" on the first one.                         |
| **running**             | The executing line is inside the operation (between `first` and `last`), or the run waits at its tool change or a program pause inside it.                                                                        | The current-operation card; the row in accent.                 |
| **done**                | The executing line passed the operation's last line (never back: the executing estimate is monotonic per job), or the job ended `done` with the operation streamed.                                               | Check icon.                                                    |
| **stopped**             | The job ended (Stop, skip, failure, interruption) while the operation was running with progress ≤ 90 %. The interruption reason is kept beside it (`stoppedBy: 'user' \| 'skip' \| 'failure' \| 'interruption'`). | Stop icon, "Stopped at 62 % · line 4,705".                     |
| **completed (stopped)** | As stopped, with progress **above 90 %** (strictly; [OQ5](#questions-for-the-user)).                                                                                                                              | Check icon in the warning tone, "Completed (stopped) at 94 %". |
| **skipped**             | Left out by the run's start point (a resume from a later operation, never started in the record), or stopped before its first cutting line ran (a skip during its lead-in or approach: progress 0).               | Skip icon, muted.                                              |

- Statuses are decided in main from the executing estimate (`job.executing`) and the job's outcome; renderers and agents only read them.
- **Done is never guessed early:** an operation is done only when the executing line passed it, which is a lower bound ([run-recovery.md § What DFYOM can know](run-recovery.md#what-dfyom-can-know-about-where-the-job-stopped)).
- **Interrupted runs** (lost link, crash): the running operation becomes stopped or completed (stopped) from the journal's executing estimate, with `stoppedBy: 'interruption'`; the recovery panel keeps its own suggestion ([run-recovery.md § Choosing where to resume](run-recovery.md#choosing-where-to-resume)).

### Progress and time left

- **Timeline:** `programTimeline(lines, machine) → Float64Array` (core, new), cumulative estimated seconds at the end of each line, from the program text through the virtual machine's parser and the A7 planner model (`PlannerTimer`; without the machine's acceleration, `moveSeconds` as today) — the same model and assumptions as the export's `estimatedSeconds` ([plan-v0.1.md § Time estimate](plan-v0.1.md#time-estimate); replayed on the text it agrees within 0.1 %). Tool-change and program-pause waits count 0 s; spin-up dwells count. One timeline serves plans, resumed programs and files alike, so there is no second per-line export field. Cost: A7 measured ≈ 0.2 µs per planner block; traced in slices like the executing estimate (5,000 lines per slice) so main stays responsive.
- **Operation progress** = (`timeline[executing − 1]` − `timeline[first − 2]`) / `seconds`, clamped 0–1, from the executing line ([OQ1](#questions-for-the-user) has the alternatives: path length, lines). Shown as a whole percentage.
- **Time left** of the operation and of the program: the estimated seconds left × the run's **pace** (elapsed streaming seconds over estimated seconds done in this job, waits excluded, once 30 s are done; clamped 0.5–2), so feed overrides and a slower real machine show up. Shown as "About 3 min left"; under 30 s of data, the estimate alone.
- The inspector's existing "Line n / N" progress and the job's `ctx.progress` stay as they are ([run-v0.1.md § Progress](run-v0.1.md#progress)); the program's time left fills the "remaining-time estimate is later" left open there.

### Stop line

- **Which line:** the **executing line at standstill** (the estimate at the first status report after `Hold:0`, or after the job ended for other stops). With the machine standing, the estimate's window holds one block, so it is the line the tool stands in. The acknowledged line at that moment is kept too (`stopAcknowledged`: the upper bound of what the controller had).
- **Numbering:** stored in the **origin program's** numbering: a resumed job's line `n` maps to `fromLine + (n − leadInLines − 1)` (the shift `resumeProgram` already applies to the line map, DF225 U3), so "line 4,705" means the same line in every job of the record and in the gCode panel of the full program.
- **Used later** ([§ Resume a stopped operation](#resume-a-stopped-operation)): the resume suggests the [resume point](run-recovery.md#choosing-where-to-resume) at or before the stop line (a pass start by role for DFYOM programs), exactly like the recovery panel's suggestion for an interruption.

## Flows

### Watching a run

The current-operation card follows the executing line. Between operations (the header, a tool change's own lines, the lead-in of a resumed program) the card shows the **next** operation as "Up next: Profile 1 · **Flat 3**" with the phase ("Changing tool", "Lead-in", "Traversing"), and the status stays pending until its first line executes. During a tool-change wait the card names the tool the wait is for (DF216's bold name) and links "Show instructions" as the Run group does.

### Stop this operation and start the next

Offered while the current operation is running and a later operation exists in the program (not at the last operation: there the button is disabled with "This is the last operation: use Stop.").

1. **Confirm** (one dialog, [OQ4](#questions-for-the-user)): "Stop Pocket 2 and start Profile 1?" with what happens, in order: "Pocket 2 stops at once and is marked **stopped at 62 %** (line 4,705 is remembered)" (or "**completed (stopped)** at 94 %"); "The spindle stops and the tool rises straight up out of the cut"; when the next operation uses another tool, "The run waits at tool change 2 for **Flat 3**" (else, the option "Wait at the tool first" unticked, [OQ2](#questions-for-the-user)); "The spindle starts, the machine moves to Profile 1's start at the clearance height and cuts." While the dialog is open, `run.job.check { from: next }` runs (soft limits and work area over the new program at the live G54, the settings check); a finding disables the primary button as in the pre-flight. Primary: **"Stop and start Profile 1"** (real machine: the same words; it is a start, [§ Safety](#safety)).
2. **Stop under control** (in main, the existing Stop path, [run.md § 1](run.md#1-emergency-stop-stop-and-reset)): feed hold `!`; wait for `Hold:0` (≤ 5 s, as Stop). The spindle keeps turning while held (GRBL).
3. **Record:** at `Hold:0` main reads the executing line and position, decides the operation's status by the 90 % rule and writes the record and the journal (`stoppedBy: 'skip'`).
4. **Flush:** soft reset `0x18`. After a standstill GRBL keeps its position (no `ALARM:3`), so DFYOM keeps the machine homed; the reset empties the planner and the serial buffer (GRBL has no other way to drop queued lines) and stops the spindle. G54 survives (EEPROM). The job ends `stopped` with `skipTo: next`.
5. **Start the next operation** as a new run job of the same record: `run.job.start { planId, setupId, from: next, keepTool? }`, with every gate of [run.md § 4](run.md#4-before-a-real-run-streams) re-run (Idle, homed, the work zero re-read with `$#` and unchanged, the settings, the soft-limit check). The program is M5's **operation re-entry** ([run-machine.md § Section resume](run-machine.md#section-resume-m5)), exported by the post, so the modal state is stated, not spliced:
   - header and modal state (`G90 G94 G17 G21`, `G54`), Z up first at the current X/Y (the tool rises straight out of the cut it stopped in) to the clearance height, and to the tool-change height before a tool-change pause (the post's own lift);
   - the next operation's tool change: its marker and `M0` (the tool-change dialog: change, touch off or Probe Z, Continue) when its tool differs from the stopped operation's; with the same tool, no pause when `keepTool` is set (the "Wait at the tool first" option unticked), else the pause as M5 always does;
   - spindle `M3 S` and the spin-up dwell (a manual spindle: its prompt);
   - `G0 X Y` above the operation's first point at the clearance height, then the operation's own approach, entry and moves, and every later operation as in the full program.
6. **Status** after the start: the stopped operation keeps its status and stop line; the next one runs; the operations before it stay as they were.

**If a step fails:** no `Hold:0` within 5 s → the plain Stop path (reset during motion, `ALARM:3`, not homed), the operation is recorded stopped with the last estimate, and nothing starts: the dialog's error says "The machine did not come to a standstill; home it, then resume Profile 1 from Resume from…". A gate failing at step 5 (the work zero changed, an alarm, the soft-limit check) → the job is not started; the record keeps the stop; the inspector offers "Resume from…" preselected on the next operation (M5's UI).

**From a hold:** the operator often holds first, looks, then decides. In `Hold:0` the button is offered too (step 2 is already done). During a tool-change wait or a program pause the button is disabled ("The run waits for you: continue or use Stop."), since nothing is cutting; the operator can Stop and use "Resume from…".

### Resume a stopped operation

Each stopped or completed (stopped) row in the list has **"Resume from where it stopped…"** (row button and context menu), and the inspector's "Resume from…" pre-flight gains the operation's stop line as a choice:

- Opens the pre-flight in line mode (`fromLine` = the [resume point](run-recovery.md#choosing-where-to-resume) at or before the stop line, the snap shown: "From the start of pass 3 of Pocket 2 (line 4,690), 15 lines before where it stopped"), with the lead-in ([run-recovery.md § The lead-in](run-recovery.md#the-lead-in)): retract to the tool-change height, the tool wait for the operation's tool (another tool may be in the spindle by now), spindle, approach.
- **Needs the program unchanged** (the line-resume rule: the re-exported program hashes equal to the record's); else the pre-flight says "The plan changed since the stop: resume Pocket 2 from its start instead." and offers M5's operation resume.
- **After it** ([OQ9](#questions-for-the-user)): a pre-flight choice "Then: Stop after Pocket 2 · Continue with the program". "Stop after" ends the program at the operation's last line with a generated lead-out (`M5`, `G53 G0 Z<top>`, `M2`), checked like the lead-in; the default is "Stop after" when every later operation is done, else "Continue".

## Files and programs without a line map

- **External files** (DF93) and **journaled programs** reopened after a crash have no line map. Operations then come from the same scan as the pre-flight's "Start at → Operation…" for files ([run-recovery.md § Start from a line](run-recovery.md#start-from-a-line)): each tool-change marker starts one (labelled by its tool), and a whole-line operation comment before a retract (Fusion's `(Pocket2)`) splits further ([OQ11](#questions-for-the-user)). A file with neither is one operation, "Whole program", and the list is hidden (the card shows the program's progress only).
- **Journaled plan programs** use the operations stored in the journal (`job` already holds the operations in order and the section starts), so a plan run reopened after a crash still lists them.
- **Progress** uses the same timeline (the file's own feeds; no acceleration when the connection's machine has none).
- **Stop and start the next** works for files through the start-from-a-line path instead of M5 (`run.job.start { file, fromLine }` at the next operation's start, with the generic lead-in), since a file cannot be re-exported. The stop line is a line of the prepared program as the gCode panel numbers it (the numbering `fromLine` takes; preparing drops blank and `%` lines, so it can differ from the file's own line numbers).
- **Quick cuts and calibration cuts** are one operation each: no list, no skip button.

## UI sketch

Where: the **Run inspector's Run group**, under the progress bar it already has ([ui.md § Run-mode safety UI](../conventions/ui.md#run-mode-safety-ui)), so the run's state, Stop and the operations sit together ([OQ6](#questions-for-the-user) has the alternatives).

- **Current operation card** (`--bg-chrome`, 1 px border, the running accent's left edge while it cuts): "Operation 3 of 7" small; the label "Pocket 2"; "Tool 2: **Flat 6**" (DF216 bold); a `Progress` bar "Operation progress" with "62 %" and "About 3 min left"; the phase from the executing line's role (DF225 U1's phrase, e.g. "Ramping"). Under it the button **"Stop and start next"** (secondary, `skip-forward` icon; tooltip "Stop Pocket 2 and start Profile 1"), with a reserved reason line (DF34: messages never move controls).
- **Operations list** (`OperationsList`): one compact row per operation in machining order: status icon, label, tool number, and the status text right-aligned ("Done", "62 % · stopped", "Completed (stopped)", "Skipped", "3 min" for pending). Done rows collapse to "4 done" above the card once more than three are done (expandable); a setup's heading "Setup 2 of 3 · Bottom". A row click scrolls the gCode panel to the operation's first line (or its stop line) and highlights the operation's toolpath in the 3D view; a stopped row's menu has "Resume from where it stopped…".
- **gCode panel:** the stop line of each stopped operation in the record gets a marker ("Pocket 2 stopped here"), as the recovery range is marked today.
- **After the run:** the list stays (how each operation ended) until the next run of another record; "How the last run ended" reads the record ("5 done, 1 stopped at 62 %, 1 completed (stopped)").
- **Before a run:** the list shows the setup's operations, all pending, with their estimated times (the same numbers as Plan's tool runs); or, with a record of this setup, the record's statuses.
- Accessibility: the card is a labelled region ("Current operation"), status changes are announced politely at most once per operation; reduced motion: no transitions on the bar beyond the value.

## Agent API

Measured against `tools/list` (classic listing ≈ 118.2 K of 120,000; code mode lists every `run` tool in its 20,000 budget, [llm-api.md § Code mode](../architecture/llm-api.md#amendment-code-mode-df186)); target **≤ +0.15 K**.

- **Read (output only, +0 K):** `run.status.get` → `job.operation { index, id?, label, tool, progress, secondsLeft }` (the current or next one, with `phase: 'running' | 'next'`) and `job.secondsLeft`; `lastRun.operations [{ index, id?, label, tool, status, progress, stopLine?, stoppedBy? }]` (the record). `job.wait` results carry the same `job.operation`. The static list stays out of the 5 Hz status pushed to renderers (they read it once with the program).
- **Act:** no new tool ([OQ10](#questions-for-the-user)). An agent composes the flow: `job.abort` (allowed for every source, records the operation as stopped or completed (stopped) like any Stop), then `run.job.start { planId, setupId, from: <next id>, keepTool: true }`. `keepTool` (boolean, new, ≈ +0.1 K) means the stopped operation's tool is still in the spindle: the re-entry's same-tool change does not pause; the host refuses it when the record's last tool differs from the next operation's (`run.state`, rule `toolDiffers`). On a real connection `run.job.start` stays UI only (Q50): agents can stop, not start the next.
- **Resume from a stop line:** `run.job.start { fromLine }` as today, the stop line read from `lastRun.operations`; "Stop after" is `untilOperationEnd: true` (≈ +0.05 K), with `fromLine` only.

## Safety

- **Stop paths unchanged:** the skip's first half is exactly Stop (hold, `Hold:0`, reset); Stop, Feed hold and Reset stay reachable and are never confirmed ([run.md § 1](run.md#1-emergency-stop-stop-and-reset)). Stop during the confirmation closes it and stops.
- **Never reset in motion on purpose:** the reset waits for `Hold:0`; no standstill within 5 s → nothing is started and the machine is treated as not homed (the existing Stop rule).
- **The next operation is a start:** it re-runs every gate of [run.md § 4](run.md#4-before-a-real-run-streams) and the soft-limit and work-area check over the new program; on a real connection it comes from the app only ([run.md § 2](run.md#2-who-may-command-a-real-connection-q50)) and is confirmed once ([run.md § 3](run.md#3-confirmations-before-motion): a new row "Stop and start next"). The [advanced-user](run.md#advanced-user-df143) setting does not skip it (it is the pre-flight of the next operation) ([OQ4](#questions-for-the-user)).
- **Out of the cut first:** the re-entry rises straight up at the stop's X/Y before any X/Y move (M5's order); in 2.5D work nothing overhangs the tool, so the vertical retract is the one move known to be clear. The tool dwells a moment in the cut while the spindle spins down after the reset (as after Stop today); the dialog does not hide it ("A small mark may stay where it stops.").
- **Tools:** a tool change is never skipped when the next operation's tool differs; `keepTool` is checked against the record by the host, not trusted from the caller.
- **Program integrity:** the next operation's program is exported by the post (M5), never spliced from text; a file's goes through the lead-in, checked on the emulator like every resume ([run-recovery.md § The lead-in](run-recovery.md#the-lead-in)). [run.md § 7](run.md#7-what-dfyom-never-does-on-a-real-machine) needs no amendment: both paths are already accepted resumes.
- **Cut marks** (C2): a stopped operation is never marked as already cut; completed (stopped) is listed in the offer but not ticked ([OQ8](#questions-for-the-user)): its last 10 % may be the finishing pass.

## Tests plan

- **Core, pure:** `operations.test.ts`: operations from the test part's export map (first/last lines, tools, the −1 lines between), from DF93 sample files (tool changes and comments), the single-operation fallback; the timeline equals the export's `estimatedSeconds` within 0.1 % and sums per operation; progress at chosen executing lines; the status rules (done only past the last line, the 90 % boundary: 90.0 % stopped, 90.1 % completed (stopped), skipped at 0 %); the origin numbering through `resumeProgram` at an operation and at a line.
- **Host, emulator:** a run on the virtual machine stopped by the skip mid-pocket: `Hold:0` before the reset, no `ALARM:3`, still homed, G54 unchanged; the next job's moves equal the full program's from the next operation's first point (M5's standard), with a tool-change wait when the tool differs and none with `keepTool`; `toolDiffers` refused; a skip without standstill (the emulator's hold delayed past 5 s) starts nothing.
- **Commands and record:** `commands.test.ts` / `client` tests: `lastRun.operations` across stop → start-next → done (carried), reset by another setup's run; `job.operation` in `run.status.get` and `job.wait`; the journal's `operations` written at each stop and read at launch (`launch.test.ts`); an interruption marks the running operation from the journal's estimate.
- **Renderer:** `RunOperations.test.tsx` and `RunMode.test.tsx`: the card (label, bold tool, progress, time left, phase), the list's statuses and collapse, the button's disabled reasons (last operation, waiting), the confirmation's lines and its check gate, the row's resume entry; axe.
- **E2E (hidden, `DFYOM_HIDE_WINDOWS=1`, virtual machine):** `run-operations.e2e.ts`: a two-tool plan; mid first operation "Stop and start next"; the list shows it stopped with its line, the next operation runs through its tool change to the end; then "Resume from where it stopped…" with "Stop after". Renders `df226-run-operations-{light,dark}.png`.
- **Real machine (the user's):** an air cut with a skip mid-operation and a resume of the stopped one; the position after the reset compared with the DRO before it.

## Slices

Priority order. Each slice keeps `npm run check` green, updates this doc and the hardening DF226 row, and can merge on its own.

| Slice | What                                                                                                                                                                                                            | Done when                                                                                          | Status |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------ |
| RO1   | **Operations and progress (read-only):** `programOperations`, `programTimeline`, the current operation and time left in `run.status.get` (`job.operation`, `job.secondsLeft`); files' fallback.                 | Core tests; status tests on the virtual machine.                                                   | todo   |
| RO2   | **Card and list in the Run group:** current-operation card, the operations list with pending/running/done, the gCode panel and 3D links.                                                                        | Renderer tests with axe; the e2e's watch part.                                                     | todo   |
| RO3   | **Operation record and stop line:** statuses on every stop, failure and interruption with the 90 % rule, stop lines in origin numbering, carried across jobs, `lastRun.operations`, the journal's `operations`. | Record tests across jobs and a launch; the list shows stopped and completed (stopped) rows.        | todo   |
| RO4   | **Stop and start next:** the confirmation with `run.job.check`, the hold–record–reset–start sequence, `keepTool`; files through `fromLine`.                                                                     | Emulator equivalence and the failure paths; the e2e's skip part; `tools/list` measured and logged. | todo   |
| RO5   | **Resume a stopped operation:** the row entry, the stop line in "Resume from…", "Stop after" (`untilOperationEnd`) with its lead-out.                                                                           | Lead-out checked on the emulator; the e2e's resume part.                                           | todo   |
| RO6   | **Cut marks and the user's machine:** completed (stopped) in C2's offer (OQ8); the real-machine checks of the tests plan.                                                                                       | Recorded in the DF226 row.                                                                         | todo   |
| RO7   | **Later (OQ3, OQ12):** stop at the end of the current pass; skip a pending operation from the list.                                                                                                             | Only if the user wants them.                                                                       | todo   |

## Questions for the user

Numbered OQ for this doc. "OQ1 ok" takes the recommendation; "all ok" takes every one.

1. **OQ1 – Progress measure.** (a) **Estimated time from the planner model (A7) per line, up to the executing line.** (b) Path length (cut and travel). (c) Lines. _Recommendation: (a)._ It matches Plan's times and the time left; lines mislead (a finishing lap is few long lines, a pocket's arcs many short ones), and length ignores feeds and acceleration.
2. **OQ2 – The tool when the next operation uses the same one.** (a) Always wait at the tool change (M5's rule today). (b) **No wait by default; the confirmation has "Wait at the tool first" to check the bit.** (c) Never wait. _Recommendation: (b)._ A skip is a choice, not a broken bit; the controlled stop keeps the position and the Z zero, so a wait only costs time, and the option covers the doubt. Another tool always waits.
3. **OQ3 – When it stops.** (a) **At once (feed hold), as you described.** (b) At the end of the current pass (the next retract), so no dwell mark is left. (c) Both, chosen in the dialog. _Recommendation: (a) now, (b) as a later option (RO7)._ (b) needs the sender to stop streaming at a line ahead of the planner and is worth it only if the marks bother you.
4. **OQ4 – Confirmation.** (a) **A short confirmation with the checks of the next start, for everyone (advanced user too).** (b) No confirmation for advanced users. (c) The full pre-flight. _Recommendation: (a)._ It starts the spindle and new motion, which run.md § 3 confirms once; the full pre-flight repeats facts unchanged since the run started.
5. **OQ5 – The 90 % threshold.** (a) **Fixed: above 90 % (90.0 % is stopped).** (b) An app setting (default 90 %). _Recommendation: (a)._ One rule to learn; a setting can follow if 90 % turns out wrong.
6. **OQ6 – Where the operations show.** (a) **In the Run inspector's Run group, under the progress bar, next to Stop and the run's state.** (b) A section of the Run navigator (where Design lists operations). (c) A tab beside the gCode panel under the 3D view. _Recommendation: (a)._ The navigator is full of jog and machine controls that must not move (DF34), and the run's state already lives in the inspector.
7. **OQ7 – Where stop lines are kept.** (a) **In the run record and the run journal, carried across the jobs of one setup program, until a run of another setup, plan or file starts.** (b) Also in the project, per setup, surviving other runs. _Recommendation: (a)._ No document change and no undo entry from a run; the journal already survives quitting and crashes. (b) can follow if you come back to a stopped operation after running other setups.
8. **OQ8 – Completed (stopped) and "already cut" marks.** (a) Treated as done: offered and ticked. (b) **Offered, not ticked, with its percentage.** (c) Never offered. _Recommendation: (b)._ The last 10 % is often the finishing pass or the last depth; you decide.
9. **OQ9 – What runs after resuming a stopped operation.** (a) Only its remainder, then the program ends. (b) The rest of the program. (c) **A choice in the pre-flight: "Stop after" by default when every later operation is done, else "Continue".** _Recommendation: (c)._ After a skip-and-finish the later operations are done and must not be re-cut; before them, continuing is the natural next step.
10. **OQ10 – API shape.** (a) **No new tool: `job.abort`, then `run.job.start { from, keepTool }` (≈ +0.1 K).** (b) A new tool `run.job.skip` (≈ +0.6 K). _Recommendation: (a)._ The tool list is ≈ 1.8 K under its 120 K budget; agents on a real machine could only use the stop half anyway.
11. **OQ11 – Operations in external files.** (a) **From tool changes and whole-line operation comments (as "Start at → Operation…" reads them).** (b) Tool changes only. (c) No operations for files. _Recommendation: (a)._ Fusion and most CAMs label operations in comments; the scan already exists.
12. **OQ12 – Skipping a pending operation from the list.** (a) **Later (RO7): a "Skip" on pending rows that leaves them out of the program.** (b) In the first cut. (c) Never. _Recommendation: (a)._ Your request is about the operation in progress; leaving a later operation out is "mark as already cut" or a resume today.
