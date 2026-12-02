# Code mode measured: classic listing vs code mode (C5)

Status: draft (measurement report, 2026-12-01) · Task: C5 of [proposal-code-execution-mcp.md](../plans/proposal-code-execution-mcp.md#phases), method in its [§ Measurements](../plans/proposal-code-execution-mcp.md#measurements) · API: [llm-api.md § Code mode](../architecture/llm-api.md#amendment-code-mode-df186) · Decision taken from it: [CQ7](../plans/proposal-code-execution-mcp.md#questions-for-the-user)

## Result

**The C5 exit is not met.** In Claude Code, code mode halves the model turns on the large task, but it does not cut total tokens by 40 %. On the smaller tasks it costs more than the classic listing.

| Task (runs per mode)  | Total tokens, code vs classic | Cost, code vs classic | Turns (classic → code) | Q44 / task done                 |
| --------------------- | ----------------------------- | --------------------- | ---------------------- | ------------------------------- |
| X3 enclosure base (3) | **−20 %** (3.35 M → 2.68 M)   | −6 %                  | 76 → 35                | Q44 met in all 6 runs           |
| X2 lid variant (2)    | **+23 %** (337 K → 415 K)     | +22 %                 | 22.5 → 15              | all 4 correct, identical design |
| Small edit (2)        | **+83 %** (223 K → 408 K)     | +70 %                 | 21 → 15                | all 4 correct, identical export |

- **Target:** the plan asked for ≥ 40 % fewer total tokens on X3 with no more refusals. X3 came in at −20 %, and code mode had more refusals: 1.7 app refusals per run against 0.3, plus script bugs.
- **CQ7:** the recommendation itself keeps the classic listing when a task shows it is clearly better. The small edit and the X2 variant do, so the classic listing stays ([CQ7 decided](../plans/proposal-code-execution-mcp.md#questions-for-the-user)).
- **Without a model**, code mode is the clear win the plan expected. The X1 flow as two scripts moves 91 % fewer bytes in 2 calls instead of 39, and takes the same wall time.

## Method

- **Build:** the worktree's own `electron-vite build` at main 10910d79 (C4 merged, app 0.5.54+). The launcher was Electron's binary as Node on `out/main/cli.js`, the same way `bin/dfyom` runs the packaged app.
- **Servers:** `dfyom mcp --tools all` (classic) or `--tools code`, each with `DFYOM_HIDE_WINDOWS=1` and a fresh empty `--data-dir`. No window opened. The user's data, projects and running app were not touched.
- **Client:** Claude Code 2.1.333 headless: `claude -p <task> --output-format stream-json --verbose --mcp-config <one dfyom server> --strict-mcp-config --allowedTools "mcp__dfyom__*" --tools ToolSearch --setting-sources project --no-session-persistence --max-budget-usd 5 --model claude-sonnet-5-5`.
  - `--tools ToolSearch` removes every built-in tool except tool search, so the agent cannot read files or run its own scripts.
  - Each run had a fresh empty working directory outside the repo.
  - Usage is the final `result` event's: input, output, cache write and cache read. **Total tokens** is their sum.
  - Calls, refusals and result sizes come from the stream's `tool_use` and `tool_result` blocks.
- **Model:** `claude-sonnet-5-5` for every run.
- **Runs and order:** the plan asks for 3 runs per mode. To bound cost this report has **X3 × 3, X2 × 2 and the small edit × 2 per mode (14 runs)**. Runs of the two modes went in concurrent pairs, so cache effects between runs hit both modes alike. The split between cache write and cache read depends on run order; the total does not.
- **Task prompts:** the same text for both modes, kept in the scratchpad.
  - Each prompt says to use only the `dfyom` MCP server and read no files.
  - X3 is the [v0.4-llm-first exit task](../plans/v0.4-llm-first.md#exit-criteria): the STL fixture `src/core/design/__fixtures__/enclosure-wood-base.stl` was copied into scratch, plus the 250 × 200 × 40 hardwood block and the four toe clamps. It asks for no machine connection and no virtual run.
  - X2 is the [lid variant](2026-11-23-x2-agent-variant.md): eight vents and a second connector cutout with its M4 bolt circle at x = 127.5.
  - The small edit changes the lid's four corner holes from M3 to M4 countersunk, then re-plans and re-exports.
  - Both lid tasks start from the v0.4 exit flow's saved lid (`exit-criteria.v04.fixture.ts` over `dfyom mcp`, saved into scratch).
- **Checks:** each saved project was re-opened with `dfyom exec` in its own data dir.
  - X3: regenerate, then `plan.warning.list` (no error, no `plan.workholding.collision`) and `design.reference.compare { source: plan }` (p95 ≤ 0.05 and p99 ≤ 0.1 mm per face, `unexplained: 0`).
  - Lid tasks: the features, the plan's error count and the export's line count.
- **Without a model:** X1 ran through a temporary instrumented copy of the exit fixtures' MCP client. It counted bytes per JSON-RPC message both ways, per call, and the copy was not committed. Variants:
  - classic: `exit-criteria.llm-first.fixture.ts` over `--tools all`;
  - code, one call per script: the same flow, each call wrapped in its own script as `exit-criteria.mcp.fixture.ts` does;
  - code, two scripts: `code-mode.mcp.test.ts`'s `BUILD` and `EXPORT`.
  - Three repeats; wall times are from the two runs made with nothing else on the machine.
- **Spend:** **$10.39** for every model run, $0.37 of it on four smoke runs that set up the method.

## Context at session start

| Mode                      | `tools/list` (chars) | Tools | Primer (server instructions, chars) |
| ------------------------- | -------------------- | ----- | ----------------------------------- |
| classic (`--tools all`)   | 119,945              | 154   | 8,907                               |
| code (`--tools code`, C4) | 17,915               | 36    | 10,091                              |

**Claude Code defers both listings** (its tool search). The model starts with the tool names and the primer, and it loads schemas on demand: `ToolSearch` results were 1.4–5.6 KB per classic run and under 1 KB per code run. So the listing's 102 K chars of difference never reach the context in this client, and its token count is not measured here. The primer is in the context in both modes; code mode's is 1.2 K chars longer.

## Per run

Tokens: in / out / cache write / cache read / **total**. Calls are MCP calls; code runs list scripts and `api_search` calls in brackets. Refusals are counted as app / script / client:

- **app:** an `AppError` from DFYOM, such as `input.malformed`;
- **script:** the agent's own script threw (`script.runtime`);
- **client:** the client could not call the tool.

The largest result is the largest `tool_result` text in bytes. Wall time is Claude Code's.

| Run            | In  | Out    | Cache write | Cache read | **Total**   | Turns | MCP calls    | Tool search | Refusals  | Largest result | Wall s | Cost $ | Q44 / check |
| -------------- | --- | ------ | ----------- | ---------- | ----------- | ----- | ------------ | ----------- | --------- | -------------- | ------ | ------ | ----------- |
| x3-classic-1   | 84  | 46.0 K | 171.3 K     | 4.11 M     | **4.33 M**  | 89    | 81           | 7           | 1 / 0 / 0 | 13.2 K         | 387    | 1.56   | met         |
| x3-classic-2   | 66  | 42.9 K | 146.3 K     | 2.87 M     | **3.06 M**  | 70    | 65           | 4           | 0 / 0 / 0 | 13.2 K         | 368    | 1.30   | met         |
| x3-classic-3   | 66  | 40.4 K | 129.5 K     | 2.50 M     | **2.67 M**  | 70    | 66           | 3           | 0 / 0 / 0 | 11.5 K         | 342    | 1.17   | met         |
| x3-code-1      | 64  | 42.0 K | 154.7 K     | 2.78 M     | **2.98 M**  | 38    | 35 (19 / 13) | 2           | 1 / 0 / 1 | 35.7 K         | 430    | 1.32   | met         |
| x3-code-2      | 60  | 44.2 K | 152.1 K     | 2.43 M     | **2.63 M**  | 34    | 32 (22 / 9)  | 1           | 2 / 2 / 0 | 26.9 K         | 436    | 1.29   | met         |
| x3-code-3      | 64  | 43.0 K | 132.9 K     | 2.24 M     | **2.42 M**  | 33    | 31 (20 / 10) | 1           | 2 / 1 / 0 | 19.7 K         | 414    | 1.19   | met         |
| x2-classic-1   | 18  | 6.3 K  | 54.5 K      | 261.8 K    | **322.7 K** | 21    | 19           | 1           | 0 / 0 / 0 | 18.1 K         | 53     | 0.31   | ok          |
| x2-classic-2   | 22  | 6.8 K  | 50.3 K      | 293.9 K    | **351.1 K** | 24    | 22           | 1           | 0 / 0 / 0 | 18.1 K         | 59     | 0.30   | ok          |
| x2-code-1      | 24  | 7.2 K  | 52.0 K      | 337.0 K    | **396.3 K** | 17    | 15 (8 / 5)   | 1           | 0 / 0 / 0 | 13.5 K         | 63     | 0.31   | ok          |
| x2-code-2      | 20  | 8.5 K  | 75.7 K      | 349.9 K    | **434.2 K** | 13    | 11 (6 / 3)   | 1           | 0 / 0 / 0 | 38.7 K         | 73     | 0.42   | ok          |
| edit-classic-1 | 18  | 3.3 K  | 33.5 K      | 162.1 K    | **198.9 K** | 21    | 19           | 1           | 0 / 0 / 0 | 9.3 K          | 30     | 0.18   | ok          |
| edit-classic-2 | 22  | 3.1 K  | 29.3 K      | 214.9 K    | **247.4 K** | 21    | 19           | 1           | 0 / 0 / 0 | 9.3 K          | 32     | 0.17   | ok          |
| edit-code-1    | 26  | 4.9 K  | 54.5 K      | 388.4 K    | **447.8 K** | 18    | 16 (8 / 5)   | 1           | 0 / 0 / 0 | 22.1 K         | 46     | 0.31   | ok          |
| edit-code-2    | 22  | 4.1 K  | 55.7 K      | 308.3 K    | **368.1 K** | 12    | 10 (6 / 2)   | 1           | 2 / 0 / 0 | 23.3 K         | 42     | 0.29   | ok          |

**Means per task and mode:**

| Task  | Mode    | Total  | Out    | Turns | MCP calls | API calls in scripts | Refusals (app + script + client) | Wall s | Cost $ |
| ----- | ------- | ------ | ------ | ----- | --------- | -------------------- | -------------------------------- | ------ | ------ |
| X3    | classic | 3.35 M | 43.1 K | 76.3  | 70.7      | –                    | 0.3                              | 366    | 1.34   |
| X3    | code    | 2.68 M | 43.1 K | 35.0  | 32.7      | 114                  | 3.0 (1.7 + 1.0 + 0.3)            | 427    | 1.27   |
| X2    | classic | 337 K  | 6.6 K  | 22.5  | 20.5      | –                    | 0                                | 56     | 0.30   |
| X2    | code    | 415 K  | 7.9 K  | 15.0  | 13.0      | 32                   | 0                                | 68     | 0.37   |
| Small | classic | 223 K  | 3.2 K  | 21.0  | 19.0      | –                    | 0                                | 31     | 0.18   |
| Small | code    | 408 K  | 4.5 K  | 15.0  | 13.0      | 25                   | 1.0 (app)                        | 44     | 0.30   |

**Q44 on X3, checked independently on every saved project:**

- **Deviation:** p95 and p99 were 0 / 0 mm on both faces, with no overcut and `unexplained: 0`. The regions over 0.5 mm all have a cause: 10 regions in runs 1 and 2 of each mode and 14 in run 3 of each (the extra are runs with six tabs), every cause `tab` or `toolRadius`.
- **Findings:** 0 error findings and 0 `plan.workholding.collision`.
- **Every run fixed a holder collision** at the given clamp positions, as the [X3 rerun](2026-11-27-x3-agent-rerun.md#phase-3-plan-workholding-holder-16-calls) did. Classic runs moved the top setup's clamps along their edge (u = 22/228 in run 1). Two code runs lowered the clamp tops to 8–9 mm instead. Both were allowed by the prompt.
- **Not checked:** the ≥ 2 mm G-code oracle. The X3 criterion is the app's own checks.

**Where the tokens go.** Code mode needs half the turns, but each turn carries more:

- **`api_search` results:** 93–131 KB per X3 run, more than all the classic run's results together (103–160 KB). The model mostly asked for `detail: "types"` on broad queries ("library list" with `types` returned 26 KB in a smoke run, `plan.workholding.set` with its types 11–26 KB).
- **Script results:** 81–105 KB per X3 run. The model returns whole objects (one `execute_read` returned 23 KB in the small edit).
- **Classic X3 total:** 108–166 KB of results.
- **Output tokens** are equal on X3 (43 K): writing scripts costs about what writing calls does.

On the lid tasks the discovery alone (2–5 `api_search` calls, 28–44 KB) costs more than the whole classic session's results (30–63 KB).

## The X1 flow without a model

Bytes are JSON-RPC message bytes per call: requests out, responses and progress notifications in.

| Variant                   | Scope                                                            | Calls | Bytes out | Bytes in        | Wire total         | Wall (quiet runs) |
| ------------------------- | ---------------------------------------------------------------- | ----- | --------- | --------------- | ------------------ | ----------------- |
| Classic tools             | whole X1 flow: build, plan, export, virtual run, deviation, save | 66    | 16,089    | 151,621–152,767 | 168 K              | 12.6–12.7 s       |
| Code, one call per script | the same flow and calls                                          | 66    | 19,405    | 179,521–179,560 | 199 K (+18 %)      | 14.5–14.7 s       |
| Classic tools             | build to export only (calls 1–37 and the 2 exports)              | 39    | 10,580    | 121,669         | 132 K              | 6.25–6.28 s       |
| **Code, two scripts**     | the same build to export (36 API calls inside the scripts)       | **2** | 7,970     | 3,717           | **11.7 K (−91 %)** | 6.38–6.40 s       |

- **Wrapping single calls in scripts** costs 18 % more bytes (the result's `logs`, `calls`, `committed` fields and the code text) and about 15 % more wall time (a sandbox per call).
- **A flow written as scripts** sends almost nothing back: the results stay in the sandbox, and only the return value crosses. Wall time is unchanged, so the bridge costs nothing measurable, as C0 found.
- **The largest classic result is `design.part.get`** at 43.4 KB. The fixture reads it for its own assertions.

## Findings

Severity as in [hardening.md Q54](../plans/hardening.md#questions-for-the-user).

### M1 (S2, AX): classic tools that scripts refuse are not listed, so Claude Code cannot call them

- **Evidence (x3-code-1):** the agent re-exported the bottom setup over an existing file. `plan.export` over a file needs `confirm: true`, which scripts refuse (CQ4), and the primer says to make that call with the classic tool.
  - `plan_export` is not in the code listing, so Claude Code's tool search did not find it.
  - The call failed in the client: "No such tool available: mcp__dfyom__plan_export".
  - The agent exported under a new name and asked the user to delete the stale file.
- **Effect:** the server answers every classic tool on every session ([Listings](../architecture/llm-api.md#listings-tools-code-all)), but clients call only listed tools. So in code mode no `confirm: true` call can be made from a client like Claude Code: overwrite an export, `project_close { confirm }`, the library removals.
- **Fix:** list the classic tools whose calls a script may refuse for `confirm` (the tools with a `confirm` arg) in the code listing, or name them in a smaller "confirm tools" group, within the 20,000-char budget. Recheck the budget.
- **Done in C7:** a listed `confirm { name, args }` tool ([llm-api.md § Listings](../architecture/llm-api.md#listings-tools-code-all)).

### M2 (S2, cost): `api_search` with `types` is the largest cost in code mode

- **Evidence:** 9–13 searches per X3 run returned 93–131 KB, about half of every byte the model read. A broad query with `detail: "types"` returns the full `.d.ts` for every match, up to 40. In the small edit, two searches (22 KB and 14 KB) cost more than every classic result of that task.
- **Fix:**
  - Cap `types` to a few matches, or to a byte budget with `more: true`.
  - Have the primer say: search with `names` or `summaries`, then ask for `types` by exact `names`.
  - Trim the types themselves, for example by leaving out the reserved args' JSDoc that the primer already explains.
- **Done in C7:** the first two (12,000 chars of `types` per search, with a `note`); the types are not trimmed ([llm-api.md § The generated API](../architecture/llm-api.md#the-generated-api)).

### M3 (S3, AX): parallel tool calls hit `script.busy`

- **Evidence (x3-code-3):** Claude Code sent two `execute_read` calls in one turn, and the second was refused with `script.busy: this session already runs a script`. Classic tools queue on the project instead.
- **Fix:** queue a second script on the session, as calls queue, rather than refusing it. At least allow `execute_read` beside a running `execute_read`.
- **Done in C7:** a FIFO queue per session ([llm-api.md § Scripts](../architecture/llm-api.md#scripts)).

### M4 (S3, AX): scripts fail on guessed result shapes

- **Evidence:** 4 `script.runtime` errors across the 3 code X3 runs (`cannot read property 'section' of undefined`, `'map' of undefined`, `value is not iterable`).
  - Each came from code that guessed a result's shape without reading its `…Result` type.
  - The committed calls before the throw stayed, and the agents recovered on the next turn.
- **App refusals:**
  - In scripts: numbers where quantity strings were expected, a missing `revision`, a profile `on` that is not a stock face, a `limit` over its maximum.
  - Classic: one missing `shape`.
- **Fix:** the primer's example could read a result's fields through its type. Otherwise this is model behaviour, and fixing M2 makes the types cheaper to read.

### M5 (note): in Claude Code, the listing gain does not show

The plan expected most of the gain from the listing, ≈ 120 K → ≤ 20 K chars. Claude Code defers MCP tools and loads schemas on demand in both modes, so the classic listing costs 1.4–5.6 KB of tool search per run, not 120 K chars per turn. A client that loads every listed tool up front, such as Claude Desktop ([Client compatibility](../plans/proposal-code-execution-mcp.md#client-compatibility): "to measure"), would pay the full listing on every turn in classic mode. That client was not measured here.

## Decisions

- **CQ7: keep the classic listing.** The [recommendation](../plans/proposal-code-execution-mcp.md#questions-for-the-user) was to remove it "unless the measurements show a task where it is clearly better". The small edit (−45 % tokens, −40 % cost with classic) and the X2 variant (−19 % tokens) show such tasks. `--tools all` stays as a supported option, its exit flows keep running, and there is no removal slice.
- **Not decided here:** which listing is the default. C4 made it `code`. In Claude Code, `all` is cheaper on small and medium tasks and code is cheaper on the large one. That question goes to the developer as [CQ9](../plans/proposal-code-execution-mcp.md#questions-for-the-user), together with fixes M1–M3 and a re-measure (slice C7).

## Artifacts

Kept in the scratchpad, not in the repo: `/private/tmp/claude-501/-Users-dev-Documents-CNC-dfyom/1cf9ecce-77c1-4b19-a385-94d1a0871c31/scratchpad/c5/`. It is session-local, so copy anything that should be kept.

- **`runs/<task>-<mode>-<n>/`** holds each run (`<mode>` is `all` for classic or `code`):
  - `prompt.txt`, `mcp.json`;
  - `stream.jsonl` (the whole Claude Code stream);
  - `result.json` (usage, the call log with sizes, the tool inputs);
  - `out/`, the agent's exports and project.
- `verify/<run>.json`: the independent checks.
- `x1/`, `x1-r2/`, `x1-r3/`: the X1 wire measurements per call.
- `prompts/`, `run.mjs`, `batch.sh`, `table.mjs`, `verify-x3.js`, `verify-lid.js`, and `dfyom`, the launcher on the worktree build.
