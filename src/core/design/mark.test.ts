// DF234 LZ7: the Design mark: shapes on a face the laser draws, no depth, no tool.
// Doc: docs/modes/design-mark.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../geometry/evaluate'
import { loadManifold } from '../geometry/manifold'
import type { DfmWarning, OperationGeometry } from '../geometry/model'
import { PartGeometryInputSchema } from '../geometry/schemas'
import { designSetup, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split/split.fixture'

const region2d = nodeRegion2d()
const setup = () => designSetup({ services: { region2d } })
const rect = (center = ['50', '30'], length = '20', width = '10') => ({
  kind: 'rectangle',
  center,
  length,
  width,
})
const openPath = {
  kind: 'path',
  closed: false,
  start: ['0', '0'],
  segments: [
    { kind: 'line', to: ['30', '0'] },
    { kind: 'line', to: ['30', '20'] },
  ],
}

const geometry = (s: DesignSetup, id: string): OperationGeometry => {
  const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
  return input.operations.find((o) => o.id === id)!
}
const codes = (r: unknown) => (r as { warnings: DfmWarning[] }).warnings.map((w) => w.code)
const mark = (s: DesignSetup, args: object = {}) =>
  s.run('design.mark.add', { partId: s.partId, shape: rect(), ...args })

describe('design.mark.add and .update', () => {
  it('adds a mark on the top: a sharp rectangle, an outline, no tool and no depth', async () => {
    const s = await setup()
    await mark(s)
    const op = s.op('mark1')
    expect(op).toMatchObject({ kind: 'mark', name: 'Mark 1', on: 'stock.top' })
    expect(op).not.toHaveProperty('fill')
    expect(op).not.toHaveProperty('tool')
    expect(op).not.toHaveProperty('depth')
    // a rectangle's corners are sharp unless given (the laser leaves no radius)
    expect(
      op.kind === 'mark' && op.shape.kind === 'rectangle' && op.shape.cornerRadius?.source,
    ).toBe('0')
    expect(geometry(s, 'mark1')).toMatchObject({ kind: 'mark', onZ: 0 })
    await s.run('design.mark.update', { partId: s.partId, operationId: 'mark1', fill: true })
    expect(s.op('mark1')).toMatchObject({ fill: true })
    expect(geometry(s, 'mark1')).toMatchObject({ fill: true })
    await s.run('design.mark.update', { partId: s.partId, operationId: 'mark1', fill: false })
    expect(s.op('mark1')).not.toHaveProperty('fill')
    await s.undo()
    expect(s.op('mark1')).toMatchObject({ fill: true })
  })

  it('needs a shape; refuses a tool, a depth and a tolerance', async () => {
    const s = await setup()
    const e = await s.fail('design.mark.add', { partId: s.partId }, 'input.malformed')
    expect(e.issues.map((i) => i.path.join('.'))).toContain('shape')
    for (const extra of [
      { tool: { kind: 'generalized', type: 'flatEndMill', diameter: '6' } },
      { depth: '1' },
      { generalTolerance: { length: '0.1' } },
    ])
      await s.fail(
        'design.mark.add',
        { partId: s.partId, shape: rect(), ...extra },
        'input.malformed',
      )
    await mark(s)
    const t = await s.fail(
      'design.operation.tool.set',
      {
        partId: s.partId,
        operationId: 'mark1',
        tool: { kind: 'generalized', type: 'flatEndMill', diameter: '6' },
      },
      'input.malformed',
    )
    expect(t.issues.map((i) => i.rule)).toEqual(['noTool'])
  })

  it('removes nothing: the part evaluates to the stock with or without marks', async () => {
    const s = await setup()
    await s.run('design.pocket.add', { partId: s.partId, shape: rect(['20', '20']), depth: '2' })
    const volume = async () => {
      const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
      // the geometry worker's input schema takes it (the app evaluates in a worker)
      expect(PartGeometryInputSchema.safeParse(input).error).toBeUndefined()
      const kernel = expectOk(await loadManifold())
      return expectOk(kernel.withSolids((k) => evaluatePart(input, k, undefined, region2d))).volume
    }
    const before = await volume()
    await mark(s)
    await mark(s, { fill: true, shape: rect(['70', '40']) })
    expect(await volume()).toBeCloseTo(before, 6)
  })

  it('draws on a pocket floor: the floor’s z', async () => {
    const s = await setup()
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '40', '30'),
      depth: '2',
    })
    await mark(s, { on: 'pocket1.floor' })
    expect(geometry(s, 'mark1')).toMatchObject({ kind: 'mark', onZ: -2 })
  })
})

describe('the mark’s checks (DFM)', () => {
  it('a clean mark has none; Apply chooses no tool and warns of none (an empty library)', async () => {
    const s = await setup()
    expect(codes(await mark(s))).toEqual([])
    await s.run('project.apply', {})
    expect(s.op('mark1')).not.toHaveProperty('tool')
    const list = expectOk(s.d.query('design.warning.list', { partId: s.partId }, uiSource()))
      .value as { warnings: DfmWarning[] }
    expect(list.warnings.map((w) => w.code)).toEqual([])
  })

  it('dfm.shapeOutsideFace: past the stock edge', async () => {
    const s = await setup()
    const r = await mark(s, { shape: rect(['95', '30']) })
    expect(codes(r)).toEqual(['dfm.shapeOutsideFace'])
    const w = (r as { warnings: DfmWarning[] }).warnings[0]!
    expect(w.params).toMatchObject({ by: 5 })
    expect(w.params['wholly']).toBeUndefined()
    const all = await mark(s, { shape: rect(['150', '30']) })
    const w2 = (all as { warnings: DfmWarning[] }).warnings.find((x) => x.operation === 'mark2')
    expect(w2!.params).toMatchObject({ wholly: true })
  })

  it('dfm.markCutAway: a pocket or a facing removes the surface under it', async () => {
    const s = await setup()
    await mark(s)
    const r = await s.run('design.pocket.add', {
      partId: s.partId,
      shape: rect(['50', '30'], '10', '10'),
      depth: '1',
    })
    expect(codes(r)).toContain('dfm.markCutAway')
    // beside it: nothing
    const t = await setup()
    await mark(t)
    const beside = await t.run('design.pocket.add', {
      partId: t.partId,
      shape: rect(['15', '15'], '10', '10'),
      depth: '1',
    })
    expect(codes(beside)).not.toContain('dfm.markCutAway')
    // a facing of the whole top
    const f = await setup()
    await mark(f)
    expect(codes(await f.run('design.facing.add', { partId: f.partId, depth: '0.5' }))).toContain(
      'dfm.markCutAway',
    )
  })

  it('dfm.markFillOpen: open paths have no area to fill', async () => {
    const s = await setup()
    await s.run('design.shape.add', { partId: s.partId, items: [openPath] })
    const shape = { kind: 'named', shapeId: 'shape1', center: ['50', '30'] }
    expect(codes(await mark(s, { shape }))).toEqual([])
    expect(geometry(s, 'mark1')).toMatchObject({ kind: 'mark' })
    const r = await s.run('design.mark.update', {
      partId: s.partId,
      operationId: 'mark1',
      fill: true,
    })
    expect(codes(r)).toEqual(['dfm.markFillOpen'])
    expect(geometry(s, 'mark1')).toMatchObject({ fillOpen: true })
    expect(geometry(s, 'mark1')).not.toHaveProperty('fill')
  })
})

describe('a mark on a split part (DF838)', () => {
  it('goes to the piece that holds it whole, shifted; one across the line is a finding, in no piece', async () => {
    const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
    for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
    await mark(s, { shape: rect(['100', '100']), name: 'Left label' })
    await mark(s, { shape: rect(['305', '300'], '40'), name: 'Across' })
    await mark(s, { shape: rect(['450', '100']), name: 'Right label', fill: true })
    const r = (await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [PANEL_LINE] },
    })) as { findings: { message: string }[] }
    const marksOf = Object.values(s.d.doc.parts)
      .filter((p) => p.derivedFrom?.partId === s.partId)
      .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)
      .map((p) => p.operations.filter((o) => o.kind === 'mark').map((o) => o.name))
    const right = Object.values(s.d.doc.parts).find((p) => p.derivedFrom?.index === 2)!
    // shifted by the piece's offset (−300 mm in x), on the piece's top, still filled
    expect(right.operations.find((o) => o.kind === 'mark')).toMatchObject({
      on: 'stock.top',
      fill: true,
      shape: { center: [{ source: '150 mm' }, { source: '100 mm' }] },
    })
    expect(marksOf).toEqual([['Left label'], ['Right label']])
    expect(r.findings.map((f) => f.message)).toContain(
      'Across lies across a split: add it to the pieces',
    )
  })
})
