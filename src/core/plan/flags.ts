/**
 * Code-level flags of the planner (no settings, nothing persisted).
 *
 * `regionStack.bands` (stock model SM-7): the material bands' top and partial coverage read the
 * region stack (`materialBands`' `stack`, `planMaterialBands`' `truth`). Off by default. The plan
 * holds no truth while it builds its inputs (STQ2 (a): generation stays parallel), so in the app
 * the stack is the claims alone and the bands are P1's byte for byte; a truth comes with the
 * caller (the corpus tests now, SM-8's sequential passes later). Tests switch it for a whole run
 * with `DFYOM_REGION_STACK=1` (`src/core/testing/flags.setup.ts`).
 * Doc: docs/architecture/stock-model.md#the-region-stack-sm-7
 */
export const regionStackFlag = { bands: false }

/**
 * `truthSeed.adaptive` (stock model SM-8): adaptive clearing after a rest (a larger roughing tool,
 * a recut's as-cut pocket) reads the truth's region stack as its seed (`src/core/stock/adaptive-seed.ts`)
 * and is generated after the operations before it. **On** by default since 2026-12-07 (DF261's
 * air-cut trimming brought the seeded passes' cutting-feed air to the offset rest's). Off, such a
 * pass is cut by offset rings from the rest regions assumed from the roughing tool (P3), and a
 * recut's closed clipped pass stays offset (`requests/pocket.ts`), all as before SM-8, byte for
 * byte. Code level, nothing persisted. Tests switch it per test, or off for a whole run with
 * `DFYOM_TRUTH_SEED=0` (`src/core/testing/flags.setup.ts`).
 * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
 */
export const truthSeedFlag = { adaptive: true }

/**
 * `engagementFeed.on` (hardening DF165): every cutting move of a facing, pocket or profile feeds by
 * its measured engagement (`toolpath/engagement-feed.ts`). On by default; off, the requests carry
 * no rating and the toolpaths are as before DF165, byte for byte. Code level, nothing persisted.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 */
export const engagementFeedFlag = { on: true }

/**
 * `airTrim.on` (stock model SM-13): after generation, the offset clearing passes of a facing or
 * pocket re-link the fed moves the truth before the operation proves are air
 * (`stock/air-trim.ts`, worker task `toolpath.trim`). On by default; off, every toolpath is as
 * before SM-13, byte for byte. Code level, nothing persisted. Tests switch it per test, or off for
 * a whole run with `DFYOM_AIR_TRIM=0` (`src/core/testing/flags.setup.ts`).
 * Doc: docs/architecture/stock-model.md#air-cut-trimming-sm-13
 */
export const airTrimFlag = { on: true }
