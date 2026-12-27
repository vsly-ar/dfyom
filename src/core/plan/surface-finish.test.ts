// DF1359: a surface finish in the plan: one pass with a tool of the plan, after the cuts and before
// the one that frees the part, read off the exported program.
// Doc: docs/modes/surface-finish.md#plan
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { machiningDTO } from './passes/roughing'
import { Field, motions, rect, SHEET, skinSheet, type SkinSheet } from './skin.fixture'

const DEPTH = 0.05

const add = (s: SkinSheet, kind: string, args: object) =>
  s.run(`design.${kind}.${kind === 'plane' ? 'set' : 'add'}`, { partId: s.partId, ...args })
const stored = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.operations)
const passes = (s: SkinSheet) => s.plan(s.planId).setups.flatMap((v) => v.passes)
const finishPass = (s: SkinSheet) => passes(s).find((p) => p.type === 'perlee')!
/** The diameter (mm) of the finish's tool. */
const diameter = (s: SkinSheet): number => {
  const copy = s.plan(s.planId).snapshots.find((x) => x.id === finishPass(s).tool)
  return copy?.kind === 'tool' ? Number.parseFloat(copy.values.diameter.source) : Number.NaN
}
const finishId = (s: SkinSheet) => finishPass(s).targets[0]!.op
const edit = (s: SkinSheet, pass: object) =>
  s.run('plan.operation.update', {
    planId: s.planId,
    planOperationId: finishId(s),
    passes: [pass],
  })
/** What each stored operation cuts, in the program's order. */
const order = (s: SkinSheet) =>
  passes(s)
    .flatMap((p) => p.targets.map((t) => t.op))
    .map((id) => stored(s).find((o) => o.id === id)!.designOperationIds[0])
    .filter((id, i, all) => all.indexOf(id) === i)
/** The feed moves of the program that go below `surface` to the spots' depth. */
async function spots(s: SkinSheet, surface = 0, depth = DEPTH) {
  const { lines } = await s.program()
  return motions(lines).filter(
    (m) => !m.rapid && Math.abs(m.points.at(-1)![2] - (surface - depth)) < 1e-6,
  )
}

describe('a surface finish in the plan', () => {
  it('has one pass with an end mill of the plan, cut as it is by default', async () => {
    const s = await skinSheet()
    await add(s, 'facing', { depth: '0.5 mm' })
    await add(s, 'surfaceFinish', { on: 'facing1.floor' })
    await s.planIt()
    const op = stored(s).find((o) => o.id === finishId(s))!
    expect(op.tool).toBeUndefined()
    // the face's own tool, so no tool change
    expect(finishPass(s).tool).toBe(stored(s)[0]!.tool)
    expect(s.findings().filter((w) => w.severity === 'error')).toEqual([])
    const view = machiningDTO(s.plan(s.planId)).setups.flatMap((v) => v.operations)
    expect(view.map((o) => o.id)).toEqual([stored(s)[0]!.id, `${op.id}_perlee`])
    const D = diameter(s)
    const row = (
      s.query('plan.operation.list', { planId: s.planId }) as {
        operations: { id: string; kind: string; strategy: Record<string, number> }[]
      }
    ).operations.find((o) => o.id === `${op.id}_perlee`)!
    expect(row).toMatchObject({
      kind: 'surfaceFinish',
      strategy: { depthMax: DEPTH, spot: 2 * D, pitch: D },
    })
    // every spot at 0.05 mm under the face, over all of it
    const field = new Field(1)
    for (const m of await spots(s, -0.5)) field.cut(m, D / 2)
    const done = [...field.z].filter((z) => Math.abs(z + 0.5 + DEPTH) < 1e-6).length
    expect(Math.min(...field.z)).toBeCloseTo(-0.55, 6)
    expect(done / field.z.length).toBeGreaterThan(0.97)
  })

  it('comes after every cut of its setup and before the one that frees the part', async () => {
    const s = await skinSheet()
    await add(s, 'surfaceFinish', {})
    await s.outline([100, 60], 150, 90, { skin: null })
    await add(s, 'pocket', { shape: rect([60, 60], 30, 30), depth: '2 mm' })
    await add(s, 'pocket', { shape: rect([140, 60], 30, 30), depth: '3 mm' })
    await s.planIt()
    expect(order(s)).toEqual(['pocket1', 'pocket2', 'finish1', 'profile1'])
    expect(s.findings('plan.order')).toEqual([])
    expect(s.findings('plan.loosePiece')).toEqual([])
    // a cut added later goes before it too
    await add(s, 'pocket', { shape: rect([100, 60], 20, 20), depth: '1 mm' })
    await s.run('project.apply', {})
    await s.run('plan.rebuild', { planId: s.planId })
    expect(order(s).slice(-2)).toEqual(['finish1', 'profile1'])
  })

  it('keeps clear of the walls of the floor it stands on, by the fillet too', async () => {
    const s = await skinSheet()
    await s.run('library.tool.add', {
      values: {
        name: 'Bull 6 R1',
        type: 'bullNoseEndMill',
        diameter: '6 mm',
        cornerRadius: '1 mm',
        fluteLength: '20 mm',
        overallLength: '50 mm',
        fluteCount: '2',
        toolMaterial: 'carbide',
        presets: [],
      },
    })
    await add(s, 'pocket', {
      shape: { ...rect([100, 60], 80, 60), cornerRadius: '5 mm' },
      depth: '2 mm',
      floorRadius: '1 mm',
    })
    await add(s, 'surfaceFinish', { on: 'pocket1.floor' })
    await s.planIt()
    const R = diameter(s) / 2
    const xy = (await spots(s, -2)).flatMap((m) => m.points)
    expect(xy.length).toBeGreaterThan(50)
    const x = xy.map((p) => p[0])
    const y = xy.map((p) => p[1])
    expect(Math.min(...x)).toBeCloseTo(60 + R + 1, 1)
    expect(Math.max(...x)).toBeLessThanOrEqual(140 - R - 1 + 1e-3)
    expect(Math.min(...y)).toBeGreaterThanOrEqual(30 + R + 1 - 1e-3)
    expect(Math.max(...y)).toBeLessThanOrEqual(90 - R - 1 + 1e-3)
  })

  it('stays inside a shape, up to its edge', async () => {
    const s = await skinSheet()
    await add(s, 'surfaceFinish', {
      shape: { kind: 'circle', center: ['100 mm', '60 mm'], diameter: '50 mm' },
    })
    await s.planIt()
    const R = diameter(s) / 2
    const far = (await spots(s)).flatMap((m) =>
      m.points.map((p) => Math.hypot(p[0] - 100, p[1] - 60) + R),
    )
    expect(Math.max(...far)).toBeLessThanOrEqual(25 + 0.02)
    expect(Math.max(...far)).toBeGreaterThan(24.5)
  })

  it('covers its clones too, each up to its edge and nothing between them', async () => {
    const s = await skinSheet()
    await add(s, 'surfaceFinish', {
      shape: { kind: 'circle', center: ['50 mm', '60 mm'], diameter: '40 mm' },
    })
    await add(s, 'clones', {
      source: { operationIds: ['finish1'] },
      rows: [{ kind: 'offset', count: 1, du: '100', dv: '0' }],
    })
    await s.planIt()
    const R = diameter(s) / 2
    const at = (await spots(s)).flatMap((m) => m.points)
    for (const x of [50, 150]) {
      const far = at
        .filter((p) => Math.abs(p[0] - x) < 50)
        .map((p) => Math.hypot(p[0] - x, p[1] - 60) + R)
      expect(Math.max(...far)).toBeLessThanOrEqual(20 + 0.02)
      expect(Math.max(...far)).toBeGreaterThan(19)
    }
  })

  it('lies on a user plane where the design puts it', async () => {
    const s = await skinSheet({
      stock: { length: '60 mm', width: '40 mm', thickness: '20 mm' },
    })
    await add(s, 'plane', { hinge: 'vMin', angle: '10°' })
    await add(s, 'facing', { on: 'plane1', depth: '0' })
    await add(s, 'surfaceFinish', {
      on: 'plane1',
      shape: { kind: 'circle', center: ['30 mm', '20 mm'], diameter: '30 mm' },
    })
    await s.planIt()
    const R = diameter(s) / 2
    // the setup's zero is its stock corner, the plane's origin
    const far = (await spots(s)).flatMap((m) =>
      m.points.map((p) => Math.hypot(p[0] - 30, p[1] - 20) + R),
    )
    expect(Math.max(...far)).toBeLessThanOrEqual(15 + 0.02)
    expect(Math.max(...far)).toBeGreaterThan(14)
  })

  it('keeps clear of a clamp by the tool’s whole width and the margin', async () => {
    const s = await skinSheet()
    await add(s, 'surfaceFinish', {})
    await s.planIt()
    // on the left edge, 20 mm over the face, 20 mm wide at the middle
    const clamp = { edge: 'uMin', at: '60', grip: '20', width: '20', reach: '18', top: '12' }
    await s.run('plan.workholding.set', {
      planId: s.planId,
      setupId: s.plan(s.planId).setups[0]!.id,
      items: [{ kind: 'toeClamp', ...clamp }],
      margin: '2',
    })
    const R = diameter(s) / 2
    const gaps = (await spots(s)).flatMap((m) =>
      m.points.map((p) =>
        Math.hypot(Math.max(p[0] - 20, 0), Math.max(Math.abs(p[1] - 60) - 10, 0)),
      ),
    )
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(R + 2 - 0.02)
    expect(s.findings().filter((w) => w.severity === 'error')).toEqual([])
    // the bare strip is named, under it with the margin
    expect(s.findings('plan.workholding.unmachined')).toHaveLength(1)
    // and goes up to it
    expect(Math.min(...gaps)).toBeLessThan(R + 2 + 2 * R)
  })

  it('a spot as wide as the tool is one print: down and up, no swirl', async () => {
    const s = await skinSheet()
    await add(s, 'surfaceFinish', { shape: rect([100, 60], 40, 30) })
    await s.planIt()
    const D = diameter(s)
    await edit(s, { params: { spot: `${D} mm`, pitch: `${D} mm` } })
    const cut = await spots(s)
    // the sheet under them is marked, spot by spot
    expect(cut.length).toBeGreaterThan(10)
    for (const m of cut) {
      const [a, b] = [m.points[0]!, m.points.at(-1)!]
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(0, 6)
    }
    const field = new Field(0.5, SHEET)
    expect(cut.reduce((n, m) => n + field.cut(m, D / 2), 0)).toBeGreaterThan(1000)
  })

  it('keeps its one pass; its tool can change, and Auto brings the plan’s back', async () => {
    const s = await skinSheet()
    await add(s, 'facing', { depth: '0.5 mm' })
    await add(s, 'surfaceFinish', { on: 'facing1.floor' })
    await s.planIt()
    const auto = finishPass(s).tool
    for (const pass of [{ remove: true }, { enabled: false }, { type: 'perlee', remove: true }]) {
      const r = await s.d.dispatch(
        'plan.operation.update' as never,
        {
          planId: s.planId,
          planOperationId: finishId(s),
          passes: [pass],
        } as never,
        uiSource(),
      )
      expect(expectErrCode(r, 'plan.pass').issues.map((i) => i.rule)).toEqual(['lastCut'])
    }
    await edit(s, { type: 'perlee', params: { depthMax: '0.08 mm' }, tool: null })
    expect(finishPass(s)).toMatchObject({ tool: auto, params: { depthMax: { source: '0.08 mm' } } })
  })
})

it('Perlée is no pass to add to a facing or a pocket any more', async () => {
  const s = await skinSheet()
  await add(s, 'facing', { depth: '0.5 mm' })
  await s.planIt()
  const r = await s.d.dispatch(
    'plan.operation.update' as never,
    {
      planId: s.planId,
      planOperationId: stored(s)[0]!.id,
      passes: [{ type: 'perlee' }],
    } as never,
    uiSource(),
  )
  expect(expectErrCode(r, 'plan.pass').issues.map((i) => i.rule)).toEqual(['notForOperation'])
})
