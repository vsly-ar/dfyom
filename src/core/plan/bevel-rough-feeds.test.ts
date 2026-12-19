// @module-tag heavy
// DF959: the feeds of a chamfer's roughing pass (docs/modes/edge-chamfers.md#the-roughings-feeds-df959):
// its stepdown and stepover are entered on the `rough` pass, by the window and by an agent, and cut
// the terraces (a slotted countersink, an edge chamfer); without entered ones the row says the
// values the terraces take, and the load is of that depth; the cutting pass keeps its own; a value
// is checked against the roughing's tool, for a pocket too.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { agentSource, uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, num } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { FeedField } from './plan.dto'
import { addRoughPass, expectUndoRedo, flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

interface Row {
  id: string
  feeds: Record<FeedField, { value: number; source: string } | null>
  spindleLoad: number | null
}

async function setup() {
  const s = await planSetup({
    part: false,
    services: {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'V 12',
      type: 'chamferMill',
      diameter: len('12'),
      angle: deg('90'),
      fluteLength: len('10'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide',
      presets: [],
    }),
  })
  // with its spindle's power, so the values have a load
  const { id } = (await s.run('library.machine.add', {
    values: {
      name: 'Router 800 W',
      controller: 'grbl',
      travel: { x: '800', y: '800', z: '100' },
      maxFeedRate: { x: '5000', y: '5000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })) as { id: string }
  return { ...s, machineId: id }
}

/** A plan with a roughed chamfer: a slotted M6 countersink, or the edge of a pocket. */
async function bevel(of: 'countersink slot' | 'edge chamfer') {
  const s = await setup()
  if (of === 'countersink slot')
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['50', '30'],
      fastener: 'M6',
      type: 'countersink',
      slotLength: '10',
    })
  else {
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '30' },
      depth: '6',
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '3' })
  }
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const design = s.plan(planId).design.part.operations.find((o) => o.kind === 'chamfer')!.id
  const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes(design))!.id
  const pass = await addRoughPass(s, planId, [op])
  return { s, planId, op, pass, ...views(s, planId) }
}

function views(s: Awaited<ReturnType<typeof setup>>, planId: string) {
  return {
    row: (id: string) =>
      (s.query('plan.operation.list', { planId }) as { operations: Row[] }).operations.find(
        (o) => o.id === id,
      )!,
    /** The depths the roughing cuts at (mm below the top, from the deepest up). */
    levels: async (id: string) => {
      const { jobId } = expectOk(
        await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()),
      ).value as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
      const t = (
        s.query('plan.toolpath.get', { planId, planOperationId: id }) as { toolpath: Toolpath }
      ).toolpath
      const cut = t.passes.flatMap((p) =>
        p.moves.flatMap((m) =>
          (m.kind === 'line' || m.kind === 'arc') && m.role === 'cut'
            ? [Math.round(m.to[2] * 1e4) / 1e4]
            : [],
        ),
      )
      return [...new Set(cut)].filter((z) => z < -0.01).sort((a, b) => a - b)
    },
  }
}

const largestStep = (levels: readonly number[]) =>
  Math.max(...levels.map((z, i) => (levels[i + 1] ?? 0) - z))

describe('a chamfer’s roughing feeds (DF959)', () => {
  it.each(['countersink slot', 'edge chamfer'] as const)(
    'an entered stepdown changes the terraces: %s',
    async (of) => {
      const t = await bevel(of)
      const rough = `${t.op}_rough`
      const tool = t.s
        .plan(t.planId)
        .snapshots.find(
          (x) => x.id === t.s.plan(t.planId).setups[0]!.passes.find((p) => p.id === t.pass)!.tool,
        )!.values as { diameter: { source: string } }
      const D = parseFloat(tool.diameter.source)
      // the values the terraces take without entered ones, as the toolpath has them
      const first = t.row(rough)
      expect(first.feeds.stepdown).toMatchObject({ source: 'strategy' })
      expect(first.feeds.stepdown!.value).toBeCloseTo(0.1 * D, 6)
      expect(first.feeds.stepover!.value).toBeCloseTo(0.4 * D, 6)
      const cutting = t.row(t.op)
      const before = await t.levels(rough)
      expect(largestStep(before)).toBeLessThanOrEqual(first.feeds.stepdown!.value + 1e-4)

      // one command, one undo step
      await expectUndoRedo(t.s, 'plan.operation.update', {
        planId: t.planId,
        planOperationId: t.op,
        passes: [{ id: t.pass, feeds: { overrides: { stepdown: '0.25 mm' } } }],
      })
      const entered = t.row(rough)
      expect(entered.feeds.stepdown).toMatchObject({ value: 0.25, source: 'override' })
      const after = await t.levels(rough)
      expect(after.length).toBeGreaterThan(before.length)
      expect(largestStep(after)).toBeLessThanOrEqual(0.25 + 1e-4)
      // the load is of the stepdown used
      expect(entered.spindleLoad!).toBeLessThan(first.spindleLoad!)
      // the cutting pass has none, and keeps its values
      expect(t.row(t.op).feeds).toEqual(cutting.feeds)
      expect(cutting.feeds.stepdown).toBeNull()

      // an agent sends the same edit; null resets it
      const agent = agentSource()
      expectOk(t.s.d.query('plan.get', { planId: t.planId }, agent))
      const r = await t.s.d.dispatch(
        'plan.operation.update',
        {
          planId: t.planId,
          planOperationId: t.op,
          passes: [{ type: 'rough', feeds: { overrides: { stepdown: null } } }],
        },
        agent,
      )
      expectOk(r)
      expect(t.row(rough).feeds).toEqual(first.feeds)
      expect(await t.levels(rough)).toEqual(before)
    },
  )

  it('a level keeps the terraces; the chamfer’s cutting pass takes no stepdown', async () => {
    const t = await bevel('edge chamfer')
    const rough = `${t.op}_rough`
    const { stepdown, stepover } = t.row(rough).feeds
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: t.op,
      passes: [{ id: t.pass, feeds: { level: 'conservative' } }],
    })
    expect(t.row(rough).feeds).toMatchObject({ stepdown, stepover })
    const e = await t.s.failWith(
      'plan.operation.update',
      {
        planId: t.planId,
        planOperationId: t.op,
        passes: [{ type: 'chamfer', feeds: { overrides: { stepdown: '0.3' } } }],
      },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({
      rule: 'notForKind',
      message: expect.stringContaining('rough pass'),
    })
  })

  it('a roughing shared by two pockets: an entry on either changes both', async () => {
    const s = await setup()
    for (const x of ['30', '70'])
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center: [x, '30'], length: '30', width: '30' },
        depth: '6',
      })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = opsOf(s.plan(planId)).map((o) => o.id)
    expect(ops).toHaveLength(2)
    const pass = await addRoughPass(s, planId, ops)
    const { row } = views(s, planId)
    const cutting = ops.map((id) => row(id).feeds)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: ops[1]!,
      passes: [{ id: pass, feeds: { overrides: { stepdown: '0.7' } } }],
    })
    for (const id of ops)
      expect(row(`${id}_rough`).feeds.stepdown).toMatchObject({ value: 0.7, source: 'override' })
    expect(ops.map((id) => row(id).feeds)).toEqual(cutting)
  })

  it('a clone group in a tiled setup: one roughing (tile 1’s) takes the entry, no cutting pass does', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '20'], length: '80', width: '20' },
      depth: '4',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'v' }],
    })
    await s.run('project.apply', {})
    const { id: short } = (await s.run('library.machine.add', {
      values: {
        name: 'Short',
        controller: 'grbl',
        travel: { x: '80', y: '200', z: '80' },
        maxFeedRate: { x: '5000', y: '5000', z: '1000' },
        spindle: { control: 'gcode', maxSpeed: '24000', power: '800' },
        programUnits: 'mm',
        toolChanger: 'none',
      },
    })) as { id: string }
    const planId = await s.create({ machineLibraryItemId: short })
    const own = opsOf(s.plan(planId))
    expect(own.map((o) => o.designOperationIds)).toEqual([['pocket1', 'clones1_2_pocket1']])
    const op = own[0]!.id
    const pass = await addRoughPass(s, planId, [op])
    await s.run('plan.setup.update', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      tiling: { overlap: '15' },
    })
    await s.run('project.apply', {})
    const copies = s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .filter((o) => o.tileOf === op)
    expect(copies.length).toBeGreaterThan(0)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op,
      passes: [{ id: pass, feeds: { overrides: { stepdown: '0.7' } } }],
    })
    const { row } = views(s, planId)
    expect(row(`${op}_rough`).feeds.stepdown).toMatchObject({ value: 0.7, source: 'override' })
    for (const id of [op, ...copies.map((o) => o.id)])
      expect(row(id).feeds.stepdown!.source, id).not.toBe('override')
  })

  it('a pocket’s roughing values are checked against its own tool, not the pocket’s', async () => {
    const s = await setup()
    const add = async (diameter: string, fluteLength: string) =>
      (
        (await s.run('library.tool.add', {
          values: libraryInput({
            ...flat6(),
            name: `Flat ${diameter}`,
            diameter: len(diameter),
            fluteLength: len(fluteLength),
          }),
        })) as { id: string }
      ).id
    const small = await add('3', '8')
    const large = await add('10', '20')
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '40',
        width: '30',
        cornerRadius: '2',
      },
      depth: '6',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const op = opsOf(s.plan(planId))[0]!.id
    await s.run('plan.tool.assign', { planId, planOperationId: op, toolLibraryItemId: small })
    const pass = await addRoughPass(s, planId, [op])
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op,
      passes: [{ id: pass, tool: large }],
    })
    const set = (overrides: object) => ({
      planId,
      planOperationId: op,
      passes: [{ id: pass, feeds: { overrides } }],
    })
    // more than 0.9 × the pocket's Ø 3 and its 8 mm flutes, within the roughing's
    await s.run('plan.operation.update', set({ stepover: '6', stepdown: '9' }))
    const { row } = views(s, planId)
    expect(row(`${op}_rough`).feeds).toMatchObject({
      stepover: { value: 6, source: 'override' },
      stepdown: { value: 9, source: 'override' },
    })
    expect(row(op).feeds.stepdown!.value).not.toBe(9)
    const over = await s.failWith(
      'plan.operation.update',
      set({ stepover: '9.5' }),
      'model.invariant',
    )
    expect(over.issues[0]).toMatchObject({ rule: 'stepoverMax', params: { max: 9 } })
  })
})
