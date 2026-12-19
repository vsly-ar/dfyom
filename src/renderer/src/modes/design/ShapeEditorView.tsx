// The Shape Editor's view (task U1; since DF94 the middle of the Shape Editor window): the selected
// shape's flat view, with no close button (the window closes instead). The live outline comes from the renderer's 2D port (stored items plus the drag
// preview); an invalid state keeps the last valid outline and marks its issue. Without the port
// (still loading, failed, tests) the outline is the one `design.shape.get` resolved. With an
// operation using the shape, the view is face-on (task U2): the shape placed as the first such
// operation places it, on that face's stock rectangle and axes. Task U3: snapping (the window's
// "Snap" toggle and the snap grid setting) and the reference section on that face.
// Doc: docs/conventions/ui.md#shape-editor, #shape-editor-window-df94, docs/architecture/shapes.md#where-the-2d-layer-runs
import { useMemo, useState } from 'react'
import { maxCornerRadius } from '../../../../core/design/shape-items'
import type { UnitSystem } from '../../../../core/project/document'
import {
  onlyIncomplete,
  resolveShape,
  type ResolvedShape,
  type ShapeSummary,
} from '../../../../core/design/shape'
import type { Element } from '../../../../core/geometry/2d/model'
import { chainBounds } from '../../../../core/geometry/2d/model'
import type { Issue } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { shapeMessages } from '../../messages/shape'
import { useRegion2d, useSettings, useUi } from '../../shell/ShellContext'
import { snapGridMm } from '../../viewport/snap'
import {
  ShapeView,
  type CanvasFillet,
  type FaceContext,
  type FlatDrawing,
} from '../../viewport/ShapeView'
import type { ShapeItemDTO } from '../../../../core/design/shape.dto'
import { defaultUnit, quantityOf, type DesignPart } from './model'
import { axisNames } from './model'
import { shapePlacement } from './operation-shape'
import { operationFace, type OperationFace } from './outline'
import { useReferenceSection } from './useReferenceSection'
import { badMark, type ShapeHandle } from '../../viewport/shape-handles'
import {
  anyFormula,
  definitionNumbers,
  endVertex,
  fieldUpdate,
  filletMaxSource,
  issueItem,
  itemNumbers,
  itemSources,
  penNewArgs,
  penUpdate,
  type ItemNumbers,
} from './shape-model'
import { useCommand, useDesignPart, useDesignSelection } from './useDesign'
import { useShapeDrag } from './useShapeDrag'
import { useShapeEdits, useShapeRefusal, type ShapeRefusal } from './useShapeEdits'
import { isShapeId, useShapeInfo } from './useShapes'
import { newFilletRadius } from './SegmentList'

const m = shapeMessages

function drawingOfResolved(r: ResolvedShape): FlatDrawing {
  const loops =
    r.kind === 'path'
      ? [{ elements: r.path.elements, closed: false, hole: false }]
      : r.kind === 'paths'
        ? r.paths.map((p) => ({ elements: p.elements, closed: false, hole: false }))
        : r.region.pieces.flatMap((p) => [
            { elements: p.outer.elements, closed: true, hole: false },
            ...p.holes.map((h) => ({ elements: h.elements, closed: true, hole: true })),
          ])
  return { loops, bounds: chainBounds(loops.flatMap((l) => l.elements)) }
}

function drawingOfSummary(s: ShapeSummary): FlatDrawing {
  const loops =
    s.kind === 'path'
      ? [{ elements: (s.path ?? []) as Element[], closed: false, hole: false }]
      : (s.pieces ?? []).flatMap((p) => [
          { elements: p.outer as Element[], closed: true, hole: false },
          ...p.holes.map((h) => ({ elements: h as Element[], closed: true, hole: true })),
        ])
  return { loops, bounds: { min: s.bounds.min, max: s.bounds.max } }
}

/** Where the first issue of an item points (red segment, closing line or the whole item). */
function firstBad(
  issues: readonly Issue[],
  items: readonly (ItemNumbers | undefined)[],
): { item: number; mark: ReturnType<typeof badMark> } | null {
  for (const i of issues) {
    const n = issueItem(i)
    if (n !== undefined) return { item: n, mark: badMark(i.path.slice(2), items[n]) }
  }
  return null
}

/** The face-on context: the first operation using the shape, its placement and face. */
export function faceContext(
  part: DesignPart | undefined,
  shapeId: string,
  port: Parameters<typeof shapePlacement>[0] | undefined,
): { context: FaceContext; face: string; on: OperationFace } | null {
  const loaded = part?.loaded
  if (loaded === undefined || part?.table === undefined || port === undefined) return null
  const op = loaded.part.operations.find(
    (o) =>
      (o.kind === 'pocket' || o.kind === 'profile') &&
      o.shape.kind === 'named' &&
      o.shape.shapeId === shapeId,
  )
  if (op === undefined || (op.kind !== 'pocket' && op.kind !== 'profile')) return null
  const placement = shapePlacement(port, op.shape, loaded.part.shapes)
  if (placement === undefined) return null
  const f = operationFace(op, loaded.stock, part.table)
  const names = axisNames(f.direction)
  const d = designMessages.inspector.directions[f.direction]
  return {
    context: {
      placement,
      // PF2: the part's face (its frame), where the placement is measured from
      stock: f.part,
      axes: [names.u.toLowerCase(), names.v.toLowerCase()],
    },
    face: f.direction === '+z' || f.direction === '-z' ? `${d} face` : d,
    on: f,
  }
}

/** The flat view when the window's design selection is a shape; nothing otherwise. */
export function ShapeEditorLayer({
  insetRight = 0,
}: {
  insetRight?: number
}): React.JSX.Element | null {
  const [selected] = useDesignSelection()
  if (!isShapeId(selected)) return null
  return <ShapeEditorView key={selected} shapeId={selected} insetRight={insetRight} />
}

function ShapeEditorView({
  shapeId,
  insetRight,
}: {
  shapeId: string
  insetRight: number
}): React.JSX.Element | null {
  const part = useDesignPart()
  const port = useRegion2d()
  const info = useShapeInfo(part, shapeId)
  const shape = part?.dto.shapes?.find((s) => s.id === shapeId)
  const editor = useUi((s) => s.shapeEditor)
  const preview = useUi((s) => s.shapePreview)
  const stored = useUi((s) => s.shapeIssues)
  const showItems = useUi((s) => s.showShapeItems)
  const setShowItems = useUi((s) => s.setShowShapeItems)
  const showDimensions = useUi((s) => s.showShapeDimensions)
  const setShowDimensions = useUi((s) => s.setShowShapeDimensions)
  const selectShapeItem = useUi((s) => s.selectShapeItem)
  const onDrag = useShapeDrag(part?.dto.id ?? '', shape, port, part?.dto.shapes)
  // DF488: the inspector's Remove; a refusal is the inspector's too (DF489)
  const edits = useShapeEdits(part?.dto.id ?? '', shape)
  const refusal = useShapeRefusal(shape)
  const call = useCommand()
  // the last valid outline, kept while the current state does not resolve
  const [lastGood, setLastGood] = useState<FlatDrawing | null>(null)

  const selectedItem = editor?.shapeId === shapeId ? editor.item : 0
  const items = useMemo((): (ItemNumbers | undefined)[] => {
    const list = shape?.items.map((dto) => itemNumbers(dto)) ?? []
    if (preview?.shapeId === shapeId) list[preview.index] = preview.item
    return list
  }, [shape, preview, shapeId])

  // the live outline: the current definition through the renderer's port
  const live = useMemo((): {
    drawing: FlatDrawing | null
    issues: readonly Issue[]
    empty?: boolean
  } => {
    if (port === undefined || shape === undefined) return { drawing: null, issues: [] }
    const def = definitionNumbers(shape.items, part?.dto.shapes ?? [], shape.id)
    if (def === undefined) return { drawing: null, issues: [] }
    if (preview?.shapeId === shapeId) def[preview.index] = preview.item
    const r = resolveShape(port, def)
    if (r.isOk()) return { drawing: drawingOfResolved(r.unwrap()), issues: [] }
    // DF320: paths with no outline yet: nothing to draw, nothing wrong
    if (onlyIncomplete(r.unwrapErr().issues)) return { drawing: null, issues: [], empty: true }
    return { drawing: null, issues: r.unwrapErr().issues }
  }, [port, shape, preview, shapeId, part?.dto.shapes])

  const fromSummary = useMemo(
    () => (info?.resolved !== undefined ? drawingOfSummary(info.resolved) : null),
    [info],
  )
  const current = port !== undefined ? live.drawing : fromSummary
  if (current !== null && current !== lastGood) setLastGood(current)
  if (live.empty === true && lastGood !== null) setLastGood(null)
  const drawing = live.empty === true ? null : (current ?? lastGood)
  const issues: readonly Issue[] =
    live.empty === true
      ? []
      : live.issues.length > 0
        ? live.issues
        : refusal !== undefined
          ? refusal.issues
          : stored?.shapeId === shapeId && stored.refused !== true
            ? stored.issues
            : (info?.issues ?? [])
  const bad = firstBad(issues, items)
  const onFace = useMemo(() => faceContext(part, shapeId, port), [part, shapeId, port])
  const snapOn = useUi((s) => s.snapOn)
  const setSnapOn = useUi((s) => s.setSnapOn)
  const gridSetting = useSettings((s) => s.settings.snapGrid)
  const section = useReferenceSection(part, onFace?.on)

  if (part === undefined || shape === undefined) return null
  const sel = Math.min(selectedItem, shape.items.length - 1)
  const selItem = shape.items[sel]
  const segment = editor?.shapeId === shapeId ? editor.segment : null
  const fillets = canvasFillets(items[sel], selItem, segment, part.units, sel, refusal)
  const addFillet = addFilletCorner(items[sel], segment)
  const loops = drawing?.loops.length ?? 0
  const elements = drawing?.loops.reduce((s, l) => s + l.elements.length, 0) ?? 0
  const summary = m.view.summary({
    name: shape.name,
    loops,
    elements,
    face: onFace?.face ?? null,
    item: selItem === undefined ? null : m.inspector.itemLabel(selItem.kind, sel + 1),
  })
  return (
    <ShapeView
      name={shape.name}
      face={onFace?.face ?? null}
      context={onFace?.context ?? null}
      drawing={drawing}
      items={items}
      selected={sel}
      segment={segment}
      fillets={fillets}
      onFilletCommit={(vertex, source) => {
        // DF484: the note's value as the popover's field would send it (same refusal key)
        const fi = filletIndex(selItem, vertex)
        if (selItem === undefined || fi < 0) return
        const path = ['fillets', fi, 'radius'] as const
        void edits.sendItem(sel, fieldUpdate(selItem, path, source), undefined, {
          key: path.join('.'),
          source,
        })
      }}
      onFilletRevert={edits.revert}
      addFillet={addFillet}
      onFilletAdd={(vertex) => {
        // DF506: a click on the "add fillet" diamond: the default fillet, as the popover's switch
        const item = items[sel]
        if (selItem?.kind !== 'path' || item === undefined) return
        const radius = newFilletRadius(maxCornerRadius(item, vertex), part.units)
        const src = itemSources(selItem) as Extract<
          ReturnType<typeof itemSources>,
          { kind: 'path' }
        >
        const list = src.fillets ?? []
        void edits.sendItem(sel, { fillets: [...list, { vertex, radius }] }, undefined, {
          key: `fillets.${list.length}.radius`,
          source: radius,
        })
      }}
      onPen={async (e) => {
        // DF498: one command per placed point, one undo step
        if (e.index === null) {
          const r = await call('design.shape.update', {
            partId: part.dto.id,
            shapeId: shape.id,
            items: [
              ...shape.items.map((i) => itemSources(i) as unknown),
              penNewArgs(e.item, part.units, e.stepMm, e.controlStepMm),
            ],
          })
          if (r.ok) selectShapeItem(shapeId, shape.items.length)
          return r.ok
        }
        const dto = shape.items[e.index]
        if (dto?.kind !== 'path' || e.before === null) return false
        const fields = penUpdate(dto, e.before, e.item, e.stepMm, e.controlStepMm)
        if (Object.keys(fields).length === 0) return true
        return edits.sendItem(e.index, fields)
      }}
      onSelectSegment={(k) => selectShapeItem(shapeId, sel, k)}
      onSelectItem={(n) => selectShapeItem(shapeId, n)}
      onClearSegment={() => selectShapeItem(shapeId, sel)}
      onDelete={() => void edits.remove(sel, segment)}
      showItems={showItems}
      onShowItems={setShowItems}
      showDimensions={showDimensions}
      onShowDimensions={setShowDimensions}
      isLocked={(n: number, h: ShapeHandle) => {
        const dto = shape.items[n]
        return dto !== undefined && anyFormula(dto, h.paths)
      }}
      bad={bad}
      units={part.units}
      onDrag={onDrag}
      summary={summary}
      insetRight={insetRight}
      snap={{ grid: snapGridMm(gridSetting, part.units), on: snapOn, onToggle: setSnapOn }}
      section={section}
    />
  )
}

/**
 * DF506: the selected segment's sharp corner that takes a fillet (the vertex it ends at, with no
 * fillet yet and room for one: core `maxCornerRadius` above 0), for the canvas's "add fillet"
 * diamond; null otherwise (no segment, an open path's end, a straight join). Corners beside a
 * Curve or a smoothed arc take one too (DF521, DF522).
 * Doc: docs/conventions/ui.md#shape-editor
 */
export function addFilletCorner(
  item: ItemNumbers | undefined,
  segment: number | null,
): { vertex: number } | null {
  if (item?.kind !== 'path' || segment === null || item.segments[segment] === undefined) return null
  const vertex = endVertex(item, segment)
  if (item.fillets?.some((f) => f.vertex === vertex)) return null
  // the bisection runs once per item state and vertex, not on every render of a drag
  let byVertex = cornerRoom.get(item)
  if (byVertex === undefined) cornerRoom.set(item, (byVertex = new Map()))
  let max = byVertex.get(vertex)
  if (!byVertex.has(vertex)) byVertex.set(vertex, (max = maxCornerRadius(item, vertex)))
  return max !== undefined && max > 0 ? { vertex } : null
}
const cornerRoom = new WeakMap<object, Map<number, number | undefined>>()

/** The index in item `dto`'s fillets of the one at `vertex`, or −1. */
function filletIndex(dto: ShapeItemDTO | undefined, vertex: number): number {
  return dto?.kind === 'path' ? (dto.fillets ?? []).findIndex((f) => f.vertex === vertex) : -1
}

/**
 * The selected segment's fillets on the canvas (DF476, DF484): the one at the vertex the segment
 * ends at (`endVertex`: a closed path's last segment ending at the start rounds vertex 0, DF485),
 * and with a closing line the start's ("Fillet at start", the Start row's) beside the first
 * segment. Each with its stored value and, while refused (DF449), its text and error.
 * Doc: docs/conventions/ui.md#shape-editor
 */
export function canvasFillets(
  item: ItemNumbers | undefined,
  dto: ShapeItemDTO | undefined,
  segment: number | null,
  units: UnitSystem,
  index: number,
  refusal?: ShapeRefusal,
): CanvasFillet[] {
  if (item?.kind !== 'path' || dto?.kind !== 'path' || segment === null) return []
  if (item.segments[segment] === undefined) return []
  const n = item.segments.length
  const closingLine = item.closed && endVertex(item, n - 1) !== 0
  const vertices = [endVertex(item, segment)]
  if (closingLine && segment === 0) vertices.unshift(0)
  return vertices.flatMap((v) => {
    const f = item.fillets?.find((x) => x.vertex === v)
    const fi = filletIndex(dto, v)
    const q = dto.fillets?.[fi]?.radius
    if (f === undefined || !(f.radius > 0) || q === undefined) return []
    const at = v === 0 ? item.start : item.segments[v - 1]!.to
    const key = `fillets.${fi}.radius`
    const mine = refusal?.errors.index === index ? refusal : undefined
    const startRow = v === 0 && closingLine
    // DF513: a radius too large for the corner offers the largest it takes (as an arc's Use R min)
    const tooLarge = mine?.errors.issueByField.get(key)?.rule === 'filletTooLarge'
    const max = tooLarge ? filletMaxSource(item, v, units) : undefined
    return [
      {
        vertex: v,
        at,
        text: m.view.chipLength('radius', f.radius, units),
        label: startRow
          ? m.inspector.startFillet
          : m.segments.cell(endRow(item, v) + 1, m.segments.fillet),
        value: quantityOf(q),
        defaultUnit: defaultUnit('length', units),
        pending: mine?.field?.key === key ? mine.field.source : undefined,
        error: mine?.errors.byField.get(key),
        useMax:
          max === undefined
            ? undefined
            : { source: max, label: m.inspector.useMaxRadius(max, units) },
      },
    ]
  })
}

/** The segment row whose end is vertex `v` (vertex 0 of a path closing at its start: the last). */
const endRow = (item: Extract<ItemNumbers, { kind: 'path' }>, v: number): number =>
  v === 0 ? item.segments.length - 1 : v - 1
