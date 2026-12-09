// @module-tag heavy
// DF124 T2 (TG #409): a tapered ball end mill cuts Lines. Added to the library beside a ball end
// mill, it is the engraved pattern's auto tool (no V-bit: tapered balls rank next, Q152), a V-bit
// still ranks first; the width read-out is the ball-and-cone groove; the plan takes it with F11
// feeds and a suggested stepdown, plunges on request, and the export cuts to the deepest level and
// streams on the virtual machine. Doc: docs/modes/tapered-ball-nose.md#implementation-t2
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, feed, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import { taperedGrooveWidth } from '../library/tool'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

const TAPER = {
  name: 'R0.25 3.6°',
  type: 'taperedBallEndMill' as const,
  diameter: len('3.175'),
  tipDiameter: len('0.5'),
  taperAngle: deg('3.6'),
  fluteLength: len('22'),
  overallLength: len('38'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

const BALL = {
  name: 'Ball 1/8',
  type: 'ballEndMill' as const,
  diameter: len('3.175'),
  fluteLength: len('12'),
  overallLength: len('38'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

const BOARD = {
  name: 'Board',
  shape: 'block',
  length: '150',
  width: '100',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' },
}

interface OpView {
  id: string
  feeds: Record<string, { value: number; source: string } | null>
}

describe('DF124 T2: an engraved pattern with a tapered ball end mill', () => {
  it('auto choice, groove width, F11 feeds, plunge entry, export to the deepest level', async () => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc, stock: BOARD })
    const add = async (values: object) =>
      ((await s.run('library.tool.add', { values: libraryInput(values) })) as { id: string }).id
    const ball = await add(BALL)
    const taper = await add(TAPER)
    await s.run('design.engraving.add', { partId: s.partId, depth: { min: '0.2', max: '1' } })
    await s.run('project.apply', {})
    // tapered balls rank before ball and flat end mills (Q152)
    const candidates = () =>
      (
        expectOk(
          s.d.query(
            'design.tool.candidates',
            { partId: s.partId, operationId: 'engraving1_line' },
            ui,
          ),
        ).value as { fitting: { toolLibraryItemId: string }[] }
      ).fitting.map((c) => c.toolLibraryItemId)
    expect(candidates()[0]).toBe(taper)
    expect(candidates()).toContain(ball)
    // the groove at 1 mm: 0.5 / cos 3.6° + 2 · 0.75 · tan 3.6° = 0.60 mm
    const dry = (await s.run('design.engraving.update', {
      partId: s.partId,
      featureId: 'engraving1',
      depth: { min: '0.2', max: '1' },
      dryRun: true,
    })) as { maxWidth?: number; warnings: { code: string }[] }
    expect(dry.maxWidth).toBe(Math.round(taperedGrooveWidth(0.5, 3.6, 3.175, 1) * 100) / 100)
    expect(dry.maxWidth).toBe(0.6)
    expect(dry.warnings.map((w) => w.code)).not.toContain('dfm.lineTooDeep')

    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('engraving1_line'))!
    const snapshot = s.plan(planId).snapshots.find((x) => x.id === op.tool)
    expect(JSON.stringify(snapshot)).toContain(taper)
    // a tapered ball may plunge into a Line (its tip is backed by the cone)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ params: { entry: 'plunge' } }],
    })
    const errors = (
      s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    ).warnings.filter((w) => w.severity === 'error')
    expect(errors).toEqual([])
    // F11 at 1 mm: De 0.6 mm, the 1/8" chip load × De / 3.175; the stepdown solved against De(ap)
    const view = (
      s.query('plan.operation.list', { planId }) as { operations: OpView[] }
    ).operations.find((o) => o.id === op.id)!
    const feed = view.feeds['feedRate']!
    expect(feed.source).toBe('calculator')
    expect(feed.value).toBeGreaterThan(0)
    expect(feed.value).toBeLessThan(1000)
    const stepdown = view.feeds['stepdown']!
    expect(stepdown.source).toBe('calculator')
    expect(stepdown.value).toBeLessThan(0.6)

    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const generated = expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { status: string }[]
    }
    expect(generated.operations.every((o) => o.status === 'generated')).toBe(true)
    const e = expectOk(await exportPlan(s.d.doc, planId, svc))
    const zs = e.lines.flatMap((l) =>
      [...l.matchAll(/Z(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])),
    )
    expect(Math.min(...zs.filter((z) => z < 0))).toBeCloseTo(-1, 3)
    expect(e.lines.some((l) => /tapered ball R0\.25 3\.6 deg/.test(l))).toBe(true)
    const machine = loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)

    // a V-bit in the library still ranks first (Q152)
    const vbit = await add({
      ...TAPER,
      name: 'V-bit 60° 1/8',
      type: 'chamferMill',
      tipDiameter: undefined,
      taperAngle: undefined,
      angle: deg('60'),
      fluteLength: len('6'),
    })
    expect(candidates().slice(0, 2)).toEqual([vbit, taper])
  })

  // DF189 (IM10 F3): the box's finger notch, a Line 3 mm deep cut by a 60° tapered ball (30° per
  // side, R1), with a 90° V-bit in the library too; a hobby router at 12,000 rpm and Z 600 mm/min
  it('a 60° notch takes the 60° tapered ball over a 90° V-bit, and its feeds do not rub', async () => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc, stock: { ...BOARD, thickness: '25' } })
    const add = async (kind: string, values: object) =>
      ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
    const v90 = await add('tool', {
      ...TAPER,
      name: 'V-bit 90°',
      type: 'chamferMill',
      diameter: len('6'),
      tipDiameter: undefined,
      taperAngle: undefined,
      angle: deg('90'),
      fluteLength: len('8'),
    })
    const ball60 = await add('tool', {
      ...TAPER,
      name: 'Tapered ball R1 30°',
      diameter: len('6'),
      tipDiameter: len('2'),
      taperAngle: deg('30'),
      fluteLength: len('20'),
      overallLength: len('50'),
    })
    const { kind: _k, ...m } = libraryInput({
      ...machineValues(),
      name: '3020',
      maxFeedRate: { x: feed('2000'), y: feed('2000'), z: feed('600') },
      spindle: { control: 'manual', maxSpeed: rpm('12000') },
    }) as { kind?: string }
    const machine = await add('machine', m)
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ segment: { start: ['60', '5'], end: ['85', '5'] } }],
      depth: '3',
    })
    await s.run('project.apply', {})
    const fitting = (
      expectOk(s.d.query('design.tool.candidates', { partId: s.partId, operationId: 'line1' }, ui))
        .value as { fitting: { toolLibraryItemId: string }[] }
    ).fitting.map((c) => c.toolLibraryItemId)
    expect(fitting.slice(0, 2)).toEqual([ball60, v90])

    const planId = await s.create({ machineLibraryItemId: machine })
    const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('line1'))!
    expect(JSON.stringify(s.plan(planId).snapshots.find((x) => x.id === op.tool))).toContain(ball60)
    const onOp = (
      s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    ).warnings.filter((w) => w.planOperationId === op.id)
    expect(onOp.map((w) => w.code)).not.toContain('feeds.rubbing')
    expect(onOp.filter((w) => w.severity === 'error')).toEqual([])
    const view = (
      s.query('plan.operation.list', { planId }) as { operations: OpView[] }
    ).operations.find((o) => o.id === op.id)!
    expect(view.feeds['feedRate']!.source).toBe('calculator')
  })

  // DF189: a recommended preset is stored for one depth (a tapered ball's 1 mm, a V-bit's full
  // cone); in a plan it follows the calculator at the Line's own depth, where the check judges it
  const presetOnLine = async (tool: object, depth: string) => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc, stock: { ...BOARD, thickness: '25' } })
    const add = async (kind: string, values: object) =>
      ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
    await add('tool', {
      ...TAPER,
      ...tool,
      presets: [
        {
          name: 'Hardwood',
          materialClass: 'hardwood',
          recommended: true,
          spindleSpeed: rpm('1'),
          feedRate: feed('1'),
          plungeRate: feed('1'),
        },
      ],
    })
    const { kind: _k, ...m } = libraryInput({
      ...machineValues(),
      name: '3020',
      maxFeedRate: { x: feed('2000'), y: feed('2000'), z: feed('600') },
      spindle: { control: 'manual', maxSpeed: rpm('12000') },
    }) as { kind?: string }
    const machine = await add('machine', m)
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ segment: { start: ['60', '5'], end: ['85', '5'] } }],
      depth,
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: machine })
    const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('line1'))!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ feeds: { presetName: 'Hardwood', auto: false } }],
    })
    const view = (
      s.query('plan.operation.list', { planId }) as { operations: OpView[] }
    ).operations.find((o) => o.id === op.id)!
    const codes = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
      .filter((w) => w.planOperationId === op.id)
      .map((w) => w.code)
    return { view, codes }
  }

  it('a recommended tapered ball preset (made at 1 mm) on a 3 mm Line does not rub (DF189)', async () => {
    const { view, codes } = await presetOnLine(
      {
        name: 'Tapered ball R1 30°',
        diameter: len('6'),
        tipDiameter: len('2'),
        taperAngle: deg('30'),
        fluteLength: len('20'),
        overallLength: len('50'),
      },
      '3',
    )
    expect(view.feeds['feedRate']!.source).toBe('preset')
    expect(codes).not.toContain('feeds.rubbing')
    expect(codes).not.toContain('feeds.chipLoadHigh')
  })

  it('a recommended V-bit preset (made at the full cone) on a 0.5 mm Line is not too thick (DF189)', async () => {
    const { view, codes } = await presetOnLine(
      {
        name: 'V-bit 60°',
        type: 'chamferMill',
        diameter: len('6.35'),
        tipDiameter: undefined,
        taperAngle: undefined,
        angle: deg('60'),
        fluteLength: len('8'),
      },
      '0.5',
    )
    expect(view.feeds['feedRate']!.source).toBe('preset')
    expect(codes).not.toContain('feeds.chipLoadHigh')
    expect(codes).not.toContain('feeds.rubbing')
  })
})
