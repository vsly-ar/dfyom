// Trace outline in the 3D view (hardening DF172 OT2), drawn by the run layer in the setup's WCS
// while the pre-flight (with its check's outline) or the trace dialog is open: the program's XY
// outline (convex hull or rectangle, tool centre) as a closed dashed polygon at the trace height in
// `--vp-selected` (Go to's path style, no depth test, so it stays visible over the part), and its
// projection on the stock top as a thin solid line (the same colour, faint), so the operator sees
// where the job lands on the stock. Short vertical ticks at the corners tie the two together. A
// new outline fades in (`--motion-fast`; none under reduced motion). Props only.
// Doc: docs/modes/run-tool-setter-outline.md#ui-sketch-1
import { Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { Color, SRGBColorSpace, type Group, type Material, type Mesh } from 'three'
import type { Palette } from './colours'

/** What the run layer draws for the outline (`RunScene.outline`), in work coordinates (mm). */
export interface OutlineOverlay {
  /** The outline's corners (work XY, counter-clockwise), not closed. */
  readonly points: readonly (readonly [number, number])[]
  /** The trace height (scene Z: above the stock top, capped at the machine top). */
  readonly z: number
  /** The stock top (scene Z) the projection lies on. */
  readonly top: number
}

/** `--motion-fast` (tokens.css), the fade-in. */
const FADE_MS = 120
/** The projection's opacity against the polygon's. */
const PROJECTION = 0.55

const noRaycast = (): void => {}

export function OutlinePath({
  outline,
  palette,
  reducedMotion = false,
}: {
  outline: OutlineOverlay
  palette: Palette
  reducedMotion?: boolean
}): React.JSX.Element | null {
  const invalidate = useThree((s) => s.invalidate)
  const group = useRef<Group>(null)
  const born = useRef<number | null>(null)
  const c = useMemo(() => {
    const [r, g, b] = palette.selected
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const { ring, flat, ticks } = useMemo(() => {
    const pts = outline.points
    const closed = pts.length > 0 ? [...pts, pts[0]!] : []
    return {
      ring: closed.map(([x, y]): [number, number, number] => [x, y, outline.z]),
      flat: closed.map(([x, y]): [number, number, number] => [x, y, outline.top]),
      ticks: pts.flatMap(([x, y]): [number, number, number][] => [
        [x, y, outline.top],
        [x, y, outline.z],
      ]),
    }
  }, [outline])
  useEffect(() => {
    born.current = null
    invalidate()
  }, [outline, invalidate])
  useFrame(() => {
    const g = group.current
    if (g === null) return
    const now = performance.now()
    born.current ??= now
    const t = reducedMotion ? 1 : Math.min(1, (now - born.current) / FADE_MS)
    g.traverse((o) => {
      const m = (o as Mesh).material as Material | Material[] | undefined
      for (const mat of m === undefined ? [] : Array.isArray(m) ? m : [m]) {
        mat.transparent = true
        mat.opacity = t * (o.name === 'projection' ? PROJECTION : 1)
      }
    })
    if (t < 1) invalidate()
  })
  if (ring.length < 3) return null
  return (
    <group ref={group} raycast={noRaycast}>
      <Line
        points={ring}
        color={c}
        lineWidth={2}
        dashed
        dashSize={3}
        gapSize={2}
        depthTest={false}
        renderOrder={7}
        raycast={noRaycast}
      />
      <Line
        points={flat}
        color={c}
        lineWidth={1}
        depthTest={false}
        renderOrder={6}
        raycast={noRaycast}
        name="projection"
      />
      <Line
        points={ticks}
        segments
        color={c}
        lineWidth={1}
        depthTest={false}
        renderOrder={6}
        raycast={noRaycast}
        name="projection"
      />
    </group>
  )
}
