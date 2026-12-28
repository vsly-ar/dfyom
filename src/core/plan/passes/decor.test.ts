// PW14: decorative passes (texture, raster, crosshatch) through the plan's public commands: the
// machining view's own operation with the pass's tool (auto: a ball), refusal of a flat end mill,
// a reproducible toolpath from the seed, depth within the floor and its min/max checked on the
// simulated heightmap, and the findings (depth over the material below).
// PW15: spiral, radial, perlée (kept from an older plan, DF1359) and fluting with its built-in presets.
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw14, #implementation-pw15
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { inProcessWorkers } from '../../commands/jobs'
import { createAppRegistry } from '../../commands/registry'
import { createDispatcher } from '../../commands/dispatcher'
import { fakeClock, fakeIds, uiSource } from '../../commands/testing'
import type { ProjectDoc } from '../../project/document'
import { len, libraryInput } from '../../library/library.fixture'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Toolpath } from '../../toolpath/model'
import { generateRequest, type SingleRequest } from '../../toolpath/request'
import type { PlanWarning } from '../checks'
import { planOperationInputs } from '../inputs'
import { flat6, opsOf, planSetup } from '../plan.fixture'
import { decorPlanOperationId, machiningDTO } from './roughing'

const port = nodeRegion2d()

const LID = {
  name: 'Lid',
  shape: 'block' as const,
  length: '80',
  width: '50',
  thickness: '12',
  material: { name: 'Walnut', class: 'hardwood' as const },
}

const ball = (d: string) => ({
  ...flat6(),
  name: `Ball ${d}`,
  type: 'ballEndMill' as const,
  diameter: len(d),
  presets: [],
})

/** The lid with a 60 × 40 × 8 pocket, a flat 6 and a ball 6 (or `tools`) in the library. */
async function lid(
  tools = [ball('6')],
  material?: { readonly name: string; readonly class: 'hardwood' | 'aluminum' },
) {
  const s = await planSetup({
    part: false,
    stock: material === undefined ? LID : { ...LID, material },
  })
  const ids: string[] = []
  for (const t of [flat6(), ...tools]) {
    const r = (await s.run('library.tool.add', { values: libraryInput(t) })) as { id: string }
    ids.push(r.id)
  }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center: ['40', '25'], length: '60', width: '40' },
    depth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const pocket = opsOf(s.plan(planId))[0]!
  const update = (args: object) =>
    s.run('plan.operation.update', { planId, planOperationId: pocket.id, ...args })
  const feeds = { overrides: { spindleSpeed: '18000', feedRate: '1200', plungeRate: '300' } }
  const toolpath = (id: string): Toolpath => {
    const input = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === id,
    )!
    const request = expectOk(toGeneratorInputs(input, port)) as SingleRequest
    expect(request.kind).toBe('decor')
    return expectOk(generateRequest(request, undefined, () => Ok(port)))
  }
  const warnings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  return { s, planId, pocket, update, feeds, toolpath, warnings, flatId: ids[0]! }
}

const cutZ = (tp: Toolpath) =>
  tp.passes.flatMap((p) =>
    p.moves.flatMap((m) => (m.kind !== 'drill' && m.role === 'cut' ? [m.to[2]] : [])),
  )

describe('decorative passes (PW14)', () => {
  it('DF1635: a decorative pass without a tool says that it cuts nothing', async () => {
    const { s, update, warnings } = await lid([])
    const none = () => warnings().filter((w) => w.rule === 'passNoTool')
    await update({ passes: [{ type: 'texture' }] })
    expect(none()).toMatchObject([
      {
        severity: 'warning',
        field: 'passes.texture.tool',
        params: { pass: 'texture', needs: 'ballEndMill,taperedBallEndMill' },
      },
    ])
    await update({ passes: [{ type: 'texture', enabled: false }] })
    expect(none()).toEqual([])
    await s.run('library.tool.add', { values: libraryInput(ball('6')) })
    await update({ passes: [{ type: 'texture', enabled: true }] })
    expect(none()).toEqual([])
  })

  it('a texture: its own operation with the auto ball, within depth, reproducible', async () => {
    const { s, planId, pocket, update, feeds, toolpath, warnings } = await lid()
    await update({
      passes: [{ type: 'texture', params: { depthMax: '0.6', seed: '42' }, feeds }],
    })
    const plan = s.plan(planId)
    const pass = plan.setups[0]!.passes.find((p) => p.type === 'texture')!
    expect(pass.tool).toBeDefined()
    const copy = plan.snapshots.find((x) => x.id === pass.tool)!
    expect((copy.values as { name: string }).name).toBe('Ball 6')
    // the stored plan has no decorative operation; the machining view adds it after its target
    const id = decorPlanOperationId(pocket.id, 'texture')
    expect(opsOf(plan).map((o) => o.id)).toEqual([pocket.id])
    expect(opsOf(machiningDTO(plan)).map((o) => o.id)).toEqual([pocket.id, id])
    const tp = toolpath(id)
    const z = cutZ(tp)
    expect(z.length).toBeGreaterThan(50)
    // the floor is at −8: every cut between it and 0.6 below it
    expect(Math.min(...z)).toBeGreaterThanOrEqual(-8.6 - 1e-9)
    expect(Math.max(...z)).toBeLessThanOrEqual(-8 + 1e-9)
    // reproducible: the same seed gives the same path, another seed another
    expect(JSON.stringify(toolpath(id))).toBe(JSON.stringify(tp))
    await update({ passes: [{ type: 'texture', params: { seed: '7' } }] })
    expect(JSON.stringify(toolpath(id))).not.toBe(JSON.stringify(tp))
    expect(
      warnings().filter((w) => w.planOperationId === pocket.id && w.severity === 'error'),
    ).toEqual([])
  })

  it('the pocket’s own toolpath and hash are unchanged by a decorative pass', async () => {
    const { s, planId, pocket, update, feeds } = await lid()
    const before = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === pocket.id,
    )!.inputHash
    await update({ passes: [{ type: 'raster', feeds }] })
    const after = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === pocket.id,
    )!.inputHash
    expect(after).toBe(before)
  })

  it('a flat end mill is refused; a raster stays at its depth with min 100 %', async () => {
    const { s, planId, pocket, update, feeds, toolpath, flatId } = await lid()
    const r = await s.d.dispatch(
      'plan.operation.update',
      {
        planId,
        planOperationId: pocket.id,
        passes: [{ type: 'raster', tool: flatId, feeds }],
      },
      uiSource(),
    )
    expect(r.isErr()).toBe(true)
    expect(JSON.stringify(r.unwrapErr())).toContain('decorTool')
    await update({ passes: [{ type: 'raster', params: { depthMax: '0.3' }, feeds }] })
    const z = cutZ(
      toolpath(decorPlanOperationId(s.plan(planId).setups[0]!.operations[0]!.id, 'raster')),
    )
    for (const v of z) expect(v).toBeCloseTo(-8.3, 9)
  })

  it('a depth into the material below the floor is an error finding', async () => {
    const { s, planId, pocket, update, feeds, warnings } = await lid()
    // 12 thick, 8 deep: 4 below; the skin of 0.5 mm leaves 3.5
    await update({ passes: [{ type: 'texture', params: { depthMax: '3.8' }, feeds }] })
    const w = warnings().filter((x) => x.planOperationId === pocket.id)
    expect(w.some((x) => x.rule === 'decorThrough' && x.severity === 'error')).toBe(true)
    expect(s.plan(planId)).toBeDefined()
  })
})

describe('decorative passes 2 (PW15)', () => {
  it('a spiral and a radial: the auto ball, within the floor’s depth band', async () => {
    const { s, planId, pocket, update, feeds, toolpath } = await lid()
    await update({
      passes: [
        { type: 'spiral', feeds },
        { type: 'radial', feeds },
      ],
    })
    for (const type of ['spiral', 'radial'] as const) {
      const z = cutZ(toolpath(decorPlanOperationId(pocket.id, type)))
      expect(z.length).toBeGreaterThan(20)
      const max = type === 'spiral' ? 0.3 : 0.4
      expect(Math.min(...z)).toBeGreaterThanOrEqual(-8 - max - 1e-9)
      expect(Math.max(...z)).toBeLessThanOrEqual(-8 + 1e-9)
    }
    const plan = s.plan(planId)
    const spiral = plan.setups[0]!.passes.find((p) => p.type === 'spiral')!
    const copy = plan.snapshots.find((x) => x.id === spiral.tool)!
    expect((copy.values as { name: string }).name).toBe('Ball 6')
  })

  it('DF1359: a plan that has a perlée pass keeps it: 12 mm spots 6 mm apart at 0.1 mm', async () => {
    const { s, planId, pocket, update, feeds } = await lid()
    await update({ passes: [{ type: 'radial', feeds }] })
    // the file of a plan from before: the pass a perlée one with the pocket's flat end mill
    const doc = JSON.parse(JSON.stringify(s.d.doc)) as ProjectDoc
    const old = doc.plans[planId]!.setups[0]!.passes.find((p) => p.type === 'radial')!
    Object.assign(old, { type: 'perlee', id: `${pocket.id}.perlee`, params: {}, tool: pocket.tool })
    const services = { workers: inProcessWorkers, library: s.library, region2d: port }
    const d = createDispatcher({
      registry: expectOk(createAppRegistry()),
      doc,
      ids: fakeIds(),
      clock: fakeClock(0),
      services,
    })
    const run = async (name: string, args: object) =>
      expectOk(await d.dispatch(name, args, uiSource()))
    const id = decorPlanOperationId(pocket.id, 'perlee')
    const strategy = () =>
      (
        expectOk(d.query('plan.operation.list', { planId }, uiSource())).value as {
          operations: { id: string; strategy: Record<string, unknown> }[]
        }
      ).operations.find((o) => o.id === id)?.strategy
    expect(strategy()).toMatchObject({ spot: 12, pitch: 6, depthMax: 0.1 })
    const input = expectOk(planOperationInputs(d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === id,
    )!
    const request = expectOk(toGeneratorInputs(input, port)) as SingleRequest
    const tp = expectOk(generateRequest(request, undefined, () => Ok(port)))
    for (const z of cutZ(tp)) expect(z).toBeCloseTo(-8.1, 9)
    // its values can still be edited, and a change of the design leaves it there
    const at = { planId, planOperationId: pocket.id }
    await run('plan.operation.update', {
      ...at,
      passes: [{ type: 'perlee', params: { spot: '10' } }],
    })
    await run('design.pocket.update', {
      partId: s.partId,
      operationId: pocket.designOperationIds[0],
      depth: '7',
    })
    await run('project.apply', {})
    expect(strategy()).toMatchObject({ spot: 10, pitch: 5 })
  })

  it('PW15b: default feeds stay within the machine; the expected rpm clamp is no finding', async () => {
    // aluminium and a ball at 0.3 mm: the calculator wants far more than the spindle's max
    const { s, planId, pocket, update, warnings } = await lid([ball('6')], {
      name: '6061',
      class: 'aluminum',
    })
    await update({ passes: [{ type: 'spiral' }, { type: 'flute' }] })
    const machine = s.plan(planId).machine
    expect(machine).toBeDefined()
    const rows = (
      s.query('plan.operation.list', { planId }) as {
        operations: {
          id: string
          feeds: Record<string, { value: number; source: string; derivation?: { step: string }[] }>
        }[]
      }
    ).operations
    for (const type of ['spiral', 'flute'] as const) {
      const row = rows.find((o) => o.id === decorPlanOperationId(pocket.id, type))!
      expect(row.feeds['spindleSpeed']!.source).toBe('calculator')
      // the fixture machine's spindle tops out at 30000 rpm
      expect(row.feeds['spindleSpeed']!.value).toBeLessThanOrEqual(30000)
    }
    // DF571: the spindle's max is no finding at all (the Why shows the clamp)
    const decorIds = (['spiral', 'flute'] as const).map((t) => decorPlanOperationId(pocket.id, t))
    expect(
      warnings().filter(
        (w) => decorIds.includes(w.planOperationId ?? '') && w.message.includes('maximum'),
      ),
    ).toEqual([])
  })

  it('a spiral refuses a flat end mill; a fluting built-in preset sets its size and feeds', async () => {
    const { s, planId, pocket, update, feeds, toolpath, flatId } = await lid()
    const r = await s.d.dispatch(
      'plan.operation.update',
      { planId, planOperationId: pocket.id, passes: [{ type: 'spiral', tool: flatId, feeds }] },
      uiSource(),
    )
    expect(r.isErr()).toBe(true)
    expect(JSON.stringify(r.unwrapErr())).toContain('decorTool')
    await update({ passes: [{ type: 'flute' }] })
    const flute = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'flute')!
    await update({ passes: [{ id: flute.id, feeds: { preset: 'builtin-flute-ball-6-hardwood' } }] })
    const after = s.plan(planId).setups[0]!.passes.find((p) => p.type === 'flute')!
    expect(after.feeds?.preset?.name).toBe('Fluting 8 × 2 mm · Hardwood · ball 1/4"')
    expect(after.params).toMatchObject({
      pitch: { source: '8 mm' },
      depthMax: { source: '2 mm' },
      ramp: { source: '12 mm' },
    })
    const tp = toolpath(decorPlanOperationId(pocket.id, 'flute'))
    expect(Math.min(...cutZ(tp))).toBeCloseTo(-10, 9)
    // the preset's feeds reach the fluting's own operation
    const feed = tp.passes
      .flatMap((p) => p.moves)
      .find((m) => m.kind === 'line' && m.role === 'cut')
    expect(feed?.kind === 'line' ? feed.feed : 0).toBeGreaterThan(0)
  })
})
