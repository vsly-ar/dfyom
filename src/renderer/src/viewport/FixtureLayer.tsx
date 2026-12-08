// A tilted setup's fixture (stock model SM-10e; SM-10f: a glyph per type, wedge, angle plate or
// sine vise): what holds the stock under it at its
// plane's angle, in the part frame; a quiet neutral solid with its edges, dashed while the
// fixture height is unknown (the foot is nominal then). Never picked. Props only.
// Doc: docs/architecture/stock-model.md#sm-10e-implemented
import { Line } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import { BufferAttribute, BufferGeometry, Color, DoubleSide, SRGBColorSpace } from 'three'
import type { Palette } from './colours'

/** What the scenes draw of a tilted setup's fixture (`RunScene.fixture`, part frame, mm). */
export interface FixtureView {
  /** Triangles, 9 floats each. */
  readonly triangles: Float32Array
  /** Edge segments, 6 floats each. */
  readonly edges: Float32Array
  /** The fixture height is known (else the foot is nominal: dashed edges). */
  readonly known: boolean
}

const noRaycast = (): void => {}

export function FixtureLayer({
  fixture,
  palette,
}: {
  fixture: FixtureView
  palette: Palette
}): React.JSX.Element {
  const invalidate = useThree((s) => s.invalidate)
  const geometry = useMemo(() => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(fixture.triangles, 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }, [fixture.triangles])
  useEffect(() => {
    invalidate()
    return () => geometry.dispose()
  }, [geometry, invalidate])
  const points = useMemo(() => {
    const e = fixture.edges
    const pts: [number, number, number][] = []
    for (let i = 0; i < e.length; i += 3) pts.push([e[i]!, e[i + 1]!, e[i + 2]!])
    return pts
  }, [fixture.edges])
  const fill = useMemo(() => {
    const c = palette.gridMajor
    return new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
  }, [palette])
  const edge = useMemo(() => {
    const c = palette.edge
    return new Color().setRGB(c[0], c[1], c[2], SRGBColorSpace)
  }, [palette])
  return (
    <group data-fixture>
      <mesh geometry={geometry} raycast={noRaycast}>
        <meshStandardMaterial
          color={fill}
          roughness={0.8}
          metalness={0.1}
          side={DoubleSide}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      <Line
        points={points}
        segments
        color={edge}
        lineWidth={1}
        {...(fixture.known ? {} : { dashed: true, dashSize: 3, gapSize: 2 })}
        raycast={noRaycast}
      />
    </group>
  )
}
