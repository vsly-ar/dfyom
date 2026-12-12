// DF630 (D-df630): plan helpers that caught a 2D-port error as "no result" pass a 2D-library trap
// on instead: the rough pass's tool choice (`roughingTool`: a trap is not "no tool fits") and the
// adaptive widening finding (`widenFindings`: a `plan.trap` finding, not "nothing widened").
// Doc: docs/architecture/shapes.md#traps-of-the-library
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { trappingRegion2d } from '../geometry/2d/testing/trapping'
import { isRegion2dTrap } from '../geometry/2d/traps'
import type { Region2dPort } from '../geometry/2d/port'
import type { PlanWarning } from './checks'
import type { Toolpath } from '../toolpath/model'
import { widenFindings } from './adaptive-widen'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { roughingTool } from './passes/rough-tool'
import { loadPlan } from './plan'
import { opsOf, planSetup } from './plan.fixture'
import { rect } from '../geometry/2d/testing/fixtures'
import { planFaceWaste } from './through'
import { geometry as heldGeometry } from './workholding/held'
import { planZReferences } from './z-reference'

const region2d = nodeRegion2d()

/**
 * A plan of a pocket and an outside profile of a named shape (two rectangles added: the 2D port
 * unions them, so mapping the part calls the library).
 */
async function namedShapes(port: Region2dPort = region2d) {
  const s = await planSetup({ part: false, services: { region2d: port } })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      { kind: 'rectangle', center: ['0', '0'], length: '40', width: '14', cornerRadius: '2' },
      { kind: 'rectangle', center: ['0', '0'], length: '14', width: '30', cornerRadius: '2' },
    ],
  })
  const shape = { kind: 'named', shapeId: 'shape1', center: ['50', '30'] }
  await s.run('design.pocket.add', { partId: s.partId, shape, depth: '6' })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      { kind: 'rectangle', center: ['0', '0'], length: '80', width: '30', cornerRadius: '4' },
      { kind: 'rectangle', center: ['0', '0'], length: '30', width: '50', cornerRadius: '4' },
    ],
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId: 'shape2', center: ['50', '30'] },
    slotWidth: '8',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId }
}

/** A fresh port (its shape caches empty) whose every library call traps. */
const trapping = () => {
  const t = trappingRegion2d()
  t.trapIf(() => true)
  return t
}

describe('DF630: plan helpers pass a 2D-library trap on', () => {
  it('roughingTool: a trap is an error, not "no tool fits"', async () => {
    const { s, planId } = await namedShapes()
    const plan = s.plan(planId)
    const pocket = opsOf(plan).find((o) =>
      o.designOperationIds.some((d) => d.startsWith('pocket')),
    )!
    const c = { tools: [], units: 'mm' as const }
    expect(expectOk(roughingTool(plan, [pocket.id], { ...c, region2d }))).toBeUndefined()
    const t = trapping()
    const err = expectErrCode(
      roughingTool(plan, [pocket.id], { ...c, region2d: t.port }),
      'geometry.evaluation',
    )
    expect(isRegion2dTrap(err)).toBe(true)
    // the shape caches kept no trap's error: once the library recovers, the choice is as before
    t.trapIf(undefined)
    expect(expectOk(roughingTool(plan, [pocket.id], { ...c, region2d: t.port }))).toBeUndefined()
  })

  it('widenFindings: a trap is a plan.trap finding, not "nothing widened"', async () => {
    const { s, planId } = await namedShapes()
    const loaded = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const inputs = expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d))
    const profile = inputs.find((i) => i.kind === 'profile')!
    expect(profile.strategy.kind).toBe('profile')
    const adaptive = {
      ...profile,
      strategy: { ...profile.strategy, clearing: 'adaptive' },
    } as PlanOperationInput
    const fellBack = () => ({ adaptiveFallbacks: ['narrow'] }) as unknown as Toolpath
    expect(
      widenFindings(loaded, [adaptive], fellBack, region2d).filter((w) => w.code === 'plan.trap'),
    ).toEqual([])
    const found = widenFindings(loaded, [adaptive], fellBack, trapping().port)
    expect(found).toEqual([
      expect.objectContaining({
        code: 'plan.trap',
        severity: 'error',
        rule: 'trap',
        planOperationId: profile.planOperationId,
      }),
    ])
  })

  it('plan.warning.list: findings read through a trap are one plan.trap error', async () => {
    const t = trappingRegion2d()
    const { s, planId } = await namedShapes(t.port)
    const clean = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    expect(clean.warnings.filter((w) => w.code === 'plan.trap')).toEqual([])
    t.reset()
    t.trapIf(() => true)
    const read = s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }
    expect(t.calls()).toBeGreaterThan(0)
    expect(read.warnings).toEqual([
      expect.objectContaining({ code: 'plan.trap', severity: 'error', rule: 'trap' }),
    ])
    // the library recovered: the findings as before
    t.trapIf(undefined)
    expect(s.query('plan.warning.list', { planId })).toEqual(clean)
  })
})

describe('DF631: plan memos keep nothing read through a 2D-library trap', () => {
  it('the part geometry, Z references and face waste of a loaded plan', async () => {
    const { s, planId } = await namedShapes()
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    // a fresh port: its shape and part-geometry caches empty, so the memos' values call it
    const t = trappingRegion2d()
    // the same plan in its own document (a loaded plan is memoised per record)
    const other = await namedShapes()
    const fresh = expectOk(loadPlan(other.s.d.doc, other.planId, 'test'))
    // inside the through profile's bounds, outside its cross: waste (a boolean with the part)
    const probe = expectOk(region2d.normalise([rect(12, 6, 6, 6)]))
    const want = {
      geometry: heldGeometry(fresh, region2d),
      zRefs: planZReferences(fresh, region2d).length,
      waste: planFaceWaste(fresh, '+z', region2d)?.holds(probe),
    }
    expect(want.geometry).not.toBeNull()
    expect(want.zRefs).toBeGreaterThan(0)
    expect(want.waste).toBe(true)
    t.trapIf(() => true)
    expect(heldGeometry(plan, t.port)).toBeNull()
    expect(planZReferences(plan, t.port)).toEqual([])
    expect(t.port.traps()).toBeGreaterThan(0)
    // the library recovered: the same plan reads the values a healthy port gives
    t.trapIf(undefined)
    expect(heldGeometry(plan, t.port)).toEqual(want.geometry)
    expect(planZReferences(plan, t.port).length).toBe(want.zRefs)
    // the face waste the plan keeps (its part region built on the first `holds`)
    const waste = planFaceWaste(plan, '+z', t.port)!
    t.trapIf(() => true)
    expect(waste.holds(probe)).toBe(false)
    t.trapIf(undefined)
    expect(waste.holds(probe)).toBe(true)
  })
})
