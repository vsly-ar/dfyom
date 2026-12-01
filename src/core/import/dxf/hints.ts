/**
 * Layer hints of a DXF import (IM3): a role and depth per layer from its geometry and its name,
 * and whether its row starts checked. Pure; `design.shape.import` turns them into ready-to-send
 * `design.*.add` suggestions once the shapes exist (src/core/design/dxf-layers.ts).
 * Doc: docs/modes/import.md#layer-mapping
 */
import { arcRadius, chainBounds, type Bounds2, type Element } from '../../geometry/2d/model'
import type { DxfImport, DxfShape } from './import'
import { isInfoLayer, nameHint, type LayerRole } from './layer-words'

/** Circles under this diameter (mm) are drilled. */
export const DRILL_MAX_DIAMETER = 25

export interface LayerHint {
  readonly role: LayerRole
  /** mm */
  readonly depth?: number
  /** mm: the layer is a part of this thickness (several parts in one file, IM4). */
  readonly thickness?: number
  /** Where the role or depth came from: the name refined the geometry's guess. */
  readonly from: 'name' | 'geometry'
}

/** Why a row starts unchecked (`face`: an outline on the bottom face, set by the placement, IM4). */
export type Unchecked = 'outside' | 'info' | 'noDepth' | 'hidden' | 'face'

export interface LayerHintRow {
  readonly hint: LayerHint
  readonly checked: boolean
  readonly unchecked?: Unchecked
}

export interface Circle {
  readonly centre: readonly [number, number]
  readonly diameter: number
}

/** A closed chain of arcs on one circle. */
export function circleOf(elements: readonly Element[]): Circle | undefined {
  const first = elements[0]
  if (first === undefined || first.kind !== 'arc') return undefined
  const r = arcRadius(first)
  for (const e of elements) {
    if (e.kind !== 'arc') return undefined
    if (Math.hypot(e.centre[0] - first.centre[0], e.centre[1] - first.centre[1]) > 1e-6)
      return undefined
    if (Math.abs(arcRadius(e) - r) > 1e-6) return undefined
  }
  return { centre: [first.centre[0], first.centre[1]], diameter: 2 * r }
}

const loopsOf = (shapes: readonly DxfShape[]) =>
  shapes.flatMap((s) => s.items.flatMap((i) => (i.kind === 'loop' ? [i.loop.elements] : [])))
const pathsOf = (shapes: readonly DxfShape[]) =>
  shapes.flatMap((s) => s.items.flatMap((i) => (i.kind === 'path' ? [i.path.elements] : [])))

const inside = (b: Bounds2, outer: Bounds2, tol = 0.01) =>
  b.min[0] >= outer.min[0] - tol &&
  b.min[1] >= outer.min[1] - tol &&
  b.max[0] <= outer.max[0] + tol &&
  b.max[1] <= outer.max[1] + tol

/** The bounds of the outline layer's largest loop (the file's bounds without one). */
export interface OutlineFrame {
  readonly layer?: string
  readonly bounds: Bounds2
}

/** The outline: the layer holding the largest loop (by bounding-box area). */
export function outlineOf(dxf: DxfImport): OutlineFrame | undefined {
  let best: { layer: string; bounds: Bounds2; area: number } | undefined
  for (const l of dxf.layers) {
    const shapes = l.shapes.map((i) => dxf.shapes[i]!)
    for (const loop of loopsOf(shapes)) {
      const b = chainBounds(loop)
      if (b === undefined) continue
      const area = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1])
      if (best === undefined || area > best.area) best = { layer: l.name, bounds: b, area }
    }
  }
  if (best !== undefined) return { layer: best.layer, bounds: best.bounds }
  return dxf.report.bounds === undefined ? undefined : { bounds: dxf.report.bounds }
}

/** Each layer's hint and whether its row starts checked, by layer name. */
export function layerHints(dxf: DxfImport): Map<string, LayerHintRow> {
  const outline = outlineOf(dxf)
  const out = new Map<string, LayerHintRow>()
  for (const l of dxf.layers) {
    const shapes = l.shapes.map((i) => dxf.shapes[i]!)
    const loops = loopsOf(shapes)
    const paths = pathsOf(shapes)
    const circles = loops.map(circleOf)
    const name = nameHint(l.name)
    const w = (word: (typeof name.words)[number]) => name.words.includes(word)
    // from geometry
    let role: LayerRole =
      l.name === outline?.layer
        ? 'outline'
        : loops.length > 0 &&
            circles.every((c) => c !== undefined && c.diameter < DRILL_MAX_DIAMETER)
          ? 'drill'
          : loops.length === 0 && paths.length > 0
            ? 'groove'
            : 'pocket'
    const geometryRole = role
    // the name refines it
    // a round-over is reported, not cut (IQ11, IM10: `REDONDEAR_R2_00_AMBAS_CARAS`)
    if (isInfoLayer(l.name)) role = 'info'
    else if (w('groove') && (paths.length > 0 || role !== 'outline')) role = 'groove'
    else if (role === 'outline')
      role = name.depth !== undefined && !w('through') ? 'step' : 'outline'
    else if (w('through') && role !== 'drill') role = 'opening'
    else if (w('pocket') && role !== 'drill') role = 'pocket'
    // a depth of 0 cuts nothing: no depth (IM10)
    const depth =
      role === 'outline' || role === 'opening' || !(name.depth! > 0) ? undefined : name.depth
    const fromName = role !== geometryRole || depth !== undefined || name.thickness !== undefined
    const hint: LayerHint = {
      role,
      ...(depth === undefined ? {} : { depth }),
      ...(name.thickness === undefined ? {} : { thickness: name.thickness }),
      from: fromName ? 'name' : 'geometry',
    }
    const unchecked: Unchecked | undefined = l.hidden
      ? 'hidden'
      : role === 'info'
        ? 'info'
        : // the outline layer's own further loops are outlines too (a sheet of parts, IM4)
          outline !== undefined &&
            l.name !== outline.layer &&
            l.bounds !== undefined &&
            !inside(l.bounds, outline.bounds)
          ? 'outside'
          : (role === 'pocket' || role === 'step' || role === 'groove') && depth === undefined
            ? 'noDepth'
            : undefined
    out.set(l.name, { hint, checked: unchecked === undefined, ...(unchecked ? { unchecked } : {}) })
  }
  return out
}
