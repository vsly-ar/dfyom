// Scratch outline SO1 with a plan: the test part's through outside profile seen from the top
// setup (still to cut) and from a flipped bottom setup after it (DF560's pose: cut already), the
// stock and part loops of the setup's stock.
// Spec: docs/plans/proposal-scratch-outline.md#part-outline
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { setupXY, stockSizeOf } from '../plan/aids'
import { loadPlanDTO } from '../plan/plan'
import type { PlanDTO, SetupDTO } from '../plan/plan.dto'
import { planSetup } from '../plan/plan.fixture'
import { partScratchProfiles, scratchLoops } from './scratch-outline'

const region2d = nodeRegion2d()

/** The plan with a second, flipped setup after the first (no operations of its own). */
function withFlip(dto: PlanDTO): PlanDTO {
  const top = dto.setups[0]!
  const bottom = { ...top, id: `${top.id}b`, name: 'Bottom', direction: '-z', operations: [] }
  return { ...dto, setups: [top, bottom as SetupDTO] }
}

describe('part outline of a plan', () => {
  it('top: the profile still to cut; bottom after it: already cut', async () => {
    const s = await planSetup({ services: { region2d } })
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = expectOk(loadPlanDTO(withFlip(s.plan(planId)), 'mm', 'test'))
    const [top, bottom] = plan.setups as [SetupDTO, SetupDTO]

    const fromTop = partScratchProfiles(plan, top, region2d)
    expect(fromTop).toHaveLength(1)
    expect(fromTop[0]).toMatchObject({ cut: false, toolDiameter: 6 })
    expect(fromTop[0]!.label).toMatch(/Profile/)
    // the 84 × 44 profile centred at (50, 30) on the 100 × 60 stock
    const xs = fromTop[0]!.points.map((p) => p[0])
    const ys = fromTop[0]!.points.map((p) => p[1])
    expect(Math.min(...xs)).toBeCloseTo(8, 1)
    expect(Math.max(...xs)).toBeCloseTo(92, 1)
    expect(Math.min(...ys)).toBeCloseTo(8, 1)
    expect(Math.max(...ys)).toBeCloseTo(52, 1)

    const [length, width] = setupXY(top, stockSizeOf(plan))
    const stock = { length, width, zero: [0, 0] as const }
    const vbit = { diameter: 6, type: 'chamferMill' as const, angle: 90 }
    const both = expectOk(
      scratchLoops({ outline: 'both', stock, profiles: fromTop, tool: vbit }, region2d),
    )
    expect(both.loops.map((l) => l.source)).toEqual(['stock', 'part'])
    // the profile's 6 mm kerf takes a line 1.2 mm out
    expect(both.notes.map((n) => n.rule)).toEqual(['inKerf'])
    const part = both.loops[1]!
    expect(Math.min(...part.points.map((p) => p[0]))).toBeCloseTo(8 - 1.1, 2)

    // flipped: the profile was cut from the top, its edge shows the part
    const fromBottom = partScratchProfiles(plan, bottom, region2d)
    expect(fromBottom).toHaveLength(1)
    expect(fromBottom[0]!.cut).toBe(true)
    const bx = fromBottom[0]!.points.map((p) => p[0])
    expect(Math.min(...bx)).toBeCloseTo(8, 1)
    expect(Math.max(...bx)).toBeCloseTo(92, 1)
    const flipped = scratchLoops(
      { outline: 'part', stock, profiles: fromBottom, tool: vbit },
      region2d,
    )
    expect(expectErrCode(flipped, 'input.malformed').issues[0]?.rule).toBe('outlineCut')
    // the stock outline still works from below
    expect(scratchLoops({ outline: 'stock', stock, tool: vbit }, region2d).isOk()).toBe(true)
  })
})
