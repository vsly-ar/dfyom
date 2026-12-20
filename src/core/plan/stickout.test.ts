// The stickout of each tool in a plan (hardening DF945 TS2): set, else recommended over all its
// operations in every setup. The clearances are judged by the independent G-code oracle.
// Spec: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { flat6, planSetup, type PlanSetup } from './plan.fixture'
import { toolStickout } from './stickout'
import { gcodeClearance, type OracleBox } from './workholding/gcode-oracle.testing'

const region2d = nodeRegion2d()
const services = () => ({
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
  region2d,
})

interface Pocket {
  readonly at: readonly [number, number]
  readonly size: readonly [number, number]
  readonly depth: number
  readonly on?: string
}

interface Case {
  readonly pockets: readonly Pocket[]
  readonly tool?: object
  /** Through holes (x, y, Ø), bored by the same end mill. */
  readonly holes?: readonly (readonly [number, number, number])[]
  readonly holder?: object | null
  readonly items?: readonly object[]
}

const STOCK = { length: 200, width: 120, thickness: 40 }

/** The 1/8″ end mill of the proposal's worked example. */
const EIGHTH = {
  ...flat6(),
  name: 'Eighth',
  diameter: len('3.175'),
  shankDiameter: len('3.175'),
  fluteLength: len('12.7'),
  overallLength: len('38.1'),
}

async function planned(c: Case) {
  const s = await planSetup({
    part: false,
    services: services(),
    stock: {
      name: 'Oak',
      shape: 'block',
      length: String(STOCK.length),
      width: String(STOCK.width),
      thickness: String(STOCK.thickness),
      material: { name: 'Oak', class: 'hardwood' },
    },
  })
  for (const p of c.pockets)
    await s.run('design.pocket.add', {
      partId: s.partId,
      ...(p.on === undefined ? {} : { on: p.on }),
      shape: {
        kind: 'rectangle',
        center: p.at.map(String),
        length: String(p.size[0]),
        width: String(p.size[1]),
        cornerRadius: '4',
      },
      depth: String(p.depth),
      floorRadius: '0',
    })
  for (const [x, y, diameter] of c.holes ?? [])
    await s.run('design.drilling.add', {
      partId: s.partId,
      center: [String(x), String(y)],
      diameter: String(diameter),
    })
  const holes = s.part().operations.flatMap((o) => (o.kind === 'drilling' ? [o.id] : []))
  await s.run('project.apply', {})
  const { kind: _, ...m } = machineValues()
  const holder = c.holder === undefined ? { preset: 'er11' } : c.holder
  const machine = (await s.run('library.machine.add', {
    values: {
      ...libraryInput({ ...m, name: 'Router' }),
      ...(holder === null ? {} : { holder }),
    },
  })) as { id: string }
  const tool = (await s.run('library.tool.add', {
    values: libraryInput(c.tool ?? { ...flat6(), name: 'Mill' }),
  })) as { id: string }
  const planId = await s.create({ machineLibraryItemId: machine.id })
  for (const setup of s.plan(planId).setups)
    for (const op of setup.operations)
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: op.id,
        toolLibraryItemId: tool.id,
      })
  if (c.items !== undefined) await clamp(s, planId, c.items)
  return { s, planId, holes, ...reads(s, planId) }
}

const clamp = (s: PlanSetup, planId: string, items: readonly object[]) =>
  s.run('plan.workholding.set', { planId, setupId: s.plan(planId).setups[0]!.id, items })

function reads(s: PlanSetup, planId: string) {
  const ops = () => s.plan(planId).setups.flatMap((x) => x.operations)
  const stickout = () =>
    toolStickout(expectOk(loadPlan(s.d.doc, planId, 'test')), ops()[0]!.tool!, region2d).unwrap()
  const hashes = () =>
    expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d)).map((i) => i.inputHash)
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const generate = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
  }
  return { ops, stickout, hashes, warnings, generate }
}

/** A toe clamp on the left edge, its grip 10 mm onto the stock. */
const toe = (at: number, top: number) => ({
  kind: 'toeClamp',
  edge: 'uMin',
  at: String(at),
  width: '28',
  grip: '10',
  reach: '18',
  top: String(top),
})

describe('the recommended stickout of a tool (DF945)', () => {
  it('the worked example: 1/8″ in an ER11 with a 25 mm bore', async () => {
    const holder = { preset: 'er11', colletDepth: '25' }
    const shallow = await planned({
      tool: EIGHTH,
      holder,
      pockets: [{ at: [100, 60], size: [20, 20], depth: 6 }],
    })
    expect(shallow.stickout()).toMatchObject({ stickout: 14, limit: 'min', source: 'recommended' })
    const deep = await planned({
      tool: EIGHTH,
      holder,
      pockets: [{ at: [100, 60], size: [60, 60], depth: 26 }],
    })
    expect(deep.stickout()).toMatchObject({ stickout: 28.5, limit: 'max', need: { needed: 31 } })
  })

  it('one number over every setup: the deepest cut decides in both', async () => {
    const p = await planned({
      holder: null,
      pockets: [
        { at: [60, 60], size: [20, 20], depth: 4 },
        { at: [140, 60], size: [20, 20], depth: 24, on: 'stock.bottom' },
      ],
    })
    expect(p.s.plan(p.planId).setups).toHaveLength(2)
    expect(p.stickout()).toMatchObject({ stickout: 29, need: { needed: 29 } })
    const inputs = expectOk(planOperationInputs(p.s.d.doc, p.planId, undefined, region2d))
    expect(inputs.map((i) => i.stickout)).toEqual([29, 29])
  })

  it('a set one is the tool’s in the whole plan; null returns to the recommended one', async () => {
    const p = await planned({
      holder: null,
      pockets: [
        { at: [60, 60], size: [20, 20], depth: 4 },
        { at: [140, 60], size: [20, 20], depth: 24, on: 'stock.bottom' },
      ],
    })
    const set = (i: number, stickout: string | null) =>
      p.s.run('plan.operation.update', {
        planId: p.planId,
        planOperationId: p.ops()[i]!.id,
        stickout,
      })
    const before = p.hashes()
    await set(0, '35')
    expect(p.ops().map((o) => o.stickout?.source)).toEqual(['35', '35'])
    expect(p.stickout()).toMatchObject({ stickout: 35, source: 'set', recommended: 29, reach: 35 })
    expect(p.hashes()).not.toEqual(before)
    await set(1, null)
    expect(p.ops().map((o) => o.stickout)).toEqual([undefined, undefined])
    expect(p.stickout()).toMatchObject({ stickout: 29, source: 'recommended' })
    expect(p.hashes()).toEqual(before)
  })

  it('generating never changes it, with clamps under the nut', async () => {
    const p = await planned({
      pockets: [
        { at: [35, 50], size: [38, 40], depth: 6 },
        { at: [150, 60], size: [30, 30], depth: 12 },
      ],
      items: [toe(50, 25)],
    })
    const before = p.stickout()
    const hashes = p.hashes()
    expect(before).toMatchObject({ stickout: 36, need: { cause: { kind: 'workholding' } } })
    await p.generate()
    expect(p.stickout()).toEqual(before)
    expect(p.hashes()).toEqual(hashes)
  })

  it('a clamp or a later operation changes another one’s hash only with the rounded number', async () => {
    const p = await planned({
      tool: { ...flat6(), name: 'Long', overallLength: len('80') },
      pockets: [{ at: [35, 50], size: [38, 40], depth: 6 }],
      holes: [
        [150, 60, 10],
        [150, 90, 9],
      ],
      items: [toe(50, 25)],
    })
    // the clearance height set: else it follows the clamp and is in every hash
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.s.plan(p.planId).setups[0]!.id,
      clearanceHeight: '60',
    })
    // the first hole: nothing of the clamp, nor of the second hole, is in its inputs
    const hole = p.ops().findIndex((o) => o.designOperationIds.includes(p.holes[0]!))
    const last = p.ops().find((o) => o.designOperationIds.includes(p.holes[1]!))!
    const state = () => ({ stickout: p.stickout().stickout, hash: p.hashes()[hole]! })
    const first = state()
    expect(first.stickout).toBe(46) // through the 40 mm stock + 0.5 + 5
    const breakthrough = (v: string) =>
      p.s.run('plan.operation.update', {
        planId: p.planId,
        planOperationId: last.id,
        passes: [{ params: { breakthrough: v } }],
      })
    await breakthrough('0.9')
    expect(state()).toEqual(first)
    await breakthrough('1.2')
    expect(state().stickout).toBe(47)
    expect(state().hash).not.toBe(first.hash)
    await breakthrough('0.9')
    // a clamp under the nut: top + 6 + 5
    const raise = (top: number) => clamp(p.s, p.planId, [toe(50, top)])
    await raise(34.6)
    expect(state()).toEqual(first)
    await raise(36)
    expect(state().stickout).toBe(47)
    expect(state().hash).not.toBe(first.hash)
    await raise(25)
    expect(state()).toEqual(first)
  })

  it('feeds count with the recommended stickout: a long one derates the stepdown', async () => {
    const p = await planned({
      holder: null,
      tool: { ...EIGHTH, presets: [] },
      pockets: [{ at: [100, 60], size: [60, 60], depth: 26 }],
    })
    const { operations } = p.s.query('plan.operation.list', { planId: p.planId }) as {
      operations: { why?: { factor: string }[] }[]
    }
    // 28.5 mm = 9 × D, with no stickout entered anywhere
    expect((operations[0]!.why ?? []).map((w) => w.factor)).toContain('Long stickout')
  })
})

describe('the checks around it (DF945)', () => {
  const stickoutRules = (w: PlanWarning[]) =>
    w.filter((f) => f.field === 'stickout' || f.rule === 'reach').map((f) => [f.severity, f.rule])

  it('removed: nothing about a short, a long or an unchecked stickout', async () => {
    const p = await planned({ pockets: [{ at: [100, 60], size: [40, 40], depth: 10 }] })
    expect(stickoutRules(p.warnings())).toEqual([])
    const set = (stickout: string) =>
      p.s.run('plan.operation.update', {
        planId: p.planId,
        planOperationId: p.ops()[0]!.id,
        stickout,
      })
    // 2 mm over the stock (shortStickout), then far out (longStickout, feeds.stickoutDepth)
    await set('12')
    expect(stickoutRules(p.warnings())).toEqual([])
    await set('55')
    await p.generate()
    expect(stickoutRules(p.warnings())).toEqual([])
    expect(p.warnings().map((w) => w.code)).not.toContain('feeds.stickoutDepth')
  })

  it('kept: a cut past the max, or past a set stickout, is an error without a holder', async () => {
    const p = await planned({
      tool: EIGHTH,
      holder: null,
      pockets: [{ at: [100, 60], size: [60, 60], depth: 31 }],
    })
    const reach = () => p.warnings().filter((w) => w.rule === 'reach')
    expect(reach()).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining('the cut is 31 mm deep, Eighth reaches 28.5 mm'),
      }),
    ])
    const ok = await planned({
      holder: null,
      pockets: [{ at: [100, 60], size: [60, 60], depth: 20 }],
    })
    expect(ok.warnings().filter((w) => w.rule === 'reach')).toEqual([])
    await ok.s.run('plan.operation.update', {
      planId: ok.planId,
      planOperationId: ok.ops()[0]!.id,
      stickout: '18',
    })
    expect(ok.warnings().filter((w) => w.rule === 'reach')).toEqual([
      expect.objectContaining({ severity: 'error', params: { depth: 20, reach: 18 } }),
    ])
  })

  it('kept: with a holder, a cut past the max is the nut in the stock', async () => {
    const p = await planned({
      tool: EIGHTH,
      pockets: [{ at: [100, 60], size: [16, 16], depth: 31 }],
    })
    await p.generate()
    expect(p.warnings().filter((w) => w.rule === 'holderStock')).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining('the tool goes at most 28.5 mm out: use a longer tool'),
      }),
    ])
  })
})

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number) {
  let a = seed
  return (from: number, to: number) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.round(from + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (to - from))
  }
}

describe('property: at the recommended stickout no holder hit on stock or clamps', () => {
  const HOLDERS = [{ preset: 'er11' }, { preset: 'er20' }]
  const seeds = Array.from({ length: 16 }, (_, i) => i + 1)

  it.each(seeds)('seed %i', async (seed) => {
    const r = random(seed)
    const { preset } = HOLDERS[r(0, 1)]!
    const top = r(5, 25)
    const at = r(20, 100)
    const pockets = [0, 1].map((i) => ({
      at: [r(30, 60) + i * 100, r(35, 85)] as const,
      size: [r(16, 36), r(16, 50)] as const,
      depth: r(2, 24),
    }))
    const p = await planned({ holder: { preset }, pockets, items: [toe(at, top)] })
    const s = p.stickout()
    await p.generate()
    const hits = p
      .warnings()
      .filter(
        (w) =>
          w.rule === 'holderStock' ||
          (w.code === 'plan.workholding.collision' && w.params['kind'] === 'holder'),
      )
    if (s.limit === 'max') {
      // the only excuse: the tool cannot go as far out as the cut needs
      expect(s.need.needed).toBeGreaterThan(s.stickout)
      return
    }
    expect(s.stickout).toBeGreaterThanOrEqual(s.need.needed)
    expect(hits).toEqual([])
    const errors = p.warnings().filter((w) => w.severity === 'error')
    // the tool itself on a clamp is no business of the stickout
    if (errors.length > 0) return
    const machine = expectOk(loadPlan(p.s.d.doc, p.planId, 'test')).machine.unwrap()
    const h = machine.holder.unwrap()
    const text = withoutAppVersion(expectOk(await exportPlan(p.s.d.doc, p.planId, services())).text)
    const boxes: OracleBox[] = [{ x: [-18, 10], y: [at - 14, at + 14], top }]
    const gap = gcodeClearance(text, boxes, [
      { radius: h.nutDiameter.canonical / 2, above: s.stickout },
      { radius: h.bodyDiameter.canonical / 2, above: s.stickout + h.nutLength.canonical },
    ])
    expect(gap).toBeGreaterThanOrEqual(2 - 0.011)
  })
})
