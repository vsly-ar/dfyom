// The flat (2D, orthographic) canvas shared by the Shape Editor's view (ShapeView.tsx, task U1)
// and the Plan operation drawing (v0.7 PW9, OperationDrawing.tsx): the element's size, the view
// (`flat-view.ts`) fitted to the drawing's bounds until the user pans or zooms, wheel zoom to the
// cursor and trackpad pan (`wheel.ts`), the zoom keys (`canvas-zoom.ts`), drag pan from empty space, and the grid. The callers keep
// their own content, gestures on it and keys; this is only the paper under them.
// Doc: docs/conventions/ui.md#shape-editor, docs/plans/proposal-plan-workbench.md#implementation-pw9
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type { Bounds2 } from '../../../core/geometry/2d/model'
import type { Vec2 } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'
import {
  fitView,
  gridLines,
  keepsGridAxes,
  panBy,
  placedGridLines,
  zoomAt,
  type FlatView,
  type ShapePlacement,
} from './flat-view'
import { classifyWheel, IS_MAC_WHEEL, wheelAction, type WheelHistory } from './wheel'
import { useCanvasZoom } from './canvas-zoom'

export interface Size {
  readonly width: number
  readonly height: number
}

export const DEFAULT_FLAT_SIZE: Size = { width: 800, height: 600 }

/** A zoom button press or Cmd/Ctrl + plus / minus scales the flat view by this (DF335). */
export const FLAT_ZOOM_STEP = 1.25

/** The element's size in px, followed with a ResizeObserver (the default until it lays out). */
export function useElementSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState(DEFAULT_FLAT_SIZE)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0)
        setSize((s) =>
          s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height },
        )
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

export interface FlatViewport {
  /** The current view: the user's, else the fitted one. */
  readonly view: FlatView
  /** Fits the bounds again and forgets the user's pan and zoom. */
  fit(): void
  /** One zoom step in (1) or out (−1) about the drawing area's centre (DF335). */
  zoomStep(direction: 1 | -1): void
  /** Sets a view the user made (pan, zoom): kept on resize until the next fit. */
  setUserView(next: FlatView): void
  /** A drag pan starting at local point `at` (px). */
  startPan(at: Vec2): void
  /** Moves an active drag pan to `at`; false when no pan is active. */
  movePan(at: Vec2): boolean
  endPan(): void
}

/**
 * The view of a flat canvas in `rootRef` of `size`: fitted to `bounds` in the width left of
 * `insetRight` (at least a third of it) whenever `refitKey` changes or the size does, until the
 * user pans or zooms; `fitWhen` false holds the first fit (nothing to fit yet). The wheel zooms to
 * the cursor or pans (a trackpad), and never scrolls the page.
 */
export function useFlatViewport(opts: {
  rootRef: RefObject<HTMLElement | null>
  size: Size
  bounds: Bounds2 | undefined
  insetRight?: number
  /** Changes force a refit even after the user panned (a new drawing). */
  refitKey?: string
  fitWhen?: boolean
  margin?: number
  /**
   * DF320: until the user pans or zooms, fit again when the bounds grow out of the view (a path
   * drawn segment by segment); false while a handle is dragged, so the view holds still. DF465:
   * bounds within those the drag reached never refit after it (no jump on mouse-up); F does.
   */
  fitOnOverflow?: boolean
}): FlatViewport {
  const { rootRef, size, bounds } = opts
  const inset = opts.insetRight ?? 0
  const fitWhen = opts.fitWhen ?? true
  const [view, setView] = useState<FlatView | null>(null)
  const touched = useRef(false)
  const pan = useRef<Vec2 | null>(null)
  const wheelHistory = useRef<WheelHistory | null>(null)
  const fitted = useCallback(
    (w: number, h: number): FlatView => fitView(bounds, Math.max(w - inset, w / 3), h, opts.margin),
    [bounds, inset, opts.margin],
  )
  // DF465: the bounds a drag reached while the view held still; a release inside them never
  // refits (the drawing jumped under the pointer on mouse-up)
  const held = useRef<Bounds2 | null>(null)
  const fit = useCallback(() => {
    touched.current = false
    held.current = null
    setView(fitted(size.width, size.height))
  }, [fitted, size.width, size.height])
  // a new drawing is fitted before it is first drawn, not after a frame at the last one's zoom
  // (DF1501: every path of a large operation was made at both)
  const [fittedKey, setFittedKey] = useState(opts.refitKey)
  if (fittedKey !== opts.refitKey && fitWhen) {
    setFittedKey(opts.refitKey)
    setView(fitted(size.width, size.height))
  }
  // it fits again whatever the user did with the last one
  const lastKey = useRef(opts.refitKey)
  useEffect(() => {
    if (lastKey.current !== opts.refitKey) {
      lastKey.current = opts.refitKey
      touched.current = false
    }
    if (!touched.current && fitWhen) fit()
    // refit on size changes, a new drawing and when the first outline arrives, not on every edit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height, fitWhen, inset, opts.refitKey])
  const current = view ?? fitted(size.width, size.height)
  // DF320: bounds that left the (untouched) view fit again
  const overflowFit = opts.fitOnOverflow ?? false
  useEffect(() => {
    if (!overflowFit && bounds !== undefined) held.current = unionBounds(held.current, bounds)
  }, [bounds, overflowFit])
  useEffect(() => {
    if (!overflowFit || touched.current || !fitWhen || view === null || bounds === undefined) return
    if (held.current !== null && boundsWithin(bounds, held.current, 2 / view.scale)) return
    // the view is fitted to the new bounds once, like the size effect above (a guarded refit,
    // not a render cascade: the next run finds the bounds in view)
    if (!boundsInView(bounds, view, Math.max(size.width - inset, size.width / 3), size.height))
      // eslint-disable-next-line react-hooks/set-state-in-effect
      fit()
    // the bounds and the flag only: the view's own changes never refit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds, overflowFit])

  // wheel (wheel.ts, DF335): a mouse wheel or a pinch zooms to the cursor, a trackpad scroll pans,
  // Shift + mouse wheel pans sideways; not passive, so it can prevent scrolling
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const source = classifyWheel(e, wheelHistory.current, e.timeStamp, IS_MAC_WHEEL)
      wheelHistory.current = { source, time: e.timeStamp }
      const action = wheelAction(e, source, IS_MAC_WHEEL)
      touched.current = true
      const r = el.getBoundingClientRect()
      setView((prev) => {
        const cur =
          prev ??
          fitView(bounds, r.width || DEFAULT_FLAT_SIZE.width, r.height || DEFAULT_FLAT_SIZE.height)
        if (action.kind === 'pan') return panBy(cur, -action.dx, -action.dy)
        return zoomAt(cur, Math.exp(action.log), [e.clientX - r.left, e.clientY - r.top])
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [rootRef, bounds])

  // the zoom buttons and Cmd/Ctrl + plus, minus, 0 (DF335): a step about the drawing area's centre
  const zoomStep = useCallback(
    (direction: 1 | -1) => {
      touched.current = true
      const w = size.width
      setView((prev) =>
        zoomAt(prev ?? fitted(w, size.height), FLAT_ZOOM_STEP ** direction, [
          Math.max(w - inset, w / 3) / 2,
          size.height / 2,
        ]),
      )
    },
    [size.width, size.height, fitted, inset],
  )
  useCanvasZoom(rootRef, { zoom: zoomStep, fit })

  const setUserView = (next: FlatView) => {
    touched.current = true
    setView(next)
  }
  return {
    view: current,
    fit,
    zoomStep,
    setUserView,
    startPan: (at) => {
      pan.current = at
    },
    movePan: (at) => {
      const p = pan.current
      if (p === null) return false
      setUserView(panBy(current, at[0] - p[0], at[1] - p[1]))
      pan.current = at
      return true
    },
    endPan: () => {
      pan.current = null
    },
  }
}

/** The grid of a flat canvas: minor and major lines (1-2-5 steps) over `size`. */
export function FlatGrid({
  view,
  size,
  units,
  className,
  origin,
  placement,
}: {
  view: FlatView
  size: Size
  units: UnitSystem
  className?: string | undefined
  /** The point (view frame) a line pair runs through (DF503: a shape's origin on its face). */
  origin?: readonly [number, number] | undefined
  /**
   * DF529: a shape's placement on its face: one that turns (not a quarter turn) or scales the
   * shape draws the shape frame's grid, turned with it (`placedGridLines`), the grid snaps use.
   */
  placement?: ShapePlacement | null | undefined
}): React.JSX.Element {
  const ox = origin?.[0] ?? 0
  const oy = origin?.[1] ?? 0
  const turned = placement != null && !keepsGridAxes(placement) ? placement : null
  // the placement by value (a parent may build it each render)
  const key = turned === null ? '' : JSON.stringify(turned)
  const lines = useMemo(
    () =>
      key === ''
        ? gridLines(view, size, units, [ox, oy])
        : placedGridLines(view, size, units, JSON.parse(key) as ShapePlacement),
    [view, size, units, ox, oy, key],
  )
  return (
    <g className={className}>
      {lines.map((l, i) => (
        <path key={i} d={l.d} data-major={l.major ? '' : undefined} />
      ))}
    </g>
  )
}

/** The bounds around `a` (if any) and `b`. */
export function unionBounds(a: Bounds2 | null, b: Bounds2): Bounds2 {
  if (a === null) return b
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1])],
  }
}

/** Whether `b` lies within `outer` grown by `tol` on every side. */
export function boundsWithin(b: Bounds2, outer: Bounds2, tol: number): boolean {
  return (
    b.min[0] >= outer.min[0] - tol &&
    b.min[1] >= outer.min[1] - tol &&
    b.max[0] <= outer.max[0] + tol &&
    b.max[1] <= outer.max[1] + tol
  )
}

/** Whether `b` lies within the `w` × `h` px drawn by `v` (screen y down). */
export function boundsInView(b: Bounds2, v: FlatView, w: number, h: number): boolean {
  const x0 = v.ox + b.min[0] * v.scale
  const x1 = v.ox + b.max[0] * v.scale
  const y0 = v.oy - b.max[1] * v.scale
  const y1 = v.oy - b.min[1] * v.scale
  return x0 >= 0 && y0 >= 0 && x1 <= w && y1 <= h
}
