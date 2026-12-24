// DF1365: custom shapes in a pattern. Outline: the cells' outlines as the toolpath (an owned Cut
// Line in place of the pocket), at the places the pocket has them; cells that meet, cross or are
// clipped; open paths; shapes that change or are gone; folds, stacks, split pieces and Clones.
// Spec: docs/modes/patterns.md#custom-shapes-df1365
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { chainBounds, type Element } from '../../geometry/2d/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { lineChains } from '../../geometry/line'
import type { OperationGeometry } from '../../geometry/model'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import type { PartDTO } from '../part.dto'

const region2d = nodeRegion2d()
const setup = (o: { thickness?: string } = {}) => designSetup({ services: { region2d }, ...o })

interface Result {
  operationIds: string[]
  cells: number
  lines?: number
  length?: number
  dropped?: number
  warnings: { code: string; operation: string; parameter?: string }[]
}
const add = async (s: DesignSetup, args: object = {}) =>
  (await s.run('design.pattern.add', { partId: s.partId, ...args })) as Result
const update = async (s: DesignSetup, args: object) =>
  (await s.run('design.pattern.update', {
    partId: s.partId,
    featureId: 'pattern1',
    ...args,
  })) as Result
const refused = async (s: DesignSetup, args: object) =>
  (await s.fail('design.pattern.add', { partId: s.partId, ...args }, 'model.invariant')).issues[0]
const shape = (s: DesignSetup, items: object[]) =>
  s.run('design.shape.add', { partId: s.partId, items })
const codes = (r: Result) => r.warnings.map((w) => w.code)

const geometry = (s: DesignSetup, id: string, partId = s.partId): OperationGeometry =>
  expectOk(partGeometryInput(s.d.doc, partId, region2d)).operations.find((o) => o.id === id)!
const lines = (s: DesignSetup, id = 'pattern1_line', partId = s.partId) => {
  const g = geometry(s, id, partId)
  if (g.kind !== 'line') throw new Error('no line')
  return lineChains(g).lines
}
const total = (l: readonly { length: number }[]) => l.reduce((n, x) => n + x.length, 0)
const boxOf = (e: readonly Element[]) => chainBounds([...e])!

const RECT = { kind: 'rectangle', length: '8', width: '6' }
const GRID = { lattice: 'square', cell: { ...RECT, outline: true }, margin: '5', depth: '1' }
/** A 12 × 10 plate with a Ø 4 hole, and a Ø 1.2 dot beside it. */
const DRAWING = [
  { kind: 'rectangle', center: ['0', '0'], length: '12', width: '10', cornerRadius: '0' },
  { kind: 'circle', op: 'subtract', center: ['0', '0'], diameter: '4' },
  { kind: 'circle', center: ['8', '0'], diameter: '1.2' },
]
const ARROW = [
  {
    kind: 'path',
    closed: false,
    start: ['0', '0'],
    segments: [
      { kind: 'line', to: ['6', '0'] },
      { kind: 'line', to: ['6', '4'] },
    ],
  },
]

describe('Outline', () => {
  it('owns a Cut Line in place of the pocket, its cells where the pocket has them', async () => {
    const s = await setup()
    const fit = await add(s, { ...GRID, cell: RECT })
    const pocket = geometry(s, 'pattern1_pocket')
    if (pocket.kind !== 'pocket' || pocket.shape.contour.kind !== 'region') throw new Error('no')
    const at = pocket.shape.contour.region.pieces.map((p) => boxOf(p.outer.elements).min)
    const out = await update(s, { cell: { ...RECT, outline: true } })
    expect(out.operationIds).toEqual(['pattern1_line'])
    expect(out.cells).toBe(fit.cells)
    expect(out.lines).toBe(fit.cells)
    expect(out.length).toBeCloseTo(fit.cells * 28, 6)
    expect(s.part().operations.map((o) => o.id)).toEqual(['pattern1_line'])
    expect(s.part().operations[0]).toMatchObject({ kind: 'line', cut: true })
    expect(s.part().shapes?.map((x) => x.id)).toEqual(['pattern1_lines'])
    const c = pocket.shape.center
    const moved = lines(s).map((l) => boxOf(l.elements).min)
    moved.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(at[i]![0] + c[0], 9)
      expect(p[1]).toBeCloseTo(at[i]![1] + c[1], 9)
    })
    // and back: the very record a pattern without the choice has
    await update(s, { cell: RECT })
    expect(s.part().operations.map((o) => o.id)).toEqual(['pattern1_pocket'])
    expect(s.part().features![0]).not.toHaveProperty('cell.outline')
  })

  it('every lattice keeps its cells: hex, staggered, polar, radial and flipped', async () => {
    for (const args of [
      { lattice: 'hex' },
      { lattice: 'staggered', angle: '20' },
      { lattice: 'polar' },
      { lattice: 'radial', count: '6', radius: '18' },
      { lattice: 'staggered', alternate: 'flip' },
    ]) {
      const s = await setup()
      const cell = { kind: 'polygon', sides: '3', diameter: '8' }
      const fit = await add(s, { ...GRID, ...args, cell })
      const out = await update(s, { cell: { ...cell, outline: true } })
      expect(out.cells, JSON.stringify(args)).toBe(fit.cells)
    }
  })

  it('cells that touch cut a shared edge once; overlapping cells cross', async () => {
    const s = await setup()
    const out = await add(s, { ...GRID, spacing: { gap: '0' }, margin: '0' })
    // 11 × 9 cells of 8 × 6 about the centre: a grid's edges, each once
    expect(out.cells).toBe(99)
    const once = total(lines(s))
    expect(once).toBeCloseTo(12 * 54 + 10 * 88, 3)
    // a Ø 6 groove on a 6 mm pitch leaves no wall, a Ø 2 one does
    expect(codes(out)).toContain('dfm.lineMerge')
    const tool = { kind: 'generalized', type: 'flatEndMill', diameter: '2' }
    const set = { partId: s.partId, operationId: 'pattern1_line', tool }
    const thin = (await s.run('design.operation.tool.set', set)) as Result
    expect(codes(thin)).not.toContain('dfm.lineMerge')
    const cross = await update(s, { spacing: { pitch: ['6', '9'] } })
    expect(cross.cells).toBeGreaterThan(0)
    // the pocket refuses both
    for (const spacing of [{ gap: '0' }, { pitch: ['6', '9'] }])
      expect((await refused(s, { ...GRID, cell: RECT, spacing }))?.path[0]).toBe('spacing')
  })

  it('a drawing with a hole and a dot: every loop, whole cells or clipped', async () => {
    const s = await setup()
    await shape(s, DRAWING)
    const cell = { kind: 'shape', shapeId: 'shape1', outline: true }
    const out = await add(s, { ...GRID, cell })
    expect(out.lines).toBe(out.cells * 3)
    const clip = await update(s, { fit: 'clip', margin: '8' })
    expect(lines(s).some((l) => !l.closed)).toBe(true)
    for (const l of lines(s)) {
      const b = boxOf(l.elements)
      expect(Math.min(b.min[0], b.min[1])).toBeGreaterThan(8 - 1e-6)
      expect(b.max[0]).toBeLessThan(92 + 1e-6)
      expect(b.max[1]).toBeLessThan(52 + 1e-6)
    }
    expect(clip.cells).toBeGreaterThan(0)
  })

  it('an open path works, through too; Fit to tool needs a closed shape', async () => {
    const s = await setup()
    await shape(s, ARROW)
    const cell = { kind: 'shape', shapeId: 'shape1' }
    expect((await refused(s, { ...GRID, cell }))?.rule).toBe('patternCellOpen')
    const out = await add(s, { ...GRID, cell: { ...cell, outline: true }, through: true })
    expect(out.length).toBeCloseTo(out.cells * 10, 6)
    expect(lines(s).every((l) => !l.closed)).toBe(true)
  })

  it('refuses what only a pocket has, and loose cores', async () => {
    const s = await setup()
    const rule = async (args: object) => (await refused(s, { ...GRID, ...args }))?.rule
    expect(await rule({ invert: true })).toBe('patternOutline')
    expect(await rule({ chamfer: {} })).toBe('patternOutline')
    expect(await rule({ reliefs: {} })).toBe('patternOutline')
    const i = await refused(s, { ...GRID, through: true })
    expect(i).toMatchObject({ rule: 'patternThroughOutline', path: ['through'] })
  })

  it('no cell fits: dfm.patternEmpty', async () => {
    const s = await setup()
    expect(codes(await add(s, { ...GRID, margin: '29' }))).toContain('dfm.patternEmpty')
  })

  it('follows its shape and boundary, and keeps them from being removed', async () => {
    const s = await setup()
    await shape(s, DRAWING)
    await shape(s, [{ kind: 'circle', center: ['0', '0'], diameter: '50' }])
    await add(s, {
      ...GRID,
      cell: { kind: 'shape', shapeId: 'shape1', outline: true },
      boundary: { shapeId: 'shape2', center: ['50', '30'] },
    })
    const before = lines(s).length
    await s.run('design.shape.update', {
      partId: s.partId,
      shapeId: 'shape1',
      items: DRAWING.slice(0, 1),
    })
    expect(lines(s).length).toBe(before / 3)
    // opened: an Outline cuts it as an open path
    await s.run('design.shape.update', { partId: s.partId, shapeId: 'shape1', items: ARROW })
    expect(lines(s).every((l) => !l.closed)).toBe(true)
    for (const shapeId of ['shape1', 'shape2'])
      await s.fail('design.shape.remove', { partId: s.partId, shapeId }, 'design.referenced')
  })

  it('stops at the cell and line limits', async () => {
    const s = await setup()
    const tiny = { kind: 'circle', diameter: '0.5', outline: true }
    const many = await refused(s, { ...GRID, cell: tiny, spacing: { gap: '0.1' } })
    expect(many).toMatchObject({ rule: 'patternTooMany', params: { max: 2000 } })
    const far = await refused(s, { ...GRID, cell: tiny, spacing: { pitch: ['0.001', '0.001'] } })
    expect(far?.rule).toBe('patternTooMany')
    // a busy drawing: 600 vertices, over 20 000 lines in all
    const pts = Array.from({ length: 600 }, (_, i) => {
      const [t, r] = [(i * Math.PI) / 300, i % 2 === 0 ? 2 : 1.7]
      return [(r * Math.cos(t)).toFixed(4), (r * Math.sin(t)).toFixed(4)]
    })
    const segments = [...pts.slice(1), pts[0]!].map((to) => ({ kind: 'line', to }))
    await shape(s, [{ kind: 'path', closed: true, start: pts[0], segments }])
    const cell = { kind: 'shape', shapeId: 'shape1', outline: true }
    const busy = await refused(s, { ...GRID, cell, spacing: { gap: '1' } })
    expect(busy).toMatchObject({ rule: 'patternTooMany', params: { max: 20_000 } })
    expect((await add(s, { ...GRID, cell, spacing: { gap: '10' } })).cells).toBeGreaterThan(5)
  })

  it('stacks on a pattern floor, continues over a fold, splits and clones', async () => {
    const s = await setup()
    await add(s, { ...GRID, cell: { kind: 'rectangle', length: '40', width: '30' } })
    const small = { kind: 'circle', diameter: '4', outline: true }
    await add(s, { ...GRID, on: 'pattern1_pocket.floor', cell: small, margin: '3' })
    expect(lines(s, 'pattern2_line').length).toBeGreaterThan(10)

    const f = await setup({ thickness: '30' })
    await f.run('design.plane.set', { partId: f.partId, face: '-y', hinge: 'vMax', angle: '30' })
    await f.run('design.facing.add', { partId: f.partId, on: 'plane1', depth: '0' })
    const r = (await add(f, { ...GRID, margin: '0', fit: 'clip', fold: 'plane1' })) as Result & {
      foldCells: number
    }
    expect(r.operationIds).toEqual(['pattern1_line', 'pattern1_plane1Line'])
    expect(r.foldCells).toBeGreaterThan(0)

    const p = await setup()
    await add(p, GRID)
    const whole = total(lines(p))
    await p.run('design.split.set', {
      partId: p.partId,
      split: { lines: [{ axis: 'x', at: '50' }] },
    })
    const pieces = Object.values(p.d.doc.parts).filter(
      (x): x is PartDTO => x.derivedFrom?.partId === p.partId,
    )
    const sum = pieces.reduce((n, x) => n + total(lines(p, 'pattern1_line', x.id)), 0)
    expect(sum).toBeGreaterThanOrEqual(whole - 1e-6)
    expect(sum).toBeLessThan(whole * 1.3)
  })
})
