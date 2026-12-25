# Proposal: a responsive Plan mode with many toolpaths

Status: accepted by delegation (2026-12-23, KEQ1–KEQ5 taken as recommended; the user can still change them; built: KE1–KE3, KE5, KE4 in part; KE6 measured 2026-12-25: missed, see [DF1219](hardening.md#intake-user-feedback-goes-here)) · Tracked as hardening [DF1219](hardening.md#intake-user-feedback-goes-here), slices DF1257–DF1263 (done ones in the [log](hardening-log.md#intake-rows)) · Before it: DF1212 ([log](hardening-log.md#intake-rows), [kept per plan record](../architecture/commands.md#kept-per-plan-record)) · Builds on: [workers.md](../architecture/workers.md), [commands.md § Queries](../architecture/commands.md#queries), [overview.md](../architecture/overview.md) · Terms: [glossary.md](../glossary.md)

DF1219: with many toolpaths an edit in Plan mode keeps the main process busy for about 0.8 s, in pieces of up to 0.25 s. The row suggests moving the plan queries to a worker.

**In short.** Most of that time recomputes answers the edit cannot change. Keep those answers by their **content**; three such caches cut the measured query time per edit by 51–68 %. A second, longer freeze turned up: the checks of new toolpaths block main for 1.7–3.6 s after every Generate. They go to the existing toolpath lane as a pure task. A worker with a copy of the project stays the last resort: it moves the waste instead of removing it, and has the most to keep in step.

## Measured

The setup, 2026-12-23: a throwaway script on Node 26 with the app's host, worker pool and 2D library. Synthetic plan: one setup, pockets, drilling, a profile with tabs, four toe clamps. Two other agents were running tests. Load average was 4–5 unless stated. Times are ms on the main thread, medians of 10 edits.

### One feed-rate edit

| Part                        | 18 operations, 9 132 moves | 30 operations, 15 186 moves | 56 operations, 19 717 moves |
| --------------------------- | -------------------------- | --------------------------- | --------------------------- |
| The command                 | 18                         | 34                          | 76                          |
| `plan.warning.list`         | 138                        | 317                         | 287                         |
| `plan.operation.list`       | 10                         | 19                          | 47                          |
| All `plan.toolpath.get`     | 11                         | 24                          | 66                          |
| Pending changes, stale list | 2                          | 2                           | 3                           |
| **All queries** (min–max)   | **160** (155–279)          | **362** (359–392)           | **400** (382–442)           |

Where it goes, from CPU profiles:

- **The search for touch-off spots** (`surfaceSpot`, `z-reference.ts`): 112 of 166 ms, 261 of 356 ms and 175 of 391 ms. A feed rate does not enter it.
- **The pending set** is derived again for every read, so once per operation (`pendingNow`): 9, 22 and 60 ms.
- **The command:** at 56 operations about 40 of 74 ms evaluates operations on the immer draft instead of a plain record.

The cause: DF1212 keeps answers by the identity of the plan record. Every edit makes a new record, so everything is computed again.

### With current toolpaths

`plan.warning.list` is one block here. This is the state after Generate, after an undo, or after an edit that makes nothing stale.

| Asked                     | 18 operations | 56 operations |
| ------------------------- | ------------- | ------------- |
| First time after Generate | 1 670–1 770   | 3 550–3 640   |
| Again, nothing changed    | 243–297       | 541–659       |
| After renaming the plan   | 367–417       | 823–838       |
| After undoing a feed edit | 360–371       | 792–828       |

- **First time:** links 763 / 1 519, material check 712 / 1 497, workholding 242 / 506.
- **Again:** 85–88 % is `checkWorkholding`, which nothing keeps.
- Generating **one** operation again costs the full first time: 1.9 s at 18 operations (load 8) and 7.5 s at 56 (load 20–38, so read it only as "not cheaper"). Links and material are kept per setup.

### A prototype of the three missing caches

| Measure                       | 18 operations | 56 operations |
| ----------------------------- | ------------- | ------------- |
| All queries after a feed edit | 160 → 51      | 400 → 197     |
| `plan.warning.list` in it     | 138 → 37      | 287 → 136     |
| Asked again, nothing changed  | ≈ 250 → 22–33 | ≈ 550 → 72–88 |
| After an undo                 | ≈ 365 → 40–43 | ≈ 800 → 170   |
| First time after Generate     | unchanged     | unchanged     |
| The command                   | unchanged     | unchanged     |

The answers of the operation, warning and stale lists were equal with and without the caches (ids normalised) in seven states: current, feed, clamp and stickout edits, and the undo of each.

### A prototype of a worker with a project copy

It answered the three lists only. Load was 6–40, so compare the shape, not the milliseconds.

| Measure                                 | 18 operations | 56 operations |
| --------------------------------------- | ------------- | ------------- |
| Start with library and document         | 0.4–0.6 s     | 0.9–1.0 s     |
| Main thread posting every toolpath      | 8–13          | 35–40         |
| First answer (cold caches)              | 2.1–3.5 s     | 9.6–9.7 s     |
| After an edit: main thread busy         | 13            | 31            |
| After an edit: the answer arrives after | 449           | 830           |
| The same with the three caches inside   | 45            | 473           |

Document patches cost almost nothing to send (347 bytes for a feed edit). The answers are small too: 36–196 kB, 0.5–2.2 ms to clone.

### Not measured

- Electron itself, the window's own work, and the user's project. DF1212's numbers there are the only real ones.
- Plans with several setups, tilted setups or laser passes.
- The share of the 0.8 s that is links and material rather than spots.

## Options

| Option                                   | Main thread per edit                             | Cost and risk                                                                                                                                                                                | Verdict             |
| ---------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **A. Worker with a project copy**        | Command, plus 13–31 ms                           | Must mirror the document, toolpaths, library, part evaluations, undo baseline and open marks. Every plan query turns async, also the agent session's `peek`. Memory twice. Slow first answer | Last resort (KE7)   |
| **B. Answers kept by content**           | 51 / 197 ms of queries, before D                 | Small and headless; agents and the CLI gain too. A key that misses an input gives a wrong answer                                                                                             | **First** (KE1–KE3) |
| **C. Checks of new toolpaths as a task** | Removes the 1.7–3.6 s block after Generate       | Pure function on a lane that exists. Clones the setup's toolpaths                                                                                                                            | **Then** (KE5)      |
| **D. Less work per edit**                | Aims at the command and the remaining evaluation | Commands evaluate plain records; one evaluation per operation and record                                                                                                                     | **With B** (KE4)    |

Joining the window's queries into one call gains little: they already share what is kept per record, and cloning the answers takes about 2 ms.

## Design

### Kept by content (B)

| Kept              | Key                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| Touch-off spot    | The surface patch, the room the tool needs, the frame's probe points                                  |
| Workholding check | The toolpath objects, tools, clamp bodies, margin, clearance                                          |
| Pending set       | The document object, undo baseline, open marks, and a version each of toolpaths, library, evaluations |

- **No revision in a key.** A key holds everything the function reads, so an undo hits and an answer cannot be stale. Setup links and the material check already work this way (`cachedSetupLinks`, `currentSetupMaterial`).
- The function takes the key's parts as its only arguments, so an input cannot be read without being in the key.
- Bounded, least recently used out first. A value made during a trap of the 2D library is not kept ([shapes.md](../architecture/shapes.md#traps-of-the-library)). A failed `Result` is not kept either.
- The toolpath cache, the library and the evaluation store each get a counter that rises on every change.

### Checks of new toolpaths (C)

- `plan.toolpath.generate` ends with one task per setup, `plan.check`, on the `toolpath` lane: links, material, holder and workholding. The host puts the results into the same content caches; the window's next `plan.warning.list` finds them.
- **No copy of the project:** the task gets plain data (toolpaths, tools, stock, claims, settings), checked by strict schemas on both sides.
- **An edit during the check** changes the key, so the result is simply not found. Aborting the job aborts the task.
- **Steps:** both checks walk move by move and must yield at least every 50 ms ([workers.md](../architecture/workers.md)). Today they do not.
- **The job ends later** by the time of the checks. The window freezes for that time today, so the findings appear no later.

**Built 2026-12-23** (DF1261): [workers.md](../architecture/workers.md#the-checks-of-new-toolpaths-ke5). The answers go into the caches the queries already read, under a key made and with toolpaths held before the task is posted. Two answers that were still made anew by each reading are kept too: the material left under clamps, and the library tools a roughing pass may take. Measured with vitest's unbundled code. The first two rows compare like with like: the same run with the task on and off, load 24–40, best of 3. The others are from `plan-check.perf.ts`, through a real worker, load 15–27, best of 5:

| Operations                                                             | 18             | 56             |
| ---------------------------------------------------------------------- | -------------- | -------------- |
| First `plan.warning.list` after Generate, the findings shown before it | 2 268 → 26 ms  | 6 834 → 108 ms |
| The same, never asked for before                                       | 2 356 → 163 ms | 7 719 → 683 ms |
| The first row's query now, at the lower load                           | 9 ms           | 28 ms          |
| Longest hold of the main thread by the checks (request, clone, answer) | 10 ms          | 26 ms          |
| Longest step of the task                                               | 16 ms          | 15 ms          |
| The task: Generate ends later by it                                    | 1.1 s          | 3.2 s          |

**The 200 ms are missed in one case:** the first reading ever of the larger plan, such as an agent's that generates before it asks. It still searches the touch-off spots on the main thread (DF1328). The window asks before it generates. The generation itself held the main thread for the air trim's early-out until [DF1327](hardening-log.md) moved it into the task.

### Consistency

- Queries stay synchronous on the committed snapshot and name its revision. Stale-write rules do not change.
- The window's load tags already drop answers of an older revision.

### Errors

Per [error-handling](../conventions/error-handling/README.md) and its [worker rules](../conventions/error-handling/boundaries.md#async-workers-cancellation): the task answers a `ResultWire`. On a crash, `op.timeout` or an unavailable lane the host logs the `AppError`, keeps nothing, and the job still succeeds, because the toolpaths are good. The next query then computes the check itself.

### Fallback

The synchronous computation stays, as the one path for every miss: it is the fallback for the task, and what export and the CLI use. No check is ever skipped or shown as passed because a worker failed. No switch in Settings.

### Agent API

Same tools, same answers, no growth of `tools/list`. `job.wait` on a generation takes longer by the checks; the first `plan.warning.list` after it is faster by the same amount.

### Tests

- **Equal answers:** a seeded run of edits, undo and generation compares every plan query with one from empty caches. It covers each input of each key at least once.
- **Counters, not clocks,** in `check` ([load-stable tests](../conventions/testing.md#load-stable-tests)): a feed edit runs no spot search.
- **Task:** through the in-process fake with cloning, and one real worker; crash, timeout and abort each leave a correct synchronous answer.
- **Perf:** the synthetic plan becomes `plan-queries.perf.ts`, in `npm run perf`.

## Slices

Each is built and released alone. Times are for the synthetic plan at 56 operations on this machine, at a load of 5 or less.

| Slice                               | Row    | Work                                                                            | Accepted when                                                                                                                               |
| ----------------------------------- | ------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **KE1 Spots**                       | DF1257 | The perf file and the equal-answers test; touch-off spots kept by content       | A feed or name edit runs 0 spot searches; `plan.warning.list` after a feed edit ≤ 170 ms (287)                                              |
| **KE2 Workholding**                 | DF1258 | The workholding check kept by content                                           | Asked again with nothing changed: 0 checks, ≤ 100 ms (≈ 550)                                                                                |
| **KE3 Pending set**                 | DF1259 | Counters on toolpaths, library and evaluations; the pending set kept            | Derived once per edit, not once per operation; all `plan.toolpath.get` ≤ 15 ms (66)                                                         |
| **KE4 Less per edit**               | DF1260 | Commands evaluate plain records; tool needs and through depths once per record  | The command ≤ 40 ms (76); all queries after a feed edit ≤ 150 ms (400), the longest ≤ 100 ms                                                |
| **KE5 Checks on the toolpath lane** | DF1261 | `plan.check` with steps, called at the end of the generation job                | First `plan.warning.list` after Generate ≤ 200 ms (≈ 3 600); no main-thread block over 50 ms from the task; crash test gives equal findings |
| **KE6 Measure the real app**        | DF1262 | DF1212's measurements again, on a copy of a real project, hidden window         | Per edit: longest block ≤ 100 ms, sum ≤ 300 ms (≈ 250 and 800). Met: DF1219 closes and KE7 is dropped                                       |
| **KE7 Worker with a project copy**  | DF1263 | Only if KE6 misses: an ADR first, then the warning list alone as an async query | Per edit: main thread busy ≤ 50 ms besides the command; answers equal to the synchronous ones at the same revision                          |

KE1–KE3 were prototyped, and their limits have some room over the results. The limits of KE4 and KE5 are targets, not results.

## Open questions

| Id   | Question                                                                     | Recommendation                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KEQ1 | Is the worker with a project copy held back until KE6 has measured?          | **Yes.** Removing the work helps agents and the CLI too, and a worker would need the same caches to answer quickly                                       |
| KEQ2 | Should Generate count as finished only when the checks are done?             | **Yes.** One state for the user and agents: finished means checked. The other way needs a "not checked yet" state in every finding, in export and in Run |
| KEQ3 | What if a check is missing without a Generate, such as after moving a clamp? | **Compute it on main, as today,** and measure how long in KE6. If over 100 ms, the window asks for the same task first and shows its checks as pending   |
| KEQ4 | Are limits of 100 ms per block and 300 ms per edit right?                    | **Yes.** 100 ms still feels immediate; the sum is spread over several blocks with input handled between them                                             |
| KEQ5 | When is it built?                                                            | **KE1–KE3 first, now that the listed rows of stage 6a.2 are done, KE5 next,** then KE4 and KE6. KE5 removes the longest freeze but is the larger change  |
