// The engraved pattern inspector (engraved-patterns.md E3, E4): name, the read-out ([tiles ·]
// lines · width · groove length · groove width · [crossings]) with the motif's thumbnail and
// Presets…, then the groups Motif
// (Preset or Shapes; the shapes as Selects of the part's shapes with New shape…, Edit shape… and
// Import drawing…, added and removed; without a shape in the part the two first; DF1362), Layout (E4: Single or a lattice;
// a lattice's Gap or pitches and Angle, Face out on polar; Spacing, Origin and Flip behind More),
// Area (On, Boundary: Whole face or a closed shape with its centre and rotation, Margin), Placement
// (Fit: Size, Fit to boundary or Clip, single; Clip or Whole tiles, tiles; Width; Centre and
// Rotation behind More), Depth (From levels: Deepest and Shallowest and the depth legend, or
// Constant) and Cut (the
// owned Line's tool). The conventions of the S1–S6 inspectors (inspector-layout.md): groups, a More
// row shown open while it holds a value or a problem, (i) tips on the fields that need one,
// `stepKind` on every quantity, errors and findings at their field, the rest under Findings.
// Every edit is one `design.engraving.update` (one undo step).
// Doc: docs/modes/engraved-patterns.md#ui, docs/modes/engraved-patterns.md#implementation-e3,
// docs/modes/engraved-patterns.md#implementation-e4, docs/conventions/inspector-layout.md
import { useMemo, useRef, useState } from 'react'
import { engravingResolved } from '../../../../core/design/engraving/engraving'
import { foldablePlanes } from '../../../../core/design/fold'
import { legendOf, pathLevelValues } from '../../../../core/design/engraving/legend'
import { engravingCrossings } from '../../../../core/design/engraving/resolve'
import { lineCutter } from '../../../../core/design/tool-choice'
import { lineDeepest } from '../../../../core/design/operation'
import { grooveWidth } from '../../../../core/geometry/line'
import { engravingPreset } from '../../../../core/design/engraving/presets'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import {
  MOTIF_SHAPES_MAX,
  SHAPE_ID_PATTERN,
  type ShapeDTO,
} from '../../../../core/design/shape.dto'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { engravingMessages } from '../../messages/engraving'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d, useShell } from '../../shell/ShellContext'
import {
  Button,
  ErrorMessage,
  Field,
  Icon,
  IconButton,
  InspectorGroup,
  newGestureId,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  WarningList,
  type FieldMessage,
  type GroupSeverity,
  type StepKind,
} from '../../ui'
import { ShowInPlan } from '../design-plan-link'
import { warningLabels, warningView } from './design-warnings'
import styles from './Design.module.css'
import { EngravingPresetsDialog, MotifPreview } from './EngravingPresetsDialog'
import { motifThumb, presetThumb } from './engraving-thumbs'
import { ownedBlock, warningFeatureField } from './feature-view'
import { NameField } from './NameField'
import { EDIT_SHAPE, IMPORT_SVG, NEW_SHAPE } from './operation-shape'
import { placeErrors, refusalText, type FieldError } from './OperationFields'
import { newItemArgs } from './shape-model'
import { useSvgImport } from './ShapeList'
import { namedShapeOptions, shapeActionOptions } from './ShapePicker'
import { LoopsPreview } from './ShapePreview'
import { useOpenShape } from './useOpenShape'
import { DepthLegend } from './DepthLegend'
import { ToolField } from './ToolField'
import { defaultUnit, dfmNames, onChoices, quantityOf, type DesignPart } from './model'
import { useCommand, useDesignSelection, type DesignWarnings } from './useDesign'
import { DEFAULTS } from '../../../../core/design/operation'
import { DesignNote } from '../../notes/Note'
import { CutField } from './CutField'

const m = designMessages
const t = m.inspector
const e = engravingMessages

/** The Boundary select's value for the whole face. */
const FACE = 'face'
/** DF274: the Fold select's Off value (plane ids are `plane1`, …). */
const FOLD_OFF = 'off'

/** Where a chosen, new or imported shape goes: a motif row, one more row, or the boundary. */
type ShapeSlot = number | 'add' | 'boundary'

const isClosed = (s: ShapeDTO) => !s.items.some((i) => i.kind === 'path' && i.closed === false)

type Motif = { preset: string } | { shapeIds: string[] }
/** E4: the feature's layout (absent: single). */
type Layout = {
  lattice: string
  spacing: { gap: QuantityDTO } | { pitch: [QuantityDTO, QuantityDTO] }
  angle?: QuantityDTO
  origin?: [QuantityDTO, QuantityDTO]
  alternate?: 'flip'
}
const LAYOUTS = ['single', 'square', 'staggered', 'hex', 'polar'] as const
type Depth =
  QuantityDTO | { min: QuantityDTO; max: QuantityDTO } | { start: QuantityDTO; end: QuantityDTO }

const sourceOf = (q: unknown): string | undefined =>
  (q as QuantityDTO | undefined)?.source ?? undefined

/** Adjust steps per engraving field (inspector-layout.md § Step assignment per field). */
const STEP: Record<string, StepKind> = {
  'boundary.center.0': 'xy',
  'boundary.center.1': 'xy',
  'boundary.rotation': 'rotation',
  margin: 'xy',
  size: 'xy',
  connect: 'tolerance',
  'center.0': 'xy',
  'center.1': 'xy',
  rotation: 'rotation',
  'layout.spacing.gap': 'small',
  'layout.spacing.pitch.0': 'xy',
  'layout.spacing.pitch.1': 'xy',
  'layout.angle': 'rotation',
  'layout.origin.0': 'xy',
  'layout.origin.1': 'xy',
  'depth.max': 'depth',
  'depth.min': 'depth',
  depth: 'depth',
}

export function EngravingInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const port = useRegion2d()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [errors, setErrors] = useState<FieldError[]>([])
  const units = part.units
  const { bridge } = useShell()
  const openShape = useOpenShape()
  // "Shapes" chosen while the part has none: nothing is sent until there is one
  const [choosing, setChoosing] = useState(false)
  const addField = useRef<HTMLButtonElement>(null)

  const motif = feature['motif'] as Motif
  const preset = 'preset' in motif ? motif.preset : undefined
  const { owned, ownedIds, index } = ownedBlock(part, feature.id)
  const table = part.table
  const ons = table ? onChoices(part.dto, table, index, 'pocket') : []
  const named = (part.dto.shapes ?? []).filter((s) => SHAPE_ID_PATTERN.test(s.id))
  const closedShapes = named.filter(isClosed)
  const resolved =
    port === undefined ? undefined : engravingResolved(feature.id, part.dto.shapes ?? [], port)
  const facts = resolved?.facts
  // DF274 Fold: the planes hinged on an edge of `on`, the one folded over and its lines
  const stock = part.loaded?.stock
  const folded = (feature['fold'] as { planes?: string[] } | undefined)?.planes?.[0]
  const foldPlanes =
    stock === undefined
      ? []
      : foldablePlanes(feature.on, part.loaded?.part.planes, stock).map((x) => ({
          id: x.id,
          name: part.dto.planes?.find((d) => d.id === x.id)?.name ?? x.id,
        }))
  const foldLines =
    folded === undefined || port === undefined
      ? undefined
      : engravingResolved(feature.id, part.dto.shapes ?? [], port, folded)?.facts.lines
  const foldFacts =
    folded === undefined || foldLines === undefined
      ? undefined
      : { lines: foldLines, plane: part.dto.planes?.find((d) => d.id === folded)?.name ?? folded }
  const boundary = feature['boundary'] as
    { shapeId: string; center: [QuantityDTO, QuantityDTO]; rotation: QuantityDTO } | undefined
  const center = feature['center'] as [QuantityDTO, QuantityDTO] | undefined
  const fit = (feature['fit'] as string | undefined) ?? 'whole'
  const layout = feature['layout'] as Layout | undefined
  const radial = feature['radial'] === true
  const layoutGap = layout !== undefined && 'gap' in layout.spacing
  const layoutPitch =
    layout !== undefined && 'pitch' in layout.spacing ? layout.spacing.pitch : undefined
  const depth = feature['depth'] as Depth
  const levels = typeof depth === 'object' && 'min' in depth
  const lineOp = owned.find((o) => o.id === `${feature.id}_line`)
  // the read-out's groove width (the owned Line's tool at its deepest) and crossings (§ DFM)
  const lineModel = part.loaded?.part.operations.find((o) => o.id === `${feature.id}_line`)
  const widest =
    lineModel?.kind === 'line'
      ? grooveWidth(lineCutter(lineModel, part.doc.snapshots), lineDeepest(lineModel.depth))
      : undefined
  const { crossings, legend } = useMemo(
    () =>
      resolved === undefined
        ? { crossings: undefined, legend: undefined }
        : {
            crossings: engravingCrossings(resolved.lines),
            legend: legendOf(pathLevelValues(resolved.lines.map((l) => l.levels))),
          },
    [resolved],
  )

  const findings = warnings.warnings.filter((w) => ownedIds.has(w.operation))
  const fieldOf = (w: DfmWarning): string | undefined => {
    if (w.parameter === 'tool') return 'tool'
    const op = part.dto.operations.find((o) => o.id === w.operation)
    return op === undefined ? w.parameter : warningFeatureField(feature, op, w)
  }
  const shown = new Set([
    'motif',
    'layout',
    'radial',
    'on',
    'boundary',
    'margin',
    'fit',
    'size',
    'center',
    'rotation',
    'depth',
    'tool',
  ])
  const unplaced = findings.filter((w) => {
    const f = fieldOf(w)
    return f === undefined || !shown.has(f.split('.')[0]!)
  })

  const refused = (error: AppErrorData, path: string) => {
    const placed = placeErrors(error, path)
    setErrors(placed.errors)
    setSummary(placed.summary)
  }
  const update = async (
    args: Record<string, unknown>,
    path: string,
    gesture?: string,
  ): Promise<boolean> => {
    const r = await call(
      'design.engraving.update',
      { partId: part.dto.id, featureId: feature.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setErrors([])
      setSummary(undefined)
      return true
    }
    refused(r.error, path)
    return false
  }

  const messagesAt = (path: string): FieldMessage[] => [
    ...errors
      .filter((x) => x.path === path || x.path.startsWith(`${path}.`))
      .map((x, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: x.text })),
    ...findings
      .filter((w) => fieldOf(w) === path)
      .map((w): FieldMessage => ({
        id: `${w.code}:${w.operation}:${path}`,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, units, dfmNames(part.dto)),
      })),
  ]
  const problemAt = (paths: readonly string[]): GroupSeverity | undefined => {
    const ms = paths.flatMap(messagesAt)
    if (ms.some((x) => x.severity === 'error')) return 'error'
    if (ms.some((x) => x.severity === 'hard' || x.severity === 'soft')) return 'warning'
    return undefined
  }

  const quantityField = (
    path: string,
    label: string,
    kind: 'length' | 'angle',
    dto: unknown,
    commit: (source: string | undefined) => Record<string, unknown>,
    opts: { placeholder?: string; optional?: boolean } = {},
  ) => (
    <div key={path} data-feature-field={path}>
      <QuantityInput
        label={label}
        kind={kind}
        defaultUnit={defaultUnit(kind, units)}
        value={dto === undefined ? undefined : quantityOf(dto as QuantityDTO)}
        stepKind={STEP[path] ?? 'xy'}
        stepKey={`engraving.${path}`}
        {...(opts.placeholder === undefined ? {} : { placeholder: opts.placeholder })}
        info={e.tips[engravingTip(path)]}
        {...(opts.optional === true
          ? {
              optional: true as const,
              onCommit: (q: Quantity | undefined, gesture?: string) =>
                void update(commit(q?.source), path, gesture),
            }
          : {
              onCommit: (q: Quantity, gesture?: string) =>
                void update(commit(q.source), path, gesture),
            })}
        onCancelGesture={cancelGesture}
        messages={messagesAt(path)}
      />
    </div>
  )

  /** The area's box centre (mm): where an empty centre puts the motif. */
  const areaCentre = (): [number, number] => {
    const a = facts?.area
    return a === undefined ? [0, 0] : [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2]
  }
  const boundaryCenter = (): string[] =>
    boundary === undefined
      ? []
      : [sourceOf(boundary.center[0]) ?? '0', sourceOf(boundary.center[1]) ?? '0']

  const thumb = useMemo(() => {
    if (preset !== undefined) return presetThumb(preset)
    if (resolved === undefined || facts?.bounds === undefined) return undefined
    // a shapes motif: its placed lines, moved to the frame's corner
    const b = facts.bounds
    const lines = resolved.lines.map((l) => ({
      elements:
        l.shape.contour.kind === 'path'
          ? l.shape.contour.path.elements
          : l.shape.contour.kind === 'region'
            ? l.shape.contour.region.pieces.flatMap((p) => p.outer.elements)
            : [],
      closed: l.shape.contour.kind === 'region',
    }))
    const moved = lines.map((l) => ({
      ...l,
      elements: l.elements.map((x) => ({
        ...x,
        a: [x.a[0] - b.min[0], x.a[1] - b.min[1]] as [number, number],
        b: [x.b[0] - b.min[0], x.b[1] - b.min[1]] as [number, number],
        ...(x.kind === 'arc'
          ? { centre: [x.centre[0] - b.min[0], x.centre[1] - b.min[1]] as [number, number] }
          : {}),
      })),
    }))
    return motifThumb(moved as never, b.max[0] - b.min[0] || 1, b.max[1] - b.min[1] || 1)
  }, [preset, resolved, facts])

  const placementMore =
    center !== undefined ||
    !['0', '0°', '0 deg', ''].includes(
      (sourceOf(feature['rotation']) ?? '').replace(/\s+/g, ' ').trim(),
    )
  const shapeIds = 'shapeIds' in motif ? motif.shapeIds : []
  const motifKind = preset === undefined || choosing ? 'shapes' : 'preset'

  /** The motif as these shapes; a motif of shapes keeps its layout, fit and width. */
  const sendMotif = (ids: readonly string[], gesture?: string) => {
    setChoosing(false)
    return update(
      {
        motif: { shapeIds: ids },
        ...(preset !== undefined
          ? {}
          : {
              layout: layout === undefined ? 'single' : { lattice: layout.lattice },
              fit,
              size: sourceOf(feature['size']) ?? null,
            }),
      },
      'motif',
      gesture,
    )
  }
  /** Puts shapes at a slot, one command: a row is replaced, the boundary takes the first. */
  const placeShapes = (slot: ShapeSlot, ids: readonly string[], gesture?: string) => {
    if (slot === 'add') return sendMotif([...shapeIds, ...ids], gesture)
    if (slot !== 'boundary')
      return sendMotif([...shapeIds.slice(0, slot), ...ids, ...shapeIds.slice(slot + 1)], gesture)
    const c = areaCentre()
    const at =
      boundary === undefined
        ? [lengthSource(c[0], units), lengthSource(c[1], units)]
        : boundaryCenter()
    return update({ boundary: { shapeId: ids[0], center: at } }, 'boundary', gesture)
  }
  const newShape = async (slot: ShapeSlot) => {
    // the shape, then its use here: one compound gesture, one undo step
    const gesture = newGestureId()
    const added = await call(
      'design.shape.add',
      { partId: part.dto.id, items: [newItemArgs('rectangle', units)] },
      { gesture },
    )
    if (!added.ok) return refused(added.error, slot === 'boundary' ? 'boundary' : 'motif')
    const { shapeId } = added.value as { shapeId: string }
    await placeShapes(slot, [shapeId], gesture)
    openShape(part.dto.id, shapeId)
  }
  const importSlot = useRef<ShapeSlot>('add')
  // "Import drawing…" (DF49): its shapes are used here in the import's gesture, one undo step
  const svg = useSvgImport(part, {
    onImported: async (ids, gesture) => {
      const slot = importSlot.current
      if (ids.length === 0) return undefined
      if (slot === 'boundary') {
        for (const shapeId of ids) {
          const got = await bridge.call('design.shape.get', { partId: part.dto.id, shapeId })
          const shape = got.ok ? (got.value as { shape: ShapeDTO }).shape : undefined
          if (shape === undefined || !isClosed(shape)) continue
          return (await placeShapes(slot, [shapeId], gesture))
            ? e.importBoundary(feature.name, shape.name)
            : e.importNotUsed(feature.name)
        }
        return e.importNoClosed
      }
      const kept = slot === 'add' ? shapeIds.length : shapeIds.length - 1
      const taken = ids.slice(0, MOTIF_SHAPES_MAX - kept)
      return (await placeShapes(slot, taken, gesture))
        ? e.importDrawn(feature.name, taken.length, ids.length, MOTIF_SHAPES_MAX)
        : e.importNotUsed(feature.name)
    },
  })
  const importTo = (slot: ShapeSlot) => {
    importSlot.current = slot
    svg.start()
  }
  /** A choice of a shape Select: one of its actions, else the shape. */
  const chooseShape = (slot: ShapeSlot, value: string, current?: string) => {
    if (value === NEW_SHAPE) return void newShape(slot)
    if (value === IMPORT_SVG) return importTo(slot)
    if (value === EDIT_SHAPE)
      return current === undefined ? undefined : openShape(part.dto.id, current)
    if (value !== current) void placeShapes(slot, [value])
  }
  const full = shapeIds.length >= MOTIF_SHAPES_MAX

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={feature.name}
        itemId={feature.id}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={designMessages.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField
          label={t.name}
          name={feature.name}
          onCommit={(name) => void update({ name }, 'name')}
        />
        <DesignNote part={part.dto} id={feature.id} name={feature.name} />
        {/* DF135 C3: the same mark as the row menu's (cut-state.md#implementation-c3) */}
        <CutField part={part} id={feature.id} />
        <div className={styles['engravingRow']}>
          {thumb === undefined ? null : (
            <MotifPreview thumb={thumb} className={styles['engravingThumb']} />
          )}
          <p className={styles['muted']} data-engraving-readout>
            {facts === undefined
              ? ''
              : e.readout(
                  facts.lines,
                  lengthSource(Math.round(facts.size * 10) / 10, units),
                  lengthSource(Math.round(facts.length), units),
                  layout === undefined ? undefined : facts.tiles,
                  widest === undefined
                    ? undefined
                    : lengthSource(Math.round(widest * 100) / 100, units),
                  crossings,
                  facts.joined,
                  foldFacts,
                )}
          </p>
          <EngravingPresetsDialog
            current={preset}
            units={units}
            onApply={(p) => void update({ motif: { preset: p.id } }, 'motif')}
          />
        </div>

        <InspectorGroup title={e.groups.motif}>
          <div data-feature-field="motif">
            <Field label={e.motif} kind="toggle" messages={messagesAt('motif')} info={e.tips.motif}>
              <SegmentedControl<string>
                label={e.motif}
                options={['preset', 'shapes'].map((k) => ({
                  value: k,
                  label: e.motifKinds[k] ?? k,
                }))}
                value={motifKind}
                onValueChange={(k) => {
                  if (k === motifKind) return
                  const first = named[0]
                  if (k === 'shapes' && first === undefined) setChoosing(true)
                  else if (k === 'shapes') void sendMotif([first!.id])
                  // back from "Shapes" without one: the preset is still there
                  else if (preset !== undefined) setChoosing(false)
                  else void update({ motif: { preset: 'waves' } }, 'motif')
                }}
              />
            </Field>
          </div>
          {motifKind === 'preset' && preset !== undefined ? (
            <Field label={e.preset} readOnly info={e.tips.preset}>
              <span data-engraving-preset={preset}>{e.presetNames[preset] ?? preset}</span>
            </Field>
          ) : (
            shapeIds.map((id, i) => {
              const options = namedShapeOptions(part.dto, named)
              if (!options.some((o) => o.value === id))
                options.push({
                  value: id,
                  label: e.shapeMissing,
                  icon: <LoopsPreview loops={[]} />,
                })
              const known = named.some((s) => s.id === id)
              return (
                <div
                  key={`${id}-${i}`}
                  className={shapeIds.length > 1 ? styles['tabRow'] : undefined}
                  data-feature-field={`motif.shapeIds.${i}`}
                >
                  <Field
                    label={e.shape(i + 1)}
                    messages={messagesAt(`motif.shapeIds.${i}`)}
                    info={e.tips.shape}
                  >
                    <Select
                      options={[...options, ...shapeActionOptions(known)]}
                      value={id}
                      onValueChange={(v) => chooseShape(i, v, id)}
                    />
                  </Field>
                  {shapeIds.length > 1 ? (
                    <IconButton
                      label={e.removeShape(i + 1)}
                      icon={<Icon name="delete" />}
                      className={styles['tabRemove']}
                      onClick={() => {
                        void sendMotif(shapeIds.filter((_, k) => k !== i))
                        // the button goes with its row
                        addField.current?.focus()
                      }}
                    />
                  ) : null}
                </div>
              )
            })
          )}
          {motifKind === 'preset' ? null : named.length === 0 ? (
            <div className={styles['pickerActions']}>
              <Button size="sm" icon={<Icon name="add" />} onClick={() => void newShape('add')}>
                {t.picker.newShape}
              </Button>
              <Button size="sm" icon={<Icon name="shape-import" />} onClick={() => importTo('add')}>
                {t.picker.importSvg}
              </Button>
            </div>
          ) : (
            <Field label={e.addShape} info={e.tips.addShape}>
              <Select
                ref={addField}
                options={[
                  ...namedShapeOptions(
                    part.dto,
                    named.filter((s) => !shapeIds.includes(s.id)),
                  ),
                  ...shapeActionOptions(false),
                ]}
                // never a value: each choice adds
                value=""
                placeholder={full ? e.addShapeFull(MOTIF_SHAPES_MAX) : e.addShapePlaceholder}
                disabled={full}
                onValueChange={(v) => chooseShape('add', v)}
              />
            </Field>
          )}
        </InspectorGroup>

        <InspectorGroup title={e.groups.layout}>
          <div data-feature-field="layout">
            <Field label={e.layout} messages={messagesAt('layout')} info={e.tips.layout}>
              <Select
                options={LAYOUTS.map((v) => ({ value: v, label: e.layouts[v] ?? v }))}
                value={layout?.lattice ?? 'single'}
                onValueChange={(v) => {
                  if (v === (layout?.lattice ?? 'single')) return
                  void update({ layout: v === 'single' ? 'single' : { lattice: v } }, 'layout')
                }}
              />
            </Field>
          </div>
          {layout === undefined ? null : (
            <>
              {layoutGap
                ? quantityField(
                    'layout.spacing.gap',
                    e.gap,
                    'length',
                    'gap' in layout.spacing ? layout.spacing.gap : undefined,
                    (gap) => ({
                      layout: { lattice: layout.lattice, spacing: { gap: gap ?? '0' } },
                    }),
                  )
                : ([0, 1] as const).map((i) =>
                    quantityField(
                      `layout.spacing.pitch.${i}`,
                      e.pitch(i, layout.lattice === 'polar'),
                      'length',
                      layoutPitch?.[i],
                      (s) => {
                        const pitch = [
                          sourceOf(layoutPitch?.[0]) ?? s ?? '10',
                          sourceOf(layoutPitch?.[1]) ?? s ?? '10',
                        ]
                        pitch[i] = s ?? pitch[i]!
                        return { layout: { lattice: layout.lattice, spacing: { pitch } } }
                      },
                    ),
                  )}
              {quantityField(
                'layout.angle',
                e.angle,
                'angle',
                layout.angle,
                (angle) => ({ layout: { lattice: layout.lattice, angle: angle ?? '0' } }),
                { placeholder: '0°' },
              )}
              {layout.lattice !== 'polar' ? null : (
                <div data-feature-field="radial">
                  <Field
                    label={e.radial}
                    kind="toggle"
                    messages={messagesAt('radial')}
                    info={e.tips.radial}
                  >
                    <Switch
                      label={e.radial}
                      hideLabel
                      checked={radial}
                      onCheckedChange={(on) =>
                        void update({ rotation: on ? 'radial' : '0' }, 'radial')
                      }
                    />
                  </Field>
                </div>
              )}
              <InspectorGroup.More
                fields={[e.spacing, e.originShort, e.alternateShort]}
                rememberKey="engraving.layout.more"
                forceOpen={
                  !layoutGap ||
                  layout.origin !== undefined ||
                  layout.alternate === 'flip' ||
                  problemAt(['layout.origin.0', 'layout.origin.1', 'layout.alternate']) !==
                    undefined
                }
              >
                <div data-feature-field="layout.spacing">
                  <Field
                    label={e.spacing}
                    kind="toggle"
                    messages={messagesAt('layout.spacing')}
                    info={e.tips.spacing}
                  >
                    <SegmentedControl<string>
                      label={e.spacing}
                      options={['gap', 'pitch'].map((v) => ({
                        value: v,
                        label: e.spacings[v] ?? v,
                      }))}
                      value={layoutGap ? 'gap' : 'pitch'}
                      onValueChange={(v) => {
                        if ((v === 'gap') === layoutGap) return
                        const w = lengthSource(Math.round((facts?.size ?? 10) * 10) / 10, units)
                        void update(
                          {
                            layout: {
                              lattice: layout.lattice,
                              spacing: v === 'gap' ? { gap: '0' } : { pitch: [w, w] },
                            },
                          },
                          'layout.spacing',
                        )
                      }}
                    />
                  </Field>
                </div>
                {([0, 1] as const).map((i) =>
                  quantityField(
                    `layout.origin.${i}`,
                    e.origin(i),
                    'length',
                    layout.origin?.[i],
                    (s) => {
                      if (s === undefined)
                        return { layout: { lattice: layout.lattice, origin: null } }
                      const c = areaCentre()
                      const next = [
                        sourceOf(layout.origin?.[0]) ?? lengthSource(c[0], units),
                        sourceOf(layout.origin?.[1]) ?? lengthSource(c[1], units),
                      ]
                      next[i] = s
                      return { layout: { lattice: layout.lattice, origin: next } }
                    },
                    { optional: true, placeholder: e.originPlaceholder },
                  ),
                )}
                <div data-feature-field="layout.alternate">
                  <Field
                    label={e.alternate}
                    kind="toggle"
                    messages={messagesAt('layout.alternate')}
                    info={e.tips.alternate}
                  >
                    <Switch
                      label={e.alternate}
                      hideLabel
                      checked={layout.alternate === 'flip'}
                      onCheckedChange={(on) =>
                        void update(
                          { layout: { lattice: layout.lattice, alternate: on ? 'flip' : 'none' } },
                          'layout.alternate',
                        )
                      }
                    />
                  </Field>
                </div>
              </InspectorGroup.More>
            </>
          )}
          {/* DF274 Connect: a switch, then its tolerance (0.5 mm when switched on) */}
          <div data-feature-field="connectOn">
            <Field label={e.connect} kind="toggle" info={e.tips.connect}>
              <Switch
                label={e.connect}
                hideLabel
                checked={feature['connect'] !== undefined}
                onCheckedChange={(on) =>
                  void update({ connect: on ? lengthSource(0.5, units) : null }, 'connect')
                }
              />
            </Field>
          </div>
          {feature['connect'] === undefined
            ? null
            : quantityField('connect', e.connectTolerance, 'length', feature['connect'], (s) => ({
                connect: s,
              }))}
        </InspectorGroup>

        <InspectorGroup title={e.groups.area}>
          <div data-feature-field="on">
            <Field label={e.on} messages={messagesAt('on')} info={e.tips.on}>
              <Select
                options={ons.map((c) => ({ value: c.id, label: c.label, group: c.group }))}
                value={feature.on}
                onValueChange={(on) => void update({ on }, 'on')}
              />
            </Field>
          </div>
          <div data-feature-field="boundary">
            <Field label={e.boundary} messages={messagesAt('boundary')} info={e.tips.boundary}>
              <Select
                options={[
                  { value: FACE, label: e.boundaryFace },
                  ...namedShapeOptions(part.dto, closedShapes),
                  ...shapeActionOptions(boundary !== undefined),
                ]}
                value={boundary?.shapeId ?? FACE}
                onValueChange={(v) => {
                  if (v !== FACE) return chooseShape('boundary', v, boundary?.shapeId)
                  if (boundary !== undefined) void update({ boundary: null }, 'boundary')
                }}
              />
            </Field>
          </div>
          {boundary === undefined
            ? null
            : [
                ...([0, 1] as const).map((i) =>
                  quantityField(
                    `boundary.center.${i}`,
                    e.boundaryCenter(i),
                    'length',
                    boundary.center[i],
                    (s) => {
                      const at = boundaryCenter()
                      at[i] = s ?? '0'
                      const rotation = sourceOf(boundary.rotation)
                      return {
                        boundary: {
                          shapeId: boundary.shapeId,
                          center: at,
                          ...(rotation === undefined ? {} : { rotation }),
                        },
                      }
                    },
                  ),
                ),
                quantityField(
                  'boundary.rotation',
                  e.boundaryRotation,
                  'angle',
                  boundary.rotation,
                  (rotation) => ({
                    boundary: { shapeId: boundary.shapeId, center: boundaryCenter(), rotation },
                  }),
                ),
              ]}
          {quantityField('margin', e.margin, 'length', feature['margin'], (margin) => ({ margin }))}
          {foldPlanes.length === 0 && folded === undefined ? null : (
            <div data-feature-field="fold">
              <Field label={e.fold} messages={messagesAt('fold')} info={e.tips.fold}>
                <Select
                  options={[
                    { value: FOLD_OFF, label: e.foldOff },
                    ...foldPlanes.map((x) => ({ value: x.id, label: x.name })),
                  ]}
                  value={folded ?? FOLD_OFF}
                  onValueChange={(v) => {
                    if (v === (folded ?? FOLD_OFF)) return
                    void update({ fold: v === FOLD_OFF ? null : v }, 'fold')
                  }}
                />
              </Field>
            </div>
          )}
        </InspectorGroup>

        <InspectorGroup title={e.groups.placement}>
          <div data-feature-field="fit">
            <Field
              label={e.fit}
              kind="toggle"
              messages={messagesAt('fit')}
              info={layout === undefined ? e.tips.fit : e.tips.tileFit}
            >
              <SegmentedControl<string>
                label={e.fit}
                options={
                  layout === undefined
                    ? ['whole', 'boundary', 'clip'].map((v) => ({
                        value: v,
                        label: e.fits[v] ?? v,
                      }))
                    : ['clip', 'whole'].map((v) => ({ value: v, label: e.tileFits[v] ?? v }))
                }
                value={fit}
                onValueChange={(next) => next !== fit && void update({ fit: next }, 'fit')}
              />
            </Field>
          </div>
          {fit === 'boundary'
            ? null
            : quantityField(
                'size',
                layout === undefined ? e.size : e.tileSize,
                'length',
                feature['size'],
                (s) => ({ size: s ?? null }),
                {
                  optional: true,
                  placeholder:
                    preset === undefined
                      ? e.sizePlaceholder
                      : lengthSource(engravingPreset(preset)?.size[0] ?? 0, units),
                },
              )}
          <InspectorGroup.More
            fields={layout === undefined ? [e.centerShort, e.rotation] : [e.rotation]}
            rememberKey="engraving.placement.more"
            forceOpen={
              placementMore || problemAt(['center.0', 'center.1', 'rotation']) !== undefined
            }
          >
            {fit === 'boundary' || layout !== undefined
              ? null
              : ([0, 1] as const).map((i) =>
                  quantityField(
                    `center.${i}`,
                    e.center(i),
                    'length',
                    center?.[i],
                    (s) => {
                      if (s === undefined) return { center: null }
                      const c = areaCentre()
                      const next = [
                        sourceOf(center?.[0]) ?? lengthSource(c[0], units),
                        sourceOf(center?.[1]) ?? lengthSource(c[1], units),
                      ]
                      next[i] = s
                      return { center: next }
                    },
                    { optional: true, placeholder: e.centerPlaceholder },
                  ),
                )}
            {quantityField(
              'rotation',
              e.rotation,
              'angle',
              feature['rotation'],
              (rotation) => ({ rotation: rotation ?? '0' }),
              { placeholder: '0°' },
            )}
          </InspectorGroup.More>
        </InspectorGroup>

        <InspectorGroup title={e.groups.depth}>
          <div data-feature-field="depth">
            <Field
              label={e.depthMode}
              kind="toggle"
              messages={messagesAt('depth')}
              info={e.tips.depthMode}
            >
              <SegmentedControl<string>
                label={e.depthMode}
                options={['levels', 'constant'].map((v) => ({
                  value: v,
                  label: e.depthModes[v] ?? v,
                }))}
                value={levels ? 'levels' : 'constant'}
                onValueChange={(mode) => {
                  if ((mode === 'levels') === levels) return
                  const deepest =
                    typeof depth === 'object' && 'max' in depth
                      ? depth.max.source
                      : typeof depth === 'object' && 'end' in depth
                        ? depth.end.source
                        : (depth as QuantityDTO).source
                  void update(
                    mode === 'levels'
                      ? { depth: { min: DEFAULTS.lineLevelMin[units], max: deepest } }
                      : { depth: deepest },
                    'depth',
                  )
                }}
              />
            </Field>
          </div>
          {levels
            ? [
                quantityField(
                  'depth.max',
                  e.max,
                  'length',
                  (depth as { max: QuantityDTO }).max,
                  (max) => ({
                    depth: { min: (depth as { min: QuantityDTO }).min.source, max },
                  }),
                ),
                quantityField(
                  'depth.min',
                  e.min,
                  'length',
                  (depth as { min: QuantityDTO }).min,
                  (min) => ({
                    depth: { min, max: (depth as { max: QuantityDTO }).max.source },
                  }),
                ),
                legend === undefined ? null : (
                  <DepthLegend
                    key="legend"
                    min={quantityOf((depth as { min: QuantityDTO }).min)?.canonical ?? 0}
                    max={quantityOf((depth as { max: QuantityDTO }).max)?.canonical ?? 0}
                    legend={legend}
                    units={units}
                  />
                ),
              ]
            : quantityField(
                'depth',
                e.depth,
                'length',
                typeof depth === 'object' && 'start' in depth ? depth.end : depth,
                (d) => ({ depth: d }),
              )}
        </InspectorGroup>

        {lineOp === undefined ? null : (
          <InspectorGroup title={e.groups.cut}>
            <div data-feature-field="tool">
              <ToolField
                part={part}
                op={lineOp}
                warnings={warnings.warnings.filter((w) => w.operation === lineOp.id)}
                label={e.tool}
              />
            </div>
          </InspectorGroup>
        )}

        {unplaced.length > 0 ? (
          <InspectorGroup title={m.features.findings}>
            <WarningList
              labels={warningLabels}
              items={unplaced.map((w) => warningView(w, part, undefined, select))}
            />
          </InspectorGroup>
        ) : null}
      </div>
      {svg.dialog}
    </div>
  )
}

/** DF229 HL6: a quantity field's help tip (`e.tips`), by its path. */
function engravingTip(path: string): keyof typeof e.tips {
  if (path === 'layout.spacing.gap') return 'gap'
  if (path.startsWith('layout.spacing.pitch')) return 'pitch'
  if (path === 'layout.angle') return 'angle'
  if (path.startsWith('layout.origin')) return 'origin'
  if (path.startsWith('boundary.center')) return 'boundaryCenter'
  if (path === 'boundary.rotation') return 'boundaryRotation'
  if (path.startsWith('center')) return 'center'
  if (path === 'depth.max') return 'max'
  if (path === 'depth.min') return 'min'
  if (path === 'margin' || path === 'size' || path === 'rotation' || path === 'depth') return path
  if (path === 'connect') return 'connect'
  return 'depth'
}
