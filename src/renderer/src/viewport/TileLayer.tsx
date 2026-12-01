// Tiling (DF184): the shown tile's window in the plan viewport, drawn in the setup's WCS like the
// toolpaths: the stock outside the window shaded (a faint `--aid` tint on the up face) and the
// group's ownership boundaries dashed in `--aid` across the stock. Never picked, no depth write.
// Props only.
// Doc: docs/modes/tiling.md#ui
import { Line } from '@react-three/drei'
import { useEffect, useMemo } from 'react'
import { Color, DoubleSide, PlaneGeometry, SRGBColorSpace } from 'three'
import type { Palette } from './colours'

/** The shown tile's window and its group's boundaries (`RunScene.tileWindow`), WCS mm. */
export interface TileWindowOverlay {
  /** 0 = X, 1 = Y: the axis the stock is pushed along. */
  readonly axis: 0 | 1
  /** The tile's window on the axis. */
  readonly window: readonly [number, number]
  /** The stock's up face: its corners `[x0, y0]`, `[x1, y1]`. */
  readonly stock: readonly [readonly [number, number], readonly [number, number]]
  /** The group's ownership boundaries on the axis. */
  readonly boundaries: readonly number[]
}

/** A shaded rectangle `[x0, y0, x1, y1]` (WCS mm). */
export type TileBand = readonly [number, number, number, number]

/** Fill opacity of the stock outside the window: a quiet tint (ui.md: no contrast target). */
export const TILE_FILL = 0.18
/** Lift over the up face (mm), so the tint does not fight the stock's face. */
const LIFT = 0.03

const noRaycast = (): void => {}

/** The stock outside the window, as rectangles (none where the window covers it). Pure. */
export function tileBands(t: TileWindowOverlay): TileBand[] {
  const [[x0, y0], [x1, y1]] = t.stock
  const lo = t.axis === 0 ? x0 : y0
  const hi = t.axis === 0 ? x1 : y1
  const spans: [number, number][] = []
  if (t.window[0] > lo) spans.push([lo, Math.min(hi, t.window[0])])
  if (t.window[1] < hi) spans.push([Math.max(lo, t.window[1]), hi])
  return spans
    .filter(([a, b]) => b > a)
    .map(([a, b]) => (t.axis === 0 ? [a, y0, b, y1] : [x0, a, x1, b]))
}

/** The boundaries on the stock as dashed lines across it, at `z`. Pure. */
export function tileBoundaryLines(t: TileWindowOverlay, z: number): [number, number, number][][] {
  const [[x0, y0], [x1, y1]] = t.stock
  const [lo, hi] = t.axis === 0 ? [x0, x1] : [y0, y1]
  return t.boundaries
    .filter((b) => b > lo && b < hi)
    .map((b) =>
      t.axis === 0
        ? [
            [b, y0, z],
            [b, y1, z],
          ]
        : [
            [x0, b, z],
            [x1, b, z],
          ],
    )
}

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

export function TileLayer({
  tile,
  palette,
}: {
  tile: TileWindowOverlay
  palette: Palette
}): React.JSX.Element {
  const color = useMemo(() => {
    const c = palette.aid
    return new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
  }, [palette])
  const bands = useMemo(() => tileBands(tile), [tile])
  const lines = useMemo(() => tileBoundaryLines(tile, LIFT), [tile])
  return (
    <group raycast={noRaycast}>
      {bands.map((b, i) => (
        <Band key={i} band={b} color={color} />
      ))}
      {lines.map((pts, i) => (
        <Line
          key={i}
          points={pts}
          color={color}
          lineWidth={1.5}
          dashed
          dashSize={4}
          gapSize={1.5}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ))}
    </group>
  )
}
