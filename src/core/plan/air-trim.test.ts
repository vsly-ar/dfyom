// @module-tag heavy
// Stock model SM-13 (docs/architecture/stock-model.md#air-cut-trimming-sm-13): air-cut trimming
// on four plans – a pocket after a larger facing, a rest pass after roughing, a second setup over
// material the first cleared, a tilted setup after the axis setup – each generated with the flag
// on and off. Invariants: the truth after the plan the same, no new plan finding, every export
// passes its checks, the time never higher, every new link above the truth before its operation.
import { afterEach, describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { capsuleTop } from '../stock/clearance'
import { segmentDistance } from './workholding/obstacles'
import { simulateStock } from '../stock/simulate-stock'
import { createToolpathCache, type ToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Move, Toolpath, Vec3 } from '../toolpath/model'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { simulateTilt, Z_STEP } from '../toolpath/simulate'
import type { ProjectDoc } from '../project/document'
import type { PlanWarning } from './checks'
import { airTrimFlag } from './flags'
import { asCutStamps, type AsCutStamp } from './in-process-stock'
import type { WorkerPort } from '../commands/jobs'
import { aborted } from '../workers/steps'
import { toolpathTrimTask, type ToolpathTrimTaskInput } from '../workers/tasks'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { loadPlan } from './plan'
import { flat6, opsOf, planSetup, type PlanSetup } from './plan.fixture'
import { tiltedPlan } from './tilted.fixture'
import { setupsOf, type UpstreamEntry } from './truth-before'

const region2d = nodeRegion2d()
const ui = uiSource()

afterEach(() => {
  airTrimFlag.on = true
})

interface Built {
  readonly doc: () => ProjectDoc
  readonly planId: string
  readonly toolpaths: ToolpathCache
  readonly query: (name: string, args: object) => unknown
  readonly generate: () => Promise<void>
  readonly services: Parameters<typeof exportPlan>[2]
  /** The `planSetup` plans only. */
  readonly s?: PlanSetup
  /** The worker tasks run, by name, in order. */
  readonly tasks: string[]
  /** The inputs of the trims run. */
  readonly trims: ToolpathTrimTaskInput[]
}

/** A plan from `planSetup` (its own services). */
async function fromSetup(
  stock: object,
  build: (run: (n: string, a: object) => Promise<unknown>, partId: string) => Promise<void>,
  after?: (s: PlanSetup, planId: string) => Promise<void>,
): Promise<Built> {
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const tasks: string[] = []
  const trims: ToolpathTrimTaskInput[] = []
  const workers: WorkerPort = {
    run(task, input, ctl) {
      tasks.push(task.name)
      if (task.name === 'toolpath.trim') trims.push(input as unknown as ToolpathTrimTaskInput)
      return inner.run(task, input, ctl)
    },
  }
  const services = { region2d, toolpaths: createToolpathCache(), workers }
  const s = await planSetup({ part: false, services, stock })
  await build((n, a) => s.run(n, a), s.partId)
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  if (after !== undefined) await after(s, planId)
  return {
    doc: () => s.d.doc,
    planId,
    toolpaths: services.toolpaths,
    query: (n, a) => s.query(n, a),
    generate: async () => {
      const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
    },
    services: services as never,
    s,
    tasks,
    trims,
  }
}

/**
 * Top: a 40 × 30 pocket 8 deep (`narrow: false`: none); Top 2 (split after it): a 56 × 40 pocket
 * 4 deep round it.
 */
const twoPockets = (narrow = true, holding?: object[]) =>
  fromSetup(
    BLOCK,
    async (run, partId) => {
      if (narrow)
        await run('design.pocket.add', {
          partId,
          shape: rectangle('50', '30', '40', '30'),
          depth: '8',
        })
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '56', '40'),
        depth: '4',
      })
    },
    async (s, planId) => {
      if (!narrow) return
      const [setup] = s.plan(planId).setups
      const wide = setup!.operations.find((o) =>
        o.designOperationIds.includes(s.part().operations[1]!.id),
      )!
      await s.run('plan.setup.split', {
        planId,
        setupId: setup!.id,
        planOperationIds: [wide.id],
      })
      if (holding !== undefined)
        await s.run('plan.workholding.set', {
          planId,
          setupId: s.plan(planId).setups[1]!.id,
          items: holding,
        })
    },
  )

const rectangle = (cx: string, cy: string, length: string, width: string) => ({
  kind: 'rectangle',
  center: [cx, cy],
  length,
  width,
  cornerRadius: '4',
})

const LID = {
  name: 'Lid',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

const BLOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '100',
  width: '60',
  thickness: '20',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

/** What one generation of a plan gives. */
interface Outcome {
  readonly inputs: readonly PlanOperationInput[]
  readonly toolpaths: readonly Toolpath[]
  readonly warnings: readonly PlanWarning[]
  /** The truth after the plan: per setup frame its `sample` field's heights. */
  readonly volume: number
  readonly fields: readonly (ArrayLike<number> | undefined)[]
  readonly seconds: number
}

async function outcome(b: Built, trim: boolean): Promise<Outcome> {
  airTrimFlag.on = trim
  await b.generate()
  const doc = b.doc()
  const inputs = expectOk(planOperationInputs(doc, b.planId))
  const toolpaths = inputs.map((i) => {
    const tp = b.toolpaths.get(i.inputHash)
    expect(tp, i.planOperationId).toBeDefined()
    return tp!
  })
  const warnings = (
    b.query('plan.warning.list', { planId: b.planId }) as { warnings: PlanWarning[] }
  ).warnings
  // every setup's program exports (the material check, the travel pass, the holder check)
  const plan = expectOk(loadPlan(doc, b.planId, 'test'))
  for (const setup of plan.setups)
    expectOk(await exportPlan(doc, b.planId, b.services, { setupId: setup.id }))
  const entries: UpstreamEntry[] = inputs.map((input, i) => ({ input, toolpath: toolpaths[i]! }))
  const stock = stockOf(inputs[0]!)
  const sim = expectOk(simulateStock({ stock, cell: 0.25, setups: setupsOf(entries) }))
  const fields = inputs.map((i) => sim.model.heightField(frameOf(i), { mode: 'sample' })?.h)
  const seconds = toolpaths.reduce((s, t) => s + t.stats.estimatedSeconds, 0)
  airTrimFlag.on = true
  return { inputs, toolpaths, warnings, volume: sim.model.volume(), fields, seconds }
}

const stockOf = (i: PlanOperationInput) => ({
  length: i.stock.length.canonical,
  width: i.stock.width.canonical,
  thickness: i.stock.thickness.canonical,
})

const frameOf = (i: PlanOperationInput) =>
  resolveSetupFrame(
    {
      direction: i.setup.direction,
      rotation: i.setup.rotation,
      zero: i.setup.zero,
      ...(i.setup.tilt === undefined ? {} : { tilt: simulateTilt(i.setup.tilt) }),
    },
    stockOf(i),
  ).wcs

const key = (w: PlanWarning) => `${w.code}:${w.rule ?? ''}:${w.planOperationId ?? ''}`

/**
 * The invariants of SM-13 between the untrimmed (`off`) and trimmed (`on`) plans; the trimmed
 * operations' time saved (s) per operation id.
 */
function expectInvariants(off: Outcome, on: Outcome): Map<string, number> {
  // the same operations and the same truth after the plan
  expect(on.inputs.map((i) => i.planOperationId)).toEqual(off.inputs.map((i) => i.planOperationId))
  expect(Math.abs(on.volume - off.volume)).toBeLessThan(1e-6 * off.volume + 1e-3)
  on.fields.forEach((f, k) => {
    const g = off.fields[k]
    expect(f === undefined, `field ${k}`).toBe(g === undefined)
    if (f === undefined || g === undefined) return
    let most = 0
    for (let c = 0; c < f.length; c++) most = Math.max(most, Math.abs(f[c]! - g[c]!))
    expect(most, `field ${k}`).toBeLessThanOrEqual(Z_STEP)
  })
  // no new finding
  const before = new Set(off.warnings.map(key))
  expect(on.warnings.map(key).filter((k) => !before.has(k))).toEqual([])
  // the time never higher; a trimmed operation's links stay above the truth before it
  const saved = new Map<string, number>()
  on.toolpaths.forEach((tp, k) => {
    const was = off.toolpaths[k]!
    expect(tp.stats.estimatedSeconds).toBeLessThanOrEqual(was.stats.estimatedSeconds + 1e-9)
    if (tp.trimmed === undefined) {
      expect(tp.passes).toEqual(was.passes)
      return
    }
    expect(tp.trimmed.seconds).toBeCloseTo(
      was.stats.estimatedSeconds - tp.stats.estimatedSeconds,
      6,
    )
    saved.set(on.inputs[k]!.planOperationId, tp.trimmed.seconds)
    expectLinksInAir(on, k, was)
  })
  return saved
}

/**
 * Every link of operation `k` that the untrimmed toolpath has not stays above the truth before
 * the operation (the `sample` field at 0.1 mm, the tool's radius, no margin).
 */
function expectLinksInAir(
  o: Pick<Outcome, 'inputs' | 'toolpaths'>,
  k: number,
  was: Toolpath,
  stamps: readonly AsCutStamp[] = [],
): void {
  const input = o.inputs[k]!
  const tool = toolpathTool(input.tool, input.toolSnapshotId)
  const earlier: UpstreamEntry[] = o.inputs
    .slice(0, k)
    .map((i, j) => ({ input: i, toolpath: o.toolpaths[j]! }))
  const sim = expectOk(
    simulateStock({ stock: stockOf(input), cell: 0.1, setups: setupsOf(earlier) }, { stamps }),
  )
  const f = sim.model.heightField(frameOf(input), { mode: 'sample' })!
  const surface = { h: f.h, nu: f.nu, nv: f.nv, cell: f.cell, ou: f.origin[0], ov: f.origin[1] }
  const old = pieces(was)
  let pos: Vec3 | undefined
  let links = 0
  for (const p of o.toolpaths[k]!.passes)
    for (const m of p.moves) {
      if (pos !== undefined && isNewLink(pos, m, old)) {
        const to = (m as { to: Vec3 }).to
        const top = capsuleTop(surface, pos[0], pos[1], to[0], to[1], tool.diameter / 2, -Infinity)
        expect(top, `link to ${to.join(',')}`).toBeLessThanOrEqual(Math.min(pos[2], to[2]) + Z_STEP)
        links++
      }
      pos = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    }
  expect(links).toBeGreaterThan(0)
}

/** The untrimmed toolpath's links as geometry: line segments and arcs' circles. */
function pieces(tp: Toolpath) {
  const lines: { s: [Vec3, Vec3]; feed: number }[] = []
  const arcs: { center: readonly number[]; r: number; feed: number }[] = []
  let pos: Vec3 | undefined
  for (const p of tp.passes)
    for (const m of p.moves) {
      const link = m.kind !== 'drill' && m.kind !== 'rapid' && m.role === 'link'
      if (pos !== undefined && link && m.kind === 'line')
        lines.push({ s: [pos, m.to], feed: m.feed })
      if (pos !== undefined && link && m.kind === 'arc')
        arcs.push({
          center: m.center,
          r: Math.hypot(pos[0] - m.center[0], pos[1] - m.center[1]),
          feed: m.feed,
        })
      pos = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    }
  return { lines, arcs }
}

const onSegment = (x: Vec3, [p, q]: [Vec3, Vec3]) => {
  const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
  const L2 = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2
  const t =
    L2 === 0 ? 0 : ((x[0] - p[0]) * d[0]! + (x[1] - p[1]) * d[1]! + (x[2] - p[2]) * d[2]!) / L2
  if (t < -1e-9 || t > 1 + 1e-9) return false
  return (
    Math.hypot(p[0] + t * d[0]! - x[0], p[1] + t * d[1]! - x[1], p[2] + t * d[2]! - x[2]) < 1e-6
  )
}

/**
 * A link the trim made: not a kept piece of one of the untrimmed toolpath's links (a piece keeps
 * its move's geometry, role and feed, so an original link's remainder is no new link).
 */
function isNewLink(from: Vec3, m: Move, old: ReturnType<typeof pieces>): boolean {
  if ((m.kind !== 'line' && m.kind !== 'arc') || m.role !== 'link') return false
  if (m.kind === 'line')
    return !old.lines.some((l) => l.feed === m.feed && onSegment(from, l.s) && onSegment(m.to, l.s))
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  return !old.arcs.some(
    (a) =>
      a.feed === m.feed &&
      Math.hypot(a.center[0]! - m.center[0], a.center[1]! - m.center[1]) < 1e-6 &&
      Math.abs(a.r - r) < 1e-6,
  )
}

/** Both ways on fresh plans. */
async function both(build: () => Promise<Built>) {
  const off = await outcome(await build(), false)
  const on = await outcome(await build(), true)
  return { off, on, saved: expectInvariants(off, on) }
}

describe('air-cut trimming (SM-13)', () => {
  it('a pocket after a larger facing', async () => {
    // nothing to trim: the pocket already starts on the faced floor (DF61's material band);
    // measured 180.4 s both ways
    const r = await both(() =>
      fromSetup(BLOCK, async (run, partId) => {
        await run('design.facing.add', { partId, depth: '4' })
        await run('design.pocket.add', {
          partId,
          shape: {
            kind: 'rectangle',
            center: ['50', '30'],
            length: '40',
            width: '30',
            cornerRadius: '4',
          },
          depth: '8',
        })
      }),
    )
    expect(r.saved.size).toBe(0)
  }, 120_000)

  it('a rest pass after roughing', async () => {
    const r = await both(() =>
      fromSetup(
        LID,
        async (run, partId) => {
          const add = (values: object) => run('library.tool.add', { values: libraryInput(values) })
          await add({
            ...flat6(),
            name: 'Flat 3',
            diameter: len('3'),
            fluteLength: len('12'),
            presets: [],
          })
          await add({ ...flat6(), name: 'Flat 8', diameter: len('8') })
          await run('design.pocket.add', {
            partId,
            shape: {
              kind: 'rectangle',
              center: ['40', '25'],
              length: '60',
              width: '40',
              cornerRadius: '1.5',
            },
            depth: '8',
          })
        },
        async (s, planId) => {
          // PW8: roughing is the pocket's rough pass (its tool the auto choice, the Ø 8)
          await s.run('plan.operation.update', {
            planId,
            planOperationId: opsOf(s.plan(planId))[0]!.id,
            passes: [{ type: 'rough' }],
          })
        },
      ),
    )
    // measured: the Ø 3 rest pass, 106.3 → 96.6 s
    expect(r.saved.size).toBe(1)
    expect(r.on.seconds).toBeLessThan(r.off.seconds)
  }, 120_000)

  it('a second setup over material the first cleared', async () => {
    // Top: a 40 × 30 pocket 8 deep; Top 2 (split after it): a 56 × 40 pocket 4 deep round it,
    // whose inner rings lie over the first's opening. (A through pocket's opening reads as
    // material from the bottom: the `upper` view pins an emptied ray at the face when a cut goes
    // through, T1's loose piece, and a height field sees no cavity under material. A side setup is
    // not trimmed: the travel check's field for a side face ignores the other faces' cuts.)
    const r = await both(() => twoPockets())
    expect(r.on.inputs.map((i) => i.setup.id)).toEqual([
      r.on.inputs[0]!.setup.id,
      expect.not.stringMatching(r.on.inputs[0]!.setup.id),
    ])
    expect(r.saved.size).toBe(1)
    expect(r.on.seconds).toBeLessThan(r.off.seconds)
  }, 120_000)

  it('a tilted setup after the axis setup', async () => {
    const build = async (): Promise<Built> => {
      const t = await tiltedPlan({ cover: true })
      return {
        doc: () => t.d.doc,
        planId: t.planId,
        toolpaths: t.toolpaths,
        query: (n, a) => expectOk(t.d.query(n, a, t.ui)).value,
        generate: async () => {
          const { jobId } = (await t.run('plan.toolpath.generate', { planId: t.planId })) as {
            jobId: string
          }
          expectOk(await t.d.job(jobId).unwrap().result)
        },
        tasks: [],
        trims: [],
        services: {
          region2d,
          toolpaths: t.toolpaths,
          workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
        } as never,
      }
    }
    const r = await both(build)
    // measured: the inner pocket on the plane after the cover pocket, 538.3 → 523.9 s
    expect(r.saved.size).toBe(1)
    expect(r.on.seconds).toBeLessThan(r.off.seconds)
  }, 120_000)

  it('DF419: a changed truth trims again from the cached generation; a stale link is flagged', async () => {
    // a screw in a corner, away from both pockets: workholding modelled, so the wide pocket is not
    // entered from the narrow one (SE-e's `beside`, whose toolpath follows the truth itself)
    const b = await twoPockets(true, [{ kind: 'screw', center: ['5', '5'], top: '0' }])
    const s = b.s!
    const inputs = () => expectOk(planOperationInputs(b.doc(), b.planId))
    // rings of 0.4 D: at the default (DF1426) nothing is left to trim once the first is deepened
    for (const { planOperationId } of inputs())
      await s.run('plan.operation.update', {
        planId: b.planId,
        planOperationId,
        passes: [{ type: 'clear', feeds: { overrides: { stepover: '2.4 mm' } } }],
      })
    await b.generate()
    const [narrowIn, wideIn] = inputs()
    expect(wideIn!.generationHash).not.toBe(wideIn!.inputHash)
    const trimmed = b.toolpaths.get(wideIn!.inputHash)!
    expect(trimmed.trimmed).toBeDefined()
    const narrowOp = s.part().operations[0]!.id
    // the trim switched off: the served key changes, the generator's does not; the cached
    // generation is served, nothing generated again
    b.tasks.length = 0
    airTrimFlag.on = false
    const [, off] = inputs()
    expect(off!.generationHash).toBe(wideIn!.generationHash)
    expect(off!.inputHash).not.toBe(wideIn!.inputHash)
    expect(b.toolpaths.get(off!.inputHash)).toBeUndefined()
    await b.generate()
    expect(b.tasks).not.toContain('toolpath.generate')
    expect(b.toolpaths.get(off!.inputHash)!.trimmed).toBeUndefined()
    airTrimFlag.on = true
    // marked cut by a run, geometry unchanged: the truth is the planned one, the trim is kept
    await s.run('design.part.update', {
      partId: s.partId,
      alreadyCut: [narrowOp],
      cutByRun: b.planId,
    })
    await s.run('project.apply', {})
    expect(inputs()[1]!.inputHash).toBe(wideIn!.inputHash)
    // deepened after its run: a recut whose as-cut stamp (the old 8 mm floor) is shallower than
    // its design; the wide pocket's links stay above the truth before it, stamps included
    await s.run('design.pocket.update', { partId: s.partId, operationId: narrowOp, depth: '10' })
    await s.run('project.apply', {})
    await b.generate()
    const now = inputs()
    const plan = expectOk(loadPlan(b.doc(), b.planId, 'test'))
    const stamps = asCutStamps(plan, region2d)
    expect(stamps.map((st) => [st.unit, st.floor])).toEqual([[narrowOp, -8]])
    const paths = now.map((i) => b.toolpaths.get(i.inputHash)!)
    expect(paths[1]!.trimmed).toBeDefined()
    const untrimmed = b.toolpaths.get(now[1]!.generationHash)!
    expectLinksInAir({ inputs: now, toolpaths: paths }, 1, untrimmed, stamps)
    void narrowIn

    // belt and braces: the wide pocket alone, served the trim proven over the narrow pocket's
    // opening: the export's material check finds the stale links fed through material
    const alone = await twoPockets(false)
    const [only] = expectOk(planOperationInputs(alone.doc(), alone.planId))
    alone.toolpaths.set(alone.planId, only!.planOperationId, only!.inputHash, trimmed)
    const e = expectOk(await exportPlan(alone.doc(), alone.planId, alone.services))
    expect(
      e.warnings.filter(
        (w) => w.code === 'plan.travel.engagement' && w.planOperationId === only!.planOperationId,
      ).length,
    ).toBeGreaterThan(0)
  }, 180_000)

  it('a clamp in the second setup over the first opening: the trim keeps out of it', async () => {
    // code review 2026-12-09: a screw head on the narrow pocket's floor in Top 2; the wide
    // pocket's rings go round it (keep-out), and a straight link over the opening must not cut
    // through it (the workholding check would refuse it, the machine would hit it)
    // (off the opening's middle: DF1179's larger margin leaves no air on both sides of it there)
    const screw = { kind: 'screw', center: ['40', '30'], top: '0' }
    const r = await both(() => twoPockets(true, [screw]))
    const k = r.on.inputs.findIndex((i) => i.keepOut !== undefined)
    expect(k).toBe(1)
    const input = r.on.inputs[k]!
    const zones = input.keepOut!.zones
    expect(zones.length).toBeGreaterThan(0)
    // no new finding (`both`: plan.workholding.* included); every fed move below the screw's
    // top keeps the check's margin from it
    const R = toolpathTool(input.tool, input.toolSnapshotId).diameter / 2
    let pos: Vec3 | undefined
    let links = 0
    for (const p of r.on.toolpaths[k]!.passes)
      for (const m of p.moves) {
        if (pos !== undefined && m.kind === 'line' && m.role === 'link' && m.feed > 0)
          for (const z of zones)
            if (Math.min(pos[2], m.to[2]) < z.zMax + input.keepOut!.margin) {
              const d = segmentDistance(z.footprint, [pos[0], pos[1]], [m.to[0], m.to[1]])
              expect(d.distance - R).toBeGreaterThanOrEqual(input.keepOut!.margin - 1e-6)
              links++
            }
        if (m.kind !== 'drill') pos = m.to
      }
    expect(links).toBeGreaterThan(0)
    expect(r.saved.size).toBe(1)
  }, 180_000)

  it('DF1327: whether earlier cuts can hold air is read in the task, never before it', async () => {
    // the first pocket 4 deep, the second in its floor: the cuts reach it, and leave no air there
    const b = await fromSetup(BLOCK, async (run, partId) => {
      for (const [side, depth] of [
        ['40', '4'],
        ['24', '8'],
      ] as const)
        await run('design.pocket.add', {
          partId,
          shape: rectangle('50', '30', side, side === '40' ? '30' : '20'),
          depth,
        })
    })
    b.tasks.length = 0
    await b.generate()
    const inner = expectOk(planOperationInputs(b.doc(), b.planId))[1]!
    expect(b.tasks.filter((t) => t === 'toolpath.trim')).toHaveLength(1)
    // nothing to trim: nothing comes back, the toolpath stays the generator's own object
    const served = b.toolpaths.get(inner.inputHash)!
    expect(served.trimmed).toBeUndefined()
    expect(served).toBe(b.toolpaths.get(inner.generationHash))
    // an abort while it reads the earlier cuts ends the task as aborted
    const got = await toolpathTrimTask.run(b.trims.at(-1)!, {
      steps: { step: () => aborted() },
    } as never)
    expect(got.isErr() && got.unwrapErr().code).toBe('op.aborted')
  }, 120_000)

  it('a locked feed rate keeps the operation untrimmed (the user way out, as DF165)', async () => {
    const b = await twoPockets()
    const s = b.s!
    const wide = () => expectOk(planOperationInputs(b.doc(), b.planId))[1]!
    await b.generate()
    expect(b.toolpaths.get(wide().inputHash)!.trimmed).toBeDefined()
    await s.run('plan.operation.update', {
      planId: b.planId,
      planOperationId: wide().planOperationId,
      passes: [{ feeds: { locks: { feedRate: true } } }],
    })
    await b.generate()
    expect(b.toolpaths.get(wide().inputHash)!.trimmed).toBeUndefined()
  }, 120_000)
})
