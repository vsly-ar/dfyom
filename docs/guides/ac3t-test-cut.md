# Adaptive test cut: four pockets in 6063 (AC3t)

Status: accepted (program ready 2026-12-20, regenerated 2026-12-23 with [DF1091](../plans/proposal-side-entry.md#where-the-passes-start-df1091) and [DF1090](../plans/proposal-side-entry.md#force-in-the-corners-df1090), hardening [DF1044](../plans/hardening.md#intake-user-feedback-goes-here); waits for your cut) · Closes: [AC3t](../plans/proposal-adaptive-clearing.md#slices), then [ACQ2 and ACQ12](../plans/proposal-adaptive-clearing.md#questions-for-the-user) · Why: [toolpath review F2](../research/2026-12-20-toolpath-engine-review.md#f2-make-adaptive-the-default-in-metal-acq2acq12) · Program: [assets/ac3t-test-cut.nc](assets/ac3t-test-cut.nc)

Four 30 × 20 × 6 mm pockets (r4 corners), adaptive clearing at rising load. Stop at the first pocket that chatters or bogs down. The highest clean load becomes your machine's adaptive preset. If both ways matches one way at 60 %, it becomes the default too, and adaptive becomes the default in metal.

## The program

- **File:** [assets/ac3t-test-cut.nc](assets/ac3t-test-cut.nc) (GRBL, mm, G54, one tool, about 26 500 lines).
- **Made by** the test [`src/core/plan/ac3t-test-cut.test.ts`](../../src/core/plan/ac3t-test-cut.test.ts). It builds the plan through the app's commands, with your 3020 Nova and wexme 1/4" 1F copied from your 40_clamp project. Regenerate it with `npx vitest run src/core/plan/ac3t-test-cut.test.ts -u` (the file before `-u`: after it, it is swallowed and the whole suite is updated).
- **Checked before the cut** by the same test:
  - no plan finding above info;
  - the engagement oracle: each pocket's passes stay within the optimal load's angle + 4°;
  - the stock oracle on the G-code itself: no rapid in material, nothing cut outside the pockets or below 6 mm, nothing left in them;
  - every feed within 3000 mm/min, and Z within 1000 mm/min;
  - the soft-limit check;
  - a run through the virtual GRBL machine with your `$110–$122` (3000/3000/1000 mm/min, 150/150/100 mm/s²) to Idle.
- **No walls pass.** The walls and floor you see are the adaptive cut's.

| #   | Pocket (X range, Y 10–30) | Load | Width of cut a_e | Stepdown a_p | Levels | Feed (base → max) | Time (estimate) |
| --- | ------------------------- | ---- | ---------------- | ------------ | ------ | ----------------- | --------------- |
| 1   | X 18–48                   | 40 % | 0.31 mm          | 1.30 mm      | 5      | 948 → 3000 mm/min | 21 min 35 s     |
| 2   | X 56–86                   | 60 % | 0.47 mm          | 1.57 mm      | 4      | 827 → 3000 mm/min | 12 min 18 s     |
| 3   | X 94–124, **both ways**   | 60 % | 0.47 mm          | 1.57 mm      | 4      | 827 → 3000 mm/min | 10 min 35 s     |
| 4   | X 132–162                 | 80 % | 0.56 mm          | 1.90 mm      | 4      | 761 → 3000 mm/min | 10 min 13 s     |

- **All pockets:** 15 600 rpm (`S15598`). Each level starts with a Ø5 helix at 184–194 mm/min (Z 103–109 mm/min down to the top). Inside a pocket the tool stays down.
- **Total:** about 55 min (the virtual machine: 54 min 55 s, and some 25 s more since the tightest turns run slower, DF1306).
- **80 % is a known point.** It has the same values as the 40_clamp slope roughing you rated good (761 mm/min, 1.90 × 0.56 mm).
- **Order.** Both ways (pocket 3) comes before 80 %, so its comparison is cut even if 80 % fails.
- **Fast light cuts are expected.** On thin cuts the feed rises up to 3000 mm/min.

## Stock, workholding, tool, zero

- **Stock:** 6063 bar, at least 180 × 40 × 10 mm, along X.
- **Workholding:**
  - The tool never leaves the pockets. Between pockets it rapids at Z +10.
  - Hold the bar by its ends (X 0–15 and X 165–180) with toe clamps, or in a vise on its long sides.
  - Keep everything below Z +10 mm.
- **Tool:** wexme 1/4" 1F (Ø6.22), **21 mm stickout**, the same as on the 40_clamp's slope.
- **Zero:**
  - G54 X0 Y0 at the bar's front-left top corner.
  - Z0 on the top face (touch plate or paper).
- **Cooling and chips:** use the same as on the 40_clamp, and the same for all four pockets. Clear chips between pockets, not during one.
- **How to run:** run the file from Run mode: **File → Run gCode file…**. Its run journal keeps the real time per pocket, for [DF1041](../plans/hardening.md#intake-user-feedback-goes-here). An air pass first is optional.
- **Overrides:** leave feed and spindle at 100 %. If you do change one, note it.

## While each pocket cuts

| Watch           | Good                                  | Stop or note                                                 |
| --------------- | ------------------------------------- | ------------------------------------------------------------ |
| Sound           | Steady hiss, the same on every level  | Hum, squeal or a pitch that rises (chatter)                  |
| Spindle         | Speed holds, also in the helix        | rpm drops audibly, bogs down in the helix or the first turns |
| Chips           | Curled flakes, bright, not dust       | Dust or needles (too thin), welded or blue/dark (too hot)    |
| Machine         | Smooth motion at the fast light moves | Stutter or pauses between short moves, the gantry shaking    |
| Walls and floor | Even, fine marks                      | Chatter marks, steps between levels, a torn or smeared floor |

**Stop rule:** at chatter or bog-down, press Feed hold, then Stop, and do not cut the higher-load pockets. Do the same if anything looks unsafe.

## Report back

Send one line per pocket, plus photos of the walls and floors (and chips if you can):

```
Pocket 1 (40 %):  sound … · chips … · spindle … · walls/floor … · time … · overrides none
Pocket 2 (60 %):  …
Pocket 3 (60 % both ways): … · vs pocket 2: same / better / worse
Pocket 4 (80 %):  …
Stopped at: none / pocket N (why)
```

Add the app version and the run journal, or the run times from the Run panel.

**What happens next:**

- The highest clean load becomes the machine's adaptive preset (Save as preset).
- Adaptive then becomes the default for `rough` and `clear` passes in metal ([ACQ2](../plans/proposal-adaptive-clearing.md#questions-for-the-user)).
- If pocket 3 matches pocket 2, Both ways becomes the default in aluminium and plastics ([ACQ12](../plans/proposal-adaptive-clearing.md#questions-for-the-user)).
- If 80 % is clean, a follow-up at 100 % ([DF1060](../plans/hardening.md#intake-user-feedback-goes-here)) finds where the ceiling is.
