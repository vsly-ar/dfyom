// A through Cut along closed shapes in Plan (DF1198 LC-2, engraved-patterns.md § Line for cutting): the
// machining order (a freeing cut: last, but before the outline round it), the findings of another
// order, and the piece it cuts out that nothing holds.
// Doc: docs/modes/engraved-patterns.md#implementation-lc-2
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { PlanWarning } from './checks'
import { PLATE, userTools } from './line-through.fixture'
import { opsOf, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

async function setup() {
  const s = await planSetup({ part: false, services: { region2d }, stock: PLATE })
  const { flat } = await userTools(s)
  const square = async (size: string) =>
    (
      (await s.run('design.shape.add', {
        partId: s.partId,
        items: [{ kind: 'rectangle', center: ['0', '0'], length: size, width: size }],
      })) as { shapeId: string }
    ).shapeId
  const line = async (shapeId: string, at: readonly [string, string]) => {
    const { operationId } = (await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ shapeId, center: at }],
      depth: 'through',
    })) as { operationId: string }
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId,
      tool: { kind: 'specific', toolLibraryItemId: flat },
    })
    return operationId
  }
  const pocket = (at: readonly [string, string]) =>
    s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: at, length: '10', width: '10' },
      depth: '2',
    })
  const order = (planId: string) => opsOf(s.plan(planId)).map((o) => o.designOperationIds[0])
  const warnings = (planId: string) =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
  return { s, flat, square, line, pocket, order, warnings }
}

describe('a through Cut along closed shapes (DF1198)', () => {
  it('comes after every other cut, the inner one first and an outline round both last', async () => {
    const { s, square, line, pocket, order, warnings } = await setup()
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '50'], length: '80', width: '80' },
      side: 'outside',
      slotWidth: '6.22',
    })
    const outer = await line(await square('50'), ['50', '50'])
    const inner = await line(await square('20'), ['50', '50'])
    await pocket(['50', '50'])
    await pocket(['80', '80'])
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const ids = order(planId)
    expect(new Set(ids.slice(0, 2))).toEqual(new Set(['pocket1', 'pocket2']))
    expect(ids.slice(2)).toEqual([inner, outer, 'profile1'])
    expect(warnings(planId).filter((w) => w.code === 'plan.loosePiece')).toEqual([])

    // the outer cut first: what is inside it may be loose
    const plan = s.plan(planId)
    const byDesign = new Map(opsOf(plan).map((o) => [o.designOperationIds[0], o.id]))
    await s.run('plan.operation.move', {
      planId,
      planOperationId: byDesign.get(outer),
      toIndex: 0,
    })
    const loose = warnings(planId).filter((w) => w.code === 'plan.loosePiece')
    const rules = new Map(loose.map((w) => [w.params?.['operation'], w.rule]))
    expect(rules.get('pocket1')).toBe('profileFirst')
    expect(rules.get(inner)).toBe('profileFirst')
    expect(rules.get('pocket2')).toBe('releaseFirst')
  })

  it('the piece inside is loose without a hold, held by a screw in it', async () => {
    const { s, square, line, warnings } = await setup()
    await line(await square('50'), ['50', '50'])
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    const setupId = s.plan(planId).setups[0]!.id
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'toeClamp', edge: 'vMin', at: '50' }],
    })
    const loose = () => warnings(planId).filter((w) => w.code === 'plan.workholding.partLoose')
    expect(loose()).toMatchObject([{ params: { profile: 'line1', side: 'on' } }])
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'screw', center: ['50', '50'], headDiameter: '8', top: '3' }],
    })
    expect(loose()).toEqual([])
  })
})
