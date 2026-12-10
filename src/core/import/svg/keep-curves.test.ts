// Keep curves (shape curves DF457): which SVG subpaths keep their Béziers, the kept steps against
// the fitted chain (same ends, same outline within the chord tolerance), loops the fill turned
// round, the fallbacks to fitted elements, the report, and the shape items they become (resolved
// through the real 2D port within the tolerance of the fitted import).
// Spec: docs/modes/shape-curves.md#imports
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { mapItem, resolveShape } from '../../design/shape'
import { svgShapeItems } from '../../design/shape-import'
import { bezierPoint } from '../../geometry/2d/bezier'
import { elementPointAt } from '../../geometry/2d/measure'
import { regionLoops, signedArea, type Element } from '../../geometry/2d/model'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { curveDeviation, sampleCurve } from '../../geometry/2d/testing/curve-oracle'
import { CHORD_TOLERANCE, type Vec2 } from '../../geometry/model'
import { importSvg, type SvgImportOptions, type SvgShapeItem } from './import'
import type { KeptCurves } from './keep-curves'

const port = nodeRegion2d()
const MM = 'xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100"'
const doc = (body: string): string => `<svg ${MM}>${body}</svg>`
const KEEP = { keepCurves: true } as const
const items = (svg: string, o: SvgImportOptions = KEEP): SvgShapeItem[] =>
  importSvg(svg, o)
    .unwrap()
    .shapes.flatMap((s) => s.items)

/** Every point of the kept steps, the Béziers sampled densely. */
function curvePoints(c: KeptCurves): Vec2[] {
  const pts: Vec2[] = []
  let at = c.start
  for (const s of c.steps) {
    if (s.kind === 'bezier') {
      const b = { p0: at, c1: s.c1, c2: s.c2, p3: s.to }
      pts.push(...sampleCurve((t) => bezierPoint(b, t), 400))
      at = s.to
    } else {
      pts.push(s.element.a, s.element.b)
      at = s.element.b
    }
  }
  return pts
}

const chainOf = (i: SvgShapeItem): readonly Element[] =>
  i.kind === 'loop' ? i.loop.elements : i.path.elements

// a drop: a line base and two cubics; y down in SVG, so the fill turns it round
const DROP = '<path d="M10,80 L90,80 C90,40 60,10 50,10 C40,10 10,40 10,80 Z"/>'

describe('Keep curves in the SVG import (DF457)', () => {
  it('keeps the cubics of a drawn loop; the fitted chain matches them', () => {
    const [item] = items(doc(DROP))
    expect(item!.kind).toBe('loop')
    const c = item!.curves!
    expect(c.beziers).toBe(2)
    expect(c.steps.map((s) => s.kind)).toEqual(['element', 'bezier', 'bezier'])
    // the same start and the same outline as the fitted chain
    const chain = chainOf(item!)
    expect(c.start).toEqual(chain[0]!.a)
    expect(curveDeviation(curvePoints(c), chain)).toBeLessThanOrEqual(CHORD_TOLERANCE)
    // closed: the last step ends at the start exactly
    const last = c.steps[c.steps.length - 1]!
    expect(last.kind === 'bezier' && last.to).toEqual(c.start)
    const r = importSvg(doc(DROP), KEEP).unwrap().report
    expect(r.beziersKept).toBe(2)
    expect(r.beziersFitted).toBe(0)
  })

  it('turns the curves round with a loop the fill turned round', () => {
    const [item] = items(doc(DROP))
    // the loop is counter-clockwise in the shape frame (an add); so are its curves
    expect(signedArea({ elements: chainOf(item!) })).toBeGreaterThan(0)
    const c = item!.curves!
    const pts = curvePoints(c)
    let a = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!
      const q = pts[(i + 1) % pts.length]!
      a += (p[0] * q[1] - q[0] * p[1]) / 2
    }
    expect(a).toBeGreaterThan(0)
  })

  it('off by default (D-se-3): fitted as before', () => {
    const [item] = items(doc(DROP), {})
    expect(item!.curves).toBeUndefined()
    const r = importSvg(doc(DROP)).unwrap().report
    expect(r.beziersFitted).toBe(2)
    expect(r.beziersKept).toBeUndefined()
  })

  it('a loop the fill rebuilt, lines only, and a polygon keep their fitted elements', () => {
    // two overlapping drops: the fill repairs them into one loop
    const twin = doc(`${DROP}<path d="M30,80 L110,80 C110,40 80,10 70,10 C60,10 30,40 30,80 Z"/>`)
    const r = importSvg(twin, { ...KEEP, split: 'file' }).unwrap()
    expect(r.report.loopsRepaired).toBeGreaterThan(0)
    expect(r.shapes.flatMap((s) => s.items).every((i) => i.curves === undefined)).toBe(true)
    expect(items(doc('<path d="M10,10 L90,10 L90,90 Z"/>'))[0]!.curves).toBeUndefined()
    expect(items(doc('<polygon points="10,10 90,10 50,90"/>'))[0]!.curves).toBeUndefined()
  })

  it('an open path keeps its curves; split at level stops it keeps its elements', () => {
    const wave = '<path fill="none" stroke="#000" d="M10,50 C30,10 50,90 70,50 S90,10 95,50"/>'
    const [open] = items(doc(wave))
    expect(open!.kind).toBe('path')
    expect(open!.curves?.beziers).toBe(2)
    const stops = wave.replace('<path ', '<path data-level="0 1 0" ')
    const [split] = items(doc(stops))
    expect(split!.curves).toBeUndefined()
  })

  it('quadratics are kept as their exact cubics; elliptical arcs stay fitted arcs', () => {
    const [q] = items(doc('<path d="M10,80 Q50,0 90,80 Z"/>'))
    expect(q!.curves?.beziers).toBe(1)
    const [e] = items(doc('<path d="M10,80 C10,50 30,30 50,30 A40,50 0 0 1 90,80 Z"/>'))
    const kinds = e!.curves!.steps.map((s) => (s.kind === 'bezier' ? 'bezier' : s.element.kind))
    // turned round by the fill (y down): closing line, the ellipse's arcs, then the cubic
    expect(kinds[0]).toBe('line')
    expect(kinds[kinds.length - 1]).toBe('bezier')
    expect(kinds.slice(1, -1).every((k) => k === 'arc')).toBe(true)
  })

  it('the shape items resolve to the fitted outline within the chord tolerance', () => {
    const shape = importSvg(doc(DROP), KEEP).unwrap().shapes[0]!
    const kept = expectOk(svgShapeItems(shape, 'mm'))
    const p = kept[0]!
    expect(p.kind === 'path' && p.segments.map((s) => s.kind)).toEqual(['line', 'bezier', 'bezier'])
    const def = kept.map((i) => mapItem(i, (q) => q.canonical))
    const r = expectOk(resolveShape(port, def))
    if (r.kind !== 'region') throw new Error('region expected')
    const resolved = regionLoops(r.region)[0]!.elements
    const fitted = shape.items[0]!.kind === 'loop' ? shape.items[0]!.loop.elements : []
    // both within 0.01 mm of the same cubics: within 0.02 mm of each other
    const pts = fitted.flatMap((e) =>
      Array.from({ length: 33 }, (_, k) => elementPointAt(e, k / 32).point),
    )
    expect(curveDeviation(pts, resolved)).toBeLessThanOrEqual(2 * CHORD_TOLERANCE)
  })
})
