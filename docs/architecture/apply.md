# Apply: pending changes and deferred derived work

Status: implemented (v0.2 closed 2026-11-22; user decision D13 of 2026-11-21; details confirmed with the v0.2 review, D18; visuals approved, D25 of 2026-11-22; draw-in of regenerated toolpaths is not built yet, see [§ Implementation (task P3)](#implementation-task-p3)) · Decision: [ADR 0020](../decisions/0020-apply-defers-derived-work.md) · Commands: [commands.md](commands.md) · Workers: [workers.md](workers.md) · Agents: [llm-api.md](llm-api.md) · UI: [ui.md](../conventions/ui.md) · Design: [design-v0.2.md](../modes/design-v0.2.md) · Plan: [plan-v0.1.md](../modes/plan-v0.1.md), [plan-v0.2.md](../modes/plan-v0.2.md) · Terms: [glossary.md](../glossary.md)

Edits commit **live** to the document, as today: one undo step per edit, the viewport follows, and the adjust panel's steps are a live [gesture](commands.md#gestures-live-edits). **Expensive or decision-making derived work waits for Apply**: the automatic tool choice, draft plans following the design and the library, toolpath regeneration, and later verification. The user applies with **Enter** in any field, with **Cmd/Ctrl+Enter**, or with the **"Apply N"** button at the top right of the main toolbar, which shows how many changes are pending. Several fields can be edited (with Tab or a click away) before one Apply. Save, export and starting a run apply first.

The trade-offs are recorded in [ADR 0020](../decisions/0020-apply-defers-derived-work.md). Tasks: [plans/v0.2.md](../plans/archive/v0.2.md#4-apply) P1–P3.

## Decisions

Settled with the user when this doc was accepted (D18, 2026-11-22: 2, 3, 4, 5, 7, 8 as recommended by D14; 1, 6, 9 as taken by D16 for Q18); the sections below specify them.

1. **Mode switches never apply.** Plan shows a pending notice on affected `draft` plans; starting a run applies first ([§ Mode switches](#mode-switches)).
2. **Apply is its own undo entry** ("Apply 3 changes"): undo reverts the automation and keeps the edits pending, for the button and an explicit `project_apply` ([§ Baseline and undo](#baseline-and-undo)). An agent's **automatic** Apply joins its edit's entry instead (hardening DF153, [§ Agents, MCP and CLI](#agents-mcp-and-cli)).
3. **The button is hidden when nothing is pending.** An always-shown, disabled "Applied" state only if discoverability suffers in testing ([§ Apply button](#apply-button)).
4. **Toolpaths on Apply:** Apply regenerates stale toolpaths only of plans whose toolpaths the user generated before ([§ Apply jobs](#apply-jobs)).
5. **Draft plans follow library edits on Apply:** a library change is pending in every affected project and applied into its Apply entry; no `system` undo steps the user did not make ([§ Apply hooks](#apply-hooks)).
6. **An agent's auto-apply applies everything** pending in the project, the user's changes included; the button shows "Applied by agent" and the history names the source ([§ Agents](#agents-mcp-and-cli)).
7. **Choice controls and fix buttons commit only;** Enter, Cmd/Ctrl+Enter or the button applies ([§ Keyboard](#keyboard)).
8. **The count counts changed fields since the last Apply, by value** ([§ What is pending](#what-is-pending)).
9. **Parameter and geometry DFM checks stay live,** except rules against an unlocked tool, which show as pending; "verification" in D13 means future expensive checks, which are deferred ([§ Instant and deferred reactions](#instant-and-deferred-reactions)).

## Decision D13

The user's intent (2026-11-21): "cement this concept of using Enter to confirm the changes to trigger some kind of automation, verification, planning or expensive operations. Changes may involve several fields. And add a button to the top-right to indicate such unapplied changes that also applies them and contains a tooltip explaining this concept."

Chosen variant (the alternatives were "edits stay local to the field until Apply" and "everything stays immediate, Enter only confirms"):

| Rule                       | Specified in                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| Edits commit live          | Unchanged: [commands.md](commands.md#dispatcher-pipeline), [gestures](commands.md#gestures-live-edits) |
| Derived work is classified | [Instant and deferred reactions](#instant-and-deferred-reactions)                                      |
| What is pending            | [Pending changes](#pending-changes)                                                                    |
| How Apply runs             | [`project.apply`](#projectapply)                                                                       |
| Agents, MCP, CLI           | [Agents, MCP and CLI](#agents-mcp-and-cli)                                                             |
| Button, keys, fields       | [UI](#ui)                                                                                              |

## Instant and deferred reactions

**Principle:** keep cheap, essential feedback live (geometry preview, field validation, warnings that are part of the preview); defer what is expensive, scales with the project, or **decides something on the user's behalf** (picks a tool, changes a plan). A deferred reaction never runs on a keystroke, a blur or a gesture step; it runs once per Apply over all pending changes.

Costs are measured on the exit-criteria project and the test part (Apple M1 Pro class; [ui.md § Quantity input](../conventions/ui.md#quantity-and-expression-input), [workers.md § Performance budgets](workers.md#performance-budgets), [geometry.md](geometry.md#performance-budgets-v01)).

| Reaction to an edit today                                                                                                         | Where                                                                                                      | Cost                                                                                                                                              | Class                                           | Why                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arg parsing, model invariants, expression and reference resolution                                                                | the command ([pipeline](commands.md#dispatcher-pipeline))                                                  | inside the ~0.4 ms command                                                                                                                        | **instant**                                     | Field validation: an invalid value never commits. Essential.                                                                                                                                                               |
| Commit, patches, replicas, action log, working-folder write (debounced ~500 ms)                                                   | dispatcher, [persistence.md](persistence.md#working-folder-writes)                                         | sub-ms; write off-queue                                                                                                                           | **instant**                                     | This _is_ the live edit; crash recovery must hold pending edits too.                                                                                                                                                       |
| Live outline of the edited operation                                                                                              | renderer ([ui.md](../conventions/ui.md#evaluation-status-pending-outdated-failed))                         | no worker                                                                                                                                         | **instant**                                     | Cheapest preview.                                                                                                                                                                                                          |
| Part evaluation: mesh ([`EvaluationScheduler`](workers.md#automatic-evaluation-after-design-edits))                               | geometry worker, 200 ms trailing debounce, aborts on a newer input                                         | 16.8 ms warm, 232 ms stress part; edit → mesh 224 ms                                                                                              | **instant** (debounced)                         | The geometry preview is the essential feedback of DFM-first design; it is already coalesced and off the UI thread, and decides nothing.                                                                                    |
| Geometry DFM checks (`dfm.loosePiece`, `dfm.retainedRemoved`, `dfm.surfaceCutAway`)                                               | same evaluation run                                                                                        | included in the evaluation (no extra run)                                                                                                         | **instant** (with the mesh)                     | Free once the mesh exists; hiding results already computed would only delay feedback. Future checks above the evaluation budget are deferred ([rule](#rules-for-new-reactions)).                                           |
| Parameter and library DFM checks (`parameterChecks`: corner vs library tools, holes, slots, tabs; v0.2 `dfm.reach`, `dfm.setups`) | the command result and `design.warning.list` ([design.md](../modes/design.md#dfm-warnings-task-28-wiring)) | synchronous, part of the ~3.5 ms design step                                                                                                      | **instant**                                     | They are field-level validation ("radius below every end mill") and cheap.                                                                                                                                                 |
| v0.2 checks against the operation's **own unlocked** tool (`dfm.toolUnfit`, `dfm.toolNotInLibrary`)                               | same                                                                                                       | same                                                                                                                                              | **instant, marked pending**                     | Computed live, but Apply may swap the tool and clear them, so they show as "may change on Apply" until then ([stale display](#stale-derived-results)). Against a **locked** tool they are final and shown normally.        |
| v0.2 **automatic tool choice** ([design-v0.2.md § Auto choice](../modes/design-v0.2.md#auto-choice))                              | today: "inside the edit command" (placeholder)                                                             | library scan per operation (cheap)                                                                                                                | **deferred**                                    | Decision-making: it swaps a tool and takes a snapshot. Choosing on every keystroke or popover step churns tools through intermediate values ([design-v0.2.md decision 13](../modes/design-v0.2.md#decisions)).             |
| **Draft plan auto-rebuild** (v0.1 `plan.draftAutoRebuild` [hook](commands.md#document-hooks); since P2 `plan.draftFollow`)        | v0.1: document hook on every `design.*` commit                                                             | ~3 ms of the 3.5 ms design step on the exit-criteria project; grows with draft plans × operations; v0.2 adds tool resolution and setup derivation | **deferred**                                    | Decision-making (adds plan operations, suggests tools, repairs the order, re-derives setups) and the most expensive per-commit work. Plans are downstream: they follow the confirmed design, not every intermediate value. |
| **Draft library follow** (v0.1 `followLibraryChanges`, source `system`)                                                           | app host, on every library change, one command per changed copy                                            | one command per copy per open project                                                                                                             | **deferred** ([decision 5](#decisions))         | Decision-making (replaces plan copies, may block), and today it adds `system` undo steps the user did not ask for. Under Apply it joins the Apply entry.                                                                   |
| Plan stale detection (`plan.stale.list`: `changedInDesign`, `libraryChanged`, …)                                                  | derived on read                                                                                            | deep compare, per query                                                                                                                           | **instant**                                     | Read-only information, decides nothing; gains a `pendingApply` flag ([below](#queries-for-pending-state)).                                                                                                                 |
| Plan statuses and explicit transitions (incl. "into `draft` rebuilds")                                                            | the status command                                                                                         | as a rebuild                                                                                                                                      | **instant** (explicit)                          | The user's own command already is the decision. It [applies first](#implicit-apply).                                                                                                                                       |
| Plan checks and feeds resolution (`plan.warning.list`, `plan.operation.list`, `plan.operation.feeds.get`)                         | derived on read                                                                                            | per query, sub-ms per operation                                                                                                                   | **instant**                                     | Cheap, read-only; they show the plan as it is (marked outdated when the plan has pending inputs).                                                                                                                          |
| **Toolpath generation** (`plan.toolpath.generate` job, [cache](workers.md#toolpath-cache))                                        | today: explicit only ("Generate toolpaths"); `plan.export` regenerates stale entries                       | 5 ms for the test part, budget 500 ms; per operation up to the 60 s timeout                                                                       | **deferred** (on Apply, for plans kept current) | A job, scales with toolpath complexity. v0.1 makes it explicit; Apply keeps toolpaths current for plans whose toolpaths the user generated ([decision 4](#decisions)).                                                     |
| Toolpath cache lookup and stale flag (`plan.toolpath.get`)                                                                        | derived on read, content-addressed                                                                         | hash per read                                                                                                                                     | **instant**                                     | Cheap; the stale flag drives the [dimmed preview](#stale-derived-results).                                                                                                                                                 |
| Geometry worker prewarm                                                                                                           | first project open                                                                                         | 44 ms spawn + WASM init                                                                                                                           | not an edit reaction                            | Unchanged.                                                                                                                                                                                                                 |
| Renderer re-reads per revision (warnings, plan data, undo names)                                                                  | renderer queries                                                                                           | latest answer kept                                                                                                                                | **instant**                                     | Cheap; they show pending markers.                                                                                                                                                                                          |

### Rules for new reactions

A new automatic reaction is classified in this table when it is designed:

- **Instant** if it decides nothing for the user (preview, validation, information) **and** fits the interactive budget: synchronous work inside the ~5 ms command step, or worker work within the evaluation budget (≤ 50 ms warm) that rides the debounced evaluation.
- **Deferred** if it changes the document on the user's behalf (chooses, rebuilds, follows, reorders) or exceeds that budget (later: thin-wall and collision checks, simulation, optimization). Deferred work is an [apply hook](#apply-hooks) (document) or an [apply job](#apply-jobs) (derived caches).
- A **document hook** ([commands.md](commands.md#document-hooks)) stays the mechanism for instant derived document state; after this change v0.2 has none.

## Pending changes

### What is pending

**Pending changes** are the changes of a project's document since its last Apply that are inputs of deferred work. They belong to the **project** (the dispatcher), not to a window or a source: the user's and agents' edits are pending together, and Apply applies all of them.

| Pending change                                                                                                    | Key (one count each)                      | Input of                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A changed field of a design operation (`on`, a parameter, a tool unlock)                                          | (part, operation, field)                  | tool choice, draft plan follow, toolpaths                                                                          |
| An added or removed design operation; a moved one                                                                 | (part, operation)                         | same                                                                                                               |
| A changed part field (stock reference, general tolerance)                                                         | (part, field)                             | draft plan follow, toolpaths                                                                                       |
| A changed field of a named shape's item; an added or removed shape, a changed item list (v0.3)                    | (part, shape, item, field); (part, shape) | the same, of every operation using the shape ([design-v0.3.md](../modes/design-v0.3.md#apply-and-pending-changes)) |
| A changed plan input (plan operation tool, feeds, strategy, setup, machine) of a plan [kept current](#apply-jobs) | (plan, plan operation or setup, field)    | toolpaths                                                                                                          |
| A changed library item that a `draft` plan holds a copy of                                                        | (library item)                            | draft library follow ([decision 5](#decisions))                                                                    |
| An unlocked operation tool the auto choice would change (after a library change, on open; X2 F6)                  | (part, operation, `tool`)                 | tool choice ([design-v0.2.md](../modes/design-v0.2.md#library-changes-and-opening-x2-f6)), then as a field change  |

- **By value:** a field is pending when its value differs from the value at the last Apply, compared as the plan's stale detection compares (quantities by value and tolerance, not `source`, [plan-v0.1.md](../modes/plan-v0.1.md#implementation-task-213)). Retyping `8` as `8.0 mm` is not pending; editing a field five times counts once; editing it back to the applied value removes it.
- **New and removed parts:** a new part counts through its operations (one "added" key each); a part without operations has no derived work and is not pending (so "Create part", alone or followed by a [reference](../modes/reference-model.md) import, shows no "Apply 1"; decided 2026-11-22). A removed part is one key (`removed`).
- **Shapes (v0.3 K2):** `PendingChange.shapeId` is set; `field` is `items.<n>.<param>` ("Cavity: item 2 radius"), or `items` when the count or an item's kind or `op` changed, or `added` / `removed`. A shape key targets only the operations using the shape (`designChangeTargets` in `src/core/design/shape-users.ts`), never "all operations"; a shape name is not pending.
- **Not pending:** names and other fields no deferred work reads; selection, camera, UI state; reference models ([reference-model.md](../modes/reference-model.md), instant only); library edits that no `draft` plan copies and that change no unlocked operation's auto choice (the [instant](#instant-and-deferred-reactions) library DFM checks re-run anyway).
- **Tool re-choice (X2 F6):** derived from the document and the library (pending source `design.toolRechoice`), like the library copies of draft plans: an unlocked operation not already pending through an edit whose auto choice would write another tool. An operation the choice keeps, or that nothing fits, is not pending ([design-v0.2.md § Library changes and opening](../modes/design-v0.2.md#library-changes-and-opening-x2-f6)). The result is cached per (parts, snapshots, library tool items) by reference.
- **Count:** `N` = the number of keys. The button shows it; the tooltip lists them ("Pocket 1: depth, corner radius · Drilling 2 added").
- **Cost:** tracked incrementally from each commit's patches (compare only the touched paths against the baseline); the baseline is an immutable document, so it shares structure with the current one.

### Baseline and undo

The **baseline** is the document at the last Apply. Undo and redo move it with the history:

- A successful Apply puts an **apply marker** on the top history entry: its own entry when it changed the document, otherwise the top edit entry (an Apply with no document change creates no entry, as every empty commit, [commands.md](commands.md#dispatcher-pipeline)). The marker holds the document after that entry (a frozen reference, no copy).
- The baseline is the marker of the **newest marked entry at or below the top of the undo stack**; with none, the document at open.
- **Undo of an Apply entry** reverts its derived changes (tool swaps, plan rebuilds, library follow) and the baseline falls back to the previous marker: the edits it applied are pending again and the button shows them. **Redo** re-applies its patches (hooks are never re-run, as for every redo) and restores the marker.
- **Undoing past the last Apply** therefore always goes through the Apply entry first: the history is linear. Undoing edits below the baseline makes their reverts pending (conservative: re-applying a state that needs nothing is a no-op).
- **Undoing an edit above the baseline** shrinks the pending set; undoing all of them clears it.
- A **gesture** ([commands.md](commands.md#gestures-live-edits)) merges only while nothing else was committed; an Apply in between ends the merge.
- Markers live on entries, so they leave with an entry dropped by the history cap; with no marker left, the baseline is the oldest document still reachable (pending may then include changes of dropped entries).

### Opening and recovery

- **Save applies first** ([implicit apply](#implicit-apply)), so a saved project opens with nothing pending: the baseline is the opened document.
- A project restored from the working folder ([persistence.md](persistence.md#crash-recovery)) or written by an older build may hold unapplied edits. Opening runs a cheap **consistency scan** and marks as pending: every `draft` plan whose design snapshot differs from its part by value (the part's stock included, [DF697](../modes/plan-v0.1.md#the-plans-stock-copy-df697)), and every library copy of a `draft` plan that is `libraryChanged`. The scan reuses the fit check and the stale detection; it runs no apply hook. Auto (unlocked) operation tools that Apply would change (absent while something fits, not fitting, generalized while a library tool fits, a removed library tool) are pending through the derived tool re-choice ([§ What is pending](#what-is-pending)); until X2 F6 the scan marked every absent or unfit auto tool, also those nothing fits, which left "Apply 1" that changed nothing.

## `project.apply`

A **built-in** project-scope command (the dispatcher executes it, like `history.undo`, [commands.md](commands.md#command-definition)): it needs the history markers and starts jobs. Args `{}` (plus the reserved `expectedRevision`). Undoable through the history entry its document phase creates.

### Steps

Runs on the project queue like every command:

1. **Nothing pending and no failed apply job to retry:** `Ok` with `{ changes: 0, entrySeq: null, jobIds: [] }`; one action-log event; nothing else.
2. **Document phase:** a draft of the current document → the [apply hooks](#apply-hooks) in registry order, each given the pending set → commit as one history entry titled "Apply N changes" (`revision++`, patches published, redo stack cleared), or no entry if the hooks changed nothing. The apply marker is set ([baseline](#baseline-and-undo)); pending becomes empty.
3. **Job phase:** the [apply jobs](#apply-jobs) start (not undoable, not in the entry); their ids go into the result. A newer Apply aborts the running apply jobs it supersedes (same plan), as a newer revision aborts an evaluation.
4. **Result** `ApplyOutcome`: `{ changes, entrySeq, toolChanges[], plans[], jobIds[], warnings }` – `toolChanges` as design-v0.2's `toolChange` (`{ partId, operationId, from, to, reason }`), `plans` per affected plan (`rebuilt`, `followed`, `blocked` with the reason), `warnings` the DFM warnings of the affected parts after Apply.

### Apply hooks

`ApplyHook` (new, beside `DocumentHook` in `define.ts`; registry list `APPLY_HOOKS`): synchronous, on the Apply draft, with the pending set; same rules as a document hook (no dispatch, synchronous library reads only, an `Err` or throw fails the Apply and leaves the document unchanged). Order:

| #   | Hook                    | Does                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `design.toolAutoChoice` | [Auto choice](../modes/design-v0.2.md#auto-choice) for every unlocked operation with a pending change (v0.2).                                                                                                                                                                                                                         |
| 2   | `design.clonesFollow`   | (v0.4 F5) Clones instances take their source operation's tool chosen by #1 (C3); the same follow as the document hook ([commands.md § Document hooks](commands.md#document-hooks)).                                                                                                                                                   |
| 3   | `design.splitFollow`    | (split parts 4a) Split pieces are regenerated from their source after #1/#2, so generated piece operations keep their chosen tool ([split-parts.md § Implementation (4a)](../modes/split-parts.md#implementation-4a)).                                                                                                                |
| 4   | `plan.draftFollow`      | What v0.1's `plan.draftAutoRebuild` did, once per part with pending changes: rebuild its `draft` plans, then ([decision 5](#decisions)) update their library copies that are pending, as `plan.libraryItem.update` does. A plan that cannot follow is left and reported (`rebuildBlocked`, `libraryBlocked`), never an Apply failure. |

Tool choice runs first because the rebuild resolves plan tools from the design tool field ([plan-v0.2.md](../modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field)). The `plan.draftAutoRebuild` document hook is removed from `APP_HOOKS`; design commands stay plan-independent as before ("a design command never fails because of a plan").

### Apply jobs

After the document phase, for every plan **kept current** – not `archived`, and it had generated toolpaths before (the cache's last-generated map knows a toolpath for one of its operations) – whose toolpaths are now stale, Apply starts `plan.toolpath.generate { planId }` with the Apply's source. The cache makes it incremental (only changed hashes run). Plans the user never generated toolpaths for stay explicit ("Generate toolpaths"). Later verification jobs join here.

### Failures

- **Apply never fails because of derived problems:** a tool that fits nowhere keeps the tool and warns (`dfm.toolUnfit`); a plan that cannot follow is blocked and reported; a failing toolpath is listed by its job as `failed`.
- An `Err` of a hook or a throw (`internal.unexpected`) fails the Apply: document, history and pending set unchanged, error in the result and on the [button](#apply-button).
- A failed apply job does not undo the document phase; its failures show where toolpath failures show today (plan rows, job list).

### Implicit apply

Commands that consume the confirmed design, or leave the project, apply first. Their definitions carry `applyFirst: true` (new flag on `CommandMeta`); the dispatcher runs `project.apply` in the same queue turn before them (its own log event and entry, source of the caller):

| Command                                                       | Why                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `project.save`                                                | A saved file never holds unapplied edits (opens clean).                |
| `plan.export`                                                 | gCode reflects the applied design and current toolpaths.               |
| `run.job.start`                                               | The pre-flight shows the applied plan.                                 |
| `run.job.check`                                               | The pre-flight's soft-limit result (DF46) is the start's.              |
| `run.laser.move` with `part`                                  | Frame and Focus check show the marks of the program a run would start. |
| `run.calibration.check`, `run.calibration.start`              | A calibration cut (RV9) reads the plan's tools and toolpaths.          |
| `plan.create`, `plan.rebuild`, `plan.status.set` into `draft` | They copy the design into a plan; the tool choice must have run first. |

The working-folder flush and a close **without** saving do not apply: pending edits stay recoverable as they are.

### Concurrency and stale writes

- One Apply at a time per project (the queue). Edits arriving while its jobs run become pending for the next Apply.
- `project.apply` writes only derived state from the current document, so it is **exempt from the baseline rule** ([commands.md § Stale writes](commands.md#stale-writes)): an agent may apply the user's pending edits without a fresh read. A given `expectedRevision` is still checked.
- Apply is per project: projects and their windows never apply each other. A library change marks pending in every open project with an affected `draft` plan ([decision 5](#decisions)).

### Queries for pending state

| Query / field                                               | Returns                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.pending.get` (built-in query, new)                 | `{ count, changes[], applying, lastApply }`: each change `{ kind: 'design' \| 'plan' \| 'library', partId?, operationId?, planId?, field?, label, source, revision }`; `applying` the running apply jobs; `lastApply` `{ entrySeq, revision, at, source }` |
| `design.warning.list`                                       | adds `pendingApply: boolean` per warning that Apply may change (rules against an unlocked tool of an operation with pending changes)                                                                                                                       |
| `plan.stale.list`, `plan.warning.list`, `plan.toolpath.get` | add `pendingApply: true` for a plan (or toolpath) whose inputs have pending changes: a `draft` plan of a part with pending design changes, or a kept-current plan with pending plan inputs                                                                 |

### Stale derived results

What the UI shows between an edit and Apply (rules for [ui.md](../conventions/ui.md)):

| Derived result                                               | Shown as                                                                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mesh, outline, parameter and geometry DFM warnings           | Live, as today ([evaluation status](../conventions/ui.md#evaluation-status-pending-outdated-failed)).                                                                                |
| Warnings with `pendingApply` (unlocked tool)                 | Soft tier whatever their severity, with a clock icon and "May change on Apply: the tool is chosen again." Not counted in the status bar's warning count until applied.               |
| Tool field of an unlocked operation with pending changes     | The current tool, muted, with "Chosen again on Apply."                                                                                                                               |
| `draft` plans with `pendingApply`                            | Plan header and navigator notice "Design changes not applied yet. This draft plan updates on Apply." instead of the stale notice; plan checks marked "Outdated" (muted, not hidden). |
| Toolpaths with `pendingApply` or stale (viewport, plan rows) | Dimmed toward `--bg-viewport` (`MIX.outdated`); the row's toolpath state "outdated". Regenerated by the apply job, they appear at once (draw-in [later](#implementation-task-p3)).   |

## Agents, MCP and CLI

- **Auto-apply per call (default):** for agent, CLI and automation sources, a successful `document` command (and a `library.*` write, for the session's bound project) is followed by `project.apply` in the same queue turn: `dispatch(…, { apply: true })`, a new dispatcher option set by the session core. Nobody's command can land between the edit and its Apply. The UI source never auto-applies: windows call `project.apply` on Enter or the button.
- **Batching:** the reserved optional top-level key `apply` (boolean, default `true`) on every project-scope document command, stripped by the adapter like `expectedRevision` ([llm-api.md § Schemas](llm-api.md#schemas)). `apply: false` leaves the change pending; `project_apply` applies all at once. The key is not listed in the tool schemas ([size budget](llm-api.md#implementation-task-310)): the primer explains it once and says which tools take it (described "Undoable."), and `apply` on any other tool fails with `input.malformed` naming them. Tests assert no command arg is named `apply`.
- **Results:** an auto-applied call returns `{ value, revision, applied }`, `applied` being the `ApplyOutcome` (or the Apply's error: the edit stays committed and pending, the call is still `Ok`, `applied.error` says why). `revision` is the one after Apply. The command's own `warnings` stay the synchronous ones before Apply; `applied.warnings` are after it.
- **Undo** (amended by hardening DF153, plate dogfood F5): an **automatic** Apply joins the undo entry of the edit it follows (same source, nothing committed between; `History.mergeTop`), so one `history_undo` takes back the edit and its follow-up together and nothing is left pending; the entry keeps the edit's seq, name and title, and `applied.entrySeq` names it. Before, the Apply was its own entry and one undo left the edit pending: an agent that undid once ended in a half state (a stray hole carried into the plan). An explicit `project_apply` (after `apply: false` edits) stays its own entry, as the button's ([decision 2](#decisions)). The action log still has both events.
- **Action log and digest:** Apply is a `command` event `project.apply` (args `{ auto: true }` for auto-apply, summarized), followed by job events for its jobs; the digest counts it like any command ("design.pocket.update ×2, project.apply"). The UI history panel and undo tooltip name it "Apply 3 changes", with the source ("by agent").
- **Opening (X2 F6):** an auto-applying session's `project.open` of a project that was not open applies it when a tool re-choice is pending (key field `tool`), so the agent sees the re-chosen tools in the open result's `applied` and works on the applied design; with nothing of that pending no Apply runs. The UI never applies on open: the button shows the keys.
- **Pending made by others:** an agent's auto-apply applies everyone's pending changes, the user's included (Apply is per project). The window shows "Applied by agent" briefly at the button ([decision 6](#decisions)).
- **CLI:** one-shot `dfyom <name> <json>` auto-applies, then saves (which applies anyway). `dfyom batch` lines take `"apply": false` beside `expectedRevision`; a `{ "name": "project.apply" }` line applies. Exit codes unchanged; an Apply error turns into the line's error only for an explicit `project.apply`.
- **Headless flows and the exit-criteria tests** ([testing.md](../conventions/testing.md#end-to-end)) keep their results: every call auto-applies, so each step sees the same derived state as v0.1's synchronous hook. Results gain `applied`; scripts that compare results ignore it or check it. The UI exit-criteria e2e commits its fields with Enter (or clicks Apply) before reading plan values or exporting; export applies anyway.

## UI

Rules for [ui.md](../conventions/ui.md) once accepted.

### Apply button

- **Place:** the main toolbar's end column ([app shell](../conventions/ui.md#app-shell)), its **first** item, left of the machine group and the panel toggles, so appearing never moves the controls to its right; the centre column keeps the mode switcher centred.
- **Look:** a primary `Button` (semibold label, amber `--accent-icon` icon, [decision 19](../conventions/ui.md#decisions)), icon `check-all` ([own set](../conventions/ui.md#icons)), label "Apply" with the count as a tabular-numeral badge: "Apply 3". At most one primary in the toolbar.
- **States:**

| State                          | Shown                                                                                                                                                            | Click                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Clean, nothing running         | Hidden ([decision 3](#decisions)); the slot collapses with `--motion-base`                                                                                       | –                                                     |
| Pending                        | "Apply 3"                                                                                                                                                        | `project.apply`                                       |
| Applying (jobs running)        | "Applying…" with a determinate ring from the jobs' progress, after `--delay-indicator`; pending edits made meanwhile show the count beside it ("Apply 2" + ring) | Applies the new pending changes; the job list cancels |
| Failed                         | "Apply failed" in `--danger-text` with the danger icon; tooltip has the `ErrorMessage`                                                                           | Retries                                               |
| Just applied by another source | "Applied by agent" for 2 s, then hidden                                                                                                                          | –                                                     |

- **Accessible name** "Apply 3 changes"; `aria-keyshortcuts="Meta+Enter"` (macOS) or `"Control+Enter"`. A polite live region announces "3 changes not applied" (debounced 1 s) and "Changes applied" / "Apply failed".

### Apply and generate (DF370)

QoL research 2026-12-08 #7: after a tool edit from Plan the draft plan waits for Apply, and Generate alone would make toolpaths of the old plan. While the plan waits (`pendingApply`), the plan navigator's Generate button reads **Apply and generate** (primary, `check-all` icon): one click runs `project.apply`, waits for its jobs, then generates (`plan-store.generate(planId, { applyFirst })`). Apply stays a separate concept (the toolbar's Apply and "Apply now" are unchanged); Export already applies first ([Implicit apply](#implicit-apply)). Test: `Apply.test.tsx`.

### Tooltip

Rich tooltip (after `--delay-tooltip`), concept first, then the list:

> **Apply changes** · ⌘↵
> 3 changes not applied yet. Your edits are already in the model: the preview, warnings and undo follow as you type. Apply runs the follow-up work: it chooses tools, updates draft plans and regenerates toolpaths. Press Enter in a field, or ⌘↵, to apply. Saving and exporting apply first.
> Pocket 1: depth, corner radius · Drilling 2 added · (and 2 more)

Windows/Linux show "Ctrl+Enter". Terms (`Term`) link "draft plans" and "toolpaths" to the wiki.

### Keyboard

- **Enter in a field** = commit + apply. **Blur, Tab or a click away** = commit only. **Escape** reverts the field text as today; it never un-applies (that is undo).
- **Cmd/Ctrl+Enter** anywhere in the window = apply; in a field it is the same as Enter. Native menu: Edit → "Apply changes" with that accelerator ([keyboard shortcuts](../conventions/ui.md#keyboard-shortcuts)); listed in the shortcut dialog under "project". On a focused menu or select trigger too: it applies and the menu stays closed (alpha UXP6; plain Enter opens it). In Run, where the same key is Start, and in dialogs a trigger keeps the key.
- **Invalid value + Enter:** shows the error, commits nothing and applies nothing (fix or revert first). Unchanged value + Enter: applies the other pending changes.
- Enter in the reference autocomplete inserts the reference (no commit, no apply). Dialogs with local form state (stock setup, New tool, New machine) and the Shape Editor window (DF510) keep their Enter rule and never apply. While a modal dialog is open Cmd/Ctrl+Enter does not apply: it commits the field and presses the dialog's enabled primary instead (hardening DF656, [ui.md § Keyboard and focus](../conventions/ui.md#keyboard-and-focus)); listed in the shortcut dialog under "Fields". Plain Enter in a dialog's field stays the field's commit; with the focus off fields and buttons it presses the primary (DF674).
- **Choice controls** (`Select`, `SegmentedControl`, switches, the lock button, the tool combobox, pick mode's surface click) and **fix buttons** ("Use 3.00") commit only ([decision 7](#decisions)).
- Fix buttons labelled "Apply …" today ([warnings](../conventions/ui.md#warnings-and-dfm): "Apply ≥ 3.2 mm") are renamed "Use …", so "Apply" means only this concept.

### Field rule

Replaces the commit bullet of [ui.md § Quantity input](../conventions/ui.md#quantity-and-expression-input) when accepted: "Enter commits a valid value as one command (one undo step) **and applies**; blur commits only; Escape reverts to the stored source." The field shows no per-field pending mark; the button is the one indicator.

### Adjust panel

The field's adjust panel (the popover until DF9, [ui.md § Field](../conventions/ui.md#field)):

- Steps stay live gesture commits (D9); they are pending like any edit.
- **Closing does not apply** (focus leaving the field, "Use …"): it is the blur of the field. **Escape** cancels the gesture as today; if an Apply ran meanwhile (Cmd/Ctrl+Enter in the field or the panel), the gesture entry is no longer on top, so Escape keeps the value and says so (the existing rule).
- Cmd/Ctrl+Enter in the panel applies and keeps it open; Enter on a focused −/+ button presses it. Escape returns focus to the field, where Enter applies.

### Mode switches

Switching modes **does not apply** ([decision 1](#decisions)): switching stays instant and never blocked ([mode switching](../conventions/ui.md#mode-switching)), and modes are per window. Plan mode shows the [pending notice](#stale-derived-results) on affected `draft` plans with an "Apply now" link; Run's pre-flight applies first through `run.job.start`.

### Auto-apply (DF28)

User's dogfood finding: pending edits apply by themselves after a quiet spell, so the follow-up work catches up without a keypress. Enter, Cmd/Ctrl+Enter and the button keep working as before.

- **Setting:** "Auto-apply after" in the settings dialog: Off, 3, 5, 10 (default), 30 or 60 s (`autoApplyDelay` in seconds, 0 = Off, [ui.md § Settings](../conventions/ui.md#settings)); per app instance, every window follows it.
- **Debounce:** the wait starts with the first pending edit and restarts with every further edit (a new project revision, by anyone) and every change of the pending answer (the pending state's `version`), so it runs out only after that long without editing. The revision matters: the steps of one live edit keep the same pending answer ("Split part" while a level is dragged), and with only the answer as the tag a slow drag was applied in its middle, splitting the gesture into two undo steps (hardening DF445). It applies the window's project with `project.apply` exactly as the button does (the same undo entry, the same failure state).
- **Armed only while it can help:** something is pending and known, no Apply is being sent or running, and the last Apply did not fail (a failure waits for the user: retrying it by itself would repeat the error). An agent's or another window's Apply that clears the pending state cancels the wait.
- **Never under a modal dialog or a held pointer:** when the wait runs out while a modal dialog is open (`data-modal-dialog`: stock setup, New tool, a confirmation) or a pointer button is held in the window (a drag, a held −/+: a [gesture](commands.md#gestures-live-edits) may still commit steps), it waits again for the full delay, so a form is never applied under the user and a gesture stays one undo step (DF445).
- **Shown on the button** while it waits: a 2 px amber bar along the button's bottom edge drains from the share of the wait that is left to empty (linear over the remaining time, restarted with each edit; `aria-hidden`). The tooltip adds "Applies by itself after 10 s without another edit (Settings)." Under reduced motion the bar stays full and does not drain; the tooltip still says it.
- `shell/useAutoApply.ts` (timer and arming), `ApplyControl` (setting and call), `ApplyButton`'s `autoApply` prop (bar and tooltip).

### Windows and projects

One project per window, so the button applies the window's project. Agents' edits update the count live; another project's pending changes never show.

### Reduced motion

Under `prefers-reduced-motion` (or `data-motion='reduce'`): the button appears and disappears without sliding, the count changes without its roll, the progress ring shows the value without spinning, "Applied" feedback has no fade, and regenerated toolpaths appear without draw-in ([motion](../conventions/ui.md#motion)).

## Implementation (task P1)

Code: `src/core/commands/apply.ts` (pending computation, `project.apply` / `project.pending.get` definitions, `ApplyOutcome`), `dispatcher.ts` (`runApply`, `applyFirst`, `DispatchOptions.apply`), `history.ts` (markers, `executeApplyHooks`), `define.ts` (`ApplyHook`, `ApplyJob`, `applyFirst`), `registry.ts` (`APPLY_HOOKS`, `APPLY_JOBS`, both empty until P2), `agent/session.ts` (auto-apply, reserved `apply`). Choices made with the implementation:

- **Pending by structural diff.** The pending set is computed from the current document and the baseline (no patch bookkeeping): unchanged parts and operations are skipped by reference (immutable, structure-shared documents), touched ones are compared with the plan's `sameValue`; cached per (document, baseline). Field keys are dotted paths (`depth`, `shape.cornerRadius`); a shape of another kind is one field; moved operations are those outside a longest kept order. A changed stock snapshot counts as the part field `stock`.
- **P1 tracked design keys only;** plan inputs, library items, the consistency scan and the `pendingApply` flags came with P2 ([below](#implementation-task-p2)).
- **Provenance:** each pending change's `source` / `revision` is the last commit (edit, undo, redo or Apply) that touched its part or its stock snapshot.
- **Markers** live on the history's entries; a marker an entry takes along when undone falls back with it (undoing an edit marked by an Apply without document changes does not make it pending). A marked entry dropped by the cap, or an Apply on an empty undo stack, leaves a floor marker that stays the baseline until a newer one.
- **Stale writes:** an Apply's commit advances the caller's baseline only if it was current, so applying someone else's pending edits never counts as reading them.
- **Implicit apply** runs after the command's revision and permission checks; an Apply error fails the command (it does not run), logged with context `apply before <command>`. Logged args: `{}` (explicit), `{ auto: true }` (auto-apply), `{ before: '<command>' }` (implicit).
- **Apply jobs** (`ApplyJob.jobs(doc, pending, ctx)`) return `{ command, args, key }`; a newer Apply aborts the running job with the same key. Their dispatch is not logged separately: the Apply event (with `jobIds`) comes first, then the jobs' lifecycle events. An Apply with nothing pending re-runs the apply jobs if one of the last Apply's jobs failed (not aborted). A job that is [ready](commands.md#ready-before-finished) no longer counts as applying.
- `ApplyOutcome.warnings` is `{ partId, warnings }[]` from `design.warning.list` of each part with applied changes; `toolChanges[].from/to` are design tool DTOs (`from: null` for a first choice) since A4, which also provides the first hook, `designToolAutoChoice` in `src/core/design/tool-commands.ts`, registered by P2 ([design-v0.2.md § Implementation (task A4)](../modes/design-v0.2.md#implementation-task-a4)).
- A library write by an auto-applying session applies its bound project (`applied` in the library call's result); its pending keys came with P2.

## Implementation (task P2)

Code: `src/core/commands/registry.ts` (`APPLY_HOOKS` = `design.toolAutoChoice`, `plan.draftFollow`; `APPLY_JOBS` = `plan.toolpaths`; `APP_HOOKS` empty; `PENDING_SOURCES`, `OPEN_SCAN`), `define.ts` (`PendingSource`, `OpenScan`), `dispatcher.ts` (pending = design diff + sources + open marks), `src/core/plan/commands.ts` (`planDraftFollow`, shared `refreshCopy`), `src/core/plan/pending.ts` (plan-side pending keys, `keptCurrent`, `planPendingApply`), `src/core/toolpath/apply-job.ts`, `src/core/design/tool-commands.ts` (`toolScan`), `src/core/toolpath/cache.ts` (`has`, `generated`). Choices made with the implementation:

- **Pending keys from sources.** Besides the design diff, the registry's `PendingSource`s add keys. They also read the library, the toolpath cache and the evaluations; the set is derived again when one of those changed, else kept ([commands.md](commands.md#the-pending-set)):
  - **plan inputs** (`plan.inputs`) of [kept-current](#apply-jobs) plans by structural diff against the baseline: `machine`, `design` (the plan's part copy), `snapshots.<id>` (a library copy), setup fields (`setupId`), plan operation fields as dotted paths (`overrides.feedRate`, `strategy.overshoot`, `tool`), `setup` (moved to another setup), `added` / `removed` / `moved`; names and statuses are not inputs; none while the plan's toolpaths are all current (every input cached: an explicit "Generate toolpaths" after plan edits leaves Apply nothing to do, though the baseline predates those edits; found by X2). Otherwise only the keys whose toolpaths are not current: since input hashes are chained over the machining order, a key counts only while the first operation it affects has no cached input (an operation key: that operation; `removed`: the next remaining operation; a setup key: its first operation; `machine`, `design`, a stock or machine copy: the first operation; a tool copy: the first operation using it), so a later edit lists itself, not the edits Generate already covered; a key that affects no operation is covered; all keys stay when the inputs cannot be derived, and when every key is covered while a toolpath is still stale (`uncoveredChanges` in `src/core/plan/pending.ts`);
  - **draft plans not following their part** (`plan.draftFollow`): a `draft` plan whose snapshot differs from its part by value (its stock copy too, DF697) while the part has no pending design key, unless its rebuild is blocked; key `{ kind: 'plan', planId, field: 'design' }`;
  - **library items** (`plan.libraryFollow`): one key per item (`libraryItemId`) that a `draft` plan copies with status `libraryChanged`, unless re-importing is blocked.
- **Derived, not marked:** the plan and library keys are derived from the current state, not recorded at the change, so undoing an Apply brings them back, an un-archived draft that is out of date or a recovered file shows them, and an Apply clears them by doing the work. A **blocked** copy or rebuild is never pending (it would stay pending forever): it shows as `plan.libraryBlocked` / `plan.rebuildBlocked` in `plan.warning.list`, as before.
- **Consistency scan on open = the tool scan.** Draft plans and library copies need no scan (derived above); `toolScan` marks every unlocked operation whose tool is absent or does not fit (`field: 'tool'`, source `system:open`). The marks stay until the next successful Apply (undoing that Apply does not bring them back); the auto choice then picks the tools. A part that does not load is skipped.
- **`plan.draftFollow`** rebuilds every `draft` plan whose part has pending design keys (or that has its own `design` key) and differs from its part, then re-imports the copies of pending library items in every `draft` plan. Outcome per plan: `rebuilt`, `followed` (only copies changed) or `blocked` with `reason` (`rebuildBlocked: …`, `libraryBlocked: …`; several joined by `; `).
- **Library follow is no longer dispatched:** the app host's per-change `followLibraryChanges` (one `system` undo step per copy) and `plan.libraryItem.update`'s `followOnly` arg are removed. A window's library edit is pending in every open project with an affected `draft` plan until its Apply; an agent's library write auto-applies its bound project ([§ Agents](#agents-mcp-and-cli)).
- **Toolpath apply job** (`plan.toolpaths`): for every kept-current plan (`ToolpathCache.generated(planId)`: a toolpath was stored or a cache hit remembered for one of its operations, so `plan.export` counts too) whose inputs are not all cached, `plan.toolpath.generate { planId }` with key `toolpaths:<planId>`. A plan with error findings (`planOperationInputs` fails) gets no job: it would fail at once and every later Apply would retry it.
- **`pendingApply` flags:** `design.warning.list` sets `pendingApply: true` (absent otherwise, to keep warnings comparable with command results) on `dfm.toolUnfit` / `dfm.toolNotInLibrary` of an unlocked operation with a pending key (a changed stock or a new part: all of its operations); `plan.stale.list`, `plan.warning.list` and `plan.toolpath.get` return `pendingApply: boolean` from `planPendingApply` (a plan key of the plan; for a `draft` plan also a design key of its part or a pending library item it copies).
- **Un-archiving applies first** (`plan.status.set` without `status`): it may restore `draft`, which rebuilds in the command.
- **No UI trigger until P3:** windows never auto-apply, so in the UI design edits reached draft plans and tools only on save, export, run start or the plan commands that apply first; P3 added Enter, Cmd/Ctrl+Enter and the button.

## Implementation (task P3)

Code: `src/renderer/src/state/pending.ts` (window pending store), `ui/ApplyButton/` (`ApplyButton`, `ApplyScope`), `shell/ApplyControl.tsx`, `shell/AppShell.tsx`, `shell/useAppCommands.ts` (keys and the menu item), `messages/apply.ts`, `src/main/menu.ts`; outdated marks in `ui/WarningList`, `modes/design/DesignInspector.tsx`, `modes/plan/PlanNavigator.tsx`, `PlanSummary.tsx`, `PlanStatus.tsx`, `viewport/RunLayer.tsx`. Choices made with the implementation:

- **Pending store per window:** reads `project.pending.get` on every replica event (the action log carries every source's edits, so agents' edits update the count live), on window focus and after the window's own `library.*` calls (library edits from another window show on focus or the next project event). Reads are coalesced; `version` bumps when the answer changes, and the `pendingApply` reads (design warnings, plan data) include it in their re-read tag, since an Apply that changes nothing in the document makes no new revision.
- **Enter applies through a context:** the shell wraps everything in `ApplyScope` with its Apply; `QuantityInput` and the inspectors' name fields call it after a successful commit. `Dialog` and the stock setup set the scope to `null` (local form state, never apply); so does the Shape Editor window (hardening DF510: it has no Apply button, an Apply per Enter doubled its undo steps, [ui.md § Shape Editor window](../conventions/ui.md#shape-editor-window-df94)). An invalid value commits nothing and does not apply; an unchanged value + Enter applies the rest.
- **Order:** the Apply is sent after the commit's call; IPC and the dispatcher queue are FIFO, so the commit always lands first. No in-flight tracking.
- **Cmd/Ctrl+Enter:** a window key handler plus the native menu item Edit → "Apply changes" (`CmdOrCtrl+Enter`, menu action `project.apply`) with the usual echo guard. In a field it is Enter (the field applies and marks the key handled); from the menu while a field has focus, the field is committed first (blur, refocus). Both do nothing while a modal dialog is open (`data-modal-dialog` on `Dialog` and `ConfirmDialog` content). The shortcut list shows it in the project group.
- **Button states** from the store: unknown → clean; failed (this window's Apply returned an error) → "Apply failed" (retry; the error text in the tooltip); apply jobs of the last Apply running → "Applying…" after `--delay-indicator` with the ring from those jobs' progress (indeterminate without totals); pending → "Apply N"; another source's `project.apply` event with `changes > 0` → "Applied by agent" (or command line, …) for 2 s. Hidden is `inert` + `aria-hidden`, so the collapsing slot keeps its content for the exit animation.
- **Tooltip** is a `Tooltip` with `rich`: title and shortcut, the concept text, the grouped list ("Pocket 1: depth, corner radius · Drilling 2 added · (and n more)", field paths in words). No `Term` links: tooltips are not interactive ([known issue](../plans/archive/v0.2.md#known-issues-and-risks)).
- **Live region** beside the slot (polite, no `status` role so it does not compete with the status bar's): the count after 1 s without changes, "Changes applied" after this window's Apply, "Applied by agent", "Apply failed".
- **Outdated marks:** a `pendingApply` tool warning is soft with a clock and "May change on Apply…" and is left out of the status bar count; a plan whose inputs wait for Apply shows a pending notice in the navigator ("Design changes not applied yet. This draft plan updates on Apply." for a draft, instead of the stale notice and library copies; "Changes not applied yet…" otherwise) with "Apply now", mutes its checks ("Outdated until Apply.") in the inspector and status popover, and the plan scene dims the toolpaths of stale or pending operations (`MIX.outdated`). The plan data reloads when a `plan.toolpath.generate` job finishes.
- **Not built (later, moved out of v0.2 at its close):** the draw-in of regenerated toolpaths ([§ Stale derived results](#stale-derived-results)); they appear without it, so reduced motion has nothing to drop there. The tool field's "Chosen again on Apply" mute came with F5 ([design-v0.2.md § Implementation (task F5)](../modes/design-v0.2.md#implementation-task-f5)), with the last `toolChanges` per operation kept in the pending store.

## Testing

Per [testing.md](../conventions/testing.md), when implemented:

- Core: pending keys from patches (by value, gestures count once, edit back removes); markers through undo/redo of Apply and of edits, empty Apply, the history cap; consistency scan on open; hook order; Apply failure leaves everything unchanged; `applyFirst` commands; auto-apply in one queue turn; `apply: false` batching; baseline-rule exemption.
- Exit-criteria flows over MCP and `batch` unchanged apart from `applied` in results; UI e2e with Enter and the button.
- Components: button states, tooltip, keys, reduced motion, axe.
