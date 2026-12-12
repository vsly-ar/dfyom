// Scratch outline in the 3D view (SO5, the SO4 review's preview spec): while the scratch dialog
// shows a checked program, the groove's two edges as thin lines on the stock top in the preview
// colour (`--vp-selected`, as the trace outline; no depth test, so they stay over the stock) and
// the start point as a small ring with a short tick up, where the first plunge goes. The program's
// own path is drawn as a quick cut's moves beside it. Props only.
// Doc: docs/plans/proposal-scratch-outline.md#the-scratch-dialog
import { Line } from '@react-three/drei'
import { useMemo } from 'react'
import { Color, SRGBColorSpace } from 'three'
import type { Palette } from './colours'

/** What the run layer draws for a scratch (`RunScene.scratch`), work X/Y (mm), scene Z. */
export interface ScratchOverlay {
  /** The groove's edges, each a closed ring (not repeated at its end). */
  readonly edges: readonly (readonly (readonly [number, number])[])[]
  /** The first plunge (work X/Y). */
  readonly start: readonly [number, number]
  /** The stock top (scene Z). */
  readonly top: number
}

/** The start ring's radius and the tick's height (mm). */
const RING = 1.5
const TICK = 4
/** Just above the top so the lines never sink into the stock's faces. */
const LIFT = 0.02

const noRaycast = (): void => {}

export function ScratchPath({
  scratch,
  palette,
}: {
  scratch: ScratchOverlay
  palette: Palette
}): React.JSX.Element {
  const c = useMemo(() => {
    const [r, g, b] = palette.selected
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const z = scratch.top + LIFT
  const rings = useMemo(
    () =>
      scratch.edges
        .filter((e) => e.length >= 3)
        .map((e) => [...e, e[0]!].map(([x, y]): [number, number, number] => [x, y, z])),
    [scratch.edges, z],
  )
  const [sx, sy] = scratch.start
  const marker = useMemo(
    () =>
      Array.from({ length: 33 }, (_, i): [number, number, number] => {
        const a = (i / 32) * 2 * Math.PI
        return [sx + RING * Math.cos(a), sy + RING * Math.sin(a), z]
      }),
    [sx, sy, z],
  )
  return (
    <group raycast={noRaycast} name="scratch">
      {rings.map((pts, i) => (
        <Line
          key={i}
          points={pts}
          color={c}
          lineWidth={1}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ))}
      <Line
        points={marker}
        color={c}
        lineWidth={2}
        depthTest={false}
        renderOrder={7}
        raycast={noRaycast}
      />
      <Line
        points={[
          [sx, sy, z],
          [sx, sy, z + TICK],
        ]}
        color={c}
        lineWidth={2}
        depthTest={false}
        renderOrder={7}
        raycast={noRaycast}
      />
    </group>
  )
}
