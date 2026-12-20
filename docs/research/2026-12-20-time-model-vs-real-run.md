# Time model against the real 40_clamp run

Status: draft (measurement report, 2026-12-20) · Task: hardening DF1041 ([plan](../plans/hardening.md)), F5 of the [toolpath engine review](2026-12-20-toolpath-engine-review.md#f5-calibrate-the-time-model-on-the-real-run) · Model: [plan-v0.1.md § Time estimate](../modes/plan-v0.1.md#time-estimate), [grbl.md § Motion timing](../architecture/grbl.md#motion-timing)

## Result

- **The estimate is right for aluminium.** The Bottom setup ran **1910.1 s** of machining (the sender's seconds without operator waits). Plan's estimate (the export's `estimatedSeconds`) for the same plan revision is **1893.0 s**, **0.9 % under**. Run's timeline (`programTimeline`, which does not time the `G53` lifts) reads 1877.2 s, 1.7 % under.
- **The Profile 1 re-entry agrees within about 1 %.** From job start to the feed hold took 1662.0 s, operator wait included. At the hold the controller was executing line 884 or 885, and the estimate to that point is about 1650 s. The `M0` wait was not logged, so the pace lies between 0.97 (a 60 s wait) and 1.007 (no wait).
- **The `$$` values were not assumed.** The machine record holds the controller's own `$$`, captured on connect on 2026-12-12: `$110–$112` 3000/3000/1000 mm/min, `$120–$122` 150/150/100 mm/s², `$11` 0.010 mm, `$12` 0.002 mm. The plan's machine copy and the estimate use these values. `ASSUMED_ACCELERATION` (200/200/100) does not apply to this machine.
- **This run cannot calibrate acceleration.** At the clamp's aluminium feeds (102–614 mm/min), acceleration hardly matters. Bottom estimates 1836.5 s without acceleration, 1869.3 s at 200 mm/s² and 1877.2 s at 150 mm/s², so all three are within 2.2 % of each other. A 10 % error in acceleration moves these programs by less than 0.5 %. The rankings that depend on acceleration (DF401, DF402, DF416–DF418, DF698, DF1042) are about fast wood feeds and short adaptive moves. This run says nothing about them.
- **The controller is not stock GRBL.** It reports `1.1f.20250929` with options `VMZHL`, a 35-block planner and a 254-byte RX buffer (`[OPT:VMZHL,35,254]`). The model assumes GRBL's 15 blocks. The DF1043 serial model needs the controller's RX size. On these programs the virtual machine gives the same time with 15 or 35 blocks: 1880.3 s for Bottom and 2824.9 s for Top in both cases. At these feeds 15 blocks of look-ahead already reach full feed.
- **Serial link (DF1043).** At these feeds no line waits on the 115200-baud link; with this controller's 254-byte RX buffer and 35 blocks still less ([grbl.md § Serial throughput](../architecture/grbl.md#serial-throughput-df1043)).
- **Tool-run times from the Top run are only upper bounds.** That run was stopped, so it logged no machining seconds. The only clock marks are the probe times at each tool change. Each interval from one probe to the next is longer than the estimate for that tool run (table), so nothing contradicts the model.

## Method

- **Data (read-only).** The data comes from the run journal and the program it streamed, which is the Profile 1 re-entry. It also uses the app log, where `job ended` gives the seconds without operator waits for a completed job and the probe times mark each tool change. The machine record supplies the stored `$$` and the `[OPT:]` build. The project's automatic saves (`projects/<id>/saves/`) hold the revision current at each job start. The other jobs' program texts are not stored.
- **Programs.** Each setup was re-exported with the CLI (`plan.export`, `--no-save`, on copies) from the save made just before its job: r699 for Bottom and r721 for Top. Profile 1's motion lines match the streamed program exactly; only comments differ. The other operations were re-exported with a newer generator (0.6.27, while the run used 0.6.19), and both programs differ from the streamed ones by 5 lines. Those operations could therefore differ slightly from what ran.
- **Timing.** `programTimeline` with `timingOf($$)`, the same timing with `$120–$122` 200/200/100, and the same timing without acceleration. Tool runs are split at the `M0` lines. The virtual machine (`streamProgram`) ran with build `V,15,128` and with `VMZHL,35,254`.

## Table

Seconds. The estimate is Run's timeline at the machine's `$$`; Plan's export estimate is given where it differs.

| Program / span                              | Real                     | Estimate                        | Real / estimate  |
| ------------------------------------------- | ------------------------ | ------------------------------- | ---------------- |
| Bottom, whole setup (done)                  | 1910.1                   | 1893.0 export · 1877.2 timeline | 1.009 · 1.017    |
| Top, Profile 1 re-entry to the hold         | 1662.0 − `M0` wait       | ≈ 1650 (line 884–885)           | 0.97–1.007       |
| Top, T2 run (bolt holes, countersink rough) | ≤ 895.3 (probe to probe) | 675.0                           | ≤ 1.33           |
| Top, T3 run (countersink)                   | ≤ 419.2                  | 49.4                            | upper bound only |
| Top, T4 run (engraving)                     | ≤ 349.1                  | 156.0                           | upper bound only |
| Bottom without acceleration / at 200 mm/s²  | –                        | 1836.5 / 1869.3                 | –                |

## What is still needed

- **A run at wood feeds,** or a short pace-check program in air: sharp zig-zags and 0.1 mm segments at 2000–3000 mm/min. It needs the seconds without waits, so it must run to the end. A run like that would calibrate `$120–$122` against the model and test the DF1043 serial limit. The clamp's aluminium runs cannot do either.
- **Machining seconds for stopped jobs.** The sender keeps seconds without waits for every run, but the log records them only when a job completes. Logging them at a stop, and per tool run, would make every real run a calibration point.
