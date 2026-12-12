// Hardening DF670: touch off on a surface with cut holes. The touch plate lies across holes smaller
// than half of it (the automatic rule), and a surface the user confirms is accepted with a warning
// when no surface qualifies (the semi-manual fallback).
// Spec: docs/modes/z-reference.md#bridged-touch-off-df670
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { testStock } from '../design/design.fixture'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { libraryInput, machineValues } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { planSetup, type PlanSetup } from './plan.fixture'
import { planZReferences } from './z-reference'

const region2d = nodeRegion2d()

const refs = (s: PlanSetup, planId: string) =>
  planZReferences(expectOk(loadPlan(s.d.doc, planId, 'test')), region2d)

const zFindings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
    (w) => w.code === 'plan.zRef',
  )

/** Hole centres of the grid below: Ø6 (M5/M6 clearance) every 9 mm from (4.5, 4.5). */
const HOLES = Array.from({ length: 11 * 6 }, (_, k) => [
  4.5 + (k % 11) * 9,
  4.5 + Math.floor(k / 11) * 9,
])

/**
 * A 99 × 54 × 20 plate drilled all over with Ø6 holes on a 9 mm grid (a bed plate's M5/M6
 * holes), then a shallow Line with the 6 mm flat end mill: no spot on the top is a tool radius +
 * 1 mm clear of every hole. `probe`: the machine's probe settings (default: none, a Z plate).
 */
async function drilledPlate(
  probe?: object,
): Promise<{ s: PlanSetup; planId: string; line: string }> {
  const s = await planSetup({
    part: false,
    services: { region2d },
    stock: { ...testStock(), length: '99', width: '54' },
  })
  const partId = s.partId
  await s.run('design.drilling.add', { partId, center: ['4.5', '4.5'], diameter: '6' })
  await s.run('design.clones.add', {
    partId,
    source: { operationIds: ['drill1'] },
    rows: [{ kind: 'grid', cols: 11, rows: 6, du: '9', dv: '9' }],
  })
  await s.run('design.line.add', {
    partId,
    paths: [{ segment: { start: ['10', '27'], end: ['80', '27'] } }],
    depth: '0.5',
  })
  await s.run('project.apply', {})
  const machineLibraryItemId =
    probe === undefined
      ? s.machineId
      : (
          (await s.run('library.machine.add', {
            values: { ...libraryInput(machineValues()), name: 'Probe machine', probe },
          })) as { id: string }
        ).id
  const planId = await s.create({ machineLibraryItemId })
  const ops = () => s.plan(planId).setups[0]!.operations
  const of = (design: string) => ops().find((o) => o.designOperationIds.includes(design))!.id
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('drill1'),
    toolLibraryItemId: s.tools.drill6,
  })
  await s.run('plan.tool.assign', {
    planId,
    planOperationId: of('line1'),
    toolLibraryItemId: s.tools.flat6,
  })
  await s.run('plan.operation.move', {
    planId,
    planOperationId: of('line1'),
    toIndex: ops().length - 1,
  })
  // the drill has no presets and no calculator data
  await s.run('plan.operation.update', {
    planId,
    planOperationId: of('drill1'),
    passes: [
      { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
    ],
  })
  return { s, planId, line: of('line1') }
}

describe('bridged touch-off (docs/modes/z-reference.md#bridged-touch-off-df670)', () => {
  it('a top face with M5/M6 holes stays the reference: the plate lies across them', async () => {
    const { s, planId, line } = await drilledPlate()
    const run = refs(s, planId).find((r) => r.planOperationId === line)!
    expect(run.zRef).toMatchObject({ surface: 'stock.top', rule: 'top', bridged: true })
    // the spot is clear of every hole by at least the margin, the plate's middle well inside
    const [x, y] = run.zRef!.at
    const nearest = Math.min(...HOLES.map(([hx, hy]) => Math.hypot(x - hx!, y - hy!)))
    expect(nearest).toBeGreaterThanOrEqual(3 + 1 - 1e-6)
    expect(x).toBeGreaterThanOrEqual(13.5)
    expect(x).toBeLessThanOrEqual(99 - 13.5)
    expect(y).toBeGreaterThanOrEqual(13.5)
    expect(y).toBeLessThanOrEqual(54 - 13.5)
    // an info, not an error: the setup exports
    const fs = zFindings(s, planId).filter((w) => w.planOperationId === line)
    expect(fs.map((w) => [w.rule, w.severity])).toEqual([['bridged', 'info']])
    expect(fs[0]!.message).toMatch(/touch plate across cut holes/)
    // nothing to confirm: no pickable list
    expect(run.pickable).toEqual([])
  })

  it('a bit or 3D probe touching the surface itself bridges nothing: no surface, an error', async () => {
    const { s, planId, line } = await drilledPlate({ kind: 'tool' })
    const run = refs(s, planId).find((r) => r.planOperationId === line)!
    expect(run.zRef).toBeUndefined()
    expect(zFindings(s, planId).map((w) => [w.rule, w.severity])).toEqual([['none', 'error']])
    // the surfaces to choose from: the drilled top, with a suggested spot and its patch
    expect(run.pickable).toHaveLength(1)
    expect(run.pickable[0]).toMatchObject({ surface: 'stock.top', eligible: false, top: true })
    expect(run.pickable[0]!.patch[0]!.holes.length).toBe(HOLES.length)
  })

  it('a pocket larger than half the plate is no hole to bridge', async () => {
    const s = await planSetup({ part: false, services: { region2d } })
    const partId = s.partId
    await s.run('design.pocket.add', {
      partId,
      on: 'stock.top',
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '94',
        width: '54',
        cornerRadius: '3',
      },
      depth: '3',
      floorRadius: '0',
    })
    await s.run('design.line.add', {
      partId,
      paths: [{ segment: { start: ['20', '30'], end: ['80', '30'] } }],
      depth: '0.5',
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ops = () => s.plan(planId).setups[0]!.operations
    const of = (d: string) => ops().find((o) => o.designOperationIds.includes(d))!.id
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: of('pocket1'),
      toolLibraryItemId: s.tools.flat6,
    })
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: of('line1'),
      toolLibraryItemId: s.tools.flat4,
    })
    await s.run('plan.operation.move', { planId, planOperationId: of('line1'), toIndex: 1 })
    const run = refs(s, planId).find((r) => r.planOperationId === of('line1'))!
    // the 3 mm rim left of the top is no patch, and the pocket is not bridged
    expect(run.candidates.map((c) => [c.surface, c.bridged])).toEqual([['pocket1.floor', false]])
    expect(run.zRef).toMatchObject({ surface: 'pocket1.floor', rule: 'largest' })
  })
})

describe('confirmed choice (zRef.manual)', () => {
  it('turns the none error into a warning on the surface the user confirms', async () => {
    const { s, planId, line } = await drilledPlate({ kind: 'tool' })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: line,
      zRef: { surface: 'stock.top', at: ['45', '27'], manual: true },
    })
    expect(s.plan(planId).setups[0]!.operations.find((o) => o.id === line)!.zRef).toEqual({
      surface: 'stock.top',
      at: [45, 27],
      manual: true,
    })
    const run = refs(s, planId).find((r) => r.planOperationId === line)!
    expect(run.zRef).toMatchObject({
      surface: 'stock.top',
      at: [45, 27],
      chosen: true,
      manual: true,
    })
    const [w] = zFindings(s, planId)
    expect(w).toMatchObject({ severity: 'warning', rule: 'manual', params: { over: 0 } })
    expect(w!.message).toMatch(/as you chose, close to cuts/)
    // the viewport may drag it anywhere on the surface, holes included
    expect(run.outline!.spotArea[0]!.holes).toEqual([])
    // no error left: the setup exports, touching off there
    const e = expectOk(
      await exportPlan(s.d.doc, planId, {
        workers: createInProcessWorkers(),
        toolpaths: createToolpathCache(),
        region2d,
      }),
    )
    expect(e.text).toContain('X45 Y27')
  })

  it('warns clearly when the spot lies over a cut; moving the spot keeps the confirmation', async () => {
    const { s, planId, line } = await drilledPlate({ kind: 'tool' })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: line,
      zRef: { surface: 'stock.top', at: ['49.5', '31.5'], manual: true },
    })
    const [w] = zFindings(s, planId)
    expect(w).toMatchObject({ severity: 'warning', rule: 'manual', params: { over: 1 } })
    expect(w!.message).toMatch(/over a cut in the top face/)
    // the viewport's drag sends the surface and spot only
    await s.run('plan.operation.update', {
      planId,
      planOperationId: line,
      zRef: { surface: 'stock.top', at: ['45', '27'] },
    })
    expect(refs(s, planId).find((r) => r.planOperationId === line)!.zRef!.manual).toBe(true)
    // manual: false withdraws it: the error is back
    await s.run('plan.operation.update', {
      planId,
      planOperationId: line,
      zRef: { surface: 'stock.top', at: ['45', '27'], manual: false },
    })
    expect(zFindings(s, planId).map((x) => x.rule)).toEqual(['cutAway'])
  })

  it('a confirmed spot DFYOM accepts anyway needs no warning', async () => {
    const { s, planId, line } = await drilledPlate()
    const at = refs(s, planId).find((r) => r.planOperationId === line)!.zRef!.at
    await s.run('plan.operation.update', {
      planId,
      planOperationId: line,
      zRef: { surface: 'stock.top', at: [`${at[0]}`, `${at[1]}`], manual: true },
    })
    expect(zFindings(s, planId).map((x) => x.rule)).toEqual(['bridged'])
  })
})
