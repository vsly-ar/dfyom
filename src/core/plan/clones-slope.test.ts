// @module-tag heavy
// DF1194 FL1 through to the program: a sloped pocket mirrored by Clones, its slope finished with a
// 90° V-bit, against the same two pockets drawn by hand (the second on a plane hinged at the
// opposite edge): the same solid cut by the same moves (roughing, clearing, walls, slope finish),
// the same findings and the same exported lines. Also turned 90° in the machine, from the bottom,
// with shared passes, and with a slope margin, whose side lies opposite on the mirrored one.
// Spec: docs/modes/clones-mirror.md#edge-cases-and-tests
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { StockHeights } from '../toolpath/stock-heights'
import { planOperationInputs } from './inputs'
import { slopeMarginFix } from './slope-margin-fix'
import { decorPlanOperationId, machiningDTO } from './passes/roughing'
import { Field, port, sloped, vbit } from './passes/slope.fixture'
import { addRoughPass } from './plan.fixture'

type Pocket = Parameters<typeof sloped>[0][number]
type Sloped = Awaited<ReturnType<typeof sloped>>
const SOURCE: Pocket = {
  center: ['20', '25'],
  length: '10',
  width: '30',
  depth: '1',
  angle: '45°',
  hinge: 'uMin',
}
const HAND: Pocket = { ...SOURCE, center: ['60', '25'], hinge: 'uMax' }

const services = () => ({
  region2d: port,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(port) }),
})

/** The pair cloned and drawn by hand, each with its slope finish on the V-bit. */
async function pair(face: '+z' | '-z' = '+z', depth = SOURCE.depth) {
  const build = async (by: 'clone' | 'hand') => {
    const svc = services()
    const pockets = (by === 'clone' ? [SOURCE] : [SOURCE, HAND]).map((p) => ({ ...p, depth }))
    const x = await sloped(
      face === '+z' ? pockets : [],
      [vbit('6', '90°')],
      async (s) => {
        if (face === '-z')
          for (const [i, p] of pockets.entries()) {
            await s.run('design.plane.set', {
              partId: s.partId,
              face,
              hinge: p.hinge,
              angle: p.angle,
            })
            await s.run('design.pocket.add', {
              partId: s.partId,
              on: 'stock.bottom',
              shape: {
                kind: 'rectangle',
                center: p.center,
                length: p.length,
                width: p.width,
                cornerRadius: '4',
              },
              depth: p.depth,
              slope: `plane${i + 1}`,
            })
          }
        if (by === 'clone')
          await s.run('design.clones.add', {
            partId: s.partId,
            source: { operationIds: ['pocket1'] },
            rows: [{ kind: 'mirror', flip: 'u' }],
          })
      },
      svc as never,
    )
    const owners = x.ops().map((o) => o.id)
    for (const id of owners) await x.update(id, { passes: [{ type: 'slope', tool: x.ids[1] }] })
    return { ...x, svc, owners }
  }
  return { clone: await build('clone'), hand: await build('hand') }
}
type Built = Awaited<ReturnType<typeof pair>>['clone']

/** Two operations' own notes, that one clone group does not have (its order and its links). */
const BY_HAND = new Set(['fewerChanges', 'clampHeightUnknown'])

/** Generated as Plan does and exported: the findings and every fed move, in any order. */
async function program(x: Built) {
  const { jobId } = expectOk(
    await x.s.d.dispatch('plan.toolpath.generate', { planId: x.planId }, uiSource()),
  ).value as { jobId: string }
  expectOk(await x.s.d.job(jobId).unwrap().result)
  const findings = x
    .warnings()
    .filter((w) => !BY_HAND.has(w.rule ?? ''))
    .map((w) => `${w.severity} ${w.code} ${w.rule ?? ''}`)
  const cuts = machiningDTO(x.s.plan(x.planId)).setups.flatMap((setup) =>
    setup.operations.flatMap((o) => {
      const { toolpath } = x.s.query('plan.toolpath.get', {
        planId: x.planId,
        planOperationId: o.id,
      }) as { toolpath: Toolpath }
      return toolpath.passes
        .flatMap((p) => p.moves)
        .flatMap((m) =>
          m.kind === 'line' || m.kind === 'arc'
            ? [`${m.kind} ${m.to.map((c) => (Math.round(c * 1e3) / 1e3 + 0).toFixed(3)).join(' ')}`]
            : [],
        )
    }),
  )
  expectOk(await exportPlan(x.s.d.doc, x.planId, x.svc as never))
  return { findings: [...new Set(findings)].sort(), cuts: cuts.sort() }
}

const swept = (x: Sloped, change: object = {}) => {
  const f = new Field(0.25, [80, 50])
  for (const o of x.chain(true, change)) expect(f.sweep(o.tp, o.cutter)).toBeLessThanOrEqual(0.02)
  return f
}
const apart = (a: Field, b: Field) =>
  a.z.reduce((most, z, i) => Math.max(most, Math.abs(z - b.z[i]!)), 0)

describe('a mirrored sloped pocket through the plan (DF1194)', () => {
  it('cuts what the pockets drawn by hand cut: roughed, cleared, walls and slope finish', async () => {
    const { clone, hand } = await pair()
    for (const x of [clone, hand]) await addRoughPass(x.s, x.planId, x.owners)
    const [a, b] = [swept(clone), swept(hand)]
    expect(apart(a, b)).toBeLessThanOrEqual(1e-6)
    // the mirrored floor is the source's reflected about u = 40, finished to the slope
    let off = 0
    for (let u = 15.125; u < 25; u += 0.25)
      for (let v = 10.125; v < 40; v += 0.25)
        off = Math.max(off, Math.abs(a.at(80 - u, v) - a.at(u, v)))
    expect(off).toBeLessThanOrEqual(0.05)
    const [p, q] = [await program(clone), await program(hand)]
    expect(p.findings).toEqual(q.findings)
    expect(p.cuts).toEqual(q.cuts)
    expect(p.cuts.length).toBeGreaterThan(50)
  }, 240_000)

  it.each(['turned 90°', 'shared passes', 'from the bottom'])(
    '%s: the same moves and findings as by hand',
    async (how) => {
      const { clone, hand } = await pair(how === 'from the bottom' ? '-z' : '+z')
      for (const x of [clone, hand]) {
        const setup = x.s.plan(x.planId).setups.find((s) => s.operations.length > 0)!
        const set = (args: object) =>
          x.s.run('plan.setup.update', { planId: x.planId, setupId: setup.id, ...args })
        if (how === 'turned 90°') await set({ rotation: 90 })
        if (how === 'shared passes') await set({ passOrder: 'share' })
        if (how === 'from the bottom') expect(setup.direction).toBe('-z')
      }
      const [p, q] = [await program(clone), await program(hand)]
      expect(p.findings).toEqual(q.findings)
      expect(p.cuts).toEqual(q.cuts)
    },
    240_000,
  )

  it('a slope that runs out in the surface (DF1196): mirrored, as by hand', async () => {
    const { clone, hand } = await pair('+z', '-3')
    const [a, b] = [swept(clone), swept(hand)]
    expect(apart(a, b)).toBeLessThanOrEqual(1e-6)
    // u 15 … 25 at 45° from +3: nothing cut up to the run-out line at 18, 3 mm deep at 21
    // (the Ø6 V-bit's axis stays 3 mm off the wall at 25: the corner there keeps material)
    expect(a.at(17, 25)).toBeCloseTo(0, 6)
    expect(a.at(63, 25)).toBeCloseTo(0, 6)
    expect(a.at(21.125, 25)).toBeCloseTo(-3.125, 1)
    expect(a.at(58.875, 25)).toBeCloseTo(-3.125, 1)
    const [p, q] = [await program(clone), await program(hand)]
    expect(p.findings).toEqual(q.findings)
    expect(p.cuts).toEqual(q.cuts)
    expect(p.cuts.length).toBeGreaterThan(20)
  }, 240_000)

  it('a slope margin lies on the opposite side of the mirrored pocket', async () => {
    const { clone } = await pair()
    const id = clone.owners[0]!
    const reach = (tp: Toolpath, op: string) => {
      const us = tp.passes
        .filter((p) => p.operationId === op)
        .flatMap((p) => p.moves)
        .flatMap((m) => (m.kind === 'line' && m.role === 'cut' ? [m.to[0]] : []))
      return [Math.min(...us), Math.max(...us)] as const
    }
    const slope = () => clone.toolpath(decorPlanOperationId(id, 'slope'))
    const plain = slope()
    await clone.update(id, {
      passes: [{ type: 'slope', params: { margin: '3', marginSides: 'uMin' } }],
    })
    const short = slope()
    const [a0, a1] = [reach(plain, 'pocket1'), reach(short, 'pocket1')]
    const [b0, b1] = [reach(plain, 'clones1_2_pocket1'), reach(short, 'clones1_2_pocket1')]
    expect(a1[0]).toBeGreaterThan(a0[0] + 2)
    expect(a1[1]).toBeCloseTo(a0[1], 1)
    expect(b1[1]).toBeLessThan(b0[1] - 2)
    expect(b1[0]).toBeCloseTo(b0[0], 1)
  }, 120_000)

  it('Add margin finds one margin for the group: the side is the source’s', async () => {
    const { clone, hand } = await pair()
    // cut free but for a strip standing at the foot of each slope (u 22 … 25 and 55 … 58)
    const field = (strips: readonly (readonly [number, number])[]) => {
      const f = new StockHeights([80, 50], { minX: 0, minY: 0, maxX: 80, maxY: 50 })
      for (let k = 0; k < f.top.length; k++) {
        const u = ((k % f.nx) + f.i0 + 0.5) * f.cell
        if (!strips.some(([a, b]) => u > a && u < b)) f.top[k] = -15
      }
      return f
    }
    const fix = (x: Built, strips: readonly (readonly [number, number])[], owner = 0) => {
      const id = decorPlanOperationId(x.owners[owner]!, 'slope')
      const input = expectOk(planOperationInputs(x.s.d.doc, x.planId, undefined, port)).find(
        (i) => i.planOperationId === id,
      )!
      return slopeMarginFix(input, x.toolpath(id).cutter, field(strips), port)
    }
    const left = fix(hand, [[22, 25]])
    expect(left?.sides).toEqual(['uMax'])
    expect(fix(hand, [[55, 58]], 1)).toEqual({ margin: left!.margin, sides: ['uMin'] })
    expect(
      fix(clone, [
        [22, 25],
        [55, 58],
      ]),
    ).toEqual(left)
    // the mirrored one alone in the way: still named on the source
    expect(fix(clone, [[55, 58]])).toEqual(left)
  }, 120_000)
})
