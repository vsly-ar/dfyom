// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw7 (passes as the unit of machining):
// the setup's pass order is the machining order (`orderedPasses`, `plan.setup.update { passOrder }`
// with passes apart), the program is cut in sections (`machiningSections`, `sectionToolpath`), and
// the export names each line's pass (`linePasses`); a setup in the default order exports as before.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { exportPlan } from '../../post/plan-export'
import { streamProgram } from '../../run/grbl/sender.fixture'
import { createToolpathCache } from '../../toolpath/cache'
import type { Move, Pass, Toolpath } from '../../toolpath/model'
import { loadPlan } from '../plan'
import type { PassDTO, PlanOperationDTO, SetupDTO } from '../plan.dto'
import { planSetup } from '../plan.fixture'
import { orderedPasses } from './persisted'
import {
  machiningSections,
  passSeconds,
  sectionOperations,
  sectionToolpath,
  wholeOperations,
} from './sections'
import { setupToolChanges, toolRuns } from '../tool-runs'

const region2d = nodeRegion2d()

const op = (id: string, tool = 't1'): PlanOperationDTO =>
  ({ id, designOperationIds: [id], tool }) as unknown as PlanOperationDTO
const pass = (id: string, type: PassDTO['type'], ...targets: string[]): PassDTO => ({
  id,
  type,
  targets: targets.map((t) => ({ op: t })),
  enabled: true,
  params: {},
})
const setupOf = (operations: PlanOperationDTO[], passes: PassDTO[]): SetupDTO =>
  ({ id: 's1', name: 'S1', operations, passes }) as unknown as SetupDTO

const ids = (ps: readonly { id: string }[]) => ps.map((p) => p.id)

describe('orderedPasses (PW7: the pass order is the machining order)', () => {
  const a = [pass('a.clear', 'clear', 'a'), pass('a.walls', 'walls', 'a')]
  const b = [pass('b.clear', 'clear', 'b'), pass('b.walls', 'walls', 'b')]

  it('keeps passes apart, and each operation’s passes in their own order', () => {
    const apart = [a[0]!, b[0]!, a[1]!, b[1]!]
    expect(ids(orderedPasses(setupOf([op('a'), op('b')], apart)))).toEqual(ids(apart))
  })

  it('a new operation’s passes go to its place; the passes apart stay apart', () => {
    const n = [pass('n.clear', 'clear', 'n'), pass('n.walls', 'walls', 'n')]
    const s = setupOf([op('n'), op('a'), op('b')], [a[0]!, b[0]!, a[1]!, b[1]!, ...n])
    expect(ids(orderedPasses(s))).toEqual([
      'n.clear',
      'n.walls',
      'a.clear',
      'b.clear',
      'a.walls',
      'b.walls',
    ])
  })

  it('an operation moved past one of its own passes regroups the passes by operation', () => {
    const s = setupOf([op('b'), op('a')], [a[0]!, b[0]!, a[1]!, b[1]!])
    expect(ids(orderedPasses(s))).toEqual(['b.clear', 'b.walls', 'a.clear', 'a.walls'])
  })
})

describe('machiningSections', () => {
  it('one whole section per operation in the default order', () => {
    const s = setupOf(
      [op('a'), op('b')],
      [pass('a.clear', 'clear', 'a'), pass('a.walls', 'walls', 'a'), pass('b.drill', 'drill', 'b')],
    )
    const sections = machiningSections(s)
    expect(sections.map((x) => [x.planOperationId, x.whole, ids(x.passes)])).toEqual([
      ['a', true, ['a.clear', 'a.walls']],
      ['b', true, ['b.drill']],
    ])
    expect(wholeOperations(s, sections)).toBe(true)
  })

  it('passes apart cut their operation in sections; tool runs follow the sections', () => {
    const s = setupOf(
      [op('a', 't1'), op('b', 't2')],
      [pass('a.clear', 'clear', 'a'), pass('b.drill', 'drill', 'b'), pass('a.walls', 'walls', 'a')],
    )
    const sections = machiningSections(s)
    expect(sections.map((x) => [x.planOperationId, x.whole, ids(x.passes)])).toEqual([
      ['a', false, ['a.clear']],
      ['b', true, ['b.drill']],
      ['a', false, ['a.walls']],
    ])
    expect(wholeOperations(s, sections)).toBe(false)
    expect(toolRuns(sectionOperations(s)).map((r) => r.tool)).toEqual(['t1', 't2', 't1'])
    expect(toolRuns(s.operations).map((r) => r.tool)).toEqual(['t1', 't2'])
  })

  it('a resume at a pass starts a section there; operations without passes stay whole', () => {
    const s = setupOf(
      [op('a'), op('copy'), op('b')],
      [pass('a.clear', 'clear', 'a'), pass('a.walls', 'walls', 'a'), pass('b.drill', 'drill', 'b')],
    )
    expect(
      machiningSections(s, 'a.walls').map((x) => [x.planOperationId, x.whole, ids(x.passes)]),
    ).toEqual([
      ['a', false, ['a.clear']],
      ['a', false, ['a.walls']],
      ['copy', true, []],
      ['b', true, ['b.drill']],
    ])
  })

  it('a shared pass cuts its targets one after the other at its place (PW8)', () => {
    const s = setupOf(
      [op('a'), op('b')],
      [
        pass('a.clear', 'clear', 'a', 'b'),
        pass('a.walls', 'walls', 'a'),
        pass('b.walls', 'walls', 'b'),
      ],
    )
    expect(machiningSections(s).map((x) => [x.planOperationId, x.whole, ids(x.passes)])).toEqual([
      ['a', false, ['a.clear']],
      ['b', false, ['a.clear']],
      ['a', false, ['a.walls']],
      ['b', false, ['b.walls']],
    ])
  })

  it('a shared single pass of adjacent operations keeps each operation whole', () => {
    const s = setupOf(
      [op('a'), op('b'), op('c')],
      [pass('a.drill', 'drill', 'a', 'b'), pass('c.drill', 'drill', 'c')],
    )
    const sections = machiningSections(s)
    expect(sections.map((x) => [x.planOperationId, x.whole, ids(x.passes)])).toEqual([
      ['a', true, ['a.drill']],
      ['b', true, ['a.drill']],
      ['c', true, ['c.drill']],
    ])
    expect(wholeOperations(s, sections)).toBe(true)
  })
})

describe('sectionToolpath', () => {
  const rapid = (
    to: [number, number, number],
    role: 'traverse' | 'approach' | 'retract',
  ): Move => ({
    kind: 'rapid',
    to,
    role,
  })
  const line = (to: [number, number, number]): Move => ({
    kind: 'line',
    to,
    feed: 600,
    role: 'cut',
  })
  const tp: Toolpath = {
    planOperationId: 'a',
    tool: 't1',
    spindleSpeed: 18000,
    stats: {
      cutLength: 0,
      rapidLength: 0,
      estimatedSeconds: 0,
      byClass: {
        cutting: { length: 0, seconds: 0 },
        entry: { length: 0, seconds: 0 },
        nonCutting: { length: 0, seconds: 0 },
      },
    },
    passes: [
      {
        kind: 'rough',
        passId: 'clear',
        moves: [
          rapid([0, 0, 20], 'traverse'),
          rapid([0, 0, 2], 'approach'),
          line([0, 0, -3]),
          line([10, 0, -3]),
          rapid([10, 0, 2], 'retract'),
        ],
      },
      {
        kind: 'rough',
        moves: [rapid([12, 0, 2], 'traverse'), line([12, 0, -3]), rapid([12, 0, 2], 'retract')],
      },
      {
        kind: 'finish',
        passId: 'walls',
        moves: [
          rapid([5, 5, 2], 'traverse'),
          line([5, 5, -3]),
          line([6, 5, -3]),
          rapid([6, 5, 20], 'retract'),
        ],
      },
    ] satisfies Pass[],
  }

  it('a whole section is the toolpath itself', () => {
    expect(sectionToolpath(tp, { whole: true, passes: [] })).toBe(tp)
  })

  it('cuts the section’s passes, left and entered straight up and down at clearance', () => {
    const rough = sectionToolpath(tp, { whole: false, passes: [{ id: 'a.clear', type: 'clear' }] })
    // the untagged pass follows the rough pass before it
    expect(rough.passes).toHaveLength(2)
    expect(rough.passes[1]!.moves.at(-1)).toEqual(rapid([12, 0, 20], 'retract'))
    expect(rough.stats.cutLength).toBeCloseTo(5 + 10 + 5)
    const walls = sectionToolpath(tp, { whole: false, passes: [{ id: 'a.walls', type: 'walls' }] })
    expect(walls.passes).toHaveLength(1)
    expect(walls.passes[0]!.moves.slice(0, 2)).toEqual([
      rapid([5, 5, 20], 'traverse'),
      rapid([5, 5, 2], 'approach'),
    ])
    // the toolpath's last move already ends at clearance
    expect(walls.passes[0]!.moves.at(-1)).toEqual(rapid([6, 5, 20], 'retract'))
  })

  it('splits the toolpath’s time by each pass type’s feed time (Run before a run)', () => {
    const timed = { ...tp, stats: { ...tp.stats, estimatedSeconds: 60 } }
    const s = passSeconds(timed)
    // rough: 5 + 10 + 5 mm (the untagged pass follows it), walls: 5 + 1 mm, at the same feed
    expect(s.get('clear')).toBeCloseTo((60 * 20) / 26)
    expect(s.get('walls')).toBeCloseTo((60 * 6) / 26)
    expect(passSeconds({ ...timed, passes: [] }).size).toBe(0)
  })
})

describe('a pass order with passes apart, exported (PW7)', () => {
  async function plan() {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc })
    const partId = s.partId
    await s.run('design.facing.add', { partId, depth: '0.5' })
    const pocketAt = (x: string, floor: object = {}) =>
      s.run('design.pocket.add', {
        partId,
        shape: {
          kind: 'rectangle',
          center: [x, '30'],
          length: '24',
          width: '20',
          cornerRadius: '4',
        },
        depth: '5',
        ...floor,
      })
    await pocketAt('25')
    await pocketAt('75', { floorRadius: '2' })
    const tool = (operationId: string, id: string) =>
      s.run('design.operation.tool.set', {
        partId,
        operationId,
        tool: { kind: 'specific', toolLibraryItemId: id },
      })
    await tool('facing1', s.tools.flat6)
    await tool('pocket1', s.tools.flat6)
    await tool('pocket2', s.tools.bull6)
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setup = s.plan(planId).setups[0]!
    const opOf = (d: string) => setup.operations.find((o) => o.designOperationIds[0] === d)!.id
    return { s, svc, planId, setup, pocket: opOf('pocket1'), other: opOf('pocket2') }
  }

  it('refuses walls before the cut and a pass before an operation it starts from', async () => {
    const { s, planId, setup, pocket } = await plan()
    const order = ids(setup.passes)
    const swap = (x: string, y: string) => order.map((id) => (id === x ? y : id === y ? x : id))
    const walls = await s.failWith(
      'plan.setup.update',
      { planId, setupId: setup.id, passOrder: swap(`${pocket}.clear`, `${pocket}.walls`) },
      'plan.pass',
    )
    expect(walls.issues[0]!.rule).toBe('wallsBeforeCut')
    // the refusal names the passes (agents read it); `first` is what must come first
    expect(walls.message).toBe('Pocket 1 · Walls comes after Pocket 1 · Clearing')
    expect(walls.issues[0]!.params).toEqual({ first: 'Pocket 1 · Clearing' })
    // the pocket starts from the facing's floor
    const facing = setup.passes[1]!.id
    expect(facing).toMatch(/\.floor$/)
    const dep = await s.failWith(
      'plan.setup.update',
      { planId, setupId: setup.id, passOrder: swap(facing, `${pocket}.clear`) },
      'plan.pass',
    )
    expect(dep.issues[0]!.rule).toBe('dependency')
    expect(dep.message).toMatch(/^Pocket 1 · Clearing comes after every pass of Facing 1$/)
    expect(dep.issues[0]!.params).toEqual({ first: 'Facing 1' })
  })

  it('roughs both pockets before finishing their walls', async () => {
    const { s, svc, planId, setup, pocket, other } = await plan()
    const before = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const first = setup.operations[1]!.id
    const second = first === pocket ? other : pocket
    const order = [
      // the facing's clearing and floor pass (DF988)
      ...ids(setup.passes.slice(0, 2)),
      `${first}.clear`,
      `${second}.clear`,
      `${first}.walls`,
      `${second}.walls`,
    ]
    expect([...order].sort()).toEqual(ids(setup.passes).sort())
    await s.run('plan.setup.update', { planId, setupId: setup.id, passOrder: order })
    expect(ids(s.plan(planId).setups[0]!.passes)).toEqual(order)
    // an unrelated edit keeps the order
    await s.run('plan.setup.update', { planId, setupId: setup.id, name: 'Top' })
    expect(ids(s.plan(planId).setups[0]!.passes)).toEqual(order)
    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    expect(e.lines).toContain('(Pocket 1 - Clearing)')
    expect(e.lines).toContain('(Pocket 2 - Walls)')
    // two tools taken twice each: two tool changes more
    expect(e.stats.toolChanges).toBe(before.stats.toolChanges + 2)
    // every line of a pocket names one of its two passes, rough then walls
    const passOf = (line: number) => e.passes[e.linePasses[line]!]?.id
    const seen = [...new Set([...e.lines.keys()].map(passOf))].filter((id) => id !== undefined)
    expect(seen.slice(1)).toEqual(order.slice(1))
    expect(e.passes.map((p) => p.label)).toContain('Pocket 1 · Walls')
    // the same cutting moves in another order: the virtual machine runs it to the end
    const loaded = loadPlan(s.d.doc, planId, 'test').unwrap()
    const run = await streamProgram(e.lines, loaded.machine.unwrap())
    expect(run.lines).toBe(e.lines.length)
    const cuts = (lines: readonly string[]) => lines.filter((l) => /^G[123] /.test(l)).length
    expect(cuts(e.lines)).toBe(cuts(before.lines))
    // back to the operations' order: the program is the one before
    await s.run('plan.setup.update', { planId, setupId: setup.id, passOrder: 'byOperation' })
    const back = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    expect(back.text).toBe(before.text)
  })

  it('a resume at the walls pass re-enters there; the pass indices stay the full program’s', async () => {
    const { s, svc, planId, pocket } = await plan()
    const full = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const resumeFrom = `${pocket}.walls`
    const walls = full.passes.findIndex((p) => p.id === resumeFrom)
    // the passes before it finished; not known to be (DF691), the walls' approach is refused
    const earlier = { proven: new Set(full.passes.slice(0, walls).map((p) => p.id)) }
    const r = expectOk(await exportPlan(s.d.doc, planId, svc as never, { resumeFrom, earlier }))
    expectErrCode(
      await exportPlan(s.d.doc, planId, svc as never, { resumeFrom }),
      'plan.travel.collision',
    )
    const first = r.linePasses.findIndex((k) => k >= 0)
    expect(r.linePasses[first]).toBe(walls)
    expect(r.passes.map((p) => [p.id, p.label])).toEqual(full.passes.map((p) => [p.id, p.label]))
    // the resumed program cuts no roughing level of the pocket
    const rough = full.passes.findIndex((p) => p.id === `${pocket}.clear`)
    expect([...r.linePasses].includes(rough)).toBe(false)
  })
})

describe('setupToolChanges over sections (PW7)', () => {
  it('counts a tool taken again for passes apart', () => {
    const ops = [op('a', 't1'), op('b', 't2')]
    const together = setupOf(ops, [
      pass('a.clear', 'clear', 'a'),
      pass('a.walls', 'walls', 'a'),
      pass('b.drill', 'drill', 'b'),
    ])
    const apart = setupOf(ops, [
      pass('a.clear', 'clear', 'a'),
      pass('b.drill', 'drill', 'b'),
      pass('a.walls', 'walls', 'a'),
    ])
    expect(setupToolChanges([together], 0)).toBe(2)
    expect(setupToolChanges([apart], 0)).toBe(3)
  })
})
