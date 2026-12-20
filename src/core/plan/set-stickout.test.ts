// @module-tag heavy
// Setting a tool's stickout (hardening DF945 TS3, DF966): per tool copy, a roughing pass's own tool
// too; never below where the shank bottoms out; a stored one the holder no longer allows is an
// error finding; another tool drops it. The programs are read as exported.
// Spec: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { addRoughPass, flat6, opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

/** A pocket cut by a Ø 6 and roughed by a Ø 8, both 60 mm long, in a collet bore `depth` mm deep. */
async function roughed(depth = '20') {
  const services = {
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    toolpaths: createToolpathCache(),
    region2d,
  }
  const s = await planSetup({
    part: false,
    services,
    stock: {
      name: 'Lid',
      shape: 'block',
      length: '80',
      width: '50',
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' },
    },
  })
  const add = async (over: object) =>
    (
      (await s.run('library.tool.add', {
        values: libraryInput({ ...flat6(), overallLength: len('60'), ...over }),
      })) as { id: string }
    ).id
  const six = await add({ name: 'Six' })
  const eight = await add({ name: 'Eight', diameter: len('8'), shankDiameter: len('8') })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['40', '25'],
      length: '60',
      width: '40',
      cornerRadius: '3.5',
    },
    depth: '8',
  })
  await s.run('project.apply', {})
  const { kind: _, ...m } = machineValues()
  const machine = (colletDepth: string) => ({
    ...libraryInput({ ...m, name: 'Router' }),
    holder: { preset: 'er11', colletDepth },
  })
  const { id: machineId } = (await s.run('library.machine.add', { values: machine(depth) })) as {
    id: string
  }
  const planId = await s.create({ machineLibraryItemId: machineId })
  const op = opsOf(s.plan(planId))[0]!.id
  await s.run('plan.tool.assign', { planId, planOperationId: op, toolLibraryItemId: six })
  const pass = await addRoughPass(s, planId, [op])
  const update = { planId, planOperationId: op }
  await s.run('plan.operation.update', { ...update, passes: [{ id: pass, tool: eight }] })
  const setPass = (stickout: string | null) => ({ ...update, passes: [{ id: pass, stickout }] })
  const stored = () => ({
    op: opsOf(s.plan(planId))[0]!.stickout?.source,
    pass: s.plan(planId).setups[0]!.passes.find((p) => p.id === pass)!.stickout?.source,
  })
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  const program = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    return expectOk(await exportPlan(s.d.doc, planId, services as never, {}))
  }
  const tools = (lines: readonly string[]) =>
    lines.flatMap(
      (l) => /^\(Tool \d+: (Six|Eight).*stickout ([\d.]+) mm\)$/.exec(l)?.slice(1) ?? [],
    )
  return {
    s,
    services,
    planId,
    machine,
    machineId,
    six,
    eight,
    op,
    pass,
    update,
    setPass,
    stored,
    warnings,
    program,
    tools,
  }
}

describe("a pass's own tool (DF966)", () => {
  it('its stickout is set, exported and reset apart from the operation’s', async () => {
    const r = await roughed()
    // flutes 22 + 1; the stop, 60 − 20, is further out
    expect(r.tools((await r.program()).lines)).toEqual(['Eight', '40', 'Six', '40'])
    await r.s.run('plan.operation.update', r.setPass('43'))
    expect(r.stored()).toEqual({ op: undefined, pass: '43' })
    expect(r.tools((await r.program()).lines)).toEqual(['Eight', '43', 'Six', '40'])
    await r.s.run('plan.operation.update', { ...r.update, stickout: '41' })
    expect(r.stored()).toEqual({ op: '41', pass: '43' })
    expect(r.tools((await r.program()).lines)).toEqual(['Eight', '43', 'Six', '41'])
    await r.s.run('plan.operation.update', r.setPass(null))
    expect(r.stored()).toEqual({ op: '41', pass: undefined })
    expect(r.tools((await r.program()).lines)).toEqual(['Eight', '40', 'Six', '41'])
  })

  it('a pass cut with the operation’s tool shares its stickout, whichever is set', async () => {
    const r = await roughed()
    await r.s.run('plan.operation.update', { ...r.update, stickout: '41' })
    await r.s.run('plan.operation.update', { ...r.update, passes: [{ id: r.pass, tool: r.six }] })
    expect(r.stored()).toEqual({ op: '41', pass: '41' })
    await r.s.run('plan.operation.update', r.setPass('42'))
    expect(r.stored()).toEqual({ op: '42', pass: '42' })
    await r.s.run('plan.operation.update', { ...r.update, stickout: null })
    expect(r.stored()).toEqual({ op: undefined, pass: undefined })
  })

  it('another tool drops the stickout set for the one before', async () => {
    const r = await roughed()
    await r.s.run('plan.operation.update', { ...r.update, stickout: '41' })
    await r.s.run('plan.operation.update', r.setPass('43'))
    await r.s.run('plan.tool.assign', {
      planId: r.planId,
      planOperationId: r.op,
      toolLibraryItemId: r.eight,
    })
    // the Eight is the pass's too: its stickout, not the Six's
    expect(r.stored()).toEqual({ op: '43', pass: '43' })
    await r.s.run('plan.tool.assign', {
      planId: r.planId,
      planOperationId: r.op,
      toolLibraryItemId: r.six,
    })
    expect(r.stored()).toEqual({ op: undefined, pass: '43' })
  })

  it('is refused on a pass without a tool of its own', async () => {
    const r = await roughed()
    const clear = r.s.plan(r.planId).setups[0]!.passes.find((p) => p.type === 'clear')!
    const e = await r.s.failWith(
      'plan.operation.update',
      { ...r.update, passes: [{ id: clear.id, stickout: '43' }] },
      'plan.pass',
    )
    expect(e.issues[0]).toMatchObject({ path: ['passes', 0, 'stickout'], rule: 'notForPass' })
  })
})

describe('never shorter than the stop', () => {
  it('a shorter one is refused, naming the stop; the stop itself is taken', async () => {
    const r = await roughed('21.5')
    for (const [args, path] of [
      [{ ...r.update, stickout: '38' }, ['stickout']],
      [r.setPass('38.4'), ['passes', 0, 'stickout']],
    ] as const) {
      const e = await r.s.failWith('plan.operation.update', args, 'model.invariant')
      expect(e.issues[0]).toMatchObject({ path, rule: 'stickoutStop', params: { stop: 38.5 } })
      expect(e.message).toContain('no further in than 38.5 mm out')
    }
    expect(r.stored()).toEqual({ op: undefined, pass: undefined })
    await r.s.run('plan.operation.update', { ...r.update, stickout: '38.5' })
    expect(r.stored().op).toBe('38.5')
  })

  it('a stored one the holder no longer allows: an error finding, the plan still loads', async () => {
    const r = await roughed('30')
    await r.s.run('plan.operation.update', { ...r.update, stickout: '35' })
    await r.s.run('plan.operation.update', r.setPass('36'))
    expect(r.warnings().filter((w) => w.rule === 'stickoutStop')).toEqual([])
    // a collet bore only 15 mm deep: the shanks end 45 mm out
    const copy = r.s.plan(r.planId).machine!
    await r.s.run('library.machine.update', {
      id: r.machineId,
      revision: 1,
      values: r.machine('15'),
    })
    await r.s.run('plan.libraryItem.update', { planId: r.planId, snapshotId: copy })
    expect(
      r
        .warnings()
        .flatMap((w) => (w.rule === 'stickoutStop' ? [[w.severity, w.field, w.params]] : [])),
    ).toEqual(
      expect.arrayContaining([
        ['error', 'stickout', { stickout: 35, stop: 45 }],
        ['error', 'passes.rough.stickout', { stickout: 36, stop: 45 }],
      ]),
    )
    const e = (await exportPlan(r.s.d.doc, r.planId, r.services as never, {})).unwrapErr()
    expect([e.code, e.message]).toEqual([
      'plan.check',
      expect.stringMatching(/the stickout set, 36 mm, .* 45 mm out/),
    ])
    // Use recommended clears them
    await r.s.run('plan.operation.update', { ...r.update, stickout: null })
    await r.s.run('plan.operation.update', r.setPass(null))
    expect(r.warnings().filter((w) => w.rule === 'stickoutStop')).toEqual([])
  })
})

describe('plan.operation.list', () => {
  it('names the source and what decides the recommended one', async () => {
    const r = await roughed()
    const row = () =>
      (
        r.s.query('plan.operation.list', { planId: r.planId }) as {
          operations: Record<string, unknown>[]
        }
      ).operations.find((o) => o['id'] === r.op)!
    expect(row()).toMatchObject({
      stickout: 40,
      stickoutSource: 'recommended',
      stickoutReason: { kind: 'stop', planOperationId: r.op },
    })
    expect(row()).not.toHaveProperty('recommendedStickout')
    await r.s.run('plan.operation.update', { ...r.update, stickout: '44' })
    expect(row()).toMatchObject({
      stickout: 44,
      stickoutSource: 'set',
      recommendedStickout: 40,
      stickoutReason: { kind: 'stop' },
    })
  })
})
