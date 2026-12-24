// DF1190: the selected pocket (DF1362: or laser mark) as the 3D view's move and resize handles
// take it: its shape on its face, what it snaps to, which values a formula holds, and the edit a
// drag ends in; or why it has none.
// Doc: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { useMemo } from 'react'
import type { Operation, Shape } from '../../../../core/design/operation'
import type { OperationShapeDTO } from '../../../../core/design/part.dto'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import { designMessages } from '../../messages/design'
import type { OperationDragRefusal, OperationDragView } from '../../viewport/OperationDragLayer'
import {
  snapLinesOf,
  type AnchorSide,
  type DragShape,
  type HeldValues,
  type SnapLine,
} from '../../viewport/op-drag'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import { clonesSourceOf, instanceOfOperation, parseInstanceId, sourceIdsOf } from './clones-view'
import { axisNames, disabledOf, isFormula, itemName, shapeArgs, type DesignPart } from './model'
import { operationFace, shapeLoops } from './outline'
import { bareLength } from './part-frame'
import { placesShape } from './operation-shape'
import { dragSource } from './shape-model'
import { useCommand } from './useDesign'

const m = designMessages.operationDrag
/** A changed value is written to this (mm), as the Shape Editor's exact snaps are. */
const EXACT_MM = 1e-4
const SIDE: Readonly<Record<'min' | 'centre' | 'max', AnchorSide>> = { min: -1, centre: 0, max: 1 }

/** An operation's shape as the handles read it. */
export function dragShapeOf(s: Shape, round = false): DragShape {
  const [length, width] =
    s.kind === 'rectangle'
      ? [s.length.canonical, s.width.canonical]
      : s.kind === 'circle'
        ? [s.diameter.canonical, s.diameter.canonical]
        : [0, 0]
  return {
    kind: s.kind,
    at: [s.center[0].canonical, s.center[1].canonical],
    anchor: s.kind === 'named' ? [0, 0] : [SIDE[s.anchor.u], SIDE[s.anchor.v]],
    length,
    width,
    ...(round ? { round } : {}),
    cornerRadius: s.kind === 'rectangle' ? s.cornerRadius.canonical : 0,
    rotation: s.kind === 'rectangle' ? s.rotation.mapOr(0, (q) => q.canonical) : 0,
  }
}

function heldValues(s: OperationShapeDTO): HeldValues {
  const size = (q: QuantityDTO) => isFormula(q)
  return {
    x: isFormula(s.center[0]),
    y: isFormula(s.center[1]),
    length: s.kind === 'rectangle' ? size(s.length) : s.kind === 'circle' && size(s.diameter),
    width: s.kind === 'rectangle' ? size(s.width) : s.kind === 'circle' && size(s.diameter),
  }
}

/** The shape argument of the edit: only values that changed and no formula holds are written. */
export function draggedShape(
  dto: OperationShapeDTO,
  before: DragShape,
  after: DragShape,
): Record<string, unknown> {
  const value = (q: QuantityDTO, was: number, is: number): string =>
    Math.abs(was - is) < 1e-7 || isFormula(q) ? q.source : dragSource(q, is, EXACT_MM)
  const { cornerRadius, ...args } = shapeArgs(dto)
  return {
    ...args,
    // a Round rectangle's radius follows its size
    ...(dto.kind === 'rectangle' && dto.round !== true ? { cornerRadius } : {}),
    center: [0, 1].map((i) => value(dto.center[i as 0 | 1], before.at[i]!, after.at[i]!)),
    ...(dto.kind === 'rectangle'
      ? {
          length: value(dto.length, before.length, after.length),
          width: value(dto.width, before.width, after.width),
        }
      : dto.kind === 'circle'
        ? { diameter: value(dto.diameter, before.length, after.length) }
        : {}),
  }
}

/** The lines of the face a drag snaps to: the stock's and the part's, and the other shapes'. */
function linesOn(part: DesignPart, op: Operation): SnapLine[] {
  const { loaded, table } = part
  if (loaded === undefined || table === undefined) return []
  const plane = (on: string) => table.get(on).mapOr<string | undefined>(undefined, (e) => e.plane)
  const face = operationFace(op, loaded.stock, table)
  const own = plane(op.on)
  const lines: SnapLine[] = []
  // a plane has no edges of its own
  if (own === undefined)
    for (const [[u, v], size] of [
      [face.stockAt, face.local],
      [[0, 0], face.part],
    ] as const)
      for (const k of [0, 0.5, 1])
        lines.push({ axis: 'u', at: u + k * size.length }, { axis: 'v', at: v + k * size.width })
  for (const o of loaded.part.operations) {
    // a clone instance or a twin moves with its original
    if (o.id === op.id || o.owner.isSome()) continue
    if (o.kind === 'pocket' && o.roughingOf !== undefined) continue
    if (!placesShape(o) && o.kind !== 'drilling') continue
    if (plane(o.on) !== own || operationFace(o, loaded.stock, table).direction !== face.direction)
      continue
    if (o.kind === 'drilling')
      lines.push({ axis: 'u', at: o.center[0].canonical }, { axis: 'v', at: o.center[1].canonical })
    else lines.push(...snapLinesOf(dragShapeOf(o.shape)))
  }
  const seen = new Set<string>()
  return lines.filter((l) => {
    const key = `${l.axis}${l.at.toFixed(6)}`
    return !seen.has(key) && seen.add(key)
  })
}

type Target = Omit<OperationDragView, 'grid' | 'onCommit'> & {
  readonly operationId: string
  readonly kind: string
  readonly dto: OperationShapeDTO
}

/** The kinds with handles: pockets, the laser's marks (DF1362) and surface finishes (DF1359). */
const isDragKind = (kind: string) =>
  kind === 'pocket' || kind === 'mark' || kind === 'surfaceFinish'

/** What Ctrl does on the selected item: its handles, the reason there are none, or nothing. */
export function operationDragTarget(
  part: DesignPart | undefined,
  selected: string | null,
  port: Region2dPort | undefined,
): Target | OperationDragRefusal | null {
  const { loaded, table } = part ?? {}
  if (part === undefined || loaded === undefined || table === undefined || selected === null)
    return null
  const isDragged = (id: string) =>
    part.dto.operations.some((o) => o.id === id && isDragKind(o.kind))
  const copy = parseInstanceId(part, selected) ?? instanceOfOperation(part, selected)
  if (copy !== undefined) {
    const sources = sourceIdsOf(clonesSourceOf(copy.feature))
    return sources.some(isDragged)
      ? {
          refused: m.copyOf(
            itemName(part.dto, sources.length === 1 ? sources[0]! : copy.feature.id),
          ),
        }
      : null
  }
  const dto = part.dto.operations.find((o) => o.id === selected)
  const op = loaded.part.operations.find((o) => o.id === selected)
  if (!placesShape(dto) || !placesShape(op) || !isDragKind(dto.kind)) return null
  // a switched-off item is not cut: nothing to move in the view
  if (disabledOf(part).operations.has(selected)) return null
  const source = part.dto.derivedFrom
  if (source !== undefined)
    return { refused: m.follows(part.doc.parts[source.partId]?.name ?? part.dto.name) }
  const owner = dto.featureId ?? (dto.kind === 'pocket' ? dto.roughingOf : undefined)
  if (owner !== undefined) return { refused: m.partOf(itemName(part.dto, owner)) }

  const face = operationFace(op, loaded.stock, table)
  const shape = dragShapeOf(op.shape, dto.shape.kind === 'rectangle' && dto.shape.round === true)
  const held = heldValues(dto.shape)
  const loops =
    shape.kind === 'named' && port !== undefined
      ? shapeLoops(op.shape, face.w, { port, shapes: loaded.part.shapes }).map((l) => {
          const flat = l.map((p) => [p[0], p[1]] as const)
          return l.open ? Object.assign(flat, { open: true as const }) : flat
        })
      : undefined
  // named as the position fields are: X and Y on the top, else u and v
  const axes = axisNames(face.direction)
  const text = (mm: number) => bareLength(mm, part.units)
  const mark = (fixed: boolean, s: string) => (fixed ? `ƒ ${s}` : s)
  const [u, v] = face.stockAt
  return {
    operationId: op.id,
    kind: dto.kind,
    dto: dto.shape,
    frame: face.frame,
    w: face.w,
    span: [
      [u, u + face.local.length],
      [v, v + face.local.width],
    ],
    shape,
    ...(loops === undefined ? {} : { loops }),
    held,
    lines: linesOn(part, op),
    min:
      dto.shape.kind === 'rectangle' && dto.shape.round !== true
        ? Math.max(1, 2 * shape.cornerRadius)
        : 1,
    labels: {
      grips: m.grips,
      chip: (d) =>
        [
          d.kind === 'rectangle'
            ? `${mark(held.length, text(d.length))} × ${mark(held.width, text(d.width))}`
            : d.kind === 'circle'
              ? mark(held.length, `⌀ ${text(d.length)}`)
              : undefined,
          `${axes.u} ${mark(held.x, text(d.at[0]))} ${axes.v} ${mark(held.y, text(d.at[1]))}`,
        ]
          .filter((s) => s !== undefined)
          .join(' · '),
    },
  }
}

export function useOperationDrag(
  part: DesignPart | undefined,
  /** The one selected item, null while something else has the view. */
  selected: string | null,
  grid: number | null,
): OperationDragView | OperationDragRefusal | null {
  const port = useRegion2d()
  const call = useCommand()
  const announce = useUi((s) => s.announce)
  const target = useMemo(() => operationDragTarget(part, selected, port), [part, selected, port])
  const partId = part?.dto.id
  return useMemo(() => {
    if (target === null || 'refused' in target) return target
    const { operationId, kind, dto, ...view } = target
    return {
      ...view,
      grid,
      onCommit: async (d) => {
        const shape = draggedShape(dto, view.shape, d)
        const r = await call(`design.${kind}.update`, { partId, operationId, shape })
        announce(r.ok ? view.labels.chip(d) : r.error.message)
        return r.ok
      },
    }
  }, [target, grid, partId, call, announce])
}
