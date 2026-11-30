// DXF → shapes (IM2): layers as shapes, faceted polylines refitted with real radii within the fit
// tolerance, loose entities joined, gaps welded, branches and nearly closed paths reported, the
// split modes, the options and the limits. Doc: docs/modes/import.md#dxf-import
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { elementClosest } from '../../geometry/2d/measure'
import { arcRadius, signedArea, type Element } from '../../geometry/2d/model'
import { importDxf, type DxfImportOptions, type DxfShape } from '.'
import { DXF_FIXTURES, TRAY_CAVITY, TRAY_HOLE, TRAY_OUTLINE, trayTop } from './testing/fixtures'
import { lineE, roundedRect, writeDxf, type Xy } from './testing/write'

const imp = (name: string, o: DxfImportOptions = {}) => expectOk(importDxf(DXF_FIXTURES[name]!, o))
const elementsOf = (s: DxfShape): Element[] =>
  s.items.flatMap((i) => [...(i.kind === 'loop' ? i.loop : i.path).elements])
const radii = (els: readonly Element[]) =>
  els.flatMap((e) => (e.kind === 'arc' ? [arcRadius(e)] : []))
/** Largest distance of the drawn vertices from the fitted elements. */
const deviation = (els: readonly Element[], pts: readonly Xy[]) =>
  Math.max(
    ...pts.map((p) =>
      Math.min(
        ...els.map((e) => {
          const q = elementClosest(e, [p[0], p[1]])
          return Math.hypot(q[0] - p[0], q[1] - p[1])
        }),
      ),
    ),
  )

describe('importDxf', () => {
  it('imports the R12 tray: one shape per layer, corners fitted to their drawn radii', () => {
    const r = imp('tray-top')
    expect(r.shapes.map((s) => [s.name, s.source.element])).toEqual([
      ['CONTORNO_EXTERIOR', 'CONTORNO_EXTERIOR'],
      ['PROF_17_00', 'PROF_17_00'],
      ['PASANTE', 'PASANTE'],
      ['MUESCA_EJE_FRESA_PROF_3_00', 'MUESCA_EJE_FRESA_PROF_3_00'],
      ['CARA_SUPERIOR', 'CARA_SUPERIOR'],
    ])
    const [outline, cavity, hole] = r.shapes
    // 4 sides + 4 corners as biarcs on the R15 circle (4-decimal vertices)
    const o = elementsOf(outline!)
    expect(o.filter((e) => e.kind === 'line')).toHaveLength(4)
    for (const rr of radii(o)) expect(rr).toBeCloseTo(TRAY_OUTLINE.r, 2)
    for (const rr of radii(elementsOf(cavity!))) expect(rr).toBeCloseTo(TRAY_CAVITY.r, 2)
    // the 72-chord circle is one circle
    const h = elementsOf(hole!)
    expect(h).toHaveLength(2)
    for (const rr of radii(h)) expect(rr).toBeCloseTo(TRAY_HOLE.r, 3)
    // every drawn vertex within the fit tolerance (and the 4-decimal rounding)
    const drawn = trayTop.entities[0]!.vertices!.map((v) => v.at)
    expect(deviation(o, drawn)).toBeLessThanOrEqual(0.0101)
    const area = signedArea({ elements: o })
    const exact = TRAY_OUTLINE.w * TRAY_OUTLINE.h - (4 - Math.PI) * TRAY_OUTLINE.r ** 2
    expect(Math.abs(Math.abs(area) - exact)).toBeLessThan(0.5)
    // one run per faceted corner or circle (the long sides stay as drawn)
    expect(r.report.dxf.polylines.runs).toBe(13)
    expect(r.report.dxf.polylines.segmentsIn).toBeGreaterThan(780)
    expect(r.report.dxf.polylines.elementsOut).toBeLessThan(60)
    expect(r.report.maxDeviation).toBeLessThanOrEqual(0.01)
    expect(r.report).toMatchObject({ unit: 'mm', unitAssumed: true, loops: 4, openPaths: 1 })
    expect(r.report.dxf.release).toBe('R12')
  })

  it('keeps every facet with fitPolylines off', () => {
    const r = imp('tray-top', { fitPolylines: false, layers: ['CONTORNO_EXTERIOR'] })
    expect(r.shapes).toHaveLength(1)
    expect(elementsOf(r.shapes[0]!).length).toBeGreaterThan(240)
    expect(r.report.arcs).toBe(0)
    expect(r.report.dxf.polylines.runs).toBe(0)
  })

  it('keeps a drawn chamfer and the corners of long sides sharp', () => {
    // a 60 × 40 plate with one 2 mm × 45° chamfer and a faceted R5 corner
    const pts: Xy[] = [
      [0, 0],
      [58, 0],
      [60, 2],
      ...roundedRect([30, 20], 60, 40, 5, 12).slice(14, 27),
      [0, 40],
    ]
    const text = writeDxf({
      version: 'R12',
      layers: [{ name: 'P', color: 1 }],
      entities: [
        {
          type: 'POLYLINE',
          layer: 'P',
          pairs: [
            [66, 1],
            [70, 1],
          ],
          vertices: pts.map((at) => ({ at })),
        },
      ],
    })
    const els = elementsOf(expectOk(importDxf(text)).shapes[0]!)
    const chamfer = els.find((e) => e.kind === 'line' && e.a[0] === 58 && e.a[1] === 0)
    expect(chamfer).toMatchObject({ b: [60, 2] })
    for (const rr of radii(els)) expect(rr).toBeCloseTo(5, 2)
  })

  it('joins loose lines and arcs, welds small gaps, reports branches and nearly closed paths', () => {
    const e = imp('entities')
    const slot = e.shapes.find((s) => s.layer === 'SLOT_DEPTH_4_50')!
    expect(slot.items).toHaveLength(1)
    expect(slot.items[0]!.kind).toBe('loop')
    expect(Math.abs(signedArea({ elements: elementsOf(slot) }))).toBeCloseTo(
      20 * 10 + Math.PI * 25,
      6,
    )
    const g = imp('gaps')
    expect(g.report.gapsClosed).toBe(3)
    expect(g.report.dxf.largestGap).toBeCloseTo(0.005, 6)
    expect(g.report.dxf.branches).toBe(1)
    expect(g.report.dxf.nearlyClosed).toBe(1)
    expect(g.report.warnings.map((w) => w.rule)).toEqual(['branches', 'nearlyClosed'])
    const frame = g.shapes.find((s) => s.layer === 'FRAME')!
    expect(frame.items[0]!.kind).toBe('loop')
    // the T: the straight run first (its two collinear lines as one), the stem apart
    const tee = g.shapes.filter((s) => s.layer === 'TEE')
    expect(tee.map((s) => s.name)).toEqual(['TEE path 1', 'TEE path 2'])
    expect(elementsOf(tee[0]!)).toHaveLength(1)
    // a larger join tolerance closes the nearly closed path
    const wide = imp('gaps', { joinTolerance: 0.1, layers: ['NEARLY'] })
    expect(wide.shapes[0]!.items[0]!.kind).toBe('loop')
  })

  it('fits the spline within the tolerance and the ellipse as arcs', () => {
    const e = imp('entities')
    const curves = e.shapes.filter((s) => s.layer === 'CURVES')
    expect(curves.map((s) => s.items[0]!.kind)).toEqual(['loop', 'path'])
    expect(e.report.ellipticalArcsFitted).toBe(2)
    expect(e.report.maxDeviation).toBeLessThanOrEqual(0.01)
    // the spline's ends stay its end control points
    const sp = elementsOf(curves[1]!)
    expect(sp[0]!.a).toEqual([-35, 8])
    expect(sp.at(-1)!.b[0]).toBeCloseTo(-12, 9)
    expect(radii(sp).every((r) => r > 0.5)).toBe(true)
  })

  it('splits by file and by loop', () => {
    const file = imp('tray-top', { split: 'file' })
    expect(file.shapes.map((s) => s.name)).toEqual(['Drawing', 'Drawing path 1'])
    // even-odd over the whole file: the outline adds, CARA_SUPERIOR inside it subtracts, …
    expect(file.shapes[0]!.items.map((i) => i.kind === 'loop' && i.op).slice(0, 2)).toEqual([
      'add',
      'subtract',
    ])
    const parts = imp('parts', { split: 'loop' })
    expect(parts.shapes.map((s) => s.name)).toEqual([
      'DIVISION_TRASERA_ESPESOR_4_00',
      'DIVISION_LARGA_ESPESOR_4_00',
      'BLOQUE_ESQUINA_ALTO_40_00 1',
      'BLOQUE_ESQUINA_ALTO_40_00 2',
    ])
  })

  it('lists layers with counts, bounds, area and their shapes', () => {
    const r = imp('entities')
    const row = (n: string) => r.layers.find((l) => l.name === n)!
    expect(row('OUTLINE')).toMatchObject({ entities: 1, loops: 1, openPaths: 0, hidden: false })
    expect(row('OUTLINE').area).toBeCloseTo(80 * 50 - (4 - Math.PI) * 25, 1)
    expect(row('HOLES')).toMatchObject({ entities: 3, loops: 3 })
    expect(row('HIDDEN')).toMatchObject({ hidden: true, openPaths: 1 })
    expect(r.report.dxf.hiddenLayers).toEqual(['HIDDEN'])
    expect(r.layers.map((l) => l.name)).not.toContain('NOTES') // text only
    for (const l of r.layers) for (const i of l.shapes) expect(r.shapes[i]!.layer).toBe(l.name)
    expect(r.report.dxf.texts).toEqual([{ layer: 'NOTES', text: 'TRAY 80X50 MDF' }])
  })

  it('refuses an empty drawing and the element limit', () => {
    const empty = writeDxf({ version: 'R12', layers: [], entities: [] })
    expect(expectErrCode(importDxf(empty), 'input.malformed').issues?.[0]?.rule).toBe('dxfEmpty')
    const many = writeDxf({
      version: 'R12',
      layers: [{ name: 'L', color: 1 }],
      entities: Array.from({ length: 30 }, (_, k) => lineE('L', [0, k * 10], [100, k * 10])),
    })
    expect(
      expectErrCode(importDxf(many, { limits: { maxElements: 20 } }), 'input.malformed').issues?.[0]
        ?.rule,
    ).toBe('dxfLimit')
  })

  it('never throws on truncated or garbled files', () => {
    let seed = 11
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed / 2 ** 31
    }
    for (const text of Object.values(DXF_FIXTURES))
      for (let k = 0; k < 15; k++) {
        const cut = text.slice(0, Math.floor(rnd() * text.length))
        expect(() => importDxf(cut)).not.toThrow()
        const chars = [...text]
        for (let j = 0; j < 30; j++) {
          const at = Math.floor(rnd() * chars.length)
          if (chars[at] !== '\n') chars[at] = String.fromCharCode(48 + Math.floor(rnd() * 10))
        }
        expect(() => importDxf(chars.join(''))).not.toThrow()
      }
  })
})
