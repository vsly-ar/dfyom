// The tangent lines of a Curve's shown control points (shape curves DF456): a 1 px `--vp-edge`
// line from each control point to its vertex, under the handles, no pointer events.
// Doc: docs/modes/shape-curves.md#shape-editor, docs/conventions/ui.md#shape-editor
import type { ShapeItem } from '../../../core/design/shape.dto'
import type { Vec2 } from '../../../core/geometry/model'
import { tangentLines } from './bezier-handles'
import type { ShapeHandle } from './shape-handles'
import styles from './BezierTangents.module.css'

export function BezierTangents({
  item,
  handles,
  toScreen,
}: {
  item: Extract<ShapeItem<number>, { kind: 'path' }>
  /** The handles shown: the tangent lines of their control points. */
  handles: readonly ShapeHandle[]
  toScreen(p: readonly [number, number]): Vec2
}): React.JSX.Element | null {
  const shown = new Set(handles.filter((h) => h.kind === 'control').map((h) => h.id))
  if (shown.size === 0) return null
  const d = tangentLines(item, shown)
    .map(([c, v]) => {
      const a = toScreen(c)
      const b = toScreen(v)
      return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
    })
    .join('')
  return <path className={styles['tangent']} d={d} data-testid="shape-tangents" />
}
