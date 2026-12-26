// The part frame in the 3D view (stock and part PF2): the frame outlined round the part (top and
// bottom rings, the four corners), the waste outside it tinted on the part's mesh (a shader on the
// part's material: `wasteUniforms`, `useWasteTint`), and, in a top view while the part itself is
// selected, the frame's handles: a move grip at its centre and a resize grip at each corner and
// side. A drag previews the frame (outline, tint and a size chip follow it), snapped to the
// stock's edges and centre lines, else to the snap grid (Alt: free), and ends in one commit (one
// undo step); Escape cancels it. PF5: the other parts on a shared stock (neighbours) are drawn
// dashed on the stock's top with their names, and a drag snaps to their edges too. DF919: a plan
// of several parts outlines every part it cuts (named), the waste tint leaving them all out.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2, #implementation-pf5,
// docs/conventions/ui.md#part-frame-pf2
import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Color,
  Plane,
  Raycaster,
  SRGBColorSpace,
  Vector2,
  Vector3,
  Vector4,
  type Group,
  type Material,
} from 'three'
import type { Palette, Rgb } from './colours'
import { localLook, localRay } from './local-space'
import { dragFrame, type FrameDrag, type FrameGrip, type FrameRect } from './frame-drag'
import { Line } from './Line'
import styles from './Viewport.module.css'

/** What Design gives the viewport of a framed part. */
export interface PartFrameView {
  /** The stock (mm): the frame lies in its top face's rectangle `[0, L] × [0, W]`. */
  readonly stock: { readonly length: number; readonly width: number; readonly thickness: number }
  /** The part frame (stock coordinates, mm). */
  readonly rect: FrameRect
  /** Move and resize handles (in a top view): the part itself is selected, nothing is picking. */
  readonly editable: boolean
  /** The snap grid (mm) a drag rounds to off the stock's lines; null: snapping is off. */
  readonly grid: number | null
  /** A drag ended with the frame changed: commit it (one undo step); false: refused. */
  readonly onCommit?: (d: FrameDrag) => Promise<boolean> | void
  /** PF5: the other parts on a shared stock: their names, frames and, by the same
   * id, their copies outside them (stock coordinates, mm). */
  readonly neighbours?: readonly {
    readonly id: string
    readonly name: string
    readonly rect: FrameRect
  }[]
  /**
   * Hardening DF919: a plan of several parts (PF6): every part it cuts, in its order, named, the
   * first's frame `rect`; each outlined like it (read-only), and the waste tint leaves them all
   * out. Absent: the one part of `rect`.
   */
  readonly planned?: readonly {
    readonly id: string
    readonly name: string
    readonly rect: FrameRect
  }[]
  /** The handles' names and the drag chip's text. */
  readonly labels: {
    readonly grips: Readonly<Record<FrameGrip, string>>
    readonly chip: (d: FrameDrag) => string
  }
}

/** DF919: how many other planned parts' frames the tint leaves out (more: their bounding box). */
export const MORE_BOXES = 7

/** How much the waste's colour moves toward the viewport background. */
export const WASTE_MIX = 0.45

/** The waste tint's uniforms, shared by the part's material and the drag preview. */
export interface WasteUniforms {
  readonly wasteBox: { value: Vector4 }
  /** DF919: the other planned parts' frames, not waste either (the first `wasteMoreCount`). */
  readonly wasteMore: { value: Vector4[] }
  readonly wasteMoreCount: { value: number }
  readonly wasteColour: { value: Color }
  readonly wasteMix: { value: number }
}

export function wasteUniforms(colour: Rgb): WasteUniforms {
  return {
    // nothing tinted until the frame layer sets the box (it does as it mounts)
    wasteBox: { value: new Vector4(-Infinity, -Infinity, Infinity, Infinity) },
    wasteMore: { value: Array.from({ length: MORE_BOXES }, () => new Vector4()) },
    wasteMoreCount: { value: 0 },
    wasteColour: { value: new Color().setRGB(colour[0], colour[1], colour[2], SRGBColorSpace) },
    wasteMix: { value: WASTE_MIX },
  }
}

const boxOf = (r: FrameRect) => new Vector4(r.x, r.y, r.x + r.length, r.y + r.width)

/**
 * DF919: the other planned parts' boxes for the tint, at most `MORE_BOXES` (the last one then
 * spans the rest).
 */
export function moreBoxes(rects: readonly FrameRect[]): Vector4[] {
  const boxes = rects.map(boxOf)
  if (boxes.length <= MORE_BOXES) return boxes
  const rest = boxes.slice(MORE_BOXES - 1)
  const span = new Vector4(
    Math.min(...rest.map((b) => b.x)),
    Math.min(...rest.map((b) => b.y)),
    Math.max(...rest.map((b) => b.z)),
    Math.max(...rest.map((b) => b.w)),
  )
  return [...boxes.slice(0, MORE_BOXES - 1), span]
}

/** DF919: the tint's other planned frames set to `rects` (the uniforms are shared, mutable). */
function setMoreBoxes(u: WasteUniforms, rects: readonly FrameRect[]): void {
  const more = moreBoxes(rects)
  more.forEach((b, i) => u.wasteMore.value[i]!.copy(b))
  u.wasteMoreCount.value = more.length
}

/**
 * The shader hook of the part's material: fragments outside the frame (by their x and y in the
 * part mesh's own coordinates, the stock's) move toward the background colour.
 */
export function wasteShader(u: WasteUniforms): {
  onBeforeCompile: Material['onBeforeCompile']
  customProgramCacheKey: () => string
} {
  return {
    customProgramCacheKey: () => 'dfyom-waste',
    onBeforeCompile: (shader) => {
      Object.assign(shader.uniforms, u)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWastePos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWastePos = transformed;')
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          [
            '#include <common>',
            'varying vec3 vWastePos;',
            'uniform vec4 wasteBox;',
            `uniform vec4 wasteMore[${MORE_BOXES}];`,
            'uniform int wasteMoreCount;',
            'uniform vec3 wasteColour;',
            'uniform float wasteMix;',
          ].join('\n'),
        )
        .replace(
          '#include <color_fragment>',
          [
            '#include <color_fragment>',
            'float wasteEps = 1e-3;',
            'bool wasteOut = vWastePos.x < wasteBox.x - wasteEps || vWastePos.x > wasteBox.z + wasteEps ||',
            '    vWastePos.y < wasteBox.y - wasteEps || vWastePos.y > wasteBox.w + wasteEps;',
            `for (int i = 0; i < ${MORE_BOXES}; i++) {`,
            '  if (i >= wasteMoreCount) break;',
            '  vec4 b = wasteMore[i];',
            '  if (vWastePos.x >= b.x - wasteEps && vWastePos.x <= b.z + wasteEps &&',
            '      vWastePos.y >= b.y - wasteEps && vWastePos.y <= b.w + wasteEps) wasteOut = false;',
            '}',
            'if (wasteOut) diffuseColor.rgb = mix(diffuseColor.rgb, wasteColour, wasteMix);',
          ].join('\n'),
        )
    },
  }
}

/** A hair above and below the stock, so the rings do not fight its faces in depth. */
const LIFT = 0.05
/** Pointer travel (px) before a press on a grip becomes a drag. */
const DRAG_PX = 3
/** Distance (px) within which a side snaps to a stock line. */
const SNAP_PX = 8

const GRIP_AT: Readonly<Record<FrameGrip, readonly [number, number]>> = {
  move: [0.5, 0.5],
  n: [0.5, 1],
  s: [0.5, 0],
  e: [1, 0.5],
  w: [0, 0.5],
  ne: [1, 1],
  nw: [0, 1],
  se: [1, 0],
  sw: [0, 0],
}

const CURSOR: Readonly<Record<FrameGrip, string>> = {
  move: 'move',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
}

function rings(r: FrameRect, t: number): [number, number, number][] {
  const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.length, r.y + r.width]
  const ring = (z: number): [number, number, number][] => [
    [x0, y0, z],
    [x1, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x1, y1, z],
    [x0, y1, z],
    [x0, y1, z],
    [x0, y0, z],
  ]
  const top = LIFT
  const bottom = -t - LIFT
  return [
    ...ring(top),
    ...ring(bottom),
    ...[
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ].flatMap(([x, y]): [number, number, number][] => [
      [x!, y!, top],
      [x!, y!, bottom],
    ]),
  ]
}

/** A neighbour's frame on the stock's top (segment pairs). */
function topRing(r: FrameRect): [number, number, number][] {
  const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.length, r.y + r.width]
  return [
    [x0, y0, LIFT],
    [x1, y0, LIFT],
    [x1, y0, LIFT],
    [x1, y1, LIFT],
    [x1, y1, LIFT],
    [x0, y1, LIFT],
    [x0, y1, LIFT],
    [x0, y0, LIFT],
  ]
}

const sameRect = (a: FrameRect, b: FrameRect) =>
  a.x === b.x && a.y === b.y && a.length === b.length && a.width === b.width

export function PartFrameLayer({
  view,
  palette,
  waste,
}: {
  view: PartFrameView
  palette: Palette
  /** The part material's tint uniforms (null: no mesh), moved with the drag preview. */
  waste: WasteUniforms | null
}): React.JSX.Element {
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const [draft, setDraft] = useState<FrameDrag | null>(null)
  const [hovered, setHovered] = useState<FrameGrip | null>(null)
  // the committed frame changed (or the commit was refused): the preview has done its work
  const { rect } = view
  const [draftOf, setDraftOf] = useState(rect)
  if (draftOf !== rect) {
    setDraftOf(rect)
    setDraft(null)
  }
  // the grip held (state: the render reads it, the drag ref is for the pointer handlers)
  const [held, setHeld] = useState<FrameGrip | null>(null)
  const shown = draft ?? rect
  // DF919: the other parts a plan of several parts cuts (the first is `rect`'s)
  const others = useMemo(() => (view.planned ?? []).slice(1), [view.planned])
  useEffect(() => {
    if (waste === null) return
    waste.wasteBox.value.copy(boxOf(shown))
    setMoreBoxes(
      waste,
      others.map((p) => p.rect),
    )
    invalidate()
  }, [waste, shown, others, invalidate])

  /** The part frame as drawn (the scene may be posed, DF1200). */
  const space = useRef<Group>(null)
  // a top view: the camera looks down (within ≈ 18°)
  const [top, setTop] = useState(false)
  const topRef = useRef(false)
  const dir = useMemo(() => new Vector3(), [])
  useFrame(({ camera }) => {
    localLook(camera, space.current, dir)
    const t = dir.z < -0.95
    if (t === topRef.current) return
    topRef.current = t
    setTop(t)
  })

  const drag = useRef<{
    grip: FrameGrip
    pointerId: number
    down: [number, number]
    from: Vector3
    mmPerPx: number
    started: boolean
    target: HTMLElement
  } | null>(null)
  const raycaster = useMemo(() => new Raycaster(), [])
  const plane = useMemo(() => new Plane(new Vector3(0, 0, 1), 0), [])
  /** The point on the stock top's plane under client point (x, y). */
  const onTop = useCallback(
    (x: number, y: number): Vector3 | null => {
      const { camera, gl } = getState()
      const box = gl.domElement.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) return null
      const ndc = new Vector2(
        ((x - box.left) / box.width) * 2 - 1,
        -((y - box.top) / box.height) * 2 + 1,
      )
      raycaster.setFromCamera(ndc, camera)
      return localRay(raycaster.ray, space.current).intersectPlane(plane, new Vector3())
    },
    [getState, raycaster, plane],
  )
  const setControls = (on: boolean) => {
    const c = getState().controls as { enabled: boolean } | null
    if (c) c.enabled = on
  }
  const moved = (e: PointerEvent | React.PointerEvent): FrameDrag | null => {
    const d = drag.current
    if (d === null) return null
    const p = onTop(e.clientX, e.clientY)
    if (p === null) return null
    const free = e.altKey || view.grid === null
    const others = view.neighbours ?? []
    return dragFrame(
      d.grip,
      rect,
      p.x - d.from.x,
      p.y - d.from.y,
      view.stock.length,
      view.stock.width,
      free ? 0 : SNAP_PX * d.mmPerPx,
      free ? 1e-3 : view.grid!,
      {
        xs: others.flatMap((n) => [n.rect.x, n.rect.x + n.rect.length]),
        ys: others.flatMap((n) => [n.rect.y, n.rect.y + n.rect.width]),
      },
    )
  }
  const release = () => {
    const d = drag.current
    drag.current = null
    setHeld(null)
    setControls(true)
    if (d !== null && d.target.hasPointerCapture(d.pointerId))
      d.target.releasePointerCapture(d.pointerId)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || drag.current === null) return
      e.preventDefault()
      e.stopPropagation()
      release()
      setDraft(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  useEffect(() => () => setControls(true), []) // eslint-disable-line react-hooks/exhaustive-deps

  const onDown = (grip: FrameGrip) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const from = onTop(e.clientX, e.clientY)
    const next = onTop(e.clientX + 1, e.clientY)
    if (from === null) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    setControls(false)
    setHeld(grip)
    drag.current = {
      grip,
      pointerId: e.pointerId,
      down: [e.clientX, e.clientY],
      from,
      mmPerPx: next === null ? 0 : next.distanceTo(from),
      started: false,
      target: e.currentTarget,
    }
  }
  const onMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (d === null || e.pointerId !== d.pointerId) return
    e.stopPropagation()
    if (!d.started) {
      if (Math.hypot(e.clientX - d.down[0], e.clientY - d.down[1]) < DRAG_PX) return
      d.started = true
    }
    const next = moved(e)
    if (next !== null) setDraft(next)
  }
  const onUp = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (d === null || e.pointerId !== d.pointerId) return
    e.stopPropagation()
    const end = d.started ? moved(e) : null
    release()
    if (end === null || sameRect(end, rect)) return setDraft(null)
    setDraft(end)
    // the preview stays until the frame changes; a refusal drops it
    void Promise.resolve(view.onCommit?.(end)).then((ok) => {
      if (ok === false) setDraft(null)
    })
  }

  const dragging = draft !== null
  const lit = dragging || hovered !== null
  const c = useMemo(() => {
    const k = lit ? palette.selected : palette.edge
    return new Color().setRGB(k[0], k[1], k[2], SRGBColorSpace)
  }, [lit, palette])
  const points = useMemo(() => rings(shown, view.stock.thickness), [shown, view.stock.thickness])
  const neighbourColour = useMemo(() => {
    const k = palette.edge
    return new Color().setRGB(k[0], k[1], k[2], SRGBColorSpace)
  }, [palette])
  const handles = view.editable && top
  const at = (g: FrameGrip): [number, number, number] => [
    shown.x + GRIP_AT[g][0] * shown.length,
    shown.y + GRIP_AT[g][1] * shown.width,
    LIFT,
  ]
  return (
    <group ref={space}>
      <Line
        points={points}
        segments
        color={c}
        lineWidth={lit ? 1.5 : 1}
        transparent
        opacity={lit ? 1 : 0.8}
        renderOrder={3}
        raycast={() => undefined}
      />
      {others.map((p) => (
        <Line
          key={p.id}
          points={rings(p.rect, view.stock.thickness)}
          segments
          color={c}
          lineWidth={1}
          transparent
          opacity={0.8}
          renderOrder={3}
          raycast={() => undefined}
        />
      ))}
      {(view.planned ?? []).map((p) => (
        <Html
          key={p.id}
          position={[p.rect.x + p.rect.length / 2, p.rect.y + p.rect.width / 2, LIFT]}
          zIndexRange={[21, 11]}
          className={styles['frameAnchor']}
        >
          <span className={styles['neighbourChip']} data-planned-part={p.id}>
            {p.name}
          </span>
        </Html>
      ))}
      {(view.neighbours ?? []).map((n, i, all) => (
        <group key={`${n.id}.${i}`}>
          <Line
            points={topRing(n.rect)}
            segments
            color={neighbourColour}
            lineWidth={1}
            dashed
            dashSize={2}
            gapSize={1.5}
            transparent
            opacity={0.7}
            renderOrder={3}
            raycast={() => undefined}
          />
          {/* DIR1: a part with copies is named once, on its frame */}
          {all.findIndex((x) => x.id === n.id) !== i ? null : (
            <Html
              position={[n.rect.x + n.rect.length / 2, n.rect.y + n.rect.width / 2, LIFT]}
              zIndexRange={[21, 11]}
              className={styles['frameAnchor']}
            >
              <span className={styles['neighbourChip']} data-neighbour={n.id}>
                {n.name}
              </span>
            </Html>
          )}
        </group>
      ))}
      {handles
        ? (Object.keys(GRIP_AT) as FrameGrip[]).map((g) => (
            <Html key={g} position={at(g)} zIndexRange={[22, 12]} className={styles['frameAnchor']}>
              <span
                role="img"
                data-frame-grip={g}
                data-dragging={draft !== null && held === g ? '' : undefined}
                className={g === 'move' ? styles['frameMove'] : styles['frameGrip']}
                style={{ cursor: CURSOR[g] }}
                aria-label={view.labels.grips[g]}
                onPointerDown={onDown(g)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={() => {
                  release()
                  setDraft(null)
                }}
                onPointerEnter={() => setHovered(g)}
                onPointerLeave={() => setHovered(null)}
              />
            </Html>
          ))
        : null}
      {draft !== null ? (
        <Html position={at('n')} zIndexRange={[23, 13]} className={styles['zSpotAnchor']}>
          <span
            className={`${styles['zSpotChip']} ${styles['frameChip']}`}
            data-dragging=""
            data-frame-chip=""
          >
            {view.labels.chip(draft)}
          </span>
        </Html>
      ) : null}
    </group>
  )
}
