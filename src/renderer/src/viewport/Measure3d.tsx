// The 3D viewport's measure tool (task U3): while on, a click on the part, the stock or a shown
// reference picks a point (snapped as `snap-pick.ts` says, shared with the coordinate tool,
// hardening DF616); two points show a
// dimension line (always on top) and the distance chip with ΔX, ΔY, ΔZ on a second line. A drag
// still orbits. Nothing is stored. After the first point, holding Shift locks the line to the
// nearest part-frame axis with a dashed guide in that axis colour (DF20); a click that hits nothing
// reports `null`, so the Viewport can clear two set points (DF21). Hardening DF552 (UX audit 3
// M8): circle centres and edge midpoints are targets too (a hole pitch reads centre to centre).
// Hardening DF619: in a posed Plan scene (DF560) the stock's targets are posed with it; the
// distance and its parts are the scene's, the posed setup's axes; in Design (DF1200) the part's.
// Doc: docs/conventions/ui.md#snap-and-measure
import { Html } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Color, SRGBColorSpace, Vector3 } from 'three'
import { sceneToPart } from '../../../core/geometry/coordinates'
import type { Placement } from '../../../core/geometry/model'
import type { UnitSystem } from '../../../core/project/document'
import { snapMessages } from '../messages/snap'
import type { Palette } from './colours'
import { MeasureChip, measureBetween } from './MeasureTool'
import { axesIn, closestOnAxis, lockAxis, projectOnAxis, type AxisName } from './measure-axis'
import type { Box, Vec3 } from './mesh'
import { createSnapPicker, snapLabel, type PointerState } from './snap-pick'
import type { SnapKind } from './snap'
import { SnapGlyph } from './SnapGlyph'
import styles from './Viewport.module.css'
import { Line } from './Line'

export interface MeasurePoints {
  readonly a: Vec3 | null
  readonly b: Vec3 | null
}

/** A press that moves less than this (px) is a click (ui.md). */
export const CLICK_PX = 4

export const noRaycast = (): void => {}

interface Hover {
  readonly at: Vec3
  readonly kind: SnapKind | null
  /** The axis the line is locked to (Shift after the first point, DF20). */
  readonly axis?: AxisName
}

export function Measure3d({
  points,
  onPick,
  stock,
  snap,
  units,
  palette,
  onHover,
  onAxis,
  pose = null,
  partAxes = false,
}: {
  points: MeasurePoints
  /** A click: the picked point, or null when it hit nothing (DF21: clears two set points). */
  onPick(p: Vec3 | null): void
  stock: Box | null
  snap: boolean
  units: UnitSystem
  palette: Palette
  /** The point under the pointer (for the live distance), or null. */
  onHover?(p: Vec3 | null): void
  /** The axis the line is locked to while Shift is held, or null. */
  onAxis?(axis: AxisName | null): void
  /** The scene's pose (DF560): the stock's snap targets are posed with it (DF619). */
  pose?: Placement | null
  /** DF1200: ΔX ΔY ΔZ and the axis lock along the part's axes, not the posed scene's (Design). */
  partAxes?: boolean
}): React.JSX.Element {
  const gl = useThree((s) => s.gl)
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const [hover, setHover] = useState<Hover | null>(null)
  const down = useRef<{ x: number; y: number } | null>(null)
  const axisPose = partAxes ? pose : null
  const latest = useRef({ onPick, onHover, onAxis, stock, snap, points, pose, axisPose })
  useLayoutEffect(() => {
    latest.current = { onPick, onHover, onAxis, stock, snap, points, pose, axisPose }
  })

  useEffect(() => {
    const el = gl.domElement
    const picker = createSnapPicker(el, getState)
    const pointAt = (e: PointerState): Hover | null => {
      const { stock: box, snap: snapOn, pose: scenePose } = latest.current
      const free = picker.pick(e, { stock: box, snap: snapOn, pose: scenePose })
      const { a, b } = latest.current.points
      if (!e.shiftKey || a === null || b !== null) return free
      // Shift after the first point: lock to the axis nearest the pointer's direction (DF20)
      const { camera, size } = getState()
      const toPx = (p: Vec3): [number, number] => {
        const v = new Vector3(...p).project(camera)
        return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height]
      }
      const { origin, dir, px } = picker.ray(e)
      const probe = Math.max(1e-3, camera.position.distanceTo(new Vector3(...a)) * 0.05)
      const axes = axesIn(latest.current.axisPose)
      const axis = lockAxis(a, px, toPx, probe, axes)
      if (axis === null) return free
      if (free?.kind != null)
        return { at: projectOnAxis(a, axis, free.at, axes), kind: free.kind, axis }
      return { at: closestOnAxis(a, axis, origin, dir, axes), kind: null, axis }
    }
    let last: PointerState | null = null
    const show = (e: PointerState) => {
      last = e
      const h = pointAt(e)
      setHover(h)
      latest.current.onHover?.(h?.at ?? null)
      latest.current.onAxis?.(h?.axis ?? null)
      invalidate()
    }
    const move = (e: PointerEvent) => show(e)
    // pressing or releasing Shift re-evaluates the point under the resting pointer
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Shift' || last === null) return
      show({ ...last, shiftKey: e.type === 'keydown' })
    }
    const press = (e: PointerEvent) => {
      if (e.button === 0) down.current = { x: e.clientX, y: e.clientY }
    }
    const release = (e: PointerEvent) => {
      const d = down.current
      down.current = null
      if (d === null || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_PX) return
      latest.current.onPick(pointAt(e)?.at ?? null)
    }
    const leave = () => {
      last = null
      setHover(null)
      latest.current.onHover?.(null)
      latest.current.onAxis?.(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerdown', press)
    el.addEventListener('pointerup', release)
    el.addEventListener('pointerleave', leave)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerdown', press)
      el.removeEventListener('pointerup', release)
      el.removeEventListener('pointerleave', leave)
    }
  }, [gl, getState, invalidate])

  const { a } = points
  const b = points.b ?? (a !== null ? (hover?.at ?? null) : null)
  const result =
    a !== null && b !== null
      ? measureBetween(sceneToPart(a, axisPose), sceneToPart(b, axisPose))
      : null
  const edge = useMemo(() => new Color().setRGB(...palette.edge, SRGBColorSpace), [palette.edge])
  useEffect(() => invalidate(), [points, invalidate])
  // the axis guide (DF20): a dashed line through the first point along the locked axis
  const axis = points.b === null ? hover?.axis : undefined
  const guide = useMemo(() => {
    if (a === null || axis === undefined) return null
    const d = axesIn(axisPose)[axis]
    const span = stock ? Math.hypot(...stock.max.map((v, i) => v - stock.min[i]!)) * 1.5 : 200
    const c = palette[axis === 'x' ? 'axisX' : axis === 'y' ? 'axisY' : 'axisZ']
    return {
      points: [
        [a[0] - d[0] * span, a[1] - d[1] * span, a[2] - d[2] * span],
        [a[0] + d[0] * span, a[1] + d[1] * span, a[2] + d[2] * span],
      ] as [number, number, number][],
      colour: new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace),
    }
  }, [a, axis, stock, palette, axisPose])

  return (
    <group>
      {guide ? (
        <Line
          points={guide.points}
          color={guide.colour}
          lineWidth={1}
          dashed
          dashSize={2}
          gapSize={2}
          depthTest={false}
          renderOrder={7}
          raycast={noRaycast}
        />
      ) : null}
      {a !== null && b !== null ? (
        <Line
          points={[
            [a[0], a[1], a[2]],
            [b[0], b[1], b[2]],
          ]}
          color={edge}
          lineWidth={1.5}
          depthTest={false}
          renderOrder={8}
          raycast={noRaycast}
        />
      ) : null}
      {[a, points.b].map((p, i) =>
        p === null ? null : (
          <Html key={i} position={[p[0], p[1], p[2]]} zIndexRange={[20, 10]}>
            <div className={styles['measureEnd']} />
          </Html>
        ),
      )}
      {result && a && b && result.distance > 0 ? (
        <Html
          position={[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]}
          zIndexRange={[30, 20]}
        >
          <div className={styles['snapAnchor']}>
            <MeasureChip
              at={[0, -10]}
              inline
              distance={result.distance}
              parts={[
                ['x', result.deltas[0]!],
                ['y', result.deltas[1]!],
                ['z', result.deltas[2]!],
              ]}
              units={units}
            />
          </div>
        </Html>
      ) : null}
      {hover?.kind != null ? (
        <Html position={[hover.at[0], hover.at[1], hover.at[2]]} zIndexRange={[20, 10]}>
          <div className={styles['snapAnchor']}>
            <SnapGlyph
              key={`${hover.kind}:${hover.at.join(',')}`}
              kind={hover.kind}
              x={0}
              y={0}
              label={snapLabel(hover.kind, snapMessages)}
            />
          </div>
        </Html>
      ) : null}
    </group>
  )
}
