// @module-tag heavy
// Spec: docs/modes/alignment.md § Holes clear of the cuts (DF812).
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createInProcessWorkers } from '../commands/jobs'
import { createToolpathCache } from '../toolpath/cache'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { pinHoleFindings } from './pin-holes'
import { cutterGaps } from './pin-holes.testing'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()
const services = () => ({ workers: createInProcessWorkers(), toolpaths: createToolpathCache() })

const vbit = () => ({
  name: 'V-bit 90',
  type: 'chamferMill' as const,
  diameter: len('6'),
  angle: deg('90'),
  fluteLength: len('8'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
})

const block = (length: string, width: string, thickness: string) => ({
  name: 'Block',
  shape: 'block' as const,
  length,
  width,
  thickness,
  material: { name: 'Birch', class: 'sheetGood' as const },
})

const rect = (c: [string, string], l: string, w: string, r: string) => ({
  kind: 'rectangle' as const,
  center: c,
  length: l,
  width: w,
  cornerRadius: r,
})

interface AidResult {
  planOperationIds: string[]
  findings: { rule: string; message: string; planOperationId?: string }[]
}
interface Warning {
  code: string
  rule: string
  severity: string
  message: string
  planOperationId?: string
  params: Record<string, unknown>
}
const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: Warning[] }).warnings

/** The research's part 4: 160 × 110 × 18, pockets on both sides, its outline with a 6.35 slot. */
async function twoSided(on: 'stock.top' | 'stock.bottom' = 'stock.top') {
  const s = await planSetup({ part: false, stock: block('160', '110', '18') })
  const { partId } = s
  await s.run('design.pocket.add', {
    partId,
    shape: rect(['80', '55'], '110', '60', '6'),
    depth: '6',
  })
  await s.run('design.pocket.add', {
    partId,
    on: 'stock.bottom',
    shape: rect(['80', '55'], '90', '40', '6'),
    depth: '5',
  })
  await s.run('design.profile.add', {
    partId,
    on,
    shape: rect(['80', '55'], '130', '80', '10'),
    side: 'outside',
    slotWidth: '6.35',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

/** Two holes by hand in Bottom, at `x` from each end of the flip axis; Top aligns on them. */
async function byHand(s: PlanSetup, planId: string, x: number, align = true) {
  const [first, second] = s.plan(planId).setups
  const ids: string[] = []
  for (const at of [x, 160 - x]) {
    const r = (await s.run('plan.aid.set', {
      planId,
      setupId: first!.id,
      ...(align ? { forSetupId: second!.id } : {}),
      aid: { kind: 'registrationHole', center: [String(at), '55'], diameter: '6' },
    })) as AidResult
    ids.push(...r.planOperationIds)
  }
  return ids
}
const aidRules = (s: PlanSetup, planId: string) =>
  warnings(s, planId)
    .filter((w) => ['pinInCut', 'holeInCut', 'pinHeight'].includes(w.rule))
    .map((w) => [w.rule, w.severity, w.planOperationId])
const opOf = (s: PlanSetup, planId: string, designId: string) =>
  s
    .plan(planId)
    .setups.flatMap((x) => x.operations)
    .find((o) => o.designOperationIds.includes(designId))!.id

describe('registration holes clear of the cuts (DF812)', () => {
  it('the helper keeps both holes 1 mm clear of the outline slot, cut on either side', async () => {
    for (const on of ['stock.top', 'stock.bottom'] as const)
      for (const holesAt of ['axis', 'corners'] as const) {
        const { s, planId } = await twoSided(on)
        const [first, second] = s.plan(planId).setups
        await s.run('plan.aid.set', {
          planId,
          setupId: first!.id,
          forSetupId: second!.id,
          place: 'holes',
          holesAt,
          aid: { diameter: '6' },
        })
        const gaps = cutterGaps(s, planId)
        expect(gaps.length).toBeGreaterThan(0)
        for (const g of gaps)
          expect(g.gap, JSON.stringify({ on, holesAt, g })).toBeGreaterThan(4 - 1e-3)
        expect(aidRules(s, planId)).toEqual([])
      }
  })

  it('a cut through a standing dowel is an error that blocks only that setup', async () => {
    const { s, planId } = await twoSided()
    // the slot runs 8.65 to 15 mm from the edge
    const holes = await byHand(s, planId, 11.8)
    const outline = opOf(s, planId, 'profile1')
    expect(cutterGaps(s, planId).some((g) => g.z !== undefined && g.z < -12)).toBe(true)
    expect(aidRules(s, planId)).toEqual([
      ['pinInCut', 'error', outline],
      ['pinInCut', 'error', outline],
    ])
    const [first, second] = s.plan(planId).setups
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    expect(pinHoleFindings(plan, undefined, first!.id)).toEqual([])
    expect(pinHoleFindings(plan, undefined, second!.id)).toHaveLength(2)
    // toolpaths still generate; the export of Top is refused, naming the cut
    expectOk(planOperationInputs(s.d.doc, planId, [outline]))
    const refused = expectErrCode(
      await exportPlan(s.d.doc, planId, services(), { setupId: second!.id }),
      'plan.check',
    )
    expect(refused.issues?.map((i) => [i.path[0], i.rule])).toEqual([
      [outline, 'plan.aid'],
      [outline, 'plan.aid'],
    ])
    // moved clear: nothing left
    for (const [k, id] of holes.entries())
      await s.run('plan.aid.set', {
        planId,
        planOperationId: id,
        aid: { center: [k === 0 ? '4.5' : '155.5', '55'] },
      })
    expect(aidRules(s, planId)).toEqual([])
    // a later design edit widens the slot into them
    await s.run('design.profile.update', {
      partId: s.partId,
      operationId: 'profile1',
      slotWidth: '9',
    })
    await s.run('plan.rebuild', { planId })
    expect(aidRules(s, planId).map((r) => r[0])).toEqual(['pinInCut', 'pinInCut'])
  })

  it('is a warning while no dowel stands there, and within 1 mm of the cut', async () => {
    const free = await twoSided()
    const ids = await byHand(free.s, free.planId, 11.8, false)
    expect(new Set(aidRules(free.s, free.planId))).toEqual(
      new Set(ids.map((id) => ['holeInCut', 'warning', id])),
    )
    const near = await twoSided()
    const [a, b] = await byHand(near.s, near.planId, 5.15)
    const found = warnings(near.s, near.planId).filter((w) => w.rule === 'holeInCut')
    expect(new Set(found.map((w) => [w.planOperationId, w.severity, w.params['gap']]))).toEqual(
      new Set([
        [a, 'warning', 0.5],
        [b, 'warning', 0.5],
      ]),
    )
  })

  it('only a hole the setup aligns on holds a dowel', async () => {
    const { s, planId } = await twoSided()
    const [used] = await byHand(s, planId, 11.8)
    const at = { aid: { kind: 'registrationHole', center: ['80', '11.8'], diameter: '6' } }
    const setupId = s.plan(planId).setups[0]!.id
    const spare = (await s.run('plan.aid.set', { planId, setupId, ...at })) as AidResult
    const rules = (id: string) =>
      warnings(s, planId)
        .filter((w) => (w.params['aidId'] ?? w.planOperationId) === id)
        .filter((w) => ['pinInCut', 'holeInCut'].includes(w.rule))
        .map((w) => w.rule)
    expect(rules(used!)).toEqual(['pinInCut'])
    expect(rules(spare.planOperationIds[0]!)).toEqual(['holeInCut'])
  })

  it('the setup that drills the hole has no dowel in it yet: its own cut warns', async () => {
    const { s, planId } = await twoSided('stock.bottom')
    await byHand(s, planId, 11.8)
    expect(new Set(aidRules(s, planId).map((r) => `${r[0]} ${r[1]}`))).toEqual(
      new Set(['holeInCut warning']),
    )
  })

  it('names the highest dowel under a facing and under a blind cut', async () => {
    const { s, planId } = await twoSided()
    const { partId } = s
    await s.run('design.facing.add', { partId, on: 'stock.bottom', depth: '1' })
    await s.run('design.facing.add', { partId, on: 'stock.top', depth: '0.5' })
    await s.run('design.pocket.add', {
      partId,
      shape: rect(['4', '55'], '8', '20', '3'),
      depth: '3',
    })
    await s.run('plan.rebuild', { planId })
    await byHand(s, planId, 4.5)
    const height = (rule: string) =>
      warnings(s, planId)
        .filter((w) => w.rule === rule)
        .map((w) => [w.severity, w.params['height']])
    // 18 mm less 1 mm off the underside, less 0.5 mm of facing
    expect(height('pinHeight')).toEqual([
      ['info', 16.5],
      ['info', 16.5],
    ])
    const [blind] = height('holeInCut')
    expect(blind![0]).toBe('warning')
    expect(blind![1]).toBeLessThanOrEqual(14)
    expect(blind![1]).toBeGreaterThan(13)
  })

  it('refuses when no place is clear, and adds nothing', async () => {
    const s = await planSetup()
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const before = s.plan(planId)
    const [first, second] = before.setups
    for (const holesAt of ['axis', 'corners']) {
      const e = await s.failWith(
        'plan.aid.set',
        { planId, setupId: first!.id, forSetupId: second!.id, place: 'holes', holesAt },
        'plan.aid',
      )
      expect(e.issues?.[0]?.rule).toBe('noClearSpot')
      expect(e.message).toMatch(/two Ø[\d.]+ mm registration holes clear of the part/)
    }
    expect(s.plan(planId)).toBe(before)
  })

  it('keeps off the cuts of a side setup', async () => {
    const { s, planId: _ } = await twoSided()
    const { partId } = s
    // a blind hole from the left side, 12 mm deep at the flip axis
    await s.run('design.drilling.add', {
      partId,
      on: 'stock.side[3]',
      center: ['55', '9'],
      diameter: '6',
      bottom: 'flat',
      depth: '7',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setups = s.plan(planId).setups
    expect(setups.map((x) => x.name)).toContain('Left')
    const e = await s.failWith(
      'plan.aid.set',
      {
        planId,
        setupId: setups.find((x) => x.name === 'Bottom')!.id,
        place: 'holes',
        holesAt: 'axis',
        aid: { diameter: '6' },
      },
      'plan.aid',
    )
    expect(e.issues?.[0]?.rule).toBe('noClearSpot')
  })
})

/** A small deterministic random source (mulberry32). */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('sweep: no helper hole within 1 mm of a cutter (DF812)', () => {
  it('over parts, flips, turns and diameters, read off the toolpaths', async () => {
    const port = nodeRegion2d()
    let placed = 0
    let refused = 0
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = random(seed)
      const between = (lo: number, hi: number) => Math.round((lo + rnd() * (hi - lo)) * 4) / 4
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
      const [L, W] = [between(100, 200), between(80, 140)]
      const s = await planSetup({
        part: false,
        stock: block(String(L), String(W), '18'),
        services: { region2d: port },
      })
      const { partId } = s
      const faces = ['stock.top', 'stock.bottom'] as const
      const waste = between(12, 24)
      const c: [string, string] = [String(L / 2), String(W / 2)]
      const round = rnd() < 0.3
      const size = Math.min(L, W) - 2 * waste
      await s.run('design.pocket.add', {
        partId,
        on: 'stock.bottom',
        shape: rect(c, '20', '20', '4'),
        depth: '4',
      })
      await s.run('design.pocket.add', { partId, shape: rect(c, '24', '16', '4'), depth: '5' })
      // a pocket in the waste, off one end of an axis
      if (rnd() < 0.5)
        await s.run('design.pocket.add', {
          partId,
          on: pick(faces),
          shape: rect([String(between(2, 12)), String(W / 2 + between(-8, 8))], '8', '12', '3.5'),
          depth: '3',
        })
      await s.run('design.profile.add', {
        partId,
        on: pick(faces),
        shape: round
          ? { kind: 'circle', center: c, diameter: String(size) }
          : rect(c, String(L - 2 * waste), String(W - 2 * waste), String(between(0, 10))),
        side: 'outside',
        slotWidth: String(pick([4.5, 6, 6.35])),
      })
      await s.run('project.apply', {})
      const planId = await s.create({ machineLibraryItemId: s.machineId })
      if (rnd() < 0.4)
        await s.run('plan.setup.update', {
          planId,
          setupId: s.plan(planId).setups[1]!.id,
          rotation: pick([90, 180, 270]),
        })
      if (rnd() < 0.4)
        await s.run('plan.setup.move', {
          planId,
          setupId: s.plan(planId).setups[1]!.id,
          toIndex: 0,
        })
      const [first, second] = s.plan(planId).setups
      const r = await s.d.dispatch(
        'plan.aid.set',
        {
          planId,
          setupId: first!.id,
          forSetupId: second!.id,
          place: 'holes',
          holesAt: pick(['axis', 'corners']),
          aid: { diameter: String(pick([4.2, 6, 6.2, 8])) },
        },
        ui,
      )
      if (r.isErr()) {
        expect(r.unwrapErr().issues?.[0]?.rule, `seed ${seed}`).toBe('noClearSpot')
        refused++
        continue
      }
      placed++
      const radius = s.plan(planId).setups[0]!.operations.find((o) => o.aid !== undefined)!.aid!
      const R = 'diameter' in radius ? radius.diameter / 2 : 0
      for (const g of cutterGaps(s, planId, port))
        expect(g.gap, `seed ${seed} ${JSON.stringify(g)}`).toBeGreaterThan(R + 1 - 1e-2)
      expect(aidRules(s, planId), `seed ${seed}`).toEqual([])
    }
    expect(placed).toBeGreaterThan(25)
    expect(refused).toBeGreaterThan(0)
    // a sweep over whole toolpaths: up to 60 s in a full run
  }, 180_000)
})

describe('sweep: every hole a cutter reaches has its finding (DF812)', () => {
  it('over every kind of cut, holes on a grid, read off the toolpaths', async () => {
    const port = nodeRegion2d()
    const s = await planSetup({
      part: false,
      stock: block('200', '140', '18'),
      services: { region2d: port },
    })
    const { partId } = s
    await s.run('library.tool.add', { values: libraryInput(vbit()) })
    const on = 'stock.bottom'
    await s.run('design.profile.add', {
      partId,
      shape: rect(['100', '70'], '130', '80', '10'),
      side: 'outside',
      slotWidth: '6.35',
    })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'circle', center: ['100', '70'], diameter: '40' },
      side: 'inside',
      slotWidth: '6',
    })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'circle', center: ['20', '25'], diameter: '20' },
      side: 'on',
      slotWidth: '6',
      depth: '4',
    })
    await s.run('design.pocket.add', {
      partId,
      on,
      shape: rect(['20', '110'], '20', '30', '5'),
      depth: '5',
    })
    await s.run('design.drilling.add', { partId, center: ['185', '20'], diameter: '6' })
    await s.run('design.line.add', {
      partId,
      on,
      paths: [{ segment: { start: ['160', '10'], end: ['190', '60'] } }],
      depth: '1.5',
    })
    await s.run('design.chamfer.add', { partId, edgeOf: 'profile1', width: '1' })
    await s.run('design.chamfer.add', { partId, edgeOf: 'profile2', width: '1' })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: opOf(s, planId, s.part().operations.find((o) => o.kind === 'drilling')!.id),
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
    const [first, second] = s.plan(planId).setups
    const rnd = random(7)
    // an alignment list holds 16 points, so most holes have no dowel
    for (let n = 0; n < 120; n++)
      await s.run('plan.aid.set', {
        planId,
        setupId: first!.id,
        ...(n < 16 ? { forSetupId: second!.id } : {}),
        aid: {
          kind: 'registrationHole',
          center: [
            String(4 + Math.round(rnd() * 1920) / 10),
            String(4 + Math.round(rnd() * 1320) / 10),
          ],
          diameter: '6',
        },
      })
    const found = warnings(s, planId).filter((w) => ['pinInCut', 'holeInCut'].includes(w.rule))
    const gaps = cutterGaps(s, planId, port)
    expect(new Set(gaps.map((g) => g.kind))).toEqual(
      new Set(['profile', 'pocket', 'drilling', 'line', 'chamfer']),
    )
    let reached = 0
    const holes = [...new Set(gaps.map((g) => g.hole))]
    for (const hole of holes)
      for (const setup of [first!, second!]) {
        const mine = gaps.filter((g) => g.hole === hole && g.setup === setup.name)
        const gap = Math.min(...mine.map((g) => g.gap)) - 3
        const has = found.filter(
          (w) => (w.params['aidId'] ?? '') === hole && w.params['setupId'] === setup.id,
        )
        const by = mine.reduce((a, b) => (b.gap < a.gap ? b : a))
        const hit = s.plan(planId).setups[0]!.operations.find((o) => o.id === hole)!.aid
        const at = JSON.stringify({ hole, setup: setup.name, gap, by, hit })
        if (gap < 1 - 0.02) expect(has.length, at).toBeGreaterThan(0)
        // a profile's slot is the cut even where its tool leaves tabs or a finishing allowance
        if (gap > 1 + 0.1)
          expect(
            has.map((w) => w.message),
            at,
          ).toEqual([])
        if (gap < 1) reached++
      }
    expect(reached).toBeGreaterThan(30)
    expect(found.some((w) => w.rule === 'pinInCut')).toBe(true)
    // a sweep over whole toolpaths: up to 60 s in a full run
  }, 180_000)
})

describe('overlap holes of tiles (DF812)', () => {
  it('stay clear of the outline slot', async () => {
    const s = await planSetup({ part: false, stock: block('900', '110', '18') })
    const { partId } = s
    await s.run('design.profile.add', {
      partId,
      shape: rect(['450', '55'], '868', '78', '8'),
      side: 'outside',
      slotWidth: '6',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    await s.run('plan.setup.update', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      tiling: { aids: 'holes' },
    })
    const holes = s.plan(planId).setups.flatMap((x) => x.operations.filter((o) => o.aid))
    expect(holes.length).toBeGreaterThanOrEqual(2)
    for (const g of cutterGaps(s, planId)) expect(g.gap).toBeGreaterThan(3.1 + 1 - 1e-3)
    expect(aidRules(s, planId)).toEqual([])
  })
})
