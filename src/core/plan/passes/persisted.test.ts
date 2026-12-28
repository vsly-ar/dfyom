// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw4 (persisted setup passes): default
// passes one-for-one, `plan.operation.update { passes }` (params, override, feeds, separate,
// join, remove), `plan.setup.update { passOrder }`, `plan.pass.types`, passes following their
// operations across setups.
import { describe, expect, it } from 'vitest'
import { expectUndoRedo, opsOf, planSetup } from '../plan.fixture'
import { PlanDtoSchema, type PlanDTO } from '../plan.dto'
import { cutPassOf, defaultPassTypes, flatOperation, operationPasses } from './persisted'

interface ListedOp {
  id: string
  kind: string
  passes: string[]
  tool: { snapshotId: string } | null
  strategy: Record<string, number | string>
  feeds: Record<string, { value: number; source: string } | null>
}

async function setup() {
  const s = await planSetup()
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const listed = () =>
    (s.query('plan.operation.list', { planId }) as { operations: ListedOp[] }).operations
  const byKind = (kind: string) => listed().filter((o) => o.kind === kind)
  const update = (planOperationId: string, args: object) =>
    s.run('plan.operation.update', { planId, planOperationId, ...args })
  return { s, planId, listed, byKind, update }
}

const passesOf = (p: PlanDTO) => p.setups.flatMap((x) => x.passes)

describe('default passes', () => {
  it('a new plan gives every operation its default passes in machining order; a single pass joins the one before it (PW8)', async () => {
    const { s, planId } = await setup()
    const plan = s.plan(planId)
    expect(PlanDtoSchema.safeParse(plan).success).toBe(true)
    let shared = 0
    const facing = opsOf(plan).find((o) => o.designOperationIds[0] === 'facing1')!.id
    for (const setup of plan.setups) {
      // each operation's passes, in order, at its place: a shared pass at its first target
      const order = setup.operations.flatMap((o) =>
        operationPasses(plan, o)
          .filter((p) => p.targets[0]!.op === o.id)
          .map((p) => p.id),
      )
      expect(setup.passes.map((p) => p.id)).toEqual(order)
      for (const p of setup.passes) {
        expect(p.enabled).toBe(true)
        // DF988, DF1002: the test part's facing (aluminium) is finished by a floor pass one way
        const faces = p.type === 'floor' && p.targets[0]!.op === facing
        expect(p.params).toEqual(faces ? { floorPattern: 'oneWay' } : {})
        if (p.targets.length === 1) continue
        shared++
        // only a single pass of the operations right after one another, the same tool
        expect(['drill', 'chamfer', 'engrave', 'clear']).toContain(p.type)
        const at = p.targets.map((t) => setup.operations.findIndex((o) => o.id === t.op))
        expect(at.every((k, i) => i === 0 || k === at[i - 1]! + 1)).toBe(true)
        const tools = new Set(
          p.targets.map((t) => setup.operations[at[p.targets.indexOf(t)]!]!.tool),
        )
        expect(tools.size).toBe(1)
      }
      for (const o of setup.operations)
        expect(operationPasses(plan, o).map((p) => p.type)).toEqual([
          ...defaultPassTypes(plan, o),
          ...(o.id === facing ? ['floor'] : []),
        ])
    }
    expect(shared).toBeGreaterThan(0)
    const kinds = new Map(
      opsOf(plan).map((o) => [o.id, operationPasses(plan, o).map((p) => p.type)]),
    )
    expect([...kinds.values()]).toContainEqual(['clear', 'walls'])
    expect([...kinds.values()]).toContainEqual(['profile', 'walls'])
    expect([...kinds.values()]).toContainEqual(['drill'])
    expect([...kinds.values()]).toContainEqual(['clear', 'floor'])
  })

  it('plan.operation.list names the passes of each operation', async () => {
    const { s, planId, listed } = await setup()
    const plan = s.plan(planId)
    for (const o of listed())
      expect(o.passes).toEqual(
        operationPasses(
          plan,
          opsOf(plan).find((x) => x.id === o.id)!,
        ).map((p) => p.id),
      )
  })
})

describe('plan.operation.update { passes }', () => {
  it('params and feeds go to the passes and read back flat; undo restores them', async () => {
    const { s, planId, byKind } = await setup()
    const pocket = byKind('pocket')[0]!
    await expectUndoRedo(s, 'plan.operation.update', {
      planId,
      planOperationId: pocket.id,
      passes: [
        { type: 'clear', params: { entry: 'ramp' }, feeds: { overrides: { feedRate: '600' } } },
        { type: 'walls', params: { finishAllowance: '0.3' } },
      ],
    })
    const plan = s.plan(planId)
    const op = opsOf(plan).find((o) => o.id === pocket.id)!
    const [rough, walls] = operationPasses(plan, op)
    expect(rough!.params).toMatchObject({ entry: 'ramp' })
    expect(rough!.feeds?.overrides?.feedRate?.source).toBe('600')
    expect(walls!.params.finishAllowance?.source).toBe('0.3')
    expect(flatOperation(plan, op).strategy).toMatchObject({ entry: 'ramp' })
    expect(byKind('pocket')[0]!.strategy).toMatchObject({ entry: 'ramp', finishAllowance: 0.3 })
    expect(byKind('pocket')[0]!.feeds['feedRate']).toMatchObject({ value: 600, source: 'override' })
  })

  it('without id or type an entry edits the cutting pass', async () => {
    const { s, planId, byKind, update } = await setup()
    const drill = byKind('drilling')[0]!
    await update(drill.id, { passes: [{ params: { cycle: 'peck' } }] })
    const plan = s.plan(planId)
    expect(
      cutPassOf(
        plan,
        opsOf(plan).find((o) => o.id === drill.id)!,
      )!.params,
    ).toEqual({
      cycle: 'peck',
    })
  })

  it("a key of another pass type is refused with the entry's path", async () => {
    const { s, planId, byKind } = await setup()
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: byKind('pocket')[0]!.id,
        passes: [{ type: 'clear', params: { finishAllowance: '0.3' } }],
      },
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({
      path: ['passes', 0, 'params', 'finishAllowance'],
      rule: 'notForPass',
    })
  })

  it('removing walls finishes nothing (allowance 0); type walls brings it back', async () => {
    const { s, planId, byKind, update } = await setup()
    const pocket = byKind('pocket')[0]!
    await update(pocket.id, { passes: [{ type: 'walls', remove: true }] })
    expect(byKind('pocket')[0]!.strategy['finishAllowance']).toBe(0)
    expect(byKind('pocket')[0]!.passes).toEqual([`${pocket.id}.clear`])
    await update(pocket.id, { passes: [{ type: 'walls', params: { finishAllowance: '0.4' } }] })
    expect(byKind('pocket')[0]!.strategy['finishAllowance']).toBe(0.4)
    const plan = s.plan(planId)
    expect(passesOf(plan).find((p) => p.id === `${pocket.id}.walls`)).toBeDefined()
  })

  it('an operation keeps its cutting pass (plan.pass, lastCut)', async () => {
    const { s, planId, byKind } = await setup()
    const id = byKind('pocket')[0]!.id
    for (const entry of [
      { type: 'clear', remove: true },
      { type: 'clear', enabled: false },
    ]) {
      const e = await s.failWith(
        'plan.operation.update',
        { planId, planOperationId: id, passes: [entry] },
        'plan.pass',
      )
      expect(e.issues[0]!.rule).toBe('lastCut')
    }
  })

  it('a walls pass has no feeds of its own until PW6 (noFeeds)', async () => {
    const { s, planId, byKind } = await setup()
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: byKind('pocket')[0]!.id,
        passes: [{ type: 'walls', feeds: { auto: true } }],
      },
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('noFeeds')
  })

  it('join shares a pass, override keeps a target its own value, separate splits it off', async () => {
    const { s, planId, listed, update } = await setup()
    const plan0 = s.plan(planId)
    // two drillings of one setup with the same tool
    const drills = listed().filter((o) => o.kind === 'drilling' && o.tool !== null)
    const setupOf = (id: string) =>
      plan0.setups.findIndex((x) => x.operations.some((o) => o.id === id))
    const pair = drills.flatMap((a) =>
      drills
        .filter(
          (b) =>
            b.id > a.id &&
            b.tool!.snapshotId === a.tool!.snapshotId &&
            setupOf(a.id) === setupOf(b.id),
        )
        .map((b) => [a, b] as const),
    )[0]
    expect(pair).toBeDefined()
    const [a, b] = pair!
    await update(b.id, { passes: [{ type: 'drill', join: `${a.id}.drill` }] })
    let plan = s.plan(planId)
    const shared = passesOf(plan).find((p) => p.id === `${a.id}.drill`)!
    expect(shared.targets.map((t) => t.op)).toEqual([a.id, b.id])
    expect(passesOf(plan).some((p) => p.id === `${b.id}.drill`)).toBe(false)
    // a shared pass changes for every target
    await update(a.id, { passes: [{ id: shared.id, params: { cycle: 'peck' } }] })
    const cycleOf = (id: string) => listed().find((o) => o.id === id)!.strategy['cycle']
    expect(cycleOf(a.id)).toBe('peck')
    expect(cycleOf(b.id)).toBe('peck')
    // a pass-wide key can't be overridden; an overridable one can
    const e = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: b.id, passes: [{ id: shared.id, override: { cycle: 'simple' } }] },
      'input.malformed',
    )
    expect(e.issues[0]!.rule).toBe('notOverridable')
    await update(b.id, { passes: [{ id: shared.id, override: { rampAngle: '5' } }] })
    expect(listed().find((o) => o.id === b.id)!.strategy['rampAngle']).toBe(5)
    // separate: its own pass with the shared params and its overrides
    await update(b.id, { passes: [{ id: shared.id, separate: true }] })
    plan = s.plan(planId)
    const own = operationPasses(
      plan,
      opsOf(plan).find((o) => o.id === b.id)!,
    )
    expect(own).toHaveLength(1)
    expect(own[0]!.targets).toEqual([{ op: b.id }])
    expect(own[0]!.params.cycle).toBe('peck')
    expect(own[0]!.params.rampAngle?.source).toBe('5')
    expect(passesOf(plan).find((p) => p.id === shared.id)!.targets).toEqual([{ op: a.id }])
    // PW8: a pass-wide difference refuses the join; its own overridable values become overrides
    await update(b.id, { passes: [{ id: own[0]!.id, params: { cycle: 'simple' } }] })
    const refused = await s.failWith(
      'plan.operation.update',
      { planId, planOperationId: b.id, passes: [{ id: own[0]!.id, join: shared.id }] },
      'plan.pass',
    )
    expect(refused.issues[0]!.rule).toBe('otherParams')
    await update(b.id, { passes: [{ id: own[0]!.id, params: { cycle: 'peck' } }] })
    // "Share where safe" joins it again, its ramp angle kept as its own
    const si = plan.setups.findIndex((x) => x.operations.some((o) => o.id === b.id))
    await s.run('plan.setup.update', { planId, setupId: plan.setups[si]!.id, passOrder: 'share' })
    plan = s.plan(planId)
    const back = passesOf(plan).find((p) => p.id === shared.id)!
    expect(back.targets.map((t) => t.op)).toEqual([a.id, b.id])
    expect(back.targets[1]!.overrides?.rampAngle?.source).toBe('5')
  })

  it('PW8: a join that puts a cut after its own walls is refused (wallsBeforeCut)', async () => {
    const s = await planSetup()
    // a second pocket of the first one's size: the same tool, one setup
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '20',
        width: '12',
        cornerRadius: '4',
      },
      depth: '3',
      floorRadius: '2',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const plan = s.plan(planId)
    const listed = (s.query('plan.operation.list', { planId }) as { operations: ListedOp[] })
      .operations
    const pockets = listed.filter((o) => o.kind === 'pocket' && o.tool !== null)
    const setupOf = (id: string) =>
      plan.setups.findIndex((x) => x.operations.some((o) => o.id === id))
    const pair = pockets.flatMap((x) =>
      pockets
        .filter((y) => y.id !== x.id && setupOf(x.id) === setupOf(y.id))
        .filter((y) => y.tool!.snapshotId === x.tool!.snapshotId)
        .map((y) => [x, y] as const),
    )
    expect(pair.length).toBeGreaterThan(0)
    const [x, y] = pair[0]!
    const passes = plan.setups[setupOf(x.id)]!.passes.map((p) => p.id)
    // the earlier pocket's clearing joining the later one's, past its own walls
    const [early, late] =
      passes.indexOf(`${x.id}.clear`) < passes.indexOf(`${y.id}.clear`) ? [x, y] : [y, x]
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: early.id,
        passes: [{ type: 'clear', join: `${late.id}.clear` }],
      },
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('wallsBeforeCut')
  })

  it('a profile pass is its operation’s own (notShareable)', async () => {
    const { s, planId, byKind } = await setup()
    const profile = byKind('profile')[0]!
    const e = await s.failWith(
      'plan.operation.update',
      {
        planId,
        planOperationId: profile.id,
        passes: [{ type: 'profile', join: `${profile.id}.profile` }],
      },
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('notShareable')
  })
})

describe('passes follow their operations', () => {
  it('a split setup takes the moved operations’ passes along', async () => {
    const { s, planId } = await setup()
    const plan = s.plan(planId)
    const first = plan.setups[0]!
    const moved = first.operations[first.operations.length - 1]!
    const before = operationPasses(plan, moved).map((p) => p.id)
    await s.run('plan.setup.split', {
      planId,
      setupId: first.id,
      planOperationIds: [moved.id],
    })
    const after = s.plan(planId)
    const created = after.setups[after.setups.findIndex((x) => x.id === first.id) + 1]!
    expect(created.passes.map((p) => p.id)).toEqual(before)
    expect(after.setups[0]!.passes.some((p) => before.includes(p.id))).toBe(false)
    expect(PlanDtoSchema.safeParse(after).success).toBe(true)
  })
})

describe('plan.setup.update { passOrder }', () => {
  async function twoOps(t: Awaited<ReturnType<typeof setup>>) {
    const setup0 = t.s.plan(t.planId).setups[0]!
    return { setup0, ids: setup0.passes.map((p) => p.id) }
  }

  it('names every pass once, keeps each operation’s own passes in order', async () => {
    const t = await setup()
    const { setup0, ids } = await twoOps(t)
    const fail = (passOrder: string[]) =>
      t.s.failWith(
        'plan.setup.update',
        { planId: t.planId, setupId: setup0.id, passOrder },
        'input.malformed',
      )
    expect((await fail(ids.slice(1))).issues[0]!.rule).toBe('missingPass')
    expect((await fail([...ids, 'nope'])).issues[0]!.rule).toBe('unknownPass')
    // DF1591: the message names the pass
    const twice = await fail([...ids, ids[0]!])
    expect(twice.issues.map((i) => i.rule)).toEqual(['duplicate'])
    expect(twice.message).toMatch(
      /^passOrder names each pass of the setup once: \S.* is listed twice$/,
    )
    expect(twice.message).toContain(`(${ids[0]!})`)
    expect((await fail([...ids.slice(1), 'nope'])).message).toMatch(
      /nope is not a pass of this setup \(\+ 1 more\)$/,
    )
    // PW7: passes may be apart (sections.test.ts), but walls never before its cut
    const pocket = setup0.passes.find((p) => p.type === 'walls')!
    const rough = pocket.id.replace('.walls', '.clear')
    const swapped = ids.map((id) => (id === rough ? pocket.id : id === pocket.id ? rough : id))
    const e = await t.s.failWith(
      'plan.setup.update',
      { planId: t.planId, setupId: setup0.id, passOrder: swapped },
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('wallsBeforeCut')
  })

  it('byOperation keeps the order; the same order is a no-op', async () => {
    const t = await setup()
    const { setup0, ids } = await twoOps(t)
    const before = t.s.plan(t.planId)
    await t.s.run('plan.setup.update', { planId: t.planId, setupId: setup0.id, passOrder: ids })
    await t.s.run('plan.setup.update', {
      planId: t.planId,
      setupId: setup0.id,
      passOrder: 'byOperation',
    })
    expect(t.s.plan(t.planId)).toEqual(before)
  })
})

describe('plan.pass.types', () => {
  it('lists the types with their params per kind', async () => {
    const { s } = await setup()
    const r = s.query('plan.pass.types', {}) as {
      types: {
        type: string
        shareable: boolean
        kinds: Record<string, string[]>
        params: Record<string, string>
      }[]
    }
    expect(r.types.map((t) => t.type).sort()).toEqual([
      'brush',
      'chamfer',
      'clear',
      'crosshatch',
      'drill',
      'engrave',
      'floor',
      'flute',
      'laserFill',
      'laserLine',
      'laserMark',
      'mark',
      'perlee',
      'profile',
      'radial',
      'raster',
      'rough',
      'skin',
      'slope',
      'spiral',
      'texture',
      'walls',
    ])
    const walls = r.types.find((t) => t.type === 'walls')!
    expect(walls.kinds['pocket']).toEqual([
      'finishAllowance',
      'finishStepdown',
      'springPass',
      // PW13
      'finishDirection',
      'lead',
      'leadRadius',
      // FR1
      'sizeAdjustment',
    ])
    expect(walls.params['lead']).toMatch(/arc \(default/)
    expect(r.types.find((t) => t.type === 'floor')!.kinds).toEqual({
      pocket: ['floorPattern', 'floorAllowance', 'angle', 'angle2', 'centreX', 'centreY', 'morph'],
      facing: [
        'floorPattern',
        'floorAllowance',
        'angle',
        'angle2',
        'bothWays',
        'centreX',
        'centreY',
        'morph',
      ],
    })
    expect(walls.params['finishAllowance']).toMatch(/default/)
    expect(r.types.find((t) => t.type === 'profile')!.shareable).toBe(false)
  })
})
