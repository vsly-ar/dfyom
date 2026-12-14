// @module-tag heavy
// Adaptive clearing AC7b (ACQ13, docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes)
// through the plan: R4's lid outline (a plus of 56 × 20 and 20 × 36) cut through 12 mm walnut on a
// 120 × 90 stock as an outside profile (7 mm slot, four tabs, Ø 3 owner) with a Ø 6 roughing set to
// adaptive. Its slot widens into the offcut: the request carries the band and names nothing kept;
// the roughing clears it adaptively; against the truth (the swept heightmaps) the part and the
// owner's slot end exactly as after the offset roughing, nothing is cut past the band; the
// workholding check passes. A toe clamp in the offcut that leaves the tool too little room: the
// roughing takes its offset passes and `plan.adaptiveWiden` names the clamp. The offset roughing's
// inputs are as before (no keep-out, no band).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput } from '../library/library.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { RegionProfileInput } from '../toolpath/region-profile'
import type { Toolpath } from '../toolpath/model'
import type { SingleRequest } from '../toolpath/request'
import { endMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import { WIDEN_SHARE } from '../toolpath/widen-slot'
import type { PlanWarning } from './checks'
import { planOperationInputs } from './inputs'
import { cutterGaps } from './pin-holes.testing'
import { loadPlan } from './plan'
import { addRoughPass, flat6, planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()
const SIZE = { length: 120, width: 90 }

/** The lid outline in the middle of the 120 × 90 walnut, roughed by a Ø 6; adaptive or offset. */
async function lid(adaptive: boolean, items?: object[], pin?: 'aligned' | 'unused') {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({
    part: false,
    services: svc,
    stock: {
      name: 'Walnut',
      shape: 'block' as const,
      length: String(SIZE.length),
      width: String(SIZE.width),
      thickness: '12',
      material: { name: 'Walnut', class: 'hardwood' as const },
    },
  })
  const flat3 = (
    (await s.run('library.tool.add', {
      values: libraryInput({
        ...flat6(),
        name: 'Flat 3',
        diameter: len('3'),
        fluteLength: len('15'),
        presets: [],
      }),
    })) as { id: string }
  ).id
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [
      { kind: 'rectangle', center: ['0', '0'], length: '56', width: '20', cornerRadius: '0' },
      { kind: 'rectangle', center: ['0', '0'], length: '20', width: '36', cornerRadius: '0' },
    ],
  })
  await s.run('design.profile.add', {
    partId: s.partId,
    shape: { kind: 'named', shapeId: 'shape1', center: ['60', '45'] },
    side: 'outside',
    slotWidth: '7',
  })
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'profile1',
    tool: { kind: 'specific', toolLibraryItemId: flat3 },
  })
  // a Bottom setup before the Top, which drills the dowel's hole
  if (pin !== undefined)
    await s.run('design.facing.add', { partId: s.partId, on: 'stock.bottom', depth: '0.5' })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const owner = s.plan(planId).setups.at(-1)!.operations[0]!.id
  if (pin !== undefined) {
    const [bottom, top] = s.plan(planId).setups
    const r = (await s.run('plan.aid.set', {
      planId,
      setupId: bottom!.id,
      ...(pin === 'aligned' ? { forSetupId: top!.id } : {}),
      aid: { kind: 'registrationHole', center: ['60', '14'], diameter: '6' },
    })) as { planOperationIds: string[] }
    await s.run('plan.operation.update', {
      planId,
      planOperationId: r.planOperationIds[0]!,
      passes: [
        { feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } } },
      ],
    })
  }
  const rough = await addRoughPass(s, planId, [owner], true)
  if (adaptive)
    await s.run('plan.operation.update', {
      planId,
      planOperationId: owner,
      passes: [{ id: rough, params: { clearing: 'adaptive' } }],
    })
  if (items !== undefined)
    await s.run('plan.workholding.set', {
      planId,
      setupId: s.plan(planId).setups[0]!.id,
      items,
    })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const ops = loadPlan(s.d.doc, planId, 'test').unwrap().operations
  const paths = ops.map(
    (x) =>
      (s.query('plan.toolpath.get', { planId, planOperationId: x.id }) as { toolpath: Toolpath })
        .toolpath,
  )
  const inputs = expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d))
  const requests = inputs.map((i) => expectOk(toGeneratorInputs(i, region2d)) as SingleRequest)
  const warnings = (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] })
    .warnings
  return { s, planId, ops, paths, inputs, requests, warnings }
}

/** The part (the plus) as a region, in the stock's frame. */
const PART = region2d
  .union(
    region2d.normalise([rect(32, 35, 56, 20, 0)]).unwrap(),
    region2d.normalise([rect(50, 27, 20, 36, 0)]).unwrap(),
  )
  .unwrap()

/** The heights the roughing (Ø 6) and the owner (Ø 3) leave, on a 0.1 mm grid. */
function heights(paths: readonly Toolpath[]): Heightmap {
  const h = new Heightmap(SIZE.length, SIZE.width, 0.1)
  h.sweep(endMill(6), paths[0]!, 0.1)
  h.sweep(endMill(3), paths[1]!, 0.1)
  return h
}

describe('AC7b: a widened adaptive roughing slot in the plan', () => {
  it('widens, clears adaptively, and leaves the part and its slot as the offset roughing does', async () => {
    const offset = await lid(false)
    const wide = await lid(true)
    // the offset roughing's request: no band, no keep-out (its inputs as before AC7b)
    expect(offset.requests[0]!.widen).toBeUndefined()
    expect(offset.inputs[0]!.keepOut).toBeUndefined()
    expect(offset.inputs[0]!.widenAids).toBeUndefined()
    const r = wide.requests[0]!
    expect(r.widen).toEqual({ kept: [] })
    expect((r.inputs[0] as RegionProfileInput).operation.widened).toBeDefined()
    // the owner (rest machining) is the same request either way
    expect(wide.requests[1]).toEqual(offset.requests[1])
    const [roughTp] = wide.paths as [Toolpath, Toolpath]
    expect(roughTp.adaptiveFallbacks).toBeUndefined()
    expect(roughTp.passes.every((p) => p.kind === 'rough')).toBe(true)
    expect(wide.warnings.filter((w) => w.code === 'plan.adaptiveWiden')).toEqual([])
    expect(wide.warnings.filter((w) => w.severity === 'error')).toEqual([])
    // the truth: the part and the owner's slot (less a cell at its far edge) end alike; nothing
    // is cut past the band (2.2 D + the wall, + the wall the band carries, + a cell)
    const a = heights(offset.paths)
    const b = heights(wide.paths)
    const kept = region2d.offset(PART, -(7 - 0.15)).unwrap()
    const beyond = region2d.offset(PART, -(WIDEN_SHARE * 6 + 0.5 + 0.5 + 0.15)).unwrap()
    const ring = region2d
      .difference(region2d.offset(PART, -12).unwrap(), region2d.offset(PART, -11).unwrap())
      .unwrap()
    let differ = 0
    let past = 0
    let deep = 0
    for (let j = 0; j < a.ny; j++)
      for (let i = 0; i < a.nx; i++) {
        const p = a.center(i, j)
        const k = j * a.nx + i
        if (region2d.contains(kept, p) && Math.abs(a.z[k]! - b.z[k]!) > 0.02) differ++
        if (!region2d.contains(beyond, p) && b.z[k]! < -1e-6) past++
        // the widened band is cut down to the roughing's floor past the slot
        if (region2d.contains(ring, p) && b.z[k]! < -9) deep++
      }
    expect(differ).toBe(0)
    expect(past).toBe(0)
    expect(deep).toBeGreaterThan(0)
  }, 240_000)

  it('a clamp leaving too little room: the offset passes and a finding naming it', async () => {
    // a toe clamp on the front edge under the plus's long bar, its grip to 17.5 mm: with its 2 mm margin it reaches the roughing slot's own band (7 mm + the 0.5 mm wall from the part's edge at 27 mm)
    const clamp = { kind: 'toeClamp', name: 'Toe clamp 1', edge: 'vMin', at: '60', grip: '17.5' }
    const wide = await lid(true, [clamp])
    const r = wide.requests[0]!
    expect(r.widen?.kept.map((k) => k.kind)).toEqual(['item'])
    expect(wide.inputs[0]!.keepOut).toBeDefined()
    const [roughTp] = wide.paths as [Toolpath, Toolpath]
    expect(roughTp.adaptiveFallbacks).toBeDefined()
    const found = wide.warnings.filter((w) => w.code === 'plan.adaptiveWiden')
    expect(found).toHaveLength(1)
    expect(found[0]!.severity).toBe('warning')
    expect(found[0]!.message).toContain('Toe clamp 1')
    expect(found[0]!.message).toContain('offset passes')
    // the clamp is never cut
    expect(
      wide.warnings.filter((w) => w.code === 'plan.workholding.collision' && w.rule === 'cut'),
    ).toEqual([])
  }, 240_000)

  it('keeps out of a dowel standing in a hole an earlier setup drilled (DF812)', async () => {
    const roughing = (l: Awaited<ReturnType<typeof lid>>) =>
      l.requests.findIndex((r) => r.widen !== undefined)
    const free = await lid(true, undefined, 'unused')
    expect(free.requests[roughing(free)]!.widen).toEqual({ kept: [] })
    const wide = await lid(true, undefined, 'aligned')
    const k = roughing(wide)
    expect(wide.inputs[k]!.widenAids).toHaveLength(1)
    expect(wide.requests[k]!.widen?.kept.map((x) => x.kind)).toEqual(['aid'])
    // the real roughing: into the hole without the dowel, clear of it with one
    const gap = (l: Awaited<ReturnType<typeof lid>>) =>
      Math.min(
        ...cutterGaps(l.s, l.planId, region2d)
          .filter((g) => g.kind === 'profile')
          .map((g) => g.gap),
      )
    expect(gap(free)).toBeLessThan(3)
    expect(gap(wide)).toBeGreaterThanOrEqual(3 - 1e-2)
  }, 240_000)
})
