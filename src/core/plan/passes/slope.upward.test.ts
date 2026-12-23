// @module-tag heavy
// OP4 (DF1153): a slope cut in layers, each from its deepest level up the slope in finer steps:
// taken where the estimate gains enough, proven on a height field and through the worker's schema.
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/plans/proposal-optimal-paths.md#the-other-two-orders-op4
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import type { Toolpath } from '../../toolpath/model'
import type { RegionPocketInput } from '../../toolpath/region-pocket'
import {
  generateRequest,
  GeneratorRequestSchema,
  type GeneratorRequest,
} from '../../toolpath/request'
import { evaluateOperation } from '../evaluate'
import { planOperationInputs } from '../inputs'
import { loadPlanDTO } from '../plan'
import { Field, port, sloped, vbit } from './slope.fixture'

const CELL = 0.1
/** The slope's low edge: the flat pocket is behind it. */
const LOW = 30

interface Case {
  readonly width: number
  readonly angle: number
  /** How deep the slope begins. */
  readonly depth: number
  readonly material: 'aluminum' | 'hardwood'
}

/** A slope across the stock into a deeper pocket, cleared adaptively in auto mode, V-bit finished. */
async function slope(c: Case) {
  const g = Math.tan((c.angle * Math.PI) / 180)
  const across = { length: '90' }
  const x = await sloped(
    [
      {
        ...across,
        center: ['40', '36'],
        width: '12.02',
        depth: (c.depth + c.width * g + 0.5).toFixed(2),
      },
      {
        ...across,
        center: ['40', String(LOW - c.width / 2)],
        width: String(c.width),
        depth: String(c.depth),
        angle: `${c.angle}°`,
      },
    ],
    [vbit('6', String(180 - 2 * c.angle))],
    undefined,
    undefined,
    { name: 'Test', class: c.material },
  )
  const id = x.ops().at(-1)!.id
  const clear = (feeds: object) =>
    x.update(id, { passes: [{ type: 'clear', params: { clearing: 'adaptive' }, feeds }] })
  const finish = (overrides: object) =>
    x.update(id, { passes: [{ type: 'slope', feeds: { overrides } }] })
  await clear({ auto: true })
  await finish(x.feeds.overrides)
  /** The clearing's resolved cut. */
  const cut = () => {
    const plan = expectOk(loadPlanDTO(x.s.plan(x.planId), 'mm', 'test'))
    const f = evaluateOperation(
      plan,
      plan.operations.find((o) => o.id === id)!,
    ).feeds.unwrap()
    const value = (k: 'stepdown' | 'stepover') => f.fields[k].unwrap().value
    return { stepdown: value('stepdown'), stepover: value('stepover'), stepUp: f.stepUp }
  }
  const hash = () =>
    expectOk(planOperationInputs(x.s.d.doc, x.planId, undefined, port)).find(
      (i) => i.planOperationId === id,
    )!.inputHash
  /** The plan's toolpaths after the slope's truth, and the seconds of the slope's own. */
  const made = () => {
    const all = x.chain(true)
    const seconds = all
      .filter((t) => t.id.startsWith(id))
      .reduce((sum, t) => sum + t.tp.stats.estimatedSeconds, 0)
    return { all, seconds }
  }
  return { ...x, id, g, clear, finish, cut, hash, made }
}

/** The request as the worker gets it (DF1080: what its schema does not list is dropped). */
const sent = (r: GeneratorRequest): Toolpath =>
  expectOk(
    generateRequest(GeneratorRequestSchema.parse(JSON.parse(JSON.stringify(r))), undefined, () =>
      Ok(port),
    ),
  )

describe('a slope cut from its low end up (OP4)', () => {
  it.each([
    // one layer: the user's order (B)
    ['shallow, one layer', { width: 8, angle: 20, depth: 0.5, material: 'hardwood' }, 1],
    // more than one: bulk, then finer steps (C)
    ['deeper, in layers', { width: 12, angle: 30, depth: 3, material: 'hardwood' }, 2],
  ] as const)(
    '%s: within the load, whole and clean, and faster than whole levels',
    async (_name, c, layers) => {
      const x = await slope(c)
      const { stepdown, stepover, stepUp } = x.cut()
      expect(stepUp).toBeLessThan(stepdown)
      const { all, seconds } = x.made()
      const [flat, clear, finish] = all
      const inputs = (clear!.request as unknown as { inputs: RegionPocketInput[] }).inputs
      // each layer starts lower than the one before; in it the levels rise
      const floors = inputs.map((i) => i.operation.onZ - i.operation.depth)
      expect(new Set(inputs.map((i) => i.material?.top)).size).toBeGreaterThanOrEqual(layers)
      expect(floors.some((z, i) => i > 0 && z > floors[i - 1]!)).toBe(true)
      const field = new Field(CELL, [80, 50])
      field.sweep(flat!.tp, flat!.cutter)
      const before = field.z.slice()
      let deepest = 0
      // how deep it cut (over 1 mm of path) where it was wider than its passes
      let slot = 0
      let depth = 0
      let path = 0
      let taken = 0
      let last: readonly number[] = [0, 0]
      const rapids = field.sweep(sent(clear!.request), clear!.cutter, (at, m, pass, deep, area) => {
        const length = Math.hypot(at[0]! - last[0]!, at[1]! - last[1]!)
        last = at
        deepest = Math.max(deepest, deep)
        if (pass.kind !== 'rough' || m.kind === 'drill' || m.role === 'plunge') {
          path = taken = depth = 0
          return
        }
        path += length
        taken += area
        depth = Math.max(depth, deep)
        if (path < 1) return
        if (taken / path > stepover + 2 * CELL) slot = Math.max(slot, depth)
        path = taken = depth = 0
      })
      expect(rapids).toBeLessThanOrEqual(1e-6)
      // never deeper than the rated layer; wider than its passes only in the rings that take what
      // these cannot reach, at the slot's own depth
      expect(deepest).toBeLessThanOrEqual(stepdown + 0.05)
      const { slotStepdown } = inputs[0]!.cutting.adaptive!
      expect(slotStepdown).toBeLessThan(stepdown)
      expect(slot).toBeLessThanOrEqual(slotStepdown + 0.05)
      const got = { stands: 0, gouge: 0, outside: 0 }
      for (let u = 0.05; u < 80; u += CELL)
        for (let v = 0.05; v < 50; v += CELL) {
          const plane = -c.depth - (v - LOW + c.width) * x.g
          const z = field.at(u, v)
          if (v < LOW && v > LOW - c.width) {
            got.stands = Math.max(got.stands, z - plane)
            got.gouge = Math.max(got.gouge, plane - z)
          } else {
            const was = before[Math.floor(v / CELL) * field.n[0] + Math.floor(u / CELL)]!
            got.outside = Math.max(got.outside, was - z)
          }
        }
      // the fine steps, not the layers, are what the V-bit meets
      expect(got.stands).toBeLessThanOrEqual(stepUp! + 0.2 * Math.hypot(1, x.g) + 2 * CELL * x.g)
      expect(got.gouge).toBeLessThanOrEqual(0.02)
      expect(got.outside).toBeLessThanOrEqual(0.02)
      expect(field.sweep(finish!.tp, finish!.cutter)).toBeLessThanOrEqual(1e-6)
      // the same steps in whole levels
      await x.clear({ auto: true, overrides: { stepdown: String(stepUp) } })
      expect(x.cut().stepUp).toBeUndefined()
      expect(seconds).toBeLessThan(x.made().seconds)
    },
    300_000,
  )

  it('the measured case, 6.7 mm at 45° in aluminium, stays on whole levels', async () => {
    const x = await slope({ width: 6.7, angle: 45, depth: 0.5, material: 'aluminum' })
    expect(x.cut().stepUp).toBeUndefined()
  }, 120_000)

  it('the order follows the finish’s feeds, and the toolpath’s key with it', async () => {
    const x = await slope({ width: 7, angle: 45, depth: 0.5, material: 'hardwood' })
    const seen = new Map<string, string>()
    const cuts = new Set<string>()
    for (const feedRate of ['100', '400', '1200', '3000']) {
      await x.finish({ spindleSpeed: '18000', feedRate, plungeRate: '300' })
      const cut = JSON.stringify(x.cut())
      cuts.add(cut)
      const before = seen.get(x.hash())
      if (before !== undefined) expect(cut).toBe(before)
      seen.set(x.hash(), cut)
    }
    expect(cuts.size).toBeGreaterThan(1)
  }, 120_000)
})
