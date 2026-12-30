// @module-tag heavy
// (tagged for its mocks: T1 runs without module isolation)
// DF1670, DF1671: the two faults of 2026-12-29 put back at their source. The bevel in the design and
// the toolpath came from the same wrong pick or the same wrong height, so comparing them found
// nothing: each chamfer is also checked against its own outline.
// Spec: docs/modes/edge-chamfers.md#checked-against-the-outline
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { chamfer, pocket, rect } from '../design/edge-break.fixture'
import type * as Heights from '../design/edge-height'
import type * as Bevels from '../geometry/edge-break-bevels'
import type * as Runs from '../geometry/edge-break-runs'
import { surfaceParts } from '../geometry/surface-shape'
import { planOf } from './left-out.fixture'

const fault: { pick?: string; lower?: number } = {}
afterEach(() => {
  delete fault.pick
  delete fault.lower
})

// before DF1671: only the runs the solid names after the chamfer's own operation
vi.mock('../geometry/edge-break-runs', async (original) => {
  const real = await original<typeof Runs>()
  return {
    ...real,
    chosenRuns: (...args: Parameters<typeof Runs.chosenRuns>) => {
      const c = real.chosenRuns(...args)
      return c.why !== undefined || fault.pick === undefined
        ? c
        : { runs: c.runs.filter((r) => surfaceParts(r.wall).owner === fault.pick) }
    },
  }
})
// before DF1670: a height read too low, and the bevel made from the outline at that height
vi.mock('../design/edge-height', async (original) => {
  const real = await original<typeof Heights>()
  return {
    ...real,
    edgeHeight: (...args: Parameters<typeof Heights.edgeHeight>) => {
      const h = real.edgeHeight(...args)
      return h.kind === 'level' ? { ...h, z: h.z - (fault.lower ?? 0) } : h
    },
  }
})
vi.mock('../geometry/edge-break-bevels', async (original) => {
  const real = await original<typeof Bevels>()
  return {
    ...real,
    edgeBreakResult: (...args: Parameters<typeof Bevels.edgeBreakResult>) => {
      const r = real.edgeBreakResult(...args)
      return fault.lower === undefined ? r : { ...r, bevel: 'loops' as const }
    },
  }
})

const features: [string, object][] = [
  pocket(3, rect(50, 30, 40, 20, 3)),
  // its walls lie on those of the first along part of both long sides
  pocket(5, rect(55, 30, 20, 20, 3)),
  chamfer('pocket1'),
]

/** The plan's findings on the chamfer, and its export. */
async function planned() {
  const p = await planOf(features, { thickness: '12' })
  await p.evaluate()
  const found = p.findings().filter((w) => w.code === 'plan.edgeBreak' || w.rule === 'bevel')
  return { p, found, exported: await p.exported() }
}

describe('a chamfer checked against its own outline', () => {
  it('nothing to say of a right one, and it is exported', async () => {
    const { found, exported } = await planned()
    expect(found).toEqual([])
    expectOk(exported)
  })

  it('the old pick, by name alone: how much of the edge is not cut', async () => {
    fault.pick = 'pocket1'
    const { p, found } = await planned()
    expect(found).toMatchObject([
      {
        code: 'plan.edgeBreak',
        rule: 'left',
        severity: 'warning',
        planOperationId: p.op().id,
        params: { of: 114.8 },
      },
    ])
    // 14 mm of each long side
    expect(found[0]!.params!['sharp']).toBeCloseTo(28, 0)
  })

  it('a bevel 0.3 mm too low in the design: the export is refused', async () => {
    fault.lower = 0.3
    const { p, found, exported } = await planned()
    expect(found).toMatchObject([
      {
        code: 'plan.overcut',
        severity: 'error',
        rule: 'bevel',
        planOperationId: p.op().id,
      },
    ])
    expect(found[0]!.params!['by']).toBeCloseTo(0.3, 1)
    expect(expectErrCode(exported, 'plan.overcut').issues?.map((i) => i.rule)).toContain('bevel')
  })
})
