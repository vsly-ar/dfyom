// DF1125: the short cross-fade when the drawn step changes (`PartStepView.key`), none under
// reduced motion and none for an edit of the same step. The bigger solid hides the smaller one, so
// it is always the one that fades: the old part out over the new one when material goes, the new
// part in over the old one when material comes back. Doc: docs/plans/proposal-part-at-step.md#drawing-it
import { useLayoutEffect, useMemo, useRef, useState, useEffect } from 'react'
import { BufferAttribute, BufferGeometry, type MeshStandardMaterial } from 'three'
import { vertexColours, type Palette, type SurfaceState } from './colours'
import { useFadeIn } from './DeviationLayer'
import { expandMesh, meshVolume, type PartStepView, type ViewportMesh } from './mesh'

/** `--motion-fast` (tokens.css). */
export const STEP_FADE_MS = 120

const noRaycast = (): void => {}

export interface StepChange {
  readonly from: ViewportMesh
  /** `from` was a step: its raw faces in the stock's colour. */
  readonly fromStep: boolean
  readonly to: ViewportMesh
  /** Material comes back: `to` fades in, and the part itself waits. */
  readonly grows: boolean
}

/** The change of step being drawn, until `done`. */
export function useStepChange(
  mesh: ViewportMesh,
  step: PartStepView | null,
  reducedMotion: boolean,
): { readonly change: StepChange | null; done(): void } {
  const key = step?.key
  const [last, setLast] = useState({ mesh, key })
  const [change, setChange] = useState<StepChange | null>(null)
  if (last.mesh !== mesh || last.key !== key) {
    setLast({ mesh, key })
    setChange(
      last.key === key || last.mesh === mesh || reducedMotion
        ? null
        : {
            from: last.mesh,
            fromStep: last.key !== undefined,
            to: mesh,
            grows: meshVolume(mesh) > meshVolume(last.mesh),
          },
    )
  }
  return { change, done: () => setChange(null) }
}

export function PartStepFade({
  change,
  surfaceState,
  palette,
  onDone,
}: {
  change: StepChange
  surfaceState: SurfaceState
  palette: Palette
  onDone: () => void
}): React.JSX.Element {
  const before = { rawStock: change.fromStep }
  return change.grows ? (
    <>
      <Solid mesh={change.from} state={before} palette={palette} />
      <Solid mesh={change.to} state={surfaceState} palette={palette} fade="in" onDone={onDone} />
    </>
  ) : (
    <Solid mesh={change.from} state={before} palette={palette} fade="out" onDone={onDone} />
  )
}

function Solid({
  mesh,
  state,
  palette,
  fade,
  onDone,
}: {
  mesh: ViewportMesh
  state: SurfaceState
  palette: Palette
  fade?: 'in' | 'out'
  onDone?: () => void
}): React.JSX.Element {
  const geometry = useMemo(() => {
    const b = expandMesh(mesh)
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(b.positions, 3))
    g.setAttribute('normal', new BufferAttribute(b.normals, 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(b.triangles * 9), 3))
    return g
  }, [mesh])
  useEffect(() => () => geometry.dispose(), [geometry])
  // the colours of its first frame: a fade this short does not follow the pulse
  const first = useRef(state)
  useLayoutEffect(() => {
    const attr = geometry.getAttribute('color') as BufferAttribute
    vertexColours(mesh, first.current, palette, attr.array as Float32Array)
    attr.needsUpdate = true
  }, [geometry, mesh, palette])
  const material = useRef<MeshStandardMaterial>(null)
  const start = fade === 'in' ? 0 : 1
  useFadeIn(
    mesh,
    fade === undefined,
    (t) => {
      if (fade === undefined || material.current === null) return
      material.current.opacity = fade === 'in' ? t : 1 - t
      if (t === 1) onDone?.()
    },
    STEP_FADE_MS,
  )
  return (
    <mesh geometry={geometry} raycast={noRaycast} renderOrder={fade === undefined ? 0 : 1}>
      <meshStandardMaterial
        ref={material}
        vertexColors
        transparent={fade !== undefined}
        opacity={start}
        depthWrite={fade === undefined}
        roughness={0.85}
        metalness={0}
        polygonOffset={fade === undefined}
        polygonOffsetFactor={1}
        polygonOffsetUnits={1}
      />
    </mesh>
  )
}
