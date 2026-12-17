/**
 * User planes in design (stock model SM-10b): the record loads, operations on a plane pass the
 * design commands, the design evaluates with its labels, formulas keep out (plans take them, SM-10c).
 * Doc: docs/architecture/stock-model.md#the-user-plane-design
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createDispatcher, type Dispatcher } from '../commands/dispatcher'
import { inProcessWorkers } from '../commands/jobs'
import { createAppRegistry } from '../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../commands/testing'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import { unapplyPlacement } from '../geometry/model'
import type { SolidKernel } from '../geometry/solid-port'
import { qty } from '../library/library.fixture'
import { checkPart } from '../plan/validity'
import { designSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { loadPart } from './load'
import type { UserPlaneDTO } from './part.dto'
import { userPlaneFrame } from './plane'
import { SurfaceTable } from './surfaces'
import { VariableTable } from './variables'

const ui = uiSource()
let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold())
})

const plane = (over: Partial<UserPlaneDTO> = {}): UserPlaneDTO => ({
  id: 'plane1',
  name: 'Plane 1',
  face: '+z',
  hinge: 'vMin',
  angle: qty('angle', '15°'),
  ...over,
})

/** A design dispatcher whose part has `planes` (no command creates one before SM-10e). */
async function withPlanes(planes: UserPlaneDTO[]) {
  const s = await designSetup({ thickness: '30' })
  const doc = s.d.doc
  const d: Dispatcher = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc: { ...doc, parts: { ...doc.parts, [s.partId]: { ...doc.parts[s.partId]!, planes } } },
    ids: fakeIds(),
    clock: fakeClock(Date.UTC(2026, 11, 8, 10)),
    services: { workers: inProcessWorkers, library: s.library },
  })
  const run = async (name: string, args: object) => expectOk(await d.dispatch(name, args, ui)).value
  const fail = async (name: string, args: object) =>
    expectErrCode(await d.dispatch(name, args, ui), 'model.invariant')
  return { d, partId: s.partId, run, fail }
}

describe('a design with a user plane', () => {
  it('takes a facing, a pocket and a drilling on the plane, evaluates, and keeps their labels', async () => {
    const s = await withPlanes([plane()])
    const partId = s.partId
    await s.run('design.facing.add', { partId, on: 'plane1', depth: '0' })
    await s.run('design.pocket.add', {
      partId,
      on: 'plane1',
      shape: {
        kind: 'rectangle',
        center: ['50', '20'],
        length: '30',
        width: '16',
        cornerRadius: '3',
      },
      depth: '6',
    })
    await s.run('design.drilling.add', {
      partId,
      on: 'pocket1.floor',
      center: ['50', '20'],
      diameter: '5',
      bottom: 'flat',
      depth: '4',
    })
    const loaded = expectOk(loadPart(s.d.doc, partId, 'test'))
    expect(loaded.part.planes?.map((p) => p.id)).toEqual(['plane1'])
    // the floor and the hole's bottom are face targets on the plane, at w = −6 and −10
    const table = SurfaceTable.build(
      loaded.part.operations,
      loaded.stock,
      undefined,
      loaded.part.planes,
    )
    expect(table.get('pocket1.floor').unwrap()).toMatchObject({ plane: 'plane1', direction: '+z' })
    expect(table.get('drill1.bottom').unwrap().faceZ.toNumber()).toBe(-10)

    const input = expectOk(toGeometryInput(loaded.part, loaded.stock))
    expect(input.operations.map((o) => o.plane?.id)).toEqual(['plane1', 'plane1', 'plane1'])
    const e = expectOk(kernel.withSolids((solids) => evaluatePart(input, solids)))
    expect(e.pieces).toBe(1)
    for (const id of [
      'facing1.floor',
      'pocket1.floor',
      'pocket1.wall[0]',
      'pocket1.corner[0]',
      'drill1.wall',
      'drill1.bottom',
    ])
      expect(e.surfaces, id).toContain(id)
    // labels on their analytic planes in the plane frame
    const frame = userPlaneFrame(loaded.part.planes![0]!, loaded.stock)
    const w = (id: string) => {
      const k = e.surfaces.indexOf(id)
      const out: number[] = []
      for (let t = 0; t < e.triangleSurface.length; t++) {
        if (e.triangleSurface[t] !== k) continue
        const c = [0, 1, 2].map((a) =>
          [0, 1, 2].reduce((sum, j) => sum + e.positions[3 * e.indices[3 * t + j]! + a]! / 3, 0),
        )
        out.push(unapplyPlacement(frame, [c[0]!, c[1]!, c[2]!])[2])
      }
      return out
    }
    for (const x of w('facing1.floor')) expect(x).toBeCloseTo(0, 4)
    for (const x of w('pocket1.floor')) expect(x).toBeCloseTo(-6, 4)
    for (const x of w('drill1.bottom')) expect(x).toBeCloseTo(-10, 4)

    // design warnings run in the plane frame; nothing about the stock limits
    const warnings = expectOk(s.d.query('design.warning.list', { partId }, ui)).value as {
      warnings: { code: string }[]
    }
    expect(warnings.warnings.map((x) => x.code)).not.toContain('dfm.stockLimit')
    expect(warnings.warnings.map((x) => x.code)).not.toContain('dfm.holeOutsideStock')

    // plans take operations on a plane (SM-10c lifted the tilted-setup refusal)
    expectOk(checkPart(loaded.part, loaded.stock))

    // edits beside the plane's operations still settle (the planes are face targets throughout)
    await s.run('design.pocket.add', {
      partId,
      shape: { kind: 'circle', center: ['20', '45'], diameter: '8' },
      depth: '3',
    })
    await s.run('design.operation.remove', { partId, operationId: 'facing1' })
    expect(s.d.doc.parts[partId]!.operations.map((o) => o.id)).toEqual([
      'pocket1',
      'drill1',
      'pocket2',
    ])
  })

  it('refuses a through profile with tabs, a band facing and a through pocket on a plane', async () => {
    const s = await withPlanes([plane()])
    const partId = s.partId
    const shape = {
      kind: 'rectangle',
      center: ['50', '20'],
      length: '30',
      width: '16',
      cornerRadius: '3',
    }
    const rules = async (name: string, args: object) =>
      (await s.fail(name, { partId, on: 'plane1', ...args })).issues.map((i) => i.rule)
    expect(
      await rules('design.profile.add', { shape, slotWidth: '6', tabs: { count: '4' } }),
    ).toContain('planeOperation')
    expect(await rules('design.pocket.add', { shape, depth: '5', through: true })).toContain(
      'planeOperation',
    )
    // a depth beyond the material below the plane
    expect(await rules('design.pocket.add', { shape, depth: '80' })).toContain('aboveStockBottom')

    // SM-10c: the material under the pocket's own footprint counts (along −n, out through the
    // bottom or the front face), not the plane's thinnest point: 20 mm mid-plane (≥ 21 mm there)
    // passes; near the far edge (≤ 16.3 mm, the bottom) and by the hinge (the front face) not
    const small = (v: string) => ({
      kind: 'rectangle',
      center: ['50', v],
      length: '10',
      width: '10',
      cornerRadius: '2',
    })
    await s.run('design.pocket.add', { partId, on: 'plane1', shape: small('30'), depth: '20' })
    for (const v of ['55', '8'])
      expect(await rules('design.pocket.add', { shape: small(v), depth: '20' }), v).toContain(
        'aboveStockBottom',
      )
  })

  it('has no formula names on a plane: `pocket1.floor.z` of a plane floor is unknown', async () => {
    const s = await withPlanes([plane()])
    const partId = s.partId
    await s.run('design.pocket.add', {
      partId,
      on: 'plane1',
      shape: { kind: 'circle', center: ['50', '20'], diameter: '10' },
      depth: '3',
    })
    const loaded = expectOk(loadPart(s.d.doc, partId, 'test'))
    const table = SurfaceTable.build(
      loaded.part.operations,
      loaded.stock,
      undefined,
      loaded.part.planes,
    )
    expect(table.resolver(1, VariableTable.EMPTY).resolve('pocket1.floor.z').isNone()).toBe(true)
    expect(table.resolver(1, VariableTable.EMPTY).resolve('stock.top.z').isSome()).toBe(true)
  })

  it('loads no part whose plane is broken: an angle outside (0°, 90°), a duplicate id', async () => {
    const s = await designSetup()
    const doc = s.d.doc
    const withPlanes = (planes: UserPlaneDTO[]) => ({
      ...doc,
      parts: { ...doc.parts, [s.partId]: { ...doc.parts[s.partId]!, planes } },
    })
    const rule = (planes: UserPlaneDTO[]) =>
      expectErrCode(loadPart(withPlanes(planes), s.partId, 'test'), 'input.malformed').issues.map(
        (i) => i.rule,
      )
    expect(rule([plane({ angle: qty('angle', '90°') })])).toEqual(['planeAngle'])
    expect(rule([plane({ angle: qty('angle', '0°') })])).toEqual(['planeAngle'])
    expect(rule([plane(), plane()])).toEqual(['duplicateId'])
    expectOk(loadPart(withPlanes([plane({ angle: qty('angle', '89.9°') })]), s.partId, 'test'))
  })
})
