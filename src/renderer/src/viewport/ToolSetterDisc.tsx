// Hardening DF172 TS2: the tool setter on the bed, drawn by the run layer in the setup's WCS while
// homed with a setter spot: a translucent disc of the touch plate's size in `--info` (calm, not the
// accent), its rim and, with a reference, a cross at the setter height where the bit touches; the
// label "Tool setter" while hovered. No depth test on the rim, so it stays visible beside the
// stock. Props only. Doc: docs/modes/run-tool-setter-outline.md#ui-sketch
import { Html } from '@react-three/drei'
import { useMemo, useState } from 'react'
import { Color, DoubleSide, SRGBColorSpace } from 'three'
import type { Palette } from './colours'
import styles from './Viewport.module.css'
import { Line } from './Line'

type P3 = readonly [number, number, number]

/** What the run layer draws for the tool setter (`RunScene.toolSetter`), in work coordinates. */
export interface ToolSetterOverlay {
  /** The disc's centre: the setter spot at the setter height (or the bed under the stock). */
  readonly at: P3
  /** The plate's radius (mm). */
  readonly radius: number
  /** A reference is kept: the disc lies at the setter height. */
  readonly reference: boolean
  readonly label: string
}

const noRaycast = (): void => {}

export function ToolSetterDisc({
  setter,
  palette,
}: {
  setter: ToolSetterOverlay
  palette: Palette
}): React.JSX.Element {
  const [hover, setHover] = useState(false)
  const colour = useMemo(() => {
    const [r, g, b] = palette.info
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const r = setter.radius
  const rim = useMemo(
    () =>
      Array.from({ length: 49 }, (_, i): [number, number, number] => {
        const a = (i / 48) * Math.PI * 2
        return [Math.cos(a) * r, Math.sin(a) * r, 0]
      }),
    [r],
  )
  const tick = r * 0.45
  const [x, y, z] = setter.at
  return (
    <group position={[x, y, z]}>
      <mesh
        renderOrder={4}
        onPointerOver={(e) => {
          e.stopPropagation()
          setHover(true)
        }}
        onPointerOut={() => setHover(false)}
      >
        <circleGeometry args={[r, 48]} />
        <meshBasicMaterial
          color={colour}
          transparent
          opacity={hover ? 0.4 : 0.22}
          side={DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <Line
        points={rim}
        color={colour}
        lineWidth={hover ? 2 : 1.25}
        depthTest={false}
        renderOrder={6}
        raycast={noRaycast}
      />
      {setter.reference ? (
        <>
          <Line
            points={[
              [-tick, 0, 0],
              [tick, 0, 0],
            ]}
            color={colour}
            lineWidth={1.5}
            depthTest={false}
            renderOrder={6}
            raycast={noRaycast}
          />
          <Line
            points={[
              [0, -tick, 0],
              [0, tick, 0],
            ]}
            color={colour}
            lineWidth={1.5}
            depthTest={false}
            renderOrder={6}
            raycast={noRaycast}
          />
        </>
      ) : null}
      <Html position={[0, 0, 0]} zIndexRange={[20, 10]} className={styles['zSpotAnchor']}>
        <span data-tool-setter-disc="" aria-hidden="true">
          {hover ? <span className={styles['zSpotChip']}>{setter.label}</span> : null}
        </span>
      </Html>
    </group>
  )
}
