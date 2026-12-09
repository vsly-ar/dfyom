// @module-tag heavy
// SM-8: the DF246 and DF249 recut scenarios (the user's plate: clones widened, two runs) with every pocket cleared adaptively, the
// rework reading the truth (`truthSeedFlag` on) and not (off, the "before"): (a)–(e) hold, the air
// feeds are printed side by side (docs/architecture/stock-model.md#adaptive-seeding-sm-8).
// One file of the stock-consistency*.test.ts family (split by topic so they spread over the
// workers, proposal-test-tiers TT3); the checks and the corpus: stock-consistency.fixture.ts.
// Doc: docs/modes/cut-state.md#testing, docs/conventions/testing.md#stock-oracle
import { describe, it } from 'vitest'
import { adaptiveSeededAndNot, RECUT } from './stock-consistency.fixture'

describe('planner claims against the simulated cut', () => {
  it.each(RECUT.filter(([name]) => /DF24[69]/.test(name)))(
    'adaptive, seeded and not: %s',
    (name, scenario) => adaptiveSeededAndNot(name, scenario),
    180_000,
  )
})
