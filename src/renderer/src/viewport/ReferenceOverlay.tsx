// The Reference panel's read-outs on the ghost (DF60 P1 follow-ups): the fitted section loops as
// `--vp-selected` lines (1.5 px) at the section plane, the sharp inside corners as small
// `--warning` rings in that plane, the holes found (P3) as `--vp-selected` rings at their mouths, and the level row under the pointer as its faces in
// `--vp-hover` (drawn with the ghost's matrix). Drawn over everything, never pickable; it fades
// in like the ghost. The caller computes the geometry (ADR 0010).
// Doc: docs/conventions/ui.md#reference-tools-df60
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import { Color, SRGBColorSpace } from 'three'
import type { Palette, Rgb } from './colours'
import { FaceHighlight, type HighlightedFaces } from './FaceHighlight'
import { ReferenceFacePick, type FacePickView } from './ReferenceFacePick'
import type { Vec3 } from './mesh'
import { Line } from './Line'

/** The overlay as the viewport draws it. */
export interface ReferenceOverlayView {
  /** Fitted loops as segments, 6 numbers each (part frame, mm). */
  readonly lines: Float32Array
  /** Sharp inside corners (part frame, mm). */
  readonly corners: readonly Vec3[]
  /** Holes found on the reference (DF60 P3): ring centres at their mouths and radii (mm). */
  readonly holes?: readonly { readonly at: Vec3; readonly radius: number }[]
  /** The section plane's axes (part frame), for the corner rings. */
  readonly axes: { readonly u: Vec3; readonly v: Vec3 }
  /** The hovered level's triangles (source units) and the ghost's model matrix, or null. */
  readonly highlight: HighlightedFaces | null
  /** UXD-03: the face the panel's Slopes group works on, in `--vp-selected`. */
  readonly pickedFace?: HighlightedFaces | null
  /** UXD-03: the panel asks for a face of this ghost. */
  readonly facePick?: FacePickView | null
}

const noRaycast = (): void => {}
const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

export function ReferenceOverlay({
  overlay,
  palette,
  ringSize,
  reducedMotion,
}: {
  overlay: ReferenceOverlayView
  palette: Palette
  /** Corner ring radius (mm). */
  ringSize: number
  reducedMotion: boolean
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => invalidate(), [overlay, invalidate])
  const { lines, corners, holes, axes, highlight, pickedFace, facePick } = overlay
  const points = useMemo(() => {
    const out: [number, number, number][] = []
    for (let i = 0; i + 5 < lines.length; i += 6)
      out.push(
        [lines[i]!, lines[i + 1]!, lines[i + 2]!],
        [lines[i + 3]!, lines[i + 4]!, lines[i + 5]!],
      )
    return out
  }, [lines])
  const rings = useMemo(
    () =>
      corners.map((at) =>
        Array.from({ length: 25 }, (_, i) => {
          const a = (i / 24) * 2 * Math.PI
          const c = ringSize * Math.cos(a)
          const s = ringSize * Math.sin(a)
          return [0, 1, 2].map((k) => at[k]! + axes.u[k]! * c + axes.v[k]! * s) as [
            number,
            number,
            number,
          ]
        }),
      ),
    [corners, axes, ringSize],
  )
  const holeRings = useMemo(
    () =>
      (holes ?? []).map(({ at, radius }) =>
        Array.from({ length: 49 }, (_, i) => {
          const a = (i / 48) * 2 * Math.PI
          const c = radius * Math.cos(a)
          const s = radius * Math.sin(a)
          return [0, 1, 2].map((k) => at[k]! + axes.u[k]! * c + axes.v[k]! * s) as [
            number,
            number,
            number,
          ]
        }),
      ),
    [holes, axes],
  )
  const selected = useMemo(() => colour(palette.selected), [palette])
  const warning = useMemo(() => colour(palette.warning), [palette])
  return (
    <group>
      {points.length > 0 ? (
        <Line
          points={points}
          segments
          color={selected}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ) : null}
      {rings.map((r, i) => (
        <Line
          key={i}
          points={r}
          color={warning}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={7}
          raycast={noRaycast}
        />
      ))}
      {holeRings.map((r, i) => (
        <Line
          key={`hole${i}`}
          points={r}
          color={selected}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ))}
      {highlight ? (
        <FaceHighlight highlight={highlight} colour={palette.hover} reducedMotion={reducedMotion} />
      ) : null}
      {pickedFace ? (
        <FaceHighlight
          highlight={pickedFace}
          colour={palette.selected}
          reducedMotion={reducedMotion}
        />
      ) : null}
      {facePick ? (
        <ReferenceFacePick view={facePick} colour={palette.hover} reducedMotion={reducedMotion} />
      ) : null}
    </group>
  )
}
