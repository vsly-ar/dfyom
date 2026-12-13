# What comes next

Status: accepted (order set by the user 2026-12-13) · Last updated: 2026-12-13

The one page to read for the order of work. It holds stages and order only; details and status of single items live in the linked plans. Update it when a stage starts, finishes or changes place.

## Where we are

The whole cycle works: import or draw a part, plan it, simulate it, run it on the real machine. v0.1–v0.7, edge breaks, scratch outline, the stock model (SM-1–SM-11, SM-13), adaptive clearing (except its test cut) and the Shape Editor rework are built and merged. What is left is below.

## Stages

| Stage                    | Goal                                                          | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Done when                                                                         |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **1. Green and stable**  | `main` can be trusted                                         | Known causes of red CI fixed (last: DF687–DF689); **done 2026-12-13**: three green pushes in a row (0.5.403, 0.5.404, 0.5.410)                                                                                                                                                                                                                                                                                                                                                              | CI green on three pushes in a row                                                 |
| **2. Toolpath engine**   | Shorter, steadier cutting from the stock model                | Safety first: DF691, DF692, DF697 (plans take a changed stock) and DF694 (a start asks: same piece or a new one), done 2026-12-13; then DF696, DF702, DF703. Then what saves time by measurement (2026-12-13, at most a few percent each): shallow turns at the full feed (DF700), done 2026-12-13, and profile levels that stay down (DF699), done 2026-12-13. Measured and not built now: DF400–DF402, DF416–DF418, DF698. Then DF403 and the countersink recess leftovers (DF679, DF680) | Less time and air feed on the reference parts, oracles clean                      |
| **3. Workshop features** | What real jobs still miss                                     | In this order: [air pass](../modes/run-air-pass.md), [onion skin](../modes/onion-skin.md), [corner reliefs](../modes/corner-reliefs.md), [text](../modes/text.md)                                                                                                                                                                                                                                                                                                                           | Each one planned, simulated and covered by an e2e                                 |
| **4. Laser**             | Etch marks, then labels                                       | [Laser proposal](proposal-laser.md) LZ0–LZ7, witness marks first                                                                                                                                                                                                                                                                                                                                                                                                                            | Marks etched on the user's machine                                                |
| **5. UX round**          | Fast at the machine, then one design pass over everything new | First [hotkeys](proposal-hotkeys.md) (DF677), then UI audit leftovers (DF383, DF387, DF391, DF392), Clones leftovers (DF684–DF686), a slow 3D view during a run (DF690), U7–U9, open findings of the December audits                                                                                                                                                                                                                                                                        | Hotkeys work and can be changed in Settings; design review done, no S1 or S2 open |
| **6. Materials**         | A good first cut in any common material                       | [Materials engine](proposal-materials.md) (DF701): built-in presets, 304 stainless for cutting and laser among the first                                                                                                                                                                                                                                                                                                                                                                    | The design is accepted; then its own criteria                                     |

Stage 2 comes before features because the user put the stock model and its optimisation engine above small items (2026-12-07). Laser comes before the UX round by the user's decision (2026-12-13). The designs of stage 3 and the hotkeys are accepted (2026-12-13, every recommendation). Materials come after the current stages by the user's request (2026-12-13: not a priority, probably not before the end of the year). The laser proposal is a **draft**: it needs the user's answers before code.

New feedback does not jump the queue: it is planned into a stage first, unless the user calls it urgent ([rule](hardening.md#feedback-rule)).

## Beside the stages: only on the real machine

These wait for the user and block nothing above.

| What                                                    | Closes                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| The real lid cut through DFYOM's sender                 | [hardening](hardening.md#7-acceptance) X1, then U6 (default feeds and tabs) |
| Three-pocket aluminium test cut at load 40, 60 and 80 % | [Adaptive clearing](proposal-adaptive-clearing.md) AC3t                     |
| Tool setter, bed holes, skip and resume                 | DF172, DF198, DF226                                                         |
| First tiled cut; hand fit of a split joint              | DF184, DF91                                                                 |
| The linear scale arrives                                | [Axis calibration](proposal-dro-calibration.md) DF232                       |

## Later, not ordered

Rotary axis (SM-12), a part as a fixture (DF281), X/Y probing with the offset 3D probe, machine types (DF37), V-carving, more pattern generators (DF92), saved agent scripts ([code mode](proposal-code-execution-mcp.md) C6). Milestones and direction: [roadmap.md](../roadmap.md).
