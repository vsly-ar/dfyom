// The live outline of named and rotated shapes (task U1): placed through the renderer's 2D port
// (`placeShape`), all loops of a region at the top face and the floor, an open path marked open;
// without the port these shapes draw no outline. Patterns P5: a selected pattern's guide is its
// area, the cells left out at the border (ghosts) and a ring at the thinnest web. Engraved
// patterns: a ring at each place `dfm.lineMerge` names.
// Doc: docs/conventions/ui.md#evaluation-status-pending-outdated-failed,
// docs/modes/design-v0.3.md#placing-a-shape-on-a-face
import { describe, expect, it } from 'vitest'
import { designSetup } from '../../../../core/design/design.fixture'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { designPart } from './model'
import { patternFacts } from '../../../../core/design/pattern/pattern'
import type { DfmWarning } from '../../../../core/geometry/model'
import { chamferedBy, chamferFindingPoints } from './chamfer-view'
import {
  edgeLoops,
  findingRings,
  LINE_MERGE_MARKER,
  lineMergeLoops,
  operationOutline,
  PATTERN_WEB_MARKER,
  patternGuideLoops,
  facingRegionGuide,
  runOutSides,
} from './outline'

const region2d = nodeRegion2d()

const span = (loop: readonly (readonly number[])[], axis: number): number =>
  Math.max(...loop.map((p) => p[axis]!)) - Math.min(...loop.map((p) => p[axis]!))

describe('outline of named and rotated shapes', () => {
  it('places a named shape through the 2D port; without it there is no outline', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        { kind: 'rectangle', center: ['0', '0'], length: '20', width: '10' },
        { kind: 'circle', op: 'subtract', center: ['0', '0'], diameter: '4' },
      ],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['50', '30'] },
      depth: '2',
    })
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations[0]!
    expect(operationOutline(op, part.loaded!.stock, part.table!)).toEqual([])
    const loops = operationOutline(op, part.loaded!.stock, part.table!, {
      port: region2d,
      shapes: part.loaded!.part.shapes,
    })
    // outer loop and island, at the top face and at the floor
    expect(loops).toHaveLength(4)
    const top = loops[0]!
    expect(top.every((p) => p[2] === 0)).toBe(true)
    expect(Math.min(...top.map((p) => p[0]))).toBeCloseTo(40)
    expect(span(top, 0)).toBeCloseTo(20)
    expect(span(top, 1)).toBeCloseTo(10)
    expect(loops[2]!.every((p) => p[2] === -2)).toBe(true)
    for (const p of loops[1]!) expect(Math.hypot(p[0] - 50, p[1] - 30)).toBeCloseTo(2)
  })

  it("draws an engraving's mirrored copy on its mirror image", async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.engraving.add', {
      partId: s.partId,
      motif: { preset: 'wood-grain' },
      layout: 'single',
      center: ['24', '18'],
      size: '24',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'engraving1' },
      rows: [
        { kind: 'mirror', flip: 'u', at: '45' },
        { kind: 'mirror', flip: 'v', at: '28' },
      ],
    })
    const part = designPart(s.d.doc)!
    const loops = (id: string) =>
      operationOutline(
        part.loaded!.part.operations.find((o) => o.id === id)!,
        part.loaded!.stock,
        part.table!,
        { port: region2d, shapes: part.loaded!.part.shapes },
      )
    const source = loops('engraving1_line')
    expect(source.length).toBeGreaterThan(0)
    for (const [n, u, v] of [
      [2, true, false],
      [3, false, true],
      [4, true, true],
    ] as const) {
      const copy = loops(`clones1_${n}_engraving1_line`)
      expect(copy).toHaveLength(source.length)
      source.forEach((l, i) =>
        l.forEach((p, k) => {
          expect(copy[i]![k]![0]).toBeCloseTo(u ? 90 - p[0] : p[0], 6)
          expect(copy[i]![k]![1]).toBeCloseTo(v ? 56 - p[1] : p[1], 6)
        }),
      )
    }
  })

  it('places a rotated rectangle and marks an open path open', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['50', '30'],
        length: '20',
        width: '10',
        cornerRadius: '0',
        rotation: '90',
      },
      depth: '2',
    })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        {
          kind: 'path',
          start: ['0', '0'],
          closed: false,
          segments: [{ kind: 'line', to: ['30', '0'] }],
        },
      ],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['50', '30'] },
      side: 'on',
    })
    const part = designPart(s.d.doc)!
    const [pocket, profile] = part.loaded!.part.operations
    const ctx = { port: region2d, shapes: part.loaded!.part.shapes }
    const [top] = operationOutline(pocket!, part.loaded!.stock, part.table!, ctx)
    // turned a quarter: 10 along X, 20 along Y
    expect(span(top!, 0)).toBeCloseTo(10)
    expect(span(top!, 1)).toBeCloseTo(20)
    const [open] = operationOutline(profile!, part.loaded!.stock, part.table!, ctx)
    expect(open!.open).toBe(true)
    expect(open!.map((p) => [p[0], p[1]])).toEqual([
      [35, 30],
      [65, 30],
    ])
  })
})

describe("a pattern's guide (patterns P5)", () => {
  it('the area, a ghost per cell left out at the border and a ring at the thinnest web', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.pattern.add', {
      partId: s.partId,
      lattice: 'hex',
      cell: { kind: 'circle', diameter: '6' },
      spacing: { gap: '0.6' },
      margin: '3',
    })
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations[0]!
    const facts = patternFacts('pattern1', part.dto.shapes ?? [], region2d)!
    expect(facts.ghosts?.pieces.length).toBeGreaterThan(0)
    expect(facts.web).toBeDefined()
    const loops = patternGuideLoops(op, part.loaded!.stock, part.table!, facts)
    expect(loops).toHaveLength(1 + facts.ghosts!.pieces.length + 1)
    // on the top face; the last loop rings the web marker
    expect(loops.every((l) => l.every((p) => Math.abs(p[2]!) < 1e-9))).toBe(true)
    const [u, v] = facts.web!.at
    for (const p of loops.at(-1)!)
      expect(Math.hypot(p[0]! - u, p[1]! - v)).toBeCloseTo(PATTERN_WEB_MARKER, 6)
  })
})

describe('thin walls between grooves (engraved patterns, dfm.lineMerge)', () => {
  it("a ring on the face at each of the finding's places", async () => {
    const s = await designSetup({
      stock: {
        name: 'Lid',
        shape: 'block',
        length: '60',
        width: '40',
        thickness: '6',
        material: { name: 'Birch plywood', class: 'sheetGood' },
      },
      services: { region2d },
    })
    const out = (await s.run('design.engraving.add', {
      partId: s.partId,
      depth: '1',
      layout: { lattice: 'square', spacing: { pitch: ['20', '1.2'] } },
    })) as { warnings: { code: string; params: Record<string, unknown> }[] }
    const merge = out.warnings.find((w) => w.code === 'dfm.lineMerge')!
    const points = merge.params['points'] as number[]
    expect(points.length).toBeGreaterThanOrEqual(2)
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations.find((o) => o.id === 'engraving1_line')!
    const loops = lineMergeLoops(op, part.loaded!.stock, part.table!, points)
    expect(loops).toHaveLength(points.length / 2)
    loops.forEach((l, k) => {
      for (const p of l) {
        expect(Math.hypot(p[0]! - points[2 * k]!, p[1]! - points[2 * k + 1]!)).toBeCloseTo(
          LINE_MERGE_MARKER,
          6,
        )
        expect(Math.abs(p[2]!)).toBeLessThan(1e-9)
      }
    })
  })
})

describe('facing region (DF145)', () => {
  it('a front band: its inner side solid at face and floor, the stock edges dashed', async () => {
    const s = await designSetup()
    await s.run('design.facing.add', {
      partId: s.partId,
      depth: '1',
      region: { band: { edge: 'front', width: '22' } },
    })
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations[0]!
    const loops = operationOutline(op, part.loaded!.stock, part.table!)
    expect(loops).toHaveLength(2)
    for (const l of loops) {
      expect(l.open).toBe(true)
      expect(l.map((p) => p[1])).toEqual([22, 22])
      expect(span(l, 0)).toBe(100)
    }
    expect(loops.map((l) => l[0]![2])).toEqual([0, -1])
    // left, front and right edges: one dashed run round the band's open sides
    const guide = facingRegionGuide(op, part.loaded!.stock, part.table!)
    expect(guide).toHaveLength(1)
    expect(guide[0]!.open).toBe(true)
    expect(guide[0]!.map((p) => [p[0], p[1]])).toEqual([
      [0, 22],
      [0, 0],
      [100, 0],
      [100, 22],
    ])
  })

  it('a shape region: inside the face all inner; across an edge that part is open', async () => {
    const s = await designSetup()
    await s.run('design.facing.add', {
      partId: s.partId,
      region: { shape: { kind: 'circle', center: ['50', '30'], diameter: '20' } },
    })
    const part = designPart(s.d.doc)!
    const stock = part.loaded!.stock
    const op = part.loaded!.part.operations[0]!
    const loops = operationOutline(op, stock, part.table!)
    expect(loops).toHaveLength(2)
    expect(loops[0]!.open).toBeUndefined()
    expect(facingRegionGuide(op, stock, part.table!)).toEqual([])
    await s.run('design.facing.update', {
      partId: s.partId,
      operationId: op.id,
      region: { shape: { kind: 'rectangle', center: ['0', '30'], length: '40', width: '20' } },
    })
    const moved = designPart(s.d.doc)!
    const op2 = moved.loaded!.part.operations[0]!
    // the three sides inside the face: one run, at the face and the floor
    const inner = operationOutline(op2, stock, moved.table!)
    expect(inner).toHaveLength(2)
    expect(span(inner[0]!, 0)).toBe(20)
    expect(span(inner[0]!, 1)).toBe(20)
    const open = facingRegionGuide(op2, stock, moved.table!)
    expect(open).toHaveLength(1)
    expect(open[0]!.every((p) => p[0] === 0)).toBe(true)
    expect(span(open[0]!, 1)).toBe(20)
  })
})

describe('edge chamfers E3: finding rings, edge loops, Chamfered by', () => {
  const twoPockets = async () => {
    const s = await designSetup({
      stock: {
        name: 'Tray',
        shape: 'block',
        length: '60',
        width: '40',
        thickness: '10',
        material: { name: '6061-T6', class: 'aluminum' },
      },
      services: { region2d },
    })
    const rect = (x: string) => ({
      kind: 'rectangle',
      center: [x, '20'],
      length: '16',
      width: '20',
      cornerRadius: '3',
    })
    await s.run('design.pocket.add', { partId: s.partId, shape: rect('20'), depth: '3' })
    await s.run('design.pocket.add', { partId: s.partId, shape: rect('39'), depth: '3' })
    await s.run('design.drilling.add', { partId: s.partId, center: ['8', '8'], diameter: '3' })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'pocket1', width: '2' })
    const out = (await s.run('design.chamfer.add', {
      partId: s.partId,
      edgeOf: 'pocket2',
      width: '2',
    })) as { warnings: DfmWarning[] }
    return { s, warnings: out.warnings }
  }

  it("rings each chamfer finding's markers on the chamfer's face", async () => {
    const { s, warnings } = await twoPockets()
    // the 3 mm wall between the pockets: both bevels of 2 mm meet on it (DF183)
    const points = chamferFindingPoints(warnings, 'chamfer2')
    expect(points.length).toBeGreaterThanOrEqual(2)
    expect(chamferFindingPoints(warnings, 'pocket1')).toEqual([])
    // the marker sits on the wall, x between 28 and 31
    expect(points[0]!).toBeGreaterThan(27.9)
    expect(points[0]!).toBeLessThan(31.1)
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations.find((o) => o.id === 'chamfer2')!
    const rings = findingRings(op, part.loaded!.stock, part.table!, points)
    expect(rings).toHaveLength(points.length / 2)
    for (const p of rings[0]!) {
      expect(Math.hypot(p[0]! - points[0]!, p[1]! - points[1]!)).toBeCloseTo(LINE_MERGE_MARKER, 6)
      expect(Math.abs(p[2]!)).toBeLessThan(1e-9)
    }
  })

  it('draws a pocket’s rim and a drilling’s mouth as the edges to pick, at the face', async () => {
    const { s } = await twoPockets()
    const part = designPart(s.d.doc)!
    const ops = part.loaded!.part.operations
    const of = (id: string) =>
      edgeLoops(
        ops.find((o) => o.id === id)!,
        part.loaded!.stock,
        part.table!,
      )
    const rim = of('pocket1')
    expect(rim).toHaveLength(1)
    expect(span(rim[0]!, 0)).toBeCloseTo(16, 6)
    expect(rim[0]!.every((p) => Math.abs(p[2]!) < 1e-9)).toBe(true)
    const mouth = of('drill1')
    expect(mouth).toHaveLength(1)
    expect(span(mouth[0]!, 0)).toBeCloseTo(3, 1)
    expect(of('chamfer1')).toEqual([])
  })

  it('names the chamfers breaking an edge, width × half angle', async () => {
    const { s } = await twoPockets()
    const part = designPart(s.d.doc)!
    expect(chamferedBy(part.dto, 'pocket1', 'mm')).toEqual([
      { id: 'chamfer1', label: 'Chamfer 1 · 2 mm × 45°' },
    ])
    expect(chamferedBy(part.dto, 'drill1', 'mm')).toEqual([])
  })
})

describe('a slope that runs out in its surface (DF1196)', () => {
  const at = 10 + 2 / Math.tan((15 * Math.PI) / 180)

  async function sloped(shape: object, depth = '-2') {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '15°' })
    await s.run('design.pocket.add', { partId: s.partId, shape, depth, slope: 'plane1' })
    const part = designPart(s.d.doc)!
    const op = part.loaded!.part.operations[0]!
    const { stock } = part.loaded!
    const ctx = { port: region2d, shapes: part.loaded!.part.shapes }
    const loops = operationOutline(op, stock, part.table!, ctx)
    return { loops, sides: runOutSides(op, stock, part.table!, loops) }
  }
  const vs = (l: readonly (readonly number[])[]) => l.map((p) => p[1]!)

  it('parts the outline at the run-out line, at the surface', async () => {
    const rect = { kind: 'rectangle', center: ['50', '20'], length: '40', width: '20' }
    const { loops, sides } = await sloped(rect)
    expect(loops).toHaveLength(1)
    expect(loops[0]!.every((p) => Math.abs(p[2]) < 1e-9)).toBe(true)
    expect(sides!.air).toHaveLength(1)
    expect(sides!.cut).toHaveLength(1)
    expect(Math.min(...vs(sides!.air[0]!))).toBeCloseTo(10, 6)
    expect(Math.max(...vs(sides!.air[0]!))).toBeCloseTo(at, 6)
    expect(Math.min(...vs(sides!.cut[0]!))).toBeCloseTo(at, 6)
    expect(Math.max(...vs(sides!.cut[0]!))).toBeCloseTo(30, 6)
    // one run each, both open, meeting on the line
    for (const l of [sides!.air[0]!, sides!.cut[0]!]) {
      expect(l.open).toBe(true)
      expect(vs(l)[0]).toBeCloseTo(at, 6)
      expect(vs(l).at(-1)).toBeCloseTo(at, 6)
    }
  })

  it('a mirrored copy is parted on its own side (DF1194)', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.plane.set', { partId: s.partId, hinge: 'uMin', angle: '15°' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['25', '20'], length: '30', width: '20' },
      depth: '-2',
      slope: 'plane1',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })
    const part = designPart(s.d.doc)!
    const { stock } = part.loaded!
    const ctx = { port: region2d, shapes: part.loaded!.part.shapes }
    const airOf = (id: string) => {
      const op = part.loaded!.part.operations.find((o) => o.id === id)!
      const loops = operationOutline(op, stock, part.table!, ctx)
      const us = runOutSides(op, stock, part.table!, loops)!
        .air.flat()
        .map((p) => p[0]!)
      return [Math.min(...us), Math.max(...us)] as const
    }
    const [a0, a1] = airOf('pocket1')
    const [b0, b1] = airOf('clones1_2_pocket1')
    expect(a0).toBeCloseTo(10, 6)
    expect(a1).toBeCloseTo(at, 6)
    // the shallow end is the far side of the copy, about the block's centre
    const mid = stock.length.canonical / 2
    expect(b1).toBeCloseTo(2 * mid - a0, 6)
    expect(b0).toBeCloseTo(2 * mid - a1, 6)
  })

  it('a circle is parted across its arc; a depth from 0 up keeps the whole outline', async () => {
    const circle = { kind: 'circle', center: ['50', '20'], diameter: '20' }
    const { sides } = await sloped(circle)
    expect(sides!.air).toHaveLength(1)
    expect(sides!.cut).toHaveLength(1)
    expect(Math.max(...vs(sides!.air[0]!))).toBeCloseTo(at, 2)
    const flat = await sloped(circle, '1')
    expect(flat.sides).toBeUndefined()
    expect(flat.loops).toHaveLength(2)
  })
})
