# 0023 – Code execution as the default agent surface

Status: accepted · Date: 2026-12-01 · Amends: [llm-api.md decision 1](../architecture/llm-api.md#decisions) (one MCP tool per command and query) · Plan: [proposal-code-execution-mcp.md](../plans/proposal-code-execution-mcp.md) (CQ1–CQ8 accepted by the developer, TG #559) · Spec: [llm-api.md § Code mode](../architecture/llm-api.md#amendment-code-mode-df186) · Research: [2026-12-01-code-execution-with-mcp.md](../research/2026-12-01-code-execution-with-mcp.md)

## Context

[ADR 0011](0011-mcp-and-cli-agent-api.md) and llm-api decision 1 list every registry command and query as its own MCP tool. With 154 tools the listing is at its 120,000-char budget (≈ 30 K tokens before the first call), every new command has to cut something old, and multi-step work (a pocket per level, a hole per suggestion, waiting on jobs) costs one model turn per call with each intermediate result in the context. Anthropic's [code execution with MCP](https://www.anthropic.com/research/code-execution-with-mcp) lets the agent discover a typed API on demand and run code against it instead.

Options weighed in the plan: (a) only `execute` and discovery; (b) a code-first hybrid with a small classic core; (c) remove the classic listing at once; (d) a client-side typed client only. Sandboxes: QuickJS-wasm in a worker, `isolated-vm`, SES compartments, an OS-sandboxed process.

## Decision

1. **Code-first hybrid** (CQ1 b): `api_search`, `execute_read` and `execute` plus a classic core (session setup, undo, job wait and stop, the `run.*` tools). Each API function is `AgentSession.call` of the session that runs the script: validation, permissions, stale writes, apply, jobs and the action log are those of a tool call.
2. **Sandbox** (CQ2 a): QuickJS compiled to WebAssembly (`quickjs-emscripten-core` with the `@jitl/quickjs-wasmfile-release-sync` variant, MIT) in a `worker_thread`, a fresh worker and context per script, only JSON strings across the bridge. `node:vm` is never a sandbox. An OS-process layer may come later (C6).
3. **Language** (CQ3 a): JavaScript; TypeScript is accepted with its types stripped (Node's `stripTypeScriptTypes`, strip-only), never type-checked. The API is published as generated `.d.ts`.
4. **Scripts never move a machine and never confirm** (CQ4 a): every `machine: true` command, every `run.*` command that is not a read and `job.resume` are refused inside scripts, on the virtual machine too, and so is any call with `confirm: true`; those stay classic tool calls (C7: a `confirm: true` call of a tool the code listing leaves out goes through the listed `confirm` tool, still one visible call; [llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all)).
5. **One undo step per script, no automatic rollback** (CQ5 a): a script's document commands share one undo group ([commands.md § Script undo groups](../architecture/commands.md#script-undo-groups-code-mode)); after a throw the committed calls stay and are listed. Since 2026-12-27 `dfyom exec` does not save them: its process ends and takes the undo with it ([CLI exec](../architecture/llm-api.md#cli-exec)).
6. **No state between scripts** (CQ6 a): the project is the state; saved scripts are a later proposal.
7. **The classic per-command listing** stays the default until C4 and then behind `dfyom mcp --tools all` until the C5 measurements decide its removal (CQ7 a). Until C4 the code tools are callable but not listed (the listing is at its budget). Done in C4 (2026-12-01): `dfyom mcp --tools code|all` (default `code`; over HTTP `/mcp?tools=…` on `initialize`), the code-mode listing 17.9 K chars against a 20 K budget, one primer per listing ([llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all)); `dfyom exec` runs a script from the CLI.
8. **A typed client for agents with their own sandbox** comes after C5 (CQ8 a).

## Consequences

- The listing stops growing with the registry once C4 makes code mode the default; new commands cost nothing at session start. Their types are generated from the Zod schemas like the tool schemas ([ADR 0004](0004-zod-for-shape-validation.md)), so parity stays structural.
- Two surfaces exist until C5; both call the same session, so they cannot drift in behaviour, only in shape (scripts see full DFM warnings instead of changes).
- A new runtime dependency ships in the app (≈ 0.5 MB wasm + glue, both MIT, compatible with GPL-3.0-or-later per [ADR 0014](0014-gpl-3-or-later-license.md)) and a new worker entry; the sandbox is a security boundary and gets its own escape test suite.
- Model-written code is untrusted: the dispatcher's permission policy stays the only gate, and code gains no power a tool call lacks (less around machines).
