// DXF reading (IM1): sections, units, every entity against analytic values, the spline against an
// independent Cox–de Boor oracle, errors and a never-throws fuzz. Doc: docs/modes/import.md#reading
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import type { Seg } from '../common/seg'
import { readDrawing } from './drawing'
import { bulgeSeg } from './entities'
import { decodeDxf, readDxf } from './read'
import { DXF_FIXTURES, TRAY_OUTLINE } from './testing/fixtures'
import { lineE, splineE, writeDxf } from './testing/write'

const drawing = (name: string, unit?: 'mm' | 'in') =>
  expectOk(readDrawing(DXF_FIXTURES[name]!, unit === undefined ? {} : { unit }))

const segPoint = (s: Seg, t: number) => {
  if (s.kind === 'line') return { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }
  if (s.kind === 'ellipse') {
    const th = s.t0 + s.dt * t
    return {
      x: s.c.x + s.u.x * Math.cos(th) + s.v.x * Math.sin(th),
      y: s.c.y + s.u.y * Math.cos(th) + s.v.y * Math.sin(th),
    }
  }
  throw new Error('cubic')
}

describe('readDxf', () => {
  it('reads the R12 tray: version, layers, closed polylines and the groove line', () => {
    const d = drawing('tray-top')
    expect(d.release).toBe('R12')
    expect(d.unit).toBe('mm')
    expect(d.unitAssumed).toBe(true)
    expect(d.layers.map((l) => l.name)).toEqual([
      'CONTORNO_EXTERIOR',
      'PROF_17_00',
      'PASANTE',
      'MUESCA_EJE_FRESA_PROF_3_00',
      'CARA_SUPERIOR',
    ])
    expect(d.walk.imported).toEqual({ POLYLINE: 4, LINE: 1 })
    const outline = d.walk.pieces.find((p) => p.layer === 'CONTORNO_EXTERIOR')!
    expect(outline.closed).toBe(true)
    // 1 start vertex + 4 × 61 corner vertices, the closing segment implicit
    expect(outline.segs).toHaveLength(245)
    const last = outline.segs.at(-1)!
    expect(last.kind === 'line' && last.b).toEqual({ x: 0, y: -TRAY_OUTLINE.h / 2 })
    const groove = d.walk.pieces.find((p) => p.type === 'LINE')!
    expect(groove.closed).toBe(false)
    expect(groove.segs[0]).toEqual({
      kind: 'line',
      a: { x: -12.5, y: -40 },
      b: { x: 12.5, y: -40 },
    })
  })

  it('reads units: $INSUNITS mm and inch, the unit option overrides', () => {
    expect(drawing('entities').unitAssumed).toBe(false)
    const inch = drawing('inch')
    expect(inch.unit).toBe('in')
    const s = inch.walk.pieces[0]!.segs[0]!
    expect(s.kind === 'line' && s.b).toEqual({ x: 50.8, y: 0 })
    const asMm = drawing('inch', 'mm')
    const t = asMm.walk.pieces[0]!.segs[0]!
    expect(t.kind === 'line' && t.b).toEqual({ x: 2, y: 0 })
  })

  it('reads bulges, circles, a mirrored circle and arc, an insert, an ellipse, text and hidden layers', () => {
    const d = drawing('entities')
    const outline = d.walk.pieces.find((p) => p.layer === 'OUTLINE')!
    expect(outline.closed).toBe(true)
    const corner = outline.segs[1]!
    expect(corner.kind).toBe('ellipse')
    if (corner.kind === 'ellipse') {
      // the bulge is written with 4 decimals, as CAD exports do
      expect(corner.c.x).toBeCloseTo(35, 3)
      expect(corner.c.y).toBeCloseTo(-20, 3)
      expect(Math.hypot(corner.u.x, corner.u.y)).toBeCloseTo(5, 3)
      expect(corner.dt).toBeCloseTo(Math.PI / 2, 4)
      expect([corner.a, corner.b]).toEqual([
        { x: 35, y: -25 },
        { x: 40, y: -20 },
      ])
    }
    const circles = d.walk.pieces.filter((p) => p.layer === 'HOLES')
    const centres = circles.map((p) => {
      const s = p.segs[0]!
      return s.kind === 'ellipse' ? [s.c.x, s.c.y, Math.hypot(s.u.x, s.u.y)] : []
    })
    expect(centres[0]).toEqual([30, 15, 3])
    expect(centres[1]).toEqual([-30, -15, 3]) // drawn at x 30 with extrusion −Z
    expect(centres[2]![0]).toBeCloseTo(0, 9) // the BORE block, scaled 1.5 and rotated
    expect(centres[2]![1]).toBeCloseTo(15, 9)
    expect(centres[2]![2]).toBeCloseTo(3, 9)
    expect(d.walk.inserts).toBe(1)
    // the mirrored arc is the slot's left half: from (−10, −5) through (−15, 0) to (−10, 5)
    const arcs = d.walk.pieces.filter((p) => p.type === 'ARC')
    const left = arcs[1]!.segs[0]!
    const pts = [0, 0.5, 1].map((t) => segPoint(left, t))
    expect(pts[0]!.x).toBeCloseTo(-10, 9)
    expect(pts[0]!.y).toBeCloseTo(-5, 9)
    expect(pts[1]!.x).toBeCloseTo(-15, 9)
    expect(pts[2]!.y).toBeCloseTo(5, 9)
    const ellipse = d.walk.pieces.find((p) => p.type === 'ELLIPSE')!
    expect(ellipse.closed).toBe(true)
    expect(ellipse.segs).toHaveLength(2)
    expect(segPoint(ellipse.segs[0]!, 0.5).y).toBeCloseTo(-12 + 3, 9)
    expect(d.walk.texts).toEqual([{ layer: 'NOTES', text: 'TRAY 80X50 MDF' }])
    expect(d.walk.skipped).toEqual({ TEXT: 1 })
    expect(d.layers.find((l) => l.name === 'HIDDEN')!.hidden).toBe(true)
    expect(d.layers.find((l) => l.name === 'OUTLINE')!.hidden).toBe(false)
  })

  it('samples a spline within 1 µm of an independent Cox–de Boor evaluation', () => {
    const ctrl = [
      [-35, 8],
      [-30, 18],
      [-22, 2],
      [-15, 14],
      [-12, 8],
    ] as const
    const d = drawing('entities')
    const spline = d.walk.pieces.find((p) => p.type === 'SPLINE')!
    expect(spline.sampled).toBe(true)
    const first = spline.segs[0]!
    const last = spline.segs.at(-1)!
    expect(first.kind === 'line' && first.a).toEqual({ x: -35, y: 8 })
    expect(last.kind === 'line' && last.b.x).toBeCloseTo(-12, 9)
    // oracle: basis functions on the clamped uniform knots, dense parameter grid
    const knots = [0, 0, 0, 0, 0.5, 1, 1, 1, 1]
    const basis = (i: number, p: number, t: number): number => {
      if (p === 0)
        return knots[i]! <= t &&
          (t < knots[i + 1]! || (t === 1 && knots[i + 1] === 1 && knots[i]! < 1))
          ? 1
          : 0
      const a = knots[i + p]! - knots[i]!
      const b = knots[i + p + 1]! - knots[i + 1]!
      return (
        (a > 0 ? ((t - knots[i]!) / a) * basis(i, p - 1, t) : 0) +
        (b > 0 ? ((knots[i + p + 1]! - t) / b) * basis(i + 1, p - 1, t) : 0)
      )
    }
    const curve: [number, number][] = []
    for (let k = 0; k <= 20_000; k++) {
      const t = k / 20_000
      let x = 0
      let y = 0
      ctrl.forEach((c, i) => {
        const n = basis(i, 3, t)
        x += n * c[0]
        y += n * c[1]
      })
      curve.push([x, y])
    }
    const near = (q: { x: number; y: number }) =>
      Math.min(...curve.map((c) => Math.hypot(c[0] - q.x, c[1] - q.y)))
    for (const s of spline.segs) {
      if (s.kind !== 'line') throw new Error('line')
      expect(near(s.a)).toBeLessThan(2e-3) // grid spacing bound
      expect(near(segPoint(s, 0.5))).toBeLessThan(2e-3)
    }
  })

  it('makes exact bulge arcs: a half circle and a negative (clockwise) quarter', () => {
    const half = bulgeSeg({ x: 0, y: 0 }, { x: 10, y: 0 }, 1)
    expect(half.kind === 'ellipse' && [half.c, half.dt]).toEqual([{ x: 5, y: 0 }, Math.PI])
    const q = bulgeSeg({ x: 0, y: 0 }, { x: 5, y: 5 }, -Math.tan(Math.PI / 8))
    if (q.kind !== 'ellipse') throw new Error('arc')
    expect(q.dt).toBeCloseTo(-Math.PI / 2, 12)
    expect(q.c.x).toBeCloseTo(5, 12)
    expect(q.c.y).toBeCloseTo(0, 12)
    expect(segPoint(q, 1).x).toBeCloseTo(5, 12)
  })

  it('refuses binary DXF, DWG, non-DXF text and unknown units', () => {
    const rule = (text: string) =>
      expectErrCode(readDrawing(text), 'input.malformed').issues?.[0]?.rule
    expect(rule('AutoCAD Binary DXF\r\n\x1a\x00')).toBe('dxfBinary')
    expect(rule('AC1032\x00\x00\x00')).toBe('dxfDwg')
    expect(rule('<svg/>')).toBe('dxfSyntax')
    expect(rule('0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n13\n0\nENDSEC\n0\nEOF\n')).toBe(
      'dxfUnits',
    )
    expect(
      expectErrCode(
        readDrawing(DXF_FIXTURES['gaps']!, { limits: { maxBytes: 100 } }),
        'input.malformed',
      ).issues?.[0]?.rule,
    ).toBe('dxfLimit')
  })

  it('reads a truncated file up to the cut with a warning', () => {
    const text = DXF_FIXTURES['gaps']!
    const cut = text.slice(0, text.indexOf('NEARLY', text.indexOf('ENTITIES')))
    const d = expectOk(readDrawing(cut))
    expect(d.walk.warnings.some((w) => w.rule === 'dxfTruncated')).toBe(true)
    expect(d.walk.imported['LINE']).toBe(7)
  })

  it('skips 3D polylines, tilted entities and paper space, counted', () => {
    const tilted = {
      ...lineE('A', [0, 0], [1, 0]),
      type: 'CIRCLE',
      pairs: [
        [10, 0],
        [20, 0],
        [40, 2],
        [210, 1],
        [220, 0],
        [230, 1],
      ] as const,
    }
    const paper = {
      ...lineE('A', [0, 0], [1, 0]),
      pairs: [...lineE('A', [0, 0], [1, 0]).pairs, [67, 1] as const],
    }
    const text = writeDxf({
      version: 'R12',
      layers: [{ name: 'A', color: 1 }],
      entities: [
        tilted,
        paper,
        {
          type: 'POLYLINE',
          layer: 'A',
          pairs: [
            [66, 1],
            [70, 8],
          ],
          vertices: [{ at: [0, 0] }, { at: [1, 1] }],
        },
        { type: '3DFACE', layer: 'A', pairs: [] },
        splineE('A', 3, [
          [0, 0],
          [1, 1],
          [2, 0],
          [3, 1],
        ]),
      ],
    })
    const d = expectOk(readDrawing(text))
    expect(d.walk.skipped).toEqual({ CIRCLE: 1, paperSpace: 1, 'POLYLINE 3D': 1, '3DFACE': 1 })
    expect(d.walk.warnings.map((w) => w.rule)).toContain('ocsTilted')
    expect(d.walk.imported).toEqual({ SPLINE: 1 })
  })

  it('decodes UTF-8 and, when that fails, the code page', () => {
    const utf8 = new TextEncoder().encode(
      '0\nSECTION\n2\nTABLES\n0\nLAYER\n2\nPROFUNDIDAD_AÑO\n0\nENDSEC\n0\nEOF\n',
    )
    expect(decodeDxf(utf8)).toContain('AÑO')
    const cp = new Uint8Array([
      ...new TextEncoder().encode('9\n$DWGCODEPAGE\n3\nANSI_1252\n2\nA'),
      0xd1,
      0x0a,
    ])
    expect(decodeDxf(cp)).toContain('AÑ')
    const doc = expectOk(readDxf(decodeDxf(utf8)))
    expect([...doc.layers.keys()]).toEqual(['PROFUNDIDAD_AÑO'])
  })

  it('never throws on truncated or garbled files', () => {
    let seed = 7
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed / 2 ** 31
    }
    for (const text of Object.values(DXF_FIXTURES))
      for (let k = 0; k < 25; k++) {
        const cut = text.slice(0, Math.floor(rnd() * text.length))
        expect(() => readDrawing(cut)).not.toThrow()
        const chars = [...text.slice(0, 4000)]
        for (let j = 0; j < 20; j++)
          chars[Math.floor(rnd() * chars.length)] = String.fromCharCode(Math.floor(rnd() * 128))
        expect(() => readDrawing(chars.join(''))).not.toThrow()
      }
  })
})
