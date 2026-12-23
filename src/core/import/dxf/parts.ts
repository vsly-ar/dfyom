/**
 * Several parts in one DXF (IM4, IQ9): the drawing's outer loops that no other loop holds (each
 * one a part outline), the default choice between one part as drawn and one part per layer, the
 * groups of shapes per new part (per layer or per outline, everything inside an outline going
 * with it) and the import restricted to one group, so its layer rows and hints read as a file of
 * their own. Information layers (reference words, a round-over: `isInfoLayer`) neither make a part
 * nor go into one (DF190). Pure. Doc: docs/modes/import.md#several-parts-in-one-file
 */
import { elementPointAt, windingNumber } from '../../geometry/2d/measure'
import {
  chainBounds,
  signedArea,
  type Bounds2,
  type Element,
  type Loop,
} from '../../geometry/2d/model'
import type { DxfImport, DxfLayerSummary, DxfShape } from './import'
import { isInfoLayer, nameHint, readableLayerName } from './layer-words'
import { maxOf, minOf } from '../../../shared/long-arrays'

/** How a drawing becomes parts: `one` part as drawn, a part per `layer` or per `outline`. */
export type DxfParts = 'one' | 'layer' | 'outline'

/** A top-level outer loop: a part outline. */
export interface OuterLoop {
  /** Index into `dxf.shapes`. */
  readonly shape: number
  readonly layer: string
  readonly loop: Loop
  readonly bounds: Bounds2
}

/** One new part's shapes. */
export interface DxfPartGroup {
  /** Default part name: the layer's readable name, numbered per outline when it has several. */
  readonly name: string
  /** The layer of its outline(s). */
  readonly layer: string
  /** Indexes into `dxf.shapes`, in the import's order. */
  readonly shapes: readonly number[]
  /** Bounds of its outline(s), mm in the drawing frame. */
  readonly bounds: Bounds2
  /** The stock thickness the outline layer's name gives (mm). */
  readonly thickness?: number
}

const TOL = 0.01

const boundsInside = (b: Bounds2, o: Bounds2) =>
  b.min[0] >= o.min[0] - TOL &&
  b.min[1] >= o.min[1] - TOL &&
  b.max[0] <= o.max[0] + TOL &&
  b.max[1] <= o.max[1] + TOL

const boxArea = (b: Bounds2) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1])

/** The middle of a chain's longest element (a point on it, for containment tests). */
function probe(elements: readonly Element[]) {
  let best = elements[0]!
  let bl = -1
  for (const e of elements) {
    const a = elementPointAt(e, 0).point
    const b = elementPointAt(e, 1).point
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > bl) {
      bl = len
      best = e
    }
  }
  return elementPointAt(best, 0.5).point
}

/** Whether `inner` (a chain with bounds `b`) lies in the outer loop `o`. */
function holds(o: OuterLoop, elements: readonly Element[], b: Bounds2): boolean {
  if (!boundsInside(b, o.bounds) || boxArea(b) >= boxArea(o.bounds) - 1e-9) return false
  return windingNumber(o.loop, probe(elements)) !== 0
}

const union = (bs: readonly Bounds2[]): Bounds2 => ({
  min: [minOf(bs.map((b) => b.min[0])), minOf(bs.map((b) => b.min[1]))],
  max: [maxOf(bs.map((b) => b.max[0])), maxOf(bs.map((b) => b.max[1]))],
})

/** The layers of a drawing that are information (`isInfoLayer`), in the file's order. */
export const infoLayers = (dxf: DxfImport): string[] =>
  dxf.layers.filter((l) => l.shapes.length > 0 && isInfoLayer(l.name)).map((l) => l.name)

/**
 * The outer (`add`) loops no other loop of the drawing holds, in the import's order; loops on
 * information layers are none (a round-over path round an outline is not a part).
 */
export function outerLoops(dxf: DxfImport): OuterLoop[] {
  const all: OuterLoop[] = []
  dxf.shapes.forEach((s, shape) => {
    if (isInfoLayer(s.layer)) return
    for (const it of s.items) {
      if (it.kind !== 'loop' || it.op !== 'add') continue
      const bounds = chainBounds(it.loop.elements)
      if (bounds !== undefined) all.push({ shape, layer: s.layer, loop: it.loop, bounds })
    }
  })
  return all.filter((a) => !all.some((o) => o !== a && holds(o, a.loop.elements, a.bounds)))
}

/** The thickness hint of a layer's name (mm). */
const thicknessOf = (layer: string) => nameHint(layer).thickness

/**
 * IQ9's default: a part per layer when the outlines lie on layers whose names give different
 * thicknesses (the example's 4 mm dividers and 40 mm blocks), else one part as drawn.
 */
export function defaultParts(dxf: DxfImport): DxfParts {
  const outers = outerLoops(dxf)
  if (outers.length < 2) return 'one'
  const t = new Set(
    outers.flatMap((o) => (thicknessOf(o.layer) === undefined ? [] : [thicknessOf(o.layer)])),
  )
  return t.size >= 2 ? 'layer' : 'one'
}

/**
 * The new parts of a drawing imported per loop (`split: 'loop'`, one outer loop per shape): one
 * per outline layer (`layer`) or per outer loop (`outline`). Every other shape goes with the
 * part whose outline holds it, else with the part nearest to it; shapes on information layers go
 * into none. Names are the layer's readable name (`readableLayerName`), numbered "Name 1",
 * "Name 2" per outline when one layer has several.
 */
export function partGroups(dxf: DxfImport, mode: 'layer' | 'outline'): DxfPartGroup[] {
  const outers = outerLoops(dxf)
  const groups: { name: string; layer: string; outers: OuterLoop[]; shapes: Set<number> }[] = []
  const groupOf = new Map<OuterLoop, number>()
  for (const o of outers) {
    let g = mode === 'layer' ? groups.findIndex((x) => x.layer === o.layer) : -1
    if (g < 0) {
      g = groups.length
      groups.push({
        name: readableLayerName(o.layer),
        layer: o.layer,
        outers: [],
        shapes: new Set(),
      })
    }
    groups[g]!.outers.push(o)
    groups[g]!.shapes.add(o.shape)
    groupOf.set(o, g)
  }
  if (groups.length === 0) return []
  // several outlines of one layer, a part each: numbered in the file's order
  if (mode === 'outline')
    for (const layer of new Set(groups.map((g) => g.layer))) {
      const same = groups.filter((g) => g.layer === layer)
      if (same.length > 1) same.forEach((g, k) => (g.name = `${g.name} ${k + 1}`))
    }
  dxf.shapes.forEach((s, i) => {
    if (groups.some((g) => g.shapes.has(i)) || isInfoLayer(s.layer)) return
    const els = s.items.flatMap((it) => [...(it.kind === 'loop' ? it.loop : it.path).elements])
    const b = chainBounds(els)
    if (b === undefined) return
    const inside = outers.find((o) => holds(o, els, b))
    let g = inside === undefined ? undefined : groupOf.get(inside)
    if (g === undefined) {
      // outside every outline: the nearest one (by bounds centres)
      const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2]
      let best = Infinity
      for (const o of outers) {
        const d = Math.hypot(
          (o.bounds.min[0] + o.bounds.max[0]) / 2 - c[0]!,
          (o.bounds.min[1] + o.bounds.max[1]) / 2 - c[1]!,
        )
        if (d < best) {
          best = d
          g = groupOf.get(o)
        }
      }
    }
    groups[g!]!.shapes.add(i)
  })
  return groups.map((g) => {
    const t = thicknessOf(g.layer)
    return {
      name: g.name,
      layer: g.layer,
      shapes: [...g.shapes].sort((a, b) => a - b),
      bounds: union(g.outers.map((o) => o.bounds)),
      ...(t === undefined ? {} : { thickness: t }),
    }
  })
}

const elementsOf = (s: DxfShape) =>
  s.items.flatMap((it) => [...(it.kind === 'loop' ? it.loop : it.path).elements])

/**
 * The import restricted to some of its shapes (a part's group): shapes re-indexed, the layers
 * holding them with counts, bounds and area of those shapes only, the report's bounds theirs.
 */
export function subImport(dxf: DxfImport, shapes: readonly number[]): DxfImport {
  const kept = shapes.map((i) => dxf.shapes[i]!)
  const layers: DxfLayerSummary[] = []
  for (const l of dxf.layers) {
    const own = kept.flatMap((s, i) => (s.layer === l.name ? [i] : []))
    if (own.length === 0) continue
    const items = own.flatMap((i) => kept[i]!.items)
    const bounds = chainBounds(own.flatMap((i) => elementsOf(kept[i]!)))
    const area = items.reduce(
      (a, it) =>
        it.kind === 'loop' ? a + Math.abs(signedArea(it.loop)) * (it.op === 'add' ? 1 : -1) : a,
      0,
    )
    layers.push({
      ...l,
      loops: items.filter((it) => it.kind === 'loop').length,
      openPaths: items.filter((it) => it.kind === 'path').length,
      ...(bounds === undefined ? {} : { bounds }),
      area: Math.round(area * 1e6) / 1e6,
      shapes: own,
    })
  }
  const bounds = chainBounds(kept.flatMap(elementsOf))
  return {
    shapes: kept,
    layers,
    report: bounds === undefined ? dxf.report : { ...dxf.report, bounds },
  }
}
