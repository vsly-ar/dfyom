// Plan's findings on a raw uneven top (hardening DF1235, DF1236): said only where the stock says it
// is uneven and the raw face is still there to cut.
// Spec: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { StockFlatness } from '../library/stock.dto'
import type { PlanWarning } from './checks'
import { planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()

interface Shape {
  readonly flatness?: StockFlatness
  /** The facing's depth; null: no facing. */
  readonly facing?: string | null
  /** The facing's region (the whole face by default). */
  readonly region?: object
  /** What the pocket stands on: the facing's floor by default, the raw top without a facing. */
  readonly on?: string
  readonly units?: 'mm' | 'inch'
}

/** 100 × 60 × 20: a facing (Ø6) and a pocket (Ø4). */
async function planned({ flatness, facing = '1', region, on, units }: Shape = {}) {
  const s = await planSetup({
    part: false,
    services: { region2d },
    ...(units === undefined ? {} : { units }),
  })
  const partId = s.partId
  if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
  if (facing !== null)
    await s.run('design.facing.add', {
      partId,
      depth: facing,
      ...(region === undefined ? {} : { region }),
    })
  await s.run('design.pocket.add', {
    partId,
    on: on ?? (facing === null ? 'stock.top' : 'facing1.floor'),
    shape: {
      kind: 'rectangle',
      center: ['30 mm', '30 mm'],
      length: '20 mm',
      width: '20 mm',
      cornerRadius: '3 mm',
    },
    depth: '3 mm',
    floorRadius: '0',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = (design: string) =>
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds[0] === design)!.id
  for (const [design, tool] of [
    ['facing1', s.tools.flat6],
    ['pocket1', s.tools.flat4],
  ] as const)
    if (design !== 'facing1' || facing !== null)
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op(design),
        toolLibraryItemId: tool,
      })
  return { s, planId, op, setupId: s.plan(planId).setups[0]!.id }
}

const found = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code === 'plan.rawTop',
  )

const of = (rule: string, s: PlanSetup, planId: string) =>
  found(s, planId).filter((w) => w.rule === rule)

describe('travel over a raw uneven top (DF1236)', () => {
  const heights = async (shape: Shape, retractHeight: string, clearanceHeight = '10 mm') => {
    const p = await planned(shape)
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.setupId,
      retractHeight,
      clearanceHeight,
    })
    return { ...p, low: () => of('heightLow', p.s, p.planId) }
  }

  it.each([undefined, '0.05', '0.1'] as const)('%s: a flat top gives none', async (flatness) => {
    const { s, planId } = await heights(
      flatness === undefined ? {} : { flatness },
      '0.3 mm',
      '0.5 mm',
    )
    expect(found(s, planId)).toEqual([])
  })

  it.each(['0.2', '0.5', 'uneven'] as const)('%s: the default heights are enough', async (f) => {
    const { s, planId } = await planned({ flatness: f })
    expect(of('heightLow', s, planId)).toEqual([])
  })

  it.each([
    ['0.2', '1.1 mm', '1.2 mm', 1.2],
    ['0.5', '1.4 mm', '1.5 mm', 1.5],
    ['uneven', '1.4 mm', '1.5 mm', 1.5],
  ] as const)('%s: warns below the flatness + 1 mm', async (flatness, low, enough, needed) => {
    const p = await heights({ flatness }, low)
    expect(p.low()).toMatchObject([
      {
        severity: 'warning',
        field: 'setup.retractHeight',
        params: {
          setupId: p.setupId,
          retractHeight: parseFloat(low),
          clearanceHeight: 10,
          flatness: flatness === 'uneven' ? 0.5 : Number(flatness),
          ...(flatness === 'uneven' ? { over: 1 } : {}),
        },
      },
    ])
    expect(p.low()[0]!.params['needed']).toBeCloseTo(needed, 9)
    expect(p.low()[0]!.message).not.toContain('clearance')
    // nothing raised it by itself
    expect(p.s.plan(p.planId).setups[0]!.retractHeight).toMatchObject({ source: low })
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.setupId,
      retractHeight: enough,
    })
    expect(p.low()).toEqual([])
  })

  it('names a low clearance height too', async () => {
    const { low } = await heights({ flatness: '0.5' }, '1 mm', '1.2 mm')
    expect(low()[0]!.message).toContain('its clearance height (1.2 mm)')
  })

  it('none where only faced floors are cut: the facing was cut before', async () => {
    const { s, planId, low } = await heights({ flatness: '0.5' }, '1 mm')
    expect(low()).toHaveLength(1)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1'] })
    await s.run('project.apply', {})
    expect(found(s, planId)).toEqual([])
  })

  it('a pocket on the raw top beside a facing that is cut: still raw there', async () => {
    const { s, low } = await heights(
      { flatness: '0.5', region: { band: { edge: 'right', width: '40' } }, on: 'stock.top' },
      '1 mm',
    )
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1'] })
    await s.run('project.apply', {})
    expect(low()).toHaveLength(1)
  })

  it('a groove on the raw top counts, one on a faced floor does not', async () => {
    for (const [on, n] of [
      ['stock.top', 1],
      ['facing1.floor', 0],
    ] as const) {
      const s = await planSetup({ part: false, services: { region2d } })
      const partId = s.partId
      await s.run('design.part.update', { partId, stock: { flatness: '0.5' } })
      await s.run('design.facing.add', {
        partId,
        depth: '1',
        region: { band: { edge: 'left', width: '60' } },
      })
      await s.run('design.line.add', {
        partId,
        on,
        paths: [
          {
            segment:
              on === 'stock.top'
                ? { start: ['70', '30'], end: ['90', '30'] }
                : { start: ['10', '30'], end: ['50', '30'] },
          },
        ],
        depth: '1',
      })
      await s.run('design.part.update', { partId, alreadyCut: ['facing1'] })
      await s.run('project.apply', {})
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      await s.run('plan.setup.update', {
        planId,
        setupId: s.plan(planId).setups[0]!.id,
        retractHeight: '1 mm',
      })
      expect(of('heightLow', s, planId), on).toHaveLength(n)
    }
  })
})
