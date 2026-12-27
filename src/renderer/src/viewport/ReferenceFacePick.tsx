// Picks a flat face of a reference ("Plane from this face", UXD-03): the ghost is never pickable, so
// while the Reference panel asks for a face this raycasts the one ghost on purpose, as the measure
// tool does. The face under the pointer is drawn in `--vp-hover`; a click (a press that moves less
// than 4 px) gives the triangle it hit; a drag still orbits. Escape is the pick request's.
// Doc: docs/conventions/ui.md#reference-tools-df60
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Mesh, Raycaster, Vector2, type Intersection } from 'three'
import { faceTriangles } from '../../../core/design/mesh-planes'
import { FaceHighlight } from './FaceHighlight'
import type { Rgb } from './colours'

export interface FacePickView {
  /** The ghost to pick on: its triangles (source units) and model matrix. */
  readonly positions: Float32Array
  readonly matrix: readonly number[]
  /** The clicked triangle, in the order of the stored model. */
  onPick(triangle: number): void
}

/** A press that moves less than this (px) is a click (ui.md). */
const CLICK_PX = 4
/** Points this near a plane are in it (mm), a little over the finder's own. */
const IN_PLANE_MM = 0.01

/** The positions of the face that `triangle` lies in, for `FaceHighlight`. */
export function faceOf(
  { positions, matrix }: Pick<FacePickView, 'positions' | 'matrix'>,
  triangle: number,
): { readonly triangles: ReadonlySet<number>; readonly positions: Float32Array } {
  const scale = Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!)
  const list = faceTriangles(positions, triangle, IN_PLANE_MM / scale)
  const out = new Float32Array(list.length * 9)
  list.forEach((t, i) => out.set(positions.subarray(t * 9, t * 9 + 9), i * 9))
  return { triangles: new Set(list), positions: out }
}

export function ReferenceFacePick({
  view,
  colour,
  reducedMotion,
}: {
  view: FacePickView
  colour: Rgb
  reducedMotion: boolean
}): React.JSX.Element | null {
  const gl = useThree((s) => s.gl)
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const [face, setFace] = useState<ReturnType<typeof faceOf> | null>(null)
  const latest = useRef(view)
  useLayoutEffect(() => {
    latest.current = view
  })
  const { positions } = view

  useEffect(() => {
    const el = gl.domElement
    // Pick edges writes the canvas's own cursor, so this one goes on its parent
    const holder = el.parentElement ?? el
    const raycaster = new Raycaster()
    let down: { x: number; y: number } | null = null
    let shown: ReturnType<typeof faceOf> | null = null
    const hit = (e: MouseEvent): number | undefined => {
      const { camera, scene, size } = getState()
      const r = el.getBoundingClientRect()
      raycaster.setFromCamera(
        new Vector2(
          ((e.clientX - r.left) / size.width) * 2 - 1,
          -((e.clientY - r.top) / size.height) * 2 + 1,
        ),
        camera,
      )
      const hits: Intersection[] = []
      scene.traverse((o) => {
        if (o instanceof Mesh && o.userData['measure'] === 'reference' && o.visible) {
          const at = (o.geometry as Mesh['geometry']).getAttribute('position')
          if (at.array === positions) Mesh.prototype.raycast.call(o, raycaster, hits)
        }
      })
      return hits.reduce<Intersection | undefined>(
        (a, h) => (a === undefined || h.distance < a.distance ? h : a),
        undefined,
      )?.faceIndex as number | undefined
    }
    const show = (triangle: number | undefined) => {
      if (triangle !== undefined && shown?.triangles.has(triangle) === true) return
      shown = triangle === undefined ? null : faceOf(latest.current, triangle)
      holder.style.cursor = shown === null ? '' : 'pointer'
      if (shown === null) delete el.dataset['referenceFace']
      else el.dataset['referenceFace'] = String(shown.triangles.size)
      setFace(shown)
      invalidate()
    }
    const move = (e: PointerEvent) => {
      // an orbit keeps the face it started on
      if (e.buttons === 0) show(hit(e))
    }
    const press = (e: PointerEvent) => {
      if (e.button === 0) down = { x: e.clientX, y: e.clientY }
    }
    const click = (e: MouseEvent) => {
      const d = down
      down = null
      if (d === null || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_PX) return
      const triangle = hit(e)
      // after the view's own click handler: with the pick over it would clear the selection, which
      // closes the panel that asked
      if (triangle !== undefined) setTimeout(() => latest.current.onPick(triangle))
    }
    const leave = () => show(undefined)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerdown', press)
    el.addEventListener('click', click)
    el.addEventListener('pointerleave', leave)
    return () => {
      show(undefined)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerdown', press)
      el.removeEventListener('click', click)
      el.removeEventListener('pointerleave', leave)
    }
  }, [gl, getState, invalidate, positions])

  const highlight = useMemo(
    () => (face === null ? null : { positions: face.positions, matrix: view.matrix }),
    [face, view.matrix],
  )
  return highlight === null ? null : (
    <FaceHighlight highlight={highlight} colour={colour} reducedMotion={reducedMotion} />
  )
}
