/**
 * Hardening DF350 (UX audit 2026-12-08 2 #2): a pattern's cells or an engraved pattern's grooves
 * that cut into another feature's walls or area on the same face (`dfm.patternCutsInto`,
 * `dfm.engravingCutsInto`). A cell or groove piece counts when it partly overlaps the other's region
 * in the face's plan view and neither holds the other (a pattern on a pocket's floor, wholly inside
 * it, is not one). Facings, chamfers, roughing passes and outside profiles (the part's edge: radial
 * fins run out to it) are not counted.
 * Doc: docs/modes/patterns.md#dfm, docs/modes/engraved-patterns.md#dfm
 */
import type { Region2dPort } from '../geometry/2d/port'
import {
  arc,
  boundsOverlap,
  chainBounds,
  regionArea,
  type Bounds2,
  type Region,
} from '../geometry/2d/model'
import { grooveWidth } from '../geometry/line'
import type { DfmWarning, OperationGeometry, Vec2 } from '../geometry/model'
import { pocketRegion, profileChain, shapeOutline } from '../geometry/outline'
import type { Operation } from './operation'

/** Overlap below this (mm²) is a touch, not a cut. */
const AREA_EPS = 0.01

const faceOf = (g: OperationGeometry): string => g.plane?.id ?? g.direction ?? '+z'

/** A region's pieces, each as a region of its own with its box. */
function pieces(r: Region): { region: Region; box: Bounds2 }[] {
  return r.pieces.flatMap((p) => {
    const box = chainBounds(p.outer.elements)
    return box === undefined ? [] : [{ region: { pieces: [p] }, box }]
  })
}

function unionAll(port: Region2dPort, regions: readonly Region[]): Region | undefined {
  let out: Region | undefined
  for (const r of regions) {
    if (out === undefined) {
      out = r
      continue
    }
    const u = port.union(out, r)
    if (u.isErr()) return undefined
    out = u.unwrap()
  }
  return out
}

/** A line's grooves as bands of their widest width (an open path or every loop). */
function lineBand(
  g: Extract<OperationGeometry, { kind: 'line' }>,
  port: Region2dPort,
): Region | undefined {
  const deepest = 'max' in g.depth ? g.depth.max : Math.max(g.depth.start, g.depth.end)
  const half = grooveWidth(g.cutter, deepest) / 2
  if (!(half > 0)) return undefined
  const bands: Region[] = []
  for (const s of g.paths) {
    const o = shapeOutline(s)
    const chains =
      o.kind === 'path' ? [o.path] : o.region.pieces.flatMap((p) => [p.outer, ...p.holes])
    for (const c of chains) {
      const b = port.offsetPath(c, half)
      if (b.isOk()) bands.push(b.unwrap())
    }
  }
  return unionAll(port, bands)
}

/** The plan-view region an operation cuts (its walls bound it); undefined for the kinds left out. */
function cutRegion(g: OperationGeometry, port: Region2dPort): Region | undefined {
  switch (g.kind) {
    case 'pocket':
      return g.roughing === true ? undefined : pocketRegion(g).region
    case 'drilling': {
      const r = g.diameter / 2
      const p: Vec2 = [g.center[0], g.center[1] - r]
      const q: Vec2 = [g.center[0], g.center[1] + r]
      return {
        pieces: [
          {
            outer: { elements: [arc(p, q, g.center, true), arc(q, p, g.center, true)] },
            holes: [],
          },
        ],
      }
    }
    case 'profile': {
      // an outside profile is the part's edge: cells running out to it (radial fins) are open
      // slots, not notches in another feature
      if (g.roughing === true || g.side === 'outside') return undefined
      const { chain, closed } = profileChain(g)
      if (!closed || g.side === 'on') {
        const b = port.offsetPath(chain, g.slotWidth / 2)
        return b.isOk() ? b.unwrap() : undefined
      }
      const inside = port.normalise([chain])
      if (inside.isErr()) return undefined
      const grown = port.offset(inside.unwrap(), g.side === 'inside' ? g.slotWidth : -g.slotWidth)
      if (grown.isErr()) return undefined
      const band =
        g.side === 'inside'
          ? port.difference(inside.unwrap(), grown.unwrap())
          : port.difference(grown.unwrap(), inside.unwrap())
      return band.isOk() ? band.unwrap() : undefined
    }
    case 'line':
      return lineBand(g, port)
    default:
      return undefined
  }
}

/**
 * The cells (`what: 'cells'`, a pattern's owned pockets) or grooves (`'grooves'`, an engraved
 * pattern's owned Lines) of `featureId` that partly overlap another feature's cut on their face:
 * one warning naming them (`params.into`: the other features' ids, or the operations' for plain
 * ones; `params.count`: the pieces that cut in). None without the 2D port.
 */
export function cutsIntoWarnings(
  feature: { readonly id: string; readonly name: string },
  what: 'cells' | 'grooves',
  ops: readonly Operation[],
  geometry: {
    readonly operations: readonly OperationGeometry[]
    readonly region2d?: Region2dPort | undefined
  },
): DfmWarning[] {
  const port = geometry.region2d
  if (port === undefined) return []
  const ownerOf = new Map(
    ops.map((o) => [o.id, o.owner.isSome() ? o.owner.unwrap().featureId : undefined]),
  )
  const mine = geometry.operations.filter((g) => ownerOf.get(g.id) === feature.id)
  if (mine.length === 0) return []
  const into: string[] = []
  let count = 0
  // the others' pieces on a face, built once per face
  const othersOn = new Map<string, { id: string; region: Region; box: Bounds2; area: number }[]>()
  const others = (face: string) => {
    let list = othersOn.get(face)
    if (list !== undefined) return list
    list = []
    for (const g of geometry.operations) {
      if (faceOf(g) !== face || !ownerOf.has(g.id)) continue
      const owner = ownerOf.get(g.id)
      if (owner === feature.id) continue
      const region = cutRegion(g, port)
      if (region === undefined) continue
      for (const q of pieces(region))
        list.push({ id: owner ?? g.id, ...q, area: regionArea(q.region) })
    }
    othersOn.set(face, list)
    return list
  }
  for (const g of mine) {
    // nothing else is cut on the face: a busy pattern's own bands take seconds
    const list = others(faceOf(g))
    if (list.length === 0) continue
    const own =
      g.kind === 'pocket' && g.roughing !== true
        ? pocketRegion(g).region
        : g.kind === 'line'
          ? lineBand(g, port)
          : undefined
    if (own === undefined) continue
    for (const piece of pieces(own)) {
      let hit = false
      const area = regionArea(piece.region)
      for (const o of list) {
        if (!boundsOverlap(piece.box, o.box)) continue
        const inter = port.intersect(piece.region, o.region)
        if (inter.isErr()) continue
        const a = regionArea(inter.unwrap())
        // partly over each other: neither holds the other (a pattern on a pocket's floor, or a
        // pattern stacked on this one's floor, is wholly inside)
        if (a > AREA_EPS && area - a > AREA_EPS && o.area - a > AREA_EPS) {
          hit = true
          if (!into.includes(o.id)) into.push(o.id)
        }
      }
      if (hit) count++
    }
  }
  if (into.length === 0) return []
  const code = what === 'cells' ? 'dfm.patternCutsInto' : 'dfm.engravingCutsInto'
  const names = into
    .map((id) => {
      const op = ops.find((o) => o.id === id)
      return (
        op?.name ??
        ops.find((o) => o.owner.mapOr(false, (w) => w.featureId === id))?.name.split(' · ')[0] ??
        id
      )
    })
    .join(', ')
  return [
    {
      code,
      severity: 'warning',
      message:
        what === 'cells'
          ? `${feature.name}: ${count} ${count === 1 ? 'cell cuts' : 'cells cut'} into ${names}; widen the margin or move the pattern`
          : `${feature.name}: grooves cut into ${names}; widen the margin or move the motif`,
      operation: feature.id,
      parameter: 'margin',
      params: { feature: feature.id, into, count },
    },
  ]
}
