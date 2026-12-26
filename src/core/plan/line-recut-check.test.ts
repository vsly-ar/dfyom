// @module-tag heavy
// DF1315: a Line cut again after an edit goes through the material check: in full like a new one,
// for the difference over the groove its run cut. A correct recut is never refused.
// Spec: docs/modes/safe-links.md#material-check-df224 (Recut units),
// docs/modes/cut-state.md#which-tool-cut-a-line-df1315
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import type { PartDTO } from '../design/part.dto'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import type { ProjectDoc } from '../project/document'
import { ranMachine } from '../run/last-run.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { ballEndMill, chamferMill } from '../toolpath/testing/fixtures'
import { programCuts, stockOracle } from '../toolpath/testing/stock-oracle'
import { planOperationInputs } from './inputs'
import { currentSetupMaterial } from './material-check'
import { loadPlan } from './plan'
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const BLOCK = {
  name: 'Block',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}
/** A cutter by name: metal left higher above its tip than its flutes, or its cone, is in its way. */
const cutter = (name: string, type: string, d: string, more: object = {}) => ({
  name,
  type,
  diameter: len(d),
  fluteLength: len('2'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
  ...more,
})
const V60 = cutter('V-bit 60', 'chamferMill', '6', { angle: deg('60'), fluteLength: len('6') })
const V30 = cutter('V-bit 30', 'chamferMill', '6', { angle: deg('30'), fluteLength: len('12') })
// relieved: 2 mm of flutes end at the ball's equator, where a Ø 4 shank meets the level above (DF1436)
const BALL = cutter('Ball 4', 'ballEndMill', '4', { shankDiameter: len('3') })
const FLAT = cutter('Flat 5', 'flatEndMill', '5')

interface Cut {
  readonly tool: object
  readonly depth: string | { start: string; end: string }
  /** The line's end (X); it starts at X 20. */
  readonly to?: string
  readonly on?: string
}
const depthOf = (d: Cut['depth']) => d
const RULES = ['cutIntoMaterial', 'travelIntoMaterial', 'recutUnsure']

async function planned(
  { tool, depth, to = '60', on }: Cut,
  before?: (s: PlanSetup) => Promise<unknown>,
  by: boolean | 'library' = true,
) {
  const { machine, ran } = ranMachine()
  const services = {
    machine,
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services, stock: BLOCK })
  await before?.(s)
  await s.run('design.line.add', {
    partId: s.partId,
    paths: [{ segment: { start: ['20', '20'], end: [to, '30'] } }],
    depth: depthOf(depth),
    ...(on === undefined ? {} : { on }),
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const op = () => opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('line1'))!
  /**
   * The plan cuts the Line with `values`; `design`: as its design says, by the shape of the tool or
   * by the library tool itself.
   */
  const take = async (values: object, design: boolean | 'library' = by) => {
    const t = values as { type: string; diameter: { source: string }; angle?: { source: string } }
    if (design === true) {
      await s.run('design.operation.tool.set', {
        partId: s.partId,
        operationId: 'line1',
        tool: {
          kind: 'generalized',
          type: t.type,
          diameter: t.diameter.source,
          ...(t.angle === undefined ? {} : { angle: t.angle.source }),
        },
      })
      await s.run('project.apply', {})
    }
    const { id } = (await s.run('library.tool.add', { values: libraryInput(values) })) as {
      id: string
    }
    if (design === 'library') {
      await s.run('design.operation.tool.set', {
        partId: s.partId,
        operationId: 'line1',
        tool: { kind: 'specific', toolLibraryItemId: id },
      })
      await s.run('project.apply', {})
    }
    await s.run('plan.tool.assign', { planId, planOperationId: op().id, toolLibraryItemId: id })
  }
  await take(tool)
  const run = () => ran(s.d.doc, planId)
  const mark = () =>
    s.run('design.part.update', { partId: s.partId, alreadyCut: ['line1'], cutByRun: planId })
  const edit = async (c: Partial<Cut>) => {
    await s.run('design.line.update', {
      partId: s.partId,
      operationId: 'line1',
      ...(c.depth === undefined ? {} : { depth: depthOf(c.depth) }),
      ...(c.to === undefined
        ? {}
        : { paths: [{ segment: { start: ['20', '20'], end: [c.to, '30'] } }] }),
    })
    await s.run('project.apply', {})
    if (c.tool !== undefined) await take(c.tool)
  }
  const exported = async (doc: ProjectDoc = s.d.doc) => {
    const r = await exportPlan(doc, planId, services)
    return r.isErr()
      ? { refused: r.unwrapErr().issues[0]?.rule }
      : {
          warned: r
            .unwrap()
            .warnings.filter((w) => RULES.includes(w.rule))
            .map((w) => w.rule),
        }
  }
  const program = async (doc: ProjectDoc = s.d.doc) =>
    expectOk(await exportPlan(doc, planId, services)).text
  const levels = async (doc?: ProjectDoc) =>
    [...(await program(doc)).matchAll(/^[^(;\n]*Z(-[\d.]+)/gm)].map((m) => Number(m[1]))
  return { s, services, planId, take, run, mark, edit, exported, program, levels }
}

/** `from` run and marked, edited by `change`; and a new plan of the edited design. */
async function again(
  from: Cut,
  change: Partial<Cut>,
  before?: (s: PlanSetup) => Promise<unknown>,
  by?: boolean | 'library',
) {
  const p = await planned(from, before, by)
  await p.exported()
  p.run()
  await p.mark()
  await p.edit(change)
  return { p, full: await planned({ ...from, ...change }, before, by) }
}
/** The project without the tools its run marks keep. */
const withoutCutters = (doc: ProjectDoc): ProjectDoc => {
  const d = structuredClone(doc) as ProjectDoc
  const parts = [...Object.values(d.parts), ...Object.values(d.plans).map((x) => x.design.part)]
  for (const part of parts as PartDTO[])
    for (const m of Object.values(part.alreadyCutMarks ?? {})) delete m.cutters
  return d
}
const pocket = (s: PlanSetup) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['30', '25'], length: '40', width: '30' },
    depth: '6',
  })

describe('the material check of a Line cut again (DF1315)', () => {
  it.each([
    ['deeper, for the difference', { tool: V60, depth: '0.5' }, { depth: '1' }],
    ['longer, in full', { tool: V60, depth: '0.5' }, { to: '70' }],
    ['deeper by another tool, in full', { tool: BALL, depth: '0.5' }, { depth: '1', tool: V60 }],
  ] as [string, Cut, Partial<Cut>][])(
    '%s: a cut into the pocket wall is refused, as in a new plan',
    async (_, from, change) => {
      const { p, full } = await again({ ...from, on: 'pocket1.floor' }, change, pocket)
      expect(await full.exported()).toEqual({ refused: 'cutIntoMaterial' })
      expect(await p.exported()).toEqual({ refused: 'cutIntoMaterial' })
    },
    120_000,
  )

  it.each([
    ['V-bit, deeper', { tool: V60, depth: '4.2' }, { depth: '4.9' }],
    [
      'V-bit, a ramp deeper',
      { tool: V60, depth: { start: '3.4', end: '4.2' } },
      { depth: { start: '4', end: '4.9' } },
    ],
    ['V-bit, shallower', { tool: V60, depth: '4.2' }, { depth: '2' }],
    ['V-bit, longer', { tool: V60, depth: '4.2' }, { to: '70' }],
    ['V-bit, longer and deeper', { tool: V60, depth: '4.2' }, { to: '70', depth: '4.9' }],
    [
      'ball, a ramp deeper',
      { tool: BALL, depth: { start: '3', end: '4' } },
      { depth: { start: '4', end: '4.6' } },
    ],
    ['ball, less than a level', { tool: BALL, depth: '3' }, { depth: '3.2' }],
    ['ball, much deeper', { tool: BALL, depth: '3' }, { depth: '7' }],
    ['ball, deeper', { tool: BALL, depth: '3' }, { depth: '3.6' }],
    ['flat, deeper', { tool: FLAT, depth: '3' }, { depth: '3.6' }],
    ['a wider V-bit', { tool: V30, depth: '4.2' }, { depth: '4.9', tool: V60 }],
    ['a wider tool', { tool: BALL, depth: '3' }, { tool: FLAT, depth: '3.4' }],
  ] as [string, Cut, Partial<Cut>][])(
    'a correct recut is exported without a word: %s',
    async (_, from, change) => {
      const { p, full } = await again(from, change)
      expect(await full.exported()).toEqual({ warned: [] })
      expect(await p.exported()).toEqual({ warned: [] })
    },
    120_000,
  )

  it('deeper than the new V-bit is high is refused, as in a new plan', async () => {
    const V90 = cutter('V-bit 90', 'chamferMill', '6', { angle: deg('90'), fluteLength: len('6') })
    const { p, full } = await again({ tool: V60, depth: '1.5' }, { depth: '4', tool: V90 })
    expect(await full.exported()).toEqual({ refused: 'cutIntoMaterial' })
    expect(await p.exported()).toEqual({ refused: 'cutIntoMaterial' })
  }, 120_000)

  it('warns and goes on when the mark does not say which tool cut the groove', async () => {
    const { p } = await again({ tool: BALL, depth: '3' }, { depth: '3.6' })
    expect(await p.exported(withoutCutters(p.s.d.doc))).toEqual({ warned: ['recutUnsure'] })
  }, 120_000)

  it('Plan checks again when only the run mark changes', async () => {
    const { p } = await again({ tool: BALL, depth: '3' }, { depth: '3.6' })
    await p.exported()
    const unsure = (doc: ProjectDoc) => {
      const plan = expectOk(loadPlan(doc, p.planId, 'test'))
      const inputs = expectOk(planOperationInputs(doc, p.planId, undefined, region2d))
      const check = currentSetupMaterial(
        plan,
        inputs,
        p.services.toolpaths,
        plan.setups[0]!,
        undefined,
        region2d,
      )
      return expectOk(check!).hits.some((h) => h.unsure === true)
    }
    expect(unsure(p.s.d.doc)).toBe(false)
    expect(unsure(withoutCutters(p.s.d.doc))).toBe(true)
    expect(unsure(p.s.d.doc)).toBe(false)
  }, 120_000)

  it('a mark names no tool of a plan changed since its run, or that no run cut (DF1319)', async () => {
    const p = await planned({ tool: V30, depth: '3' })
    const cutters = () => p.s.d.doc.parts[p.s.partId]!.alreadyCutMarks!['line1']!.cutters
    await p.mark()
    expect(cutters()).toBeUndefined()
    const again = async () => {
      await p.s.run('design.part.update', { partId: p.s.partId, alreadyCut: [] })
      await p.mark()
    }
    p.run()
    await again()
    expect(cutters()).toMatchObject({ line1: { angle: 30 } })
    await p.take(V60, false)
    await again()
    expect(cutters()).toBeUndefined()
  }, 120_000)

  it('a Line its run cut with a narrower tool is cut in full again', async () => {
    const same = await again({ tool: V60, depth: '4.2' }, { depth: '4.9' })
    const other = await again({ tool: V30, depth: '4.2' }, { depth: '4.9', tool: V60 })
    const mark = other.p.s.d.doc.parts[other.p.s.partId]!.alreadyCutMarks!['line1']!
    expect(mark.cutters).toEqual({
      line1: { kind: 'vBit', diameter: 6, angle: 30, tipDiameter: 0 },
    })
    expect(Math.max(...(await same.p.levels()))).toBeLessThanOrEqual(-4.2)
    expect(await other.p.levels()).toEqual(await other.full.levels())
  }, 120_000)

  it('one held by tabs is cut and checked as a profile', async () => {
    const p = await planned(
      { tool: { ...FLAT, fluteLength: len('14') }, depth: '3' },
      async (s) => {
        await s.run('design.shape.add', {
          partId: s.partId,
          name: 'Loop',
          items: [{ kind: 'rectangle', center: ['0', '0'], length: '30', width: '24' }],
        })
      },
    )
    const loop = p.s.d.doc.parts[p.s.partId]!.shapes![0]!.id
    const hold = (thickness: string) =>
      p.s.run('design.line.update', {
        partId: p.s.partId,
        operationId: 'line1',
        paths: [{ shapeId: loop, center: ['40', '25'] }],
        depth: 'through',
        tabs: { count: '4', width: '4', thickness },
      })
    await hold('4')
    await p.s.run('project.apply', {})
    expect(await p.exported()).toEqual({ warned: [] })
    await p.mark()
    await hold('2')
    await p.s.run('project.apply', {})
    expect(await p.exported()).toEqual({ warned: [] })
  }, 120_000)
})

const TIP = cutter('V-bit tip', 'chamferMill', '6', {
  angle: deg('60'),
  tipDiameter: len('0.5'),
  fluteLength: len('4.8'),
})
const CONES = {
  'V-bit 60': chamferMill(6, 60, 0),
  'V-bit tip': chamferMill(6, 60, 0.5),
  'V-bit 30': chamferMill(6, 30, 0),
  'Ball 4': ballEndMill(4),
}

describe("cut again by the run's own tool, whatever the design says (DF1318)", () => {
  it.each([
    ['a library V-bit', V60, 'library', { depth: '2' }, { depth: '3' }],
    ['a library V-bit with a tip', TIP, 'library', { depth: '2' }, { depth: '3' }],
    ['a library ball', BALL, 'library', { depth: '3' }, { depth: '3.6' }],
    ['a library flat', FLAT, 'library', { depth: '3' }, { depth: '3.6' }],
    [
      'a library ball, a ramp',
      BALL,
      'library',
      { depth: { start: '3', end: '4' } },
      { depth: { start: '4', end: '4.6' } },
    ],
    ['the default V-bit, but a ball in the plan', BALL, false, { depth: '3' }, { depth: '3.6' }],
  ] as [string, object, 'library' | false, Pick<Cut, 'depth'>, Pick<Cut, 'depth'>][])(
    '%s: only the difference, and the stock ends as a new plan leaves it',
    async (_, tool, by, was, now) => {
      const p = await planned({ tool, ...was }, undefined, by)
      const before = await p.program()
      p.run()
      await p.mark()
      await p.edit(now)
      const full = await planned({ tool, ...now }, undefined, by)
      expect(await p.exported()).toEqual({ warned: [] })
      const old = typeof was.depth === 'string' ? was.depth : was.depth.start
      expect(Math.max(...(await p.levels()))).toBeLessThanOrEqual(-Number(old) + 1e-9)
      expect(Math.max(...(await full.levels()))).toBeGreaterThan(-Number(old))
      const cuts = (text: string) => programCuts(text, CONES)
      const [recut, whole] = [cuts(await p.program()), cuts(await full.program())]
      const size = { length: 80, width: 50 }
      const o = stockOracle(cuts(before), recut, whole, { size, cell: 0.1 })
      expect(o.gouge).toBe(0)
      expect(o.left).toBeLessThan(0.1)
      expect(o.rapidsInMaterial).toBe(0)
    },
    120_000,
  )

  it.each([
    ['another library tool than the run', V30, V60],
    ['a wider library tool', BALL, FLAT],
  ])(
    'in full: %s',
    async (_, was, now) => {
      const from = { tool: was, depth: '2' }
      const { p, full } = await again(from, { depth: '2.6', tool: now }, undefined, 'library')
      expect(await p.levels()).toEqual(await full.levels())
    },
    120_000,
  )

  it('in full when the mark does not say which tool cut it, also after a toolpath that knew', async () => {
    const from = { tool: BALL, depth: '3' }
    const { p, full } = await again(from, { depth: '3.6' }, undefined, 'library')
    const known = await p.levels()
    const whole = await full.levels()
    expect(known).not.toEqual(whole)
    expect(await p.levels(withoutCutters(p.s.d.doc))).toEqual(whole)
    expect(await p.levels()).toEqual(known)
  }, 120_000)
})
