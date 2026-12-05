// Hardening DF198 SP4: a placed setup's travel and reach in the plan viewport, drawn in the setup's
// WCS on the up face: the travel's ends solid in the grid colour (as Run's travel box), the reach's
// ends dashed in `--info` (as Run's work area), the stock past the reach tinted in `--warning`.
// Never picked, no depth write. Props only.
// Doc: docs/modes/stock-placement.md#ui-sketch
import { Line } from '@react-three/drei'
import { useEffect, useMemo } from 'react'
import { Color, DoubleSide, PlaneGeometry, SRGBColorSpace } from 'three'
import type { Palette } from './colours'
import { TILE_FILL, type TileBand } from './TileLayer'

/** A line on the up face: two `[x, y]` points, WCS mm. */
export type ReachSegment = readonly [readonly [number, number], readonly [number, number]]

/** A placed setup's travel and reach outline (`RunScene.reach`), WCS mm. */
export interface ReachOverlay {
  /** The travel's ends on each placed axis (solid). */
  readonly travel: readonly ReachSegment[]
  /** The reach's ends where a marked work area narrows the travel (dashed). */
  readonly reach: readonly ReachSegment[]
  /** The stock past the reach (tinted). */
  readonly out: readonly TileBand[]
}

/** Lift over the up face (mm), as the tile window's. */
const LIFT = 0.03

const noRaycast = (): void => {}

const rgb = (c: readonly [number, number, number]) =>
  new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

const points = (s: ReachSegment): [number, number, number][] => [
  [s[0][0], s[0][1], LIFT],
  [s[1][0], s[1][1], LIFT],
]

function Band({ band, color }: { band: TileBand; color: Color }): React.JSX.Element {
  const [x0, y0, x1, y1] = band
  const geometry = useMemo(() => new PlaneGeometry(x1 - x0, y1 - y0), [x0, y0, x1, y1])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <mesh
      geometry={geometry}
      position={[(x0 + x1) / 2, (y0 + y1) / 2, LIFT]}
      raycast={noRaycast}
      renderOrder={3}
    >
      <meshBasicMaterial
        color={color}
        transparent
        opacity={TILE_FILL}
        depthWrite={false}
        side={DoubleSide}
        polygonOffset
        polygonOffsetFactor={-1}
        polygonOffsetUnits={-4}
      />
    </mesh>
  )
}

export function ReachLayer({
  reach,
  palette,
}: {
  reach: ReachOverlay
  palette: Palette
}): React.JSX.Element {
  const travel = useMemo(() => rgb(palette.gridMajor), [palette])
  const info = useMemo(() => rgb(palette.info), [palette])
  const warn = useMemo(() => rgb(palette.warning), [palette])
  return (
    <group raycast={noRaycast}>
      {reach.out.map((b, i) => (
        <Band key={`o${i}`} band={b} color={warn} />
      ))}
      {reach.travel.map((s, i) => (
        <Line
          key={`t${i}`}
          points={points(s)}
          color={travel}
          lineWidth={1}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ))}
      {reach.reach.map((s, i) => (
        <Line
          key={`r${i}`}
          points={points(s)}
          color={info}
          lineWidth={1}
          dashed
          dashSize={4}
          gapSize={3}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ))}
    </group>
  )
}
