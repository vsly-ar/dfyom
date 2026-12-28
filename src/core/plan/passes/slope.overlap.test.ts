// @module-tag heavy
// DF280: the slope truth (slice 2) and the rough pass of its own tool (slice 3), each
// operation swept in machining order: two overlapping slopes (10° and 20°) and a flat
// pocket over them; a Ø 12 rough pass before the clearing and the slope finish.
// One file of the slope*.test.ts family (split by topic so they spread over the workers,
// proposal-test-tiers TT3); the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#verification
import { describe, expect, it } from 'vitest'
import { len } from '../../library/library.fixture'
import { GeneratorRequestSchema } from '../../toolpath/request'
import { flat6 } from '../plan.fixture'
import { decorPlanOperationId } from './roughing'
import { ball, sloped, Field } from './slope.fixture'

describe('sloped floors in the plan (DF280)', () => {
  it('two overlapping slopes (10° and 20°) and a flat pocket over them: no gouge below either', async () => {
    const { ops, update, feeds, chain } = await sloped([
      { center: ['30', '25'], length: '40', width: '30', depth: '1', angle: '10°' },
      { center: ['50', '25'], length: '40', width: '30', depth: '1', angle: '20°' },
      { center: ['40', '25'], length: '20', width: '10', depth: '3' },
    ])
    const [a, b, c] = ops()
    await update(a!.id, { passes: [{ type: 'slope', feeds }] })
    await update(b!.id, { passes: [{ type: 'slope', feeds }] })
    // slice 1 (the claims) against slice 2 (the truth before each operation), machining order
    const run = (truth: boolean) => {
      const f = new Field(0.1, [80, 50])
      const rows: { id: string; air: number; fed: number; s: number }[] = []
      for (const { id, tp, cutter, request } of chain(truth)) {
        // what the worker gets: the request's schema
        const parsed = GeneratorRequestSchema.safeParse(request)
        expect(parsed.success, `${id} ${parsed.error?.message.slice(0, 400)}`).toBe(true)
        const before = f.air
        expect(f.sweep(tp, cutter), id).toBeLessThanOrEqual(1e-6)
        rows.push({
          id,
          air: f.air - before,
          fed: tp.stats.cutLength,
          s: tp.stats.estimatedSeconds,
        })
      }
      return { f, rows }
    }
    const old = run(false)
    const now = run(true)
    const line = (r: { id: string; air: number; fed: number; s: number }) =>
      `${r.id} ${r.air.toFixed(0)} of ${r.fed.toFixed(0)} mm (${r.s.toFixed(1)} s)`
    console.log(
      `DF280 overlap, fed in air: claims ${old.rows.map(line).join(', ')}; truth ${now.rows.map(line).join(', ')}`,
    )
    // slice 2: well under half the air, the flat pocket over the slopes none at all (air only),
    // the second slope's clearing under 60 % of its air; the same stock left
    const total = (x: typeof old) => x.rows.reduce((t, r) => t + r.air, 0)
    expect(total(now)).toBeLessThan(total(old) / 2)
    // slice 3: its walls runs clipped to the material, entered from just above it: under 48 %
    // (45 % before DF1636's last level at the low end)
    // (rows by operation: the order puts both slope finishes last, one ball run, DF984)
    const row = (x: typeof old, id: string) => x.rows.find((r) => r.id === id)!
    expect(row(now, b!.id).air).toBeLessThan(row(old, b!.id).air * 0.48)
    expect(row(now, c!.id).fed).toBe(0)
    let differ = 0
    for (let k = 0; k < now.f.z.length; k++)
      differ = Math.max(differ, Math.abs(now.f.z[k]! - old.f.z[k]!))
    console.log(`DF280 overlap: largest difference of the stock left ${differ.toFixed(3)} mm`)
    expect(differ).toBeLessThanOrEqual(0.05)
    const f = now.f
    // the floor: the lowest of what each pocket asks for where it lies
    const t10 = Math.tan((10 * Math.PI) / 180)
    const t20 = Math.tan((20 * Math.PI) / 180)
    const floor = (u: number, v: number) => {
      let z = 0
      if (u > 10 && u < 50 && v > 10 && v < 40) z = Math.min(z, -1 - t10 * (v - 10))
      if (u > 30 && u < 70 && v > 10 && v < 40) z = Math.min(z, -1 - t20 * (v - 10))
      if (u > 30 && u < 50 && v > 20 && v < 30) z = Math.min(z, -3)
      return z
    }
    let below = Infinity
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) below = Math.min(below, f.at(u, v) - floor(u, v))
    expect(below).toBeGreaterThanOrEqual(-0.01)
  }, 180_000)

  it('a rough pass of its own tool (slice 3): roughs down the slope, the clearing takes what is left', async () => {
    const flat12 = { ...flat6(), name: 'Flat 12', diameter: len('12'), presets: [] }
    const { ops, update, feeds, chain, ids, warnings } = await sloped(
      [{ center: ['40', '25'], length: '50', width: '30', depth: '2', angle: '15°' }],
      [ball('6'), flat12],
    )
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const run = () => {
      const f = new Field(0.1, [80, 50])
      const rows: { id: string; air: number; s: number }[] = []
      for (const { id, tp, cutter, request } of chain(true)) {
        const parsed = GeneratorRequestSchema.safeParse(request)
        expect(parsed.success, `${id} ${parsed.error?.message.slice(0, 400)}`).toBe(true)
        const before = f.air
        expect(f.sweep(tp, cutter), id).toBeLessThanOrEqual(1e-6)
        rows.push({ id, air: f.air - before, s: tp.stats.estimatedSeconds })
      }
      return { f, rows }
    }
    const without = run()
    await update(pocket.id, { passes: [{ type: 'rough', tool: ids[2], feeds }] })
    expect(ops()[0]!.id).toBe(pocket.id)
    const withRough = run()
    const line = (r: { id: string; air: number; s: number }) =>
      `${r.id} ${r.air.toFixed(0)} mm air, ${r.s.toFixed(1)} s`
    console.log(
      `DF280 rough pass: without ${without.rows.map(line).join(', ')}; with a Ø12 rough ${withRough.rows.map(line).join(', ')}`,
    )
    // the roughing first, then the clearing, then the slope finish
    expect(withRough.rows.map((r) => r.id)).toEqual([
      `${pocket.id}_rough`,
      pocket.id,
      decorPlanOperationId(pocket.id, 'slope'),
    ])
    // the clearing after the roughing is shorter than without it
    expect(withRough.rows[1]!.s).toBeLessThan(without.rows[0]!.s)
    const g = Math.tan((15 * Math.PI) / 180)
    const plane = (v: number) => -2 - g * (v - 10)
    let below = Infinity
    let differ = 0
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 10.05; v < 40; v += 0.1) {
        below = Math.min(below, withRough.f.at(u, v) - plane(v))
        differ = Math.max(differ, Math.abs(withRough.f.at(u, v) - without.f.at(u, v)))
      }
    // never below the plane; the same surface as without the roughing (the finish's)
    expect(below).toBeGreaterThanOrEqual(-0.005)
    expect(differ).toBeLessThanOrEqual(0.03)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
    expect(warnings().filter((w) => w.rule === 'slopeSteps')).toEqual([])
  }, 180_000)
})
