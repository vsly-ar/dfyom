// The model import (v0.6 IM9, docs/modes/import.md#ui): an STL imports at once as the part's
// reference (fitted centre + top, as the Reference panel always did); a STEP opens the model
// dialog. It reads the file's bodies first (`design.reference.import { preview: true }`, nothing
// written), then offers which bodies, the orientation (as in the file, lay flat, an axis up), a
// turn about Z, "this part" or "new parts, one per body" (default with several bodies), the
// stock (UX audit 3 H1: kept, or sized to the model with a margin; new parts always are) and its
// thickness, and imports them in one undo step. A reference-first start (`fresh`: the part was
// made for this file) asks the same once for an STL too, with its unit, the stock sized to the
// model by default. A size rare for the unit and a model on its edge are said beside their field,
// with a button that sets it (DF1615). "Import and recreate…" (primary, UX audit 3 M9) goes on
// to Recreate operations… (RecreateOperationsDialog) of the first new reference; "Import" only
// imports. Either way the Reference panel shows the first new reference (in its new part); there
// is no "Imported" step.
// Doc: docs/modes/import.md#bodies-parts-and-orientation, docs/modes/reference-model.md#stock-to-model,
// docs/conventions/ui.md#import-files-v06-im9
import { useRef, useState } from 'react'
import { centredFit, stockForModel } from '../../../../core/design/model-stock'
import { outlineMargin } from '../../../../core/design/outline-margin'
import {
  orientedSize,
  standsOnEdge,
  ORIENTATIONS,
  Z_TURNS,
  type Orientation,
  type ZTurn,
} from '../../../../core/design/reference-orient'
import {
  likelierUnit,
  UNIT_MM,
  type ReferenceWarning,
  type StockSize,
} from '../../../../core/design/reference'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { importMessages } from '../../messages/import'
import { useCancelGesture } from '../../shell/hooks'
import { useUi } from '../../shell/ShellContext'
import { designTip } from '../../messages/design-help'
import { infoMessages } from '../../messages/info'
import {
  Button,
  Checkbox,
  Dialog,
  ErrorMessage,
  Field,
  FieldInput,
  Icon,
  Info,
  LabelInfo,
  Select,
} from '../../ui'
import styles from './ImportReportDialog.module.css'
import type { DesignPart } from './model'
import { RecreateOperationsDialog } from './RecreateOperationsDialog'
import { Doubt } from './Doubt'
import { importFrame, stockSizeOf } from './reference-view'
import type { Box } from '../../../../core/design/stl'
import { useCommand } from './useDesign'

const t = importMessages.model
const tips = importMessages.tips

/** A STEP path (by its extension): the model dialog; else an STL imports at once. */
export const isStepFile = (path: string): boolean => /\.(step|stp)$/i.test(path)

/** The file name of a path (either separator). */
export const fileName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path
const stem = (path: string) => fileName(path).replace(/\.[^.]+$/, '')

/** One body of the file as `design.reference.import` lists it. */
export interface BodyRow {
  readonly name: string
  readonly triangles: number
  /** mm as in the file (an STL: its own numbers, read in `ModelOptions.unit`). */
  readonly size: readonly number[]
  /** A STEP: the low corner of its box in the file (mm). */
  readonly min?: readonly number[]
  /** Laid flat (X the longer side), and before the automatic quarter turn. */
  readonly flatSize?: readonly number[]
  readonly flatBase?: readonly number[]
  readonly referenceId?: string
}

/** What the model dialog reads first (`preview`). */
export interface ModelPreview {
  readonly bodies: readonly BodyRow[]
  /** An STL (the reference-first start): one body, in a unit the file does not say. */
  readonly stl: boolean
  /** The part was made for this file (reference-first start): stock to model by default. */
  readonly fresh: boolean
  /** The default margin per side of a stock sized to the model (mm). */
  readonly margin: number
  /** An STL: the unit `preview` guessed. */
  readonly unit: 'mm' | 'inch'
  /** The part's stock (mm), if it loads. */
  readonly stock: StockSize | undefined
  /** The part has no operations, shapes or features: a model it does not fit sizes it (H2). */
  readonly empty: boolean
}

/** One imported reference: where it went (the panel and Recreate operations…). */
export interface ImportedReference {
  readonly referenceId: string
  readonly partId: string
  readonly name: string
  readonly partName: string
}

/** The model dialog's choices. */
export interface ModelOptions {
  readonly bodies: readonly string[]
  readonly orientation: Orientation
  readonly turnZ: ZTurn | 'auto'
  readonly into: 'part' | 'parts'
  /** Several bodies into this part: each fitted on its own, or as one group (DF1286). */
  readonly fitAs?: 'each' | 'group'
  /** This part's stock: kept, or sized to the model (new parts always are). */
  readonly stock: 'keep' | 'model'
  /** As typed; empty or the default = the default margin. */
  readonly margin: string
  /** As typed; empty = the body's height. */
  readonly thickness: string
  /** An STL's unit. */
  readonly unit?: 'mm' | 'inch'
}

/** A bare number is mm; anything else goes as typed (a unit, a formula). */
const lengthArg = (typed: string) => (/^\d+(\.\d+)?$/.test(typed) ? `${typed} mm` : typed)

/** Whether the choices size a stock to the model (new parts, or this part's "Size to model"). */
export const sizesStock = (o: Pick<ModelOptions, 'into' | 'stock'>): boolean =>
  o.into === 'parts' || o.stock === 'model'

/** Whether "Fit to stock" is asked: several bodies into this part, not laid flat (DF1286). */
export const asksFitAs = (o: Pick<ModelOptions, 'bodies' | 'into' | 'orientation'>): boolean =>
  o.bodies.length > 1 && o.into === 'part' && o.orientation !== 'layFlat'

/** Whether the bodies are fitted as one group. */
const grouped = (o: Pick<ModelOptions, 'bodies' | 'into' | 'orientation' | 'fitAs'>): boolean =>
  o.fitAs === 'group' && asksFitAs(o)

/** The import's arguments for the choices (defaults left out, so the stored options stay short). */
export function modelImportArgs(
  partId: string,
  path: string,
  preview: Pick<ModelPreview, 'bodies' | 'stl' | 'margin' | 'unit'>,
  o: ModelOptions,
): Record<string, unknown> {
  const thickness = o.thickness.trim()
  const margin = o.margin.trim()
  const sizing = sizesStock(o)
  return {
    partId,
    path,
    ...(o.orientation === 'file' ? {} : { orientation: o.orientation }),
    ...(o.turnZ === 'auto' ? {} : { turnZ: o.turnZ }),
    ...(preview.stl
      ? { sourceUnit: o.unit ?? preview.unit }
      : {
          ...(o.bodies.length === preview.bodies.length ? {} : { bodies: o.bodies }),
          ...(o.into === 'parts' ? { asParts: true } : {}),
          ...(grouped(o) ? { asGroup: true } : {}),
        }),
    ...(o.into === 'part' && o.stock === 'model' ? { sizeStock: true } : {}),
    ...(sizing && margin.length > 0 && Number(margin) !== preview.margin
      ? { fit: { margin: lengthArg(margin) } }
      : {}),
    ...(sizing && thickness.length > 0 ? { thickness: lengthArg(thickness) } : {}),
  }
}

/**
 * The chosen bodies' size on the stock (mm, the largest per axis; as one group their common box),
 * for the stock read-out; `undefined` when it cannot be told before the import (lay flat on a preview without its sizes).
 */
export function modelExtent(
  preview: Pick<ModelPreview, 'bodies' | 'stl'>,
  o: Pick<ModelOptions, 'bodies' | 'orientation' | 'turnZ' | 'unit' | 'into' | 'fitAs'>,
): { x: number; y: number; z: number } | undefined {
  if (grouped(o)) {
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const b of preview.bodies) {
      if (!o.bodies.includes(b.name)) continue
      if (b.min === undefined) return undefined
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i]!, b.min[i]!)
        hi[i] = Math.max(hi[i]!, b.min[i]! + b.size[i]!)
      }
    }
    const size = hi.map((v, i) => v - lo[i]!)
    const e = orientedSize({ size }, o.orientation, o.turnZ === 'auto' ? undefined : o.turnZ)
    return e === undefined ? undefined : { x: e[0], y: e[1], z: e[2] }
  }
  const k = preview.stl ? UNIT_MM[o.unit ?? 'mm'] : 1
  let e: { x: number; y: number; z: number } | undefined
  for (const b of preview.bodies) {
    if (!o.bodies.includes(b.name)) continue
    const v = orientedSize(b, o.orientation, o.turnZ === 'auto' ? undefined : o.turnZ)
    if (v === undefined) return undefined
    const [x = 0, y = 0, z = 0] = v
    e = {
      x: Math.max(e?.x ?? 0, x * k),
      y: Math.max(e?.y ?? 0, y * k),
      z: Math.max(e?.z ?? 0, z * k),
    }
  }
  return e
}

/** DF1615: the unit the STL is more likely in than the chosen one, if any. */
export function likelierModelUnit(
  preview: Pick<ModelPreview, 'bodies' | 'stl'>,
  unit: 'mm' | 'inch',
): 'mm' | 'inch' | undefined {
  const [x = 0, y = 0, z = 0] = preview.bodies[0]?.size ?? []
  return preview.stl ? likelierUnit({ x, y, z }, unit) : undefined
}

/** DF1615: whether a chosen body stands on its edge as the file has it. */
export const modelStands = (
  preview: Pick<ModelPreview, 'bodies'>,
  o: Pick<ModelOptions, 'bodies' | 'orientation'>,
): boolean =>
  o.orientation === 'file' &&
  preview.bodies.some(
    (b) => o.bodies.includes(b.name) && standsOnEdge(b.size[2] ?? 0, b.flatSize?.[2] ?? 0),
  )

/** The stock a "Size to model" makes (mm), or undefined while the inputs are not numbers. */
export function modelStock(
  extent: { x: number; y: number; z: number } | undefined,
  margin: string,
  thickness: string,
  defaultMargin: number,
): StockSize | undefined {
  if (extent === undefined) return undefined
  const m = margin.trim() === '' ? defaultMargin : Number(margin)
  const t = thickness.trim() === '' ? undefined : Number(thickness)
  if (!Number.isFinite(m) || m < 0 || (t !== undefined && !(t > 0))) return undefined
  return stockForModel(extent, m, t)
}

type State =
  | { readonly kind: 'closed' }
  | { readonly kind: 'reading'; readonly path: string }
  | { readonly kind: 'options'; readonly path: string; readonly preview: ModelPreview }
  | { readonly kind: 'importing'; readonly path: string; readonly preview: ModelPreview }
  | { readonly kind: 'refused'; readonly path: string; readonly error: AppErrorData }
  | { readonly kind: 'recreate'; readonly ref: ImportedReference }

interface ImportReply {
  readonly referenceId?: string
  readonly referenceIds?: readonly string[]
  readonly partIds?: readonly string[]
  readonly bodies?: readonly BodyRow[]
  readonly sourceUnit?: 'mm' | 'inch'
  readonly margin?: number
  /** The first reference's part stock and placed box (mm). */
  readonly stock?: StockSize
  readonly placed?: Box
  readonly warnings?: readonly ReferenceWarning[]
}

/** The model import flow of `part` (File › Import…, a drop, the Reference panel). */
export function useModelImport(part: DesignPart): {
  /**
   * `fresh`: the part was made for this file (reference-first start, UX audit 3 H1); `gesture`
   * made it, and a cancel before the import undoes it (DF593).
   */
  start: (path: string, opts?: { readonly fresh?: boolean; readonly gesture?: string }) => void
  /** Recreate operations… of an existing reference (the Reference panel). */
  recreate: (ref: ImportedReference) => void
  dialog: React.JSX.Element | null
} {
  const call = useCommand()
  const openPanel = useUi((s) => s.openReferencePanel)
  const setNotes = useUi((s) => s.setReferenceNotes)
  const setDesignPart = useUi((s) => s.setDesignPart)
  const focus = useUi((s) => s.focusViewport)
  const [state, setState] = useState<State>({ kind: 'closed' })
  const close = () => setState({ kind: 'closed' })
  // DF593: the fresh part's gesture until the import keeps the part; a cancel undoes it
  const cancelGesture = useCancelGesture()
  const madePart = useRef<string | undefined>(undefined)
  const cancel = () => {
    const gesture = madePart.current
    madePart.current = undefined
    close()
    if (gesture !== undefined) void cancelGesture(gesture)
  }

  /**
   * Shows the first new reference in the panel (in its new part) and frames the view on it and
   * its stock (UX audit 3 H2).
   */
  const show = (refs: readonly ImportedReference[], v: ImportReply) => {
    const notes = v.warnings ?? []
    const first = refs[0]
    if (first === undefined) return
    const frame = importFrame(v.stock, v.placed)
    if (frame !== undefined) focus(frame)
    if (first.partId !== part.dto.id) setDesignPart(first.partId)
    for (const r of refs)
      setNotes(
        r.referenceId,
        notes.filter((w) => w.referenceId === r.referenceId),
      )
    openPanel(first.referenceId)
  }

  const start = (
    path: string,
    opts: { readonly fresh?: boolean; readonly gesture?: string } = {},
  ) =>
    void (async () => {
      const fresh = opts.fresh === true
      madePart.current = opts.gesture
      if (!isStepFile(path) && !fresh) {
        // an STL: at once, as the Reference panel's import
        setState({ kind: 'reading', path })
        const r = await call('design.reference.import', { partId: part.dto.id, path })
        if (!r.ok) return setState({ kind: 'refused', path, error: r.error })
        const v = r.value as ImportReply
        close()
        show(
          [
            {
              referenceId: v.referenceId!,
              partId: part.dto.id,
              name: stem(path),
              partName: part.dto.name,
            },
          ],
          v,
        )
        return
      }
      setState({ kind: 'reading', path })
      const r = await call('design.reference.import', {
        partId: part.dto.id,
        path,
        preview: true,
      })
      if (!r.ok) return setState({ kind: 'refused', path, error: r.error })
      const v = r.value as ImportReply
      setState({
        kind: 'options',
        path,
        preview: {
          bodies: v.bodies ?? [],
          stl: !isStepFile(path),
          fresh,
          margin: v.margin ?? outlineMargin(part.units),
          // a fresh part's stock says nothing about the file's unit
          unit: fresh ? 'mm' : (v.sourceUnit ?? 'mm'),
          stock: stockSizeOf(part),
          empty:
            part.dto.operations.length === 0 &&
            (part.dto.shapes ?? []).length === 0 &&
            (part.dto.features ?? []).length === 0,
        },
      })
    })()

  /** Imports; with `recreate` (the primary "Import and recreate…", M9) Recreate follows. */
  const run = async (path: string, preview: ModelPreview, o: ModelOptions, recreate: boolean) => {
    setState({ kind: 'importing', path, preview })
    const r = await call('design.reference.import', modelImportArgs(part.dto.id, path, preview, o))
    if (!r.ok) return setState({ kind: 'refused', path, error: r.error })
    // the import keeps the fresh part (one undo step after it)
    madePart.current = undefined
    const v = r.value as ImportReply
    const single = preview.stl || preview.bodies.length === 1
    const refs = preview.stl
      ? [
          {
            referenceId: v.referenceId!,
            partId: part.dto.id,
            name: stem(path),
            partName: part.dto.name,
          },
        ]
      : (v.bodies ?? [])
          .filter((b) => b.referenceId !== undefined)
          .map((b, i): ImportedReference => {
            const partId = v.partIds?.[i] ?? part.dto.id
            return {
              referenceId: b.referenceId!,
              partId,
              name: single ? stem(path) : b.name,
              // a body's own part, also when it is the open part renamed (empty before, DF223)
              partName: v.partIds?.[i] === undefined ? part.dto.name : single ? stem(path) : b.name,
            }
          })
    const first = refs[0]
    if (recreate && first !== undefined) setState({ kind: 'recreate', ref: first })
    else close()
    show(refs, v)
  }

  let dialog: React.JSX.Element | null = null
  if (state.kind === 'recreate')
    dialog = (
      <RecreateOperationsDialog
        partId={state.ref.partId}
        referenceId={state.ref.referenceId}
        name={state.ref.name}
        onClose={close}
      />
    )
  else if (state.kind !== 'closed')
    dialog = (
      <ModelImportDialog
        step={state}
        onClose={cancel}
        onImport={(o, recreate) => {
          if (state.kind === 'options') void run(state.path, state.preview, o, recreate)
        }}
      />
    )
  return {
    start,
    recreate: (ref) => setState({ kind: 'recreate', ref }),
    dialog,
  }
}

/** The model dialog's steps (presentational; `useModelImport` runs it). */
export type ModelImportStep = Exclude<State, { kind: 'closed' } | { kind: 'recreate' }>

export function ModelImportDialog({
  step,
  onClose,
  onImport,
  modal = true,
}: {
  step: ModelImportStep
  onClose: () => void
  /** `recreate`: "Import and recreate…" (Recreate operations… follows). */
  onImport: (o: ModelOptions, recreate: boolean) => void
  /** The gallery shows the dialog inline. */
  modal?: boolean
}): React.JSX.Element {
  const name = fileName(step.path)
  const common = {
    open: true,
    modal,
    onOpenChange: (o: boolean) => {
      if (!o) onClose()
    },
  }
  if (step.kind === 'reading')
    return (
      <Dialog
        {...common}
        title={t.title(name)}
        footer={<Button onClick={onClose}>{t.cancel}</Button>}
      >
        <p className={styles['note']} role="status">
          {t.reading}
        </p>
      </Dialog>
    )
  if (step.kind === 'refused')
    return (
      <Dialog
        {...common}
        title={t.title(name)}
        footer={<Button onClick={onClose}>{t.close}</Button>}
      >
        <ErrorMessage error={step.error} message={t.refused} />
      </Dialog>
    )
  return (
    <OptionsStep step={step} common={common} name={name} onClose={onClose} onImport={onImport} />
  )
}

function OptionsStep({
  step,
  common,
  name,
  onClose,
  onImport,
}: {
  step: Extract<ModelImportStep, { kind: 'options' | 'importing' }>
  common: { open: boolean; modal: boolean; onOpenChange: (o: boolean) => void }
  name: string
  onClose: () => void
  onImport: (o: ModelOptions, recreate: boolean) => void
}): React.JSX.Element {
  const { preview } = step
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(preview.bodies.map((b) => b.name)),
  )
  const [orientation, setOrientation] = useState<Orientation>('file')
  const [turnZ, setTurnZ] = useState<ZTurn | 'auto'>('auto')
  const [into, setInto] = useState<'part' | 'parts'>(
    !preview.stl && preview.bodies.length > 1 ? 'parts' : 'part',
  )
  const [fitAs, setFitAs] = useState<'each' | 'group'>('each')
  // UX audit 3 H2: an empty part the model does not fit sizes its stock to it by default
  const [stock, setStock] = useState<'keep' | 'model'>(() => {
    if (preview.fresh) return 'model'
    if (!preview.empty || preview.stock === undefined) return 'keep'
    const e = modelExtent(preview, {
      bodies: preview.bodies.map((b) => b.name),
      orientation: 'file',
      turnZ: 'auto',
      into: 'part',
      unit: preview.unit,
    })
    return e !== undefined && !centredFit(e, preview.stock).fits ? 'model' : 'keep'
  })
  const [margin, setMargin] = useState(String(preview.margin))
  const [thickness, setThickness] = useState('')
  const [unit, setUnit] = useState<'mm' | 'inch'>(preview.unit)
  const busy = step.kind === 'importing'
  const toggle = (body: string, on: boolean) =>
    setChosen((s) => {
      const n = new Set(s)
      if (on) n.add(body)
      else n.delete(body)
      return n
    })
  const options: ModelOptions = {
    bodies: preview.bodies.map((b) => b.name).filter((b) => chosen.has(b)),
    orientation,
    turnZ,
    into,
    fitAs,
    stock,
    margin,
    thickness,
    ...(preview.stl ? { unit } : {}),
  }
  const likelier = likelierModelUnit(preview, unit)
  const stands = modelStands(preview, options)
  const sizing = sizesStock(options)
  const extent = modelExtent(preview, options)
  // one stock to show: this part's (several bodies as new parts each get their own)
  const sized =
    sizing && (into === 'part' || options.bodies.length === 1)
      ? modelStock(extent, margin, thickness, preview.margin)
      : undefined
  // whether the model fits its stock, centred: this part's (UX audit 3 H2), or the one sized to it
  // with a thickness or a margin of the user's own (DF1610)
  const on = sizing
    ? modelStock(extent, margin, thickness, preview.margin)
    : into === 'part'
      ? preview.stock
      : undefined
  const fit = extent === undefined || on === undefined ? undefined : centredFit(extent, on)
  const out = fit !== undefined && !fit.fits
  return (
    <Dialog
      {...common}
      title={t.title(name)}
      description={t.description}
      about={{ label: t.about, more: { article: 'import', anchor: 'models' } }}
      footer={
        <>
          {chosen.size === 0 ? <span className={styles['source']}>{t.noBody}</span> : null}
          <Button onClick={onClose}>{t.cancel}</Button>
          <Button
            icon={<Icon name="import" />}
            disabled={busy || chosen.size === 0}
            onClick={() => onImport(options, false)}
          >
            {t.import}
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="add" />}
            disabled={busy || chosen.size === 0}
            onClick={() => onImport(options, true)}
          >
            {busy ? t.importing : t.importRecreate}
          </Button>
        </>
      }
    >
      <div className={styles['options']}>
        <section aria-label={t.bodies}>
          <h3 className={styles['heading']}>
            {t.bodies}
            <Info label={infoMessages.about(t.bodies)} align="start">
              {tips.bodies}
            </Info>
          </h3>
          <ul className={styles['bodies']}>
            {preview.bodies.map((b, i) => (
              <li key={b.name}>
                <Checkbox
                  id={`model-body-${i}`}
                  label={t.body(b.name)}
                  checked={chosen.has(b.name)}
                  disabled={busy || preview.stl}
                  onCheckedChange={(c) => toggle(b.name, c === true)}
                />
                <span className={styles['source']}>
                  {preview.stl
                    ? t.bodySizeIn(b.size, unit, b.triangles)
                    : t.bodySize(b.size, b.triangles)}
                </span>
              </li>
            ))}
          </ul>
        </section>
        {preview.stl ? (
          <Field label={t.unit} info={tips.modelUnit}>
            <Select
              id="model-unit"
              options={(['mm', 'inch'] as const).map((u) => ({ value: u, label: t.units[u] }))}
              value={unit}
              onValueChange={setUnit}
            />
          </Field>
        ) : null}
        {likelier === undefined ? null : (
          <Doubt doubt={t.doubts.unit(unit)} disabled={busy} onFix={() => setUnit(likelier)} />
        )}
        <Field label={t.orientation} info={tips.orientation}>
          <Select
            id="model-orientation"
            options={ORIENTATIONS.map((o) => ({ value: o, label: t.orientations[o] }))}
            value={orientation}
            onValueChange={setOrientation}
          />
        </Field>
        {stands ? (
          <Doubt doubt={t.doubts.stands} disabled={busy} onFix={() => setOrientation('layFlat')} />
        ) : null}
        <Field label={t.turnZ} info={tips.turnZ}>
          <Select
            id="model-turn"
            options={[
              { value: 'auto', label: t.turnAuto },
              ...Z_TURNS.map((z) => ({ value: String(z), label: t.turns(z) })),
            ]}
            value={String(turnZ)}
            onValueChange={(v) => setTurnZ(v === 'auto' ? 'auto' : (Number(v) as ZTurn))}
          />
        </Field>
        {preview.stl ? null : (
          <Field label={t.into} info={tips.into}>
            <Select
              id="model-into"
              options={(['part', 'parts'] as const).map((p) => ({
                value: p,
                label: t.intos[p],
              }))}
              value={into}
              onValueChange={setInto}
            />
          </Field>
        )}
        {asksFitAs(options) ? (
          <Field label={t.fitAs} info={tips.fitAs}>
            <Select
              id="model-fit-as"
              options={(['each', 'group'] as const).map((f) => ({ value: f, label: t.fitsAs[f] }))}
              value={fitAs}
              onValueChange={setFitAs}
            />
          </Field>
        ) : null}
        {into === 'part' ? (
          <Field label={t.stock} info={tips.stock}>
            <Select
              id="model-stock"
              options={[
                { value: 'model', label: t.stocks.model },
                {
                  value: 'keep',
                  label:
                    preview.stock === undefined ? t.stocks.keepAny : t.stocks.keep(preview.stock),
                },
              ]}
              value={stock}
              onValueChange={setStock}
            />
          </Field>
        ) : null}
        {sizing ? (
          <>
            <Field label={t.margin} info={tips.margin}>
              <FieldInput
                id="model-margin"
                value={margin}
                unit="mm"
                onChange={(e) => setMargin(e.target.value)}
              />
            </Field>
            <Field label={t.thickness} info={tips.thickness}>
              <FieldInput
                id="model-thickness"
                value={thickness}
                unit="mm"
                placeholder="–"
                onChange={(e) => setThickness(e.target.value)}
              />
            </Field>
          </>
        ) : null}
        {sized === undefined && fit === undefined ? null : (
          <p className={styles['source']} role="status" data-testid="model-stock-readout">
            {sized !== undefined ? t.sizedStock(sized) : null}
            {sized !== undefined && out ? ' · ' : null}
            {out ? (
              <LabelInfo
                as="span"
                className={styles['cutsInto']}
                label={t.outside}
                info={designTip('import', t.outsideHint)}
              >
                <Icon name="warning" /> {t.sticksOut(fit.over)}
              </LabelInfo>
            ) : sizing ? null : (
              t.fits(Math.max(0, fit!.margin))
            )}
          </p>
        )}
      </div>
    </Dialog>
  )
}
