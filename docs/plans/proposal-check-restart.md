# Proposal: checks that restart at the first changed operation

Status: accepted for slices 1 and 2 (built 2026-12-27 as DF1503 and DF1504; recommendation taken, the user may still change it), slices 3 and 4 not before the alpha · Finding: [alpha PF5](alpha/performance.md) · Builds on: [workers.md § The checks of new toolpaths](../architecture/workers.md#the-checks-of-new-toolpaths-ke5), [stock-model.md](../architecture/stock-model.md), [safe-links.md](../modes/safe-links.md) · Related: [proposal-plan-worker.md](proposal-plan-worker.md)

**In short.** After one small change nearly every toolpath comes from the cache, but the whole setup is checked again. The stock before the changed operation is the same as last time, so a check could start there. That is sound only if everything carried from one operation to the next is kept and everything it depends on is in the key. It is too large for a fix, so it is written down here. No check is skipped or weakened: an operation is either checked, or its answer comes from the same check of the same inputs.

## Measured

2026-12-27, no window, seven operations, load average 4–20 (another agent ran tests), feed changed on one operation, two repeats each (from scratch at 11 copies: one). "Ready" is when the toolpaths can be used; "all" includes the work after it.

| Case                 | 11 copies: ready / all | 41 copies: ready / all  |
| -------------------- | ---------------------- | ----------------------- |
| From scratch         | 4.1 / 6.6 s            | 11.4 / 19.1 s           |
| Last operation only  | 4.0 / 5.2 s            | 13.3–13.9 / 15.9–16.4 s |
| First operation only | 5.0 / 5.9–6.0 s        | 16.1–16.3 / 22.4–23.1 s |

Where the worker's time goes at 41 copies, CPU profile of five generations (81 s busy):

| Step                                                | Share | Restart helps?                                |
| --------------------------------------------------- | ----- | --------------------------------------------- |
| Material check (`checkingMaterial`)                 | 24 %  | yes, from the changed operation               |
| Safe links (`planningLinks`)                        | 19 %  | only in part, see below                       |
| Can the earlier cuts hold air at all (`mayHoldAir`) | 23 %  | no: made faster instead (slice 1)             |
| Generation (9 %), overcut (6 %), the rest           | 34 %  | no: the cache and the snapshots already do it |

The "one operation" rows above hold two generations at once: Apply's own and the script's ([DF1505](../architecture/workers.md#one-generation-at-a-time-df1505)). A user's edit starts only one.

**After slices 1 and 2 and DF1505**, same project, three repeats, load 7–15 (times read once a second):

| Case                 | 11 copies: before → after, ready | all               | 41 copies: before → after, ready | all                   |
| -------------------- | -------------------------------- | ----------------- | -------------------------------- | --------------------- |
| From scratch         | 5.1–5.2 → 4.1 s                  | 7.1–8.0 → 6.1–6.8 | 13.8–14.0 → 10.6–12.1 s          | 22.5–23.3 → 17.0–19.9 |
| Last operation only  | 5.0–5.2 → 3.0 s                  | 5.4–6.2 → 3.5–4.2 | 14.1–16.5 → 8.7–9.6 s            | 16.8–20.0 → 9.7–11.1  |
| First operation only | 5.0–6.0 → 3.0 s                  | 6.4–7.3 → 3.6–4.0 | 16.4–17.5 → 9.4–11.3 s           | 23.0–24.2 → 12.8–16.1 |

These runs are from before the last part of DF1505: the choice of roughing tools judged every copy's pocket once for each copy, which held the main process for about 3 s at 41 copies after a user's edit.

So a restart of the material check alone saves at most a quarter of the worker's time, and nothing when the first operation changes. The plan's statistics are made for the window only and are not in this run; the review of 2026-12-25 measured 1.3 s of 3.4 s for them at 50 operations.

## What a check carries on

The material check goes through the operations in order. To restart at operation _k_ it needs all of this as it was after _k_ − 1:

- the stock field: heights, claimed cells, pinned cells, floor;
- the field that lags behind the tool, with its queue;
- the stock's sides and the cut history the rim check reads;
- where the last operation left the tool, and which tool;
- the findings, engagements and extremes so far.

Three things look like "earlier operations only" and are not:

1. **The field's extent** is the union of the moves of all operations, and its cell and margins use the largest tool. A longer last operation moves the grid of the first.
2. **Floors and uncut places** of an operation can depend on later ones (material a later operation removes).
3. **Links** are planned with the cleared area of the whole program and the largest tool radius. A change in a late operation can change an earlier link, and the material check runs over the linked toolpaths.

A key made of "the operations before _k_" would therefore give a wrong answer without any sign of it.

## Proposal

- **A checkpoint after each operation**, kept in the worker. Its key is a running content hash, as the truth's snapshots have: first the context (stock, cell, extent, largest tool, workholding, settings, claims, material before), then per operation its linked toolpath, tool, floors and uncut places. A check starts after the longest prefix whose keys match.
- **Links stay a whole-program pass.** They run first, and their result decides which prefix matches.
- **Bounded memory**: the least recently used checkpoint goes first. A missing checkpoint costs time only.
- **The export keeps its own check** from scratch, as today. A wrong restart could then show a wrong finding in Plan, but could not let a program out unchecked.

**The proof it needs.** A test makes random plans, applies random edits (depth, feed, order, tool, clamp, stock, operation added or removed) and compares the restarted answer with one from scratch: equal in every field. A second test changes each input of the check alone and expects another key.

## Slices

| Slice                             | Content                                                                                                                                         | Risk                       | Expected at 41 copies                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------ |
| **1 Faster air question** (built) | `mayHoldAir` marks the cells under every move of every earlier cut, twice where two readings apply. Mark fewer; same answer, compared in a test | low, no reuse between runs | part of 3.7 s per generation                           |
| **2 Statistics** (built)          | Grids kept per operation, as the stock snapshots are                                                                                            | low, no safety in it       | to measure in the window                               |
| **3 Material check**              | The checkpoints above, with both tests                                                                                                          | high, it is a safety check | up to 3.9 s less for a late change, none for the first |
| **4 Links**                       | Only if 1–3 are not enough: find what a change can reach                                                                                        | high                       | up to 3.1 s less                                       |

Recommended: slices 1 and 2 first, then measure. Slice 3 only if a late change is still too slow, because it adds a way for a safety check to be wrong.

## Questions

1. Are slices 1 and 2 enough for the alpha, with slice 3 after it? Recommended: yes.
2. How much memory may the checkpoints take? Recommended: 256 MB, measured in slice 3.
