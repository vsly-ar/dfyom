// Code-level flags switched for a whole test run (vitest `setupFiles`, node project): the region
// stack (stock model SM-7) with `DFYOM_REGION_STACK=1`, so every test and golden runs the material
// bands through the region stack. Doc: docs/architecture/stock-model.md#the-region-stack-sm-7
// Adaptive seeding (SM-8) with `DFYOM_TRUTH_SEED=1`: adaptive rests read the truth.
// Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
import { regionStackFlag, truthSeedFlag } from '../plan/flags'

if (process.env['DFYOM_REGION_STACK'] === '1') regionStackFlag.bands = true
if (process.env['DFYOM_TRUTH_SEED'] === '1') truthSeedFlag.adaptive = true
