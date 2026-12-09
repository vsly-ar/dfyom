// @module-tag heavy
// Claims against the simulated cut (architecture review of the material models, recommendation 3):
// every plan of the corpus, and the enclosure programs. What is checked: stock-consistency.fixture.ts.
// SM-8, the recut scenarios with adaptive pockets: stock-consistency.adaptive-*.test.ts.
// One file of the stock-consistency*.test.ts family (split by topic so they spread over the
// workers, proposal-test-tiers TT3); the checks and the corpus: stock-consistency.fixture.ts.
// Doc: docs/modes/cut-state.md#testing, docs/conventions/testing.md#stock-oracle
import { describe, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { simulateHeightmap, type SimulateSetup } from '../toolpath/simulate'
import { STOCK_CELL } from '../toolpath/stock-heights'
import {
  ENCLOSURE_BOTTOM_NC,
  ENCLOSURE_STOCK,
  ENCLOSURE_TOP_NC,
  parseGcode,
  readGcode,
} from '../toolpath/testing/gcode'
import {
  check,
  expectConsistent,
  fieldsAgree,
  kernelAgrees,
  type Report,
  SCENARIOS,
  triAgrees,
} from './stock-consistency.fixture'

// ≈ 0.3–1.6 s per plan alone (≈ 9 s the file): small parts generated and exported up to three
// times, one simulation per operation with claims; up to 6× that under load
describe('planner claims against the simulated cut', () => {
  it.each(Object.entries(SCENARIOS))(
    '%s',
    async (name, scenario) => {
      const job = await scenario()
      expectConsistent(name, check(job))
    },
    180_000,
  )

  // ≈ 6 s alone (≈ 4 s of it (d)'s three-family sweeps): two 250 × 200 programs, no plan (no
  // claims): (b), (c) and (d)
  it('the enclosure programs: T1 ≥ T2', { timeout: 180_000 }, () => {
    for (const url of [ENCLOSURE_TOP_NC, ENCLOSURE_BOTTOM_NC]) {
      const programs = parseGcode(readGcode(url))
      const entries = programs.map((p) => ({
        tool: p.tool,
        toolpath: p.toolpath,
        direction: '+z' as const,
      }))
      const setups: SimulateSetup[] = [{ direction: '+z', rotation: 0, toolpaths: programs }]
      const fields = fieldsAgree(entries, setups, ENCLOSURE_STOCK)
      const input = { stock: ENCLOSURE_STOCK, cell: STOCK_CELL, setups }
      const kernel = kernelAgrees('the end', input, expectOk(simulateHeightmap(input)))
      // (f) not checked here: the plan corpus checks the rapids (these are exported programs)
      const r: Report = {
        claims: [],
        skipped: [],
        air: [],
        fields,
        kernel,
        tri: triAgrees(input),
        rapids: [],
      }
      expectConsistent(String(url).split('/').at(-1)!, r)
    }
  })
})
