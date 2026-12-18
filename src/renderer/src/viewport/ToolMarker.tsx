// The run scene's tool marker (hardening DF614): the current tool's shape (core `ToolShape`) with
// its tip at the tool tip, a steel grey off `--vp-tool`, the flutes a quiet shade off the shank,
// the collet nut stub towards `--vp-edge`; without a known tool the generic marker (a `--vp-tool`
// cone and a short shank). Hardening DF672: with a known tool, its projection on the work under the
// tip at the stock top (`top`, scene Z): a solid ring at the cutting Ø and a dashed one at the shank
// Ø when it differs (`tool-projection.ts`), `--vp-tool` towards the background, no depth test so it
// stays visible over the part and in a pocket.
// Meshes and rings are built per shape (`tool-mesh.ts`): a move only changes the groups' positions.
// Doc: docs/conventions/ui.md#tool-shape-df614-df615, #tool-projection-df672
import { Line } from '@react-three/drei'
import { useMemo } from 'react'
import { Color, SRGBColorSpace } from 'three'
import type { ToolShape } from '../../../core/library/tool-shape'
import { mix, type Palette, type Rgb } from './colours'
import { toolMeshes } from './tool-mesh'
import { projectionRings, ringDash, ringPoints } from './tool-projection'

/** How far the shank fades from `--vp-tool` towards the background (steel grey, shading reads). */
export const SHANK_MIX = 0.3
/** How far the flutes fade from `--vp-tool` towards the background (a quiet shade off the shank). */
export const FLUTE_MIX = 0.48
/** How far the nut stub moves from `--vp-tool` towards `--vp-edge`. */
export const NUT_MIX = 0.45
/** How far the projection's cutting ring fades from `--vp-tool` towards the background. */
export const CUT_RING_MIX = 0.15
/** How far the shank ring fades (quieter than the cutting ring). */
export const SHANK_RING_MIX = 0.4

const noRaycast = (): void => {}
const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

export function ToolMarker({
  at,
  shape,
  palette,
  top = 0,
  projection = true,
}: {
  at: readonly [number, number, number]
  /** The current tool's shape; absent: unknown, the generic marker (and no projection). */
  shape: ToolShape | undefined
  palette: Palette
  /** DF672: the scene Z the projection lies on (the stock top, the setup frame's Z 0). */
  top?: number
  /** SV4: draw the projection rings (Plan's Simulation Show › Projection); default on. */
  projection?: boolean
}): React.JSX.Element {
  const tones = useMemo(
    () => ({
      generic: colour(palette.tool),
      shank: colour(mix(palette.tool, palette.background, SHANK_MIX)),
      flutes: colour(mix(palette.tool, palette.background, FLUTE_MIX)),
      nut: colour(mix(palette.tool, palette.edge, NUT_MIX)),
      cutRing: colour(mix(palette.tool, palette.background, CUT_RING_MIX)),
      shankRing: colour(mix(palette.tool, palette.background, SHANK_RING_MIX)),
    }),
    [palette],
  )
  const meshes = useMemo(() => (shape === undefined ? undefined : toolMeshes(shape)), [shape])
  // DF672: the rings' points once per shape; a move only moves the group
  const rings = useMemo(
    () =>
      projectionRings(shape).map((r) => ({
        ...r,
        points: ringPoints(r.radius),
        ...ringDash(r.radius),
      })),
    [shape],
  )
  if (meshes === undefined)
    return (
      // generic: a cone with its tip at the tool tip, and the shank above it
      <group position={[at[0], at[1], at[2]]}>
        <mesh position={[0, 0, 3]} rotation={[-Math.PI / 2, 0, 0]} raycast={noRaycast}>
          <coneGeometry args={[3, 6, 24]} />
          <meshStandardMaterial color={tones.generic} roughness={0.6} />
        </mesh>
        <mesh position={[0, 0, 16]} rotation={[Math.PI / 2, 0, 0]} raycast={noRaycast}>
          <cylinderGeometry args={[3, 3, 20, 24]} />
          <meshStandardMaterial color={tones.generic} roughness={0.6} transparent opacity={0.6} />
        </mesh>
      </group>
    )
  return (
    <>
      <group position={[at[0], at[1], top]} raycast={noRaycast} name="tool-projection">
        {(projection ? rings : []).map((r) =>
          r.kind === 'cutting' ? (
            <Line
              key={r.kind}
              points={r.points}
              color={tones.cutRing}
              lineWidth={1.5}
              depthTest={false}
              renderOrder={6}
              raycast={noRaycast}
            />
          ) : (
            <Line
              key={r.kind}
              points={r.points}
              color={tones.shankRing}
              lineWidth={1}
              dashed
              dashSize={r.dash}
              gapSize={r.gap}
              depthTest={false}
              renderOrder={6}
              raycast={noRaycast}
            />
          ),
        )}
      </group>
      <group position={[at[0], at[1], at[2]]}>
        <mesh geometry={meshes.flutes} raycast={noRaycast}>
          <meshStandardMaterial color={tones.flutes} roughness={0.38} metalness={0.35} />
        </mesh>
        {meshes.shank ? (
          <mesh geometry={meshes.shank} raycast={noRaycast}>
            <meshStandardMaterial color={tones.shank} roughness={0.5} metalness={0.25} />
          </mesh>
        ) : null}
        {meshes.nut ? (
          <mesh geometry={meshes.nut} raycast={noRaycast}>
            <meshStandardMaterial color={tones.nut} roughness={0.55} metalness={0.2} />
          </mesh>
        ) : null}
      </group>
    </>
  )
}
