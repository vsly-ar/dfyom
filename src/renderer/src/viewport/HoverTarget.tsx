// Hover preview (hardening DF218), drawn by the run layer in the setup's WCS while a filled quick
// position slot or a DRO "→0" is hovered or focused: the target as a small ring with a dot, three
// thin dashed axial guides through it in the view's axis colours, and an arrow (line and cone) from
// the tool tip to it in `--vp-hover`, the view's calm hover colour (not the Go to path's accent:
// nothing is planned yet). No depth test, so a target inside the stock stays visible. Fades in over
// `--motion-fast`; none under reduced motion. Props only; geometry in hover-target.ts.
// Doc: docs/modes/run-goto.md#hover-preview-df218
import { Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import {
  Color,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Group,
  type Material,
  type Mesh,
} from 'three'
import type { Palette, Rgb } from './colours'
import { ARROW_HEAD, hoverGuides } from './hover-target'

type P3 = readonly [number, number, number]

/** What the run layer draws for a hovered target (`RunScene.hoverTarget`), in work coordinates. */
export interface HoverTargetOverlay {
  readonly target: P3
}

/** `--motion-fast` (tokens.css), the fade-in. */
const FADE_MS = 120
/** The guides' opacity at the end of the fade: quieter than the arrow. */
const GUIDE_OPACITY = 0.55

const noRaycast = (): void => {}
const colour = ([r, g, b]: Rgb) => new Color().setRGB(r, g, b, SRGBColorSpace)
const UP = new Vector3(0, 1, 0)

export function HoverTarget({
  hover,
  tool,
  bounds,
  palette,
  reducedMotion = false,
}: {
  hover: HoverTargetOverlay
  /** The tool tip (work mm); null: no arrow. */
  tool: P3 | null
  /** The travel box (work mm), the guides' reach; absent: 60 mm each way. */
  bounds?: { readonly min: P3; readonly max: P3 } | undefined
  palette: Palette
  reducedMotion?: boolean
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const group = useRef<Group>(null)
  const born = useRef<number | null>(null)
  const guides = useMemo(() => hoverGuides(hover.target, tool, bounds), [hover, tool, bounds])
  const colours = useMemo(
    () => ({
      axes: [colour(palette.axisX), colour(palette.axisY), colour(palette.axisZ)],
      hover: colour(palette.hover),
    }),
    [palette],
  )
  const head = useMemo(() => {
    const a = guides.arrow
    if (a === undefined) return undefined
    const q = new Quaternion().setFromUnitVectors(UP, new Vector3(a.dir[0], a.dir[1], a.dir[2]))
    const mid: [number, number, number] = [
      a.base[0] + (a.dir[0] * a.headLength) / 2,
      a.base[1] + (a.dir[1] * a.headLength) / 2,
      a.base[2] + (a.dir[2] * a.headLength) / 2,
    ]
    return { q, mid, length: a.headLength }
  }, [guides])
  useEffect(() => invalidate(), [guides, invalidate])
  useFrame(() => {
    const g = group.current
    if (g === null) return
    const now = performance.now()
    born.current ??= now
    const t = reducedMotion ? 1 : Math.min(1, (now - born.current) / FADE_MS)
    g.traverse((o) => {
      const m = (o as Mesh).material as Material | Material[] | undefined
      const guide = o.userData['guide'] === true
      for (const mat of m === undefined ? [] : Array.isArray(m) ? m : [m]) {
        mat.transparent = true
        mat.opacity = t * (guide ? GUIDE_OPACITY : 1)
      }
    })
    if (t < 1) invalidate()
  })
  const [x, y, z] = hover.target
  return (
    <group ref={group} raycast={noRaycast}>
      {guides.axes.map((seg, i) => (
        <Line
          key={i}
          points={[[...seg[0]], [...seg[1]]]}
          color={colours.axes[i]!}
          lineWidth={1}
          dashed
          dashSize={2}
          gapSize={2}
          depthTest={false}
          renderOrder={6}
          raycast={noRaycast}
          userData={{ guide: true }}
        />
      ))}
      {guides.arrow === undefined || head === undefined ? null : (
        <>
          <Line
            points={[[...guides.arrow.from], [...guides.arrow.base]]}
            color={colours.hover}
            lineWidth={2}
            depthTest={false}
            renderOrder={7}
            raycast={noRaycast}
          />
          <mesh position={head.mid} quaternion={head.q} raycast={noRaycast} renderOrder={7}>
            <coneGeometry args={[ARROW_HEAD.radius, head.length, 16]} />
            <meshBasicMaterial color={colours.hover} depthTest={false} />
          </mesh>
        </>
      )}
      <group position={[x, y, z]}>
        <mesh raycast={noRaycast} renderOrder={7}>
          <ringGeometry args={[2.6, 3.3, 32]} />
          <meshBasicMaterial color={colours.hover} depthTest={false} />
        </mesh>
        <mesh raycast={noRaycast} renderOrder={7}>
          <circleGeometry args={[0.9, 16]} />
          <meshBasicMaterial color={colours.hover} depthTest={false} />
        </mesh>
      </group>
    </group>
  )
}
