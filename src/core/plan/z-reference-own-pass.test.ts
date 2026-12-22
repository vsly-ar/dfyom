// Hardening DF1131: the Z reference of a tool run that a pass with its own tool starts (a slope
// finish, a roughing, a decoration): chosen by its machining id (`<op>_slope`), stored on the
// pass's target, apart from the run the operation itself starts; and the exported program, whose
// Z of that run is shifted by exactly the chosen surface's level.
// Spec: docs/modes/z-reference.md#a-run-that-starts-with-a-passs-own-tool-df1131
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { ball, port, sloped } from './passes/slope.fixture'
import { cutKeys } from './cut-keys'
import { loadPlan } from './plan'
import type { PlanSetup } from './plan.fixture'
import { PassDtoSchema } from './plan.dto'
import { setupProgram } from './program-tools'
import { planZReferences } from './z-reference'

/**
 * Two sloped pockets and a flat one 2 mm deep: Flat 6 clears all three, then Ball 6 finishes the
 * two slopes. The flat floor is a surface the slope run can touch off on.
 */
async function made() {
  const x = await sloped(
    [
      { center: ['20', '25'], length: '20', width: '30', depth: '2', angle: '15' },
      { center: ['50', '25'], length: '20', width: '30', depth: '2' },
      { center: ['70', '25'], length: '12', width: '30', depth: '2', angle: '15' },
    ],
    [ball('6')],
    undefined,
    { region2d: port },
  )
  const { planId } = x
  const s = x.s as unknown as PlanSetup
  const setup = () => s.plan(planId).setups[0]!
  const of = (d: string) => setup().operations.find((o) => o.designOperationIds[0] === d)!.id
  const zRef = (planOperationId: string, zRef: object | null) =>
    s.run('plan.operation.update', { planId, planOperationId, zRef })
  // the third pocket gets its slope finish by hand, after the first one's
  await s.run('plan.operation.update', {
    planId,
    planOperationId: of('pocket3'),
    passes: [{ type: 'slope', tool: x.ids[1] }],
  })
  await s.run('plan.setup.update', { planId, setupId: setup().id, passOrder: 'byTool' })
  const refs = () =>
    planZReferences(expectOk(loadPlan(s.d.doc, planId, 'test')), port).filter((r) => r.run >= 0)
  const ref = (id: string) => refs().find((r) => r.planOperationId === id)?.zRef
  const findings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
      (w) => w.code === 'plan.zRef',
    )
  const starts = () =>
    setupProgram(s.plan(planId), setup().id)!.runs.map((r) => r.operations[0]!.id)
  const program = async () => {
    const e = expectOk(
      await exportPlan(s.d.doc, planId, {
        workers: createInProcessWorkers({ region2d: () => Ok(port) }),
        toolpaths: createToolpathCache(),
        region2d: port,
      }),
    )
    return withoutAppVersion(e.text)
  }
  return { ...x, s, planId, setup, of, zRef, refs, ref, findings, starts, program }
}

/** The Z words of tool run `n`'s moves in work coordinates (the machine's own, G53, aside). */
function runZ(text: string, n: number): number[] {
  const lines = text.split('\n')
  const from = n === 1 ? 0 : lines.findIndex((l) => l.startsWith(`(DFYOM TOOL CHANGE ${n}:`))
  expect(from).toBeGreaterThanOrEqual(0)
  const next = lines.findIndex((l) => l.startsWith(`(DFYOM TOOL CHANGE ${n + 1}:`))
  return lines.slice(from, next < 0 ? undefined : next).flatMap((l) => {
    const code = l.replace(/\(.*?\)|;.*$/g, '')
    const z = /Z(-?[\d.]+)/.exec(code)
    return z === null || code.includes('G53') ? [] : [Number(z[1])]
  })
}

describe('a choice for a run that a pass’s own tool starts', () => {
  it('is its own: the slope run’s and the clearing run’s do not change each other', async () => {
    const t = await made()
    const clear = t.starts()[0]!
    const slope = t.starts()[1]!
    expect(t.starts()).toHaveLength(2)
    expect(slope).toBe(`${t.of('pocket1')}_slope`)
    expect(t.ref(slope)).toMatchObject({ surface: 'stock.top', chosen: false })

    await t.zRef(slope, { surface: 'pocket2.floor' })
    expect(t.ref(slope)).toMatchObject({ surface: 'pocket2.floor', level: -2, chosen: true })
    expect(t.ref(clear)).toMatchObject({ surface: 'stock.top', chosen: false })
    expect(t.setup().operations.every((o) => o.zRef === undefined)).toBe(true)

    // moved and confirmed; a move keeps the confirmation
    await t.zRef(slope, { surface: 'pocket2.floor', at: ['50', '24'], manual: true })
    await t.zRef(slope, { surface: 'pocket2.floor', at: ['50', '26'] })
    expect(t.ref(slope)).toMatchObject({ at: [50, 26], manual: true })

    await t.zRef(clear, { surface: 'stock.top', at: ['5', '5'] })
    expect(t.ref(clear)).toMatchObject({ at: [5, 5], chosen: true })
    expect(t.ref(slope)).toMatchObject({ surface: 'pocket2.floor', at: [50, 26] })
    await t.zRef(slope, null)
    expect(t.ref(slope)).toMatchObject({ surface: 'stock.top', chosen: false })
    expect(t.ref(clear)).toMatchObject({ at: [5, 5], chosen: true })
    expect(
      t
        .setup()
        .passes.flatMap((p) => p.targets)
        .some((x) => 'zRef' in x),
    ).toBe(false)
  })

  it('refuses an unknown surface, an unknown pass and other edits by the pass’s id', async () => {
    const t = await made()
    const slope = t.starts()[1]!
    const args = { planId: t.planId, planOperationId: slope }
    const e = await t.s.failWith(
      'plan.operation.update',
      { ...args, zRef: { surface: 'nope.floor' } },
      'model.invariant',
    )
    expect(e.message).toContain('pocket2.floor')
    for (const x of [
      { ...args, planOperationId: `${t.of('pocket2')}_slope`, zRef: null },
      { ...args, zRef: null, stickout: '20' },
    ])
      await t.s.failWith('plan.operation.update', x, 'input.malformed')
  })

  it('of an operation that is already cut is locked, as the operation’s own is', async () => {
    const t = await made()
    const op = t.of('pocket1')
    await t.s.run('design.part.update', { partId: t.s.partId, alreadyCut: ['pocket1'] })
    await t.s.run('project.apply', {})
    await t.s.run('plan.rebuild', { planId: t.planId })
    const at = { planId: t.planId, zRef: { surface: 'stock.top' } }
    const codes = []
    for (const planOperationId of [op, `${op}_slope`]) {
      const e = await t.s.d.dispatch(
        'plan.operation.update',
        { ...at, planOperationId },
        { source: 'ui' },
      )
      codes.push(e.isErr() ? e.unwrapErr().code : 'stored')
    }
    expect(codes[0]).not.toBe('stored')
    expect(codes[1]).toBe(codes[0])
  })

  it('a roughing’s run and a decoration’s: each its own, a roughing’s floor can be chosen', async () => {
    const t = await made()
    const flat = t.of('pocket2')
    await t.s.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: flat,
      passes: [
        { type: 'rough', tool: t.s.tools.flat4 },
        { type: 'raster', tool: t.ids[1] },
      ],
    })
    const own = t.refs().filter((r) => r.planOperationId.startsWith(flat))
    expect(own.map((r) => r.planOperationId)).toEqual([`${flat}_rough`, flat, `${flat}_raster`])
    // every surface the plan offers can be chosen
    for (const r of own)
      for (const c of r.candidates) {
        await t.zRef(r.planOperationId, { surface: c.surface })
        expect(t.ref(r.planOperationId)).toMatchObject({ surface: c.surface, level: c.level })
      }
    expect(own[1]!.candidates.map((c) => c.surface)).toContain('pocket2_roughing.floor')
    for (const r of own) await t.zRef(r.planOperationId, { at: ['4', '4'] })
    for (const r of own) expect(t.ref(r.planOperationId)).toMatchObject({ at: [4, 4] })
    await t.zRef(`${flat}_rough`, null)
    expect(own.map((r) => t.ref(r.planOperationId)?.chosen)).toEqual([false, true, true])
  })

  it('only a pass with a tool of its own stores one; a pass saved without one still loads', () => {
    const pass = (type: string, zRef?: object) => ({
      id: 'p',
      type,
      targets: [{ op: 'planOp-1', ...(zRef === undefined ? {} : { zRef }) }],
      enabled: true,
      params: {},
    })
    expect(PassDtoSchema.safeParse(pass('slope')).success).toBe(true)
    expect(PassDtoSchema.safeParse(pass('slope', { surface: 'stock.top' })).success).toBe(true)
    expect(PassDtoSchema.safeParse(pass('clear', { surface: 'stock.top' })).success).toBe(false)
  })
})

describe('the exported program (docs/modes/z-reference.md#exported-gcode)', () => {
  it('cuts at the same height from a floor and from the stock top, and names the surface', async () => {
    const t = await made()
    const slope = t.starts()[1]!
    // the run's exact depth, from its toolpaths (setup frame: Z0 on the stock top)
    const deepest = Math.min(
      ...['pocket1', 'pocket3'].flatMap((d) =>
        t
          .toolpath(`${t.of(d)}_slope`)
          .passes.flatMap((p) => p.moves.flatMap((m) => (m.kind === 'drill' ? [] : [m.to[2]]))),
      ),
    )
    const before = cutKeys(t.s.d.doc, t.planId, port)
    const byDefault = await t.program()

    await t.zRef(slope, { surface: 'stock.top' })
    const top = await t.program()
    expect(runZ(top, 2)).toEqual(runZ(byDefault, 2))
    expect(Math.min(...runZ(top, 2))).toBeCloseTo(deepest, 3)

    await t.zRef(slope, { surface: 'pocket2.floor' })
    const floor = await t.program()
    // Z0 is 2 mm lower: every Z of the run reads 2 mm higher, so it cuts at the same height
    const shifted = runZ(floor, 2)
    expect(shifted).toHaveLength(runZ(top, 2).length)
    runZ(top, 2).forEach((z, i) => expect(shifted[i]).toBeCloseTo(z + 2, 3))
    expect(Math.min(...shifted)).toBeCloseTo(deepest + 2, 3)
    // the clearing run before it stays on the stock top
    expect(runZ(floor, 1)).toEqual(runZ(top, 1))
    expect(floor).toContain('(Z0 for tool 2: Pocket 2 floor, 2.00 below the stock top)')
    expect(floor).toMatch(/^M0 ;.*zero Z on Pocket 2 floor$/m)
    expect(byDefault).not.toContain('Pocket 2 floor')

    // a program zeroed elsewhere is another cut of that operation only (DF691)
    const after = cutKeys(t.s.d.doc, t.planId, port)
    expect([...after].filter(([id, k]) => before.get(id) !== k).map(([id]) => id)).toEqual([slope])
  })
})

describe('a stored choice when the plan changes: never applied unseen', () => {
  const pass = (t: Awaited<ReturnType<typeof made>>, d: string) =>
    t.setup().passes.find((p) => p.type === 'slope' && p.targets.some((x) => x.op === t.of(d)))!

  it('regrouped: a choice off its run’s start is ignored and said so, on its pass', async () => {
    const t = await made()
    const [a, b] = ['pocket1', 'pocket3'].map((d) => pass(t, d).id) as [string, string]
    await t.zRef(`${t.of('pocket1')}_slope`, { surface: 'pocket2.floor' })
    const rest = t.setup().passes.map((p) => p.id)
    const order = rest.map((id) => (id === a ? b : id === b ? a : id))
    await t.s.run('plan.setup.update', {
      planId: t.planId,
      setupId: t.setup().id,
      passOrder: order,
    })
    const start = t.starts()[1]!
    expect(start).toBe(`${t.of('pocket3')}_slope`)
    expect(t.ref(start)).toMatchObject({ surface: 'stock.top', chosen: false })
    expect(t.findings()).toMatchObject([
      { rule: 'inert', planOperationId: t.of('pocket1'), field: 'passes.slope.zRef' },
    ])
    // the note's way out works off a run's start too
    await t.zRef(`${t.of('pocket1')}_slope`, null)
    expect(t.findings()).toEqual([])
  })

  it('joined into another’s pass and separated again: the choice stays with its operation', async () => {
    const t = await made()
    const [first, second] = [t.of('pocket1'), t.of('pocket3')]
    const edit = (planOperationId: string, p: object) =>
      t.s.run('plan.operation.update', { planId: t.planId, planOperationId, passes: [p] })
    const rough = (op: string) =>
      t.setup().passes.find((p) => p.type === 'rough' && p.targets.some((x) => x.op === op))!
    const chosen = { op: second, zRef: { surface: 'stock.top', at: [4, 4] } }
    await edit(first, { type: 'rough', tool: t.s.tools.flat4 })
    await edit(second, { type: 'rough', tool: t.s.tools.flat4 })
    await t.zRef(`${second}_rough`, { surface: 'stock.top', at: ['4', '4'] })
    expect(t.ref(`${second}_rough`)).toMatchObject({ at: [4, 4], chosen: true })
    await edit(second, { type: 'rough', join: rough(first).id })
    expect(rough(first).targets).toEqual([{ op: first }, chosen])
    // the run starts with the other operation: its reference is the default, and the plan says so
    expect(t.ref(`${first}_rough`)).toMatchObject({ chosen: false })
    expect(t.findings()).toMatchObject([
      { rule: 'inert', planOperationId: second, field: 'passes.rough.zRef' },
    ])
    await edit(second, { type: 'rough', separate: true })
    expect(rough(second).targets).toEqual([chosen])
    expect(rough(first).targets).toEqual([{ op: first }])
  })

  it('removed: the choice goes with the pass; the pass added again starts at the default', async () => {
    const t = await made()
    const op = t.of('pocket1')
    await t.zRef(`${op}_slope`, { surface: 'pocket2.floor' })
    const edit = (p: object) =>
      t.s.run('plan.operation.update', { planId: t.planId, planOperationId: op, passes: [p] })
    await edit({ type: 'slope', remove: true })
    await edit({ type: 'slope', tool: t.ids[1] })
    expect(pass(t, 'pocket1').targets).toEqual([{ op }])
  })

  it('rebuilt: it is kept while its surface is there; without it the export stops', async () => {
    const t = await made()
    const slope = `${t.of('pocket1')}_slope`
    await t.zRef(slope, { surface: 'pocket2.floor' })
    await t.s.run('design.pocket.update', {
      partId: t.s.partId,
      operationId: 'pocket2',
      depth: '3',
    })
    await t.s.run('project.apply', {})
    await t.s.run('plan.rebuild', { planId: t.planId })
    // the level follows the design
    expect(t.ref(slope)).toMatchObject({ surface: 'pocket2.floor', level: -3 })
    await t.s.run('design.operation.remove', { partId: t.s.partId, operationId: 'pocket2' })
    await t.s.run('project.apply', {})
    await t.s.run('plan.rebuild', { planId: t.planId })
    expect(t.ref(slope)).toBeUndefined()
    expect(t.findings()).toMatchObject([
      { rule: 'missing', severity: 'error', planOperationId: t.of('pocket1') },
    ])
    const e = await exportPlan(t.s.d.doc, t.planId, {
      workers: createInProcessWorkers({ region2d: () => Ok(port) }),
      toolpaths: createToolpathCache(),
      region2d: port,
    })
    expect(e.isErr()).toBe(true)
  })

  it('a moved work zero keeps the spot on the same place of the stock', async () => {
    const t = await made()
    const slope = `${t.of('pocket1')}_slope`
    await t.zRef(slope, { surface: 'pocket2.floor', at: ['50', '25'] })
    await t.s.run('plan.setup.update', {
      planId: t.planId,
      setupId: t.setup().id,
      zero: { at: ['10', '5'] },
    })
    expect(t.ref(slope)).toMatchObject({ surface: 'pocket2.floor', at: [40, 20] })
    expect(t.findings()).toEqual([])
  })
})
