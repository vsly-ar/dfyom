// @module-tag heavy
// DF811: tabs that merge on the tool path. The truth is read off the real toolpaths: in which gaps
// between neighbouring tabs the cutter, on the pass along the part's edge, reaches the stock's
// bottom (a pass further out in a wide slot leaves a lip on the part).
// Doc: docs/modes/design.md#tabs-that-merge-df811
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { Ok } from '../../shared/result'
import { toGeometryInput } from '../design/geometry-input'
import { chainLength, closestOnChains } from '../geometry/2d/measure'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { elementLength, type Loop } from '../geometry/2d/model'
import type { OperationGeometry, Vec2, Vec3 } from '../geometry/model'
import { profileChain } from '../geometry/outline'
import { resolveProfileTabs } from '../geometry/tab-hold'
import { len, libraryInput } from '../library/library.fixture'
import { toGeneratorInputs } from '../toolpath/inputs'
import { generateRequest } from '../toolpath/request'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { flat6, planSetup, type PlanSetup } from './plan.fixture'

const port = nodeRegion2d()
const T = 8

/** Distance along `chain` of the loop point nearest to `p`. */
function along(chain: Loop, p: Vec2): number {
  const c = closestOnChains([chain], p)!
  const before = chain.elements.slice(0, c.element).reduce((x, e) => x + elementLength(e), 0)
  const e = chain.elements[c.element]!
  if (e.kind === 'line') return before + Math.hypot(c.point[0] - e.a[0], c.point[1] - e.a[1])
  const ang = (q: Vec2) => Math.atan2(q[1] - e.centre[1], q[0] - e.centre[0])
  const r = Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1])
  const d = e.ccw ? ang(c.point) - ang(e.a) : ang(e.a) - ang(c.point)
  const turn = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  return before + (turn * r > elementLength(e) + 1e-6 ? 0 : turn * r)
}

interface Truth {
  readonly tabs: number
  /** Gaps between neighbouring tabs the cutter never reaches the stock's bottom in. */
  readonly merged: number
  readonly lowest: number
}

/** Read off the profile's real toolpath. */
function truth(s: PlanSetup, planId: string): Truth {
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  const g = expectOk(toGeometryInput(plan.part, plan.stock, port))
  const op = g.operations.find((o) => o.kind === 'profile') as Extract<
    OperationGeometry,
    { kind: 'profile' }
  >
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, undefined, port))
  const path = expectOk(
    generateRequest(expectOk(toGeneratorInputs(input!, port)), undefined, () => Ok(port)),
  )
  const { chain } = profileChain(op)
  const length = chainLength(chain)
  const centres = resolveProfileTabs(op, g.stock)
    .centres.map((c) => ((c % length) + length) % length)
    .sort((a, b) => a - b)
  const R = input!.tool.diameter.canonical / 2
  const reached = new Set<number>()
  let lowest = 0
  const visit = (p: Vec3) => {
    if (p[2] > -T + 1e-6) return
    const off = closestOnChains([chain], [p[0], p[1]])!.distance
    if (off > R + 0.02) return
    const at = along(chain, [p[0], p[1]])
    const i = centres.findIndex((c) => c > at)
    reached.add(i <= 0 ? centres.length - 1 : i - 1)
  }
  let from: Vec3 | undefined
  for (const m of path.passes.flatMap((p) => p.moves)) {
    if (m.kind === 'drill') continue
    if (from !== undefined && Math.min(from[2], m.to[2]) <= -T + 1e-6)
      for (let k = 0; k <= 60; k++) visit(pointOn(from, m, k / 60))
    lowest = Math.min(lowest, m.to[2])
    from = m.to
  }
  return { tabs: centres.length, merged: centres.length - reached.size, lowest }
}

type Moved = { kind: string; to: Vec3; center?: Vec2; cw?: boolean }
function pointOn(a: Vec3, m: Moved, u: number): Vec3 {
  const z = a[2] + (m.to[2] - a[2]) * u
  if (m.kind !== 'arc') return [a[0] + (m.to[0] - a[0]) * u, a[1] + (m.to[1] - a[1]) * u, z]
  const c = m.center!
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0])
  const a1 = Math.atan2(m.to[1] - c[1], m.to[0] - c[0])
  const tau = 2 * Math.PI
  const sweep =
    m.cw === true
      ? -((((a0 - a1) % tau) + tau) % tau || tau)
      : (((a1 - a0) % tau) + tau) % tau || tau
  const r = Math.hypot(a[0] - c[0], a[1] - c[1])
  return [c[0] + r * Math.cos(a0 + sweep * u), c[1] + r * Math.sin(a0 + sweep * u), z]
}

const circle = (d: number) => ({ kind: 'circle', center: ['40', '40'], diameter: String(d) })

interface Opts {
  readonly shape: object
  readonly tool: '3.175' | '6.35'
  readonly slotWidth: string
  readonly tabs?: object
  readonly items?: object[]
  readonly side?: 'outside' | 'inside'
  readonly reliefs?: object
}

async function cutOut(o: Opts) {
  const s = await planSetup({
    part: false,
    services: { region2d: port },
    stock: {
      name: 'Plate',
      shape: 'block' as const,
      length: '80',
      width: '80',
      thickness: String(T),
      material: { name: 'Aluminium', class: 'aluminum' as const },
    },
  })
  const tool = (
    (await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: `Flat ${o.tool}`,
        diameter: len(o.tool),
        fluteLength: len('15'),
      }),
    })) as { id: string }
  ).id
  if (o.items !== undefined) await s.run('design.shape.add', { partId: s.partId, items: o.items })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: o.shape,
    side: o.side ?? 'outside',
    slotWidth: o.slotWidth,
    ...(o.tabs === undefined ? {} : { tabs: o.tabs }),
    ...(o.reliefs === undefined ? {} : { reliefs: o.reliefs }),
  })
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'profile1',
    tool: { kind: 'specific', toolLibraryItemId: tool },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const change = async (args: object) => {
    await s.run('design.profile.update', { partId: s.partId, operationId: 'profile1', ...args })
    await s.run('plan.rebuild', { planId })
  }
  return { s, planId, change }
}

interface Finding {
  code: string
  rule?: string
  severity: string
  parameter?: string
  planOperationId?: string
  params: Record<string, unknown>
  suggestion?: { relation: string; value: number }
}
const planTabs = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: Finding[] }).warnings.filter(
    (w) => w.code === 'plan.tabsMerge',
  )
const designTabs = (s: PlanSetup) =>
  (s.query('design.warning.list', { partId: s.partId }) as { warnings: Finding[] }).warnings.filter(
    (w) => w.code === 'dfm.tabsMerge',
  )
const tabsOf = (s: PlanSetup) => {
  const o = s.part().operations.find((x) => x.kind === 'profile')!
  return (o as unknown as { tabs: { count: { source: string }; width: { source: string } } }).tabs
}

describe('tabs that merge on the tool path (DF811)', () => {
  it('four 6 mm tabs on Ø 10: never cut to full depth, and both modes say so', async () => {
    const { s, planId, change } = await cutOut({
      shape: circle(10),
      tool: '3.175',
      slotWidth: '4',
      tabs: { count: '4', width: '6', thickness: '2' },
    })
    expect(truth(s, planId)).toEqual({ tabs: 4, merged: 4, lowest: -6 })
    expect(planTabs(s, planId)).toMatchObject([
      { severity: 'warning', params: { operation: 'profile1', count: 4, merged: 4 } },
    ])
    const [w] = designTabs(s)
    expect(w).toMatchObject({ severity: 'warning', parameter: 'tabs.count' })
    // the suggestion is true: with that many tabs every gap is cut
    await change({ tabs: { count: String(w!.suggestion!.value) } })
    expect(truth(s, planId).merged).toBe(0)
    expect(planTabs(s, planId)).toEqual([])
    expect(designTabs(s)).toEqual([])
  })

  it('positions entered by hand stay, and the two that merge are found', async () => {
    const { s, planId } = await cutOut({
      shape: circle(30),
      tool: '3.175',
      slotWidth: '4',
      tabs: { positions: ['10', '18', '60'], width: '6', thickness: '2' },
    })
    expect(truth(s, planId)).toMatchObject({ tabs: 3, merged: 1 })
    expect(planTabs(s, planId)).toMatchObject([{ params: { count: 3, merged: 1 } }])
    expect(designTabs(s)).toMatchObject([{ parameter: 'tabs.positions' }])
    expect(designTabs(s)[0]!.suggestion).toBeUndefined()
  })
})

const L_ITEMS = (d: number) => [
  {
    kind: 'rectangle',
    center: ['0', '0'],
    length: String(d),
    width: String(d / 2),
    cornerRadius: '0',
  },
  {
    kind: 'rectangle',
    center: [String(-d / 4), String(d / 4)],
    length: String(d / 2),
    width: String(d),
    cornerRadius: '0',
  },
]

describe('sweep: every gap is cut to full depth or there is a finding (DF811)', () => {
  const shapes = {
    'circle (v0.1 generator)': (d: number) => ({ shape: circle(d) }),
    'rectangle (v0.1 generator)': (d: number) => ({
      shape: {
        kind: 'rectangle',
        center: ['40', '40'],
        length: String(d),
        width: String(d / 2 + 2),
        cornerRadius: '1',
      },
    }),
    'opening (inside)': (d: number) => ({ shape: circle(d + 7), side: 'inside' as const }),
    'opening with corner reliefs (general generator)': (d: number) => ({
      shape: {
        kind: 'rectangle',
        center: ['40', '40'],
        length: String(d + 16),
        width: String(d / 2 + 16),
        cornerRadius: '0',
      },
      side: 'inside' as const,
      reliefs: {},
    }),
    'named L (general generator)': (d: number) => ({
      shape: { kind: 'named', shapeId: 'shape1', center: ['40', '40'] },
      items: L_ITEMS(d),
    }),
  }
  for (const [name, make] of Object.entries(shapes))
    for (const tool of ['3.175', '6.35'] as const)
      it(`${name}, Ø ${tool}`, async () => {
        let merged = 0
        let free = 0
        const extra: string[] = []
        for (let d = 6; d <= 40; d += d < 20 ? 2 : 5) {
          const { s, planId, change } = await cutOut({
            ...make(d),
            tool,
            slotWidth: '6.35',
            tabs: { count: '1', width: '3', thickness: '2' },
          })
          for (let n = 1; n <= 6; n++) {
            const width = n % 2 === 0 ? 4 : 3
            // "all tabs must fit on the perimeter" refuses these (every shape has at least 2.9 d)
            if (n * width >= 2.9 * d) continue
            // the L's hollow is all slot: counted tabs move out of it (DF1285), entered ones stay
            const where = name.startsWith('named L')
              ? {
                  positions: Array.from({ length: n }, (_, i) => String(((i + 0.5) * 4 * d) / n)),
                }
              : { count: String(n) }
            await change({ tabs: { ...where, width: String(width) } })
            const t = truth(s, planId)
            const found = planTabs(s, planId)
            const at = JSON.stringify({ d, n, t, found })
            expect(designTabs(s).length, at).toBe(found.length)
            if (t.merged > 0) {
              expect(found, at).toHaveLength(1)
              merged++
            } else {
              free++
              if (found.length > 0) {
                // only a gap hardly wider than the tool: tabs 1.2 mm narrower, and the finding is gone
                extra.push(at)
                await change({ tabs: { width: String(width - 1.2) } })
                expect(planTabs(s, planId), at).toEqual([])
              }
            }
          }
        }
        expect(free).toBeGreaterThan(10)
        // openings whose slot leaves a slug are too large for a 1/8" tool's tabs to merge
        if (!(name.startsWith('opening') && tool === '3.175')) expect(merged).toBeGreaterThan(0)
        expect(extra.length, extra.join('\n')).toBeLessThanOrEqual(4)
      }, 120_000)
})

describe('default tabs on a small outline (DF811)', () => {
  it('fewer, then narrower, never under two; cut to full depth with any tool the slot takes', async () => {
    for (let d = 4; d <= 40; d += d < 20 ? 1 : 5) {
      const { s, planId } = await cutOut({ shape: circle(d), tool: '6.35', slotWidth: '6.35' })
      const { count, width } = tabsOf(s)
      const at = JSON.stringify({ d, count, width })
      expect(Number(count.source), at).toBeGreaterThanOrEqual(2)
      expect(truth(s, planId).merged, at).toBe(0)
      expect(planTabs(s, planId), at).toEqual([])
      if (d >= 14) expect([count.source, width.source], at).toEqual(['4', '6 mm'])
    }
  }, 120_000)

  it('leaves what the caller gave', async () => {
    const { s } = await cutOut({
      shape: circle(8),
      tool: '3.175',
      slotWidth: '4',
      tabs: { count: '4' },
    })
    expect(tabsOf(s).count.source).toBe('4')
    expect(parseFloat(tabsOf(s).width.source)).toBeLessThan(6)
  })

  it('inch projects: fractions of an inch', async () => {
    const s = await planSetup({ part: false, units: 'inch', services: { region2d: port } })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'circle', center: ['2', '1'], diameter: '3/16"' },
      side: 'outside',
      slotWidth: '1/4"',
    })
    const { count, width } = tabsOf(s)
    expect(count.source).toBe('2')
    expect(width.source).toMatch(/^\d+\/32"$/)
  })

  it('a slot that covers the opening builds no tabs: nothing to merge', async () => {
    const { s, planId } = await cutOut({
      shape: circle(9),
      side: 'inside',
      tool: '6.35',
      slotWidth: '6.35',
      tabs: { count: '4', width: '6', thickness: '2' },
    })
    expect(planTabs(s, planId)).toEqual([])
    expect(designTabs(s)).toEqual([])
  })
})
