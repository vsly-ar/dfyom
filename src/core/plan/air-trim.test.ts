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
}

/** A plan from `planSetup` (its own services). */
async function fromSetup(
  stock: object,
  build: (run: (n: string, a: object) => Promise<unknown>, partId: string) => Promise<void>,
  after?: (s: PlanSetup, planId: string) => Promise<void>,
): Promise<Built> {
  const inner = createInProcessWorkers({ region2d: () => Ok(region2d) })
  const tasks: string[] = []
  const workers: WorkerPort = {
    run(task, input, ctl) {
      tasks.push(task.name)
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
  }
}

/**
 * Top: a 40 × 30 pocket 8 deep (`narrow: false`: none); Top 2 (split after it): a 56 × 40 pocket
 * 4 deep round it.
 */
const twoPockets = (narrow = true) =>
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
  const old = new Set(
    was.passes.flatMap((p) =>
      p.moves.filter((m) => m.kind !== 'rapid').map((m) => JSON.stringify(m)),
    ),
  )
  let pos: Vec3 | undefined
  let links = 0
  for (const p of o.toolpaths[k]!.passes)
    for (const m of p.moves) {
      if (pos !== undefined && isNewLink(m, old)) {
        const to = (m as { to: Vec3 }).to
        const top = capsuleTop(surface, pos[0], pos[1], to[0], to[1], tool.diameter / 2, -Infinity)
        expect(top, `link to ${to.join(',')}`).toBeLessThanOrEqual(Math.min(pos[2], to[2]) + Z_STEP)
        links++
      }
      pos = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    }
  expect(links).toBeGreaterThan(0)
}

const isNewLink = (m: Move, old: ReadonlySet<string>) =>
  m.kind !== 'rapid' && m.kind !== 'drill' && m.role === 'link' && !old.has(JSON.stringify(m))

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
    const b = await twoPockets()
    const s = b.s!
    const inputs = () => expectOk(planOperationInputs(b.doc(), b.planId))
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
})
