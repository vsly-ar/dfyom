# AppError

Status: implemented · Part of [error handling](README.md)

The single error type: shape, error-code registry, enrichment rules, serialization.

## Shape

| Field                     | Purpose                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `code: ErrorCode`         | Classification from the central registry ([below](#error-code-registry)). Drives severity, user message, retry, CLI exit code.           |
| `message: string`         | Developer/LLM-facing English text, specific (`"total chamfer size 6 mm exceeds 5 mm"`).                                                  |
| `issues: Issue[]`         | Rule violations, each `{ path, rule, message, params? }` – field-level, machine-readable (forms highlight `path`; agents read `params`). |
| `frames: ContextFrame[]`  | Enrichment, **innermost first**: `{ where, data? }`.                                                                                     |
| `cause?: unknown`         | Original error (third-party exception, `InvariantViolation`, nested `AppError`).                                                         |
| `stack`                   | Captured where the error was **first created**; preserved by enrichment.                                                                 |
| `severity`, `userMessage` | Derived getters from the registry.                                                                                                       |

`AppError extends Error`, so stack traces, `cause`, React error boundaries and logging libraries work natively. It is immutable: `withContext()`, `prefixIssues()` and `mapIssues()` (rewrites issues, e.g. an owned operation's path back to its feature field) return copies.

Implementation: [`src/shared/errors/app-error.ts`](../../../src/shared/errors/app-error.ts) · tests: [`app-error.test.ts`](../../../src/shared/errors/app-error.test.ts)

## Error code registry

One `as const` object is the **single list of codes**. Codes are `area.reason`, stable (agents and tests depend on them), and added here before use – never invented inline.

Implementation: [`src/shared/errors/codes.ts`](../../../src/shared/errors/codes.ts)

Each code has a `severity`, a `retryable` flag, a `userMessage` (the default sentence) and, since hardening DF228 RL10, a `title`: a short label without a full stop (at most 40 characters, checked by `messages/copy.test.ts`) that `ErrorMessage` shows, with the sentence behind its (i) ([ui.md § Errors](../ui.md#errors)). The title is UI text only; agent results keep the code and messages.

Run mode added `machine.error`, `machine.alarm` and `run.*` ([run-v0.1.md](../../modes/run-v0.1.md#stop-errors-and-alarms)). Hardening added `machine.reset` (the controller restarted by itself while the link works, DF87, [run.md](../../modes/run.md#5-watchdogs)), `run.travel` (a jog that would leave the machine travel, [run.md](../../modes/run.md#machine-coordinates-and-the-homing-corner-df33)), `plan.alignment` (a refused alignment point or work zero edit, [alignment.md](../../modes/alignment.md#commands)), `plan.aid` (a refused or uncuttable alignment aid, [alignment.md](../../modes/alignment.md#alignment-aids)) `plan.tiling` (a refused tiling, merge or split of a tile, and the tiling findings; DF184, [tiling.md](../../modes/tiling.md#agent-api)), `plan.pass` (a refused pass edit: an unknown pass, a cutting pass removed or switched off, a join across setups, kinds or tools, a walls pass's own feeds, a pass order that splits an operation's passes; Plan workbench PW4, [proposal § Implementation (PW4)](../../plans/proposal-plan-workbench.md#implementation-pw4)), `plan.incompatible` (a plan of an earlier pre-alpha version that no longer loads: the open fails naming it, `project.open { reset: true }` resets only that plan; PW4, [persistence.md § Open](../../architecture/persistence.md#open)) `plan.workholding` (an automatic workholding arrangement that cannot be made: no toolpaths, no room, a vise; v0.4-llm-first W6, [workholding.md](../../modes/workholding.md#automatic-arrangement-w6)) `run.surfaceMap` (a surface map that cannot be followed for a run: incomplete, another work zero, its range over the limit, the program outside it; v0.5 RV10, [run-surface.md](../../modes/run-surface.md#refusals)), `run.airPass` (an air pass whose lift is too low, not confirmed or does not fit under the Z top, [run-air-pass.md](../../modes/run-air-pass.md#program)), `run.settings` (a head change whose `$32`/`$30`/`$31` were refused or read back wrong: the run ends; DF234 LZ3, [run-laser.md](../../modes/run-laser.md#the-switch)), `run.noLaser` and `run.laserDiffers` (a program with laser marks on a machine without a laser, or with another one than the plan's; DF1229, [run-laser.md](../../modes/run-laser.md#program-check)), `run.notSimulating` (`design.reference.compare { source: { kind: "simulation" } }` without a simulation that has a plan's stock; hardening DF227 SM7, [run-simulation.md](../../modes/run-simulation.md#implementation-sm7)) and `job.notPausable` (`job.pause` of a job that cannot be paused, such as homing, DF82, [commands.md](../../architecture/commands.md#pausing-a-job)). Code mode (DF186) added `script.syntax` (a script that does not parse, also unsupported TypeScript), `script.runtime` (an uncaught throw that is not a failed call), `script.limit` (a sandbox limit: memory, calls, bytes, output) and `script.busy` (a session or the instance runs its most scripts; retryable) ([llm-api.md § Code mode](../../architecture/llm-api.md#script-results-and-errors)); a script's timeout is `op.timeout`, its cancel `op.aborted`. Expected future areas (add when the feature's doc is written): more `machine.*` (limit), `device.*` (MCU/sensor), `plan.*` (collision, unreachable, tool not found), `geometry.*`, `agent.*` (permission denial is `permission.denied`, [commands.md](../../architecture/commands.md#dispatcher-pipeline)).

## Enrichment rules

- **Create** at the lowest level that detects the problem, with `where` = `Module.function` and the data needed to understand it.
- **Enrich** only with information the lower level did not have (ids, the user's intent, which item in a loop). Don't add a frame that just repeats the function name with no data.
- **Data must be small and serializable** – ids, numbers, short strings. No geometry blobs, no class instances. `atBoundary` truncates args above 2 000 chars.
- **No secrets** in frames (credentials, tokens).
- **Change the code only when the meaning changes** (e.g. `persist.io` "file not found" while loading a library may become a domain-specific code). Keep the original as `cause`.

## Serialization

`AppError.toJSON()` → `AppErrorData` (plain object, `structuredClone`- and JSON-safe). Results crossing a boundary use a wire union:

Implementation: `ResultWire`, `toWire`, `fromWire` in [`src/shared/result.ts`](../../../src/shared/result.ts) · tests: [`result.test.ts`](../../../src/shared/result.test.ts) (including the oxide cloning pitfall)

Used for: IPC handlers (main ↔ renderer), worker messages, the agent API response, CLI `--json` output.

**No stack outside the app.** Data that leaves the app or is kept as data – agent and CLI results, job outcomes (`job.get`/`job.wait`), the action log, per-operation failures of `plan.toolpath.generate`, the evaluation status of `design.part.evaluate` – carries `AppError.toWireData()` / `toDataWire(result)`: `toJSON()` without `stack` at every level of `cause` (stacks hold install paths and are noise for a model). Logs, IPC to the renderer and worker messages keep the stack; a toolpath worker logs a failed generation whole, since the job keeps it only as data. `T` itself must be a DTO, not a model instance (see [migrations.md](migrations.md) for `toDTO()`).
