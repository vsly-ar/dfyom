// Faces of a reference's ghost in one colour over everything (the hovered level, the face under the
// pointer, the picked one), drawn with the ghost's matrix, never pickable; it fades in.
// Doc: docs/conventions/ui.md#reference-tools-df60
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Matrix4,
  SRGBColorSpace,
  type MeshBasicMaterial,
} from 'three'
import type { Rgb } from './colours'

/** Triangles in source units (9 numbers each) and the ghost's model matrix. */
export interface HighlightedFaces {
  readonly positions: Float32Array
  readonly matrix: readonly number[]
}

/** Opacity of the highlighted faces. */
const FACE_HIGHLIGHT_OPACITY = 0.55
/** `--motion-fast` (tokens.css): the highlight fades in. */
const FADE_MS = 120

const noRaycast = (): void => {}
const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

export function FaceHighlight({
  highlight,
  colour: c,
  reducedMotion,
}: {
  highlight: HighlightedFaces
  colour: Rgb
  reducedMotion: boolean
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const geometry = useMemo(() => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(highlight.positions, 3))
    g.computeBoundingSphere()
    return g
  }, [highlight.positions])
  useEffect(() => () => geometry.dispose(), [geometry])
  const matrix = useMemo(() => new Matrix4().fromArray([...highlight.matrix]), [highlight.matrix])
  const tint = useMemo(() => colour(c), [c])
  const material = useRef<MeshBasicMaterial>(null)
  const start = useRef<number | null>(null)
  useEffect(() => {
    start.current = null
    invalidate()
  }, [geometry, invalidate])
  useFrame(({ clock }) => {
    const now = clock.getElapsedTime() * 1000
    start.current ??= now
    const t = reducedMotion ? 1 : Math.min(1, (now - start.current) / FADE_MS)
    if (material.current) material.current.opacity = FACE_HIGHLIGHT_OPACITY * t
    if (t < 1) invalidate()
  })
  return (
    <group matrixAutoUpdate={false} matrix={matrix}>
      <mesh geometry={geometry} raycast={noRaycast} renderOrder={5}>
        <meshBasicMaterial
          ref={material}
          color={tint}
          transparent
          opacity={reducedMotion ? FACE_HIGHLIGHT_OPACITY : 0}
          depthWrite={false}
          depthTest={false}
          side={DoubleSide}
        />
      </mesh>
    </group>
  )
}
