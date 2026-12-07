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
