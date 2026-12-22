// The 3D view's coordinate tool (hardening DF616, DF617): while on, the point under the pointer
// (snapped as the measure tool's, `snap-pick.ts`) shows its snap glyph and a live reading beside
// it; a click pins it (a click on nothing selects no pin). Pins are part-frame points drawn where
// the (posed) scene puts them, each with its leader label (`CoordPinView`). A drag still orbits.
// Hardening DF1188: the part's edge under the pointer is drawn with its points, each pickable.
// The Viewport owns the pins and the readings (`read`), so they follow the mode's frame.
// Doc: docs/conventions/ui.md#coordinates-df616df619
import { Html } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Color, SRGBColorSpace } from 'three'
import { partToScene, sceneToPart } from '../../../core/geometry/coordinates'
import type { Placement } from '../../../core/geometry/model'
import { snapMessages } from '../messages/snap'
import type { CoordPin } from './coordinate-pins'
import { CoordPinView, CoordReadout, type CoordReading } from './CoordinateTool'
import type { Palette } from './colours'
import { Line } from './Line'
import { CLICK_PX } from './Measure3d'
import type { Box, Vec3 } from './mesh'
import { createSnapPicker, snapLabel, type SnapHit } from './snap-pick'
import { EdgeMark, SnapGlyph } from './SnapGlyph'
import styles from './Viewport.module.css'

/** Within this of the canvas's right edge the hover reading flips left (it is about 260 px wide). */
const FLIP_PX = 300

const noRaycast = (): void => {}

export function Coord3d({
  pins,
  selected,
  copied,
  onPin,
  onCopy,
  read,
  stock,
  snap,
  pose = null,
  palette,
}: {
  /** Part-frame pins. */
  pins: readonly CoordPin<Vec3>[]
  selected: number | null
  /** The pin whose label was just copied. */
  copied: number | null
  /** A click: the picked point (part frame), or null when it hit nothing. */
  onPin(p: Vec3 | null): void
  onCopy(id: number): void
  /** A part-frame point's reading in the mode's frame. */
  read(part: Vec3): CoordReading
  stock: Box | null
  snap: boolean
  /** The scene's pose (DF560): scene points are read back into the part frame. */
  pose?: Placement | null
  palette: Palette
}): React.JSX.Element {
  const gl = useThree((s) => s.gl)
  const getState = useThree((s) => s.get)
  const invalidate = useThree((s) => s.invalidate)
  const [hover, setHover] = useState<SnapHit | null>(null)
  // the readout sits left of the point in the canvas's right part, so it is never cut off
  const [flip, setFlip] = useState(false)
  const latest = useRef({ onPin, stock, snap, pose })
  useLayoutEffect(() => {
    latest.current = { onPin, stock, snap, pose }
  })

  useEffect(() => {
    const el = gl.domElement
    const picker = createSnapPicker(el, getState)
    const pointAt = (e: PointerEvent): SnapHit | null => {
      const { stock: box, snap: snapOn, pose: scenePose } = latest.current
      return picker.pick(e, { stock: box, snap: snapOn, pose: scenePose, edges: true })
    }
    let down: { x: number; y: number } | null = null
    const move = (e: PointerEvent) => {
      setHover(pointAt(e))
      const box = el.getBoundingClientRect()
      setFlip(box.right - e.clientX < FLIP_PX)
      invalidate()
    }
    const press = (e: PointerEvent) => {
      down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    }
    const release = (e: PointerEvent) => {
      const d = down
      down = null
      if (d === null || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_PX) return
      const h = pointAt(e)
      latest.current.onPin(h === null ? null : sceneToPart(h.at, latest.current.pose))
    }
    const leave = () => setHover(null)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerdown', press)
    el.addEventListener('pointerup', release)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerdown', press)
      el.removeEventListener('pointerup', release)
      el.removeEventListener('pointerleave', leave)
    }
  }, [gl, getState, invalidate])
  useEffect(() => invalidate(), [pins, selected, invalidate])

  const edge = hover?.edge
  const colour = useMemo(
    () => new Color().setRGB(...palette.selected, SRGBColorSpace),
    [palette.selected],
  )

  return (
    <group>
      {edge !== undefined ? (
        <Line
          points={edge.points.map((p): [number, number, number] => [p[0], p[1], p[2]])}
          color={colour}
          lineWidth={2.5}
          depthTest={false}
          renderOrder={8}
          raycast={noRaycast}
        />
      ) : null}
      {edge?.marks.map((m) =>
        hover?.at === m.at ? null : (
          <Html
            key={`${m.kind}:${m.at.join(',')}`}
            position={[m.at[0], m.at[1], m.at[2]]}
            zIndexRange={[14, 10]}
          >
            <div className={styles['snapAnchor']}>
              <EdgeMark kind={m.kind} />
            </div>
          </Html>
        ),
      )}
      {pins.map((p) => {
        const at = partToScene(p.at, pose)
        return (
          <Html key={p.id} position={[at[0], at[1], at[2]]} zIndexRange={[25, 15]}>
            <CoordPinView
              reading={read(p.at)}
              selected={p.id === selected}
              copied={p.id === copied}
              onCopy={() => onCopy(p.id)}
            />
          </Html>
        )
      })}
      {hover !== null ? (
        <Html position={[hover.at[0], hover.at[1], hover.at[2]]} zIndexRange={[30, 20]}>
          <div className={styles['snapAnchor']}>
            {hover.kind !== null ? (
              <SnapGlyph
                key={`${hover.kind}:${hover.at.join(',')}`}
                kind={hover.kind}
                x={0}
                y={0}
                label={snapLabel(hover.kind, snapMessages)}
              />
            ) : (
              <div className={styles['measureEnd']} />
            )}
            <CoordReadout reading={read(sceneToPart(hover.at, pose))} flip={flip} />
          </div>
        </Html>
      ) : null}
    </group>
  )
}
