// The run scene's tool marker (hardening DF614): the current tool's shape (core `ToolShape`) with
// its tip at the tool tip, a steel grey off `--vp-tool`, the flutes a quiet shade off the shank,
// the collet nut stub towards `--vp-edge`; without a known tool the generic marker (a `--vp-tool`
// cone and a short shank).
// Meshes are cached per shape (`tool-mesh.ts`): a move only changes the group's position.
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { useMemo } from 'react'
import { Color, SRGBColorSpace } from 'three'
import type { ToolShape } from '../../../core/library/tool-shape'
import { mix, type Palette, type Rgb } from './colours'
import { toolMeshes } from './tool-mesh'

/** How far the shank fades from `--vp-tool` towards the background (steel grey, shading reads). */
export const SHANK_MIX = 0.3
/** How far the flutes fade from `--vp-tool` towards the background (a quiet shade off the shank). */
export const FLUTE_MIX = 0.48
/** How far the nut stub moves from `--vp-tool` towards `--vp-edge`. */
export const NUT_MIX = 0.45

const noRaycast = (): void => {}
const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

export function ToolMarker({
  at,
  shape,
  palette,
}: {
  at: readonly [number, number, number]
  /** The current tool's shape; absent: unknown, the generic marker. */
  shape: ToolShape | undefined
  palette: Palette
}): React.JSX.Element {
  const tones = useMemo(
    () => ({
      generic: colour(palette.tool),
      shank: colour(mix(palette.tool, palette.background, SHANK_MIX)),
      flutes: colour(mix(palette.tool, palette.background, FLUTE_MIX)),
      nut: colour(mix(palette.tool, palette.edge, NUT_MIX)),
    }),
    [palette],
  )
  const meshes = useMemo(() => (shape === undefined ? undefined : toolMeshes(shape)), [shape])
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
  )
}
