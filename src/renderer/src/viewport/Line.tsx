// The viewport's fat line (hardening DF908): drei's `Line` (same props, same three-stdlib
// objects), without its shader recompiles. drei's `Line` rebuilds its geometry whenever `points`
// is a new array, and its cleanup for the old geometry disposes the material too; three then
// drops the material's shader program when no other material uses it, and the next frame
// compiles and links it again. Most callers pass a new array on every render (`l.map(...)`), so
// in Run every paced render of the scene recompiled a line shader: on a software renderer
// (SwiftShader, CI) about 0.35 s of the window's main thread each, and the window's tasks (status
// pushes, an operator's Stop or Feed hold click) waited behind it. Here the material lives as
// long as the line, and the geometry is rebuilt only when the points' (or colours') values change.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import type { LineProps } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { forwardRef, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Color, Vector2, Vector3, Vector4 } from 'three'
import {
  Line2,
  LineGeometry,
  LineMaterial,
  LineSegments2,
  LineSegmentsGeometry,
} from 'three-stdlib'

export type { LineProps }

/** The points as drei passes them to the geometry: x, y, z per point, flat. */
export function linePositions(points: LineProps['points']): number[] {
  return points.flatMap((p): number | number[] =>
    p instanceof Vector3 || p instanceof Vector4
      ? [p.x, p.y, p.z]
      : p instanceof Vector2
        ? [p.x, p.y, 0]
        : Array.isArray(p) && p.length === 3
          ? [p[0] as number, p[1] as number, p[2] as number]
          : Array.isArray(p) && p.length === 2
            ? [p[0] as number, p[1] as number, 0]
            : (p as number),
  )
}

/** The vertex colours, flat (3 or 4 numbers each, as given). */
function lineColours(colours: NonNullable<LineProps['vertexColors']>): number[] {
  return colours.flatMap((c) => (c instanceof Color ? c.toArray() : [...c]))
}

function sameNumbers(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/** `next`, or the value kept from an earlier render when it holds the same numbers. */
function useSameNumbers(next: number[] | undefined): number[] | undefined {
  const [kept, setKept] = useState(next)
  const same = sameNumbers(kept, next)
  // storing what the last render saw (react.dev: "Storing information from previous renders")
  if (!same) setKept(next)
  return same ? kept : next
}

/** Switches the material's dash define (a recompile, only when `dashed` changes). */
function setDashed(material: LineMaterial, dashed: boolean): void {
  if (dashed) material.defines['USE_DASH'] = ''
  // setting it to undefined is not enough (drei)
  else delete material.defines['USE_DASH']
  material.needsUpdate = true
}

export const Line = forwardRef<Line2 | LineSegments2, LineProps>(function Line(
  { points, color = 0xffffff, vertexColors, linewidth, lineWidth, segments, dashed, ...rest },
  ref,
) {
  const size = useThree((s) => s.size)
  const line2 = useMemo(() => (segments ? new LineSegments2() : new Line2()), [segments])
  const lineMaterial = useMemo(() => new LineMaterial(), [])
  const first = vertexColors?.[0]
  const itemSize = Array.isArray(first) && first.length === 4 ? 4 : 3
  const positions = useSameNumbers(linePositions(points))!
  const colours = useSameNumbers(vertexColors ? lineColours(vertexColors) : undefined)
  const lineGeom = useMemo(() => {
    const geom = segments ? new LineSegmentsGeometry() : new LineGeometry()
    geom.setPositions(positions)
    if (colours) geom.setColors(colours, itemSize)
    return geom
  }, [positions, colours, segments, itemSize])
  useLayoutEffect(() => {
    line2.computeLineDistances()
  }, [lineGeom, line2])
  useLayoutEffect(() => setDashed(lineMaterial, dashed === true), [dashed, lineMaterial])
  useEffect(() => () => lineGeom.dispose(), [lineGeom])
  // only when the line goes: disposing it drops its shader program (see above)
  useEffect(() => () => lineMaterial.dispose(), [lineMaterial])
  return (
    <primitive object={line2} ref={ref} {...rest}>
      <primitive object={lineGeom} attach="geometry" />
      <primitive
        object={lineMaterial}
        attach="material"
        // vertex colours need a white base colour (drei #1813)
        color={colours ? 0xffffff : color}
        vertexColors={Boolean(colours)}
        resolution={[size.width, size.height]}
        linewidth={linewidth ?? lineWidth ?? 1}
        dashed={dashed}
        transparent={itemSize === 4}
        {...rest}
      />
    </primitive>
  )
})
