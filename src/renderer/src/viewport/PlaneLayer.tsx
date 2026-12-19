// User planes in Design's view (stock model SM-10e): each plane's section of the stock as the CAD
// datum-plane look (a light `--vp-selected` fill and a thin outline, seen through the part: no
// depth test, as the section lies inside the stock), its hinge edge drawn heavier, and, on the
// selected plane, the angle's dimension (the base face's line, the arc to the plane, the angle
// chip in the measure tool's style). A click on a plane selects it (or picks it as On); the
// navigator's Planes rows select it too. DF890: a plane sloped floors use is drawn through a slope
// (`plane-sheets.ts`), its start line that floor's shallowest line, and the selected or hovered
// plane carries a fall arrow down it. SM-10f: the plane's border (its outline and hinge edge,
// a few pixels wide) is picked through the part, as it is drawn over it: a hit on it comes before
// any face (the CAD datum-plane habit), and hovering it lights the plane; the fill is picked
// where nothing lies in front of it. Fades in with the construction surfaces' fade (at once under
// reduced motion).
// Doc: docs/architecture/stock-model.md#sm-10e-implemented, #sm-10f-implemented,
// docs/plans/proposal-plane-placement.md#draw-it-through-its-slope
import { Html } from '@react-three/drei'
import { useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  SRGBColorSpace,
  type Group,
  type Intersection,
  type Material,
  type Object3D,
  type Raycaster,
} from 'three'
import type { Palette } from './colours'
import { MIX } from './colours'
import { useFadeIn } from './DeviationLayer'
import type { SurfaceTarget, Vec3 } from './mesh'
import chip from './SnapGlyph.module.css'
import styles from './Viewport.module.css'
import { Line } from './Line'

/** One plane as the viewport draws it (part frame, mm): `plane-view.ts` builds it. */
export interface PlaneView {
  readonly id: string
  /** DF890: unique per drawn sheet (a plane drawn through several slopes). */
  readonly key: string
  /** DF890: drawn from its hinge or through a sloped floor (`data-plane-sheets`). */
  readonly through: 'hinge' | 'slope'
  readonly outline: readonly Vec3[]
  readonly fill: Float32Array
  /** The start line: the hinge edge, or the slope's shallowest line. */
  readonly hinge: readonly [Vec3, Vec3]
  readonly arc: readonly Vec3[]
  readonly leg: readonly [Vec3, Vec3]
  /** DF890: the fall arrow (shaft, head), on the selected or hovered plane. */
  readonly fall: { readonly shaft: readonly [Vec3, Vec3]; readonly head: readonly Vec3[] }
  readonly labelAt: Vec3
  readonly label: string
  readonly normal: Vec3
  readonly selected: boolean
}

const noRaycast = (): void => {}

/** The border's pick width (px): wide enough to hit, the drawn line stays thin. */
export const PLANE_BORDER_PICK_PX = 10

/**
 * SM-10f: the border is drawn over the part, so a hit on it comes first (distance 0): it wins over
 * the faces in front of the plane's section.
 */
function raycastFirst(this: Object3D, raycaster: Raycaster, hits: Intersection[]): void {
  const from = hits.length
  ;(Object.getPrototypeOf(this) as Object3D).raycast.call(this, raycaster, hits)
  for (let k = from; k < hits.length; k++) hits[k]!.distance = 0
}

const xyz = (p: Vec3): [number, number, number] => [p[0], p[1], p[2]]

export function PlaneLayer({
  planes,
  palette,
  reducedMotion,
  hovered,
  onHover,
  onClick,
}: {
  planes: readonly PlaneView[]
  palette: Palette
  reducedMotion: boolean
  /** The hovered surface (a plane's id lights that plane). */
  hovered: string | null
  onHover: (target: SurfaceTarget | undefined) => void
  /** A click on a plane: the plane's id as the surface and the item (select it, or pick it as On). */
  onClick: (target: SurfaceTarget, event: ThreeEvent<MouseEvent>) => void
}): React.JSX.Element {
  const group = useRef<Group>(null)
  // DF890: a sheet moved to another slope fades in again there
  const key = planes.map((p) => p.key).join('\n')
  useFadeIn(key, reducedMotion, (t) => {
    group.current?.traverse((o) => {
      const m = (o as { material?: Material }).material
      if (m === undefined) return
      const full = (m.userData['full'] as number | undefined) ?? m.opacity
      m.userData['full'] = full
      m.opacity = full * t
    })
  })
  return (
    <group ref={group} userData={{ planes: true }}>
      {planes.map((p) => (
        <Plane
          key={p.key}
          plane={p}
          palette={palette}
          hot={p.id === hovered}
          onHover={onHover}
          onClick={onClick}
        />
      ))}
    </group>
  )
}

function Plane({
  plane,
  palette,
  hot,
  onHover,
  onClick,
}: {
  plane: PlaneView
  palette: Palette
  hot: boolean
  onHover: (target: SurfaceTarget | undefined) => void
  onClick: (target: SurfaceTarget, event: ThreeEvent<MouseEvent>) => void
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const geometry = useMemo(() => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(plane.fill, 3))
    g.computeBoundingSphere()
    return g
  }, [plane.fill])
  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => invalidate(), [plane, hot, invalidate])
  const target: SurfaceTarget = { surface: plane.id, operation: plane.id }
  const pick = {
    onPointerMove: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      onHover(target)
    },
    onPointerOut: () => onHover(undefined),
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation()
      onClick(target, e)
    },
  }
  const border = [...plane.outline, plane.outline[0]!].map(xyz)
  const accent = useMemo(
    () => new Color().setRGB(...palette.selected, SRGBColorSpace),
    [palette.selected],
  )
  const edge = useMemo(() => new Color().setRGB(...palette.edge, SRGBColorSpace), [palette.edge])
  // lifted a hair off the plane towards the outside, so a faced bevel never z-fights it
  const lift = xyz(plane.normal.map((x) => x * 0.02) as unknown as Vec3)
  return (
    <group position={lift} userData={{ planeId: plane.id }}>
      <mesh geometry={geometry} renderOrder={3} {...pick}>
        <meshBasicMaterial
          color={accent}
          transparent
          // U9: the selection's light tint (MIX.selected), as a selected face's: at the pick
          // hover's 0.4 the sheet drawn through a slope was a large amber fill (decision 18)
          opacity={plane.selected || hot ? MIX.selected : MIX.pickEligible}
          depthWrite={false}
          depthTest={false}
          side={DoubleSide}
          key={plane.selected || hot ? 'on' : 'off'}
        />
      </mesh>
      {/* the border's pick band: not drawn (no colour, no depth), hit before any face; the
          handlers on a group (the Line's props reach its material too) */}
      <group {...pick} userData={{ planeBorder: plane.id }}>
        <Line
          points={border}
          lineWidth={PLANE_BORDER_PICK_PX}
          transparent
          opacity={0}
          colorWrite={false}
          depthTest={false}
          depthWrite={false}
          raycast={raycastFirst}
        />
      </group>
      <Line
        points={border}
        color={accent}
        lineWidth={plane.selected || hot ? 1.5 : 1}
        transparent
        opacity={1}
        depthTest={false}
        renderOrder={4}
        raycast={noRaycast}
      />
      {/* the hinge edge: what the plane turns about */}
      <Line
        points={plane.hinge.map(xyz)}
        color={accent}
        lineWidth={plane.selected ? 3.5 : 2.5}
        transparent
        opacity={1}
        depthTest={false}
        renderOrder={5}
        raycast={noRaycast}
      />
      {/* DF890: the fall arrow, down the plane toward the edge it falls toward */}
      {plane.selected || hot ? (
        <group userData={{ planeFall: plane.id }}>
          <Line
            points={plane.fall.shaft.map(xyz)}
            color={accent}
            lineWidth={2}
            depthTest={false}
            renderOrder={6}
            raycast={noRaycast}
          />
          <Line
            points={plane.fall.head.map(xyz)}
            color={accent}
            lineWidth={2}
            depthTest={false}
            renderOrder={6}
            raycast={noRaycast}
          />
        </group>
      ) : null}
      {plane.selected ? (
        <group userData={{ planeAngle: true }}>
          <Line
            points={plane.leg.map(xyz)}
            color={edge}
            lineWidth={1}
            dashed
            dashSize={1}
            gapSize={0.6}
            depthTest={false}
            renderOrder={7}
            raycast={noRaycast}
          />
          <Line
            points={plane.arc.map(xyz)}
            color={edge}
            lineWidth={1.5}
            depthTest={false}
            renderOrder={7}
            raycast={noRaycast}
          />
          <Html position={xyz(plane.labelAt)} zIndexRange={[30, 20]}>
            <div className={styles['snapAnchor']}>
              <span
                className={chip['dimensionChip']}
                style={{ transform: 'translate(-50%, -50%)' }}
                data-testid="plane-angle-chip"
                aria-hidden="true"
              >
                {plane.label}
              </span>
            </div>
          </Html>
        </group>
      ) : null}
    </group>
  )
}
