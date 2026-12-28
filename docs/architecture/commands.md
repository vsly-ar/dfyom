# Command layer

Status: implemented · Decision: [ADR 0005](../decisions/0005-shared-command-layer.md) · Errors: [error-handling](../conventions/error-handling/README.md) · Agent mapping: [llm-api.md](llm-api.md)

Every state change or privileged action is a **command**; every read an agent can make is a **query**. Both are defined once in `src/core/commands/` and dispatched by thin adapters (UI via [IPC](overview.md#ipc), MCP and CLI per [ADR 0011](../decisions/0011-mcp-and-cli-agent-api.md)). Adapters only map input → `dispatch` → output; they contain no domain logic.

## Files

The code is the contract; each file's header links back here. Adapters: IPC, MCP and CLI over the shared session core ([llm-api.md](llm-api.md), task 3.10).

| File                                    | Contents                                                                                                                                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/commands/define.ts`           | `DocumentCommand`, `EffectCommand`, `JobCommand`, `BuiltinCommand`, `QueryDef`, `DocumentHook`, …                                                                                                                       |
| `src/core/commands/context.ts`          | `CommandContext`, `JobContext`, `Source`, `IdGenerator`, `Clock`, `Services` (ports)                                                                                                                                    |
| `src/core/commands/registry.ts`         | Registries of both scopes ([llm-api.md](llm-api.md#app-scope-and-project-scope)) and the machine scope ([DF80](llm-api.md#machine-scope-df80)): `PROJECT_*`, `APP_SCOPE_*`, `MACHINE_SCOPE_*`, `APP_HOOKS`; name checks |
| `src/core/commands/dispatcher.ts`       | Per-project queue and pipeline ([below](#dispatcher-pipeline)); `dispatch`, `query`                                                                                                                                     |
| `src/core/commands/args.ts`             | `parseArgs`: args shape check that rejects unknown keys ([pipeline](#dispatcher-pipeline))                                                                                                                              |
| `src/core/commands/history.ts`          | Immer setup, patch execution, undo/redo stacks, gesture merging; `history.undo`/`history.redo`                                                                                                                          |
| `src/core/commands/action-log.ts`       | Event types, ring buffer, subscriptions                                                                                                                                                                                 |
| `src/core/commands/jobs.ts`             | `JobHandle`, progress, pause/resume/abort, `WorkerPort` (+ in-process stub); `job.*` control commands                                                                                                                   |
| `src/core/commands/permission.ts`       | `PermissionPolicy` port and the default policy                                                                                                                                                                          |
| `src/core/commands/json-schema.ts`      | Tool descriptors from Zod                                                                                                                                                                                               |
| `src/core/commands/testing.ts`          | Test helpers ([Testing](#testing))                                                                                                                                                                                      |
| `src/core/commands/commands.fixture.ts` | Test-only commands used by the command-layer tests                                                                                                                                                                      |
| `src/core/project/document.ts`          | `ProjectDoc` – the state document commands act on: `{ name, unitSystem, parts, snapshots, plans }`                                                                                                                      |

## Naming

- `<area>.<object>.<verb>`, lowercase, camelCase within a segment: `design.pocket.add`, `plan.operation.move`, `run.job.start`. Area-level actions have two segments, `<area>.<verb>`: `history.undo`, `job.abort`. An object inside another may add one segment, `<area>.<object>.<object>.<verb>`: `plan.design.operation.update` (an operation of a plan's design snapshot). Names are unique across commands and queries (`NAME_PATTERN` in `registry.ts`).
- Areas: `project`, `design`, `plan`, `run`, `library`, `feedsSpeeds` (calculator, [feeds-speeds.md](feeds-speeds.md#api)), `history`, `job`, `app`.
- Command verbs: `add`, `update`, `remove`, `move`, `apply`, `generate`, `start`, … Query verbs: `get`, `list`, `find`, `preview`, `suggest`.
- The name is the stable id used by UI, agents, CLI, logs and `EntryPoint.name` ([boundaries.md](../conventions/error-handling/boundaries.md#entry-points-ui-agent-cli-automation)). Transport-specific renaming (e.g. `.` → `_` for clients that reject dots) lives in the MCP adapter.

## Command definition

```ts
// src/core/commands/define.ts
type CommandKind = 'document' | 'effect' | 'job'

interface CommandMeta<A> {
  readonly name: string // naming convention above
  readonly summary: string // agent/tool description; imperative, one sentence
  readonly title: (args: A, docs?: { before; after }) => string // UI label, undo menu text ("Add pocket"); a document command's also sees the document before and after its run ("Change Segment 2 radius")
  readonly machine: boolean // affects a real machine → permission check
  readonly agentTool?: false // v0.5 RV1: not listed as an agent tool (UI-only controls)
}

interface DocumentCommand<S extends z.ZodType, R> extends CommandMeta<z.output<S>> {
  readonly kind: 'document' // sync, undoable, changes ProjectDoc only
  readonly args: S
  readonly result: z.ZodType<R>
  readonly run: (draft: Draft<ProjectDoc>, args: z.output<S>, ctx: CommandContext) => AppResult<R>
}

interface EffectCommand<S extends z.ZodType, R> extends CommandMeta<z.output<S>> {
  readonly kind: 'effect' // async, not undoable, never touches ProjectDoc (save, export, jog)
  readonly args: S
  readonly result: z.ZodType<R>
  readonly run: (doc: ProjectDoc, args: z.output<S>, ctx: CommandContext) => AsyncAppResult<R>
}

interface JobCommand<S extends z.ZodType, R> extends CommandMeta<z.output<S>> {
  readonly kind: 'job' // long-running; dispatch returns { jobId } at once
  readonly args: S
  readonly result: z.ZodType<R>
  readonly run: (doc: ProjectDoc, args: z.output<S>, ctx: JobContext) => AsyncAppResult<R>
}

interface CommandContext {
  readonly source: Source // { kind: EntryPoint['kind']; id: string } – window, agent session, script
  readonly ids: IdGenerator // deterministic in tests
  readonly clock: Clock
  readonly services: Services // injected ports; keeps src/core headless
}
interface JobContext extends CommandContext {
  readonly signal: AbortSignal
  readonly progress: (p: { done: number; total?: number; label?: string }) => void
  readonly checkpoint: () => Promise<void> // resolves when not paused; rejects (AbortError) once aborted
}
```

The sketch above is abridged; `define.ts` and `context.ts` are the contract. Differences there: `run`/`title` are method signatures (so typed definitions fit the registry's `AnyCommand`), and a fourth kind, `builtin`, marks commands the dispatcher executes itself (`history.undo`/`history.redo`, `job.pause`/`job.resume`/`job.abort`). `Services` has the `workers` port, the optional `library` service ([library.md](library.md#storage)), the optional `project` session ([persistence.md](persistence.md#files), used by `project.save`) and the optional `exportFiles` port (atomic gCode file writes, used by `plan.export`, [grbl.md](grbl.md#plan-export-command)) and the optional `host` port of the app-scope dispatcher (the `project.*` lifecycle, [llm-api.md](llm-api.md#app-scope-and-project-scope)); queries receive `services` too. The optional `machine` port is the app instance's machine connection (`MachineService`, [run-v0.1.md](../modes/run-v0.1.md#commands-and-queries)); absent, run commands fail with `run.notConnected`. The optional `region2d` port is the [2D port](shapes.md#where-the-2d-layer-runs), loaded at host start; absent, the `design.shape.*` commands and queries fail with `internal.unexpected` (v0.3 K2, [shapes.md](shapes.md#implementation-k2)). `JobContext` also carries the dispatcher's `jobId`.

Rules:

- `undoable` is not a flag: it follows from `kind` (`document` = undoable, others = not).
- A `document` handler is **synchronous** and pure apart from the draft and `ctx.ids`/`ctx.clock`. It never awaits, never dispatches, and calls no services except synchronous reads of the library (`services.library.lookup`) to take a snapshot ([library.md](library.md#snapshots)); redo replays patches, so the read is not repeated.
- Shared domain logic is called as plain functions from `src/core/<domain>`, not via nested dispatch. One command = one undo step.
- Args use the [quantity](quantities.md) DTOs as entered (e.g. `"1/16\""`); models are built inside the handler with `Model.create()` and their `AppError`s returned unchanged.
- `effect` and `job` handlers read the immutable `ProjectDoc` snapshot current at start; a job that must change the document does so with one follow-up document command ([Jobs](#long-running-commands-jobs)).
- A document command whose input must first be read from outside (a file) declares a [`prepare`](#prepared-input) step; `run` itself stays synchronous.

### Prepared input

Added with plan task R2 for `design.reference.import` ([reference-model.md](../modes/reference-model.md#commands-and-queries)): one gesture ("import this STL") must be one undoable command for UI, MCP and CLI alike, but its input is a file to copy and parse first.

- `DocumentCommand.prepare?(doc, args, ctx): AsyncAppResult<P>` runs in the command's queue turn after the revision and permission checks and right before the draft, so no other command can change the document in between. Its value is passed to `run(draft, args, ctx, prepared)`.
- `prepare` may await and call services (`ctx.services.project.importAsset`, `ctx.services.workers.run`, …); it never touches the document. Its side effects must be harmless if the command then fails or is undone: e.g. a content-addressed asset copy, which [persistence](persistence.md#assets-and-references-v02) cleans up when nothing references it.
- An `Err` (or throw → `internal.unexpected`) of `prepare` fails the command like a handler error: no draft, no commit, one logged failure. Undo and redo replay patches, so `prepare` never runs for them; `runCommand` (tests) does not run it — test such commands through a dispatcher.
- It holds the project queue while it runs (like an effect), so it is for work of about a second (the STL parse, [budget](../modes/reference-model.md#performance)), not for jobs.

## Project state

- `ProjectDoc` is one immutable tree (records keyed by id) of **plain JSON DTOs**; handlers build models from them with `Model.create()` and write DTOs back, so patches and the log stay JSON – the content of the [working folder documents](persistence.md#files-and-folders). Each committed change increments `revision`.
- Document handlers mutate an **[Immer](https://immerjs.github.io/immer/) draft** (dependency `immer`, MIT); the dispatcher derives forward and inverse **patches**. Handlers contain no undo code.
- **Immer configuration** (`history.ts`): a dedicated `Immer` instance (no global settings shared with other code), `enablePatches()`, and **auto-freeze on** – every committed document is deeply frozen (initial documents too), so snapshots read by effects, jobs, replicas and history entries cannot be mutated by accident. Cost: freezing the changed subtrees on each commit.
- `revision` lives in the dispatcher, not in `ProjectDoc` (so it never appears in patches). It only grows: undo and redo are commits too and increment it.
- Not in `ProjectDoc` (so not in undo): selection, camera, panel layout (UI state per window), run/machine state (owned by the utility process, [ADR 0008](../decisions/0008-threading-split-by-job.md)), job state, derived caches.
- The authoritative `ProjectDoc` lives in the **main process**: one dispatcher per open project (works headless and for attached agents). Renderers and workers hold read replicas kept current by the patch stream; UI edits cost one IPC round trip.

## Dispatcher pipeline

`dispatch(name, rawArgs, source, opts?: { expectedRevision?: number; gesture?: string }): AsyncAppResult<CommandOutcome>` – adapters call it inside `atBoundary`. `gesture` marks a step of a live edit ([Gestures](#gestures-live-edits)); only the UI adapter passes it.

| #   | Step                                                                                                   | Failure              |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------- |
| 1   | Look up `name` in the registry                                                                         | `command.unknown`    |
| 2   | `parseArgs(def.args, rawArgs, name)` (`args.ts`): Zod shape check, then unknown keys at any depth      | `input.malformed`    |
| 3   | Enqueue on the project's FIFO queue ([Concurrency](#concurrency))                                      | –                    |
| 4   | Revision check ([Stale writes](#stale-writes))                                                         | `command.conflict`   |
| 5   | If `def.machine`: `policy.check(def, args, source)` – rules in [run.md#safety](../modes/run.md#safety) | `permission.denied`  |
| 6   | Execute by kind (below); stray throws → `internal.unexpected`                                          | handler's `AppError` |
| 7   | Emit one action-log event (success **and** failure)                                                    | –                    |

**Unknown keys** in args are rejected for every command and query (also by `runCommand`): Zod strips them, so a mistyped optional key (`dept` for `depth`) would silently take the default. Each key of the raw args must survive in the parsed value; one issue per unknown key, path = the key's path (`['shape', 'radius']`), rule `unrecognized_keys`. Reported once the shape check passes.

Execute `document`: `createDraft(doc)` → `run` → the [document hooks](#document-hooks) on the same draft → on `Err` (of the handler or a hook) drop the draft (state, history and revision unchanged: **no partial patches**) → on `Ok` `finishDraft` with patches; empty patches = no-op, no history entry; otherwise commit, `revision++`, push history entry (or merge it into the top one, [Gestures](#gestures-live-edits)), clear redo stack, publish patches.

`CommandOutcome` is `{ value, revision }`: the handler's result and the revision after the command; a job's `value` is `{ jobId }`. Steps 1–2 fail before queueing but are still logged (step 7). A rejected or failing command never blocks the queue.

Robustness rules (all tested in `dispatcher.test.ts`):

- `dispatch` never rejects and `query` never throws: any stray throw (schema, handler, title) becomes `internal.unexpected`.
- A command, query, Apply or compute job during which the dispatcher's 2D port trapped fails with the `trap` error, before any commit; a query's `trapped(e)` may answer instead ([shapes.md § Traps of the library](shapes.md#traps-of-the-library), DF630).
- Everything that can fail – the handler, `title(args)`, the history entry's size – runs **before** the commit; after the commit nothing can throw, so there is never a changed document without its history entry.
- A document result that contains Immer drafts (e.g. `Ok({ d: draft })`) is a bug → `internal.unexpected`, no commit (drafts are revoked by `finishDraft`).
- Parsed args, patches and inverse patches are deeply frozen once and shared read-only by the handler, history entries and log events; event `args`/`outcome` are JSON copies, so freezing never touches caller-owned objects.

Error codes `command.unknown` (also for unknown queries), `command.conflict` (retryable) and `permission.denied` are in [`ERROR_CODES`](../../src/shared/errors/codes.ts).

The default `PermissionPolicy` (`permission.ts`) is conservative until [run.md#safety](../modes/run.md#safety) is specified: UI sources are allowed; every other source kind only on a connection the host reported as virtual, or to open a virtual one (the [rule in grbl.md](grbl.md#transport-and-sender)); anything else is denied. `check` receives the dispatcher's `services` to see the connection. The port is injected per dispatcher (`createDispatcher({ policy })`) and may be async.

## Document hooks

A **document hook** (`DocumentHook` in `define.ts`) runs after every successful `document` command, on the same draft and before the commit, so its changes join the command's patches: one commit, one history entry, one undo step. Hooks let a module keep derived document state in step with commands it does not own, without changing those commands' handlers.

- Registered in the registry (`createRegistry({ hooks })`; the app's are `APP_HOOKS`) and run in that order by the dispatcher; `runCommand` runs them only when passed.
- Same rules as a document handler: synchronous, no dispatch, only synchronous library reads. A hook decides from the command's name and args whether it applies.
- An `Err` of a hook (or a throw → `internal.unexpected`) fails the whole command with the hook's error (context `hook <name>`): the document stays unchanged.
- Undo and redo replay the patches, so hooks never run for them.
- v0.1: `plan.draftAutoRebuild` rebuilds the `draft` plans of the part after a `design.*` command; it never returns `Err` (a plan that cannot follow is skipped and reported), so design commands behave the same with or without plans ([plan-v0.1.md](../modes/plan-v0.1.md#implementation-task-213)).
- **v0.2 (D13, accepted; tasks P1, P2):** decision-making derived work moves from document hooks to **apply hooks**, run once by `project.apply` over all pending changes; `plan.draftAutoRebuild` became the apply hook `plan.draftFollow` (P2), so the app registers no document hook ([apply.md](apply.md#apply-hooks)).
- **v0.4 (F5):** `design.clonesFollow` re-runs every Clones expansion whose source changed, after any document command but `design.clones.*` (which expand themselves): an instant reaction ([apply.md § Rules for new reactions](apply.md#rules-for-new-reactions)), so a source edit and its instances are one undo step. A source edit that breaks its Clones (sources on two faces, a referenced instance gone, over the limit) fails the command ([design-v0.4.md § Implementation (F5)](../modes/design-v0.4.md#implementation-f5)). Since DF685 it first moves a source that an `on` change left on two faces as one: the other items' own update commands run on the same draft (the registry hands the hook its commands by name; [features.md § Editing the source](../modes/features.md#editing-the-source)).
- **Edge breaks (EB1):** `design.edgeBreakFollow` re-expands every edge break of a part the command changed whose owned chamfers are no longer its expansion (a target moved before or after it, a target's edge changed kind), writing only what changed, then settles; it runs after `design.clonesFollow`. A target that turned ineligible is kept and expands to nothing (finding `dfm.edgeBreakTarget`) instead of failing the command ([proposal-edge-finishes.md § Targets and staying valid](../plans/proposal-edge-finishes.md#targets-and-staying-valid)).
- **Patterns P4 follow-up:** `design.patternFollow` re-expands every pattern of a part whose part record or stock snapshot the command changed when its owned records are no longer what it expands to (a through pocket's depth after a stock thickness or a lower pattern's depth, the face rectangle of the owned shape after a stock size change), in design order, writing only what changed; it runs before `design.splitFollow` (pieces copy the source's records). A pattern that no longer places fails the command (issues at `features.<id>.<field>`) ([patterns.md § Implementation (P4)](../modes/patterns.md#implementation-p4)).
- **Disabling (hardening DF106):** `design.disabledFollow` runs after the pattern follow and before the split follow, on every part a design command changed that has a disabled list: it drops the ids of removed items and refuses a command after which a new item would build on a disabled one (`model.invariant`, rule `disabledTarget`: a chamfer on its edge, an operation on its floor, Clones of it) ([design.md § Disabling operations and features](../modes/design.md#disabling-operations-and-features-df106)).
- **Split parts 4a:** `design.splitFollow` regenerates the pieces of every split source whose part record or stock snapshot the command changed (pieces are derived parts, so a source edit and its pieces are one undo step), removes orphan pieces, and refuses a design command on a piece (`model.invariant`, rule `derivedPart`) except a rename. `design.split.set` regenerates itself ([split-parts.md § Implementation (4a)](../modes/split-parts.md#implementation-4a)).
- **Tiling (DF184):** `plan.tilesFollow` runs last: in every plan with tile setups, the tile whose operations the command changed (else tile 1) gives its group's list, the copies follow keeping their ids by `tileOf`; a broken group is dissolved ([tiling.md § Tile copies follow tile 1](../modes/tiling.md#tile-copies-follow-tile-1)).
- **Setup passes (Plan workbench PW4):** `plan.passesFollow` runs after it: in every plan the command changed, each pass's targets move with their operations (to the operation's setup, or parked with a parked operation; a pass left without targets is dropped), an operation that comes back gets its earlier passes, a new operation its default passes, and each setup's passes stay in machining order (`syncPasses`, `src/core/plan/passes/follow.ts`; [proposal § Implementation (PW4)](../plans/proposal-plan-workbench.md#implementation-pw4)).
- **Round bar (DF1532):** `design.barLimits` runs after the followers: it refuses a command that would give a round bar what it does not take ([library.md § Shape](library.md#shape-df1532)); what a document already had stays editable.
- **Used ids (alpha C1):** `design.lastIds` runs last: it notes the numbers of the items the command and the other hooks removed ([design.md § Ids are never used twice](../modes/design.md#ids-are-never-used-twice)).

## Undo / redo

- One **linear** history per project, shared by all sources: anyone undoes the top entry, whoever made it; the `undo`/`redo` event and the entry show whose step it was. `history.undo` / `history.redo` are commands (logged, agent-callable) that create no entry of their own.
- Entry: `{ seq, command, args, source, title, patches, inversePatches, revisionBefore, revisionAfter, at, gesture? }`.
- Undo applies the top entry's `inversePatches`; redo re-applies `patches` – handlers are never re-run, so generated ids and timestamps stay stable. One addition: a step that takes ids away also writes `lastIds` (a patch of its own in the event), so [their numbers are not given again](../modes/design.md#ids-are-never-used-twice).
- Any new document commit clears the redo stack. Most gestures produce one command each; a live edit that commits several steps is merged into one entry ([Gestures](#gestures-live-edits)).
- `effect`/`job` commands never touch history. Opening or resetting a project starts an empty history.
- Undo history is kept **in memory only** in v0.1, capped by count/size (defaults: 500 entries, 50 M chars of JSON counting args, patches and inverse patches; oldest dropped first, the newest entry is always kept); it is lost on close or crash.
- The entry `seq` is the action-log `seq` of the command event that created it.
- Undo/redo with nothing to do returns `Ok({ entrySeq: null })` and is logged as a plain `command` event; a real step returns `{ entrySeq }` and is logged as an `undo`/`redo` event.
- **v0.2 (D13, accepted; task P1):** `project.apply` adds its own entry ("Apply N changes") and an apply marker that moves with undo/redo and defines the pending changes ([apply.md § Baseline and undo](apply.md#baseline-and-undo)).

### Gestures (live edits)

A **gesture** is one user interaction that commits several steps live, e.g. the −/+ buttons of a field's adjust panel ([ui.md](../conventions/ui.md#quantity-and-expression-input)): the model, viewport, warnings and plans follow every step, yet the session is one undo step. Decided 2026-11-21 (D9).

- The UI gives each gesture a unique id and dispatches every step with `opts.gesture`. The id lives only in the UI: the dispatcher keeps no gesture state beyond the history entry, so a gesture "ends" simply by no longer being used.
- **Every step is a full commit:** `revision++`, one action-log `command` event (carrying `gesture`), patches published, [hooks](#document-hooks) run. Evaluation, replicas and agents follow each step.
- **Merging:** a commit is merged into the top undo entry when that entry has the same `gesture` and the same source, and nothing was committed since (`entry.revisionAfter === revision`; any other commit, undo or redo – from any source – ends the merge). Merging appends the step's patches, prepends its inverse patches, takes the step's `args`, `title`, `revisionAfter` and `at`, and keeps the entry's `seq` and `revisionBefore`. Otherwise the step pushes a new entry as usual.
- **Compound gestures** (hardening U4, 2026-11-23; until then the command had to match too): one interaction that needs commands of different kinds sends them all with one gesture id, e.g. the shape picker's "New shape…" (`design.shape.add`, then `design.<kind>.update` placing it), and is one undo step. A step of another command keeps the entry's `command`, `args` and `title`, so the first step names the gesture ("Undo Add shape"). The adjust panel's steps are all one command, as before. Recreate operations' preview (hardening DF591, [ui.md § Import files](../conventions/ui.md#import-files-v06-im9)) is a compound gesture too: its shape imports and adds are on the part until the dialog's Close cancels it or Add keeps it.
- The redo stack is cleared by every step. The size accounting adds each step's size to the merged entry (args counted per step, an over-estimate), and the cap applies to it like to any entry.
- **Cancel:** `history.undo { gesture }` undoes the top entry only if it belongs to that gesture and to the calling source, and **discards** it (it never reaches the redo stack, so a cancelled preview cannot be redone). Logged as an `undo` event like any undo. If the top entry is anything else (someone committed after the gesture, or it was undone), it does nothing and returns `{ entrySeq: null }`; the UI keeps the value and says so, it never forces the revert.
- Stale writes are unchanged: steps and cancels follow the [rule](#stale-writes) of their source (UI sources are never rejected).

### Script undo groups (code mode)

A script run by `execute` ([llm-api.md § Code mode](llm-api.md#amendment-code-mode-df186)) is one undo step (CQ5, [ADR 0023](../decisions/0023-code-execution-agent-surface.md)). It reuses the gesture mechanism:

- The script runner dispatches every call of one script with `opts.gesture = "script:<id>"` (the session passes it to project-scope document commands only). The id is the runner's; the dispatcher keeps no script state.
- **Merging over automatic applies:** each agent edit is auto-applied, and the Apply joins the edit's entry (DF153, [apply.md](apply.md#agents-mcp-and-cli)) and marks it. A gesture step may merge into a top entry with an apply marker **when that marker came from an automatic Apply joined into the entry** (`History.topAutoApplied`); the merged entry keeps the marker until the step's own Apply moves it, so the baseline stays the document after the last Apply and pending changes are computed as before. An explicit `project.apply` (after `apply: false` edits) or the UI's Apply still ends a gesture. UI gestures never auto-apply, so their rule is unchanged.
- **The entry** keeps the first step's command, args and title ("Undo Add pocket") and its `gesture`; a merged automatic Apply keeps the entry's gesture too.
- **Ends of the group:** as for gestures, any commit, undo or redo by another source (or by the same source outside the script) in between ends the merge; the script's next edit starts a new entry. A script then takes more than one undo; `history.list` shows it.
- **Undo inside a script** takes back everything the script changed so far, not its last call: the steps are one entry already. `history.undo`'s summary says so (hardening DF1591); it is a script's own rollback, so it is not refused.
- **No rollback:** a script that throws leaves its committed steps in the entry; the agent undoes them with one `history_undo`.

## Action log

Observable stream of everything dispatched, for attached agents ([principles §2](../principles.md#2-llm-first)), the UI history panel and tests.

```ts
// src/core/commands/action-log.ts
interface EventBase {
  seq: number
  at: string
  source: Source
  revision: number
}
type ActionEvent = EventBase &
  (
    | {
        type: 'command'
        name: string
        args: unknown
        outcome: ResultWire<unknown>
        patches?: readonly Patch[]
        gesture?: string // a live-edit step (Gestures above)
      }
    | { type: 'undo' | 'redo'; entrySeq: number; patches?: readonly Patch[] } // patches applied (undo: inverse)
    | {
        type: 'job'
        jobId: string
        name: string // the job command
        state: 'started' | 'paused' | 'resumed' | 'finished'
        outcome?: ResultWire<unknown> // on 'finished'
      }
  )

interface ActionLog {
  subscribe(filter: LogFilter, listener: (e: ActionEvent) => void): () => void // filter: sources, names, withPatches
  since(seq: number, filter?: LogFilter): readonly ActionEvent[] // replay after reconnect (bounded ring buffer)
  readonly lastSeq: number
}
```

- `args` are summarized with `summarizeArgs`; patches are included only when the subscriber asks (replicas do, agents usually don't). Undo/redo events carry patches too, so a replica can follow the document from the log alone.
- `outcome` is the command's value (not the whole `CommandOutcome`; the event has its own `revision`).
- Each dispatch logs exactly one event: an `undo`/`redo` event for a real history step, otherwise a `command` event (also for `job.*` control and the dispatch that starts a job). Job lifecycle events (`started`, `paused`, `resumed`, `finished`) are additional events emitted on actual state changes.
- `names` filters match `history.undo`/`history.redo` for undo/redo events and the job command's name for job events.
- `since` returns only what the ring buffer still holds (defaults: 1 000 events and 20 M chars of event JSON, oldest dropped first, the newest always kept): a subscriber that sees a gap after its last `seq` must resync the full document.
- Events are deeply frozen. Listeners run synchronously in the dispatcher; a throwing listener is isolated (the others still run, the dispatch is unaffected) and reported as `internal.unexpected` to the optional `onListenerError` callback (`createDispatcher({ onListenerError })`), otherwise dropped.
- Queries and job progress ticks are not logged here (progress: [Jobs](#long-running-commands-jobs)).
- The log is not the persisted project history; persistence stays as defined in [persistence.md](persistence.md). MCP mapping: [llm-api.md](llm-api.md).

## Queries

```ts
interface QueryDef<S extends z.ZodType, R> {
  readonly name: string // e.g. design.pocket.get, plan.operation.list
  readonly summary: string
  readonly args: S
  readonly result: z.ZodType<R>
  readonly run: (doc: ProjectDoc, args: z.output<S>, ctx: QueryContext) => AppResult<R>
}
```

- Side-effect free; read the latest committed snapshot without queueing (immutable state is always consistent); no history, no action-log event.
- Every query result carries the `revision` it read (`query(name, rawArgs, source): AppResult<{ value, revision }>`), so an agent can pass it as `expectedRevision`. A successful query records the source's read revision ([Stale writes](#stale-writes)).
- The UI may call the same query functions directly on its replica.

### Async queries

Added with hardening DF60 ([ADR 0021](../decisions/0021-async-queries.md), [reference-tools.md](../modes/reference-tools.md)): a query whose answer needs the compute worker (the reference mesh it keeps per asset) is an **async query**, `AsyncQueryDef` with `async: true` and `run(…): AsyncAppResult<R>`, defined with `defineAsyncQuery` (`define.ts`).

- `Dispatcher.queryAsync(name, rawArgs, source)` runs any query, sync ones included; `query()` refuses an async one (`internal.unexpected`, "use queryAsync"). The session route (MCP, CLI, GUI windows) always calls `queryAsync`, so agents see one kind of query; the session's `peek()` (sync queries the result shaper reads for its summaries) stays on `query()`.
- It reads the snapshot committed **when it starts** and never enters the queue, so edits and other queries go on while it waits; the outcome names that start `revision`, and the source's read baseline is recorded at it (conservative: an edit made meanwhile by another source still counts as unseen, [Stale writes](#stale-writes)).
- Still side-effect free: no history, no action-log event, no document change; `readsDocument` as for queries. A stray throw becomes `internal.unexpected` (`tryAsync`), worker failures come back as their `AppError`.
- Not a job: no `jobId`, no progress, no pause or abort. Work that may take seconds or should be cancellable stays a `job` ([below](#long-running-commands-jobs)); an async query is for reads in the interactive budget (tens to a few hundred ms).
- Tools: one MCP tool like any query (`readOnlyHint`, `idempotentHint`); `tools.ts` and `json-schema.ts` take `AnyQueryDef`.

### Kept per plan record

One plan edit makes the Plan window ask for the operations, the findings, the pending changes and every toolpath. Without anything kept, each of these queries loaded the plan and evaluated all its operations again, on the main thread, which also delivers the window's input (hardening DF1212).

- **In core** ([kept-plan.ts](../../src/core/plan/kept-plan.ts)): a committed plan record is frozen, so its loaded plan, and by it each operation's evaluation, the plan's findings and the operations' inputs, are made once. A command's draft and an edited copy of an operation are always computed. The number of plans held is bounded, and a value made during a trap of the 2D library is not kept ([shapes.md](shapes.md#traps-of-the-library)).
- **Over IPC** ([toolpath-tags.ts](../../src/main/toolpath-tags.ts)): the reply of `plan.toolpath.get` to a window names its toolpath by a tag; a window that sends the tag it holds gets the answer without the moves. Plan and Run's scene keep the object they hold, so what is drawn from it stays (Run: a start reads the toolpaths again and draws the same lines, DF1502). Agents and the CLI always get the whole answer.
- **In the window**: the plan's data is loaded once the pending changes of the revision are known, and a load that a newer revision replaced asks for no toolpaths. Toolpaths that did not change stay the same objects, and their lines and GPU buffers are made again only when a drawn toolpath changed.

### Kept by content

An edit makes a new plan record, so what is kept per record is computed again, also where the edit changes nothing of it. The costly steps inside the queries are therefore kept by their **content** (hardening DF1257, [kept-by-content.ts](../../src/core/plan/kept-by-content.ts); measured in [proposal-plan-worker.md](../plans/proposal-plan-worker.md#measured)):

| Kept                | Key                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Touch-off spot      | The surface's patch, the tool's radius, the plate, the bridging plate, the spot grid and the setup's WCS (`surfaceSpot`)                                                        |
| Face less a cut     | The two regions, each by a number that stands for its text ([kept-difference.ts](../../src/core/plan/kept-difference.ts), DF1512); boxes apart need no boolean and are not kept |
| Slots side by side  | The outlines the search reads, the stock and how far each one's cuts reach (`neighbourSlotFindings`, DF1512)                                                                    |
| Unmachined material | The operation's `inputHash`, which covers its keep-out (`unmachinedFindings`)                                                                                                   |
| Workholding check   | The whole `CheckInput` of a setup's program, each operation's moves by the identity of their list; also the clamp terms of the stickouts (`keptMoveCheck`)                      |

- **The key is everything the computation reads,** written as text from its arguments, never a revision or a hand-written list of what matters: an undo finds the answer again, and a kept answer cannot be stale. Toolpath moves are too long to write out: their list stands for them, as moves are never changed in place and a regenerated toolpath is a new one. Setup links, the material check and the holder check have such keys of their own.
- **An agent's `plan.operation.update` waits for the findings** its reply states, computed on the main thread. At 41 copies (seven operations) command and reply hold it for about 0.5 s, the first one after a generation about 1.3 s (DF1512, 2026-12-27, load 16; before 0.9 s and 1.9 s).
- **After a generation** the setup links, the material, holder and workholding checks come from the toolpath lane, kept under the same keys ([workers.md](workers.md#the-checks-of-new-toolpaths-ke5)).
- **Exported programs** are kept by content too, with stricter rules: [grbl.md](grbl.md#a-program-is-made-once-alpha-pf3).
- **Bounded** by entries and by the keys' length; the least recently used goes first. No value made during a trap of the 2D library is kept ([shapes.md](shapes.md#traps-of-the-library)).
- **Tests:** `kept-answers.test.ts` compares every answer of the plan's queries with one computed afresh (`keptAnswers.on = false`, on an unfrozen copy of the document), over seeded edits, undo, Apply and generation. Whoever adds a kept answer adds the edits that change each of its inputs there. Searches are counted, not timed. Times: `plan-queries.perf.ts` (`npm run perf`).

### Kept without the workholding

Moving a clamp makes another plan record, so nothing kept per record was found again, though through depths, Z references, regions, necks and tool depths do not depend on what holds the stock (hardening DF1430).

- **`withoutHolding(plan)`** ([unheld.ts](../../src/core/plan/unheld.ts)) answers the same object for every plan that differs only in workholding, found by the text of all the rest. Memos by loaded plan take this view as their key **and as their input**: the view has no workholding, so a computation given only the view cannot read a clamp, and its value is never stale. What does read the workholding gets the plan itself.
- **The view's operations are equal to the plan's, not the same objects:** match them by id.
- **Only a committed plan makes a view.** A command's plan may find one; a plan spread from a loaded one is its own view.
- **Touch-off spots are a last step on top** ([DF1592](../modes/z-reference.md#clear-of-the-workholding-df1592)): the references found without the workholding are kept, and only a tool run with an item in the way of a spot looks again.
- **Clamps matter only where they are.** Uncut regions and necks are kept by the clamps close enough to change them.
- **Tests:** `unheld.test.ts`; the clamp moves of `kept-answers.test.ts` compare every answer with a fresh one.

### The pending set

`project.pending.get`, `plan.operation.list` and each `plan.toolpath.get` read the pending changes ([apply.md](apply.md#what-is-pending)). The dispatcher keeps the last set while nothing it was derived from has changed (hardening DF1259): the document, the baseline, the marks of the open scan, and what the sources read besides.

- **A source states what it reads** (`PendingSource.reads`): the `version` of the toolpath cache and of the library, which rise with every change that may alter an answer; the evaluation of each plan's part itself; the trusted-setup setting; the planner's flags. While one source states nothing, the set is derived on every read.
- A set derived during a trap of the 2D library is not kept.
- **Tests:** `kept-answers.test.ts` changes each of these with the document as it is and compares every source with itself before; whoever makes a source read something more adds it to `reads` and there.

## Long-running commands (jobs)

- `dispatch` of a `job` returns `{ jobId }` once started; the queue is released immediately.
- `JobHandle`: `state`, `progress` (throttled stream, separate from Results – [boundaries.md](../conventions/error-handling/boundaries.md#async-workers-cancellation)), `result: AsyncAppResult<R>`.
- Control: `job.pause`, `job.resume`, `job.abort` commands (agent-callable, logged). The built-in query `history.list` shows the undo/redo stacks (who made each step). Abort → `op.aborted`. Work runs in compute workers ([ADR 0016](../decisions/0016-compute-workers-in-dispatcher-process.md), [workers.md](workers.md)) or the utility process. Queries `job.get { jobId }` and `job.list` read jobs (state, progress, start revision, outcome).
- Undo: a job is not undoable. If its result changes `ProjectDoc`, it is applied by one `document` command at the end (one undo step), dispatched with `expectedRevision` = revision at job start → `command.conflict` if the inputs changed meanwhile. The handle exposes that revision as `startRevision`; in v0.1 the caller (adapter or script) dispatches the follow-up.
- Pausing takes effect at the handler's next `ctx.checkpoint()`. Aborting rejects every pending and later checkpoint with an `AbortError` (a handler may await several checkpoints concurrently; resume and abort wake them all); a job that ends after an abort yields `op.aborted`, unless it was [ready](#ready-before-finished). Controlling a finished job is a no-op that reports `{ state: 'finished' }`; an unknown `jobId` → `input.malformed` (issue rule `unknownJob`).
- **Pause policy** (`JobCommand.pause`, see [Pausing a job](#pausing-a-job)): how `job.pause` acts on a job; the default is the checkpoint pause above.
- The dispatcher retains the newest 100 finished jobs (`maxFinishedJobs`); older ones are evicted, after which `job(id)` returns `None` and `job.*` answers like an unknown id. The `finished` log event keeps the outcome.
- Heavy work goes through the `WorkerPort` in `ctx.services.workers`. In the app and CLI the port is the worker pool (`worker_threads` in the dispatcher's process, [workers.md](workers.md)); tests use the in-process fake; the handler itself runs in-process in the dispatcher's process.

### Ready before finished

A job whose result is usable before its last work calls `ctx.ready(value)` once (hardening DF1352; today `plan.toolpath.generate`, [workers.md](workers.md#the-trials-after-the-toolpaths-df1352), and `plan.operation.optimize`, [OP6](../plans/proposal-optimal-paths.md#optimize-op6)):

- The value has the shape of the job's result, and the rest of the run may only add to it. The result itself must say whether the rest is in.
- `job.get`/`job.list` carry it as `ready` while the job runs; the action log gets a `job` event with state `ready`. `finished` and `job.wait` are unchanged.
- An abort before it ends the job `op.aborted`. An abort after it stops only the rest: the handler's `Ok` counts.
- `ctx.onDocument(listener)` tells a job of every commit, undo and redo until it ends, so that it can stop work an edit made pointless. The listener runs inside the commit: it only takes note.

### Pausing a job

A job state never claims `paused` while the work it stands for goes on (hardening DF82: before, `job.pause` of a homing job marked it paused while the machine kept homing). A job command's optional `pause` (`JobPausePolicy`, `src/core/commands/define.ts`) says how `job.pause` acts:

| Policy                 | `job.pause`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Used by                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `checkpoint` (default) | `{ state: 'paused' }` at once; the handler parks at its next `ctx.checkpoint()`                                                                                                                                                                                                                                                                                                                                                                                                                                                 | compute jobs                                                                                                                     |
| `refuse`               | `job.notPausable` with the policy's message; the job runs on. `job.get`/`job.list` mark the job `pausable: false`, and the UI's job list offers no Pause for it                                                                                                                                                                                                                                                                                                                                                                 | `run.machine.home` (GRBL ignores a feed hold while homing; [run.md](../modes/run.md#1-emergency-stop-stop-and-reset))            |
| `handled`              | The handler holds its work through the hold it registered with `ctx.onPause({ hold, resume })`; `job.pause` answers `{ state: 'paused' }` only once `hold` resolved `Ok`, else its error (the job stays running). With no hold registered right now: `job.notPausable`. `job.resume` calls `resume` first. A hold the handler did not ask for (the machine's hold button or safety door, DF82) it reports with `ctx.adoptPause(true/false)`: the job is paused or running again, with its lifecycle event and no dispatch event | `run.machine.probeZ`, `run.job.start` (feed hold, paused at `Hold:0`; [run.md](../modes/run.md#1-emergency-stop-stop-and-reset)) |

The dispatcher still logs the `job.pause` / `job.resume` dispatch event before the `paused` / `resumed` lifecycle event (`JobRun.prepareControl` runs first, then the log, then the state change). `job.abort` is never refused. Tests: `src/core/commands/jobs.test.ts` (job pause policies), `src/main/host/machine-scope-stop.test.ts`.

## Concurrency

- One FIFO queue per project serializes all commands from all sources (UI windows, agents, CLI, scripts). Document commands are synchronous, so each runs atomically.
- `effect` commands hold the queue until done (save must see a stable doc); `job` commands do not.
- **Urgent** commands (`urgent: true`; never document writers) skip the queue and run at once, even while an effect waits for the machine: `run.machine.reset`, `run.machine.jogCancel` and the `job.pause` / `job.resume` / `job.abort` controls ([run-v0.1.md](../modes/run-v0.1.md#safety-v01)).

### Stale writes

- A **source** is a per-session identity: `{ kind: EntryPoint['kind'], id }` – `'ui' | 'agent' | 'cli' | 'automation' | 'system'` (one window, MCP session, CLI invocation or script run). The dispatcher records each source's last read revision (any query result) and last own commit.
- Only queries whose result depends on `ProjectDoc` count as a read: a query with `readsDocument: false` (e.g. `library.*.get`/`.list`, which read app data) records no baseline.
- `expectedRevision` is optional. If given, it must equal the current `revision` – for every source and every command kind. A matching `expectedRevision` is an explicit baseline: no prior read is needed.
- Without it, a command from any non-UI source (agent, CLI, automation, system) that can change `ProjectDoc` – a `document` command, `history.undo` or `history.redo` – is accepted only if every revision since that source's last read or last own commit was made by that same source (no baseline yet = rejected). Otherwise → `command.conflict`, whose message tells the agent to re-query and retry. Since own commits advance the baseline, this is implemented as "baseline = current revision".
- `effect`, `job` and `job.*` commands do not write the document and are not subject to the baseline rule (machine commands are gated by the permission policy instead).
- UI-source commands are never rejected by this check.
- A session whose `project.open`, `create` or `recovery.resolve` started the project's runtime has read it at the returned revision: the session core calls `Dispatcher.markRead(source, revision)`. Binding to a project someone else opened (`project.bind`, `alreadyOpen`) is not a read ([llm-api.md](llm-api.md#implementation-task-310)).
- `suspend()` refuses new non-urgent dispatches (`input.malformed`, rule `projectClosing`) and resolves when the queue has drained; `resume()` undoes it (project close).

## JSON Schema for agent tools

- `json-schema.ts` builds one descriptor per command/query: `{ name, description: summary, inputSchema: z.toJSONSchema(def.args, { io: 'input' }), listedInputSchema, outputSchema: z.toJSONSchema(def.result, { io: 'output' }) }`. `listedInputSchema` is `inputSchema` with the definition's optional `listedArgs` (top-level arg → a short sketch, `listedAs('array', 'design.shape.add items')`) in place of those args: the `tools/list` form of an arg another tool lists in full ([llm-api.md § Schemas](llm-api.md#schemas)). The dispatcher always parses with `args`, so a sketch never changes what is accepted.
- Field descriptions come from `.describe()` / `.meta()` on the schema; no hand-written tool schemas.
- Arg/result schemas must be JSON-representable (no `z.date()`, functions, unrepresentable transforms); a registry test enforces it.

## Testing

Per [testing.md](../conventions/testing.md):

- `runCommand(doc, def, args)` (in `testing.ts`) runs a document command without a dispatcher (args parsed by its schema) and returns `{ result, next, patches, inversePatches }`. It takes the definition rather than a name, so no registry is needed.
- Generic **undo law** for every document command fixture: `apply(next, inverse) ≡ doc` and `apply(doc, patches) ≡ next` (`expectUndoLaw(doc, def, args)`).
- Other helpers: `fakeIds()`, `fakeClock()`, `uiSource()`, `agentSource()`, `testContext()`.
- Registry test: unique names, naming convention, non-empty `summary`, every schema converts to JSON Schema.
- Dispatcher tests with fake services, ids and clock: `Err` leaves doc/history/revision unchanged; one log event per dispatch; permission denial; FIFO order; `command.conflict`.
- Adapter tests: the MCP tool list equals both registries plus the session tools (parity is structural, `src/core/agent/tools.test.ts`).

## Open questions

Not blocking v0.1.

- **Persisting undo history** (working folder for crash recovery, or the archive for undo after reopening) – revisit after v0.1.
- **Batch command** (`project.batch`, several commands as one undo step) – not in v0.1; add if agents need it.
- **Apply** (D13, accepted for v0.2; [ADR 0020](../decisions/0020-apply-defers-derived-work.md)): `project.apply`, the `apply`/`applyFirst` dispatch options and pending changes – [apply.md](apply.md).
