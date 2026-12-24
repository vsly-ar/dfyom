// DF1359: the Design surface finish: a look on a flat face that stays where it is.
// Doc: docs/modes/surface-finish.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { DfmWarning, OperationGeometry } from '../geometry/model'
import { PartGeometryInputSchema } from '../geometry/schemas'
import { designSetup, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'

const region2d = nodeRegion2d()
const setup = () => designSetup({ services: { region2d } })
const rect = (center = ['50', '30'], length = '20', width = '10') => ({
  kind: 'rectangle',
  center,
  length,
  width,
})
const finish = (s: DesignSetup, args: object = {}) =>
  s.run('design.surfaceFinish.add', { partId: s.partId, ...args })
const update = (s: DesignSetup, args: object) =>
  s.run('design.surfaceFinish.update', { partId: s.partId, operationId: 'finish1', ...args })
const pocket = (s: DesignSetup, args: object = {}) =>
  s.run('design.pocket.add', { partId: s.partId, shape: rect(), depth: '2', ...args })
const geometry = (s: DesignSetup, id = 'finish1'): OperationGeometry =>
  expectOk(partGeometryInput(s.d.doc, s.partId, region2d)).operations.find((o) => o.id === id)!
const found = (r: unknown) =>
  (r as { warnings: DfmWarning[] }).warnings
    .filter((w) => w.operation === 'finish1')
    .map((w) => [w.code, w.params['by']])

describe('design.surfaceFinish.add and .update', () => {
  it('finishes the whole top by default: perlage, no shape, no tool, no depth', async () => {
    const s = await setup()
    expect(found(await finish(s))).toEqual([])
    const op = s.op('finish1')
    expect(op).toMatchObject({
      kind: 'surfaceFinish',
      name: 'Surface finish 1',
      on: 'stock.top',
      finish: { kind: 'perlage' },
    })
    for (const key of ['shape', 'tool', 'depth']) expect(op).not.toHaveProperty(key)
    expect(geometry(s)).toMatchObject({ kind: 'surfaceFinish', onZ: 0 })
  })

  it('takes a shape, sharp unless given, and gives the whole face back with null', async () => {
    const s = await setup()
    await finish(s)
    await update(s, { shape: rect() })
    const op = s.op('finish1')
    expect(
      op.kind === 'surfaceFinish' &&
        op.shape?.kind === 'rectangle' &&
        op.shape.cornerRadius?.source,
    ).toBe('0')
    expect(geometry(s)).toMatchObject({ shape: { center: [50, 30] } })
    await update(s, { name: 'Dial' })
    expect(s.op('finish1')).toMatchObject({ name: 'Dial', shape: { length: { source: '20' } } })
    await update(s, { shape: null })
    expect(s.op('finish1')).not.toHaveProperty('shape')
    await s.undo()
    expect(s.op('finish1')).toHaveProperty('shape')
  })

  it('refuses a tool, a depth and a tolerance', async () => {
    const s = await setup()
    const tool = { kind: 'generalized', type: 'flatEndMill', diameter: '6' }
    for (const extra of [{ tool }, { depth: '1' }, { generalTolerance: { length: '0.1' } }])
      await s.fail(
        'design.surfaceFinish.add',
        { partId: s.partId, ...extra } as never,
        'input.malformed',
      )
    await finish(s)
    const e = await s.fail(
      'design.operation.tool.set',
      { partId: s.partId, operationId: 'finish1', tool } as never,
      'input.malformed',
    )
    expect(e.issues.map((i) => i.rule)).toEqual(['noTool'])
  })

  it('stands on a pocket floor, whose walls and fillet go along; refuses a sloped floor', async () => {
    const s = await setup()
    await pocket(s, { floorRadius: '1', shape: { ...rect(), cornerRadius: '3' } })
    await finish(s, { on: 'pocket1.floor' })
    expect(geometry(s)).toMatchObject({ onZ: -2, floor: { radius: 1 } })
    await s.run('design.plane.set', { partId: s.partId, face: '+z', hinge: 'uMin', angle: '5' })
    await s.run('design.facing.add', { partId: s.partId, depth: '0', slope: 'plane1' })
    const e = await s.fail(
      'design.surfaceFinish.add',
      { partId: s.partId, on: 'facing1.floor' } as never,
      'model.invariant',
    )
    expect(e.issues.map((i) => i.rule)).toContain('onSurface')
    const p = await s.fail(
      'design.surfaceFinish.add',
      { partId: s.partId, on: 'plane1' } as never,
      'model.invariant',
    )
    expect(p.issues.map((i) => i.rule)).toContain('planeOperation')
  })

  it('leaves the solid alone, and nothing can start on it', async () => {
    const s = await setup()
    await pocket(s)
    const volume = async () => {
      const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
      expect(PartGeometryInputSchema.safeParse(input).error).toBeUndefined()
      const kernel = expectOk(await loadManifold())
      return expectOk(kernel.withSolids((k) => evaluatePart(input, k, undefined, region2d))).volume
    }
    const before = await volume()
    await finish(s)
    await finish(s, { on: 'pocket1.floor', shape: rect() })
    expect(await volume()).toBeCloseTo(before, 6)
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, on: 'finish1.floor', shape: rect(), depth: '1' } as never,
      'model.invariant',
    )
  })
})

describe('checks', () => {
  it('says when a cut takes the finished surface away, not when it cuts into a part of it', async () => {
    const s = await setup()
    await finish(s)
    expect(found(await pocket(s))).toEqual([])
    const r = await s.run('design.facing.add', { partId: s.partId, depth: '1' })
    expect(found(r)).toEqual([['dfm.finishCutAway', 'facing1']])
    await s.run('design.operation.move', { partId: s.partId, operationId: 'facing1', toIndex: 0 })
    expect(found(await update(s, { on: 'facing1.floor' }))).toEqual([])
  })

  it('a pocket over all of a finished shape does, one beside it does not', async () => {
    const s = await setup()
    await finish(s, { shape: { kind: 'circle', center: ['50', '30'], diameter: '6' } })
    expect(found(await pocket(s, { shape: rect(['20', '30']) }))).toEqual([])
    expect(found(await pocket(s))).toEqual([['dfm.finishCutAway', 'pocket2']])
  })

  it('says when the shape lies off the face; one over an edge is fine', async () => {
    const s = await setup()
    expect(found(await finish(s, { shape: rect(['0', '30']) }))).toEqual([])
    expect(found(await update(s, { shape: rect(['-50', '30']) }))).toEqual([
      ['dfm.shapeOutsideFace', 60],
    ])
  })
})
