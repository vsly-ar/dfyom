# Core principles

Status: accepted

Every feature, doc and pull request is checked against these principles. Each one links to the doc that makes it concrete.

## 1. Safety

The app must not produce or run a motion that harms the person, the machine or the part without a warning beforehand. **Only a person starts the machine.** What the app does not know, it says instead of guessing. Where another principle conflicts with this one, safety wins.

→ [modes/run.md § Safety](modes/run.md#safety), [architecture/grbl.md § Export checks](architecture/grbl.md#export-checks), [modes/safe-links.md](modes/safe-links.md)

## 2. LLM-first

Everything a user can do, an LLM agent must be able to do too – possibly more. The one exception is setting a real machine in motion ([principle 1](#1-safety)). This includes multi-agent workflows, multiple app instances and headless operation. When an agent is attached to a visible app window and the user works in it, the agent **receives the user's actions**. Planned for Run mode: automations written by an LLM (JS/TS/Python/Lua scripts), and LLM sessions that watch a run (hooks, periodic checks) and decide whether to act.

Development is LLM-first too: docs and code are organized so an agent can navigate them.

→ [architecture/llm-api.md](architecture/llm-api.md), [conventions/documentation.md](conventions/documentation.md)

## 3. Testability

Everything can be tested automatically with little or no manual work – including simulated runs on a **virtual machine** and LLM-controlled runs on a real machine, started by a person.

→ [conventions/testing.md](conventions/testing.md)

## 4. Documentation before implementation

Everything is documented before it is implemented, and docs are kept up to date. Docs **link** to the one doc (or code file) that owns a topic instead of restating it. **Contracts live in code** (types/interfaces), with references between code and docs in both directions.

→ [conventions/documentation.md](conventions/documentation.md)

## 5. Explicit errors: Result, Option, AppError, invariant models

Use [`oxide.ts`](https://www.npmjs.com/package/oxide.ts) `Option<T>` / `Result<T, E>` for function return contracts, and an app-specific `AppError` that is **enriched** as it travels up the call chain. Models enforce invariants in a private constructor; a static factory catches, classifies and returns a `Result`, so an invalid model can never exist.

→ [conventions/error-handling/](conventions/error-handling/README.md)

## 6. User-friendly, beginner-friendly, highly graphical

- Use **industry standard terms**; never replace them with simplified language. Make terms clickable in tooltips, leading to wiki-style learning content.
- Visualize as much as possible: illustrations (often **dynamic** to the entered params – e.g. a chamfer drawn with the entered angle and size, a bolt-hole preview), action previews, charts, formulas, animations, tables.
- Tooltips: short, helpful, using **real data**. Wiki help: more detailed, may or may not use real data.
- Show **recommended value ranges** and calculators based on real data, explaining what a value depends on and what it affects.

→ [conventions/ui.md](conventions/ui.md)

## 7. Performance and stability

- Heavy operations run off the UI thread, with observability, UI indication and pause/abort controls; automatic (not user-facing) throttling.
- Optimize reasonably, not prematurely; performance is tested too.
- Logs are on by default (not too verbose), structured, via a library, and integrate with `AppError`.

→ [architecture/overview.md#threading](architecture/overview.md#threading), [conventions/logging.md](conventions/logging.md)

## 8. Helper functions

Typical scenarios (Result, Option, AppError, logging, CLI, …) get prepared, documented helpers instead of ad-hoc code.

→ documented alongside each convention ([error-handling](conventions/error-handling/helpers.md), [logging](conventions/logging.md))
