// @module-tag heavy
// DF1365 end to end: a pattern whose cell is a drawing, cut both ways. The exported program's text
// alone is swept through a height field of the sheet: Fit to tool stays inside the cells and
// leaves what `plan.restMaterial` says; Outline cuts a groove as wide as the tool on the outline.
// Doc: docs/modes/patterns.md#custom-shapes-df1365
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { lineChains } from '../geometry/line'
import { closestOnChains, regionContains } from '../geometry/2d/measure'
import type { Region } from '../geometry/2d/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { partGeometryInput } from '../design/load'
import { Field, motions, SHEET, skinSheet, type SkinSheet } from './skin.fixture'

const rect = (x: string, length: string, width: string) => ({
  kind: 'rectangle',
  center: [x, '0'],
  length,
  width,
  cornerRadius: '0',
})
/** A 24 × 16 plate with a Ø 5 post in it, a 2 mm wide tail and a Ø 2 dot. */
const DRAWING = [
  rect('0', '24', '16'),
  { kind: 'circle', op: 'subtract', center: ['0', '0'], diameter: '5' },
  rect('14', '8', '2'),
  { kind: 'circle', center: ['20', '5'], diameter: '2' },
]
const CELL = 0.1

async function sheet(cell: object, extra: object = {}): Promise<SkinSheet> {
  const s = await skinSheet()
  await s.run('design.shape.add', { partId: s.partId, items: DRAWING })
  const r = (await s.run('design.pattern.add', {
    partId: s.partId,
    lattice: 'square',
    cell: { kind: 'shape', shapeId: 'shape1', ...cell },
    spacing: { gap: '10' },
    margin: '10',
    depth: '1.5',
    ...extra,
  })) as { operationIds: string[] }
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: r.operationIds[0],
    tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
  })
  await s.planIt()
  expect(s.findings().filter((w) => w.severity === 'error')).toEqual([])
  return s
}
const sweep = async (s: SkinSheet) => {
  const f = new Field(CELL, SHEET)
  for (const m of motions((await s.program()).lines)) f.cut(m, 3)
  return f
}
const geometry = (s: SkinSheet) =>
  expectOk(partGeometryInput(s.d.doc, s.partId, nodeRegion2d())).operations[0]!

describe('a drawing as a pattern cell, from the program', () => {
  it('Fit to tool: nothing cut outside the cells, and what stays is what the plan says', async () => {
    const s = await sheet({})
    const g = geometry(s)
    if (g.kind !== 'pocket' || g.shape.contour.kind !== 'region') throw new Error('no region')
    const [cu, cv] = g.shape.center
    const region: Region = g.shape.contour.region
    const f = await sweep(s)
    let left = 0
    let outside = 0
    for (let j = 0; j < f.ny; j++)
      for (let i = 0; i < f.nx; i++) {
        const at: [number, number] = [(i + 0.5) * CELL - cu, (j + 0.5) * CELL - cv]
        const z = f.z[j * f.nx + i]!
        const inside = regionContains(region, at)
        if (inside && z > -1.5 + 1e-3) left += CELL * CELL
        if (!inside && z < -1e-3) outside += CELL * CELL
      }
    // the raster's own edge at most
    expect(outside).toBeLessThan(6)
    const told = s.findings('plan.restMaterial')
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ rule: 'cellsUncut', severity: 'warning', field: 'tool' })
    const area = told[0]!.params!['area'] as number
    expect(area).toBeGreaterThan(50)
    expect(Math.abs(left - area) / area).toBeLessThan(0.05)
    expect(s.findings('plan.check').filter((w) => w.rule === 'cornerRadius')).toEqual([])
  })

  it('Outline: a groove of the tool about the outline, its full depth, nothing else', async () => {
    const s = await sheet({ outline: true })
    const g = geometry(s)
    if (g.kind !== 'line') throw new Error('no line')
    const all = lineChains(g).lines
    const f = await sweep(s)
    let wrong = 0
    let cut = 0
    for (let j = 0; j < f.ny; j += 3)
      for (let i = 0; i < f.nx; i += 3) {
        const d = closestOnChains(all, [(i + 0.5) * CELL, (j + 0.5) * CELL])!.distance
        const z = f.z[j * f.nx + i]!
        if (z < -1e-3) cut++
        if (d < 2.9 ? z > -1.5 + 1e-3 : d > 3.1 && z < -1e-3) wrong++
      }
    expect(cut).toBeGreaterThan(1000)
    expect(wrong).toBe(0)
  })

  it('Outline of touching cells through the boundary, clipped: planned and exported', async () => {
    const s = await skinSheet()
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'circle', center: ['0', '0'], diameter: '90' }],
    })
    await s.run('design.pattern.add', {
      partId: s.partId,
      lattice: 'square',
      cell: { kind: 'rectangle', length: '20', width: '20', outline: true },
      spacing: { gap: '0' },
      boundary: { shapeId: 'shape1', center: ['100', '60'] },
      margin: '0',
      fit: 'clip',
      depth: '1',
    })
    await s.run('design.operation.tool.set', {
      partId: s.partId,
      operationId: 'pattern1_line',
      tool: { kind: 'specific', toolLibraryItemId: s.tools.flat6 },
    })
    await s.planIt()
    const f = new Field(0.5, SHEET)
    for (const m of motions((await s.program()).lines)) f.cut(m, 3)
    for (let j = 0; j < f.ny; j++)
      for (let i = 0; i < f.nx; i++)
        if (f.z[j * f.nx + i]! < -1e-3)
          expect(Math.hypot((i + 0.5) * 0.5 - 100, (j + 0.5) * 0.5 - 60)).toBeLessThan(48.1)
  })
})
