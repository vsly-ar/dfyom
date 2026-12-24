// DF1365: a pattern's cells of a named shape, cut as far as the tool goes: any tool that enters
// the drawing fits, what stays uncut is one finding with its area, the automatic tool is the
// widest that leaves only corners, else the one that leaves least; a busy drawing stays quick.
// Spec: docs/modes/patterns.md#custom-shapes-df1365
import { describe, expect, it } from 'vitest'
import { AppError } from '../../../shared/errors/app-error'
import { Err } from '../../../shared/result'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { designSetup, type DesignSetup } from '../design.fixture'

const region2d = nodeRegion2d()
const setup = () => designSetup({ services: { region2d } })

interface Warning {
  code: string
  operation: string
  parameter?: string
  severity?: string
  params: Record<string, unknown>
}
interface Result {
  cells: number
  warnings: Warning[]
}
const add = async (s: DesignSetup, args: object = {}) =>
  (await s.run('design.pattern.add', {
    partId: s.partId,
    lattice: 'square',
    cell: { kind: 'shape', shapeId: 'shape1' },
    spacing: { gap: '4' },
    margin: '5',
    depth: '1',
    ...args,
  })) as Result
const tool = async (s: DesignSetup, diameter: string) =>
  (await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'pattern1_pocket',
    tool: { kind: 'generalized', type: 'flatEndMill', diameter },
  })) as Result
const shape = (s: DesignSetup, items: object[]) =>
  s.run('design.shape.add', { partId: s.partId, items })
const rect = (x: string, length: string, width: string) => ({
  kind: 'rectangle',
  center: [x, '0'],
  length,
  width,
  cornerRadius: '0',
})
/** A 12 × 8 plate with a 1 mm wide, 4 mm long tail. */
const KEY = [rect('0', '12', '8'), rect('7', '6', '1')]
const uncut = (r: Result) => r.warnings.filter((w) => w.code === 'dfm.restMaterial')

describe('Fit to tool', () => {
  it('corners stop no tool and are one info with their area', async () => {
    const s = await setup()
    await shape(s, [rect('0', '12', '8')])
    const r = await add(s)
    const set = await tool(s, '4')
    const [w, ...more] = uncut(set)
    expect(more).toEqual([])
    expect(w).toMatchObject({ severity: 'info', parameter: 'tool', params: { pieces: 0 } })
    // four corners per cell keep (1 − π/4)·r²
    const corners = r.cells * (4 - Math.PI) * 4
    expect(w!.params['area'] as number).toBeCloseTo(corners, 0)
    expect(w!.params['share'] as number).toBeCloseTo(corners / (r.cells * 96), 3)
    expect(set.warnings.map((x) => x.code)).not.toContain('dfm.cornerRadius')
  })

  it('parts the tool cannot enter are a warning, a marker each; a smaller tool clears it', async () => {
    const s = await setup()
    await shape(s, KEY)
    const r = await add(s)
    const [w] = uncut(await tool(s, '3'))
    expect(w).toMatchObject({ params: { pieces: r.cells } })
    expect(w!.severity).not.toBe('info')
    expect(w!.params['points']).toHaveLength(2 * r.cells)
    // the 4 × 1 tail and the four corners of the plate
    const each = 4 + (4 - Math.PI) * 2.25
    expect(Math.abs((w!.params['area'] as number) - r.cells * each)).toBeLessThan(0.3 * r.cells)
    const small = uncut(await tool(s, '0.8'))
    expect(small[0]?.params['pieces'] ?? 0).toBe(0)
  })

  it('a short tail beside a tool nearly as wide as the plate, a neck and a sharp tip are parts', async () => {
    const pieces = async (items: object[], d: string) => {
      const s = await setup()
      await shape(s, items)
      const r = await add(s)
      return (uncut(await tool(s, d))[0]!.params['pieces'] as number) / r.cells
    }
    expect(await pieces(KEY, '7.9')).toBe(1)
    expect(await pieces([rect('0', '12', '8')], '7.9')).toBe(0)
    // two plates joined by a 1 mm neck
    const two = [rect('0', '8', '8'), rect('12', '8', '8'), rect('6', '6', '1')]
    expect(await pieces(two, '3')).toBe(1)
    const triangle = (h: string) => [
      {
        kind: 'path',
        closed: true,
        start: ['0', '0'],
        segments: [
          { kind: 'line', to: ['10', '0'] },
          { kind: 'line', to: ['5', h] },
          { kind: 'line', to: ['0', '0'] },
        ],
      },
    ]
    // its corners are corners; the slender one's 28° tip too, told as one
    expect(await pieces(triangle('8.66'), '3')).toBe(0)
  })

  it('a dot the tool cannot enter is told too, however small', async () => {
    const s = await setup()
    await shape(s, [
      rect('0', '12', '8'),
      { kind: 'circle', op: 'subtract', center: ['0', '0'], diameter: '2' },
      { kind: 'circle', center: ['8', '0'], diameter: '0.6' },
    ])
    const r = await add(s)
    const [w] = uncut(await tool(s, '2'))
    expect(w!.params['pieces']).toBe(r.cells)
  })

  it('a tool that enters nowhere does not fit', async () => {
    const s = await setup()
    await shape(s, KEY)
    await add(s)
    const codes = (await tool(s, '10')).warnings.map((w) => w.code)
    expect(codes).toContain('dfm.toolUnfit')
    expect(codes).not.toContain('dfm.restMaterial')
  })

  it('the automatic tool leaves least; one that leaves only corners wins', async () => {
    const auto = async (items: object[]) => {
      const s = await setup()
      await shape(s, items)
      await add(s)
      await s.run('project.apply', {})
      const t = s.part().operations.find((o) => o.id === 'pattern1_pocket')!.tool
      if (t?.kind !== 'generalized') throw new Error('no generalized tool')
      const r = (await s.run('design.pattern.update', {
        partId: s.partId,
        featureId: 'pattern1',
        depth: '1.1',
      })) as Result
      return { r, d: Number.parseFloat(t.diameter.source) }
    }
    const plain = await auto([rect('0', '12', '8')])
    expect(uncut(plain.r).every((w) => w.severity === 'info')).toBe(true)
    expect(plain.d).toBeGreaterThan(3)
    const tail = await auto(KEY)
    expect(tail.d).toBeLessThanOrEqual(1)
    expect(uncut(tail.r).every((w) => w.severity === 'info')).toBe(true)
  })

  it('primitive cells keep their rules', async () => {
    const s = await setup()
    const sharp = { kind: 'rectangle', length: '12', width: '8', cornerRadius: '0' }
    await add(s, { cell: sharp })
    const codes = (await tool(s, '4')).warnings.map((w) => w.code)
    expect(codes).not.toContain('dfm.restMaterial')
    expect(codes.length).toBeGreaterThan(0)
  })

  it('corner reliefs, inverted and clipped cells of a drawing resolve', async () => {
    const s = await setup()
    await shape(s, KEY)
    await add(s, { reliefs: { kind: 'dogbone' } })
    await tool(s, '3')
    for (const args of [
      { reliefs: null, invert: true },
      { invert: false, fit: 'clip' },
    ]) {
      const r = (await s.run('design.pattern.update', {
        partId: s.partId,
        featureId: 'pattern1',
        ...args,
      })) as Result
      expect(r.cells, JSON.stringify(args)).toBeGreaterThan(0)
    }
  })

  it('where the 2D library gives up, that is said', async () => {
    const failing: typeof region2d = {
      ...region2d,
      offset: (r, d) =>
        d < -1.9 && d > -2.1
          ? Err(new AppError('geometry.evaluation', 'the 2D library failed'))
          : region2d.offset(r, d),
    }
    const s = await designSetup({ services: { region2d: failing } })
    await shape(s, KEY)
    await add(s)
    expect(uncut(await tool(s, '4'))).toMatchObject([{ params: { unknown: true } }])
    expect(uncut(await tool(s, '3'))[0]!.params).not.toHaveProperty('unknown')
  })

  it('a busy drawing: tool chosen, uncut told; over 50 000 lines refused', async () => {
    const s = await setup()
    const pts = Array.from({ length: 600 }, (_, i) => {
      const [t, r] = [(i * Math.PI) / 300, i % 2 === 0 ? 2.5 : 2.2]
      return [(r * Math.cos(t)).toFixed(4), (r * Math.sin(t)).toFixed(4)]
    })
    const segments = [...pts.slice(1), pts[0]!].map((to) => ({ kind: 'line', to }))
    await shape(s, [{ kind: 'path', closed: true, start: pts[0], segments }])
    expect((await add(s, { spacing: { gap: '10' } })).cells).toBeGreaterThan(10)
    await s.run('project.apply', {})
    const [w] = uncut(await tool(s, '1'))
    expect(w!.params['share'] as number).toBeGreaterThan(0.05)
    const e = await s.fail(
      'design.pattern.update',
      { partId: s.partId, featureId: 'pattern1', spacing: { gap: '0.5' }, margin: '0' },
      'model.invariant',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'patternTooMany', params: { max: 50_000 } })
  })
})
