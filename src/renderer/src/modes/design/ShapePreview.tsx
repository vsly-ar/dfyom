// Shape previews (hardening DF450, DF452): one small SVG drawing of a named shape wherever a shape is
// chosen or listed (the Shapes dialog and the Shape Editor window's list, the operation shape
// picker, a Line's path, a pattern's cell and boundary, an engraving's shape, the offset source, a
// split's shape line, the Reference tools' "Inset from"). The geometry is the core's resolution
// (`resolveShape` through the renderer's 2D port, offset items with their sources); the drawing is
// renderer-side: region fill and outline, open paths as bare strokes, fitted into the box with
// padding, coloured by tokens (both themes). A shape that does not resolve, draws nothing yet or
// whose record does not load shows a neutral placeholder. Resolutions are cached per shapes array (one replica revision) and
// shape id, so every list of a revision resolves each shape once.
// Doc: docs/conventions/ui.md#shape-previews-df450
import { memo } from 'react'
import { resolveShape } from '../../../../core/design/shape'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { chainBounds, type Element } from '../../../../core/geometry/2d/model'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { useRegion2d } from '../../shell/ShellContext'
import { chainPath, fitView } from '../../viewport/flat-view'
import { definitionNumbers } from './shape-model'
import styles from './ShapePreview.module.css'

/** A resolved loop in the shape's frame (mm): a region's outer loop or hole, or an open path. */
export interface PreviewLoop {
  readonly elements: readonly Element[]
  readonly closed: boolean
}

/** A named shape's loops resolved by the renderer's port (shape frame, mm); none if it fails. */
export function shapeLoops(
  port: Region2dPort | undefined,
  shape: ShapeDTO,
  /** The part's shapes: the sources of offset items (design-llm-first.md § Offset item). */
  all?: readonly ShapeDTO[],
): PreviewLoop[] {
  if (port === undefined) return []
  const def = definitionNumbers(shape.items, all, shape.id)
  if (def === undefined) return []
  const r = resolveShape(port, def)
  if (r.isErr()) return []
  const s = r.unwrap()
  return s.kind === 'path'
    ? [{ elements: s.path.elements, closed: false }]
    : s.kind === 'paths'
      ? s.paths.map((p) => ({ elements: p.elements, closed: false }))
      : s.region.pieces.flatMap((piece) => [
          { elements: piece.outer.elements, closed: true },
          ...piece.holes.map((h) => ({ elements: h.elements, closed: true })),
        ])
}

// one resolution per shape and revision: a revision's replica gives a new shapes array
const cache = new WeakMap<Region2dPort, WeakMap<readonly ShapeDTO[], Map<string, PreviewLoop[]>>>()

/** `shapeLoops` of shape `id` among `shapes`, cached per port, shapes array and id. */
export function previewLoops(
  port: Region2dPort | undefined,
  shapes: readonly ShapeDTO[],
  id: string,
): PreviewLoop[] {
  if (port === undefined) return []
  let byShapes = cache.get(port)
  if (byShapes === undefined) cache.set(port, (byShapes = new WeakMap()))
  let byId = byShapes.get(shapes)
  if (byId === undefined) byShapes.set(shapes, (byId = new Map()))
  const hit = byId.get(id)
  if (hit !== undefined) return hit
  const shape = shapes.find((s) => s.id === id)
  let loops: PreviewLoop[] = []
  try {
    if (shape !== undefined) loops = shapeLoops(port, shape, shapes)
  } catch {
    // a record that does not load (a stale or hand-edited document): the placeholder
  }
  byId.set(id, loops)
  return loops
}

const line = (a: readonly [number, number], b: readonly [number, number]): Element => ({
  kind: 'line',
  a,
  b,
})

/** The inline kinds' drawings (the picker's Rectangle and Circle): the defaults' proportions. */
export const INLINE_LOOPS: Readonly<Record<'rectangle' | 'circle', readonly PreviewLoop[]>> = {
  rectangle: [
    {
      closed: true,
      elements: [
        line([-20, -10], [20, -10]),
        line([20, -10], [20, 10]),
        line([20, 10], [-20, 10]),
        line([-20, 10], [-20, -10]),
      ],
    },
  ],
  circle: [
    {
      closed: true,
      elements: [{ kind: 'arc', a: [10, 0], b: [10, 0], centre: [0, 0], ccw: true }],
    },
  ],
}

/** Box sizes in px: `inline` for menus and selects (an icon's line height), `row` for lists. */
export const PREVIEW_SIZES = {
  inline: { w: 28, h: 18, pad: 0.06 },
  row: { w: 40, h: 28, pad: 0.12 },
} as const

export type PreviewSize = keyof typeof PREVIEW_SIZES

interface Drawn {
  readonly fill: string
  readonly edges: readonly { d: string; closed: boolean }[]
}

// the path data per loops array and size (the loops are cached, so this is too)
const drawnCache = new WeakMap<readonly PreviewLoop[], Map<PreviewSize, Drawn>>()

function drawn(loops: readonly PreviewLoop[], size: PreviewSize): Drawn {
  let bySize = drawnCache.get(loops)
  if (bySize === undefined) drawnCache.set(loops, (bySize = new Map()))
  const hit = bySize.get(size)
  if (hit !== undefined) return hit
  const { w, h, pad } = PREVIEW_SIZES[size]
  const v = fitView(chainBounds(loops.flatMap((l) => l.elements)), w, h, pad)
  const out: Drawn = {
    fill: loops
      .filter((l) => l.closed)
      .map((l) => chainPath(v, l.elements, true))
      .join(''),
    edges: loops.map((l) => ({ d: chainPath(v, l.elements, l.closed), closed: l.closed })),
  }
  bySize.set(size, out)
  return out
}

/**
 * Loops drawn at preview size: the regions tinted (holes left clear, even-odd), every loop as a
 * line, open paths with round ends. No loops: the placeholder (a dashed frame).
 */
export const LoopsPreview = memo(function LoopsPreview({
  loops,
  size = 'inline',
  className,
}: {
  loops: readonly PreviewLoop[]
  size?: PreviewSize
  className?: string | undefined
}): React.JSX.Element {
  const { w, h } = PREVIEW_SIZES[size]
  const empty = loops.every((l) => l.elements.length === 0)
  const d = empty ? undefined : drawn(loops, size)
  return (
    <svg
      className={[styles['preview'], className].filter(Boolean).join(' ')}
      data-shape-preview=""
      data-preview={empty ? 'none' : loops.some((l) => !l.closed) ? 'path' : 'region'}
      data-size={size}
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
      focusable="false"
    >
      {d === undefined ? (
        <rect
          className={styles['placeholder']}
          x={w * 0.22}
          y={h * 0.18}
          width={w * 0.56}
          height={h * 0.64}
          rx={2}
        />
      ) : (
        <>
          {d.fill ? <path className={styles['fill']} d={d.fill} fillRule="evenodd" /> : null}
          {d.edges.map((e, i) => (
            <path key={i} className={styles[e.closed ? 'edge' : 'open']} d={e.d} />
          ))}
        </>
      )}
    </svg>
  )
})

/**
 * A named shape's preview: shape `shapeId` among the part's `shapes` (the sources of its offset
 * items), resolved once per revision. An unknown id, a shape that does not resolve or one that
 * draws nothing yet shows the placeholder.
 */
export function ShapePreview({
  shapeId,
  shapes,
  size = 'inline',
  className,
}: {
  shapeId: string
  shapes: readonly ShapeDTO[]
  size?: PreviewSize
  className?: string | undefined
}): React.JSX.Element {
  const port = useRegion2d()
  return (
    <LoopsPreview loops={previewLoops(port, shapes, shapeId)} size={size} className={className} />
  )
}
