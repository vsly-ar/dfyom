// Plan's findings on a raw uneven top (hardening DF1235, DF1236): said only where the stock says it
// is uneven and the raw face is still there to cut.
// Spec: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { StockFlatness } from '../library/stock.dto'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import type { PlanWarning } from './checks'
import { plateEtch } from './laser-marks.fixture'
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

describe('a facing of a raw uneven top (DF1235)', () => {
  it.each([undefined, '0.05', '0.1'] as const)('%s: a flat top gives none', async (flatness) => {
    const { s, planId } = await planned({
      facing: '0.1',
      ...(flatness === undefined ? {} : { flatness }),
    })
    expect(found(s, planId)).toEqual([])
  })

  it.each([
    ['0.2', '0.1', '0.2'],
    ['0.5', '0.4', '0.5'],
    // more than 0.5 mm: as much is not enough
    ['uneven', '0.5', '0.6'],
  ] as const)('%s: %s mm is too shallow, %s mm is not', async (flatness, low, enough) => {
    const p = await planned({ flatness, facing: low })
    expect(found(p.s, p.planId)).toMatchObject([
      {
        rule: 'facingShallow',
        severity: 'warning',
        planOperationId: p.op('facing1'),
        params: {
          operation: 'facing1',
          depth: Number(low),
          flatness: flatness === 'uneven' ? 0.5 : Number(flatness),
        },
      },
    ])
    const deeper = await planned({ flatness, facing: enough })
    expect(found(deeper.s, deeper.planId)).toEqual([])
  })

  it('an inch project: the same limits', async () => {
    const { s, planId } = await planned({ flatness: '0.5', facing: '0.01', units: 'inch' })
    const [w] = found(s, planId)
    expect(w).toMatchObject({ rule: 'facingShallow', params: { flatness: 0.5 } })
    expect(w!.params['depth']).toBeCloseTo(0.254, 6)
  })

  it('one that is cut already gives none', async () => {
    const { s, planId } = await planned({ flatness: '0.5', facing: '0.3' })
    expect(found(s, planId)).toHaveLength(1)
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1'] })
    await s.run('project.apply', {})
    expect(found(s, planId)).toEqual([])
  })

  it('a shallow facing under a deeper one gives none', async () => {
    const { s, planId } = await planned({ flatness: '0.5', facing: '0.3', on: 'stock.top' })
    expect(of('facingShallow', s, planId)).toHaveLength(1)
    await s.run('design.facing.add', { partId: s.partId, depth: '0.8' })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId })
    const deep = s
      .plan(planId)
      .setups[0]!.operations.find((o) => o.designOperationIds[0] === 'facing2')!
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: deep.id,
      toolLibraryItemId: s.tools.flat6,
    })
    expect(of('facingShallow', s, planId)).toEqual([])
  })

  // Flat 6's preset: stepdown 1 mm, so up to 1.3 mm passes
  it('the first pass: its depth + the flatness against the stepdown', async () => {
    const first = async (flatness: StockFlatness, facing: string) => {
      const { s, planId } = await planned({ flatness, facing })
      return of('firstPassDeep', s, planId)
    }
    // the floor pass takes the last 0.2 mm: 2.8 mm in three levels
    const [w] = await first('0.5', '3')
    expect(w).toMatchObject({ field: 'stepdown', params: { allowed: 1, flatness: 0.5 } })
    expect(w!.params['first']).toBeCloseTo(2.8 / 3, 9)
    expect(w!.params['reach']).toBeCloseTo(2.8 / 3 + 0.5, 9)
    // one level of 0.9 mm: more than 1.4 mm
    expect(await first('uneven', '1.1')).toMatchObject([{ params: { over: 1 } }])
    // 1.6 mm in two levels of 0.7 mm: 1.2 mm
    expect(await first('0.5', '1.6')).toEqual([])
    expect(await first('0.2', '3')).toEqual([])
    expect(await first('0.5', '0.6')).toEqual([])
  })

  it('names the depth the program cuts first', async () => {
    const { s, planId } = await planned({ flatness: '0.5', facing: '3' })
    const { text } = expectOk(
      await exportPlan(s.d.doc, planId, {
        workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
        toolpaths: createToolpathCache(),
        region2d,
      }),
    )
    const below = [...text.matchAll(/Z(-[\d.]+)/g)].map((m) => Number(m[1]))
    expect(below[0]).toBeCloseTo(-Number(of('firstPassDeep', s, planId)[0]!.params['first']), 2)
  })

  it('a smaller stepdown ends the first pass finding, and the preset still rates it', async () => {
    const { s, planId, op } = await planned({ flatness: '0.5', facing: '3' })
    expect(of('firstPassDeep', s, planId)).toHaveLength(1)
    const planOperationId = op('facing1')
    const pass = s
      .plan(planId)
      .setups[0]!.passes.find((p) => p.type === 'clear' && p.targets[0]!.op === planOperationId)!
    await s.run('plan.operation.update', {
      planId,
      planOperationId,
      passes: [{ id: pass.id, feeds: { overrides: { stepdown: '0.5 mm' } } }],
    })
    expect(of('firstPassDeep', s, planId)).toEqual([])
  })
})

describe('the first pass of any cut that starts on a raw uneven top (DF1332)', () => {
  const RECT = { kind: 'rectangle', length: '30 mm', width: '20 mm', cornerRadius: '4 mm' }
  const at = (x: string) => ({ ...RECT, center: [x, '30 mm'] })
  /** 100 × 60 × 20, no facing: the operations of `add`, each with one end mill. */
  async function cuts(
    add: readonly (readonly [string, object])[],
    flatness?: StockFlatness,
    tool: 'flat4' | 'flat6' = 'flat4',
  ) {
    const services = {
      region2d,
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
      toolpaths: createToolpathCache(),
    }
    const s = await planSetup({ part: false, services })
    const { partId } = s
    if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
    for (const [kind, args] of add) await s.run(`design.${kind}.add`, { partId, ...args })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = () => s.plan(planId).setups.flatMap((x) => x.operations)
    for (const o of ops())
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: o.id,
        toolLibraryItemId: s.tools[tool],
      })
    const deep = () => of('firstPassDeep', s, planId)
    const text = async () => expectOk(await exportPlan(s.d.doc, planId, services)).text
    return { s, partId, planId, ops, deep, text }
  }
  const pocket = (depth: string, x = '30 mm', on = 'stock.top') =>
    ['pocket', { on, shape: at(x), depth }] as const
  const groove = [
    'line',
    {
      on: 'stock.top',
      paths: [{ segment: { start: ['10', '30'], end: ['90', '30'] } }],
      depth: '2',
    },
  ] as const
  const profile = (more: object = {}) =>
    ['profile', { on: 'stock.top', shape: at('50 mm'), side: 'outside', ...more }] as const

  it.each([
    ['a pocket', pocket('3 mm')],
    [
      'a through pocket',
      ['pocket', { on: 'stock.top', shape: at('50 mm'), depth: '20 mm', through: true }],
    ],
    ['a groove', groove],
    ['a blind profile', profile({ depth: '3 mm' })],
    ['a through profile', profile()],
  ] as const)(
    '%s: named, with the depth its program cuts first',
    async (_, add) => {
      const p = await cuts([add], '0.5')
      expect(p.deep()).toMatchObject([
        { severity: 'warning', field: 'stepdown', planOperationId: p.ops()[0]!.id },
      ])
      const { first, reach, more } = p.deep()[0]!.params
      expect(reach).toBeCloseTo(Number(first) + 0.5, 9)
      expect(more).toBeUndefined()
      // the first level that is cut across: the X, Y moves at one Z below the top
      let z = 0
      const level = (await p.text()).split('\n').flatMap((l) => {
        const down = /Z(-?[\d.]+)/.exec(l)
        if (down !== null) z = Number(down[1])
        return down === null && z < 0 && /[XY]/.test(l) ? [z] : []
      })[0]
      expect(level).toBeCloseTo(-Number(first), 2)
      for (const flatness of [undefined, '0.1', '0.2'] as const)
        expect((await cuts([add], flatness)).deep(), String(flatness)).toEqual([])
    },
    60_000,
  )

  it('one for the setup, on the one that is over by most; a smaller stepdown moves it on', async () => {
    // Flat 6's stepdown is 1 mm: 0.9 mm and 1 mm deep at first
    const p = await cuts([pocket('2.7 mm', '25 mm'), pocket('3 mm', '75 mm')], '0.5', 'flat6')
    const id = (d: string) => p.ops().find((o) => o.designOperationIds[0] === d)!.id
    expect(p.deep()).toMatchObject([
      { planOperationId: id('pocket2'), params: { operation: 'pocket2', first: 1, more: 1 } },
    ])
    expect(p.deep()[0]!.message).toContain('1 more operation of the setup too')
    const pass = p.s
      .plan(p.planId)
      .setups[0]!.passes.find((x) => x.type === 'clear' && x.targets[0]!.op === id('pocket2'))!
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: id('pocket2'),
      passes: [{ id: pass.id, feeds: { overrides: { stepdown: '0.5 mm' } } }],
    })
    expect(p.deep()).toMatchObject([{ planOperationId: id('pocket1') }])
    expect(p.deep()[0]!.params['more']).toBeUndefined()
  })

  it('none under a facing, nor once the cut is made', async () => {
    const under = await planned({ flatness: '0.5', facing: '0.6' })
    expect(of('firstPassDeep', under.s, under.planId)).toEqual([])
    const p = await cuts([pocket('3 mm')], '0.5')
    expect(p.deep()).toHaveLength(1)
    await p.s.run('design.part.update', { partId: p.partId, alreadyCut: ['pocket1'] })
    await p.s.run('project.apply', {})
    expect(p.deep()).toEqual([])
  })
})

describe('sizes measured from a raw uneven top (DF1237)', () => {
  const VBIT = {
    type: 'chamferMill',
    name: 'V-bit 90°',
    diameter: len('6'),
    angle: deg('90'),
    tipDiameter: len('0'),
    fluteLength: len('10'),
    overallLength: len('40'),
    fluteCount: num('2'),
    toolMaterial: 'carbide',
    coating: 'none',
  }
  const line = (y: string, depth: string) =>
    ['line', { paths: [{ segment: { start: ['10', y], end: ['90', y] } }], depth }] as const
  const hole = (x: string, more: object) =>
    ['drilling', { center: [x, '20 mm'], diameter: '6 mm', ...more }] as const

  async function made(
    add: readonly (readonly [string, object])[],
    { flatness, facing }: Pick<Shape, 'flatness' | 'facing'>,
    engraver: 'vbit' | 'flat4' = 'vbit',
  ) {
    const s = await planSetup({ part: false, services: { region2d } })
    const { partId } = s
    const vbit = (await s.run('library.tool.add', { values: libraryInput(VBIT) })) as { id: string }
    if (flatness !== undefined) await s.run('design.part.update', { partId, stock: { flatness } })
    if (facing != null) await s.run('design.facing.add', { partId, depth: facing })
    const on = facing == null ? 'stock.top' : 'facing1.floor'
    for (const [kind, args] of add) await s.run(`design.${kind}.add`, { partId, on, ...args })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = (design: string) =>
      s
        .plan(planId)
        .setups.flatMap((x) => x.operations)
        .find((o) => o.designOperationIds.includes(design))!.id
    for (const [kind, args] of add) {
      const same = add.filter(([k]) => k === kind)
      const at = same.findIndex(([, a]) => a === args)
      const design = s.part().operations.filter((o) => o.kind === kind)[at]!.id
      const spot = (args as { bottom?: string }).bottom === 'spot'
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op(design),
        toolLibraryItemId:
          kind === 'line'
            ? engraver === 'vbit'
              ? vbit.id
              : s.tools.flat4
            : spot
              ? vbit.id
              : s.tools.drill6,
      })
    }
    return { s, partId, planId, op }
  }

  it('a V-carve: its width at the least and the most depth; one per setup', async () => {
    const p = await made([line('20 mm', '0.6'), line('40 mm', '0.3')], { flatness: '0.2' })
    const w = of('grooveUneven', p.s, p.planId)
    // the shallower one is off by more for its size
    expect(w).toMatchObject([
      {
        severity: 'warning',
        planOperationId: p.op('line2'),
        params: { operation: 'line2', more: 1 },
      },
    ])
    const { width, least, most } = w[0]!.params
    expect([width, least, most].map((v) => Number(v).toFixed(3))).toEqual([
      '0.600',
      '0.200',
      '1.000',
    ])
  })

  it('a V-carve less deep than the flatness may not be cut at all', async () => {
    const p = await made([line('20 mm', '0.2')], { flatness: 'uneven' })
    const [w] = of('grooveUneven', p.s, p.planId)
    expect(w!.params).toMatchObject({ least: 0, over: 1 })
    expect(w!.message).toContain('not cut at all')
  })

  it('a blind hole: its depth; a through hole and a flat end mill’s groove give none', async () => {
    const p = await made([hole('30 mm', { bottom: 'drillPoint', depth: '5 mm' })], {
      flatness: '0.5',
    })
    expect(of('holeUneven', p.s, p.planId)).toMatchObject([
      { planOperationId: p.op('drill1'), params: { depth: 5, least: 4.5, most: 5.5 } },
    ])
    const through = await made([hole('30 mm', {})], { flatness: '0.5' })
    expect(of('holeUneven', through.s, through.planId)).toEqual([])
    const flat = await made([line('20 mm', '0.3')], { flatness: '0.5' }, 'flat4')
    expect(of('grooveUneven', flat.s, flat.planId)).toEqual([])
  })

  it('none on a flat or unknown stock, under a facing, nor once cut', async () => {
    const add = [line('40 mm', '0.3'), hole('30 mm', { bottom: 'drillPoint', depth: '5 mm' })]
    for (const shape of [{}, { flatness: '0.1' }, { flatness: '0.5', facing: '1' }] as const) {
      const p = await made(add, shape)
      expect(found(p.s, p.planId).filter((w) => /Uneven$/.test(w.rule ?? ''))).toEqual([])
    }
    const p = await made(add, { flatness: '0.5' })
    expect(found(p.s, p.planId).filter((w) => /Uneven$/.test(w.rule ?? ''))).toHaveLength(2)
    await p.s.run('design.part.update', { partId: p.partId, alreadyCut: ['line1', 'drill1'] })
    await p.s.run('project.apply', {})
    expect(found(p.s, p.planId).filter((w) => /Uneven$/.test(w.rule ?? ''))).toEqual([])
  })

  it('the laser on the raw top: a note, none on a flat stock', async () => {
    const etch = async (flatness?: StockFlatness) => {
      const p = await plateEtch({ services: { region2d } })
      if (flatness !== undefined) {
        await p.s.run('design.part.update', { partId: p.s.partId, stock: { flatness } })
        await p.s.run('project.apply', {})
      }
      return of('laserUneven', p.s, p.planId)
    }
    expect(await etch('0.5')).toMatchObject([{ severity: 'info', params: { flatness: 0.5 } }])
    expect(await etch()).toEqual([])
  })
})
