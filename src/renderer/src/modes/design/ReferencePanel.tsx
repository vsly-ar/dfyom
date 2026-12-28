// The Reference panel (dogfood DF2, DF3, DF5–DF8; replaced D45's Reference dialog and the R3
// reference inspector): shown in the right sidebar while the toolbar's "Reference" toggle is
// pressed. Import ("Import model…": an STL at once, a STEP through the model dialog, IM9) / replace /
// remove the model, "Recreate operations…" (IM9), the visibility toggle, "See through stock", the
// placed size, source unit, scale with its anchor (a scale change keeps the anchor point),
// rotation, position, the Levels and Section rows (DF60, ReferenceTools.tsx) and the warnings;
// "Fit to stock…" swaps the body for Fit mode (scale to fit,
// margin, anchor, height, live ghost preview, Apply / Cancel). Every edit is one
// `design.reference.update` (one undo step); visibility, see-through and the preview are per
// window view state, never commands.
// Doc: docs/conventions/ui.md#reference-panel-hardening-df2df8, docs/modes/reference-model.md#display
import { isBar } from '../../../../core/geometry/stock-shape'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  FIT_AXES,
  FIT_Z,
  placedExtent,
  type FitAxis,
  type FitZ,
  type ReferenceWarning,
  type SourceUnit,
  type StockSize,
} from '../../../../core/design/reference'
import type { Box } from '../../../../core/design/stl'
import type { ReferenceDTO } from '../../../../core/design/reference.dto'
import { placedMargin } from '../../../../core/design/model-stock'
import { fieldContext } from '../../../../core/design/operation'
import { Quantity } from '../../../../core/quantity/quantity'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { dfmMessages, lengthSource as displayLength } from '../../messages/dfm'
import { importMessages } from '../../messages/import'
import { referenceMessages } from '../../messages/reference'
import { infoMessages } from '../../messages/info'
import { useCancelGesture } from '../../shell/hooks'
import { useShell, useUi } from '../../shell/ShellContext'
import {
  AnchorPicker,
  Button,
  Checkbox,
  ErrorMessage,
  Field,
  Icon,
  IconButton,
  Info,
  InspectorGroup,
  LabelInfo,
  newGestureId,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  tipArticle,
  TruncatedText,
  WarningList,
  type AnchorValue,
  type FieldMessage,
  type WarningView,
} from '../../ui'
import styles from './Design.module.css'
import { defaultUnit, quantityOf, type DesignPart } from './model'
import { placeErrors, type FieldError } from './OperationFields'
import { frameRect } from './part-frame'
import { isStepFile, useModelImport } from './ModelImportDialog'
import { useFlatEndMills } from './PatternPresetsDialog'
import { ReferenceTools } from './ReferenceTools'
import { TipCheckbox } from './TipCheckbox'
import {
  fitPreview,
  importFrame,
  lengthSource,
  liveWarnings,
  referenceBox,
  referencePlacement,
  scaleAbout,
  sizeText,
  sourceSize,
  stockSizeOf,
  unitGuessOf,
} from './reference-view'
import { Doubt } from './Doubt'
import { sizeStockToModel } from './size-stock'
import {
  useCommand,
  useDesignReferences,
  useDesignSelection,
  type DesignReference,
} from './useDesign'

const m = referenceMessages
const t = m.inspector
const AXES = ['x', 'y', 'z'] as const
const UNITS: readonly SourceUnit[] = ['mm', 'inch']

const warningLabels = {
  list: t.warnings,
  dismiss: dfmMessages.dismiss,
  dismissed: dfmMessages.dismissed,
  show: dfmMessages.show,
  hide: dfmMessages.hide,
  tier: dfmMessages.severity,
  about: infoMessages.about,
}

const warningView = (w: ReferenceWarning, sizeStock?: () => void): WarningView => ({
  // a scale change can put several hole sizes below the smallest tool (P3): one row each
  id: `${w.code}:${w.referenceId}${w.code === 'reference.featureBelowTool' ? `:${String(w.params['diameter'])}` : ''}`,
  tier: w.severity === 'info' ? 'soft' : 'hard',
  // DF228 RL10: the title on the card, the core's message behind its (i)
  title:
    (t.warningTitles as Readonly<Record<string, string | undefined>>)[w.code] ?? t.warningTitle,
  text: w.message,
  // UX audit 3 H2: a model larger than the stock sizes the stock to it in one click
  ...(sizeStock !== undefined && w.code === 'reference.exceedsStock'
    ? { fix: { label: m.panel.sizeStock, onApply: sizeStock } }
    : {}),
})

const note = (id: string, text: string): FieldMessage => ({ id, severity: 'note', text })

interface Imported {
  readonly referenceId: string
  readonly warnings: readonly ReferenceWarning[]
  readonly stock?: StockSize
  readonly placed?: Box
}

/** The right sidebar's Reference panel (design mode, `referencePanel` in the UI store). */
export function ReferencePanel({ part }: { part: DesignPart | undefined }): React.JSX.Element {
  const setDialog = useUi((s) => s.setDesignDialog)
  return (
    <div className={styles['inspector']}>
      <PanelHeader title={m.title} />
      {part === undefined ? (
        <div className={styles['fields']}>
          <LabelInfo
            className={styles['note']}
            label={infoMessages.about(m.panel.noPart)}
            info={designTip('reference', m.panel.noPartHint)}
          >
            {m.panel.noPart}
          </LabelInfo>
          <div className={styles['setupActions']}>
            <Button size="sm" icon={<Icon name="stock" />} onClick={() => setDialog('stock')}>
              {m.panel.setUpStock}
            </Button>
          </div>
        </div>
      ) : (
        <PanelBody part={part} />
      )}
    </div>
  )
}

function PanelBody({ part }: { part: DesignPart }): React.JSX.Element {
  const { bridge } = useShell()
  const call = useCommand()
  const [selected] = useDesignSelection()
  const references = useDesignReferences(part)
  const openPanel = useUi((s) => s.openReferencePanel)
  const setNotes = useUi((s) => s.setReferenceNotes)
  const setRemovedToast = useUi((s) => s.setRemovedToast)
  const focus = useUi((s) => s.focusViewport)
  const [busy, setBusy] = useState<'importing' | 'replacing' | null>(null)
  const [error, setError] = useState<{ error: AppErrorData; replace: boolean } | undefined>()
  const model = useModelImport(part)
  const current = references.find((r) => r.ref.id === selected) ?? references[0]
  // the panel's reference is the design selection (an agent's import while it is open, a remove)
  const currentId = current?.ref.id ?? null
  useEffect(() => {
    if (currentId !== selected) openPanel(currentId)
  }, [currentId, selected, openPanel])

  /**
   * Import a chosen STL (fitted centre + top); with `replace`, then remove that reference. A new
   * STEP opens the model dialog (IM9: bodies, orientation, parts).
   */
  const importReference = async (replace?: DesignReference) => {
    const path = await bridge.files.chooseReference()
    if (path === null) return
    if (replace === undefined && isStepFile(path)) return model.start(path)
    setBusy(replace ? 'replacing' : 'importing')
    const r = await call('design.reference.import', { partId: part.dto.id, path })
    if (r.ok && replace)
      await call('design.reference.remove', { partId: part.dto.id, referenceId: replace.ref.id })
    setBusy(null)
    setError(r.ok ? undefined : { error: r.error, replace: replace !== undefined })
    if (!r.ok) return
    const { referenceId, warnings, stock: sized, placed } = r.value as Imported
    setNotes(referenceId, warnings)
    // UX audit 3 H2: the view framed on the model and its stock
    const frame = importFrame(sized, placed)
    if (frame !== undefined) focus(frame)
    openPanel(referenceId)
  }
  const remove = async (ref: ReferenceDTO) => {
    const r = await call('design.reference.remove', { partId: part.dto.id, referenceId: ref.id })
    if (!r.ok) return
    openPanel(references.find((x) => x.ref.id !== ref.id)?.ref.id ?? null)
    setRemovedToast(designMessages.navigator.removed(ref.name))
  }

  const status = busy ? (
    <p className={styles['note']} role="status">
      {busy === 'importing' ? m.importing : m.replacing}
    </p>
  ) : null
  const failure = error ? (
    <ErrorMessage error={error.error} title={error.replace ? m.replaceFailed : m.importFailed} />
  ) : null

  if (current === undefined)
    return (
      <div className={styles['fields']}>
        <LabelInfo
          className={styles['note']}
          label={infoMessages.about(m.empty)}
          info={designTip('reference', m.emptyHint)}
        >
          {m.empty}
        </LabelInfo>
        <div className={styles['setupActions']}>
          <Button
            size="sm"
            icon={<Icon name="import" />}
            disabled={busy !== null}
            onClick={() => void importReference()}
          >
            {m.importStl}
          </Button>
        </div>
        {status}
        {failure}
        {model.dialog}
      </div>
    )
  return (
    <>
      {model.dialog}
      <ReferenceBody
        key={current.ref.id}
        part={part}
        current={current}
        references={references}
        busy={busy !== null}
        status={status}
        failure={failure}
        onChoose={openPanel}
        onReplace={() => void importReference(current)}
        onRemove={() => void remove(current.ref)}
        onRecreate={() =>
          model.recreate({
            referenceId: current.ref.id,
            partId: part.dto.id,
            name: current.ref.name,
            partName: part.dto.name,
          })
        }
      />
    </>
  )
}

function ReferenceBody({
  part,
  current,
  references,
  busy,
  status,
  failure,
  onChoose,
  onReplace,
  onRemove,
  onRecreate,
}: {
  part: DesignPart
  current: DesignReference
  references: readonly DesignReference[]
  busy: boolean
  status: React.ReactNode
  failure: React.ReactNode
  onChoose: (id: string) => void
  onReplace: () => void
  onRemove: () => void
  /** IM9: the recognition list (Recreate operations…). */
  onRecreate: () => void
}): React.JSX.Element {
  const { ref, visible, mesh } = current
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const notes = useUi((s) => s.referenceNotes[ref.id])
  const setNotes = useUi((s) => s.setReferenceNotes)
  const setVisible = useUi((s) => s.setReferenceVisible)
  const seeThrough = useUi((s) => s.seeThroughStock)
  const setSeeThrough = useUi((s) => s.setSeeThroughStock)
  const [errors, setErrors] = useState<readonly FieldError[]>([])
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [anchor, setAnchor] = useState<AnchorValue>({ u: 'centre', v: 'centre' })
  const [fitting, setFitting] = useState(false)
  const fitButton = useRef<HTMLButtonElement>(null)
  const wasFitting = useRef(false)
  useLayoutEffect(() => {
    if (wasFitting.current && !fitting) fitButton.current?.focus()
    wasFitting.current = fitting
  }, [fitting])
  const stock = stockSizeOf(part)
  const box = referenceBox(ref)
  const mills = useFlatEndMills()
  const guess = unitGuessOf(ref, stock)
  const placement = referencePlacement(ref)
  const resolver = part.table?.resolver(0, part.variables)

  /** A size change replaces the notes on holes below the smallest tool (DF60 P3). */
  const noteBelowTool = (value: unknown) => {
    const below = (value as { warnings?: readonly ReferenceWarning[] }).warnings?.filter(
      (w) => w.code === 'reference.featureBelowTool',
    )
    setNotes(ref.id, [
      ...(notes ?? []).filter((w) => w.code !== 'reference.featureBelowTool'),
      ...(below ?? []),
    ])
  }
  const send = async (
    args: Record<string, unknown>,
    path: string | undefined,
    gesture?: string,
  ): Promise<boolean> => {
    const r = await call(
      'design.reference.update',
      { partId: part.dto.id, referenceId: ref.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok && ('scale' in args || 'fit' in args || 'sourceUnit' in args)) noteBelowTool(r.value)
    const placed = r.ok ? undefined : placeErrors(r.error, path)
    setErrors(placed?.errors ?? [])
    setSummary(placed?.summary)
    return r.ok
  }
  /**
   * Size stock to model (UX audit 3 H2, reference-model.md § Stock to model): the stock to the
   * placed model + the default margin (a thicker board kept), then the model fitted centred; one
   * undo step (a compound gesture).
   */
  const sizeStock =
    // (DF1532: a round bar is not sized to a model)
    box === undefined || stock === undefined || isBar(stock)
      ? undefined
      : () =>
          void (async () => {
            const r = await sizeStockToModel(
              call,
              {
                partId: part.dto.id,
                referenceId: ref.id,
                units: part.units,
                placed: box,
                mill: mills[0]?.diameter,
                thickness: stock.thickness,
              },
              newGestureId(),
            )
            const placed = r.ok ? undefined : placeErrors(r.error, undefined)
            setErrors(placed?.errors ?? [])
            setSummary(placed?.summary)
            if (r.ok) noteBelowTool(r.value)
          })()
  const messagesAt = (path: string): FieldMessage[] =>
    errors
      .filter((e) => e.path === path)
      .map((e, i) => ({ id: `error-${i}`, severity: 'error', text: e.text }))

  const live = liveWarnings(
    ref,
    stock,
    references.map((r) => r.ref),
  )
  const twice = live.some((w) => w.code === 'reference.duplicate')
  const warnings = [
    ...live.filter((w) => w.code !== 'reference.duplicate'),
    // the import's notes, except the unit guess (shown at the source unit) and the overhang at
    // import (the live one above is current; UX audit 3 H2: it showed twice)
    ...(notes ?? []).filter(
      (w) =>
        w.code !== 'reference.unitGuessed' &&
        w.code !== 'reference.exceedsStock' &&
        w.code !== 'reference.duplicate',
    ),
  ]
  const margin = box === undefined || stock === undefined ? undefined : placedMargin(box, stock)
  const anchorField = (
    <Field label={t.anchor} kind="toggle" info={m.tips.anchor}>
      <AnchorPicker
        label={t.anchor}
        value={anchor}
        onValueChange={setAnchor}
        caption={designMessages.anchorPoint('+z', anchor)}
        pointLabel={(p) => designMessages.anchorPoint('+z', p)}
      />
    </Field>
  )

  return (
    <div className={styles['fields']}>
      {references.length > 1 ? (
        <Field label={m.panel.choose} kind="toggle" info={m.tips.choose}>
          <Select
            options={references.map((r) => ({ value: r.ref.id, label: r.ref.name }))}
            value={ref.id}
            onValueChange={onChoose}
          />
        </Field>
      ) : null}
      <div className={styles['refFile']} data-hidden={visible ? undefined : ''}>
        <Icon name="reference" />
        <span className={styles['referenceText']}>
          <TruncatedText className={styles['opName']}>{ref.name}</TruncatedText>
          <span className={styles['referenceMeta']}>
            {!visible
              ? m.hidden
              : ref.step === undefined
                ? t.file(ref.asset.triangles)
                : t.fileStep(ref.step.body, ref.asset.triangles)}
          </span>
        </span>
        <span className={styles['refActions']}>
          <IconButton
            label={m.show}
            pressed={visible}
            icon={visible ? <Icon name="eye" /> : <Icon name="eye-off" />}
            onClick={() => setVisible(ref.id, !visible)}
          />
          <IconButton
            label={m.replace}
            icon={<Icon name="import" />}
            disabled={busy || fitting}
            onClick={onReplace}
          />
          <IconButton
            label={m.remove}
            icon={<Icon name="delete" />}
            disabled={fitting}
            onClick={onRemove}
          />
        </span>
      </div>
      {status}
      {failure}
      {twice ? <Doubt doubt={m.twice} disabled={busy || fitting} onFix={onRemove} /> : null}
      <TipCheckbox
        tip={m.tips.seeThrough}
        label={m.panel.seeThrough}
        checked={seeThrough}
        onCheckedChange={(c) => setSeeThrough(c === true)}
      />
      {!visible ? (
        <p className={styles['muted']}>{t.mesh.hidden}</p>
      ) : mesh?.status === 'loading' ? (
        <p className={styles['muted']} role="status">
          {t.mesh.loading}
        </p>
      ) : mesh?.status === 'failed' ? (
        <ErrorMessage error={mesh.error} title={t.mesh.failed} />
      ) : null}

      {fitting ? (
        <ReferenceFit
          part={part}
          reference={ref}
          anchorField={anchorField}
          anchor={anchor}
          send={send}
          messagesAt={messagesAt}
          summary={summary}
          onClose={() => {
            setErrors([])
            setSummary(undefined)
            setFitting(false)
          }}
        />
      ) : (
        <>
          <dl className={styles['refSize']}>
            <dt>{m.panel.size}</dt>
            <dd>
              {placement ? sizeText(placedExtent(ref.asset.bounds, placement), part.units) : '–'}
            </dd>
            <dt>{m.panel.source}</dt>
            <dd>{m.panel.sourceSize(sourceSize(ref.asset.bounds), ref.sourceUnit)}</dd>
          </dl>
          <div className={styles['setupActions']}>
            <Button
              ref={fitButton}
              size="sm"
              icon={<Icon name="fit" />}
              onClick={() => {
                setErrors([])
                setSummary(undefined)
                setFitting(true)
              }}
            >
              {m.panel.fitOpen}
            </Button>
            <Button
              size="sm"
              icon={<Icon name="stock" />}
              disabled={sizeStock === undefined}
              onClick={sizeStock}
            >
              {m.panel.sizeStock}
            </Button>
            <Button size="sm" icon={<Icon name="add" />} onClick={onRecreate}>
              {importMessages.model.recreate}
            </Button>
          </div>
          {summary ? <ErrorMessage error={summary} title={t.commandFailed} /> : null}

          <Field
            label={t.sourceUnit}
            kind="toggle"
            info={m.tips.sourceUnit}
            messages={[
              ...messagesAt('sourceUnit'),
              ...(guess ? [note('guess', t.guess(guess.reason))] : []),
            ]}
          >
            <SegmentedControl
              label={t.sourceUnit}
              size="sm"
              options={UNITS.map((u) => ({ value: u, label: t.units[u] }))}
              value={ref.sourceUnit}
              onValueChange={(sourceUnit) => void send({ sourceUnit }, 'sourceUnit')}
            />
          </Field>

          <InspectorGroup title={t.scaleGroup}>
            <QuantityInput
              label={t.scale}
              info={m.tips.scale}
              stepKind="scale"
              kind="scalar"
              defaultUnit={defaultUnit('scalar', part.units)}
              unitLabel="×"
              value={quantityOf(ref.scale)}
              onCommit={(q, gesture) => {
                const k = q.canonical
                // scale about the anchor: its point (X, Y) and the top (Z) stay where they are
                const pos =
                  placement !== undefined && k > 0
                    ? scaleAbout(ref.asset.bounds, placement, k, anchor)
                    : undefined
                void send(
                  pos === undefined
                    ? { scale: q.source }
                    : {
                        scale: q.source,
                        position: {
                          x: lengthSource(pos.x, part.units),
                          y: lengthSource(pos.y, part.units),
                          z: lengthSource(pos.z, part.units),
                        },
                      },
                  'scale',
                  gesture,
                )
              }}
              onCancelGesture={cancelGesture}
              messages={messagesAt('scale')}
            />
            {anchorField}
          </InspectorGroup>

          <InspectorGroup title={t.rotation}>
            {AXES.map((axis) => (
              <div key={axis} className={styles['turnRow']}>
                <QuantityInput
                  label={t.rotationAxis(axis)}
                  info={m.tips.rotation}
                  stepKind="rotation"
                  kind="angle"
                  defaultUnit={defaultUnit('angle', part.units)}
                  value={quantityOf(ref.rotation[axis])}
                  onCommit={(q, gesture) =>
                    void send({ rotation: { [axis]: q.source } }, `rotation.${axis}`, gesture)
                  }
                  onCancelGesture={cancelGesture}
                  messages={messagesAt(`rotation.${axis}`)}
                />
                <span className={styles['turnButtons']}>
                  <IconButton
                    label={t.turn(axis, -1)}
                    icon={<Icon name="rotate-ccw" />}
                    onClick={() => void send({ turn: { axis, turns: -1 } }, `rotation.${axis}`)}
                  />
                  <IconButton
                    label={t.turn(axis, 1)}
                    icon={<Icon name="rotate-cw" />}
                    onClick={() => void send({ turn: { axis, turns: 1 } }, `rotation.${axis}`)}
                  />
                </span>
              </div>
            ))}
          </InspectorGroup>

          <InspectorGroup title={t.position}>
            {AXES.map((axis) => (
              <QuantityInput
                key={axis}
                label={t.positionAxis(axis)}
                info={m.tips.position}
                stepKind="xy"
                kind="length"
                defaultUnit={defaultUnit('length', part.units)}
                value={quantityOf(ref.position[axis])}
                onCommit={(q, gesture) =>
                  void send({ position: { [axis]: q.source } }, `position.${axis}`, gesture)
                }
                onCancelGesture={cancelGesture}
                messages={messagesAt(`position.${axis}`)}
                {...(resolver ? { resolver } : {})}
              />
            ))}
          </InspectorGroup>

          <ReferenceTools part={part} reference={ref} />

          <InspectorGroup title={t.warnings}>
            <WarningList
              labels={warningLabels}
              items={warnings.map((w) => warningView(w, sizeStock))}
              empty={
                margin === undefined
                  ? t.noWarnings
                  : t.fits(displayLength(Math.max(0, margin), part.units))
              }
            />
          </InspectorGroup>
        </>
      )}
    </div>
  )
}

const zeroLength = (units: DesignPart['units']) =>
  Quantity.parse(units === 'mm' ? '0 mm' : '0"', fieldContext('length', units)).unwrap()

/**
 * Fit mode (DF5): the settings, the result and Apply / Cancel. The ghost previews the fitted
 * placement live (`referencePreview`, no command); unmounting (Cancel, Apply, the panel closing)
 * drops the preview.
 */
function ReferenceFit({
  part,
  reference: ref,
  anchorField,
  anchor,
  send,
  messagesAt,
  summary,
  onClose,
}: {
  part: DesignPart
  reference: ReferenceDTO
  anchorField: React.ReactNode
  anchor: AnchorValue
  send: (args: Record<string, unknown>, path: string | undefined) => Promise<boolean>
  messagesAt: (path: string) => FieldMessage[]
  summary: AppErrorData | undefined
  onClose: () => void
}): React.JSX.Element {
  const f = m.fit
  const setPreview = useUi((s) => s.setReferencePreview)
  const [scaleOn, setScaleOn] = useState(true)
  const [axes, setAxes] = useState<readonly FitAxis[]>(['x', 'y'])
  const [margin, setMargin] = useState(() => zeroLength(part.units))
  const [height, setHeight] = useState<FitZ>('top')
  const first = useRef<HTMLButtonElement>(null)
  const withinId = useId()
  useEffect(() => first.current?.focus(), [])

  const stock = useMemo(() => stockSizeOf(part), [part])
  const frame = useMemo(
    () =>
      part.loaded === undefined ? undefined : frameRect(part.loaded.part.frame, part.loaded.stock),
    [part],
  )
  const placement = useMemo(() => referencePlacement(ref), [ref])
  const marginMm = margin.canonical
  const preview = useMemo(
    () =>
      stock === undefined || placement === undefined
        ? undefined
        : fitPreview(
            ref.asset.bounds,
            placement,
            stock,
            {
              anchor: { u: anchor.u, v: anchor.v },
              z: height,
              margin: Math.max(0, marginMm),
              scaleTo: scaleOn ? axes : null,
            },
            frame,
          ),
    [ref, stock, frame, placement, anchor.u, anchor.v, height, marginMm, scaleOn, axes],
  )
  useEffect(() => {
    setPreview(preview?.ok ? { referenceId: ref.id, placement: preview.placement } : null)
  }, [preview, ref.id, setPreview])
  useEffect(() => () => setPreview(null), [setPreview])

  const apply = async () => {
    const ok = await send(
      {
        fit: {
          anchor: { u: anchor.u, v: anchor.v },
          z: height,
          ...(marginMm !== 0 ? { margin: margin.source } : {}),
          ...(scaleOn ? { scaleTo: FIT_AXES.filter((a) => axes.includes(a)) } : {}),
        },
      },
      'fit',
    )
    if (ok) onClose()
  }
  const toggleAxis = (a: FitAxis, on: boolean) =>
    setAxes((xs) => (on ? [...xs, a] : xs.filter((x) => x !== a)))

  return (
    <section
      className={styles['fitMode']}
      aria-label={f.region}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <h3 className={styles['groupTitle']}>{f.title}</h3>
      {summary ? <ErrorMessage error={summary} title={t.commandFailed} /> : null}
      <div className={styles['group']}>
        <TipCheckbox
          ref={first}
          tip={m.tips.scaleToFit}
          label={f.scaleToFit}
          checked={scaleOn}
          onCheckedChange={(c) => setScaleOn(c === true)}
        />
        {scaleOn ? (
          <fieldset
            className={styles['fitAxes']}
            data-help-article={tipArticle(m.tips.within)}
            aria-describedby={withinId}
          >
            <legend className={styles['fitLegend']}>
              {f.within}{' '}
              <Info label={f.aboutWithin} id={withinId} align="start">
                {m.tips.within}
              </Info>
            </legend>
            {FIT_AXES.map((a) => {
              const on = axes.includes(a)
              return (
                <Checkbox
                  key={a}
                  label={f.axes[a]}
                  aria-describedby={withinId}
                  checked={on}
                  // at least one dimension governs
                  disabled={on && axes.length === 1}
                  onCheckedChange={(c) => toggleAxis(a, c === true)}
                />
              )
            })}
          </fieldset>
        ) : null}
      </div>
      <QuantityInput
        label={f.margin}
        stepKind="xy"
        info={m.tips.margin}
        kind="length"
        defaultUnit={defaultUnit('length', part.units)}
        value={margin}
        onCommit={(q) => setMargin(q)}
        messages={messagesAt('fit.margin')}
      />
      {anchorField}
      <Field label={t.height} kind="toggle" info={m.tips.height}>
        <SegmentedControl
          label={t.height}
          size="sm"
          options={FIT_Z.map((z) => ({ value: z, label: t.heights[z] }))}
          value={height}
          onValueChange={setHeight}
        />
      </Field>
      <p className={styles['fitResult']} role="status">
        {preview === undefined
          ? null
          : preview.ok
            ? f.result(
                String(preview.placement.scale),
                sizeText(placedExtent(ref.asset.bounds, preview.placement), part.units),
              )
            : f.problems[preview.problem]}
      </p>
      {messagesAt('fit').map((e) => (
        <p key={e.id} className={styles['muted']} role="alert">
          {e.text}
        </p>
      ))}
      <LabelInfo className={styles['muted']} label={t.aboutFit} info={m.tips.fitOnce}>
        {t.fitOnce}
      </LabelInfo>
      <div className={styles['fitActions']}>
        <Button size="sm" onClick={onClose}>
          {f.cancel}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Icon name="check" />}
          disabled={preview === undefined || !preview.ok}
          onClick={() => void apply()}
        >
          {f.apply}
        </Button>
      </div>
    </section>
  )
}
