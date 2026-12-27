# Alpha review: performance

Status: accepted · Last updated: 2026-12-25

Findings of the review of 2026-12-25 on main at b4ad5fa7c; the order of work is in [alpha.md](../alpha.md). Severity runs from 0 to 10. A row is deleted when its fix is merged. "Source" and two-digit numbers name review reports that are not kept in the repository.

Comfortable size today: about 10 copies of a simple part, 100 operations, 200 pattern cells. Nothing here stops an alpha for single parts and small batches.

| Id        | Finding                                                                                                                                                                                                                        | Sev | Gate         | Effort | Checked | Stage |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | ------------ | ------ | ------- | ----- |
| PF4       | With the window slowed 3×, 41 copies: Feed hold 1.9–2.8 s, Stop 3.0 s. On this machine up to 0.8 s. `advancePlayback` searches the whole remaining path. Extends DF906, whose "later" is too low.                              | 6   | before-DFYSM | S      | no      | 2     |
| PF9       | Compare returned "no difference" for a generated open-mesh STEP plate whose volume it gave as 0; another plate failed with an unexplained error. The test files may be at fault, but a zero reference volume must be an error. | 6   | before-DFYSM | S      | no      | 2     |
| PF8       | Speed tests are not run regularly; all 7 files that reported had failures (35 unknown). PF1 went unseen for three days. Five to ten quick ones with generous limits in the normal checks. Covers DF1176.                       | 5   | groundwork   | S      | no      | 0     |
| PF3       | "Start run?" repeats the whole export: 2.6 s at 11 copies, 8.7 s at 41, and again at Start. Keep the exported program by content.                                                                                              | 5   | alpha        | M      | no      | 6     |
| PF2       | Selecting an operation in Plan: 1.1–1.4 s at 11 copies, 4.2–5.5 s at 41. The Drawing view rebuilds everything on each render.                                                                                                  | 5   | alpha        | M      | no      | 6     |
| PF5       | One small change costs as much as generating from scratch (3 s / 12 s), because the whole setup is checked again. Related DF1219, DF1262, DF1263.                                                                              | 5   | alpha        | M      | no      | 6     |
| PF6       | Preparing roughing suggestions blocks the app up to 2.6 s at 41 copies. Related DF1353. Since DF1430 (2026-12-25) they are prepared in slices while generating; measure again.                                                 | 4   | alpha        | S      | no      | 6     |
| PF7       | Creating a plan with 200 operations takes 6.7 s; through depths are computed per operation. Related DF1260.                                                                                                                    | 4   | alpha        | S      | no      | 6     |
| PF10      | Every CLI command takes about 3 s, 2 s of it building tool descriptions twice.                                                                                                                                                 | 4   | alpha        | S      | no      | 6     |
| PF11–PF14 | Adaptive generation time (condition before it becomes the default); an outdated generation runs on; STEP import and Compare of detailed models (DF1409); toolpaths are not kept in the file.                                   | 2–3 | later        | –      | no      | after |

**For stage 1a:** the new "cuts into the part" check must reuse the simulated stock the setup check already makes. A second pass would add to PF1, PF3 and PF5.

**For stage 5:** equal copies share one toolpath, drawing and comparison. Proposed condition: 41 copies ready in under 5 s, selection under 0.3 s.
