// The SVG import dialog (task U1): the options step (unit for a unitless file, how the drawing
// splits into shapes), then the report of `design.shape.import` – title, summary line, the facts
// as a two-column list (what changed the drawing as soft notes with the "i" icon), a mini flat
// outline, and "Edit shape" / "Close"; an import from an operation's shape picker says above the
// facts which operation now uses the shape (DF49). Presentational: the caller runs the import
// (`useSvgImport` in ShapeList.tsx, task U2; its entries since DF49 in ui.md#import-svg-where-it-is-looked-for-df49).
// Doc: docs/conventions/ui.md#import-report, docs/modes/design-v0.3.md#svg-import
import { useState } from 'react'
import type { DxfLayerRow } from '../../../../core/design/dxf-layers'
import type { Bounds2, Element } from '../../../../core/geometry/2d/model'
import type { DxfImportReport } from '../../../../core/import/dxf'
import type { SvgImportReport, SvgSplit, SvgUnit } from '../../../../core/import/svg'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { importMessages } from '../../messages/import'
import { shapeMessages } from '../../messages/shape'
import { infoMessages } from '../../messages/info'
import {
  Button,
  Checkbox,
  Dialog,
  ErrorMessage,
  Field,
  Icon,
  Info,
  Select,
  TruncatedText,
} from '../../ui'
import { chainPath, fitView } from '../../viewport/flat-view'
import { DxfLayerTable, type LayerCall } from './DxfLayerTable'
import styles from './ImportReportDialog.module.css'

const t = shapeMessages.importReport
const tips = importMessages.tips

/** The outline of the imported shapes for the preview (shape frame, mm). */
export interface ImportPreview {
  readonly loops: readonly { readonly elements: readonly Element[]; readonly closed: boolean }[]
  readonly bounds: Bounds2 | undefined
}

export type ImportReportStep =
  | {
      readonly kind: 'options'
      /** The chosen file's path: the dialog names it (DF48). */
      readonly path?: string
      /** An SVG's "Shapes" choice to start with; default one per top-level element. */
      readonly split?: SvgSplit
    }
  | { readonly kind: 'refused'; readonly error: AppErrorData }
  | {
      readonly kind: 'report'
      readonly report: SvgImportReport | DxfImportReport
      /** The created shapes' names, in order (the first is the one "Edit shape" selects). */
      readonly shapes: readonly string[]
      readonly preview?: ImportPreview
      /** DF49: what the import did beyond the shapes ("Profile 1 now cuts outline."). */
      readonly note?: string
      /** IM3: a DXF's layers with their suggested operations. */
      readonly layers?: readonly DxfLayerRow[]
      /** IM3: "Add operations" was used. */
      readonly added?: boolean
      /** IM4: the new parts' names (a DXF of several parts), by part id. */
      readonly parts?: Readonly<Record<string, string>>
      /** IM4: several outlines imported as one part; the choice to consider. */
      readonly partsHint?: 'layer' | 'outline'
    }

/**
 * The options step's choices; both have the polyline fit (an SVG's `<polyline>`/`<polygon>`,
 * DF220 A6), a DXF (IM2) has mm/in, a layer split and (IM4) the face, where it is seen from, the placement and the parts choice.
 */
export interface ImportOptions {
  readonly unit: SvgUnit
  readonly split: SvgSplit | 'layer'
  readonly fitPolylines?: boolean
  /** SVG: Béziers kept as curves (DF457; default off, D-se-3). */
  readonly keepCurves?: boolean
  readonly face?: DxfFace
  readonly seenFrom?: 'top' | 'bottom'
  readonly place?: 'center' | 'origin' | 'corner'
  readonly parts?: 'auto' | 'one' | 'layer' | 'outline'
}

type DxfFace = 'stock.top' | 'stock.bottom'

/** A DXF path (by its extension): the options step offers the DXF's choices. */
export const isDxfPath = (path: string | undefined): boolean => /\.dxf$/i.test(path ?? '')

export interface ImportReportDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly step: ImportReportStep
  readonly units: UnitSystem
  /** Options step: run the import with these options. */
  readonly onImport?: (options: ImportOptions) => void
  /** Report step: select the first created shape. */
  readonly onEdit?: () => void
  /** Report step of a DXF (IM3): send the checked layers' operations. */
  readonly onAddOperations?: (calls: LayerCall[]) => void
  /** The gallery shows the dialog inline. */
  readonly modal?: boolean
}

export function ImportReportDialog(props: ImportReportDialogProps): React.JSX.Element {
  const { step } = props
  const close = () => props.onOpenChange(false)
  if (step.kind === 'options') return <OptionsStep {...props} />
  if (step.kind === 'refused')
    return (
      <Dialog
        open={props.open}
        onOpenChange={props.onOpenChange}
        modal={props.modal ?? true}
        title={t.optionsTitle}
        footer={<Button onClick={close}>{t.close}</Button>}
      >
        <ErrorMessage error={step.error} message={t.refused} />
      </Dialog>
    )
  const r = step.report
  const sizeLine = r.size
    ? `${t.size(r.size.width, r.size.height, props.units)}, ${t.fromFile}`
    : r.bounds
      ? `${t.size(r.bounds.max[0] - r.bounds.min[0], r.bounds.max[1] - r.bounds.min[1], props.units)}`
      : ''
  const summary = [
    sizeLine,
    r.unitAssumed ? t.assumed(r.unit) : '',
    t.created(step.shapes.length, r.loops, r.openPaths),
  ]
    .filter((s) => s.length > 0)
    .join(' · ')
  const fitted = r.beziersFitted + r.ellipticalArcsFitted
  const skipped = t.total(r.skipped)
  const partNames = step.parts === undefined ? [] : Object.values(step.parts)
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      modal={props.modal ?? true}
      title={partNames.length > 0 ? t.newParts(partNames) : t.title(step.shapes)}
      description={summary}
      size="lg"
      footer={
        <>
          <Button onClick={close}>{t.close}</Button>
          {step.shapes.length > 0 ? (
            <Button
              variant="primary"
              icon={<Icon name="edit" />}
              onClick={() => {
                props.onEdit?.()
                close()
              }}
            >
              {t.edit(step.shapes)}
            </Button>
          ) : null}
        </>
      }
    >
      {step.note !== undefined ? <p className={styles['note']}>{step.note}</p> : null}
      {step.partsHint !== undefined ? (
        <p className={styles['note']}>{t.partsHint(step.partsHint)}</p>
      ) : null}
      <div className={styles['body']}>
        <section aria-label={t.facts}>
          <h3 className={styles['heading']}>{t.facts}</h3>
          <dl className={styles['facts']}>
            <Fact label={t.imported} value={t.byKind(r.imported)} />
            <Fact label={t.skipped} value={t.byKind(r.skipped)} note={skipped > 0} />
            <Fact label={t.fitted} value={t.fittedValue(fitted, r.maxDeviation)} />
            {!('dxf' in r) && r.beziersKept !== undefined ? (
              <Fact label={t.kept} value={String(r.beziersKept)} />
            ) : null}
            <Fact label={t.cusps} value={String(r.cornersAtCusps)} />
            <Fact label={t.micro} value={String(r.microCornersMerged)} />
            <Fact label={t.repaired} value={String(r.loopsRepaired)} note={r.loopsRepaired > 0} />
            {r.loopsDropped > 0 ? (
              <Fact label={t.dropped} value={String(r.loopsDropped)} note />
            ) : null}
            {r.gapsClosed > 0 ? <Fact label={t.gaps} value={String(r.gapsClosed)} /> : null}
            {'dxf' in r || r.polylines !== undefined ? (
              <PolylinesFact polylines={'dxf' in r ? r.dxf.polylines : r.polylines!} />
            ) : null}
            <Fact label={t.elements} value={t.elementsValue(r.lines, r.arcs)} />
          </dl>
          {r.warnings.length > 0 ? (
            <ul className={styles['warnings']}>
              {r.warnings.map((w, i) => (
                <li key={i}>
                  <Icon name="info" />
                  <span>
                    {w.message}
                    {w.element ? <span className={styles['source']}> · {w.element}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        {step.preview ? <Preview preview={step.preview} /> : null}
      </div>
      {step.layers !== undefined && step.layers.length > 0 ? (
        <DxfLayerTable
          rows={step.layers}
          {...(step.parts === undefined ? {} : { parts: step.parts })}
          added={step.added === true}
          onAdd={(calls) => props.onAddOperations?.(calls)}
        />
      ) : null}
    </Dialog>
  )
}

/** One fact; `note`: it changed the drawing (soft note, "i" icon, described as such). */
function Fact({
  label,
  value,
  note = false,
}: {
  label: string
  value: string
  note?: boolean
}): React.JSX.Element {
  return (
    <div className={styles['fact']} data-note={note ? '' : undefined}>
      <dt>
        {note ? <Icon name="info" label={t.changed} /> : null}
        {label}
      </dt>
      <dd>{value}</dd>
    </div>
  )
}

/** The file name of a path (either separator). */
const baseName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path

const PREVIEW_W = 220
const PREVIEW_H = 140

function Preview({ preview }: { preview: ImportPreview }): React.JSX.Element {
  const v = fitView(preview.bounds, PREVIEW_W, PREVIEW_H, 0.08)
  const fill = preview.loops
    .filter((l) => l.closed)
    .map((l) => chainPath(v, l.elements, true))
    .join(' ')
  return (
    <figure className={styles['preview']}>
      <svg
        viewBox={`0 0 ${PREVIEW_W} ${PREVIEW_H}`}
        width={PREVIEW_W}
        height={PREVIEW_H}
        role="img"
        aria-label={t.preview}
      >
        {fill.length > 0 ? <path className={styles['fill']} d={fill} fillRule="evenodd" /> : null}
        {preview.loops.map((l, i) => (
          <path key={i} className={styles['edge']} d={chainPath(v, l.elements, l.closed)} />
        ))}
      </svg>
    </figure>
  )
}

/** "Polylines refitted": segments → elements, max deviation (DXF; SVG polylines, DF220 A6). */
function PolylinesFact(props: {
  readonly polylines: NonNullable<SvgImportReport['polylines']>
}): React.JSX.Element {
  const p = props.polylines
  return (
    <Fact
      label={t.polylines}
      value={t.polylinesValue(p.segmentsIn, p.elementsOut, p.maxDeviation)}
    />
  )
}

function OptionsStep(props: ImportReportDialogProps): React.JSX.Element {
  const path = props.step.kind === 'options' ? props.step.path : undefined
  const dxf = isDxfPath(path)
  const [unit, setUnit] = useState<SvgUnit>(dxf ? 'mm' : 'px96')
  const [split, setSplit] = useState<SvgSplit | 'layer'>(
    dxf ? 'layer' : ((props.step.kind === 'options' ? props.step.split : undefined) ?? 'element'),
  )
  const [fit, setFit] = useState(true)
  const [keep, setKeep] = useState(true)
  const [face, setFace] = useState<DxfFace>('stock.top')
  const [seenFrom, setSeenFrom] = useState<'top' | 'bottom'>('top')
  const [place, setPlace] = useState<'center' | 'origin' | 'corner'>('center')
  const [parts, setParts] = useState<'auto' | 'one' | 'layer' | 'outline'>('auto')
  const units = dxf ? (['mm', 'in'] as const) : (['px96', 'px72', 'mm', 'in'] as const)
  const splits = dxf ? (['layer', 'file', 'loop'] as const) : (['element', 'file', 'loop'] as const)
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      modal={props.modal ?? true}
      title={dxf ? t.optionsTitleDxf : t.optionsTitle}
      description={dxf ? t.optionsDescriptionDxf : t.optionsDescription}
      // DF516 (UX report C21): the sentence behind the title's (i), not on screen
      about={{ label: t.optionsAbout, more: { article: 'import', anchor: 'svg-and-dxf-options' } }}
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t.cancel}</Button>
          <Button
            variant="primary"
            icon={<Icon name="shape-import" />}
            onClick={() =>
              props.onImport?.({
                unit,
                split,
                fitPolylines: fit,
                ...(dxf ? { face, seenFrom, place, parts } : { keepCurves: keep }),
              })
            }
          >
            {t.import}
          </Button>
        </>
      }
    >
      <div className={styles['options']}>
        {path !== undefined ? (
          <p className={styles['file']}>
            <span className={styles['fileLabel']}>{t.file}</span>
            <TruncatedText className={styles['fileName']} full={path}>
              {baseName(path)}
            </TruncatedText>
          </p>
        ) : null}
        <Field label={t.unit} info={tips.unit}>
          <Select
            id="svg-import-unit"
            options={units.map((u) => ({ value: u, label: t.units[u] }))}
            value={unit}
            onValueChange={setUnit}
          />
        </Field>
        <Field label={t.split} info={tips.split}>
          <Select
            id="svg-import-split"
            options={splits.map((s) => ({ value: s, label: t.splits[s] }))}
            value={split}
            onValueChange={setSplit}
          />
        </Field>
        <div className={styles['check']} data-help-article={tips.fitPolylines.more.article}>
          <Checkbox
            id="dxf-import-fit"
            label={t.fitPolylines}
            checked={fit}
            aria-describedby="dxf-import-fit-tip"
            onCheckedChange={(c) => setFit(c === true)}
          />
          <Info id="dxf-import-fit-tip" label={infoMessages.about(t.fitPolylines)} align="start">
            {tips.fitPolylines}
          </Info>
        </div>
        {dxf ? null : (
          <div className={styles['check']} data-help-article={tips.keepCurves.more.article}>
            <Checkbox
              id="svg-import-keep-curves"
              label={t.keepCurves}
              checked={keep}
              aria-describedby="svg-import-keep-curves-tip"
              onCheckedChange={(c) => setKeep(c === true)}
            />
            <Info
              id="svg-import-keep-curves-tip"
              label={infoMessages.about(t.keepCurves)}
              align="start"
            >
              {tips.keepCurves}
            </Info>
          </div>
        )}
        {dxf ? (
          <>
            <Field label={t.face} info={tips.face}>
              <Select
                id="dxf-import-face"
                options={(['stock.top', 'stock.bottom'] as const).map((f) => ({
                  value: f,
                  label: t.faces[f],
                }))}
                value={face}
                onValueChange={setFace}
              />
            </Field>
            <Field label={t.seenFrom} info={tips.seenFrom}>
              <Select
                id="dxf-import-seen"
                options={(['top', 'bottom'] as const).map((f) => ({
                  value: f,
                  label: t.seenFroms[f],
                }))}
                value={seenFrom}
                onValueChange={setSeenFrom}
              />
            </Field>
            <Field label={t.place} info={tips.place}>
              <Select
                id="dxf-import-place"
                options={(['center', 'origin', 'corner'] as const).map((p) => ({
                  value: p,
                  label: t.places[p],
                }))}
                value={place}
                onValueChange={setPlace}
              />
            </Field>
            <Field label={t.parts} info={tips.parts}>
              <Select
                id="dxf-import-parts"
                options={(['auto', 'one', 'layer', 'outline'] as const).map((p) => ({
                  value: p,
                  label: t.partsChoices[p],
                }))}
                value={parts}
                onValueChange={setParts}
              />
            </Field>
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
