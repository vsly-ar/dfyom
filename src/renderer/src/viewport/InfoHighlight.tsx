// Hardening DF228 RL5: an active (i)'s `show` highlight, drawn by the run layer in the setup's WCS
// (docs/conventions/info-tips.md#view-kinds): a ring in `--vp-selected` (the view's one accent) at
// the spot the (i) explains (the homing corner, the tool setter), with a small chip naming it and,
// for the homing corner, the travel box's edges in the accent. No depth test, so it shows through
// the stock. It pulses once when it turns on (`--motion-emphasis`, the ring grows from 1.8× to its
// size while it fades in); none under reduced motion. Props only.
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { Color, SRGBColorSpace, type Group, type Material, type Mesh } from 'three'
import { boxEdges } from './RunLayer'
import type { Palette } from './colours'
import styles from './Viewport.module.css'
import { Line } from './Line'

type P3 = readonly [number, number, number]

/** What the run layer draws for a `show` view (`RunScene.highlight`), in work coordinates. */
export interface InfoHighlightOverlay {
  /** Which (i) turned it on (tests, e2e). */
  readonly kind: 'homing' | 'setter'
  /** The ring's centre. */
  readonly at: P3
  /** The ring's outer radius (mm). */
  readonly radius: number
  /** The chip's text ("Homing corner"). */
  readonly label: string
  /** The travel box drawn in the accent (the homing corner's). */
  readonly box?: { readonly min: P3; readonly max: P3 } | undefined
}

/** `--motion-emphasis` (tokens.css), the pulse. */
const PULSE_MS = 450
const noRaycast = (): void => {}

export function InfoHighlight({
  highlight,
  palette,
  reducedMotion = false,
}: {
  highlight: InfoHighlightOverlay
  palette: Palette
  reducedMotion?: boolean
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const ring = useRef<Group>(null)
  const born = useRef<number | null>(null)
  const c = useMemo(() => {
    const [r, g, b] = palette.selected
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const edges = useMemo(() => {
    if (highlight.box === undefined) return null
    const e = boxEdges(highlight.box.min, highlight.box.max)
    const pts: [number, number, number][] = []
    for (let i = 0; i < e.length; i += 3) pts.push([e[i]!, e[i + 1]!, e[i + 2]!])
    return pts
  }, [highlight.box])
  // a new highlight pulses again
  useEffect(() => {
    born.current = null
    invalidate()
  }, [highlight.kind, invalidate])
  useFrame(() => {
    const g = ring.current
    if (g === null) return
    const now = performance.now()
    born.current ??= now
    const t = reducedMotion ? 1 : Math.min(1, (now - born.current) / PULSE_MS)
    // ease out: big and faint to its size and full
    const k = 1 - (1 - t) * (1 - t)
    g.scale.setScalar(1.8 - 0.8 * k)
    g.traverse((o) => {
      const m = (o as Mesh).material as Material | Material[] | undefined
      for (const mat of m === undefined ? [] : Array.isArray(m) ? m : [m]) {
        mat.transparent = true
        mat.opacity = 0.25 + 0.75 * k
      }
    })
    if (t < 1) invalidate()
  })
  const r = highlight.radius
  return (
    <group raycast={noRaycast}>
      {edges ? (
        <Line
          points={edges}
          segments
          color={c}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={7}
          raycast={noRaycast}
        />
      ) : null}
      <group position={[highlight.at[0], highlight.at[1], highlight.at[2]]}>
        <group ref={ring}>
          <mesh raycast={noRaycast} renderOrder={8}>
            <ringGeometry args={[r * 0.78, r, 48]} />
            <meshBasicMaterial color={c} depthTest={false} />
          </mesh>
        </group>
        <Html zIndexRange={[18, 10]} className={styles['zSpotAnchor']}>
          <span
            className={styles['goToChip']}
            data-info-highlight={highlight.kind}
            aria-hidden="true"
          >
            {highlight.label}
          </span>
        </Html>
      </group>
    </group>
  )
}
