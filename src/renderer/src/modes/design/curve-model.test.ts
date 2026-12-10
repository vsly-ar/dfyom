// Type changes to and from a Curve (shape curves DF456) and the Smoothing field's sources
// (DF458/DF479): end point kept, the closest geometry, fillets beside a new Curve dropped.
// Doc: docs/modes/shape-curves.md#shape-editor
import { describe, expect, it } from 'vitest'
import { bezierPoint } from '../../../../core/geometry/2d/bezier'
import type { ShapeItemDTO, ShapeSegment } from '../../../../core/design/shape.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { arcThroughCurve, curveControls, retypeWithCurves, segmentVertices } from './curve-model'
import { itemNumbers, type ItemNumbers } from './shape-model'
import { smoothingEcho, smoothingShown, smoothingSource } from './SmoothingField'

const q = (source: string, kind: 'length' | 'scalar' = 'length'): QuantityDTO =>
  Quantity.parse(source, { kind, defaultUnit: kind === 'length' ? 'mm' : '1' })
    .unwrap()
    .toDTO()
const pt = (x: number, y: number): [QuantityDTO, QuantityDTO] => [q(String(x)), q(String(y))]

type Path = Extract<ItemNumbers, { kind: 'path' }>
function pathOf(segments: ShapeSegment<QuantityDTO>[]): {
  dto: Extract<ShapeItemDTO, { kind: 'path' }>
  path: Path
  sources: ShapeSegment<string>[]
} {
  const dto = {
    kind: 'path',
    op: 'add',
    start: pt(0, 0),
    segments,
    closed: false,
  } as unknown as Extract<ShapeItemDTO, { kind: 'path' }>
  const path = itemNumbers(dto) as Path
  const sources = segments.map((s) =>
    JSON.parse(
      JSON.stringify(s, (k, v) => (v && typeof v === 'object' && 'source' in v ? v.source : v)),
    ),
  ) as ShapeSegment<string>[]
  return { dto, path, sources }
}

describe('retype to a Curve', () => {
  it('a line: control points at its thirds (the same line), end kept, fillets beside it go', () => {
    const { dto, path, sources } = pathOf([{ kind: 'line', to: pt(30, 0) }])
    expect(curveControls(path, 0)).toEqual({ c1: [10, 0], c2: [20, 0] })
    const r = retypeWithCurves(path, sources, dto.segments, 0, 'bezier', 'mm')
    expect(r).toEqual({
      segment: { kind: 'bezier', c1: ['10', '0'], c2: ['20', '0'], to: ['30', '0'] },
      dropFillets: true,
    })
  })

  it('an arc: handles along its end tangents, 4/3·tan(sweep/4)·r long', () => {
    // a CCW quarter circle of r 10 from (0, 0) to (10, 10): it bulges right, centre (0, 10)
    const { path } = pathOf([
      { kind: 'arc', to: pt(10, 10), radius: q('10'), cw: false } as ShapeSegment<QuantityDTO>,
    ])
    const c = curveControls(path, 0)
    const h = (4 / 3) * Math.tan(Math.PI / 8) * 10
    expect(c.c1[0]).toBeCloseTo(h, 9)
    expect(c.c1[1]).toBeCloseTo(0, 9)
    expect(c.c2[0]).toBeCloseTo(10, 9)
    expect(c.c2[1]).toBeCloseTo(10 - h, 9)
    // the cubic's midpoint is on the circle within the standard one-cubic error (< 0.03 %)
    const m = bezierPoint({ p0: [0, 0], c1: c.c1, c2: c.c2, p3: [10, 10] }, 0.5)
    expect(Math.abs(Math.hypot(m[0], m[1] - 10) - 10)).toBeLessThan(10 * 3e-4)
  })

  it('a Curve to an arc through its midpoint; to a line drops the handles', () => {
    const { dto, path, sources } = pathOf([
      { kind: 'bezier', c1: pt(0, 5.5228), c2: pt(4.4772, 10), to: pt(10, 10) },
    ])
    const r = retypeWithCurves(path, sources, dto.segments, 0, 'arc', 'mm')
    expect(r.segment).toMatchObject({ kind: 'arc', to: ['10', '10'], cw: true })
    expect(Number((r.segment as { radius: string }).radius)).toBeCloseTo(10, 2)
    expect(retypeWithCurves(path, sources, dto.segments, 0, 'line', 'mm').segment).toEqual({
      kind: 'line',
      to: ['10', '10'],
    })
  })

  it('the arc through a curve: large past a half circle, none when straight', () => {
    const big = arcThroughCurve([0, 0], { c1: [-10, 15], c2: [20, 15], to: [10, 0] })
    expect(big).toMatchObject({ cw: true, large: true })
    expect(arcThroughCurve([0, 0], { c1: [1, 0], c2: [2, 0], to: [3, 0] })).toBeUndefined()
  })

  it('names the vertices at a segment’s ends', () => {
    const { path } = pathOf([
      { kind: 'line', to: pt(10, 0) },
      { kind: 'line', to: pt(10, 10) },
    ])
    expect(segmentVertices(path, 1)).toEqual([1, 2])
  })
})

describe('smoothing sources (in %)', () => {
  it('reads a typed bare number as a percentage', () => {
    expect(smoothingSource('60')).toBe('60%')
    expect(smoothingSource('60%')).toBe('60%')
    expect(smoothingSource('0.5 * 100%')).toBe('0.5 * 100%')
  })

  it('shows a stored share as its percentage', () => {
    expect(smoothingShown(q('0.6', 'scalar'))?.source).toBe('60')
    expect(smoothingShown(q('35%', 'scalar'))?.source).toBe('35%')
    expect(smoothingShown(q('0.6', 'scalar'))?.canonical).toBeCloseTo(0.6, 12)
    expect(smoothingShown(undefined)).toBeUndefined()
  })

  it('echoes a smoothing lowered to fit', () => {
    const used = [{ path: ['fillets', 0, 'smooth'], requested: 0.6, effective: 0.35 }]
    expect(smoothingEcho(used, ['fillets', 0, 'smooth'])).toBe('Smoothing 60 % → 35 % fits')
    expect(smoothingEcho(used, ['cornerSmooth'])).toBeUndefined()
    expect(
      smoothingEcho([{ path: ['cornerSmooth'], requested: 0.5, effective: 0.5 }], ['cornerSmooth']),
    ).toBeUndefined()
  })
})
