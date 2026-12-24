// The selected operation's move and resize handles in the 3D view (DF1190), drawn on its face while
// the move key is held (`move-key.ts`). A press inside the outline or on a grip starts a drag; it
// previews the outline and a chip and ends in one commit (one undo step); Escape drops it.
// Doc: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Color, Plane, Raycaster, SRGBColorSpace, Vector2, Vector3, type Group } from 'three'
import { toPartFrame, type FaceFrame } from '../../../core/geometry/face'
import { unapplyPlacement } from '../../../core/geometry/model'
import type { Palette, Rgb } from './colours'
import type { FrameGrip } from './frame-drag'
import { Line } from './Line'
import { localLook, localRay, worldPoint } from './local-space'
import { loopSegments, type Vec3 } from './mesh'
import {
  axesOf,
  dragOperation,
  gripsOf,
  insideLoops,
  outlineOf,
  pointOf,
  sameShape,
  type DragShape,
  type HeldValues,
  type OperationDrag,
  type SnapLine,
} from './op-drag'
import styles from './Viewport.module.css'

type Vec2 = readonly [number, number]

/** What Design gives the view of an operation it can move. */
export interface OperationDragView {
  /** The face the shape lies on, its height there and its extent along `u` and `v` (mm). */
  readonly frame: FaceFrame
  readonly w: number
  readonly span: readonly [Vec2, Vec2]
  readonly shape: DragShape
  /** A named shape's outline (face frame). */
  readonly loops?: readonly DragLoop[]
  readonly held: HeldValues
  readonly lines: readonly SnapLine[]
  /** The snap grid (mm); null: snapping is off. */
  readonly grid: number | null
  readonly min: number
  /** A drag ended with the shape changed: one undo step; false: refused. */
  readonly onCommit: (d: DragShape) => Promise<boolean>
  readonly labels: {
    readonly grips: Readonly<Record<FrameGrip, string>>
    readonly chip: (d: DragShape) => string
  }
}

/** One outline of a dragged shape: closed, or an open path (a stroke of a drawing). */
export type DragLoop = readonly Vec2[] & { readonly open?: true }

/** Why the selected item has no handles, for the chip. */
export interface OperationDragRefusal {
  readonly refused: string
}

const GRIP_AT: Readonly<Record<FrameGrip, Vec2>> = {
  move: [0, 0],
  n: [0, 1],
  s: [0, -1],
  e: [1, 0],
  w: [-1, 0],
  ne: [1, 1],
  nw: [-1, 1],
  se: [1, -1],
  sw: [-1, -1],
}
const CURSORS = ['ew-resize', 'nesw-resize', 'ns-resize', 'nwse-resize'] as const

/** Pointer travel (px) before a press becomes a drag. */
const DRAG_PX = 4
/** Distance (px) within which a line pulls. */
const SNAP_PX = 8
/** Above the face, so the outline does not fight it in depth (mm). */
const LIFT = 0.05
/** The face is seen from its front, not edge-on (cosine of the look and its normal). */
const FACING = -0.2

const noRaycast = (): void => {}
const colour = (c: Rgb) => new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)

interface Held {
  readonly grip: FrameGrip
  readonly pointerId: number
  readonly target: Element
  readonly down: Vec2
  readonly from: Vec2
  readonly mmPerPx: number
  started: boolean
}

export function OperationDragLayer({
  view,
  active,
  palette,
}: {
  view: OperationDragView
  /** The move key is held. */
  active: boolean
  palette: Palette
}): React.JSX.Element {
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const space = useRef<Group>(null)
  const [draft, setDraft] = useState<OperationDrag | null>(null)
  const [grip, setGrip] = useState<FrameGrip | null>(null)
  // the stored shape changed: the preview has done its work
  const [draftOf, setDraftOf] = useState(view.shape)
  if (!sameShape(draftOf, view.shape)) {
    setDraftOf(view.shape)
    if (grip === null) setDraft(null)
  }

  const [facing, setFacing] = useState(false)
  /** The pointer is over the outline. */
  const [inside, setInside] = useState(false)
  const look = useMemo(() => new Vector3(), [])
  useFrame(({ camera }) => {
    const [x, y, z] = view.frame.n
    localLook(camera, space.current, look)
    const f = look.x * x + look.y * y + look.z * z < FACING
    if (f !== facing) setFacing(f)
  })

  const place = (p: Vec2): [number, number, number] => {
    const [x, y, z] = toPartFrame(view.frame, [p[0], p[1], view.w + LIFT])
    return [x, y, z]
  }
  const shownLoops = (s: DragShape): readonly DragLoop[] => {
    if (s.kind !== 'named') return [outlineOf(s)]
    const [du, dv] = [s.at[0] - view.shape.at[0], s.at[1] - view.shape.at[1]]
    return (view.loops ?? []).map((l) => {
      const moved = l.map((p): Vec2 => [p[0] + du, p[1] + dv])
      return l.open ? Object.assign(moved, { open: true as const }) : moved
    })
  }

  const raycaster = useMemo(() => new Raycaster(), [])
  /** The face's point under a client point. */
  const onFace = (x: number, y: number): Vec2 | null => {
    const { camera, gl } = getState()
    const box = gl.domElement.getBoundingClientRect()
    if (box.width === 0 || box.height === 0) return null
    raycaster.setFromCamera(
      new Vector2(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2),
      camera,
    )
    const plane = new Plane().setFromNormalAndCoplanarPoint(
      new Vector3(...view.frame.n),
      new Vector3(...toPartFrame(view.frame, [0, 0, view.w])),
    )
    const v = localRay(raycaster.ray, space.current).intersectPlane(plane, new Vector3())
    if (v === null) return null
    const p = unapplyPlacement(view.frame, [v.x, v.y, v.z] satisfies Vec3)
    return [p[0], p[1]]
  }
  const setControls = (on: boolean) => {
    const c = getState().controls as { enabled: boolean } | null
    if (c) c.enabled = on
  }

  const drag = useRef<Held | null>(null)
  const release = () => {
    const d = drag.current
    drag.current = null
    setGrip(null)
    setControls(true)
    if (d?.target.hasPointerCapture?.(d.pointerId)) d.target.releasePointerCapture(d.pointerId)
  }
  const dragged = (d: Held, e: PointerEvent): OperationDrag | null => {
    const p = onFace(e.clientX, e.clientY)
    if (p === null) return null
    const free = e.altKey || view.grid === null
    return dragOperation(d.grip, view.shape, [p[0] - d.from[0], p[1] - d.from[1]], {
      held: view.held,
      lines: view.lines,
      snap: free ? 0 : SNAP_PX * d.mmPerPx,
      // free: a round number of about a pixel
      step: free ? 10 ** Math.floor(Math.log10(Math.max(1e-4, d.mmPerPx))) : view.grid!,
      min: view.min,
    })
  }
  const press = (e: PointerEvent) => {
    if (e.button !== 0 || !active || !facing || drag.current !== null) return
    const target = e.target
    if (!(target instanceof Element)) return
    const canvas = getState().gl.domElement
    const own = target.closest<HTMLElement>('[data-op-grip]')?.dataset['opGrip']
    if (own === undefined && target !== canvas) return
    const from = onFace(e.clientX, e.clientY)
    const next = onFace(e.clientX + 1, e.clientY)
    if (from === null || (own === undefined && !insideLoops(from, shownLoops(view.shape)))) return
    // a press on the canvas goes on to the scene: without a drag it is a click like any other
    if (own !== undefined) {
      e.preventDefault()
      e.stopPropagation()
    }
    setControls(false)
    target.setPointerCapture?.(e.pointerId)
    drag.current = {
      grip: (own as FrameGrip | undefined) ?? 'move',
      pointerId: e.pointerId,
      target,
      down: [e.clientX, e.clientY],
      from,
      mmPerPx: next === null ? 0 : Math.hypot(next[0] - from[0], next[1] - from[1]),
      started: false,
    }
  }
  const move = (e: PointerEvent) => {
    const d = drag.current
    if (d === null) {
      if (e.target !== getState().gl.domElement) return
      const p = active && facing ? onFace(e.clientX, e.clientY) : null
      setInside(p !== null && insideLoops(p, shownLoops(view.shape)))
      return
    }
    if (e.pointerId !== d.pointerId) return
    if (!d.started && Math.hypot(e.clientX - d.down[0], e.clientY - d.down[1]) < DRAG_PX) return
    d.started = true
    e.stopPropagation()
    setGrip(d.grip)
    const next = dragged(d, e)
    if (next !== null) setDraft(next)
  }
  const lift = (e: PointerEvent) => {
    const d = drag.current
    if (d === null || e.pointerId !== d.pointerId) return
    const end = d.started ? dragged(d, e) : null
    release()
    if (end === null || sameShape(end.shape, view.shape)) return setDraft(null)
    // the preview stays until the stored shape changes; a refusal drops it
    setDraft({ shape: end.shape, on: [] })
    void view.onCommit(end.shape).then((ok) => {
      if (!ok) setDraft(null)
    })
  }
  const cancel = () => {
    if (drag.current === null) return
    release()
    setDraft(null)
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || drag.current === null) return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
  const latest = useRef({ press, move, lift, cancel, key })
  useEffect(() => {
    latest.current = { press, move, lift, cancel, key }
  })
  useEffect(() => {
    const on = {
      pointerdown: (e: PointerEvent) => latest.current.press(e),
      pointermove: (e: PointerEvent) => latest.current.move(e),
      pointerup: (e: PointerEvent) => latest.current.lift(e),
      pointercancel: () => latest.current.cancel(),
    }
    const onKey = (e: KeyboardEvent) => latest.current.key(e)
    const onBlur = () => latest.current.cancel()
    // before the camera controls and the scene
    for (const [k, f] of Object.entries(on)) window.addEventListener(k, f as EventListener, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      latest.current.cancel()
      for (const [k, f] of Object.entries(on))
        window.removeEventListener(k, f as EventListener, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const shown = draft?.shape ?? view.shape
  const dragging = grip !== null
  const handles = facing && (active || dragging)
  useEffect(() => {
    const el = getState().gl.domElement
    if (!handles || !inside) return
    el.style.cursor = 'move'
    return () => {
      el.style.cursor = ''
    }
  }, [handles, inside, getState])
  useEffect(() => invalidate(), [handles, draft, view, invalidate])

  /** The cursor of a grip: the way its side moves on screen. */
  const cursor = (g: FrameGrip): string => {
    if (g === 'move') return 'move'
    const { camera, size } = getState()
    const [x, y] = axesOf(shown)
    const [fx, fy] = GRIP_AT[g]
    const c = pointOf(shown, 0, 0)
    const at = (p: Vec2) => worldPoint(place(p), space.current).project(camera)
    const [a, b] = [at(c), at([c[0] + fx * x[0] + fy * y[0], c[1] + fx * x[1] + fy * y[1]])]
    const turn = Math.atan2((b.y - a.y) * size.height, (b.x - a.x) * size.width)
    return CURSORS[(((Math.round(turn / (Math.PI / 4)) % 4) + 4) % 4) as 0 | 1 | 2 | 3]
  }
  const amber = useMemo(() => colour(palette.selected), [palette.selected])
  const guide = useMemo(() => colour(palette.edge), [palette.edge])
  const [us, vs] = view.span
  const top = pointOf(shown, 0, 1)
  const outline = handles || draft !== null ? loopSegments(shownLoops(shown)).map(place) : []
  return (
    <group ref={space}>
      {outline.length > 0 ? (
        <Line
          points={outline}
          segments
          color={amber}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
        />
      ) : null}
      {dragging
        ? draft?.on.map((l) => (
            <Line
              key={`${l.axis}${l.at}`}
              points={
                l.axis === 'u'
                  ? [place([l.at, vs[0]]), place([l.at, vs[1]])]
                  : [place([us[0], l.at]), place([us[1], l.at])]
              }
              color={guide}
              lineWidth={1}
              dashed
              dashSize={2}
              gapSize={1.5}
              depthTest={false}
              renderOrder={5}
              raycast={noRaycast}
            />
          ))
        : null}
      {handles
        ? gripsOf(shown.kind).map((g) => (
            <Html
              key={g}
              position={place(pointOf(shown, ...GRIP_AT[g]))}
              zIndexRange={[22, 12]}
              className={styles['frameAnchor']}
            >
              <span
                role="img"
                data-op-grip={g}
                data-dragging={dragging && grip === g ? '' : undefined}
                className={g === 'move' ? styles['frameMove'] : styles['frameGrip']}
                style={{ cursor: 'move' }}
                onPointerEnter={(e) => {
                  e.currentTarget.style.cursor = cursor(g)
                }}
                aria-label={view.labels.grips[g]}
              />
            </Html>
          ))
        : null}
      {draft !== null && dragging ? (
        <Html position={place(top)} zIndexRange={[23, 13]} className={styles['zSpotAnchor']}>
          <span
            className={`${styles['zSpotChip']} ${styles['frameChip']}`}
            data-dragging=""
            data-testid="op-drag-chip"
          >
            {view.labels.chip(draft.shape)}
          </span>
        </Html>
      ) : null}
    </group>
  )
}
