// Hardening DF984: the default machining order counts a pass with its own tool as the tool run it
// is: the user's setup cut 1/4" → V-bit (a slope finish) → 1/4" → 1/8". Orders are read from the
// program's runs (`setupProgram`). Spec: docs/modes/plan-v0.4.md#passes-with-their-own-tool-df984
import { describe, expect, it } from 'vitest'
import type { PlanWarning } from './checks'
import { partFromDTO } from '../design/operation'
import { len, libraryInput } from '../library/library.fixture'
import { defaultPassOrder } from './pass-order'
import { orderedPasses } from './passes/persisted'
import { ball, port, sloped } from './passes/slope.fixture'
import type { PlanDTO } from './plan.dto'
import { flat6, planSetup, type PlanSetup } from './plan.fixture'
import { setupProgram } from './program-tools'

type Sloped = Awaited<ReturnType<typeof sloped>>
const toolName = (p: PlanDTO, id: string | undefined) =>
  (p.snapshots.find((s) => s.id === id)?.values as { name: string } | undefined)?.name
/** The program's runs: "tool: operation types…". */
const program = (p: PlanDTO, i = 0) =>
  setupProgram(p, p.setups[i]!.id)!.runs.map((r) => ({
    tool: toolName(p, r.tool),
    steps: r.operations.map((o) => o.designOperationIds[0]),
  }))
const tools = (p: PlanDTO, i = 0) => program(p, i).map((r) => r.tool)
const passIds = (p: PlanDTO) => orderedPasses(p.setups[0]!).map((x) => x.id)
const findings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
const toolOrder = (s: PlanSetup, planId: string) =>
  findings(s, planId).filter((w) => w.code === 'plan.toolOrder')

/** The user's Bottom, small: a sloped pocket, a flat one of the same tool, and a 4 mm slot. */
const bottom = () =>
  sloped(
    [
      { center: ['20', '25'], length: '20', width: '30', depth: '2', angle: '15' },
      { center: ['50', '25'], length: '20', width: '30', depth: '2' },
      { center: ['72', '25'], length: '5', width: '20', depth: '2' },
    ],
    [ball('6')],
    undefined,
    { region2d: port },
  )
type Made = { s: PlanSetup; planId: string }
const made = (x: Sloped): Made => x as unknown as Made

describe('the default order counts passes with their own tool (DF984)', () => {
  it('cuts all of a tool before the slope finish, and no tool comes back', async () => {
    const { s, planId } = made(await bottom())
    const p = s.plan(planId)
    expect(tools(p)).toHaveLength(3)
    expect(new Set(tools(p)).size).toBe(3)
    const main = program(p).find((r) => r.tool === 'Flat 6')!
    expect(main.steps).toEqual(['pocket1', 'pocket2'])
    expect(findings(s, planId).filter((w) => w.code === 'plan.order')).toEqual([])
    expect(toolOrder(s, planId)).toEqual([])
  })

  it('an operation on a decorated floor waits for the decoration', async () => {
    const x = await sloped(
      [{ center: ['25', '25'], length: '30', width: '36', depth: '2' }],
      [ball('6')],
      async (s) => {
        await s.run('design.drilling.add', {
          partId: s.partId,
          on: 'pocket1.floor',
          center: ['25', '25'],
          diameter: '8',
          bottom: 'flat',
          depth: '2',
        })
      },
    )
    const { s, planId } = made(x)
    const setup = s.plan(planId).setups[0]!
    const pocket = setup.operations.find((o) => o.designOperationIds[0] === 'pocket1')!
    await s.run('plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [{ type: 'raster', tool: x.ids[1] }],
    })
    await s.run('plan.setup.update', { planId, setupId: setup.id, passOrder: 'byTool' })
    expect(tools(s.plan(planId))).toEqual(['Flat 6', 'Ball 6', 'Flat 6'])
  })

  it('the outline that frees the part comes after the slope finish', async () => {
    const x = await sloped(
      [{ center: ['30', '25'], length: '20', width: '30', depth: '2', angle: '15' }],
      [ball('6')],
      async (s) => {
        await s.run('design.profile.add', {
          partId: s.partId,
          shape: {
            kind: 'rectangle',
            center: ['40', '25'],
            length: '64',
            width: '36',
            cornerRadius: '5',
          },
          slotWidth: '6',
          tabs: { count: '4', width: '8', thickness: '3' },
        })
      },
    )
    const { s, planId } = made(x)
    const order = program(s.plan(planId)).flatMap((r) => r.steps)
    expect(order).toEqual(['pocket1', 'pocket1', 'profile1'])
    expect(findings(s, planId).filter((w) => w.code === 'plan.loosePiece')).toEqual([])
  })
})

describe('an order that is there stays, a better one is offered', () => {
  /** The plan with its passes as before DF984: each operation's together. */
  const old = async () => {
    const x = made(await bottom())
    const p = x.s.plan(x.planId)
    const setup = p.setups[0]!
    const of = (n: string) => setup.operations.find((o) => o.designOperationIds[0] === n)!.id
    const ids = ['pocket1', 'pocket2', 'pocket3'].flatMap((n) =>
      setup.passes.filter((q) => q.targets[0]!.op === of(n)).map((q) => q.id),
    )
    await x.s.run('plan.setup.update', { planId: x.planId, setupId: setup.id, passOrder: ids })
    expect(tools(x.s.plan(x.planId))).toEqual(['Flat 6', 'Ball 6', 'Flat 6', 'Flat 4'])
    return { ...x, setupId: setup.id, ids }
  }

  it('a rebuild keeps the user’s order; the note’s fix takes the better one', async () => {
    const { s, planId, setupId, ids } = await old()
    await s.run('plan.rebuild', { planId })
    expect(passIds(s.plan(planId))).toEqual(ids)
    expect(toolOrder(s, planId)).toEqual([
      expect.objectContaining({
        severity: 'info',
        rule: 'fewerChanges',
        params: { setupId, saved: 1 },
      }),
    ])
    await s.run('plan.setup.update', { planId, setupId, passOrder: 'byTool' })
    expect(tools(s.plan(planId))).toHaveLength(3)
    expect(toolOrder(s, planId)).toEqual([])
  })

  it('a plan that can no longer change has no note', async () => {
    const { s, planId } = await old()
    await s.toStatus(planId, 'finalized')
    expect(toolOrder(s, planId)).toEqual([])
  })

  it('a new sloped pocket joins the runs that are there', async () => {
    const { s, planId } = made(
      await sloped(
        [
          { center: ['20', '25'], length: '20', width: '30', depth: '2', angle: '15' },
          { center: ['72', '25'], length: '5', width: '20', depth: '2' },
        ],
        [ball('6')],
      ),
    )
    const before = passIds(s.plan(planId))
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '25'],
        length: '20',
        width: '30',
        cornerRadius: '4',
      },
      depth: '2',
      slope: 'plane1',
    })
    await s.run('project.apply', {})
    if (s.plan(planId).setups[0]!.operations.length < 3) await s.run('plan.rebuild', { planId })
    const p = s.plan(planId)
    expect(p.setups[0]!.operations).toHaveLength(3)
    expect(tools(p)).toHaveLength(3)
    // the passes that were there keep their order
    expect(passIds(p).filter((x) => before.includes(x))).toEqual(before)
  })
})

describe('roughing passes', () => {
  it('two pockets’ roughing is one run before both finishes', async () => {
    const s = await planSetup({ part: false })
    const big = (
      (await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), name: 'Flat 10', diameter: len('10') }),
      })) as { id: string }
    ).id
    for (const x of ['25', '70'])
      await s.run('design.pocket.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: [x, '30'],
          length: '30',
          width: '40',
          cornerRadius: '3',
        },
        depth: '5',
      })
    await s.run('project.apply', {})
    const planId = await s.create()
    // both cut by the 6 mm, each roughed by the 10 mm
    for (const o of s.plan(planId).setups[0]!.operations) {
      await s.run('plan.tool.assign', {
        planId,
        planOperationId: o.id,
        toolLibraryItemId: s.tools.flat6,
      })
      await s.run('plan.operation.update', {
        planId,
        planOperationId: o.id,
        passes: [{ type: 'rough', tool: big }],
      })
    }
    const p = s.plan(planId)
    const part = partFromDTO(p.design.part).unwrap()
    const order = defaultPassOrder(p.setups[0]!, part, port)!
    const next = { ...p, setups: [{ ...p.setups[0]!, ...order }] }
    expect(tools(next)).toEqual(['Flat 10', 'Flat 6'])
    await s.run('plan.setup.update', { planId, setupId: p.setups[0]!.id, passOrder: 'byTool' })
    expect(tools(s.plan(planId))).toEqual(['Flat 10', 'Flat 6'])
  })
})

// Docs: docs/modes/cut-state.md#what-a-cut-operation-means-in-its-plan
describe('what is left after already-cut operations can be regrouped (DF1130, TG #1157)', () => {
  /** The setup's passes by operation in the order `first`, with `cut` marked already cut. */
  const marked = async (first: readonly string[], cut: readonly string[], keeps = true) => {
    const x = made(await bottom())
    const setup = x.s.plan(x.planId).setups[0]!
    const of = (n: string) => setup.operations.find((o) => o.designOperationIds[0] === n)!.id
    const passesOf = (n: string) =>
      setup.passes.filter((q) => q.targets[0]!.op === of(n)).map((q) => q.id)
    const ids = first.flatMap(passesOf)
    await x.s.run('plan.setup.update', { planId: x.planId, setupId: setup.id, passOrder: ids })
    await x.s.run('design.part.update', { partId: x.s.partId, alreadyCut: [...cut] })
    await x.s.run('project.apply', {})
    if (keeps) expect(passIds(x.s.plan(x.planId))).toEqual(ids)
    return { ...x, setupId: setup.id, passesOf }
  }

  it('Group by tool is offered and orders them; the cut ones keep their places', async () => {
    const { s, planId, setupId, passesOf } = await marked(
      ['pocket3', 'pocket1', 'pocket2'],
      ['pocket3'],
    )
    expect(tools(s.plan(planId))).toEqual(['Flat 6', 'Ball 6', 'Flat 6'])
    expect(toolOrder(s, planId)).toEqual([
      expect.objectContaining({ params: { setupId, saved: 1 } }),
    ])
    await s.run('plan.setup.update', { planId, setupId, passOrder: 'byTool' })
    const p = s.plan(planId)
    expect(tools(p)).toEqual(['Flat 6', 'Ball 6'])
    const cut = passesOf('pocket3')
    expect(passIds(p).slice(0, cut.length)).toEqual(cut)
    expect(p.setups[0]!.operations[0]!.designOperationIds).toEqual(['pocket3'])
    expect(toolOrder(s, planId)).toEqual([])
    expect(findings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
  })

  it('by hand: the passes after the cut ones move, none moves among or before them', async () => {
    const { s, planId, setupId, passesOf } = await marked(
      ['pocket1', 'pocket2', 'pocket3'],
      ['pocket1'],
    )
    const [one, two, three] = ['pocket1', 'pocket2', 'pocket3'].map(passesOf) as [
      string[],
      string[],
      string[],
    ]
    await s.run('plan.setup.update', { planId, setupId, passOrder: [...one, ...three, ...two] })
    expect(passIds(s.plan(planId))).toEqual([...one, ...three, ...two])
    const e = await s.failWith(
      'plan.setup.update',
      { planId, setupId, passOrder: [...two, ...one, ...three] },
      'plan.status',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'cut' })
  })

  it('one marked in the middle goes first with the Apply, and stays there', async () => {
    const { s, planId, setupId, passesOf } = await marked(
      ['pocket1', 'pocket2', 'pocket3'],
      ['pocket2'],
      false,
    )
    const cut = passesOf('pocket2')
    expect(passIds(s.plan(planId)).slice(0, cut.length)).toEqual(cut)
    await s.run('plan.setup.update', { planId, setupId, passOrder: 'byTool' })
    expect(passIds(s.plan(planId)).slice(0, cut.length)).toEqual(cut)
  })
})
