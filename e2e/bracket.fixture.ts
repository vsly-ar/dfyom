// A synthetic bracket with its plan for the 3D view's e2e tests (hardening DF1124, DF1125): a
// roughed pocket, a cloned hole, the outline with tabs and an edge break of the pocket's rim and
// the outline's edge; `bottom`: a facing from below too, so the plan has two setups.
import type { Page } from '@playwright/test'
import type { CallReply, PreloadApi } from '../src/shared/preload-api'
import { expect } from './app.fixture'

export async function bridgeCall<T>(page: Page, name: string, args: object = {}): Promise<T> {
  // runs in the renderer; this tsconfig has no DOM lib, hence `globalThis`
  const r = await page.evaluate(
    ([n, a]) => (globalThis as unknown as { dfyom: PreloadApi }).dfyom.call(n, a),
    [name, args] as const,
  )
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as Extract<CallReply, { ok: true }>).value as T
}

export async function bracketPlan(
  page: Page,
  { bottom = false }: { bottom?: boolean } = {},
): Promise<{ planId: string; partId: string }> {
  const call = <T>(name: string, args: object = {}) => bridgeCall<T>(page, name, args)
  const stock = await call<{ id: string }>('library.stock.add', {
    values: {
      name: 'Plate',
      shape: 'block',
      length: '120',
      width: '80',
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const mill = { fluteLength: '25', overallLength: '60', fluteCount: '2', toolMaterial: 'carbide' }
  for (const values of [
    { ...mill, name: 'Flat 6', type: 'flatEndMill', diameter: '6' },
    { ...mill, name: 'Flat 3', type: 'flatEndMill', diameter: '3' },
    {
      name: 'Drill 6',
      type: 'drill',
      diameter: '6',
      fluteLength: '40',
      overallLength: '80',
      fluteCount: '2',
      pointAngle: '118',
      presets: [
        {
          name: 'Alu drill',
          materialClass: 'aluminum',
          spindleSpeed: '8000',
          feedRate: '150',
          plungeRate: '150',
        },
      ],
    },
    { ...mill, name: 'V-bit 90° × 6', type: 'chamferMill', diameter: '6', angle: '90' },
  ])
    await call('library.tool.add', { values })
  const machine = await call<{ id: string }>('library.machine.add', {
    values: {
      name: 'Router',
      controller: 'grbl',
      travel: { x: '300', y: '200', z: '80' },
      maxFeedRate: { x: '3000', y: '3000', z: '1000' },
      spindle: { control: 'gcode', maxSpeed: '24000', minSpeed: '8000', power: '800' },
      programUnits: 'mm',
      toolChanger: 'none',
    },
  })
  await call('project.create', { name: 'Bracket', unitSystem: 'mm' })
  const { partId } = await call<{ partId: string }>('design.part.add', {
    name: 'Bracket',
    stockLibraryItemId: stock.id,
  })
  if (bottom) await call('design.facing.add', { partId, on: 'stock.bottom', depth: '1' })
  await call('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '50',
      width: '30',
      cornerRadius: '5',
    },
    depth: '7',
  })
  await call('design.hole.add', { partId, center: ['24', '20'], diameter: '6' })
  await call('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'offset', count: 1, du: '72', dv: '0' }],
  })
  await call('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['60', '40'],
      length: '100',
      width: '60',
      cornerRadius: '6',
    },
    slotWidth: '6',
    tabs: { count: '4', width: '8', thickness: '3' },
  })
  await call('design.edgeBreak.add', {
    partId,
    width: '1.5',
    targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'profile1' }],
  })
  await call('project.apply', {})
  const { planId } = await call<{ planId: string }>('plan.create', {
    partId,
    machineLibraryItemId: machine.id,
  })
  const { plan } = await call<{
    plan: { setups: { operations: { id: string; designOperationIds: string[] }[] }[] }
  }>('plan.get', { planId })
  const pocket = plan.setups
    .flatMap((s) => s.operations)
    .find((o) => o.designOperationIds.includes('pocket1'))!
  await call('plan.operation.update', {
    planId,
    planOperationId: pocket.id,
    passes: [{ type: 'rough' }],
  })
  return { planId, partId }
}
