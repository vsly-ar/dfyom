/**
 * DXF import core (IM2): DXF text → shapes of closed loops and open paths of lines and arcs (mm,
 * the drawing's world frame) plus a layer list and the import report. Pure and headless;
 * `design.shape.import` reads the file in a worker task (`dxf.import`) and calls `importDxf`.
 * Doc: docs/modes/import.md#dxf-import
 *
 * Pipeline: reader and entities (`drawing.ts`) → per layer the open pieces joined within the join
 * tolerance (`join.ts`) → each chain fitted (exact lines and arcs, ellipses as biarcs; the SVG
 * importer's `buildChain`) → faceted polyline runs refitted with arcs (`polylines.ts`) → per
 * group the even-odd fill (a loop inside another is a hole; crossings repaired) → shapes.
 */
import { Ok, type AppResult } from '../../../shared/result'
import {
  chainBounds,
  signedArea,
  type Bounds2,
  type Element,
  type Loop,
} from '../../geometry/2d/model'
import { windingNumber, elementPointAt } from '../../geometry/2d/measure'
import { buildChain, emptyStats, type ChainStats } from '../common/chain'
import { fillLoops } from '../common/fill'
import type { SvgImportReport, SvgShape, SvgShapeItem } from '../svg'
import { DXF_LIMITS, readDrawing, type DxfLimits, type DxfUnit } from './drawing'
import { dxfError } from './read'
import { emptyJoinStats, joinPieces } from './join'
import { emptyPolylineStats, fitChainPolylines } from '../common/polylines'
import type { Piece } from './entities'

/** How the drawing becomes shapes (`element` reads as `loop` for DXF). */
export type DxfSplit = 'layer' | 'file' | 'loop'

export interface DxfImportOptions {
  readonly unit?: DxfUnit
  /** Default `layer`. */
  readonly split?: DxfSplit
  /** Ends within this are welded (mm, default 0.01, up to 0.5). */
  readonly joinTolerance?: number
  /** Refit faceted polylines with arcs (default on, IQ6). */
  readonly fitPolylines?: boolean
  /** Fit tolerance of the polyline fit (mm, default 0.01). */
  readonly fitTolerance?: number
  /** Only these layers (names as in the file); default all. */
  readonly layers?: readonly string[]
  readonly limits?: Partial<DxfLimits>
}

export const DXF_DEFAULTS = { joinTolerance: 0.01, fitTolerance: 0.01 } as const

/** A shape of the import: as an SVG shape (so `svgShapeItems` builds its items) plus its layer. */
export interface DxfShape extends SvgShape {
  readonly layer: string
}

/** One layer of the file as the import read it (the mapping's row, IM3 adds hints). */
export interface DxfLayerSummary {
  readonly name: string
  /** AutoCAD colour index. */
  readonly color: number
  /** Off or frozen in the file. */
  readonly hidden: boolean
  /** Entities imported on it. */
  readonly entities: number
  readonly loops: number
  readonly openPaths: number
  /** Exact bounds of its geometry (mm). */
  readonly bounds?: Bounds2
  /** Filled area of its loops (mm², holes subtracted). */
  readonly area: number
  /** Ids of its shapes are given by the command; here the indexes into `shapes`. */
  readonly shapes: readonly number[]
}

export interface DxfReportExtra {
  readonly version: string
  readonly release: string
  readonly inserts: number
  readonly joinTolerance: number
  readonly fitPolylines: boolean
  readonly fitTolerance: number
  /** Polyline runs refitted: lines in, elements out, the largest vertex deviation (mm). */
  readonly polylines: {
    readonly runs: number
    readonly segmentsIn: number
    readonly elementsOut: number
    readonly maxDeviation: number
  }
  readonly largestGap: number
  readonly branches: number
  readonly nearlyClosed: number
  readonly texts: readonly { readonly layer: string; readonly text: string }[]
  readonly hiddenLayers: readonly string[]
}

/** The SVG report's facts (so the report dialog reads both) plus the DXF's own. */
export interface DxfImportReport extends SvgImportReport {
  readonly dxf: DxfReportExtra
}

export interface DxfImport {
  readonly shapes: readonly DxfShape[]
  readonly layers: readonly DxfLayerSummary[]
  readonly report: DxfImportReport
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6

/** The middle of a loop's longest element (containment of holes in outer loops). */
function probe(l: Loop) {
  let best = l.elements[0]!
  let bl = -1
  for (const e of l.elements) {
    const p = elementPointAt(e, 0)
    const q = elementPointAt(e, 1)
    const len = Math.hypot(q.point[0] - p.point[0], q.point[1] - p.point[1])
    if (len > bl) {
      bl = len
      best = e
    }
  }
  return elementPointAt(best, 0.5).point
}

/**
 * Imports a DXF drawing. Never throws: unreadable files and the limits are `input.malformed`
 * (rules of `read.ts`/`drawing.ts`, `dxfEmpty` when nothing is left, `dxfLimit`).
 */
export function importDxf(text: string, options: DxfImportOptions = {}): AppResult<DxfImport> {
  const limits: DxfLimits = { ...DXF_LIMITS, ...options.limits }
  const read = readDrawing(text, {
    ...(options.unit === undefined ? {} : { unit: options.unit }),
    limits,
  })
  if (read.isErr()) return read
  const d = read.unwrap()
  const w = d.walk
  const joinTol = Math.min(Math.max(options.joinTolerance ?? DXF_DEFAULTS.joinTolerance, 1e-6), 0.5)
  const fitTol = Math.min(Math.max(options.fitTolerance ?? DXF_DEFAULTS.fitTolerance, 0.001), 1)
  const fitPolylines = options.fitPolylines ?? true
  const split = options.split ?? 'layer'
  const only = options.layers === undefined ? undefined : new Set(options.layers)

  // pieces by layer, in the layer table's order
  const byLayer = new Map<string, Piece[]>()
  for (const l of d.layers) byLayer.set(l.name, [])
  for (const p of w.pieces)
    if (only === undefined || only.has(p.layer)) byLayer.get(p.layer)!.push(p)

  const stats: ChainStats = emptyStats()
  const join = emptyJoinStats()
  const poly = emptyPolylineStats()
  let elements = 0
  let dropped = 0
  /** Per layer: its loops and open paths after fitting. */
  const fitted = new Map<string, { loops: Loop[]; opens: Element[][] }>()
  for (const [layer, pieces] of byLayer) {
    if (pieces.length === 0) continue
    const loops: Loop[] = []
    const opens: Element[][] = []
    for (const j of joinPieces(pieces, joinTol, join)) {
      const chain = buildChain(j.segs, j.closed, stats)
      if (chain === undefined) {
        dropped++
        continue
      }
      const els =
        fitPolylines || j.sampled
          ? fitChainPolylines(
              chain.elements,
              chain.closed,
              { tolerance: fitTol, always: j.sampled },
              poly,
            )
          : chain.elements
      elements += els.length
      if (elements > limits.maxElements)
        return dxfError(
          'dxfLimit',
          `the drawing has more elements than the limit (${limits.maxElements}) after fitting`,
          {
            limit: limits.maxElements,
          },
        )
      if (chain.closed) loops.push({ elements: els })
      else opens.push([...els])
    }
    fitted.set(layer, { loops, opens })
  }

  // groups: per layer (default), the whole file, or per layer then per outer loop
  const groups: { name: string; layer: string; layers: string[] }[] =
    split === 'file'
      ? [{ name: 'Drawing', layer: '', layers: [...fitted.keys()] }]
      : [...fitted.keys()].map((l) => ({ name: l, layer: l, layers: [l] }))
  const shapes: DxfShape[] = []
  let repaired = 0
  let unclosed = 0
  for (const g of groups) {
    const loops = g.layers.flatMap((l) => fitted.get(l)!.loops)
    const fill = fillLoops(loops.length > 0 ? [{ rule: 'evenodd', loops }] : [])
    repaired += fill.repaired
    dropped += fill.dropped
    unclosed += fill.unclosed
    const items: SvgShapeItem[] = fill.loops.map((l) => ({ kind: 'loop', op: l.op, loop: l.loop }))
    const element = g.layer === '' ? 'file' : g.layer
    if (split === 'loop') {
      const outers = items.filter((i) => i.kind === 'loop' && i.op === 'add')
      const per = outers.map((o): SvgShapeItem[] => [o])
      for (const h of items) {
        if (h.kind !== 'loop' || h.op !== 'subtract') continue
        for (let k = outers.length - 1; k >= 0; k--) {
          const o = outers[k]!
          if (o.kind === 'loop' && windingNumber(o.loop, probe(h.loop)) !== 0) {
            per[k]!.push(h)
            break
          }
        }
      }
      per.forEach((its, k) => {
        shapes.push({
          name: per.length > 1 ? `${g.name} ${k + 1}` : g.name,
          layer: g.layer,
          source: { element },
          items: its,
        })
      })
    } else if (items.length > 0) {
      shapes.push({ name: g.name, layer: g.layer, source: { element }, items })
    }
    const opens = g.layers.flatMap((l) => fitted.get(l)!.opens.map((els) => ({ l, els })))
    opens.forEach((o, k) => {
      shapes.push({
        name: items.length > 0 || opens.length > 1 ? `${g.name} path ${k + 1}` : g.name,
        layer: o.l,
        source: { element: o.l },
        items: [{ kind: 'path', path: { elements: o.els } }],
      })
    })
  }
  if (shapes.length === 0)
    return dxfError(
      'dxfEmpty',
      'the drawing has no lines, arcs, circles or polylines to import',
      {},
    )

  const warnings = [...w.warnings]
  if (repaired > 0)
    warnings.push({
      rule: 'loopsRepaired',
      message: `${repaired} crossing or overlapping loop(s) were rebuilt by the even-odd fill`,
    })
  if (unclosed > 0)
    warnings.push({
      rule: 'repairUnclosed',
      message: `${unclosed} edge chain(s) did not close after the repair and were dropped`,
    })
  if (join.branches > 0)
    warnings.push({
      rule: 'branches',
      message: `${join.branches} point(s) where three or more ends meet; the paths break there`,
    })
  if (join.nearlyClosed > 0)
    warnings.push({
      rule: 'nearlyClosed',
      message: `${join.nearlyClosed} open path(s) end within ${r6(10 * joinTol)} mm of their start; a larger join tolerance closes them`,
    })
  if (stats.forced > 0)
    warnings.push({
      rule: 'fitForced',
      message: `${stats.forced} curve piece(s) could not be fitted within the tolerance`,
    })
  const hiddenLayers = d.layers
    .filter((l) => l.hidden && byLayer.get(l.name)!.length > 0)
    .map((l) => l.name)
  if (hiddenLayers.length > 0)
    warnings.push({
      rule: 'hiddenLayers',
      message: `layers off or frozen in the file were imported: ${hiddenLayers.join(', ')}`,
    })

  // counts and layer rows
  let lines = 0
  let arcs = 0
  let loopsN = 0
  let openPaths = 0
  const all: Element[] = []
  for (const s of shapes)
    for (const i of s.items) {
      const ch = i.kind === 'loop' ? i.loop : i.path
      if (i.kind === 'loop') loopsN++
      else openPaths++
      for (const e of ch.elements) {
        all.push(e)
        if (e.kind === 'line') lines++
        else arcs++
      }
    }
  const layers: DxfLayerSummary[] = []
  for (const l of d.layers) {
    const f = fitted.get(l.name)
    const count = w.perLayer[l.name] ?? 0
    if (f === undefined && count === 0) continue
    if (only !== undefined && !only.has(l.name)) continue
    const own = shapes
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s.layer === l.name || (split === 'file' && x.s.layer === ''))
    const els = [...(f?.loops ?? []).flatMap((x) => x.elements), ...(f?.opens ?? []).flat()]
    const bounds = chainBounds(els)
    // the layer's own fill (even-odd), whatever the grouping
    const fill =
      f && f.loops.length > 0 ? fillLoops([{ rule: 'evenodd', loops: f.loops }]) : undefined
    const area = (fill?.loops ?? []).reduce(
      (a, x) => a + Math.abs(signedArea(x.loop)) * (x.op === 'add' ? 1 : -1),
      0,
    )
    layers.push({
      name: l.name,
      color: l.color,
      hidden: l.hidden,
      entities: count,
      loops: f?.loops.length ?? 0,
      openPaths: f?.opens.length ?? 0,
      ...(bounds ? { bounds } : {}),
      area: r6(area),
      shapes: own.map((x) => x.i),
    })
  }
  const bounds = chainBounds(all)
  const report: DxfImportReport = {
    ...(bounds ? { bounds } : {}),
    unit: d.unit,
    unitAssumed: d.unitAssumed,
    imported: w.imported,
    skipped: w.skipped,
    beziersFitted: stats.beziers,
    ellipticalArcsFitted: stats.ellipses,
    maxDeviation: r6(Math.max(stats.maxDeviation, poly.maxDeviation)),
    cornersAtCusps: stats.cusps,
    microCornersMerged: stats.microCorners,
    tinySegmentsMerged: stats.tinySegments,
    loopsRepaired: repaired,
    loopsDropped: dropped,
    gapsClosed: join.welds,
    loops: loopsN,
    openPaths,
    lines,
    arcs,
    warnings,
    dxf: {
      version: d.version,
      release: d.release,
      inserts: w.inserts,
      joinTolerance: joinTol,
      fitPolylines,
      fitTolerance: fitTol,
      polylines: { ...poly, maxDeviation: r6(poly.maxDeviation) },
      largestGap: r6(join.largestGap),
      branches: join.branches,
      nearlyClosed: join.nearlyClosed,
      texts: w.texts,
      hiddenLayers,
    },
  }
  return Ok({ shapes, layers, report })
}
