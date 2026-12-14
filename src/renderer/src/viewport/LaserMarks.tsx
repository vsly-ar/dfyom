// What the laser burns (DF234 LZ4, LZ6): the strokes of its marks, lines and fills on the stock's surface, in `--laser`, over the
// part. Plan draws a mark's with the aid's handle, Run as part of the program: the program's own lines
// follow the spindle axis, beside the marks by the laser's offset. Never picked. Props only.
// Doc: docs/modes/laser-passes.md#in-the-views, docs/modes/alignment.md#laser-witness-marks
import { Line } from '@react-three/drei'
import { useMemo } from 'react'
import { Color, SRGBColorSpace } from 'three'
import type { Palette } from './colours'

type P = readonly [number, number]
/** Start and end of one stroke, mm. */
export type LaserStroke = readonly [P, P]

/** The strokes of one drawing, WCS mm, at the height of the surface they lie on. */
export interface LaserStrokes {
  readonly strokes: readonly LaserStroke[]
  readonly z: number
  /** Line width, px (default 2.5). */
  readonly width?: number | undefined
}

const LIFT = 0.04
const noRaycast = (): void => {}

export function LaserMarks({
  marks,
  palette,
}: {
  marks: LaserStrokes
  palette: Palette
}): React.JSX.Element | null {
  const colour = useMemo(() => {
    const [r, g, b] = palette.laser
    return new Color().setRGB(r, g, b, SRGBColorSpace)
  }, [palette])
  const points = useMemo(
    () =>
      marks.strokes.flatMap(([a, b]): [number, number, number][] => [
        [a[0], a[1], marks.z + LIFT],
        [b[0], b[1], marks.z + LIFT],
      ]),
    [marks],
  )
  if (points.length === 0) return null
  return (
    <Line
      points={points}
      segments
      color={colour}
      lineWidth={marks.width ?? 2.5}
      depthTest={false}
      renderOrder={7}
      raycast={noRaycast}
    />
  )
}
