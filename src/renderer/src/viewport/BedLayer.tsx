// Hardening DF198 BH2: the bed's bolt holes (`RunScene.bed`), drawn by the run layer in the
// setup's WCS on the spoilboard top: each hole as a thin ring of its Ø in the grid colour (the
// machine's own lines, as the travel box), and with one placed axis in Plan the hole columns or
// rows as faint lines. Drawn twice: once depth-tested, once through the stock at a low opacity, so
// a hole under the stock can be lined up (not in Run over a simulated stock, `through: false`).
// Never picked, no depth write. DF198 BH3: the holes a placement matches (`marked`, the bolts'
// holes) as a double ring in the alignment-aid colour, drawn through the stock. DF198 BH5: a hole
// carrying a bed bolt (`filled`) as a disc in the grid colour under the bolt. Props only.
// Doc: docs/modes/bed-hole-pattern.md#2-see-the-bed
import { useEffect, useMemo } from 'react'
import { BufferAttribute, BufferGeometry, Color, DoubleSide, SRGBColorSpace } from 'three'
import type { Palette } from './colours'
import type { ReachSegment } from './ReachLayer'

/** The bed's holes in the scene (`RunScene.bed`), WCS mm. */
export interface BedOverlay {
  /** Hole centres `[x, y]` on the spoilboard top. */
  readonly holes: readonly (readonly [number, number])[]
  /** The holes' radius (mm). */
  readonly radius: number
  /** The spoilboard top's Z. */
  readonly z: number
  /** Hole columns (X placed) or rows (Y placed) when only one axis is known (Plan); else none. */
  readonly lines: readonly ReachSegment[]
  /**
   * False: the rings depth-tested only, no pass through the stock (Run with a simulated stock,
   * where rings on its top would read as drilled holes). Absent: drawn through too.
   */
  readonly through?: false | undefined
  /** BH3: centres of the holes the placement matches (Plan), drawn marked; absent: none. */
  readonly marked?: readonly (readonly [number, number])[] | undefined
  /** BH5: centres of the holes that carry a bed bolt, drawn filled; absent: none. */
  readonly filled?: readonly (readonly [number, number])[] | undefined
}

/** Opacity of a filled hole (a hole carrying a bolt). */
export const FILLED_OPACITY = 0.7

/** The filled holes as triangle-fan triangles (`RING_SEGMENTS` × 3 × xyz per hole). Pure. */
export function discVertices(
  bed: Pick<BedOverlay, 'radius' | 'z'>,
  holes: BedOverlay['holes'],
): Float32Array {
  const n = RING_SEGMENTS
  const out = new Float32Array(holes.length * n * 9)
  const z = bed.z + LIFT
  let k = 0
  for (const [x, y] of holes)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      const b = ((i + 1) / n) * Math.PI * 2
      out.set(
        [
          x,
          y,
          z,
          x + Math.cos(a) * bed.radius,
          y + Math.sin(a) * bed.radius,
          z,
          x + Math.cos(b) * bed.radius,
          y + Math.sin(b) * bed.radius,
          z,
        ],
        k,
      )
      k += 9
    }
  return out
}

/** The marked holes' outer ring, as a multiple of the hole radius. */
export const MARK_RING = 1.45

/** Segments per ring. */
export const RING_SEGMENTS = 20
/** Opacity of the pass drawn through the stock (and of the column/row lines). */
export const BED_THROUGH_OPACITY = 0.3
/** Lift over the spoilboard top (mm), so the rings do not fight a coplanar face. */
const LIFT = 0.03

const noRaycast = (): void => {}

/** The rings as line-segment vertices (`RING_SEGMENTS` × 2 × xyz per hole). Pure. */
export function ringVertices(bed: Pick<BedOverlay, 'holes' | 'radius' | 'z'>): Float32Array {
  const n = RING_SEGMENTS
  const out = new Float32Array(bed.holes.length * n * 6)
  const cos = Array.from({ length: n + 1 }, (_, i) => Math.cos((i / n) * Math.PI * 2) * bed.radius)
  const sin = Array.from({ length: n + 1 }, (_, i) => Math.sin((i / n) * Math.PI * 2) * bed.radius)
  const z = bed.z + LIFT
  let k = 0
  for (const [x, y] of bed.holes)
    for (let i = 0; i < n; i++) {
      out[k++] = x + cos[i]!
      out[k++] = y + sin[i]!
      out[k++] = z
      out[k++] = x + cos[i + 1]!
      out[k++] = y + sin[i + 1]!
      out[k++] = z
    }
  return out
}

function lineVertices(bed: BedOverlay): Float32Array {
  const z = bed.z + LIFT
  return Float32Array.from(bed.lines.flatMap(([a, b]) => [a[0], a[1], z, b[0], b[1], z]))
}

function geometryOf(vertices: Float32Array): BufferGeometry | null {
  if (vertices.length === 0) return null
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(vertices, 3))
  g.computeBoundingSphere()
  return g
}

export function BedLayer({
  bed,
  palette,
}: {
  bed: BedOverlay
  palette: Palette
}): React.JSX.Element {
  const colour = useMemo(() => {
    const [r, g, b] = palette.gridMajor
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const aid = useMemo(() => {
    const [r, g, b] = palette.aid
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const rings = useMemo(() => geometryOf(ringVertices(bed)), [bed])
  const marks = useMemo(() => {
    const holes = bed.marked ?? []
    if (holes.length === 0) return null
    const inner = ringVertices({ holes, radius: bed.radius, z: bed.z })
    const outer = ringVertices({ holes, radius: bed.radius * MARK_RING, z: bed.z })
    const both = new Float32Array(inner.length + outer.length)
    both.set(inner)
    both.set(outer, inner.length)
    return geometryOf(both)
  }, [bed])
  useEffect(() => () => marks?.dispose(), [marks])
  // BH5: the holes that carry a bolt, filled
  const discs = useMemo(() => geometryOf(discVertices(bed, bed.filled ?? [])), [bed])
  useEffect(() => () => discs?.dispose(), [discs])
  const lines = useMemo(() => geometryOf(lineVertices(bed)), [bed])
  useEffect(() => () => rings?.dispose(), [rings])
  useEffect(() => () => lines?.dispose(), [lines])
  return (
    <group raycast={noRaycast}>
      {rings ? (
        <>
          <lineSegments geometry={rings} raycast={noRaycast} renderOrder={3}>
            <lineBasicMaterial color={colour} />
          </lineSegments>
          {bed.through === false ? null : (
            <lineSegments geometry={rings} raycast={noRaycast} renderOrder={6}>
              <lineBasicMaterial
                color={colour}
                transparent
                opacity={BED_THROUGH_OPACITY}
                depthTest={false}
                depthWrite={false}
              />
            </lineSegments>
          )}
        </>
      ) : null}
      {discs ? (
        <mesh geometry={discs} raycast={noRaycast} renderOrder={4}>
          <meshBasicMaterial
            color={colour}
            transparent
            opacity={FILLED_OPACITY}
            depthWrite={false}
            side={DoubleSide}
          />
        </mesh>
      ) : null}
      {marks ? (
        <lineSegments geometry={marks} raycast={noRaycast} renderOrder={7}>
          <lineBasicMaterial color={aid} depthTest={false} depthWrite={false} transparent />
        </lineSegments>
      ) : null}
      {lines ? (
        <lineSegments geometry={lines} raycast={noRaycast} renderOrder={6}>
          <lineBasicMaterial
            color={colour}
            transparent
            opacity={BED_THROUGH_OPACITY}
            depthTest={false}
            depthWrite={false}
          />
        </lineSegments>
      ) : null}
    </group>
  )
}
