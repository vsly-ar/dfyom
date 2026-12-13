// @module-tag heavy
// The moved ring of a recessed countersink in a through hole (hardening DF429): its deeper tip may
// go no farther below the chamfer's face than the material left there plus the plan's default
// breakthrough, so a thin board's program never reaches into what lies under it.
// Spec: docs/modes/hole-slots-and-round-corners.md#keeping-the-cone-off-the-recess-wall-df429
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { testStock } from '../design/design.fixture'
import { toGeometryInput } from '../design/geometry-input'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { depthUnder } from '../geometry/plane'
import { userPlaneFrame } from '../design/plane'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'
import { chamferCuts } from './strategy'
import { TILTED_STOCK, tiltedPlan } from './tilted.fixture'

const ui = uiSource()
const CS = 'hole1_countersink'

/** A board with one through recessed countersink, its V-bit of `diameter` assigned. */
async function board(
  thickness: string,
  diameter: string,
  hole: object,
  opts: { readonly entry?: 'contour'; readonly bottomFacing?: string } = {},
) {
  const s = await planSetup({ part: false, stock: testStock(thickness) })
  const tool = async (values: object) =>
    (
      (await s.run('library.tool.add', {
        values: { overallLength: '100', fluteCount: '2', ...values },
      })) as { id: string }
    ).id
  const vbit = await tool({
    name: 'V-bit',
    type: 'chamferMill',
    diameter,
    angle: '90',
    fluteLength: '10',
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    type: 'recessedCountersink',
    center: ['50', '30'],
    ...hole,
  })
  if (opts.bottomFacing !== undefined)
    await s.run('design.facing.add', {
      partId: s.partId,
      on: 'stock.bottom',
      depth: opts.bottomFacing,
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(CS))!
  await s.run('plan.tool.assign', { planId, planOperationId: op.id, toolLibraryItemId: vbit })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: op.id,
    passes: [
      {
        ...(opts.entry === undefined ? {} : { params: { entry: opts.entry } }),
        feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } },
      },
    ],
  })
  const recess = (
    expectOk(s.d.query('plan.warning.list', { planId }, ui)).value as { warnings: PlanWarning[] }
  ).warnings.filter(
    (w) => w.planOperationId === op.id && w.severity === 'error' && w.rule === 'recess',
  )
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const design = plan.part.operations.find((o) => o.id === CS)!
  return { recess, plan, design, op }
}

// M5: hole 5.5, recess Ø12.6 × 2 deep; a Ø12 V-bit's ring moves 2.45 in, its tip 5.5 below the floor
const SLOT = { fastener: 'M5', slotLength: '10' }
// M4: hole 4.5, recess Ø10.36 × 2 deep; a Ø8 V-bit's ring moves 1.07 in, its tip 3.5 below the floor
const M4 = { fastener: 'M4' }

describe('the moved ring in a through hole stays in the board (DF429)', () => {
  it('a slotted hole: refused in 6 mm, cut to the default breakthrough in 7 mm', async () => {
    expect((await board('6', '12', SLOT)).recess).toHaveLength(1)
    expect((await board('7', '12', SLOT)).recess).toEqual([])
  }, 120_000)

  it('a round hole contoured: refused in 4.5 mm, cut to the default breakthrough in 5 mm', async () => {
    expect((await board('4.5', '8', M4, { entry: 'contour' })).recess).toHaveLength(1)
    expect((await board('5', '8', M4, { entry: 'contour' })).recess).toEqual([])
  }, 120_000)

  it('a facing of the opposite face counts: the board is thinner than its stock', async () => {
    expect((await board('7', '12', SLOT, { bottomFacing: '0.5' })).recess).toHaveLength(1)
    expect((await board('7.5', '12', SLOT, { bottomFacing: '0.5' })).recess).toEqual([])
  }, 120_000)

  it('the geometry (fit, DFM, generator) and the plan read one limit', async () => {
    const { plan } = await board('6', '12', SLOT)
    const input = expectOk(toGeometryInput(plan.part, plan.stock, nodeRegion2d()))
    const g = input.operations.find((o) => o.id === CS)!
    expect(g).toMatchObject({ recess: { tipLimit: 4.5 } })
  }, 120_000)

  it('a plunge keeps its entry and depth (not limited here)', async () => {
    const { recess, plan, design } = await board('6', '12', { fastener: 'M5' })
    expect(recess).toEqual([])
    if (design.kind !== 'chamfer') throw new Error('not a chamfer')
    const vbit = [...plan.tools.values()].find((t) => t.type === 'chamferMill')!
    const cut = chamferCuts(design, plan.part.operations, plan.stock, vbit)!
    expect(cut.plungeFits).toBe(true)
    expect(cut.edgeDepth).toBe(Infinity)
    expect(cut.plungeDepth).toBeCloseTo(5.8, 9)
  }, 120_000)

  it('on a plane: the least material under the hole', async () => {
    const t = await tiltedPlan({
      extra: async (run, partId) => {
        await run('library.tool.add', {
          values: {
            name: 'V-bit',
            type: 'chamferMill',
            diameter: '8',
            angle: '90',
            fluteLength: '10',
            overallLength: '100',
            fluteCount: '2',
          },
        })
        await run('design.hole.add', {
          partId,
          type: 'recessedCountersink',
          on: 'plane1',
          center: ['78', '45'],
          ...M4,
        })
      },
    })
    const plan = expectOk(loadPlan(t.d.doc, t.planId, 'test'))
    const input = expectOk(toGeometryInput(plan.part, plan.stock, nodeRegion2d()))
    const g = input.operations.find((o) => o.id === CS) as { recess?: { tipLimit?: number } }
    const least = depthUnder(
      userPlaneFrame(plan.part.planes![0]!, plan.stock),
      TILTED_STOCK,
      [78, 45],
      2.25,
    )!
    expect(g.recess?.tipLimit).toBeCloseTo(least - 2 + 0.5, 5)
  }, 120_000)
})
