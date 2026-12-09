// @module-tag heavy
// DF280: a sloped pocket through the plan's public commands: stepped roughing and the slope
// finish (`<op>_slope`, own tool), swept onto a fine height field: no point below the sloped
// plane (no gouge), the cusp after the finish within the scallop, no rapid into material; a
// ball against a matching V-bit's flank passes (times); the tool rules and findings; two
// overlapping slopes (10° and 20°) and a flat pocket over a slope.
// Spec: docs/modes/sloped-floor.md#verification
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { uiSource } from '../../commands/testing'
import { len, libraryInput } from '../../library/library.fixture'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Toolpath, ToolpathTool } from '../../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../../toolpath/request'
import { toolProfile } from '../../toolpath/tool-profile'
import { slopePlan } from '../../toolpath/slope-finish'
import type { PlanWarning } from '../checks'
import { planOperationInputs } from '../inputs'
import { readsSlopeTruth, slopeTruth } from '../tilt-truth'
import type { UpstreamEntry } from '../truth-before'
import { GeneratorRequestSchema } from '../../toolpath/request'
import { flat6, opsOf, planSetup } from '../plan.fixture'
import { decorPlanOperationId } from './roughing'

const port = nodeRegion2d()

const STOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '20',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

const ball = (d: string) => ({
  ...flat6(),
  name: `Ball ${d}`,
  type: 'ballEndMill' as const,
  diameter: len(d),
  presets: [],
})
const vbit = (d: string, angle: string) => ({
  ...flat6(),
  name: `V ${angle}`,
  type: 'chamferMill' as const,
  diameter: len(d),
  angle,
  presets: [],
})

/** Pockets on the top face (each with its plane, `hinge` and `angle`) and the plan. */
async function sloped(
  pockets: readonly {
    readonly center: [string, string]
    readonly length: string
    readonly width: string
    readonly depth: string
    readonly angle?: string
  }[],
  tools: readonly object[] = [ball('6')],
  more?: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<void>,
) {
  const s = await planSetup({ part: false, stock: STOCK })
  const ids: string[] = []
  for (const t of [flat6(), ...tools]) {
    const r = (await s.run('library.tool.add', { values: libraryInput(t as never) })) as {
      id: string
    }
    ids.push(r.id)
  }
  let planes = 0
  for (const p of pockets) {
    let slope: string | undefined
    if (p.angle !== undefined) {
      await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: p.angle })
      slope = `plane${++planes}`
    }
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: p.center,
        length: p.length,
        width: p.width,
        cornerRadius: '4',
      },
      depth: p.depth,
      ...(slope === undefined ? {} : { slope }),
    })
  }
  if (more !== undefined) await more(s)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }
  const update = (planOperationId: string, args: object) =>
    s.run('plan.operation.update', { planId, planOperationId, ...args })
  const request = (id: string): GeneratorRequest => {
    const input = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === id,
    )!
    return expectOk(toGeneratorInputs(input, port)) as GeneratorRequest
  }
  const toolpath = (id: string): Toolpath & { readonly cutter: ToolpathTool } => {
    const r = request(id) as GeneratorRequest & {
      readonly inputs: readonly { tool: ToolpathTool }[]
    }
    const tp = expectOk(generateRequest(r as never, undefined, () => Ok(port)))
    return { ...tp, cutter: r.inputs[0]!.tool }
  }
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  /**
   * Every plan operation's toolpath in machining order, as `ensureToolpath` makes them: slice 2
   * gives an operation that reads it (`readsSlopeTruth`) the truth after the ones before
   * (`slopeTruth`); `truth: false` generates each from the claims alone (slice 1).
   */
  const chain = (truth: boolean) => {
    const all = expectOk(planOperationInputs(s.d.doc, planId, undefined, port))
    const stock = { length: 80, width: 50, thickness: 20 }
    const done: UpstreamEntry[] = []
    const out: { id: string; tp: Toolpath; cutter: ToolpathTool; request: GeneratorRequest }[] = []
    for (const input of all) {
      const t =
        truth &&
        readsSlopeTruth(
          input,
          done.map((d) => d.input),
        )
          ? slopeTruth(input.setup, stock, done)
          : undefined
      const req = expectOk(
        toGeneratorInputs(t === undefined ? input : { ...input, slopeTruth: t }, port),
      ) as GeneratorRequest & { readonly inputs: readonly { tool: ToolpathTool }[] }
      const tp = expectOk(generateRequest(req as never, undefined, () => Ok(port)))
      done.push({ input, toolpath: tp })
      out.push({ id: input.planOperationId, tp, cutter: req.inputs[0]!.tool, request: req })
    }
    return out
  }
  return {
    s,
    planId,
    ops: () => opsOf(s.plan(planId)),
    update,
    feeds,
    toolpath,
    request,
    warnings,
    chain,
    ids,
  }
}

/** A height field over the stock's top face (face frame = part XY here), swept by toolpaths. */
class Field {
  readonly z: Float64Array
  readonly n: [number, number]
  constructor(
    readonly cell: number,
    readonly size: [number, number],
  ) {
    this.n = [Math.round(size[0] / cell), Math.round(size[1] / cell)]
    this.z = new Float64Array(this.n[0] * this.n[1]).fill(0)
  }
  at(u: number, v: number): number {
    const i = Math.floor(u / this.cell)
    const j = Math.floor(v / this.cell)
    return this.z[j * this.n[0] + i]!
  }
  /** The fed length (mm) that removed nothing (more than 1 µm): air, as SM-11 counts it. */
  air = 0
  /** Sweeps the fed moves; returns the rapids' worst depth into the material (mm, ≤ 0 = none). */
  sweep(tp: Toolpath, tool: ToolpathTool): number {
    const prof = toolProfile(tool)
    const R = prof.radius
    const k = Math.ceil(R / this.cell)
    let worst = -Infinity
    let from: readonly number[] = [0, 0, 50]
    for (const pass of tp.passes)
      for (const m of pass.moves) {
        if (m.kind === 'drill') continue
        const to = m.to
        const f0 = from[0]!
        const f1 = from[1]!
        const f2 = from[2]!
        // an arc: the angle swept about its centre (≤ 180°), else a line
        const arc = m.kind === 'arc' ? m : undefined
        const a0 = arc === undefined ? 0 : Math.atan2(f1 - arc.center[1], f0 - arc.center[0])
        let sweep = 0
        if (arc !== undefined) {
          sweep = Math.atan2(to[1] - arc.center[1], to[0] - arc.center[0]) - a0
          if (arc.cw && sweep > 0) sweep -= 2 * Math.PI
          if (!arc.cw && sweep < 0) sweep += 2 * Math.PI
        }
        const rad = arc === undefined ? 0 : Math.hypot(f0 - arc.center[0], f1 - arc.center[1])
        const len = Math.hypot(to[0] - f0, to[1] - f1, to[2] - f2) + Math.abs(sweep) * rad
        const steps = Math.max(1, Math.ceil(len / (this.cell / 2)))
        for (let q = 0; q <= steps; q++) {
          const t = q / steps
          const x =
            arc === undefined
              ? f0 + (to[0] - f0) * t
              : arc.center[0] + rad * Math.cos(a0 + sweep * t)
          const y =
            arc === undefined
              ? f1 + (to[1] - f1) * t
              : arc.center[1] + rad * Math.sin(a0 + sweep * t)
          const zt = f2 + (to[2] - f2) * t
          let removed = false
          const ci = Math.floor(x / this.cell)
          const cj = Math.floor(y / this.cell)
          for (let j = cj - k; j <= cj + k; j++) {
            if (j < 0 || j >= this.n[1]) continue
            for (let i = ci - k; i <= ci + k; i++) {
              if (i < 0 || i >= this.n[0]) continue
              const r = Math.hypot((i + 0.5) * this.cell - x, (j + 0.5) * this.cell - y)
              if (r > R) continue
              const h = zt + prof.surface(r)
              const c = j * this.n[0] + i
              if (m.kind === 'rapid') worst = Math.max(worst, this.z[c]! - h)
              else if (h < this.z[c]!) {
                if (h < this.z[c]! - 1e-3) removed = true
                this.z[c] = h
              }
            }
          }
          if (m.kind !== 'rapid' && !removed && q > 0) this.air += len / steps
        }
        from = to
      }
    return worst
  }
}

const toolOf = (tp: { readonly cutter: ToolpathTool }): ToolpathTool => tp.cutter

describe('sloped floors in the plan (DF280)', () => {
  it('roughs in steps, finishes with a ball: no gouge, cusp within the scallop, no rapid in material', async () => {
    const { ops, update, feeds, toolpath, warnings } = await sloped([
      { center: ['40', '25'], length: '50', width: '30', depth: '2', angle: '15°' },
    ])
    const pocket = ops()[0]!
    const steps = () =>
      warnings().some((w) => w.planOperationId === pocket.id && w.rule === 'slopeSteps')
    // DF299: the plan gives a sloped floor its slope finish (the ball) by default
    expect(steps()).toBe(false)
    // without a slope pass the steps stay: a warning
    await update(pocket.id, { passes: [{ type: 'slope', remove: true }] })
    expect(steps()).toBe(true)
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const rough = toolpath(pocket.id)
    const finish = toolpath(decorPlanOperationId(pocket.id, 'slope'))
    expect(toolOf(finish).type).toBe('ballEndMill')
    const g = Math.tan((15 * Math.PI) / 180)
    // the floor: z = −2 − g (v − 10) over u 15…65, v 10…40
    const plane = (v: number) => -2 - g * (v - 10)
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough, toolOf(rough))).toBeLessThanOrEqual(1e-6)
    // after the roughing: above the plane + the leave (0.2 normal) everywhere, steps of at most
    // one stepdown above it
    let lowest = Infinity
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 10.05; v < 40; v += 0.1) lowest = Math.min(lowest, f.at(u, v) - plane(v))
    expect(lowest).toBeGreaterThanOrEqual(0.2 * Math.sqrt(1 + g * g) - 0.02)
    expect(f.sweep(finish, toolOf(finish))).toBeLessThanOrEqual(1e-6)
    // after the finish: never below the plane; within 3 mm of the walls the ball's own shape
    let below = Infinity
    let cusp = 0
    for (let u = 15.05; u < 65; u += 0.1)
      for (let v = 10.05; v < 40; v += 0.1) {
        const d = f.at(u, v) - plane(v)
        below = Math.min(below, d)
        if (u > 19.5 && u < 60.5 && v > 14.5 && v < 35.5) cusp = Math.max(cusp, d)
      }
    expect(below).toBeGreaterThanOrEqual(-0.005)
    // the scallop 0.02 normal; the field's cell adds up to g × cell / 2 vertically
    expect(cusp * Math.cos(Math.atan(g))).toBeLessThanOrEqual(0.02 + g * 0.05 + 0.005)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)

  it('a V-bit whose flank lies on the slope: few passes, the same surface', async () => {
    // 45° slope ⇔ a 90° V-bit's flank
    const { ops, update, feeds, toolpath, ids, warnings } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '45°' }],
      [ball('6'), vbit('12', '90°')],
    )
    const pocket = ops()[0]!
    // the automatic tool: the matching V-bit
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const id = decorPlanOperationId(pocket.id, 'slope')
    const flank = toolpath(id)
    expect(toolOf(flank).type).toBe('chamferMill')
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const raster = toolpath(id)
    expect(toolOf(raster).type).toBe('ballEndMill')
    const cuts = (tp: Toolpath) =>
      tp.passes.flatMap((p) => p.moves).filter((m) => m.kind !== 'drill' && m.role === 'cut').length
    expect(cuts(flank)).toBeLessThan(cuts(raster) / 5)
    const rough = toolpath(pocket.id)
    const time = (tp: Toolpath) => tp.stats.estimatedSeconds
    console.log(
      `DF280 40×16 pocket, 45° slope: rough ${time(rough).toFixed(1)} s; finish ball Ø6 ${time(raster).toFixed(1)} s (${cuts(raster)} passes), V-bit 90° Ø12 flank ${time(flank).toFixed(1)} s (${cuts(flank)} passes)`,
    )
    // both on the plane: never below it
    for (const tp of [flank, raster]) {
      const f = new Field(0.1, [80, 50])
      f.sweep(rough, toolOf(rough))
      f.sweep(tp, toolOf(tp))
      let below = Infinity
      for (let u = 20.05; u < 60; u += 0.1)
        for (let v = 17.05; v < 33; v += 0.1) below = Math.min(below, f.at(u, v) - (-1 - (v - 17)))
      expect(below).toBeGreaterThanOrEqual(-0.01)
    }
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(pocket.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)

  it('the tool rules: a flat end mill refused, a V-bit off the slope a warning', async () => {
    const { s, planId, ops, update, feeds, ids, warnings } = await sloped(
      [{ center: ['40', '25'], length: '40', width: '16', depth: '1', angle: '20°' }],
      [vbit('12', '90°')],
    )
    const pocket = ops()[0]!
    const r = await s.d.dispatch(
      'plan.operation.update',
      { planId, planOperationId: pocket.id, passes: [{ type: 'slope', tool: ids[0], feeds }] },
      uiSource(),
    )
    expect(r.isErr()).toBe(true)
    await update(pocket.id, { passes: [{ type: 'slope', tool: ids[1], feeds }] })
    const w = warnings().find((x) => x.rule === 'slopeFlank')
    expect(w?.severity).toBe('warning')
    expect(w?.params).toMatchObject({ match: 140 })
  }, 180_000)

  it('DF299: a slope finish by default when a tool fits; removed, a rebuild leaves it out', async () => {
    const pocket = {
      center: ['40', '25'] as [string, string],
      length: '50',
      width: '30',
      depth: '2',
    }
    const { s, planId, ops, update, warnings } = await sloped([{ ...pocket, angle: '15°' }])
    const slopes = (id = planId) =>
      s
        .plan(id)
        .setups.flatMap((x) => x.passes)
        .filter((p) => p.type === 'slope')
    const toolOfPass = (id = planId) =>
      s.plan(id).snapshots.find((x) => x.id === slopes(id)[0]?.tool)?.values as { name?: string }
    expect(slopes()).toHaveLength(1)
    expect(toolOfPass().name).toBe('Ball 6')
    expect(warnings().some((w) => w.rule === 'slopeSteps')).toBe(false)
    await update(ops()[0]!.id, { passes: [{ type: 'slope', remove: true }] })
    await s.run('plan.rebuild', { planId })
    expect(slopes()).toHaveLength(0)
    // a floor sloped after the plan was made gets it on the rebuild
    await s.run('design.pocket.add', {
      partId: s.partId,
      // at least 18 mm wide: the Ball 6 is no wider than a third of it
      shape: {
        kind: 'rectangle',
        center: ['40', '25'],
        length: '30',
        width: '20',
        cornerRadius: '4',
      },
      depth: '1',
    })
    await s.run('project.apply', {})
    const later = await s.create({ machineLibraryItemId: s.machineId })
    // pocket1's, not the flat pocket2's
    expect(slopes(later)).toHaveLength(1)
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket2',
      slope: 'plane1',
    })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: later })
    expect(slopes(later)).toHaveLength(2)
    // no tool fits (a flat end mill only): no pass, the steps warning
    const none = await sloped([{ ...pocket, angle: '15°' }], [])
    expect(
      none.s
        .plan(none.planId)
        .setups.flatMap((x) => x.passes)
        .some((p) => p.type === 'slope'),
    ).toBe(false)
    expect(none.warnings().some((w) => w.rule === 'slopeSteps')).toBe(true)
  }, 180_000)

  it('two overlapping slopes (10° and 20°) and a flat pocket over them: no gouge below either', async () => {
    const { ops, update, feeds, chain } = await sloped([
      { center: ['30', '25'], length: '40', width: '30', depth: '1', angle: '10°' },
      { center: ['50', '25'], length: '40', width: '30', depth: '1', angle: '20°' },
      { center: ['40', '25'], length: '20', width: '10', depth: '3' },
    ])
    const [a, b] = ops()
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
    // slice 3: its walls runs clipped to the material, entered from just above it: under 45 %
    expect(now.rows[2]!.air).toBeLessThan(old.rows[2]!.air * 0.45)
    expect(now.rows[4]!.fed).toBe(0)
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

  it('workholding over a slope (slice 3): every level and the finish go around it, the rest reported', async () => {
    const { s, planId, ops, update, feeds, chain, request, warnings } = await sloped([
      { center: ['40', '25'], length: '50', width: '30', depth: '2', angle: '15°' },
    ])
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    // a toe clamp on the front edge over the pocket's shallow end (its grip to 17.5 mm)
    await s.run('plan.workholding.set', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      items: [{ kind: 'toeClamp', name: 'Toe clamp 1', edge: 'vMin', at: '40', grip: '17.5' }],
    })
    const r = request(pocket.id)
    expect(r.unmachined?.length).toBe(1)
    const f = new Field(0.1, [80, 50])
    for (const { id, tp, cutter, request: q } of chain(true)) {
      expect(GeneratorRequestSchema.safeParse(q).success, id).toBe(true)
      expect(f.sweep(tp, cutter), id).toBeLessThanOrEqual(1e-6)
    }
    // under the clamp nothing is cut; beside it the slope is
    expect(f.at(40, 12)).toBe(0)
    expect(f.at(40, 16)).toBe(0)
    expect(f.at(62, 12)).toBeLessThan(-1.9)
    expect(f.at(40, 35)).toBeLessThan(-2)
    // the clearing's request carries what it leaves (the `plan.workholding.unmachined` finding)
    expect(r.unmachined![0]!.area).toBeGreaterThan(50)
    expect(warnings().filter((w) => w.severity === 'error')).toEqual([])
  }, 180_000)

  it('a sloped facing (the whole face, 10°, depth 0.5): against the cut stock, levels without a wall allowance', async () => {
    const { ops, update, feeds, request, toolpath, warnings } = await sloped(
      [],
      [ball('6')],
      async (s) => {
        await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '10°' })
        await s.run('design.facing.add', { partId: s.partId, depth: '0.5', slope: 'plane1' })
      },
    )
    const facing = ops()[0]!
    await update(facing.id, { passes: [{ type: 'slope', feeds }] })
    const g = Math.tan((10 * Math.PI) / 180)
    // the floor: z = −0.5 − g v over the whole face (the shallowest point is the hinge edge)
    const plane = (v: number) => -0.5 - g * v
    const req = request(facing.id) as GeneratorRequest & {
      readonly inputs: readonly { strategy: { finishAllowance: number }; material?: unknown }[]
    }
    expect(req.kind).toBe('regionPocket')
    // a facing has no walls to finish: every level is cut to its region (the step's edge is
    // the slope plus the leave, the stock edges open)
    expect(req.inputs.length).toBeGreaterThan(2)
    expect(req.inputs.every((i) => i.strategy.finishAllowance === 0)).toBe(true)
    expect(GeneratorRequestSchema.safeParse(req).success).toBe(true)
    const rough = toolpath(facing.id)
    const finish = toolpath(decorPlanOperationId(facing.id, 'slope'))
    const f = new Field(0.1, [80, 50])
    expect(f.sweep(rough, toolOf(rough))).toBeLessThanOrEqual(1e-6)
    // after the roughing: the leave (0.2 normal) everywhere, the top faced at the hinge
    let lowest = Infinity
    let highest = -Infinity
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) {
        lowest = Math.min(lowest, f.at(u, v) - plane(v))
        highest = Math.max(highest, f.at(u, v) - plane(v))
      }
    expect(lowest).toBeGreaterThanOrEqual(0.2 * Math.sqrt(1 + g * g) - 0.02)
    // steps of at most one stepdown (the flat 6's, 2 mm here at most) above the leave
    expect(highest).toBeLessThanOrEqual(0.2 * Math.sqrt(1 + g * g) + 3 + 0.02)
    expect(f.sweep(finish, toolOf(finish))).toBeLessThanOrEqual(1e-6)
    // after the finish: never below the plane, the scallop inside (the ball's radius off the
    // face's edges)
    let below = Infinity
    let cusp = 0
    for (let u = 0.05; u < 80; u += 0.1)
      for (let v = 0.05; v < 50; v += 0.1) {
        const d = f.at(u, v) - plane(v)
        below = Math.min(below, d)
        if (u > 3.5 && u < 76.5 && v > 3.5 && v < 46.5) cusp = Math.max(cusp, d)
      }
    expect(below).toBeGreaterThanOrEqual(-0.005)
    expect(cusp * Math.cos(Math.atan(g))).toBeLessThanOrEqual(0.02 + g * 0.05 + 0.005)
    expect(
      warnings().filter((w) => w.planOperationId?.startsWith(facing.id) && w.severity === 'error'),
    ).toEqual([])
  }, 180_000)
})

describe('the slope finish’s spacing (DF280)', () => {
  it('a ball: the closed form; a matching V-bit: its flank’s width', () => {
    const g = Math.tan((15 * Math.PI) / 180)
    const b = slopePlan(
      { type: 'ballEndMill', diameter: 6, cornerRadius: 3 } as ToolpathTool,
      g,
      0.02,
      false,
    )
    // a ball on a plane: the cusp normal to it is R − √(R² − (w / 2)²), w = p / cosθ along it
    const p = 2 * Math.sqrt(2 * 3 * 0.02 - 0.02 * 0.02) * Math.cos(Math.atan(g))
    expect(b.spacing).toBeCloseTo(p, 2)
    expect(b.offset).toBeCloseTo(3 * (1 / Math.cos(Math.atan(g)) - 1), 6)
    const v = slopePlan(
      {
        type: 'chamferMill',
        diameter: 12,
        angle: 90,
        tipDiameter: 0,
        cornerRadius: 0,
      } as ToolpathTool,
      1,
      0.02,
      false,
    )
    expect(v.spacing).toBeGreaterThan(5.9)
  })
})
