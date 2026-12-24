// Pick edges in the 3D view (proposal-edge-finishes.md EB3, § Pick edges mode): an edge break's
// pickable loops drawn as lines on their faces (free in `--aid`, picked in `--vp-selected`, other
// faces' dimmed, a loop another chamfer breaks dashed). The pointer snaps to the nearest loop on
// screen within `SNAP_PX` (`loop-snap.ts`, the measure tool's reach; loops behind the part surface
// under the pointer left out), which thickens and shows a chip with its name; a click (a press that
// moves less than 4 px) toggles a free or picked loop. Like the measure tool it listens on the
// canvas itself; a drag still orbits. Dimmed and taken loops are never toggled. EB3d: a single
// side of a cut loop (`narrow`) is snapped to only while Alt is held (the whole loop otherwise) and
// drawn only picked or hovered.
// Doc: docs/conventions/ui.md#pick-edges-eb3
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { loopStyle } from './edge-pick-style'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Color,
  Mesh,
  Raycaster,
  SRGBColorSpace,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Group,
  type Intersection,
  type Object3D,
} from 'three'
import type { Palette, Rgb } from './colours'
import { worldPoint } from './local-space'
import { nearestLoop, type ScreenLoop, type ScreenPoint } from './loop-snap'
import type { Vec3 } from './mesh'
import styles from './Viewport.module.css'
import { Line } from './Line'

/**
 * A loop that is not pickable (its chip says why). Neutral edge colour, thin, half
 * strength: it reads against the part in every view (EB3b review: at 25% it vanished from Bottom).
 * The look of every loop is `loopStyle` (edge-pick-style.ts).
 */
export { DIMMED_OPACITY } from './edge-pick-style'

/** One line on the part. */
export interface PickLine {
  readonly points: readonly Vec3[]
  readonly open: boolean
}

/** Every stretch of a loop. */
const linesOf = (l: PickLoop): readonly PickLine[] => [l, ...(l.more ?? [])]

/** One loop Pick edges offers. */
export interface PickLoop {
  readonly key: string
  /** Part frame (mm). */
  readonly points: readonly Vec3[]
  readonly open: boolean
  /** RE5: its other stretches, where cuts divide the edge. */
  readonly more?: readonly PickLine[]
  /** The hover chip: "Pocket 2 · rim". */
  readonly label: string
  /**
   * `picked` (a target), `free`, `dimmed` (not pickable, its chip says why), `taken` (another
   * chamfer breaks it: hover shows its chip, never toggled).
   */
  readonly state: 'free' | 'picked' | 'dimmed' | 'taken'
  /**
   * EB3d: one side of a cut loop: the pointer snaps to it only with Alt held (the whole loop
   * without); drawn only while picked or hovered.
   */
  readonly narrow?: boolean
}

export interface LoopPickView {
  readonly loops: readonly PickLoop[]
  /**
   * A click on a free or picked loop; `extend` with Shift, Cmd or Ctrl held (EB4's Edges filter:
   * adds or removes instead of selecting alone).
   */
  onToggle(key: string, extend: boolean): void
  /** EB4: a click on no loop (a taken one counts as a loop); absent: ignored. */
  onMiss?(extend: boolean): void
}

/** A press that moves less than this (px) is a click (ui.md). */
const CLICK_PX = 4

const noRaycast = (): void => {}

/** The part's surface as drawn: it hides the loops behind it (the measure tool's rule). */
function partMeshes(scene: Object3D): Mesh[] {
  const found: Mesh[] = []
  scene.traverse((o) => {
    if (o instanceof Mesh && o.userData['measure'] === 'part' && o.visible) found.push(o)
  })
  return found
}

/** What a hover is read from besides the loops and the pointer: the camera, the surface, the pose. */
function sightKey(camera: Camera, scene: Object3D, space: Object3D | null): string {
  const seen = [camera, ...(space === null ? [] : [space]), ...partMeshes(scene)]
  return seen
    .map((o) => {
      o.updateWorldMatrix(true, false)
      const shape = o instanceof Mesh ? (o.geometry as BufferGeometry).uuid : ''
      return `${shape}${o.matrixWorld.elements.join()}`
    })
    .concat(camera.projectionMatrix.elements.join())
    .join('|')
}

const colour = (c: Rgb): Color => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
const p3 = (p: Vec3): [number, number, number] => [p[0], p[1], p[2]]

interface Hover {
  readonly key: string
  readonly at: Vec3
}

export function EdgePick3d({
  view,
  palette,
}: {
  view: LoopPickView
  palette: Palette
}): React.JSX.Element {
  const gl = useThree((s) => s.gl)
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const [hover, setHover] = useState<Hover | null>(null)
  /** The part frame as drawn (the scene may be posed, DF1200). */
  const space = useRef<Group>(null)
  const latest = useRef(view)
  /** Reads the hover again where the pointer rests. */
  const again = useRef<() => void>(null)
  useLayoutEffect(() => {
    latest.current = view
  })

  useEffect(() => {
    const el = gl.domElement
    const raycaster = new Raycaster()
    let down: { x: number; y: number } | null = null
    let last: { clientX: number; clientY: number; altKey: boolean } | null = null
    const snapAt = (e: { clientX: number; clientY: number; altKey: boolean }): Hover | null => {
      const { camera, scene, size } = getState()
      const r = el.getBoundingClientRect()
      const px: [number, number] = [e.clientX - r.left, e.clientY - r.top]
      raycaster.setFromCamera(
        new Vector2((px[0] / size.width) * 2 - 1, -(px[1] / size.height) * 2 + 1),
        camera,
      )
      const hits: Intersection[] = []
      for (const m of partMeshes(scene)) Mesh.prototype.raycast.call(m, raycaster, hits)
      const hit = hits.reduce<Intersection | undefined>(
        (a, h) => (a === undefined || h.distance < a.distance ? h : a),
        undefined,
      )
      const origin = raycaster.ray.origin
      const dir = raycaster.ray.direction
      const v = new Vector3()
      const onScreen = (p: Vec3): ScreenPoint => {
        worldPoint(p, space.current, v)
        const depth = (v.x - origin.x) * dir.x + (v.y - origin.y) * dir.y + (v.z - origin.z) * dir.z
        v.project(camera)
        return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height, depth]
      }
      // DF669: a dimmed loop is hovered too (its chip says why it is not pickable), never toggled
      const live = latest.current.loops
      const maxDepth =
        hit === undefined ? Infinity : hit.distance + Math.max(0.5, 0.02 * hit.distance)
      const snap = (loops: readonly PickLoop[]) =>
        nearestLoop(
          px,
          loops.flatMap((l) =>
            linesOf(l).map((x, line): ScreenLoop => ({
              key: l.key,
              line,
              open: x.open,
              points: x.points.map(onScreen),
            })),
          ),
          { maxDepth },
        )
      // EB3d: with Alt a cut loop's single side first, any other loop where none is near
      const s =
        (e.altKey ? snap(live.filter((l) => l.narrow === true)) : null) ??
        snap(live.filter((l) => l.narrow !== true))
      if (s === null) return null
      const pts = linesOf(live.find((l) => l.key === s.key)!)[s.line]!.points
      const a = pts[s.segment]!
      const b = pts[(s.segment + 1) % pts.length]!
      return {
        key: s.key,
        at: [0, 1, 2].map((i) => a[i]! + s.t * (b[i]! - a[i]!)) as unknown as Vec3,
      }
    }
    const show = (h: Hover | null) => {
      setHover((prev) => (prev?.key === h?.key && prev?.at === h?.at ? prev : h))
      const state =
        h === null ? undefined : latest.current.loops.find((l) => l.key === h.key)?.state
      el.style.cursor = state === 'free' || state === 'picked' ? 'pointer' : ''
      invalidate()
    }
    const move = (e: PointerEvent) => {
      last = { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey }
      show(snapAt(e))
    }
    // EB3d: pressing or releasing Alt narrows or widens the hover where the pointer rests
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || last === null) return
      last = { ...last, altKey: e.type === 'keydown' }
      show(snapAt(last))
    }
    const press = (e: PointerEvent) => {
      if (e.button === 0) down = { x: e.clientX, y: e.clientY }
    }
    const release = (e: PointerEvent) => {
      const d = down
      down = null
      if (d === null || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_PX) return
      const h = snapAt(e)
      const loop = h === null ? undefined : latest.current.loops.find((l) => l.key === h.key)
      const extend = e.shiftKey || e.metaKey || e.ctrlKey
      if (loop?.state === 'free' || loop?.state === 'picked')
        latest.current.onToggle(loop.key, extend)
      else if (loop === undefined) latest.current.onMiss?.(extend)
    }
    const leave = () => {
      last = null
      show(null)
    }
    again.current = () => {
      if (last !== null) show(snapAt(last))
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerdown', press)
    el.addEventListener('pointerup', release)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.style.cursor = ''
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerdown', press)
      el.removeEventListener('pointerup', release)
      el.removeEventListener('pointerleave', leave)
    }
  }, [gl, getState, invalidate])

  useEffect(() => {
    // the pointer may rest where the loops just changed: its hover is read again
    again.current?.()
    invalidate()
  }, [view, invalidate])
  // the part may turn (DF1200), change or be zoomed under a resting pointer: read the hover again
  const sight = useRef('')
  useFrame(({ camera, scene }) => {
    const key = sightKey(camera, scene, space.current)
    if (key === sight.current) return
    sight.current = key
    again.current?.()
  })
  // each loop's anchor but a taken one's on screen (its segment midpoint nearest the camera, canvas px) on
  // the canvas as `data-pick-anchors`, for the e2e tests' pointer; rewritten as the camera moves
  const anchorsKey = useRef('')
  useFrame(({ camera, size, gl: renderer }) => {
    const v = new Vector3()
    const eye = camera.position
    const anchors = view.loops
      .filter((l) => l.state !== 'taken')
      .map((l) => {
        let best: { d: number; p: Vec3 } | undefined
        for (const { points, open } of linesOf(l)) {
          const n = points.length
          for (let i = 0; i < (open ? n - 1 : n); i++) {
            const a = points[i]!
            const b = points[(i + 1) % n]!
            const m: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
            const d = worldPoint(m, space.current, v).distanceTo(eye)
            if (best === undefined || d < best.d) best = { d, p: m }
          }
        }
        if (best === undefined) return undefined
        worldPoint(best.p, space.current, v).project(camera)
        const x = Math.round(((v.x + 1) / 2) * size.width)
        const y = Math.round(((1 - v.y) / 2) * size.height)
        return {
          label: l.label,
          state: l.state,
          x,
          y,
          ...(l.narrow === true ? { narrow: true } : {}),
        }
      })
      .filter((a) => a !== undefined)
    const key = JSON.stringify(anchors)
    if (key === anchorsKey.current) return
    anchorsKey.current = key
    renderer.domElement.dataset['pickAnchors'] = key
  })
  useEffect(() => {
    const el = gl.domElement
    return () => {
      delete el.dataset['pickAnchors']
    }
  }, [gl])
  const colours = useMemo(
    () => ({
      aid: colour(palette.aid),
      selected: colour(palette.selected),
      edge: colour(palette.edge),
    }),
    [palette],
  )
  const hovered = hover === null ? undefined : view.loops.find((l) => l.key === hover.key)

  return (
    <group ref={space} userData={{ pickLoops: true }}>
      {view.loops
        .filter(
          (l) =>
            l.points.length >= 2 &&
            (l.narrow !== true || l.state === 'picked' || l.key === hovered?.key),
        )
        .flatMap((l) => linesOf(l).map((line, i) => ({ l, line, i })))
        .map(({ l, line, i }) => {
          const look = loopStyle(l, l.key === hovered?.key)
          return (
            <Line
              key={`${l.key}/${i}`}
              points={(line.open ? line.points : [...line.points, line.points[0]!]).map(p3)}
              color={colours[look.colour]}
              lineWidth={look.width}
              transparent
              opacity={look.opacity}
              dashed={l.state === 'taken'}
              dashSize={1}
              gapSize={1}
              renderOrder={look.renderOrder}
              raycast={noRaycast}
            />
          )
        })}
      {hover !== null && hovered !== undefined ? (
        <Html position={p3(hover.at)} zIndexRange={[30, 20]}>
          <div className={styles['snapAnchor']}>
            <div
              key={hovered.key}
              className={styles['pickChip']}
              data-testid="pick-edge-chip"
              data-state={hovered.state}
            >
              {hovered.label}
            </div>
          </div>
        </Html>
      ) : null}
    </group>
  )
}
