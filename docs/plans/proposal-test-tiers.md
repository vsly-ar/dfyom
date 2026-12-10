# Proposal: test tiers, faster checks, conditional skips

Status: implemented (2026-12-10: TT0–TT8 done; the CI e2e job red on Linux is left to hardening DF437) · accepted (2026-12-09: the user accepted TQ1–TQ5 on the recommendations and asked for the implementation; the living plan of the test-tier work, this table owns the slices' status) · was draft (2026-12-09) · Convention: [testing.md](../conventions/testing.md) · Principle: [principles.md §2](../principles.md#2-testability)

Three goals: faster local testing; skipping blocks of tests where running them makes no sense; tiers with rules for when each runs. Tier 1 is the fastest, always runs and holds the low-level (core) tests.

## Measurements (2026-12-09)

These were measured on an idle 10-core Mac (load average ≈ 5) at `41086d85`. The full Vitest run used `--reporter=json`.

| Step                             | Wall        | CPU     | Notes                                                    |
| -------------------------------- | ----------- | ------- | -------------------------------------------------------- |
| `typecheck`                      | 6.5 s       | 30 s    | tsgo; already fast                                       |
| `lint`                           | 114 s       | 199 s   | typed ESLint, no cache                                   |
| `format:check`                   | 40 s        | 61 s    | no cache; 11 s with `--cache`, warm                      |
| `test`                           | **387 s**   | 3 073 s | 806 files, 8 478 tests, 0 skipped                        |
| `check` (the four in a row)      | **≈ 9 min** |         |                                                          |
| `vitest run` of one small folder | 1.2 s       |         | the global setup (5 bundles) costs little: no fix needed |
| `e2e` (139 files, `workers: 1`)  | ≥ 12.5 min  |         | last recorded with 93 tests (hardening); not re-measured |

How the unit time is spread:

- **The long tail decides the wall time.** 579 files under 1 s take 99 CPU-s together. The 40 files of 15 s or more take 1 714 CPU-s, 63 % of the total. 100 tests of 5 s or more take 1 059 CPU-s. 6 710 tests under 0.1 s take 65 CPU-s.
- **The slowest files:** `exit-criteria.code-mode.test.ts` 177 s (one test alone takes 97 s: split parts 4a), `run/commands.test.ts` 148 s, `plan/stock-consistency.test.ts` 136 s, `plan/passes/slope.test.ts` 101 s, `post/links-seeded-b.test.ts` 83 s, `plan/as-cut-placement.test.ts` 75 s. Other single tests over 20 s: `cut-difference-edges` 47 s, `slope` 30 s, `stock-consistency` 25 s.
- **Floor:** 2 909 CPU-s of test time over 10 cores is ≈ 290 s, but the run takes 387 s. The ≈ 95 s gap is the tail: a single 177 s file cannot spread over workers.
- **Tier 1 candidates:** files in `src/core`, `src/shared`, `scripts` and `spikes` under 3 s. That is 434 files and 4 871 tests (57 % of all tests), using 160 CPU-s, an estimated **20–30 s wall** with import overhead. The 59 heavy low-level files take 1 284 CPU-s.
- **By area (CPU-s):** renderer 898 (UI 890, of which 843 s in 71 files of 3 s or more), core/plan 644, main 367 (18 heavy files take 348 s of it), core/toolpath 247, core/run 242, core/post 183. Everything else is under 65.

## What is already good (keep)

- The [load-stable rules](../conventions/testing.md#load-stable-tests): state waits, fake timers, cheap oracles, no wall-clock budgets in `check`.
- Two projects (`node` and `ui`); perf budgets kept outside `check`, one file at a time; hidden e2e.
- Golden files; per-run seed selection (`LINK_SEED=n`); `RunMode*.test.tsx` already split by topic (DF434).
- Vitest 5.1 already provides what this plan needs, so no new dependency:
  - test tags with per-tag options (`timeout`, `retry`, `skip`);
  - file tags written as a `// @module-tag x` comment;
  - `--tagsFilter` with `&&`, `||` and `!`;
  - `--changed` / `--sinceLastRun` with `experimental.recordDependencies`;
  - `--shard` and `--merge-reports`.

## Gaps

1. **One gate.** Between "one file" and `check` (≈ 9 min) there is nothing. Agents and the user run the whole thing or guess.
2. **Steps run in a row and nothing is cached.** Lint and format could run beside the tests; Prettier and ESLint run without their caches.
3. **The long tail.** A handful of big files set the wall time.
4. **"Heavy" has no machine-readable label.** It is spread over ≈ 70 files' per-test `{ timeout: 60_000 }`, so heavy tests cannot be selected or left out.
5. **Skips are ad hoc.** There are 7 sites, with no rule that a skip must give a reason and no guard against a test silently skipped in CI.
6. **e2e is all-or-nothing on one worker.** "Run after changes to main, preload, …" is a rule in prose that nothing applies.
7. **The pre-commit hook runs no tests.** It only bumps the version.

## Tiers

| Tier                     | Contents                                                                                                                                       | Command (planned)                                          | Target (idle / load ≈ 30) | When it runs (rule)                                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **T1 Core**              | `src/core`, `src/shared`, `scripts`, `spikes`, without `heavy`                                                                                 | `npm run test:t1` (`--project core --tagsFilter '!heavy'`) | ≤ 30 s / ≤ 90 s           | **Always:** the pre-commit hook whenever staged files touch code; an agent's inner loop after each edit; CI's first job, for a fast signal                                     |
| **T2 App**               | T1, plus the rest of the non-heavy tests: `src/main`, renderer logic, short UI component tests                                                 | `npm run test:t2` (`--tagsFilter '!heavy'`)                | ≤ 90 s / ≤ 4 min          | Before a commit that touches `src/main`, `src/preload` or `src/renderer`; before an agent hands back a slice                                                                   |
| **T3 Heavy**             | `heavy`: seeded corpora, oracle sweeps, long virtual-machine streams, spawned CLI and exit-criteria flows, multi-step UI flows, worker threads | `npm test`, inside `npm run check` (T1 + T2 + T3)          | ≤ 5 min / ≤ 15 min        | Before merging or pushing to `main` (today's rule, unchanged); CI                                                                                                              |
| **T4 e2e**               | Playwright for Electron                                                                                                                        | `npm run e2e`; `npm run e2e -- --grep @area` per area      | 45 min (1 worker, TT6)    | Changes to main, preload, the renderer entry, workers or the build (today's prose rule, now applied by `test-plan`); every milestone install; CI (skipped for docs-only diffs) |
| **T5 Budgets, hardware** | `npm run perf`, the real-machine checklist, review captures                                                                                    | as today                                                   |                           | Milestone close; perf after changes to geometry, stock or toolpath hot paths; the real machine for releases touching the sender (manual, never agents)                         |

**Membership rules**

- **T1 by location.** A new Vitest project `core` (node environment) includes `src/core`, `src/shared`, `scripts` and `spikes`. The `node` project becomes `app` (`src/main` and renderer `*.test.ts`); `ui` stays as it is. Core's headless rule (ESLint layer boundaries) already keeps T1 free of Electron and processes.
- **`heavy` by property, not by area.** A test or file is heavy when:
  - it takes over 3 s idle; or
  - it spawns a process or a `worker_threads` worker, or uses the global-setup bundles (`inject(...)`); or
  - it runs a seeded corpus or property loop.

  Mark a file with `// @module-tag heavy` and a test or `describe` with `{ tags: ['heavy'] }`. The tag's definition in `vitest.config.mts` carries `timeout: 60_000`, which replaces the scattered per-test 60 s timeouts. The comment saying why and how long the test takes stays. Flows that need longer (the spawned CLI) keep their own.

- **Tier audit, never a gate.** `npm run test:tiers` reads a JSON report and lists untagged files over 3 s and `heavy` files under 0.5 s. Timings depend on load, so it informs only. It runs at milestone close and in the regular audits.

## Speed work

- **S1 Parallel `check`.** `scripts/check.mjs` starts typecheck, lint and format beside the tests. It buffers each step's output, prints the failing steps' output and exits non-zero if any step fails. Estimate: ≈ 9 min → ≈ 6.5 min (lint's 199 CPU-s compete with the tests for cores).
- **S2 Caches.**
  - Prettier `--cache`: 40 s → 11 s warm.
  - ESLint `--cache --cache-strategy content`, stored in `node_modules/.cache/eslint`, locally only. ESLint's cache is keyed on a file's own content, so a typed rule can go stale when another file's types change. CI keeps an uncached lint as the backstop.
- **S3 Split the long tail.** Same rule as DF434: a long file split by topic spreads over the workers.
  - `exit-criteria.code-mode.test.ts` → one file per flow.
  - `run/commands.test.ts`, `stock-consistency.test.ts`, `slope.test.ts` and `as-cut-placement.test.ts` → split by topic.

  Target: no file over 60 s idle. Estimate: 387 s → ≈ 300 s for the full run.

- **S4 Profile the top heavy tests** (`--cpu-prof`). Candidates: the 97 s split-parts flow, the 47 s `cut-difference-edges`, `slope`, `stock-consistency`. Look for setup recomputed per test that could be built once in `beforeAll`, and for oracles that are not cheap (the existing "make oracles cheap" rule).
- **S5 Pool and isolation for `core`**, gated on measurement. Try `pool: 'threads'` and `isolate: false` for T1 only. Module state such as the flags set in `flags.setup.ts` makes `isolate: false` risky, so adopt it only if T1 passes 10 times with `--sequence.shuffle` and the gain is ≥ 20 %.
- **S6 Affected-only runs.** `npm run test:changed` = `vitest run --changed` with `experimental.recordDependencies` (each file's recorded imports, dynamic ones included). It is for the inner loop and never a gate.
- **S7 e2e.**
  - Try `workers: 2–3`: each launch already has its own data dir and hidden windows. Adopt if 10 hidden runs under load pass.
  - Add area tags in test titles (`@design`, `@plan`, `@run`, `@library`, `@agent`, `@import`) so `test-plan` can pick a subset.
- **S8 CI.**
  - T1 as a fast first job.
  - The unit tests sharded over 2–3 jobs (`--shard`, with reports joined by `--merge-reports`).
  - Lint, typecheck and format as their own job.
  - Ubuntu runners have 4 vCPUs, so today's single `check` job is the slowest signal.

## Conditional skips

There are two kinds of skip, kept apart.

**A. Capability: the test cannot run here.** Examples: the platform (`storage.test.ts` on macOS or Windows only), no Electron binary or built app, missing worker bundles, a dev-only build (the help gallery), no serial port or real machine, no review dir, no Rust toolchain (the WASM reproducibility check).

- One helper module of named capabilities, used as `describe.skipIf(!can.x)` or as `ctx.skip(reason)` when the capability is only found at run time. Each capability has a fixed reason string, so a report says why.
- Playwright: `test.skip(condition, reason)`, as `help.e2e.ts` does today.
- **CI skip guard.** A check over the JSON report fails CI when a test is skipped for a reason that is not on the CI allowlist. "macOS/Windows only" on Linux is allowed; "worker bundle missing" is not. Coverage cannot drop silently.

**B. Relevance: the test is not worth running for this change.** This is decided by tier selection and never by `skipIf` inside a test, so a test never hides itself.

- `scripts/test-plan.mjs` maps the changed paths (the working tree against `main`, or staged files) to the tiers and e2e tags to run, and prints the commands, or runs them with `--run`.

| Changed paths                                       | Runs                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------ |
| `docs/**` only                                      | `format:check` and the docs lint test                                          |
| `src/core/**`, `src/shared/**`                      | T1 → T3; T4 in full (core changes reach the app)                               |
| `src/main/**`, `src/preload/**`, workers, the build | T1 → T3 and T4                                                                 |
| `src/renderer/**`                                   | T1 (cheap), T2 → T3 and T4 for the touched areas' tags; a full T4 before merge |
| `e2e/**` only                                       | the touched e2e files                                                          |
| `scripts/**`, `vendor/**`                           | T1, plus a full T4 if the build or packaging scripts changed                   |

- No smaller corpora as a speed-up: seeded corpora stay full in T3. Correctness outranks minutes, and `LINK_SEED=n` stays for debugging.
- **No skips for flaky tests.** A flaky test is fixed by the load-stable rules. `it.todo` is allowed only with a plan row id.

## Slices

| Slice | What                                                                                                                                                                                                                           | Verification                                                                                                          | Status                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| TT0   | Docs: a Tiers section in testing.md that links here; this proposal accepted                                                                                                                                                    | docs lint                                                                                                             | done (2026-12-09)                      |
| TT1   | Tag infrastructure: projects `core` / `app` / `ui`; the `heavy` tag definition (with its timeout); heavy files and tests tagged from the measured list; `test:t1` and `test:t2`; per-test 60 s timeouts the tag covers removed | `npm test` still runs 8 478 tests; T1 has ≈ 4.9 k tests in ≤ 30 s idle; `--listTags`                                  | done (2026-12-09, [notes](#tt1-notes)) |
| TT2   | Parallel `check` and caches (S1, S2)                                                                                                                                                                                           | one planted failure per step (type, lint, format, test) is still caught and reported; idle wall time before and after | done (2026-12-09, [notes](#tt2-notes)) |
| TT3   | The long tail split (S3) and the top tests profiled (S4)                                                                                                                                                                       | same test count; no file over 60 s idle; full run ≤ 300 s idle                                                        | done (2026-12-09, [notes](#tt3-notes)) |
| TT4   | Capability helper, skip reasons, CI skip guard (A)                                                                                                                                                                             | a planted unlisted skip fails the guard                                                                               | done (2026-12-09)                      |
| TT5   | `test-plan.mjs`, `test:changed` (S6), the pre-commit T1 hook                                                                                                                                                                   | the map tested on sample diffs; the hook skips docs-only commits                                                      | done (2026-12-09, [notes](#tt5-notes)) |
| TT6   | e2e area tags; workers experiment (S7); `test-plan` picks e2e tags                                                                                                                                                             | 10 hidden runs under load with 2 workers, or the experiment dropped with numbers                                      | done (2026-12-09, [notes](#tt6-notes)) |
| TT7   | CI: T1 first, shards, a separate lint job (S8)                                                                                                                                                                                 | CI green; time to the first signal and total time recorded                                                            | done (2026-12-09, [notes](#tt7-notes)) |
| TT8   | Pool and isolation for `core` (S5), measurement-gated                                                                                                                                                                          | T1 passes 10× shuffled; ≥ 20 % faster, or dropped with numbers                                                        | done (2026-12-10, [notes](#tt8-notes)) |

Order: TT1 → TT2 → TT3 give most of the gain. TT4 and TT5 follow and are independent of each other. TT6–TT8 last.

**Expected result:**

- A T1 inner loop of ≈ 30 s instead of 9 min.
- T2 at about 1.5 min.
- `check` from ≈ 9 min to ≈ 5 min idle (S1–S3).
- CI's first signal in about 2 min.

## Implementation notes

### TT1 notes

186 files tagged `heavy` (148 over 3 s, 8 spawning, 30 fast files most of whose tests had a 60 s budget) plus tagged tests in 14 files; full run 8 482 tests (8 478 + 4 for `test:tiers`), 2 skipped (no `out/main` build); T1 4 681 tests in 83–88 s (≈ 320 CPU-s) at load ≈ 80–190 and T2 6 634 tests in 141 s at load ≈ 160–170 (`check` passed, 8 480 + 2 skipped, at load ≈ 85–185), so the idle ≤ 30 s is not yet measured; T1 and T2 leave the `heavy` files out instead of importing them, −19 % CPU.

### TT2 notes

`scripts/check.mjs`, `scripts/eslint.mjs`; before: ≈ 9 min serial at load ≈ 5; after, on a shared machine: cold 14 min 9 s at load 12 → 62 (typecheck 18 s, format 1 min 52 s, lint 7 min 8 s beside the tests), warm 10 min 30 s at load 88–150 with typecheck, lint and format all done by 27 s (lint 5 s warm); CI-mode uncached lint 7 min 11 s; the tests are now the whole wall time; all four planted failures caught, exit 1.

### TT3 notes

**Files split** (old → new; shared setup in a `*.fixture.ts` beside them; every test, name and assertion kept, checked by comparing the JSON reports' full names per old file: 7, 91, 18, 9, 11 and 3 tests before and after):

- `src/main/cli/exit-criteria.code-mode.test.ts` → one file per flow: `.test.ts` (v0.1), `.v02`, `.v03`, `.v04`, `.alignment`, `.split`, `.llm-first` (`codeModeFlowSuite` in `exit-criteria.mcp.fixture.ts`).
- `src/core/run/commands.test.ts` → `commands.test.ts` (46), `.recovery` (RO4, RO5: 9), `.serial` (serial target, settings write: 14), `.faults` (M8: 22); harness `commands.fixture.ts`.
- `src/core/plan/stock-consistency.test.ts` → `stock-consistency.test.ts` (the corpus and the enclosure programs), `.adaptive-c4`, `.adaptive-df246` (DF246, DF249), `.adaptive-df250`; `stock-consistency.fixture.ts`.
- `src/core/plan/passes/slope.test.ts` → `slope.test.ts`, `.overlap` (the two truth-chain tests), `.facing`; `slope.fixture.ts`.
- `src/core/plan/as-cut-placement.test.ts` → `as-cut-placement.test.ts` (Clones), `.context`; `as-cut-placement.fixture.ts`.

**Profiling (S4).** Vitest 5.1: `--execArgv=--cpu-prof` and `NODE_OPTIONS` with the default `forks` pool write no profile for the test worker (it is killed, not exited); `NODE_OPTIONS="--cpu-prof --cpu-prof-dir=…" npx vitest run <file> -t '<name>' --pool threads` writes one per thread, the spawned CLI and its worker threads included.

- `cut-difference-edges` (edge chamfer, 47 s): 91 % in the test-only stock oracle, `Heightmap.probe` 50 % and `stamp` 35 % (per cell a `Math.hypot` and the surface closure). Fix in `toolpath/testing/oracles.ts`: a cell the tip cannot change (at or below the tip for `stamp`; unable to beat the deepest probe so far for `probe`, the surface being ≥ 0 above the tip) is skipped before its distance and surface, `probe` works row by row as `stamp`, and both scan only the disc's row span. Same results by construction (monotone float addition; the skipped cells could not change the map or the maximum); profiled 81 → 20 CPU-s. Every heightmap test gains.
- `slope` (20–30 s each): 77–82 % in the test's own height field (`Field.sweep`); the same skip, a rapid's cell under the tip first (so the bound holds from the start), the row span: the overlap test 31 → 15 CPU-s, the file 93 → 44 CPU-s at load ≈ 40.
- `stock-consistency` (14–25 s): 62 % self in product code, `toolpath/simulate.ts` `piece` (`CutGrid` at 0.05 mm under the test's `airOf` and `rapidsInMaterial`, `simulateHeightmap`, the kernel); `check` runs twice per adaptive scenario, by design. No safe test-side fix: sharing `rapidsInMaterial`'s grid with `airOf` would change the printed air numbers (its slim rapid probes cut).
- Split parts 4a (97 s, one test): latency, not CPU. The CLI's main thread is 76 % idle (busy ≈ 25 s: `exportPlan` 14 s, the material check's `StockHeights.stamp` 9 s, `cachedSetupLinks` 4 s), the toolpath worker 88 % idle; one machine host thread per `run.connection.open` (30 pieces) and the virtual runs at `max` set the time.

**Before and after** (the old file's time vs its family's; per-file times, Vitest JSON):

| Old file                    | Before, idle (load ≈ 5) | After, full run at load 31–53 (largest file)             |
| --------------------------- | ----------------------- | -------------------------------------------------------- |
| `exit-criteria.code-mode`   | 177 s                   | 7 files, split 176 s, llm-first 77 s, the others 15–49 s |
| `run/commands`              | 148 s                   | 4 files, 24–65 s                                         |
| `stock-consistency`         | 136 s                   | 4 files, 35–99 s (adaptive-df246 98 s, about 47 s idle)  |
| `passes/slope`              | 101 s                   | 3 files, 12–44 s                                         |
| `as-cut-placement`          | 75 s                    | 2 files, 15–19 s                                         |
| `cut-difference-edges` (S4) | 62 s                    | 15 s                                                     |

Full run (`vitest run`, 824 files, 8 499 tests): 697 s wall, 2 941 CPU-s user, at load 31–53 (a shared machine; the idle ≤ 300 s target is not measured), against 387 s and ≈ 3 073 CPU-s idle before with 806 files. The slowest files are now the split flow, `cli.test.ts` (152 s), UI files and the seeded link corpora.

**Left over and follow-ups:**

- The split parts flow is one test (≈ 80–97 s idle) and stays over 60 s: splitting it means splitting the test (new names) or making the product faster. Product hot spots seen: the virtual run's latency per setup at `max` and a machine host per connection; `post/plan-export.ts` `exportPlan` with the material check (`toolpath/stock-heights.ts` `stamp`, 9 of 25 busy CPU-s of the CLI) and `cachedSetupLinks`.
- `toolpath/simulate.ts` `piece` (the cut grid), ≈ 62 % of `stock-consistency`'s time.
- `stock-consistency.adaptive-df246` (≈ 47 s idle) is the largest in-process file of the family; a further split would put DF246 and DF249 apart.

### TT5 notes

`scripts/test-plan.mjs` (map in [testing.md](../conventions/testing.md#when-each-tier-runs)), 22 unit tests; beyond the table: `vendor/**` runs like core (the WASM ships in the app), a test file under `src` runs its tiers without T4, a version-only `package.json`/lockfile change asks for nothing, unknown paths run everything; `.gitignore` now ignores a symlinked `node_modules`. The hook runs T1 **before** the bump (a failing T1 must not leave a bumped, staged `package.json`); on a loaded machine (load ≈ 25–45): docs-only commit 0.17 s (skipped with its reason), code commit 57 s (4 720 T1 tests), a planted failure aborts with `package.json` untouched, `--no-verify` skips both. A clean `git merge` runs no hook (no `pre-merge-commit` added: `check` gates merges). `recordDependencies` on in the config: `test:t1` 45–50 s off against 48 s on (noise); a full `check` (8 min 21 s at load 15 → 54) wrote records for all 810 files (1.3 MB); `--changed` after a scripts-only edit ran 1 file in 0.8 s, after a one-line edit of `core/feeds-speeds/levels.ts` 442 of 810 files (9 min 43 s at load ≈ 45, its one failure `run-guard.test.tsx`'s DF428 settle-time test, which passes alone; it failed a second `check` at load ≈ 55 too: a 400 ms wall-clock window, open for the [load-stable rules](../conventions/testing.md#load-stable-tests)).

### TT6 notes

- **Area tags** ([testing.md § Area tags](../conventions/testing.md#area-tags)): seven, kept in `e2e/areas.json`: `@design` 91 tests, `@plan` 96, `@run` 87, `@library` 38, `@import` 13, `@agent` 1, `@shell` 24 (234 tests, most carry more than one). They sit at the end of the test title, not in the `tag` option: moving every title into an options object made Prettier reindent ≈ 22 000 lines. `scripts/e2e-areas.test.mjs` (heavy) lists the suite and fails on a test without a known tag.
- **`test-plan` picks areas:** for renderer files it follows the import graph upwards (relative imports, re-exports, dynamic imports, named imports through the `modes/run` and `modes/plan` barrels) and stops at the mounts (`main.tsx`, `App.tsx`, `shell/AppShell.tsx`, `shell/ShellViewport.tsx`, `modes/ModePanels.tsx`, the gallery). If every file it reaches lies in a known area folder, step 4 is `npm run -s e2e -- --grep @a|@b`; a shared file (ui, viewport, store, the shell frame, a mount) or one that reaches every area stays a full run. 59 of 99 Design files map to `@design` alone, 94 of 109 Plan files to `@plan` alone; Run files mostly also reach `@design @library @shell`, because the machine toolbar is in every window. Before merging, a full T4 still runs.
- **Workers (S7):** shared resources checked first: none (own data dir per launch, so own lock, logs and MCP discovery record; ephemeral MCP port; in-process machines; no clipboard). Full suite on a 10-core Mac with other agents running:

  | Run                          | Workers | Ten `yes` hogs | Wall     | Result                                     | Load    |
  | ---------------------------- | ------- | -------------- | -------- | ------------------------------------------ | ------- |
  | baseline                     | 1       | no             | 45.4 min | pass (227, 7 skipped)                      | 16 → 21 |
  | 2 workers                    | 2       | no             | 22.5 min | 1 fail: `clones-ux` Add-row menu focus     | 17 → 11 |
  | loaded 1                     | 2       | yes            | 27.2 min | 2 fails: `clones-mirror` (same), SM6       | 8 → 59  |
  | loaded 2                     | 2       | yes            | 26.0 min | 1 fail: `multi-select` undo                | 59 → 54 |
  | loaded 3                     | 2       | yes            | 26.7 min | pass                                       | 54 → 64 |
  | loaded 4                     | 2       | yes            | 26.5 min | 1 fail: `multi-select` undo                | 64 → 50 |
  | loaded 5 (after fixes)       | 2       | yes            | 27.2 min | pass                                       | 33 → 59 |
  | loaded 6                     | 2       | yes            | 28.3 min | 1 fail: RO2 list behind the wait dialog    | 59 → 55 |
  | loaded 7 (RO2 fixed mid-run) | 2       | yes            | 26.8 min | 1 fail: RO6 Stop came after the pocket end | 55 → 58 |

  2 of 7 loaded runs passed, so `workers: 1` stays (the experiment's rule was all of 10). An eighth loaded run was stopped to restart with the fixes; ≈ 3 h of loaded runs in all. No failure was a collision; each was a load race, and `multi-select` also failed 3 of 4 times on one worker under load, so it was older than this experiment. Fixed: the Add-row menu tests wait for the menu to close and focus to return; SM6's `runToEnd` ignores the previous job's state; `multi-select` applies explicitly before undoing (auto-apply had become its own undo step on top of the mark); RO2 polls the list while it continues the wait dialogs. Open: RO6 (below). Test time by area in the baseline: Run 33.0 min, Plan 14.1, Design 12.5, Library 7.3, Import 3.1, Shell 1.3.

- **CI:** the e2e job hit its 20 min timeout, so it was sharded after TT6 (`--shard=i/4` in a matrix, one worker each, 30 min timeout, a report artifact per shard, [CI e2e job](../conventions/testing.md#ci-e2e-job)) rather than raising workers on one runner.

### TT7 notes

Jobs `t1`, `static` (`node scripts/check.mjs --skip test`, the new `--skip`), `unit` (4 shards, each `npm run build` + `npm test -- --shard=i/4` with a blob report), `merge` (`scripts/ci-blobs.mjs` checks every shard's report arrived, then `vitest run --merge-reports`) and `e2e` unchanged; table in [testing.md](../conventions/testing.md#ci). **Four shards, not 2–3:** the last single `check` job (run 48419996067, 2026-12-09) took 29 min for the tests beside lint (7 min) and format (2.5 min) on 4 vCPUs, ≈ 6 500 CPU-s, ≈ 2.2× the Mac's 3 073; that is ≈ 9.5 min a shard for three and ≈ 7 min for four, and the floor is the longest file (`exit-criteria.code-mode` 177 s on the Mac, ≈ 6.5 min there) until TT3 splits it, so a fifth shard buys little while each costs only ≈ 30 s of setup (checkout, `npm ci` 13 s, build 4 s). Vitest shards by path hash, not by time, so the longest shard runs above the mean. **Skip guard:** the shards' CLI `--reporter` drops the configured guard; `merge` replays all blob reports through the configured reporters, skip notes included, so each test is judged once; files of other shards are never collected in a shard, so they cannot count as skips. Simulated locally (`CI=1`): `src/shared` in 2 shards with a planted `it.skip` → shards exit 0, merge exit 1 with the guard message; a planted `ctx.skip('worker bundle missing')` beside an allowed `SKIP.macOrWindows` → only the first reported; a planted failure → its shard and the merge exit 1; `scripts` + `src/shared` in 3 shards → 7 + 7 + 6 files, merged 20 files, 124 tests, exit 0; a deleted blob → `ci-blobs` exit 1. `actionlint` 1.7.12 clean. Not cached: Vitest's results cache (it only orders files within a shard). The real CI times (first signal, total, per shard) are measured after the push.

### TT8 notes

Measured on the 10-core Mac at load ≈ 33–68 (other agents running), T1 (`--project core --tagsFilter '!heavy'`, heavy files left out), the four variants alternated three times so the load fell on each alike:

| Variant                     | Runs (s)   | vs. today |
| --------------------------- | ---------- | --------- |
| `forks`, isolated (today)   | 44, 43, 44 |           |
| `threads`, isolated         | 41, 41, 41 | −7 %      |
| `threads`, `isolate: false` | 20, 19, 20 | −55 %     |
| `forks`, `isolate: false`   | 18, 18, 18 | −59 %     |

**Adopted:** `forks` with `isolate: false` for the `core` project when `DFYOM_TEST_SKIP_HEAVY=1` (T1, and T2's core part); a full run keeps isolation, its heavy core files untested without it. **Gate:** the first 10 shuffled runs failed 9 times, all in `src/core/design/enclosure-tabs.test.ts`; it failed shuffled with isolation too, so the cause was the file's own order: its `count` cases ran after the `positions` cases kept the earlier positions. Each case now sets the tabs whole (`positions: null`). Then 10 of 10 shuffled runs passed (seeds 189388, 174857, 39450, 79701, 134540, 135528, 45992, 42514, 93937, 102023; 19–21 s at load ≈ 33–37), and 2 shuffled isolated runs as a control. Afterwards `npm run test:t1` 21 s wall, T2 48 s.

### Found on the way

- **CI e2e red on Linux** (2026-12-10, done, hardening DF437; DF438–DF448 fixed, the Run flows act on status pushes): the first sharded run (48478250765) finished one shard (56 of 57 passed, 17.6 min); the other three ran into 30 min with 23 failures between them, mostly Run flows. The single job had hidden them since 2026-11-22 by timing out first. Unit CI on the same run: `t1` 3 min, `static` 5 min, `unit` 5–9 min, `merge` < 1 min.
- **RO6 Stop timing** (`run-cut-marks.e2e.ts`, 2026-12-10, fixed with DF437): under load the pocket's last 8 % ran out between the poll seeing 92 % and the Stop click, so Walls ended Done and the Stop hit the chamfer. The poll now reads the percentage under a Feed hold (from 85 %, resuming below 92 %).
- **Agent worktrees share Playwright's output folder** (`node_modules/.cache/playwright` through the linked `node_modules`), cleared at every run start: parallel worktree runs delete each other's traces. Use `--output` ([testing.md § Workers](../conventions/testing.md#workers)).
- `run-guard.test.tsx` DF428 (2026-12-09) failed under load (≈ 45–300): the 400 ms settle window (`SETTLE_MS`) is wall time, and a loaded machine took longer than that between the jog cancel and the click. Now only `Date` is faked across the step and moved past the window on purpose; timers stay real.
- `region-golden.test.ts` `region-pocket-adaptive-neck-splits` (2026-12-09) failed on every Linux CI run and passed on macOS: not load (it passed under 10 × `yes`, and no toolpath code reads a clock) but the CPU. V8's `Math.sin`/`cos`/`atan2`/`exp`/`log`/`pow` differ in the last bit between arm64 and x64 (an x64 Node 22 under Rosetta gave CI's exact output). A stay-down link's A\* broke ties between equally long grid ways by float rounding of the link's ends. Now its costs are whole units (DF436). The golden test is reproducible on a Mac by bundling it with esbuild and running it with an x64 Node under Rosetta, since Vitest's native bindings are arm64 only.

## Questions (answered 2026-12-09: all on the recommendations)

- **TQ1** Should the pre-commit hook run T1 (≈ 30 s, more under load) when staged files touch code? **Recommended: yes**, skipped for docs-only commits. The bypass is `--no-verify`.
- **TQ2** Use the ESLint cache locally, accepting rare stale typed findings that CI catches? **Recommended: yes**, local only.
- **TQ3** Should UI component tests of 3 s or more (71 files, 843 s) count as `heavy` and so move to T3? **Recommended: yes**, so that T2 stays around 1.5 min.
- **TQ4** Run e2e with more than one worker? **Recommended: try 2** under load and adopt only if stable (TT6).
- **TQ5** Where does this plan sit beside [hardening.md](hardening.md)? **Recommended:** its own proposal, run beside hardening like PW0–PW4, with a "Next up" pointer in hardening once accepted.
