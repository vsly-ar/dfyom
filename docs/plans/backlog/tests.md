# Backlog details: Tests

Status: accepted · The list with title, severity and gate: [hardening.md](../hardening.md#tests) · Rules: [Add a row](../hardening.md#add-a-row), [Finish a row](../hardening.md#finish-a-row)

Cause, cases and recommendation of each open item, sorted by id: tests, health runs and their docs. Do not link here from other docs: a finished item leaves this file.

## Items

### DF855

Found on Linux 2026-12-17 at load ≈ 50 (full check of FR2, twice): `ViewportDock.test.tsx` › "shows a refused zone hatched with a short label; the drop springs back, announced" could not find the `status` element at line 697; passes 3 of 3 alone. A load-dependent test, like DF850. Recommended: find what renders late under load and wait on that state

### DF872

Found on Linux 2026-12-17: under parallel agent runs (load 30–60) the heaviest core tests near the 60 s timeout fail the full check: `unfinished-start.test.ts` (SM-8 and "a rest after its roughing clears all (adaptive: true)", 27 s each alone at load 31), `module-clearance.test.ts` "a cavity cleared before" (38 s), `profile-stay-down.test.ts`, `sandbox.test.ts` memory bomb; all pass alone. Recommended: profile them, shrink their fixtures or split them, so each stays under ~10 s alone

### DF1241

Found with DF1238 (2026-12-23): the dock tabs test (RL2, `run-operations.e2e.ts`) fails when run with `DFYOM_SHOTS`, on main too: the tab "Spindle, on" is not found. Likely cause, not checked: the captures leave the window at 1280 px, where the dock folds its second pane. Without `DFYOM_SHOTS` it passes.

### DF1448

T1 shares modules between files, so a `vi.mock` is ignored when another file loaded the module first. `optimize-job.test.ts` stopped the commit hook this way three times on 2026-12-26 before it was moved to T3. Recommended: a lint rule for `vi.mock` in core tests that are not tagged heavy.

Doc: [testing.md](../../conventions/testing.md#when-each-tier-runs)

### DF1498

DF1484: the ownership rule has unit tests for another plan and a restart; a reconnect and a gCode file opened in between have none.

### DF1523

The pre-commit hook leaves out tests tagged `heavy` without naming those that cover the changed files, so a29da7666 went in with 4 failing tests in `recreate-body.test.ts` (fixed in 600da47c3). Name them in the hook's output, with the command that runs them.

### DF1617

run-slow-frames (DF690) can fail when other work runs. Time a fixed piece of work first and scale the slowdown, or skip the judgement on a busy computer. Its 5 s limit can probably drop to about 3 s after a look at the numbers of CI.

### DF1686

It takes about 20 s alone and hit its 60 s limit once with 311 files in parallel. Goal: a smaller case or a split, not a longer limit.

### 1.3

[llm-api.md](../../architecture/llm-api.md) amendment for A1–A6 and snap/measure queries; [testing.md](../../conventions/testing.md) real-machine row (manual checklist, opt-in)

2026-11-25: llm-api.md amendments accepted (Q123, TG #331); testing.md real-machine row and § Real machine (CI coverage, manual checklist, dated note) drafted 2026-11-25, awaiting review

### X3

Health runs (10× check, 5× e2e under load); docs → `implemented`; plan closed

health done 2026-11-27 (main 0.4.180, 78acde6f): `npm run check` 10/10 (5342 tests, load 17–22, under the ≥ 25 target), hidden e2e 5/5 (93 passed, 6 skipped, 12.5 min each); docs → `implemented` and plan close wait for X1 and the intake

all · interim 2026-11-23 (main 0.3.63): `npm run check` 5/5 (3461 tests, load 12–21), hidden e2e 3/3 (35 tests); the full criterion (10× at load ≥ 25, 5× e2e) runs at close · health run 2026-11-23 (main 0.3.95): check 9/10 (3524 tests, load 21–61; the one failure: `store.test.ts` removed its temp dir while a settings write was still landing, ENOTEMPTY, fixed by awaiting `flush()` and a retrying cleanup), hidden e2e 5/5 (38 tests); repeated at close after the DF50–DF58 merges · interim 2026-11-24 (main 0.4.4): check 3/3 (3745 tests), hidden e2e 2/2 (43 tests), no flakes

### DF1657

`design/split/joints.test.ts`, "Detach", takes about 11 s of its 15 s limit, so it fails when the computer is busy and stops commits. Make the test smaller or faster; raise the limit only if neither works.

### DF1666

On a desktop with systemd, Electron moves each window it starts into a scope of its own (`app-electron-*.scope`), so the windows of the e2e tests escape the limits set on the job that started them (memory, CPU weight, freezing). Seen 2026-12-28. Find a way to keep them in the job's scope, or let the test fixture move them back.
