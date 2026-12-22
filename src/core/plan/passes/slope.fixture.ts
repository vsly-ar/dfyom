// Test-only: the harness of the sloped-floor plan tests (slope*.test.ts, split by topic so
// they spread over the workers, proposal-test-tiers TT3): a part of sloped pockets and its plan
// through the public commands, its toolpaths (one by one, or chained with the slope truth),
// and the height field the tests sweep them onto. Not app code.
// Spec: docs/modes/sloped-floor.md#verification
import { Ok } from '../../../shared/result'
import type { Services } from '../../commands/context'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../../library/library.fixture'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Move, Pass, Toolpath, ToolpathTool } from '../../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../../toolpath/request'
import { toolProfile } from '../../toolpath/tool-profile'
import type { PlanWarning } from '../checks'
import { planOperationInputs } from '../inputs'
import { readsSlopeTruth, slopeTruth } from '../tilt-truth'
import type { UpstreamEntry } from '../truth-before'
import { flat6, opsOf, planSetup } from '../plan.fixture'

export const port = nodeRegion2d()

export const STOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '20',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

export const ball = (d: string) => ({
  ...flat6(),
  name: `Ball ${d}`,
  type: 'ballEndMill' as const,
  diameter: len(d),
  presets: [],
})
export const vbit = (d: string, angle: string) => ({
  ...flat6(),
  name: `V ${angle}`,
  type: 'chamferMill' as const,
  diameter: len(d),
  angle,
  presets: [],
})

/** The tool of a request (a clone group's: its first part's). */
function cutterOf(r: GeneratorRequest): ToolpathTool {
  const one = r.kind === 'group' ? r.parts[0]! : r
  return (one as unknown as { readonly inputs: readonly { tool: ToolpathTool }[] }).inputs[0]!.tool
}

/** Pockets on the top face (each with its plane, `hinge` and `angle`) and the plan. */
export async function sloped(
  pockets: readonly {
    readonly center: [string, string]
    readonly length: string
    readonly width: string
    readonly depth: string
    readonly angle?: string
    /** The stock edge the plane falls away from; absent: `vMin`. */
    readonly hinge?: 'uMin' | 'uMax' | 'vMin' | 'vMax'
  }[],
  tools: readonly object[] = [ball('6')],
  more?: (s: Awaited<ReturnType<typeof planSetup>>) => Promise<void>,
  services?: Partial<Services>,
  material: { readonly name: string; readonly class: 'hardwood' | 'aluminum' } = STOCK.material,
) {
  const s = await planSetup({
    part: false,
    stock: { ...STOCK, material },
    ...(services === undefined ? {} : { services }),
  })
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
      await s.run('design.plane.set', {
        partId: s.partId,
        hinge: p.hinge ?? 'vMin',
        angle: p.angle,
      })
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
    const r = request(id)
    const tp = expectOk(generateRequest(r as never, undefined, () => Ok(port)))
    return { ...tp, cutter: cutterOf(r) }
  }
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  /**
   * Every plan operation's toolpath in machining order, as `ensureToolpath` makes them: slice 2
   * gives an operation that reads it (`readsSlopeTruth`) the truth after the ones before
   * (`slopeTruth`); `truth: false` generates each from the claims alone (slice 1). `change`: each
   * input as it is generated (`tiled`: without side passes, SE-c).
   */
  const chain = (truth: boolean, change: object = {}) => {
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
        toGeneratorInputs(
          { ...input, ...(t === undefined ? {} : { slopeTruth: t }), ...change },
          port,
        ),
      ) as GeneratorRequest
      const tp = expectOk(generateRequest(req as never, undefined, () => Ok(port)))
      done.push({ input, toolpath: tp })
      out.push({ id: input.planOperationId, tp, cutter: cutterOf(req), request: req })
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
export class Field {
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
  /**
   * Sweeps the fed moves; returns the rapids' worst depth into the material (mm, ≤ 0 = none).
   * `cut`: told at every step of a fed move what it removed: how deep at most, over what area.
   */
  sweep(
    tp: Toolpath,
    tool: ToolpathTool,
    cut?: (at: readonly number[], m: Move, pass: Pass, deep: number, area: number) => void,
  ): number {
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
          let deep = 0
          let cells = 0
          const ci = Math.floor(x / this.cell)
          const cj = Math.floor(y / this.cell)
          const rapid = m.kind === 'rapid'
          // a rapid: the cell under the tip first (r ≤ cell / √2 ≤ R), so the bound below holds
          // from the start; a maximum, so the order changes nothing
          if (rapid && ci >= 0 && ci < this.n[0] && cj >= 0 && cj < this.n[1]) {
            const r = Math.hypot((ci + 0.5) * this.cell - x, (cj + 0.5) * this.cell - y)
            if (r <= R)
              worst = Math.max(worst, this.z[cj * this.n[0] + ci]! - (zt + prof.surface(r)))
          }
          for (let j = cj - k; j <= cj + k; j++) {
            if (j < 0 || j >= this.n[1]) continue
            // the row's cells that can lie within R, a cell to spare (no distance for the corners)
            const half = Math.sqrt(Math.max(0, R * R - ((j + 0.5) * this.cell - y) ** 2))
            const i1 = Math.min(ci + k, Math.ceil((x + half) / this.cell) + 1)
            for (let i = Math.max(ci - k, Math.floor((x - half) / this.cell) - 1); i <= i1; i++) {
              if (i < 0 || i >= this.n[0]) continue
              const c = j * this.n[0] + i
              const zc = this.z[c]!
              // the surface is ≥ 0 above the tip: a cell the tip itself does not reach (a feed)
              // or that cannot beat the worst (a rapid) is skipped before the distance and the
              // surface, the same numbers (testing.md, make oracles cheap; TT3)
              if (rapid ? zc - zt <= worst : zt >= zc) continue
              const r = Math.hypot((i + 0.5) * this.cell - x, (j + 0.5) * this.cell - y)
              if (r > R) continue
              const h = zt + prof.surface(r)
              if (rapid) worst = Math.max(worst, zc - h)
              else if (h < zc) {
                if (h < zc - 1e-3) {
                  removed = true
                  deep = Math.max(deep, zc - h)
                  cells++
                }
                this.z[c] = h
              }
            }
          }
          if (m.kind !== 'rapid' && !removed && q > 0) this.air += len / steps
          if (m.kind !== 'rapid') cut?.([x, y, zt], m, pass, deep, cells * this.cell ** 2)
        }
        from = to
      }
    return worst
  }
}

export const toolOf = (tp: { readonly cutter: ToolpathTool }): ToolpathTool => tp.cutter
