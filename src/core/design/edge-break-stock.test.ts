// EB3b stock edges: an edge break's target may be a stock face's outline (`stock.top`,
// `stock.bottom`), whole or single sides. Its owned chamfer is an ordinary chamfer of that face;
// sides are refused on any other edge, a second break of the same side is refused, the outline
// in an outline profile's offcut is a stale finding, a rabbet drops its stretch only.
// Spec: docs/plans/proposal-edge-finishes.md#stock-edges,
// docs/plans/proposal-edge-finishes.md#implementation-eb3b
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { designSetup, testStock, type DesignSetup } from './design.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()
const warnings = (s: DesignSetup) =>
  (
    expectOk(s.d.query('design.warning.list', { partId: s.partId }, ui)).value as {
      warnings: DfmWarning[]
    }
  ).warnings
const stale = (s: DesignSetup) => warnings(s).filter((w) => w.code === 'dfm.edgeBreakStale')

/** The 100 × 60 × 12 blank of the slice's exit test. */
const blank = () =>
  designSetup({
    stock: testStock('12'),
    services: { region2d, workers: createInProcessWorkers({ region2d: () => Ok(region2d) }) },
  })

describe('stock edges (EB3b)', () => {
  it('the front and right sides of Stock top: one owned chamfer of the stock face, its sides', async () => {
    const s = await blank()
    const out = (await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Front and right',
      width: '1',
      targets: [{ edgeOf: 'stock.top', sides: [1, 0, 1] }],
    })) as { featureId: string; operationIds: string[] }
    expect(out.operationIds).toEqual(['edgeBreak1_edge1'])
    const f = s.part().features!.find((x) => x.id === out.featureId)!
    expect(f).toMatchObject({
      on: 'stock.top',
      targets: [{ n: 1, edgeOf: 'stock.top', sides: [0, 1] }],
    })
    expect(s.op('edgeBreak1_edge1')).toMatchObject({
      kind: 'chamfer',
      on: 'stock.top',
      edgeOf: 'stock.top',
      sides: [0, 1],
    })
    expect(warnings(s)).toEqual([])
  })

  it('all four sides are the whole outline; the bottom outline is its own face', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', sides: [0, 1, 2, 3] }],
    })
    expect(s.op('edgeBreak1_edge1')).not.toHaveProperty('sides')
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.bottom', sides: [2] }],
    })
    expect(s.part().features![1]).toMatchObject({ on: 'stock.bottom' })
    expect(s.op('edgeBreak2_edge1')).toMatchObject({ on: 'stock.bottom', edgeOf: 'stock.bottom' })
  })

  it('refuses sides on an operation, a second face, the same side twice and a through-thickness bevel', async () => {
    const s = await blank()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '20', width: '10' },
      depth: '3',
    })
    const refusal = async (args: object) =>
      (
        await s.fail('design.edgeBreak.add', { partId: s.partId, ...args }, 'model.invariant')
      ).issues!.map((i) => i.rule)
    // EB3d: a pocket's rim has sides, its elements 0–7 here (rounded corners)
    expect(await refusal({ targets: [{ edgeOf: 'pocket1', sides: [9] }] })).toContain(
      'chamferSides',
    )
    expect(
      await refusal({
        targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'stock.bottom', on: 'stock.top' }],
      }),
    ).toContain('edgeBreakFace')
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', sides: [0, 1] }],
    })
    expect(await refusal({ targets: [{ edgeOf: 'stock.top', sides: [1, 2] }] })).toContain(
      'edgeFinished',
    )
    // another side of the same outline is free
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', sides: [2] }],
    })
    // 12 mm deep at 90°: as deep as the stock
    expect(
      await refusal({ width: '12', targets: [{ edgeOf: 'stock.top', sides: [3] }] }),
    ).toContain('chamferTooDeep')
  })

  it('in the offcut of a through outline profile it is stale; removing the profile restores it', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', sides: [0, 1] }],
    })
    expect(stale(s)).toEqual([])
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '80', width: '40' },
    })
    const w = stale(s)
    expect(w).toHaveLength(1)
    expect(w[0]!.message).toBe("Chamfer 1: Stock top's outline is in the offcut of Profile 1")
    expect(w[0]!.params).toMatchObject({ edgeOf: 'stock.top', offcut: true, by: 'profile1' })
    await s.run('design.operation.remove', { partId: s.partId, operationId: 'profile1' })
    expect(stale(s)).toEqual([])
  })

  it('a rabbet along the front drops that stretch only (not stale); a flush outline keeps it', async () => {
    const s = await blank()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.top', sides: [0, 1] }],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '100', width: '60' },
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '2'], length: '120', width: '8' },
      depth: '3',
    })
    expect(stale(s)).toEqual([])
  })
})
