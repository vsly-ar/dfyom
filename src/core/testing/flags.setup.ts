// Code-level flags switched for a whole test run (vitest `setupFiles`, the `core` and `app`
// projects): the region stack (stock model SM-7) with `DFYOM_REGION_STACK=1`, so every test and
// golden runs the material bands through the region stack. Doc: docs/architecture/stock-model.md#the-region-stack-sm-7
// Adaptive seeding (SM-8) is on by default; `DFYOM_TRUTH_SEED=0` turns it off for a run (adaptive
// rests are offset rests from P3 again, as before SM-8).
// Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
// Air-cut trimming (SM-13) is on by default; `DFYOM_AIR_TRIM=0` turns it off for a run.
// Doc: docs/architecture/stock-model.md#air-cut-trimming-sm-13
import { airTrimFlag, regionStackFlag, truthSeedFlag } from '../plan/flags'

if (process.env['DFYOM_REGION_STACK'] === '1') regionStackFlag.bands = true
if (process.env['DFYOM_TRUTH_SEED'] === '0') truthSeedFlag.adaptive = false
if (process.env['DFYOM_AIR_TRIM'] === '0') airTrimFlag.on = false
