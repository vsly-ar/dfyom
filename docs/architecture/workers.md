# Workers

Status: implemented ([below](#implementation-task-29)) · Task: 2.9 of the [v0.1 plan](../plans/archive/v0.1.md#2-core-srccore-headless) · Decision: [ADR 0016](../decisions/0016-compute-workers-in-dispatcher-process.md) · Jobs: [commands.md](commands.md#long-running-commands-jobs) · Errors: [boundaries.md](../conventions/error-handling/boundaries.md#async-workers-cancellation)

How heavy, pure computation (part evaluation, toolpath generation) leaves the thread that owns the project: which process hosts the workers, the message protocol, WASM lifetime, abort and pause, automatic evaluation after design edits, the plan-to-generator mapping, the toolpath cache, failure handling, agent visibility, logging, testing and budgets. Machine I/O is out of scope (utility process, [run.md](../modes/run.md)).

## Decisions

Settled with the user when this doc was accepted; the sections below specify them.

1. **Hosting:** `worker_threads` in the dispatcher's process for all dispatcher jobs, also in the GUI ([ADR 0016](../decisions/0016-compute-workers-in-dispatcher-process.md), superseding ADR 0008).
2. **A newer revision aborts** the running evaluation; evaluation starts only after a **trailing debounce** of 200 ms without edits, with no max wait ([below](#automatic-evaluation-after-design-edits)).
3. **Agents** wait with the `design.part.evaluate { partId }` job command and read jobs with `job.get` and `job.list` ([below](#jobs-for-agents)).
4. **Zod** checks the envelope and the payloads in both directions, including toolpaths; measured in this task, envelope-only plus spot checks if a plan operation's output check costs more than 5 ms.
5. **Pool:** two lanes (`geometry`, `toolpath`), one worker each; v0.6 adds a short-lived `import` lane ([below](#lanes-and-pool)).
6. **Timeouts** fail with a new code `op.timeout` (severity `warn`, not retryable).
7. **Step hooks:** `evaluatePart` and the four generators get an optional last parameter `steps: Steps = noSteps`.
8. **Every part** of an open project is evaluated automatically, the most recently edited first.
9. **A toolpath job continues** past a failed plan operation and reports each one.
10. **Caches** (evaluations, toolpaths) are in memory only.
11. **The plan-to-generator mapping** (`PlanOperationInput` → `GeneratorInput`) is part of task 2.9 ([below](#plan-operation-to-generator-input)).

## What runs on a worker

| Task name             | Pure function (in `src/core`)                                                                                                                                                                                                                                                                                                                                  | Needs WASM                          | Caller                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `geometry.evaluate`   | `kernel.withSolids((s) => evaluatePart(input, s, steps))` ([geometry.md](geometry.md#worker-and-renderer))                                                                                                                                                                                                                                                     | yes                                 | [Automatic evaluation](#automatic-evaluation-after-design-edits), `design.part.evaluate`                                        |
| `geometry.partAtStep` | `evaluateStep` on the operations up to a step                                                                                                                                                                                                                                                                                                                  | yes                                 | [Parts at a step](#parts-at-a-step)                                                                                             |
| `toolpath.generate`   | `generateFacing` / `generatePocket` / `generateDrilling` / `generateProfile` on the `GeneratorInput`s of one plan operation                                                                                                                                                                                                                                    | no                                  | `plan.toolpath.generate` job ([plan-v0.1.md](../modes/plan-v0.1.md#toolpath-generation-job)), export regenerating stale entries |
| `reference.parseStl`  | `createStlParser(size)` fed the file's chunks ([reference-model.md](../modes/reference-model.md#stl-parser-task-r2)); reads through [file access](#file-access), returns only a summary                                                                                                                                                                        | no                                  | `design.reference.import` (its `prepare` step)                                                                                  |
| `reference.meshStl`   | The STL parser's triangle sink, then `featureEdges(positions, 30°)` (`design/mesh-section.ts`, U3); returns positions and edge segments, both transferred                                                                                                                                                                                                      | no                                  | The reference ghost (IPC `reference.mesh`, [reference-model.md](../modes/reference-model.md#implementation-task-r3))            |
| `reference.section`   | `meshSection(positions, matrix, level)` (`design/mesh-section.ts`): the mesh cut by a plane, as 2D segments in the plane's frame; keeps the last mesh read per path (U3)                                                                                                                                                                                       | no                                  | The Shape Editor's reference section (IPC `reference.section`, [ui.md](../conventions/ui.md#implementation-u3))                 |
| `reference.compare`   | `compareBoolean` (or `compareHeightmap` for an open mesh or a refused one) on the kept reference mesh, placed and welded, against the part mesh sent with it (`design/reference-compare.ts`, DF60 P4)                                                                                                                                                          | yes                                 | `design.reference.compare` job ([reference-tools.md](../modes/reference-tools.md#implementation-p4))                            |
| `simulate.heightmap`  | `simulateHeightmap` (`toolpath/simulate.ts`): the cut map per setup direction from the plan's toolpaths, on the reference map's grid, with the toolpath that last cut each cell; maps transferred ([deviation.md](../modes/deviation.md#implementation-s9-v2), V2)                                                                                             | no                                  | `design.reference.compare` with `source: plan` (V3)                                                                             |
| `stock.inProcess`     | `simulateStock` then `inProcessStockMesh` (`stock/simulate-stock.ts`, `plan/in-process-stock.ts`): the Z-dexel truth swept from the plan's ±z toolpaths, the as-cut stamps lowered in, meshed; resumes from the worker's snapshot cache; positions and indices transferred ([stock-model.md](stock-model.md#where-it-runs), SM-5)                              | no                                  | Plan's in-process stock and Run's preview (IPC `stock.inProcess`, `AppHost.inProcessStock`)                                     |
| `stock.start`         | `simulateStock` then `columnsOf` on Run's grid: the column heights of "As cut so far" (same cache) ([stock-model.md](stock-model.md#where-it-runs), SM-5)                                                                                                                                                                                                      | no                                  | Run's simulation start state (`asCutStart`, [run-simulation.md](../modes/run-simulation.md))                                    |
| `plan.metrics`        | `stockMetrics` (`stock/plan-metrics.ts`): the plan's sections swept per face at the metric cell, each operation's air, removed volume and load measured; `simulateStock` for the truth's volume (same snapshot cache) ([stock-model.md](stock-model.md#optimisation-metrics-sm-11), SM-11)                                                                     | no                                  | Plan's metrics and `plan_get`'s `metrics` (IPC `plan.metrics`, `createPlanMetricsService`)                                      |
| `plan.overcut`        | `measureOvercut` (`stock/overcut.ts`): a setup's program swept in its own frame and compared with the plan's evaluated part ([stock-model.md](stock-model.md#overcut-check))                                                                                                                                                                                   | no                                  | The end of `plan.toolpath.generate`, Plan's findings, the export and the run (`createOvercutService`)                           |
| `reference.heightmap` | `referenceHeightmaps` (`design/reference-compare.ts`): the kept reference mesh placed in the part frame, its first surface per cell centre seen from each setup direction, on the cut map's grid; maps transferred ([deviation.md](../modes/deviation.md#implementation-v3), V3)                                                                               | no                                  | `design.reference.compare` with `source: plan` (V3), beside `simulate.heightmap`                                                |
| `step.import`         | `ReadStepFile` of occt-import-js on the file read through [file access](#file-access) (200 MB limit), then `stepBodies` (`src/core/import/step/`): a mesh per body with its B-rep face ranges, bounds, volume, closed check; buffers transferred ([import.md](../modes/import.md#conversion), [ADR 0022](../decisions/0022-occt-import-js-for-step-import.md)) | yes (`import` lane, sent in `init`) | `design.reference.import` of a `.step` / `.stp` (its `prepare` step)                                                            |
| `svg.import`          | `importSvg(text, { unit, split, fitPolylines })` on the file read through [file access](#file-access) (UTF-8, 10 MB limit) ([shapes.md](shapes.md#implementation-i1-command))                                                                                                                                                                                  | no                                  | `design.shape.import` (its `prepare` step)                                                                                      |
| `text.readFont`       | `readSfntFaces`, then opentype.js on the font file read through [file access](#file-access) (64 MB limit, 15 s): the glyphs of the characters asked for and, for an import, the one face as a file of its own ([text.md](../modes/text.md#reading-font-files))                                                                                                 | no                                  | `design.text.set` with an outline font (its `prepare` step)                                                                     |
| `dxf.import`          | `importDxf(decodeDxf(bytes), { unit, split, joinTolerance, fitPolylines, fitTolerance, layers })` on the file read through [file access](#file-access) (UTF-8, else the code page; 50 MB limit) ([import.md](../modes/import.md#dxf-import))                                                                                                                   | no                                  | `design.shape.import` (its `prepare` step) for `.dxf`                                                                           |
| `plan.check`          | `checkingNewToolpaths` (`plan/setup-check.ts`): the links, the material and holder checks and the workholding check of one setup ([below](#the-checks-of-new-toolpaths-ke5))                                                                                                                                                                                   | no                                  | The end of `plan.toolpath.generate` (`checkOnLane`)                                                                             |
| test-only tasks       | Fixtures that loop steps, throw, exit or hang ([Testing](#testing)); registered only in the test worker entry                                                                                                                                                                                                                                                  | no                                  | Tests                                                                                                                           |
| later                 | Simulation, optimization, carving ([overview.md](overview.md#threading)); each gets a task name and its own row                                                                                                                                                                                                                                                | –                                   | –                                                                                                                               |

Everything the main thread does around a task stays cheap: building inputs (`toGeometryInput`, `planOperationInputs`, the [generator mapping](#plan-operation-to-generator-input)), hashing, cache lookups, posting messages.

## Hosting

The authoritative `ProjectDoc` and the dispatcher live in the process that owns the project: Electron main, or the headless/CLI Node process ([commands.md](commands.md#project-state)). Job handlers run there, so the workers they call run there too ([ADR 0016](../decisions/0016-compute-workers-in-dispatcher-process.md)).

| Work                                                                                                                             | Host                                                                                   | Why                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Part evaluation, toolpath generation (dispatcher jobs)                                                                           | **`worker_threads`** in the dispatcher's process – the same code in the app and in CLI | Inputs come from the authoritative document; one evaluation serves UI, MCP and CLI; works with no window; a closed or crashed window never interrupts a job                                                 |
| Renderer-local work (the Run window's gCode file, DF93; Plan's simulation playback, v0.7 PW10; Plan's decorative reliefs, PW15b) | **Web Worker** in the renderer                                                         | Only for work derived from what one window shows (an external gCode file's preparation; Plan's simulation sweep, kept between seeks; a decorative pass's relief images); never for results agents can query |
| Machine and device I/O                                                                                                           | Electron **utility process**                                                           | Unchanged; not a compute host                                                                                                                                                                               |

- **Not a utility process for compute.** A utility process costs a process spawn, its own V8 and an extra hop; `worker_threads` already keep CPU off the main thread, and a worker crash never takes main down (a WASM trap is a JS exception, not a native crash). Revisit if a native addon ever runs in a worker.
- The worker code is environment-neutral (`src/core/workers/`): it talks to an `Endpoint` (`post`, `onMessage`), so a Web Worker host can reuse it unchanged when renderer-local work arrives.
- Results reach a renderer over the normal IPC push ([overview.md](overview.md#ipc)); the renderer never talks to a compute worker directly in v0.1.
- **The Run window's file worker (hardening DF93)** is the first renderer-local worker: one task (`analyseGcodeFile`, `src/core/run/gcode-file-analysis.ts`) behind a one-message protocol of its own (`src/renderer/src/modes/run/file-prepare-protocol.ts`: Zod-checked envelopes, `ResultWire` results, the preview's buffers transferred) rather than the lane pool, which a single task does not need; abort is `terminate()` (no `SharedArrayBuffer` without cross-origin isolation, [§ Abort and pause](#abort-and-pause)). Spec: [run.md § Large files](../modes/run.md#run-an-external-g-code-file-df93).

### Lanes and pool

- One app-wide pool per process, shared by all open projects, with two **lanes**, one worker each:
  - `geometry` – `geometry.evaluate`, `geometry.partAtStep`, the `reference.*` tasks; keeps `manifold-3d` warm.
  - `toolpath` – `toolpath.generate`, `simulate.heightmap`, `stock.inProcess`, `stock.start`, `plan.metrics`; no WASM.
  - `import` (v0.6, [ADR 0022](../decisions/0022-occt-import-js-for-step-import.md)) – `step.import` and `text.readFont` (a font file is untrusted input); `init` carries `occt-import-js.wasm` (read by the host per spawn, not kept) as `wasm` and no 2D module; the task gets the bytes as `TaskControl.wasm` and loads the converter itself. The pool **terminates the worker whenever the lane's queue is empty**, so the converter's heap never stays.
- Each lane has a FIFO queue in the host. An evaluation never waits behind a toolpath job. Within the `geometry` lane, at most one evaluation per part is queued or running ([coalescing](#abort-on-a-newer-revision-and-stale-results)). Parallel toolpath generation across plan operations comes later, if measurements ask for it. Tasks nobody waits for go last ([background tasks](#background-tasks)).
- Workers spawn lazily on the first task, except the `geometry` worker, which is prewarmed when the first project opens (hides the cold WASM init). Idle workers are `unref()`ed so a CLI process can exit; app quit and CLI exit `terminate()` all workers.
- Bundling: the worker entry (`src/main/workers/entry.ts`, adapting `parentPort` to an `Endpoint`) is a separate electron-vite main-process entry (`?modulePath`/`?nodeWorker` import, verified in implementation); headless and CLI use the same file. `resourceLimits.maxOldGenerationSizeMb` (1 024) keeps a runaway JS heap from affecting main; WASM memory is not covered and is watched by [heap measurement](#wasm-lifetime).

### Background tasks

`plan.metrics`, `stock.*`, `simulate.heightmap` and the checks share the `toolpath` lane with the generations, so a long task nobody waits for would hold them up. A run with `WorkerControl.background` (hardening DF1352; today only the [trials](#the-trials-after-the-toolpaths-df1352)):

- waits behind every other task of its lane, in its own order among the background ones;
- gives way while it runs: another task entering the lane writes 2 to its `control`; it stops at its next step, goes back to the head of the background tasks and later **starts again from nothing**. Its caller sees none of it. A result that was finished first is kept;
- is not under the abort grace while it gives way: a slow step makes the other task wait, never costs the worker. Its own abort works as for any run.

## Contract changes

`WorkerPort` stays the seam job handlers call (`ctx.services.workers`, [commands.md](commands.md#long-running-commands-jobs)). Today a `WorkerTask` carries its `run` function, which cannot cross a thread. The port therefore sends only the task **name**; the worker looks it up in a registry of the same task objects (`src/core/commands/jobs.ts`, `src/core/workers/`):

```ts
type Lane = 'geometry' | 'toolpath'

interface WorkerTask<I, O> {
  readonly name: string // 'geometry.evaluate', 'toolpath.generate'
  readonly lane: Lane
  readonly input: z.ZodType<I> // checked in the worker
  readonly output: z.ZodType<O> // checked in the host
  readonly timeoutMs: number // wall-clock, excluding paused time
  run(input: I, ctl: TaskControl): AppResult<O> | AsyncAppResult<O>
}

/** Inside the worker (or inline in the fake). */
interface TaskControl {
  readonly steps: Steps
  readonly log: Logger
  readonly solids: () => AsyncAppResult<SolidKernel> // loaded once per worker, geometry lane only
  readonly region2d: () => AppResult<Region2dPort> // 2D port, both lanes (shapes.md#where-the-2d-layer-runs)
}

/** Synchronous control for pure code: abort/pause between steps, progress per step. */
interface Steps {
  step(p?: { done: number; total?: number; label?: string }): AppResult<void> // Err(op.aborted) once aborted
}

/** Host side, passed by the job handler. Adds pause to today's `{ signal, progress }`. */
interface WorkerControl {
  readonly signal: AbortSignal
  readonly progress: (p: JobProgress) => void
  readonly pause?: PauseState // JobContext exposes it; absent for automatic evaluations
}
```

- `WORKER_TASKS` (`src/core/workers/tasks.ts`) lists the production tasks; the worker entry registers them, the test entry adds fixtures. An unknown name is `internal.unexpected` (a bug).
- `evaluatePart(input, solids, steps = noSteps)` and every generator `(input, steps = noSteps)` gain an **optional** last parameter; with the default they stay pure, synchronous and unchanged for existing callers and tests.
- `ToolpathGenerator` in `src/core/plan/inputs.ts` (async, `PlanOperationInput` + `checkpoint`) is a placeholder from 2.13 that no generator implements; it is removed in favour of the [mapping](#plan-operation-to-generator-input) plus the synchronous generators.
- `inProcessWorkers` stays as the fake ([Testing](#testing)).

## Message protocol

One protocol for both worker kinds, defined as Zod discriminated unions on `type` in `src/core/workers/protocol.ts` with `PROTOCOL_VERSION = 1`.

### Host → worker

| `type` | Fields                                                                                | Notes                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `init` | `protocol`, `workerId`, `lane`, `logLevel`, `wasm?`, `region2dWasm?` (`ArrayBuffer`s) | First message; the worker answers `ready` or exits. `wasm` only for `geometry`; `region2dWasm` (CavalierContours) for both lanes. |
| `run`  | `id` (task run id), `task` (name), `input`, `control` (`SharedArrayBuffer`, 4 bytes)  | One task at a time per worker; the host never sends `run` before `result`.                                                        |

**Abort, pause and resume are not messages.** The pure code is synchronous, so the worker cannot read its message queue while it computes. The host writes the run's state into `control` (`Int32Array[0]`: 0 run, 1 pause, 2 abort) with `Atomics.store` + `Atomics.notify`; `Steps.step()` reads it with `Atomics.load` and parks on pause with `Atomics.wait` (allowed in workers). `SharedArrayBuffer` is always available in Node `worker_threads`; a future renderer Web Worker host needs cross-origin isolation or falls back to `terminate()` for abort.

### Worker → host

| `type`       | Fields                                                                         | Notes                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`      | `protocol`, `workerId`, `initMs`, `heapBytes?`                                 | After `init` (and WASM load, if prewarmed). `protocol` is checked by the host.                                                                                                                          |
| `progress`   | `id`, `done`, `total?`, `label?`                                               | From `Steps.step(p)`; throttled in the worker to one per 50 ms plus the final tick; the job throttles again (`JobRun`).                                                                                 |
| `checkpoint` | `id`, `state: 'paused' \| 'running'`, `label?`                                 | The worker parked at a step (or left it): confirms that a pause took effect and where ("pocket1: level 3/8").                                                                                           |
| `log`        | `batch` (`LogRecord[]`)                                                        | From `createLogForwarder` ([Logging](#logging-from-workers)).                                                                                                                                           |
| `result`     | `id`, `result` (`ResultWire<O>`), `stats` (`ms`, `heapBytes?`, `liveObjects?`) | Exactly one per `run`, also for `op.aborted`. Oxide values do not survive cloning, hence `toWire`/`fromWire` ([boundaries.md](../conventions/error-handling/boundaries.md#async-workers-cancellation)). |

### Zod at the boundary

- **Envelope** (`HostMessage`, `WorkerMessage`): parsed on every receipt, both sides, with `parseWith`. A malformed message to the worker answers `result` `Err(input.malformed)` when its `id` is readable, else it is logged and dropped. A malformed message to the host is a worker fault: the run fails with `internal.unexpected` and the worker is [recycled](#worker-death-timeouts-and-restart).
- **Payloads:** the worker parses `input` with `task.input` (catches cloning surprises such as a model class instance or an oxide `Option` in the input); the host parses `result` values with `task.output` (typed arrays as `z.instanceof(Float32Array)` etc.), toolpaths included. Task 2.9 measures the output check per plan operation; above 5 ms it falls back to the envelope plus spot checks (first and last move of each pass, `stats`).
- **No key lost on the way in (hardening DF1083):** a Zod object strips the keys it does not list, so a field added to an input type but not to its schema reached the generator tests (which call the generator directly) and never the app (DF710, DF971, DF1080). The input schemas of `geometry.evaluate` (`PartGeometryInputSchema`, `geometry/schemas.ts`) and `toolpath.generate` (`GeneratorRequestSchema`, `toolpath/request.ts`, and the generator inputs in `toolpath/schemas.ts`) are therefore built from strict objects (`z.strictObject`: a key the schema does not list fails the parse, `input.malformed` with rule `unrecognized_keys`) and wrapped in `exactSchema<T>()` (`src/shared/exact-schema.ts`), which fails the typecheck when the schema has no key for a key of `T` at any depth. A path that never crosses is named in its second type argument with the reason (`.operation.centres`: set inside `generateRegionPocket` only). Host-only request fields (`unmachined`, `held`, `widen`) are in the schema too and cross unread. The output schemas (`Toolpath`, `PartEvaluation`) are checked against their types the same way but stay stripping objects. The simulation tasks' inputs (`SimulateInputSchema`) are not checked this way yet (DF1105). `toolpath/request-schema.test.ts` builds the requests of the e2e fixture projects with the app's builders and checks they parse whole; the plan tests reach the same parse through the in-process workers (`clone: true`, [testing](#testing)).

### Transferred vs. cloned

| Data                                                                             | How                                                                                                                                                       |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PartEvaluation.positions`, `indices`, `triangleSurface` buffers (worker → host) | **Transferred** (zero copy). The worker asserts each array owns its whole buffer (`byteOffset` 0, full length), so a transfer never detaches a neighbour. |
| `PartGeometryInput`, `GeneratorInput`s, warnings, `Toolpath` moves, errors       | **Structured clone** (plain JSON-like data; inputs are small)                                                                                             |
| `wasm` in `init`                                                                 | Cloned once per worker start; the host keeps the bytes for restarts                                                                                       |
| `control`                                                                        | **Shared** (`SharedArrayBuffer`), neither cloned nor transferred                                                                                          |
| Mesh host → renderer                                                             | Copied by Electron IPC (it cannot transfer `ArrayBuffer`s); ≤ about 1 MB at the 20 000-triangle budget                                                    |

Toolpath moves are cloned as objects in v0.1; packing them into typed arrays is a later optimization if the [budgets](#performance-budgets) say so.

## File access

Added with plan task R2 (STL import). A task that must read a local file gets it through `TaskControl.files` (`FileSource` in `src/core/commands/jobs.ts`), so the code in `src/core` stays free of Node imports:

- `files.open(path)` → `{ size, chunks }`: the size first (so a parser can refuse an oversized file before reading), then the bytes as an async stream. A path that is not a readable regular file is `input.malformed` (rule `unreadableFile`); an I/O error during iteration throws and the task maps it (`persist.io`).
- Hosts inject it: the Node worker host (`src/main/workers/files.ts`) uses `node:fs` read streams in 1 MB chunks; the in-process fake takes `files` in `createInProcessWorkers` (tests use `memoryFiles`); without one, `noFiles` fails `internal.unexpected`.
- Read-only. The task reads files the main process chose (e.g. a project asset it just stored), never paths from the renderer. One `steps.step()` per chunk keeps abort and the [50 ms step rule](#abort-and-pause).

## WASM lifetime

Extends [geometry.md](geometry.md#wasm-lifetime-and-ownership):

- **Load once per worker.** The host reads `manifold.wasm` (bundled asset; resolved by the main build, not by `src/core`) once and sends it in `init`; the worker calls `loadManifold({ wasmBinary })` on prewarm or on the first task and keeps the `SolidKernel` for its lifetime. Passing the bytes makes `heapBytes()` measurable. The 2D module (`region2dWasm`) goes the same way to both lanes and is prewarmed synchronously at init ([shapes.md](shapes.md#where-the-2d-layer-runs)); it holds no handles between calls, so it needs no heap measurement or recycling (a trap replaces the instance).
- **Measure after every task:** `heapBytes()` and `liveObjects()` go into `result.stats`; the host logs them at `debug` and keeps the last value per worker.
- **Recycling policy** (soak data: 16 MB plateau, no growth, so no recycling by count):
  - `liveObjects() > 0` after a task → leak bug: log `error`, recycle after the result is delivered.
  - `heapBytes()` > 512 MB after a task → recycle when idle (WASM memory never shrinks, so one huge part would otherwise pin it).
  - Any `internal.unexpected` from a geometry task (e.g. an Emscripten `RuntimeError` on allocation failure) → recycle: the module state may be corrupt.
- Recycling = `terminate()` and lazy respawn with the kept bytes; the cold cost is the [spawn budget](#performance-budgets).

## Abort and pause

- **Granularity.** Pure code calls `steps.step()` between steps; nothing interrupts a step (a running WASM call cannot be interrupted at all). **Rule: no step takes longer than 50 ms** on the reference parts of the [budgets](#performance-budgets), so abort latency stays within budget.
  - Evaluation: after each operation's solids are built, after each subtraction layer (a batch union of up to `UNION_CHUNK` tools with disjoint bounds, subtracted from the part; [geometry.md](geometry.md#building-the-solids)), after `toMesh`, after each check (each piece's `toMesh`, each `retainedRemoved` pair). On the stress case (30 pockets + 120 drills) that is 7 layers of ≈ 30 ms each (loaded machine), where the old final subtraction was one ≈ 45 ms call. Clone layers (v0.4) hold up to 100 instances and take ≈ 100–150 ms each at 100 counterbored holes, an accepted exception ([geometry.md § Clone layers](geometry.md#clone-layers)); when the part after them is kept, one step stands for them all.
  - Toolpaths: per level (step-down) and per pass inside each generator (an adaptive level: per cut of the search, then per pass fitted, DF1349), per hole for drilling; the job checkpoints per plan operation in the host ([plan-v0.1.md](../modes/plan-v0.1.md#toolpath-generation-job)).
- **Abort.** `signal` aborts → host writes 2 to `control` → the next `step()` returns `Err(op.aborted)`; the task returns it, `withSolids` frees the arena on that `Err`. The host **resolves the run at once** with `op.aborted` and does not wait for the worker; the lane stays busy until the worker's `result` arrives (at most one step later) or the [abort grace](#worker-death-timeouts-and-restart) ends in `terminate()`.
- **Pause.** Only jobs pause (automatic evaluations have no `PauseState`). `job.pause` → host writes 1 → the worker parks at the next step (`checkpoint` `paused`). `job.resume` writes 0 and notifies. Abort while parked wakes it with `op.aborted`. The job's own `ctx.checkpoint()` between operations keeps working as today. `plan.toolpath.generate` passes no `PauseState`: the `toolpath` lane has one worker shared by every job and project, so a paused toolpath job finishes its current plan operation and parks in `ctx.checkpoint()` instead of parking the worker ([implementation](#implementation-task-29)).
- **Partial results are never published.**
  - Evaluation: an aborted evaluation yields nothing; the previous result stays in the [store](#abort-on-a-newer-revision-and-stale-results).
  - Toolpaths: every plan operation is its own task, so operations finished before the abort are complete and stay in the [cache](#toolpath-cache); the aborted operation's finished levels are dropped. The job ends in `op.aborted` with `data.completed` (plan operation ids).

## Automatic evaluation after design edits

A per-dispatcher `EvaluationScheduler` (`src/core/design/evaluation.ts`, headless; timers through an injected `Timer` port like `Clock`) keeps each part's evaluation current. It is not a job: one job per edit would flood the action log and job table.

**Plans' parts (v0.2, task E3a).** The scheduler also evaluates each plan's part – `design.part` of the plan (the design snapshot with [plan-only edits](../modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene)) on the plan's stock copy (`planGeometryInput`, `src/core/plan/plan.ts`) – for the plan scene, with the same rules as a part below: dirty on a `plans/<id>` patch, debounce, abort, LRU, transient retries. Results are cached by input hash **across subjects**: an input hash already evaluated for any part or plan is served from that result without a worker run, so an unedited or freshly rebuilt plan costs nothing, and a plan-only edit costs one evaluation. On attach the parts are due before the plans. API: `planState(doc, planId)`, `evaluatePlan(planId, signal)` (as `evaluate`), `onPlanChange(listener)` (as `onChange`, for the window push of task E3b). Not an agent capability: no command reads it.

### Triggers and debounce

- The scheduler listens to the dispatcher's commits (action-log subscription with patches). A part is **dirty** when a patch touches it (`parts/<id>/…`); undo/redo count the same. On project open every part is dirty; dirty parts are served most recently edited first.
- For a dirty part it computes `toGeometryInput` and its **input hash** (`hashJson` from `src/core/plan/snapshot.ts`, the function behind the plan's `inputHash`). An unchanged hash (e.g. a rename) does nothing.
- **Trailing debounce of 200 ms per part, no max wait.** Every change restarts the part's timer. While edits keep arriving (a slider drag, a held arrow key, an agent's burst of commands), nothing is requested and no new result is shown: the viewport keeps the last result, marked outdated (UI: task 3.6). When the part has had no change for 200 ms, one evaluation of its latest input runs.
- Why 200 ms: pointer-move events arrive every 8–17 ms and key auto-repeat every 30–50 ms, so even a slow drag never pauses that long mid-gesture and never starts an evaluation it would abort; deliberate pauses between separate edits are longer. 200 ms plus a warm evaluation (≈ 17 ms, ≤ 50 ms budget) and the worker overhead keeps the result within ≈ 250 ms of the last edit, still read as a direct response. 150 ms would fire inside slow drags; 250 ms adds felt lag without saving work.
- A part whose `toGeometryInput` fails (e.g. an expression error) is `failed` with that error at once; it is not sent to a worker.

### Abort on a newer revision and stale results

- **A newer revision aborts the running evaluation** of that part as soon as the change arrives (unchanged from [geometry.md](geometry.md#worker-and-renderer)), and starts the debounce again. At most one evaluation per part runs; nothing queues behind it. Since the next evaluation waits 200 ms anyway and the worker is free again within one step (≤ 50 ms), the abort never delays it.
- An evaluation is also aborted when its part is removed, its project closes, or it [times out](#worker-death-timeouts-and-restart).
- Every request is tagged `{ partId, revision, inputHash }`. The result store accepts a result only if its `revision` is newer than the stored one or its `inputHash` is the part's current one (rejects out-of-order and post-restart stragglers for older inputs, e.g. a result that finished just before its abort was seen), and drops results for removed parts.
- **Current** means: the stored result's `inputHash` equals the hash of the part in the current document. Results are keyed by hash, not revision, so edits to other parts or plans never make a part's evaluation stale.
- A small per-part LRU (8 results by hash) makes undo/redo back to an evaluated state an instant `done` without a worker run (still after the debounce, so a burst of undos stays quiet).
- Deterministic errors (`geometry.evaluation`, input errors) are stored as `failed` for that hash and not retried. A transient failure – a crash, a timeout, an abort the scheduler did not ask for (e.g. the pool closed), including "worker lane unavailable" during a crash-loop backoff – is retried once (on a fresh worker after `internal.unexpected`, which recycles the geometry worker; after `op.timeout` only if the grace ended in `terminate()`), then shown as `failed` for the current input but never cached by hash: `design.part.evaluate` runs it again.

### A failed evaluation is said (DF1293)

Toolpaths are generated from the design's values (outline, slot, tab positions), never from the evaluated mesh, so a part that cannot be evaluated can still have right toolpaths. What is missing is every check that needs the part's shape. So a failed evaluation is said, and it stops the program as an overcut would:

- **`design.part.evaluate`** fails with the evaluation's error (code, issues, the operation when it is known). `design.warning.list` still answers, with `evaluation: 'failed'`, `error` and the parameter warnings.
- **`plan.partFailed`** (a warning) is in `plan.warning.list`, in the `warnings` of `plan.toolpath.generate` and `plan.export`, and so in Plan, the export dialog and the checks before a run. The jobs wait for a pending evaluation; the list says nothing until it is over.
- **Export and Run ask.** The [overcut check](stock-model.md#overcut-check) needs the part, so it could not be made: `plan.overcut` rule `failed`, with Continue anyway (DF1482). A plan with chamfers or fillets is refused outright: their toolpaths need the evaluated edges ([edge-chamfers.md](../modes/edge-chamfers.md#chamfers-a-plan-does-not-cut)).

### `evaluation` status

| Value     | Meaning                                                                                    |
| --------- | ------------------------------------------------------------------------------------------ |
| `done`    | A result for the part's current input hash exists and is `Ok`                              |
| `pending` | Debouncing or running for the current hash, or no result yet                               |
| `failed`  | The result for the current hash is an `Err`; the status carries the `AppError` (wire form) |

**Windows (task 3.6):** the scheduler's `onChange(partId)` tells the app host when a part's state may have changed (edit, debounce over, result, removal). Main (`src/main/evaluation-push.ts`) pushes the window's project's part evaluations on `IPC.evaluationChanged` as `PartEvaluationView` (`{ key, partId, status, inputHash, mesh?, error? }`), once per status and input hash, with the mesh (positions, indices, triangle surfaces, surface ids; copied by IPC) only when `done`; a window asks `evaluation.get(partId)` on (re)bind. It is window plumbing like the replica, not an agent capability (agents read `design.warning.list`). The renderer keeps the last good mesh per part (`state/evaluations.ts`), so pending and failed evaluations show it outdated. **Plans' parts (task E3b):** `onPlanChange(planId)` is pushed the same way, deduplicated per subject, as a `PartEvaluationView` with `planId` set; a window asks `evaluation.getPlan(planId)` on (re)bind and keeps it apart from the design part (`planSubject(planId)`), for the plan scene.

`design.warning.list` returns `{ warnings, evaluation, error? }`, merging the geometry warnings of a `done` result as specified in [design.md](../modes/design.md#dfm-warnings-task-28-wiring); for `pending`/`failed` it returns the parameter warnings only. Command results keep the synchronous warnings and never wait.

### Parts at a step

`partAtStep(subject, operationIds, { signal, viewer, warmUp })` of the scheduler gives a part's or a plan's part with only those operations cut ([geometry.md](geometry.md#part-at-a-step)), for the 3D views; its queue is `src/core/design/part-at-step.ts`, its task `geometry.partAtStep`. Not an agent capability: Plan's and Design's windows ask for it over `evaluation.partAtStep` (`modes/part-step.ts`) once the subject's own evaluation is done, so after an edit they ask again with the next result, and draw the last picture meanwhile. Design asks after a failed evaluation too: the steps before the operation that fails can still be drawn.

- **Order:** a request waits until no normal evaluation is due and its own subject has settled, debounce included. One that already runs for another subject is not interrupted.
- **Abort:** one request per subject and `viewer` (the window), so two views at different steps are both answered, in turn, and never abort each other. A newer step of the same viewer, an edit or removal of the subject, `signal` or closing the project answers `op.aborted`; after an edit the caller asks again. The same step asked for twice is one run.
- **Results** are kept by the hash of the operations cut, 16 over all subjects, least recently used out. All operations = the normal evaluation's result, without a run. A crash or timeout is retried once and never kept, as [above](#abort-on-a-newer-revision-and-stale-results).
- **Limits:** for a plan the window sends the selected row (`at`); `AppHost.partAtStep` works out how far the step cuts each operation, and the neighbours to warm up (`planStepCuts`, [what the tools do not cut](../plans/proposal-part-at-step.md#what-the-tools-do-not-cut-df1401)). The window asks again when anything the limits come from changes: the tiles, the tools of the step's operations, which toolpaths are current, the findings about uncut regions (`cutKey`, `usePlanStep.ts`). The findings alone do not tell: a region a later operation cuts has none. A limited step is never answered with the whole evaluation.
- **Edges:** with `edges` the answer has the step's edges too ([geometry.md](geometry.md#edges-of-a-step)), for the edge pickers; such a result is kept apart from one without, and is always a run of its own.
- **Warm-up:** the steps in `warmUp` (the next and the previous one) are made when nothing else is wanted. A normal evaluation, or a step asked for, stops a running warm-up, which is made again afterwards.

## Plan operation to generator input

`planOperationInputs(doc, planId, ids?)` (2.13) returns `PlanOperationInput`s that hold **models** (`Part`, `Stock`, `Tool`, `Option<Machine>`, `ResolvedFeeds` with `Option` fields): they do not survive structured cloning. The 2.10 generators take plain `GeneratorInput`s. Task 2.9 adds the mapper `toGeneratorInputs(input: PlanOperationInput) → AppResult<GeneratorRequest>` (`src/core/toolpath/inputs.ts`), run in the **host**; only its plain output crosses to the worker.

| `GeneratorInput` field  | From `PlanOperationInput`                                                                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planOperationId`       | `planOperationId`                                                                                                                                                                      |
| `tool` (`ToolpathTool`) | `tool` + `toolSnapshotId`: type, `diameter`, effective `cornerRadius` (0 flat, RE bull nose, D/2 ball), `fluteLength`, drill `pointAngle`, all canonical mm/degrees                    |
| `cutting`               | `feeds.fields` unwrapped (`spindleSpeed`, `feedRate`, `plungeRate`, and `stepdown`/`stepover` except for drilling); a missing applicable field is `plan.check` (a 2.13 bug if reached) |
| `heights`               | `setup.clearanceHeight`, `setup.retractHeight`                                                                                                                                         |
| `stock`                 | `stock` → `StockGeometry` (same mapping as `toGeometryInput`), seen in the setup's face frame (`localStock`; v0.2 task C3)                                                             |
| `operation`             | each of `operations` → `OperationGeometry` through the design mapper on the plan's `part` (`on` resolved to `onZ`), so geometry and toolpaths share one mapping; without `direction`   |
| `strategy`              | the derived passes' params (below) without `kind`, per kind; drilling narrows to its cycle's fields                                                                                    |
| `maxFeedRate`           | `machine` axes' `maxFeedRate`, absent without a machine copy                                                                                                                           |

- **Passes (Plan workbench PW2):** the mapper goes through **derived passes**, not a switch on the kind. `derivePasses` (`src/core/plan/passes/derive.ts`) turns the plan operation's resolved strategy into passes (`clear`, `walls`, `profile`, `drill`, `chamfer`, `engrave`, `mark`; PW8 renamed the operation's own clearing `rough` → `clear`), each with its targets, tool, params and feeds; the pass-type registry (`src/core/plan/passes/registry.ts`) gives the request generator of each enabled pass per operation kind (`src/core/toolpath/requests/`: `facing.ts`, `pocket.ts`, `profile.ts`, `drilling.ts`, `chamfer.ts`, `line.ts`, the shared `context.ts`). A pass type without a generator for the kind is carried by the generating pass (`walls`: the pocket or profile generator cuts the finishing too). The requests are byte-equal to the former switch's. `ensureToolpath` tags the generated passes with their pass (`Pass.passId`, `tag.ts`). Doc: [proposal-plan-workbench.md § Generation](../plans/proposal-plan-workbench.md#generation-from-a-switch-to-a-registry).
- **Setups (v0.2 task C3):** inputs are in the face frame of the setup's direction, so generators stay top-down; a rotated setup adds `wcs { rotation, size }` to the `GeneratorRequest` and the worker turns the generated toolpath into the setup's WCS ([plan-v0.2.md § Implementation (task C3)](../modes/plan-v0.2.md#implementation-task-c3)).
- **Drilling:** one plan operation groups holes; the generator takes one hole. The mapper emits one `DrillingInput` per hole, in **nearest-neighbour order** starting from the hole nearest the work zero (XY 0, 0 of the setup's WCS); the worker runs them in that order (one step per hole) and joins them into one `Toolpath`: passes concatenated (each hole's toolpath starts and ends at clearance), `stats` recomputed with `toolpathStats(passes, maxFeedRate)`. Starting from the previous operation's end point (`previousPlanOperationId`) is a later refinement; `inputHash` already covers it.
- **Clone groups (hardening DF146):** a plan operation of a clone source and its instances of a kind cut one operation per request (facing, pocket, profile, Line, an edge chamfer on a general edge) maps to `{ kind: 'group', parts, operationIds }`: one request per instance in path order, each with the instance's own material and roughing rest (`PlanOperationInput.instances`); the worker generates the parts in turn (one step per instance), joins their passes, names each pass by its instance (`Pass.operationId`) and recomputes the stats. Drillings and round chamfers keep their multi-input requests ([features.md § Implementation (DF146)](../modes/features.md#implementation-df146)).
- **Drilling `helix`** needs `rampAngle` and `direction`, which 2.13's `ResolvedStrategy` does not resolve yet: task 2.9 adds them to the drilling strategy in `strategy.ts` with the pocket's defaults (3°, `climb`).
- `GeneratorRequest` is `{ kind, inputs: GeneratorInput[] }` (one entry except for drilling, chamfers and a partly cleared `regionPocket`), the `toolpath.generate` task's input, checked by its Zod schema in the worker. v0.3 adds the kinds `regionPocket` and `regionProfile` for general shapes; their generators take the worker's 2D port (`TaskControl.region2d`, [plan-v0.3.md § Wiring](../modes/plan-v0.3.md#wiring-t1-t2)). v0.4 adds `chamfer`: one input per chamfer in nearest-neighbour order, joined as drilling holes are ([plan-v0.4.md § Implementation (T1)](../modes/plan-v0.4.md#implementation-t1)). A partly cleared pocket's `regionPocket` holds two inputs (the uncovered part down to the cleared level, then the whole region), joined likewise ([plan-v0.2.md § Material left for later cuts](../modes/plan-v0.2.md#material-left-for-later-cuts-df61)).

## Toolpath cache

- **Where:** an in-memory `ToolpathCache` per dispatcher (`src/core/toolpath/cache.ts`), injected through `Services` so the job handler, `plan.toolpath.get` and export share it. Not in `ProjectDoc`, not persisted.
- **Mode (DF1157):** in a trusted setup toolpaths have their own keys ([safe-links.md § Nothing but the setup](../modes/safe-links.md#nothing-but-the-setup-df1157)); `cacheOf` hands out the cache pinned to the mode of the moment.
- **Key:** `inputHash` from `planOperationInputs` – content-addressed and chained over the machining order, so a duplicated plan or an undo back to earlier inputs hits the same entry. A second map remembers, per (plan, plan operation), the hash of its last generated toolpath, to return a stale one for preview.
- **Kept by content too** (DF1351): the chained key changes with every edit of the design, a rename included, and with every edit of an earlier operation. So on a miss each step first looks for what it made of exactly the same input, `contentKey` (`src/core/toolpath/content-key.ts`):
  - the generation: the whole generator request (a seed, a tilted setup's truth and the trust mode are in it), the derived passes that tag it, the kind;
  - the air trim: its whole task input, the toolpaths in it by their object;
  - the tool's caps: the toolpath by its object, the caps, the machine's rates.

  A rename generates and trims nothing, a deeper pocket only itself and what reads it. The toolpath stays the same object; what is remembered by toolpath but reads more than its moves names the `inputHash` too (`slow-adaptive.ts`, `chamfer-reach.ts`). The trial plans of the suggestions share the entries. The status is `cached` when nothing was generated. **Rule:** a step may read nothing that is not in its key. `content-reuse.test.ts` makes each edit on a plan that keeps its toolpaths and on one that forgets them, and compares.

- **Job flow** (`plan.toolpath.generate`, `src/core/toolpath/generate.ts`): `planOperationInputs` in the host (`plan.check`/`plan.order` findings fail the job before any worker runs) → for each plan operation in machining order: `await ctx.checkpoint()`; on a cache hit skip, else `toGeneratorInputs`, `workers.run(toolpathGenerate, request, ctl)` and store the `Ok` value (`ensureToolpath`, shared with [`plan.export`](grbl.md#plan-export-command), which fails on the first generator error instead). Operations run one after another on the `toolpath` lane. `done`/`total` count plan operations; worker level progress updates the label. A generator `Err` does not stop the job: the result lists each operation as `generated`, `cached` or `failed` with its error; the job is `Ok` unless aborted.
- **`plan.toolpath.get`:** computes the current `inputHash`; returns the entry for it with `stale: false`, else the last generated one with `stale: true`, else `{ toolpath: null, stale: true }`.
- **Failures** (DF1335): the cache also remembers which `inputHash` failed to generate (not an aborted one) until it is generated, so Plan can tell "cannot be generated" from "not generated yet" ([safe-links.md § Material check, Earlier setup not known](../modes/safe-links.md#material-check-df224)).
- **Invalidation:** none needed – any changed input is a different hash. Library edits do not reach plans until `plan.libraryItem.update` changes the plan's copy (a document change).
- **Eviction:** LRU by estimated size (moves × 64 B), cap 128 MB per project; closing the project drops it. The trials of [Optimize](../plans/proposal-optimal-paths.md#the-job) read it but keep theirs in one of their own (`asideCache`), so a search evicts nothing of the plan. Eviction only costs a regeneration; export (`exportPlan`) regenerates missing or stale entries. Not persisted: [what it would take](#a-cache-on-disk-not-built).

### Where the time goes (DF1348)

A real two-sided project (20 operations, four large adaptive pockets), successive saves loaded into one session, in the app's worker, on 32 vCPUs (2026-12-24; before and after DF1349–DF1351 one after the other; load before 5–12, after 7–9). The 192 toolpaths of all steps are byte-identical:

| Step                                                      | Before | After  | Operations with new moves |
| --------------------------------------------------------- | ------ | ------ | ------------------------- |
| Two names and the clearing or feeds of several operations | 66.4 s | 24.8 s | 9 of 18                   |
| An operation switched off in one setup                    | 1.0 s  | 0.7 s  | 0 of 18                   |
| A large redesign, a second setup                          | 72.7 s | 32.0 s | all 19                    |
| Where one chamfer starts                                  | 66.9 s | 8.3 s  | 1 of 19                   |
| A profile's depth and tabs, a second profile              | 69.7 s | 8.6 s  | 2 of 20                   |
| The first facing's pass                                   | 71.2 s | 11.0 s | 1 of 20                   |
| The same save again; the last edit undone                 | 1.7 s  | 2.0 s  | 0 of 20                   |
| Closed and opened                                         | 70.0 s | 29.8 s | (nothing cached)          |

Of the last row, before and after: the operations 19 and 10 s, "Cuts compared" 28 and 15 s, "Roughing suggestions" 21 and 3 s, the checks 1.6 and 1.8 s. What is left after a small edit is mostly the main thread (the trials' inputs), the trims and the checks.

- **The trials are the larger part** ("Cuts compared", "Roughing suggestions"). Since DF1352 nobody [waits for them](#the-trials-after-the-toolpaths-df1352).
- **The size limit does not matter:** 23 MB of 128 MB after five saves before, 7 MB after.
- **Other work on the computer:** with 32 or 64 busy threads beside it that yield to it (CPU weight 20 of 100), the generation of the last row takes 69 and 74 s instead of 32 s; at equal weight 77 s. Its threads wait 10–16 s of that for a CPU; the rest is that they run slower while the other half of their core and the memory are busy (46 s of CPU time become 106 s). So a higher priority wins at most those 10–16 s (and the app cannot raise its own without privileges); fewer parallel jobs, or whole cores left free, win the rest.

### The trials after the toolpaths (DF1352)

`plan.toolpath.generate` runs in this order: the operations, [their checks](#the-checks-of-new-toolpaths-ke5), **[ready](commands.md#ready-before-finished)**, the trials of the notes ([what they are](../modes/rough-suggestion.md#generating-the-best-one)), finished. Plan and Run show the toolpaths, warnings and times at ready.

- **The checks come before ready**, so no toolpath is shown as current while a check that can forbid its export is open. The price is their time (1.8 of 30 s in the table above). `plan.export` makes its own checks anyway, at any moment. The plan store reads the findings after the toolpaths, never beside them, for the same reason.
- **Is the comparison in?** The result's `trials`: `running` (only in `job.get`'s `ready`), `done`, or `stopped`. `job.wait` and the CLI wait for the end as before, so their notes are complete; a `job.wait` that times out carries `ready`.
- **What stops them:** `job.abort`, a newer Apply, a newer generation of the whole plan, and an edit after which some operation has another input hash (`ctx.onDocument`, compared outside the commit). An edit that changes no cut (a name) leaves them running, and so does a design edit until its Apply reaches the plan's copy. The job then ends `Ok` with `trials: 'stopped'`: the toolpaths and the finished trials stay in the cache.
- **One run per plan** (`trial-runs.ts`): a generation of the whole plan takes over from the run before it and finds its finished trials in the cache; a generation of some operations waits with its trials until that run has ended.
- **Nobody waits for them:** they are [background tasks](#background-tasks), and the job no longer counts as a running [apply job](apply.md#apply-jobs).
- **Limit:** trials stopped by an edit that is then undone are made by the next Generate, not by themselves: every toolpath is current again, so Apply has nothing to do.
- **Tests:** `show-early.test.ts` (one holds the checks open and shows that no export gets through), `e2e/toolpaths-early.e2e.ts`.

Measured in the window with two synthetic adaptive pockets (4 and 6 h of cutting), before and after in turn, two runs each, load 22–25 (2026-12-24):

| From the click on Generate                     | Before       | After        |
| ---------------------------------------------- | ------------ | ------------ |
| Everything generated: toolpaths shown          | 39.3, 39.4 s | 12.1, 13.1 s |
| Everything generated: comparison finished      | 37.8, 38.3 s | 39.4, 42.6 s |
| One pocket's feed changed: toolpaths shown     | 15.8, 15.8 s | 14.7, 15.7 s |
| One pocket's feed changed: comparison finished | 14.8, 15.1 s | 18.4, 18.6 s |

A small edit gains little here: its trials take 2 s, the pocket 7 s and the checks 5–7 s, and those are waited for on purpose. The comparison ends later than before, since the window's own queries go first.

### One generation at a time (DF1505)

Two generations of one plan can be asked for at once: after an edit [Apply](apply.md#apply-jobs) regenerates a plan that is kept current, and an agent or a script calls `plan.toolpath.generate` right after its edit. Both missed the cache, so every toolpath, trim and check was made twice: regenerating took longer than from scratch.

The second one now waits until the first is ready (`running-generations.ts`), shows its progress as its own, and then goes its usual way over a full cache. So its result and its checks do not depend on the other job; its operations read `cached`.

- **It waits only for the same toolpaths:** every input hash it wants is in the running one, in the same setup mode.
- **It stops waiting** when the first is ready, fails, is aborted or paused, and when it is aborted itself.
- **Tests:** `generate.test.ts`.

A user's edit starts only one generation. What held it back in a plan of many copies was the main process: the choice of roughing tools (`frameSides`) judged every copy's pocket once for each copy. It now asks for one pocket at a time (`pocketSides` with `only`, `open-faces.test.ts`).

### A cache on disk (not built)

Reopening a project generates everything again (30 s here). Entries on disk would make that almost nothing. The cost: a generator version in the key that must rise with **every** change of a generator, the tagging, the trim or the caps (a forgotten one serves a stale toolpath, so it would have to be derived from the built worker's hash, which drops the cache at each update); files per project outside the `.dfyom` (3 MB in memory here), with a size limit and cleaning; a Zod check on reading; failure paths for a damaged file. The content keys are what it would be keyed by. Recommended only if reopening stays a complaint after DF1352.

## The checks of new toolpaths (KE5)

After a generation the first `plan.warning.list` had every check of the new toolpaths to make, in one go on the main thread (hardening DF1261). Now `plan.toolpath.generate` posts one `plan.check` task per setup on the `toolpath` lane after its operations, and is [ready](#the-trials-after-the-toolpaths-df1352) only after them. A setup whose toolpaths are not all current has only the checks that do not need the missing ones.

- **One computation, two ways to run it.** The links, the material and holder checks and the workholding check are generators that yield after a bounded piece of work (`Stepped`, `src/core/workers/steps.ts`): the task steps them (`runSteps`), the synchronous callers run them through (`finish`). So the answers cannot differ.
- **Plain data only.** The request (`setup-check.ts`, strict schemas in `setup-check-schema.ts`) holds the setup's toolpaths, tools, stock, claims and settings, never the project. The links come back without their toolpaths; the host rebuilds those from its own (`withToolpaths`).
- **The answer is kept for exactly its inputs.** `checkOnLane` (`plan/lane-check.ts`) makes the cache key and holds the toolpath objects before the task is posted, and stores the answer under them, in the caches the queries read ([kept by content](commands.md#kept-by-content)). After an edit, an undo or a changed run mark meanwhile, a query asks with another key and does not find it; back at the same inputs it does.
- **Every miss is computed on the main thread, as before**: after a failed task, without a generation (a clamp moved), or when the cache has dropped the answer. A failed task is logged (`warn`) and ends the checks of this job; the job still succeeds, since the toolpaths are good. An aborted job keeps nothing of the running task. Nothing is sent after a trap of the 2D library.
- **The gCode export makes its own material and holder checks**, [in slices](#an-export-in-slices), and never reads the lane's. The program it made is kept for the next export of the same inputs ([grbl.md](grbl.md#a-program-is-made-once-alpha-pf3)).
- **The generation before the checks** holds the main thread only to post its tasks. The question whether earlier cuts can hold air is part of `toolpath.trim` ([DF1327](stock-model.md#air-cut-trimming-sm-13)). `plan-check.perf.ts` measures the longest hold while generating, before and after that change in turn at load 20–35: 85 → 7 ms (18 operations), 302 → 43 ms (56, most of it cloning the earlier toolpaths for the outline's task).
- **Still on the main thread:** building the request (evaluations, the floors of the setup), the margin fixes a slope's finding offers, and the findings that read the plan and not the moves.
- **Tests:** `lane-check.test.ts` counts the checks run on the main thread (none after a generation) and compares the findings with fresh ones. `plan-queries.perf.ts` measures.

### Findings computed in slices

The findings that read the plan rather than the moves (Z references, uncut regions, necks) stay on the main thread, which has the project. After [the lane's checks](#the-checks-of-new-toolpaths-ke5) and before [ready](#the-trials-after-the-toolpaths-df1352), `plan.toolpath.generate` computes them a slice at a time (`plan/warm-findings.ts`, `inSlices` in `plan/slices.ts`): after 25 ms, at the next step, commands and queries are answered (hardening DF1430). The first `plan.warning.list` then finds them kept.

- Each step is the query's own computation, kept under its own key; an edit meanwhile makes the query compute what it needs.
- Which roughing trials there are (`roughTrialSteps`) is worked out in slices too.
- A step is not cut short. The longest block while generating was 0.28 s on the user's project (27 operations), most under 0.15 s.

### An export in slices

An export with every toolpath cached ran its checks in one go: 1.9 to 2.1 s with 56 operations, during which no window was answered (hardening DF1435). The links, the material, standing stock and holder checks and the post (`exportingProgram`) are now `Stepped` too, and `exportPlan` runs them with `inSlices`.

- **The same computation**: the program, its warnings and its refusals do not change. It works on the document it was given ([changes meanwhile](#changes-during-an-export)).
- **An abort** ends it at the next slice (`op.aborted`).
- **Toolpaths the export generated itself** have no checks yet. `openWarningsAfter` (`post/open-warnings.ts`) has them made on the lane and in slices, as after Generate, before `plan.export` and `run.job.check` list the open warnings.
- **The air trim** asks of every earlier operation whether its cuts reach the region. With all of them cached that was one block (1.1 s for the outline of 56 operations); it gives way between them (`breathe`, one clock for all operations).
- **Still in one go:** `startAtLine`, which a start at a line asks of a finished program.
- **Measured** (`export.perf.ts`, longest hold of the main process, best of four, load 6 to 18): 18 operations 0.46 → 0.05 s, 56 operations 1.74 → 0.14 s; with one toolpath to generate again 0.85 → 0.05 s and 3.3 → 0.14 s. The whole export takes as long as before within 10 % (56 operations: 3.0 → 3.3 s, 7.5 → 8.4 s).
- **Tests:** `export-slices.test.ts` counts the turns of the event loop and the lane's checks.

### Changes during an export

Commands run between the slices, so a program, its header, its warnings and what "Continue anyway" was given for could be of different states. They are all of the state at the start of the command:

| Meanwhile                              | `plan.export`, `run.job.check`                                                                                          | `run.job.start`                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The design or plan is edited, or Apply | Waits in the project's queue ([commands.md](commands.md))                                                               | Refused before the stream                                                         |
| Advanced user is switched              | One mode for the whole answer (`inOneMode`)                                                                             | Refused before the stream                                                         |
| A tool of the library is edited        | Not read: the plan has its own copies until the next Apply. Only advice in the open warnings (a rough tool) may name it | Not read                                                                          |
| The machine or its work zero changes   | An export has read both before; a check is refused                                                                      | The library's edit waits until the run is over; the machine host refuses the rest |
| Toolpaths are dropped or made again    | The ones read are held, a missing one is generated again from the same inputs                                           | The same                                                                          |
| Another export or start                | The export waits; a start works on its own program                                                                      | The export makes its own program; another start is `run.busy`                     |
| The project is closed                  | Waits for the end                                                                                                       | `run.busy`                                                                        |

- **Refused:** `run.state`, rule `changedMeanwhile` ([changed-meanwhile.ts](../../src/core/run/changed-meanwhile.ts)); nothing has moved. Compared are the document without other plans and reference models, the app's mode and the machine's record of its last run with the tool in the spindle. An edit that was undone again counts as none. A start that is paused before its stream is compared when it goes on.
- **Tests:** `changes-meanwhile.test.ts` makes each change in the middle of an export, a check and a start.

## Worker death, timeouts and restart

| Event                                                                                               | Handling                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A task throws                                                                                       | Caught in the worker loop (`tryCatch`) → `result` `Err(internal.unexpected)`; the worker survives (geometry lane: [recycled](#wasm-lifetime))                                                                                                 |
| Worker `error` event, `exit` with a non-zero code, `messageerror`, malformed message                | The in-flight run fails with `internal.unexpected`, `data: { workerId, lane, task, exitCode }` ([boundaries.md](../conventions/error-handling/boundaries.md#async-workers-cancellation)); the worker is discarded                             |
| Timeout (`task.timeoutMs`; evaluation 10 s, toolpath per plan operation 60 s; paused time excluded) | Host writes abort; the run fails with the new code `op.timeout` (severity `warn`, not retryable: a slow input, not a bug); if no `result` arrives within the grace, `terminate()`                                                             |
| Abort grace (1 s after abort or timeout) ends without a `result`                                    | `terminate()`; the lane frees; logged `warn`                                                                                                                                                                                                  |
| Restart                                                                                             | Lazy: the next queued task spawns a fresh worker (geometry: with the kept WASM bytes). The task that crashed is not replayed by the pool; callers decide (evaluation: [retry once](#abort-on-a-newer-revision-and-stale-results); jobs: fail) |
| Crash loop (3 crashes in 60 s on a lane)                                                            | The lane stops spawning for 30 s; its tasks fail fast with `internal.unexpected` ("worker lane unavailable"); logged `error`                                                                                                                  |
| Protocol version mismatch in `ready`                                                                | `internal.unexpected` (a build bug); no retry                                                                                                                                                                                                 |

## Jobs for agents

- `plan.toolpath.generate` stays a `job` command: `{ jobId }`, progress, `job.pause`/`job.resume`/`job.abort` and lifecycle events in the action log, exactly as [commands.md](commands.md#long-running-commands-jobs) defines. Only the `WorkerPort` behind it changes.
- Automatic evaluations are **not** jobs and not in the action log (debug log only). Agents see them through:
  - `design.warning.list` → `evaluation` ([status](#evaluation-status));
  - `design.part.evaluate { partId }` – a `job` command for agents and CLI scripts that need to wait: it skips the debounce for the part's current input hash, joins a running evaluation of that hash (never starts a duplicate) and finishes with `{ evaluation, warnings }`, or fails when the part cannot be evaluated ([below](#a-failed-evaluation-is-said-df1293)). A newer revision of the part aborts it like any evaluation (`op.aborted`); the agent re-dispatches.
- `job.get { jobId } → { name, state, progress?, startRevision, ready?, outcome? }` and `job.list → { jobs }` (running and the retained finished jobs) are queries over the dispatcher's existing `job(id)` and its finished-job buffer. Whether MCP/CLI adapters also offer a blocking wait is up to the adapter tasks (3.x, [llm-api.md](llm-api.md)).
- Meshes are not exposed to agents; `PartEvaluation.volume`, `pieces` and `stats` may be added to a query when an agent needs them.

## Logging from workers

Per [logging.md](../conventions/logging.md#forwarding):

- The worker creates `createEntryLogger({ level, bindings: { proc: 'worker', worker: workerId, lane } })` with the level from `init`, and a `createLogForwarder` whose `send` posts `{ type: 'log', batch }`. Each task gets `log.child({ task, run: id })`; a toolpath generation's lines also name its plan operation (`operation`), the design operations it machines (`cuts`), its `setup`, and whether it is a `trial` ([in the background](#the-trials-after-the-toolpaths-df1352), DF1684). They come beside the task's input (`about`), so no cache key knows them.
- The host passes each batch to `createForwardReceiver` with origin `{ proc: 'worker' }`; `ForwardOrigin` gains an optional `worker` id so drop summaries name the worker. The host treats workers as untrusted senders like renderers (same limits).
- Uncaught errors inside the worker are logged at `error` and the worker keeps running (logging.md rule); the host logs worker exits, recycles, timeouts and crash loops itself, in `scope: 'workers'`.

## Testing

| Layer                     | What                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit, in-process fake     | `inProcessWorkers` runs `task.run` inline with `Steps` backed by the `AbortSignal` (pause is a no-op inside a step). New default option `clone: true`: input and output go through `structuredClone` + the task's Zod schemas, so cloning and schema bugs show up without threads. Used by command, scheduler and job-handler tests.                                                                                                                      |
| Unit, protocol and pool   | Schemas accept/reject each message; the pool (`src/core/workers/pool.ts`) against a fake `WorkerFactory`/`Endpoint`: queueing per lane, abort resolves at once, grace → `terminate`, timeout → `op.timeout`, crash → `internal.unexpected`, crash-loop backoff, recycle rules, protocol mismatch.                                                                                                                                                         |
| Unit, scheduler and cache | Fake clock and timers, a controllable fake port (deferred results): trailing debounce (no request while edits keep arriving), abort on a newer revision, out-of-order rejection, undo hit, `failed` not retried, crash retried once, removed part, most recently edited first; cache keys, stale flag, LRU eviction.                                                                                                                                      |
| Unit, mapper              | `toGeneratorInputs` on the plan fixtures for every kind: values in canonical mm, effective corner radius, drilling nearest-neighbour order and the joined toolpath, helix fields; the output survives `structuredClone` unchanged.                                                                                                                                                                                                                        |
| Real `worker_threads`     | `src/main/workers/*.test.ts` under Vitest (Node): a `globalSetup` bundles the worker entry with Vite's build API into a temp `.mjs` (Node 22 cannot load the TS sources directly). Tests: evaluation of the test part end to end (transferred buffers arrive, `liveObjects()` 0), toolpaths of the test plan, abort and pause mid-task with a fixture task, crash, hang → timeout → terminate, respawn, log forwarding, heap plateau over 35 evaluations. |
| Performance               | `npm run perf` gains the worker round trip, the longest step, abort latency, the toolpath output check and spawn cost ([budgets](#performance-budgets)), and rechecks the 1 000-evaluation heap soak through a real worker.                                                                                                                                                                                                                               |

## Performance budgets

Reference as in [geometry.md](geometry.md#performance-budgets-v01) (Apple M1 Pro class, test part; the stress case where named). Measured by `npm run perf`; CI asserts only the heap plateau.

| Measure                                                                | Budget                                                 |
| ---------------------------------------------------------------------- | ------------------------------------------------------ |
| Worker overhead per evaluation (post, Zod both sides, clone, transfer) | ≤ 5 ms                                                 |
| Main-thread time per evaluation result                                 | ≤ 2 ms                                                 |
| Last edit → current evaluation in the host (warm, test part)           | ≤ 250 ms (200 ms debounce + evaluation + overhead)     |
| Longest step between `steps.step()` calls (test part and stress case)  | ≤ 50 ms                                                |
| Abort: signal → run resolved with `op.aborted`                         | immediate (host); worker free ≤ 50 ms later (one step) |
| Worker spawn + WASM init (prewarm)                                     | ≤ 300 ms                                               |
| Progress messages per task                                             | ≤ 20 per second                                        |
| Toolpath output check (Zod) per plan operation                         | ≤ 5 ms, else envelope + spot checks                    |
| WASM heap growth over 1 000 evaluations through a worker               | ≤ 10 MB after warm-up (as geometry)                    |
| Toolpath generation, all operations of the test part                   | ≤ 500 ms                                               |

## Files

| File                                                                     | Contents                                                                                                                                |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/commands/jobs.ts`                                              | `WorkerTask`, `WorkerControl`, `WorkerPort`, `inProcessWorkers` (changed)                                                               |
| `src/core/commands/jobs.ts` (queries)                                    | `job.get`, `job.list`                                                                                                                   |
| `src/core/workers/protocol.ts`                                           | Message schemas, `PROTOCOL_VERSION`                                                                                                     |
| `src/core/workers/steps.ts`                                              | `Steps`, `noSteps`, shared-buffer and signal-backed implementations                                                                     |
| `src/core/workers/tasks.ts`                                              | `WORKER_TASKS`: `geometry.evaluate`, `toolpath.generate`                                                                                |
| `src/core/workers/worker-loop.ts`                                        | Environment-neutral worker side over an `Endpoint`                                                                                      |
| `src/core/workers/pool.ts`                                               | Host side: lanes, queues, timeouts, recycling; implements `WorkerPort`                                                                  |
| `src/core/design/evaluation.ts`                                          | `EvaluationScheduler` (parts and plans' parts), result store, `design.part.evaluate`                                                    |
| `src/core/design/part-at-step.ts`                                        | The queue of [parts at a step](#parts-at-a-step)                                                                                        |
| `src/core/toolpath/inputs.ts`                                            | `toGeneratorInputs` (plan operation → generator inputs, through the derived passes)                                                     |
| `src/core/plan/passes/`, `src/core/toolpath/requests/`                   | `derivePasses`, the pass-type registry, `tagPasses`; the request generator per pass type and kind (PW2)                                 |
| `src/core/toolpath/generate.ts`                                          | `plan.toolpath.generate` job, `plan.toolpath.get`                                                                                       |
| `src/core/toolpath/cache.ts`                                             | `ToolpathCache`                                                                                                                         |
| `src/core/plan/lane-check.ts`, `setup-check.ts`, `setup-check-schema.ts` | [The checks of new toolpaths](#the-checks-of-new-toolpaths-ke5): the host side, the run, its schemas                                    |
| `src/core/toolpath/request.ts`                                           | `GeneratorRequest` (schema) and `generateRequest` (runs it in the worker, joins drilling holes and chamfers)                            |
| `src/core/geometry/schemas.ts`, `src/core/toolpath/schemas.ts`           | Zod schemas of the boundary data (`PartGeometryInput`, `PartEvaluation`, `DfmWarning`, generator inputs, `Toolpath` and its spot check) |
| `src/shared/errors/schema.ts`                                            | `AppErrorDataSchema`, `ResultWireSchema` (protocol, job outcomes, failed results)                                                       |
| `src/main/workers/entry.ts`, `port.ts`, `bundled.ts`                     | `worker_threads` entry (`parentPort` → `Endpoint`, uncaught errors logged), its bundled path (`?modulePath`)                            |
| `src/main/workers/node.ts`                                               | `nodeWorkerFactory`, `readManifoldWasm`, `createNodeWorkerPool` (log forwarding)                                                        |
| `src/main/workers/test-entry.ts`, `test-tasks.ts`, `global-setup.ts`     | Test worker entry with fixture tasks, bundled for Vitest by the global setup                                                            |
| `src/main/workers/workers.perf.ts`                                       | The [budgets](#performance-budgets) through real workers                                                                                |

## Implementation (task 2.9)

Decisions and findings of the implementation, where this doc left room or proved wrong:

- **Lazy booleans.** manifold-3d evaluates booleans lazily: the steps after `union`/`subtract` were free and the whole cost landed in the next `status()`. `evaluatePart` now forces each stage (`status()` on every operation's solid, each union chunk, the union and the subtraction), so the work happens between the steps it belongs to.
- **Chunked union.** On the stress case the batch union took ≈ 145 ms in one call, so it is split into chunks of `UNION_CHUNK` = 25 operations (≈ 24 ms each, one step per chunk), then one union of the chunks (≈ 17 ms). Total stress evaluation 249 ms (was 232 ms). The final subtraction (≈ 44 ms) is one WASM call and cannot be split further; it is the longest step and close to the 50 ms rule on slower machines. _Superseded in the G1 perf follow-up by subtraction layers (one step each, the stress case 0.72× the time, its longest step ≈ 37 ms instead of ≈ 46 ms on a loaded machine; [shapes.md](shapes.md#evaluation-perf-g1-follow-up))._
- **Full output check.** The full Zod check of a toolpath costs ≤ 0.2 ms per plan operation (503 moves), far under 5 ms, so the host checks every move; `ToolpathSpotSchema` (envelope plus first/last move per pass) exists for larger toolpaths but is unused.
- **`ready` carries `protocol`** (the table above), so the host can detect a mismatched worker build.
- **Scheduler details.** On `attach` (project open) every part is due at once, without debounce, in document order; a second `attach` behaves as `close()` then `attach()` (running evaluations aborted, waiters answered `op.aborted`, results dropped). `state(doc, partId)` reads the result by the hash of the part in that document, but a cached result of the current input is shown only once its debounce has elapsed (or `design.part.evaluate` skipped it): a drag back over an evaluated value stays `pending` until the edits stop plus 200 ms, then it is `done` from the cache without a worker run. At most one evaluation is requested at a time, so a part that becomes due later but was edited more recently goes first. Transient failures follow the rule [above](#abort-on-a-newer-revision-and-stale-results); joined waiters are always answered. A result for the current input is stored whatever its revision, so a re-attach to another dispatcher's numbering cannot leave a part `pending`.
- **Toolpath cache key** also covers the project's unit system: strategy defaults depend on it (overshoot 1 mm vs 0.04", …).
- **`design.part.evaluate`** returns `{ evaluation: 'done', warnings }`; a failed evaluation fails the job ([DF1293](#a-failed-evaluation-is-said-df1293)); it fails with `internal.unexpected` without an evaluation service.
- **`plan.toolpath.generate`** returns `{ operations: [{ planOperationId, status: 'generated' | 'cached' | 'failed', error? }], warnings? }` (`warnings`: [DF1293](#a-failed-evaluation-is-said-df1293)); `plan.toolpath.get` fails with `input.malformed` for an unknown plan or plan operation.
- **Drilling `helix` direction** is resolved as `climb` and not settable in v0.1 (the drilling strategy table has no `direction`); `rampAngle` became a drilling strategy key (helix only), as the table says.
- **`Timers` port** (`set`/`clear`, `systemTimers`) lives in `src/core/commands/context.ts` next to `Clock`.
- **manifold-3d import.** The package exports `.` for `import` only, which the CJS main build cannot `require`; `src/core/geometry/manifold` imports `manifold-3d/manifold.js` (exported without conditions) instead.
- **Production chunk smoke test.** `node.test.ts` also runs the electron-vite CJS worker chunk from `out/main` when `npm run build` produced one newer than the sources; otherwise it is skipped with the reason "worker bundle missing or stale", which the CI skip guard does not allow, so CI builds before `npm run check` ([testing.md § Skips](../conventions/testing.md#skips)).
- **Wired in 3.10:** the app host ([llm-api.md](llm-api.md#processes-and-hosting)) gives every project runtime `createEvaluationScheduler({ workers }).attach(dispatcher)`, `createToolpathCache()` and `createExportFiles()`, and the first project open calls `prewarm('geometry')`; app quit and CLI exit `terminate()` the pool.

### Measured (`npm run perf`, Apple M1 Pro class)

| Measure                                                                    | Result                                                         | Budget              |
| -------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------- |
| Worker overhead per evaluation (post, Zod, clone, transfer)                | 0.23 ms median, 0.31 ms p95 (wall 17.5 ms, task 17.2 ms)       | ≤ 5 ms              |
| Main-thread output check per evaluation                                    | 0.01 ms median                                                 | ≤ 2 ms              |
| Last edit → current evaluation (warm, test part, every sample a new input) | 224 ms median, 227 ms max                                      | ≤ 250 ms            |
| Longest step, test part / stress case                                      | 7 ms / 44 ms (the final subtraction)                           | ≤ 50 ms             |
| Abort: run resolved / worker free                                          | ≤ 0.4 ms / 9–15 ms median, ≤ 22 ms max (stress case)           | immediate / ≤ 50 ms |
| Worker spawn + WASM init                                                   | 44 ms median (in-worker init 11 ms)                            | ≤ 300 ms            |
| Progress messages                                                          | ≤ 20 per second in the worker (≤ 21 in any second at the host) | ≤ 20 per second     |
| Toolpath output check per plan operation                                   | ≤ 0.17 ms (pocket, 503 moves)                                  | ≤ 5 ms              |
| WASM heap over 1 000 evaluations through a worker                          | 16 MB after warm-up, 0 MB growth, 0 live objects               | ≤ 10 MB             |
| Toolpaths of all test-part operations through the worker                   | 5 ms                                                           | ≤ 500 ms            |
