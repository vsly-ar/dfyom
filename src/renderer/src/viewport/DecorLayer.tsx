// PW14b: the decorative passes' relief over the simulated stock and the 3D view's part (plan
// scene): per decorated floor its relief (core `toolpath/decor-relief.ts`, a finer grid than the
// simulation's column map) as a texture multiplied over the surface on a plane at the decorated
// surface, so a texture's scoops or a raster's rows read in the material's own colour. Drawn in
// the setup's WCS, never picked, no depth write; the plane covers only the strokes' reach, inside
// the floor. Props only.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b
import { useEffect, useMemo } from 'react'
import {
  CustomBlending,
  DataTexture,
  DstColorFactor,
  LinearFilter,
  PlaneGeometry,
  RGBAFormat,
  ZeroFactor,
} from 'three'

/** One decorated floor's relief (`RunScene.decor`). */
export interface DecorOverlay {
  /** Its machining operation (`<op>_<type>`): the key. */
  readonly id: string
  /** The texture: RGBA, `nu` × `nv`, row 0 at `y0` (`reliefMultiply`). */
  readonly pixels: Uint8ClampedArray
  readonly nu: number
  readonly nv: number
  /** Its corners (WCS, mm). */
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
  /** The decorated surface's z (WCS, mm). */
  readonly z: number
}

/** Lift over the surface (mm): above the cut floor, which lies under it. */
const LIFT = 0.005

const noRaycast = (): void => {}

export function DecorLayer({ decor }: { decor: readonly DecorOverlay[] }): React.JSX.Element {
  return (
    <group raycast={noRaycast}>
      {decor.map((d) => (
        <DecorPlane key={d.id} decor={d} />
      ))}
    </group>
  )
}

function DecorPlane({ decor: d }: { decor: DecorOverlay }): React.JSX.Element {
  const geometry = useMemo(() => new PlaneGeometry(d.x1 - d.x0, d.y1 - d.y0), [d])
  const texture = useMemo(() => {
    const t = new DataTexture(d.pixels, d.nu, d.nv, RGBAFormat)
    t.magFilter = LinearFilter
    t.minFilter = LinearFilter
    t.needsUpdate = true
    return t
  }, [d])
  useEffect(
    () => () => {
      geometry.dispose()
      texture.dispose()
    },
    [geometry, texture],
  )
  return (
    <mesh
      geometry={geometry}
      position={[(d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2, d.z + LIFT]}
      raycast={noRaycast}
      renderOrder={2}
    >
      {/* multiplied over what is drawn: white keeps it, grey shades it */}
      <meshBasicMaterial
        map={texture}
        transparent
        depthWrite={false}
        blending={CustomBlending}
        blendSrc={DstColorFactor}
        blendDst={ZeroFactor}
        toneMapped={false}
      />
    </mesh>
  )
}
