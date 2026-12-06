// The model import (v0.6 IM9, docs/modes/import.md#ui): an STL imports at once as the part's
// reference (fitted centre + top, as the Reference panel always did); a STEP opens the model
// dialog. It reads the file's bodies first (`design.reference.import { preview: true }`, nothing
// written), then offers which bodies, the orientation (as in the file, lay flat, an axis up), a
// turn about Z, "this part" or "new parts, one per body" (default with several bodies) and the
// new parts' stock thickness, and imports them in one undo step. The last step lists the
// references with "Recreate operations…" (RecreateOperationsDialog). The Reference panel shows
// the first new reference (in its new part).
// Doc: docs/modes/import.md#bodies-parts-and-orientation, docs/conventions/ui.md#import-files-v06-im9
import { useState } from 'react'
import {
  ORIENTATIONS,
  Z_TURNS,
  type Orientation,
  type ZTurn,
} from '../../../../core/design/reference-orient'
import type { ReferenceWarning } from '../../../../core/design/reference'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { importMessages } from '../../messages/import'
import { useUi } from '../../shell/ShellContext'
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
  Select,
} from '../../ui'
import styles from './ImportReportDialog.module.css'
import type { DesignPart } from './model'
import { RecreateOperationsDialog } from './RecreateOperationsDialog'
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
  readonly size: readonly number[]
  readonly referenceId?: string
}

/** One imported reference: where it went (the done step and Recreate operations…). */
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
  /** As typed; empty = the body's height. */
  readonly thickness: string
}

/** The import's arguments for the choices (defaults left out, so the stored options stay short). */
export function modelImportArgs(
  partId: string,
  path: string,
  all: readonly BodyRow[],
  o: ModelOptions,
): Record<string, unknown> {
  const thickness = o.thickness.trim()
  return {
    partId,
    path,
    ...(o.bodies.length === all.length ? {} : { bodies: o.bodies }),
    ...(o.orientation === 'file' ? {} : { orientation: o.orientation }),
    ...(o.turnZ === 'auto' ? {} : { turnZ: o.turnZ }),
    ...(o.into === 'parts' ? { asParts: true } : {}),
    ...(o.into === 'parts' && thickness.length > 0
      ? { thickness: /^\d+(\.\d+)?$/.test(thickness) ? `${thickness} mm` : thickness }
      : {}),
  }
}

type State =
  | { readonly kind: 'closed' }
  | { readonly kind: 'reading'; readonly path: string }
  | { readonly kind: 'options'; readonly path: string; readonly bodies: readonly BodyRow[] }
  | {
      readonly kind: 'importing'
      readonly path: string
      readonly bodies: readonly BodyRow[]
    }
  | { readonly kind: 'refused'; readonly path: string; readonly error: AppErrorData }
  | { readonly kind: 'done'; readonly path: string; readonly refs: readonly ImportedReference[] }
  | {
      readonly kind: 'recreate'
      readonly path: string
      readonly refs: readonly ImportedReference[]
      readonly ref: ImportedReference
    }

interface ImportReply {
  readonly referenceId?: string
  readonly referenceIds?: readonly string[]
  readonly partIds?: readonly string[]
  readonly bodies?: readonly BodyRow[]
  readonly warnings?: readonly ReferenceWarning[]
}

/** The model import flow of `part` (File › Import…, a drop, the Reference panel). */
export function useModelImport(part: DesignPart): {
  start: (path: string) => void
  /** Recreate operations… of an existing reference (the Reference panel). */
  recreate: (ref: ImportedReference) => void
  dialog: React.JSX.Element | null
} {
  const call = useCommand()
  const openPanel = useUi((s) => s.openReferencePanel)
  const setNotes = useUi((s) => s.setReferenceNotes)
  const setDesignPart = useUi((s) => s.setDesignPart)
  const [state, setState] = useState<State>({ kind: 'closed' })
  const close = () => setState({ kind: 'closed' })

  /** Shows the first new reference in the panel (in its new part). */
  const show = (refs: readonly ImportedReference[], notes: readonly ReferenceWarning[]) => {
    const first = refs[0]
    if (first === undefined) return
    if (first.partId !== part.dto.id) setDesignPart(first.partId)
    for (const r of refs)
      setNotes(
        r.referenceId,
        notes.filter((w) => w.referenceId === r.referenceId),
      )
    openPanel(first.referenceId)
  }

  const start = (path: string) =>
    void (async () => {
      if (!isStepFile(path)) {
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
          v.warnings ?? [],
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
      setState({ kind: 'options', path, bodies: (r.value as ImportReply).bodies ?? [] })
    })()

  const run = async (path: string, bodies: readonly BodyRow[], o: ModelOptions) => {
    setState({ kind: 'importing', path, bodies })
    const r = await call('design.reference.import', modelImportArgs(part.dto.id, path, bodies, o))
    if (!r.ok) return setState({ kind: 'refused', path, error: r.error })
    const v = r.value as ImportReply
    const single = bodies.length === 1
    const named = (v.bodies ?? []).filter((b) => b.referenceId !== undefined)
    const refs = named.map((b, i): ImportedReference => {
      const partId = v.partIds?.[i] ?? part.dto.id
      return {
        referenceId: b.referenceId!,
        partId,
        name: single ? stem(path) : b.name,
        // a body's own part, also when it is the open part renamed (empty before, DF223)
        partName: v.partIds?.[i] === undefined ? part.dto.name : single ? stem(path) : b.name,
      }
    })
    setState({ kind: 'done', path, refs })
    show(refs, v.warnings ?? [])
  }

  let dialog: React.JSX.Element | null = null
  if (state.kind === 'recreate')
    dialog = (
      <RecreateOperationsDialog
        partId={state.ref.partId}
        referenceId={state.ref.referenceId}
        name={state.ref.name}
        onClose={() => (state.refs.length > 1 ? setState({ ...state, kind: 'done' }) : close())}
      />
    )
  else if (state.kind !== 'closed')
    dialog = (
      <ModelImportDialog
        step={state}
        onClose={close}
        onImport={(o) => {
          if (state.kind === 'options') void run(state.path, state.bodies, o)
        }}
        onRecreate={(ref) => {
          if (state.kind === 'done')
            setState({ kind: 'recreate', path: state.path, refs: state.refs, ref })
        }}
      />
    )
  return {
    start,
    recreate: (ref) => setState({ kind: 'recreate', path: '', refs: [ref], ref }),
    dialog,
  }
}

/** The model dialog's steps (presentational; `useModelImport` runs it). */
export type ModelImportStep = Exclude<State, { kind: 'closed' } | { kind: 'recreate' }>

export function ModelImportDialog({
  step,
  onClose,
  onImport,
  onRecreate,
  modal = true,
}: {
  step: ModelImportStep
  onClose: () => void
  onImport: (o: ModelOptions) => void
  onRecreate: (ref: ImportedReference) => void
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
  if (step.kind === 'done')
    return (
      <Dialog
        {...common}
        title={t.done(step.refs.length)}
        description={t.doneDescription}
        footer={
          <>
            <Button onClick={onClose}>{t.close}</Button>
            {step.refs.length === 1 ? (
              <Button
                variant="primary"
                icon={<Icon name="add" />}
                onClick={() => onRecreate(step.refs[0]!)}
              >
                {t.recreate}
              </Button>
            ) : null}
          </>
        }
      >
        <ul className={styles['bodies']}>
          {step.refs.map((r) => (
            <li key={r.referenceId}>
              <Icon name="reference" />
              <span>{r.name}</span>
              <span className={styles['source']}>{t.inPart(r.partName)}</span>
              {step.refs.length > 1 ? (
                <Button size="sm" onClick={() => onRecreate(r)}>
                  {t.recreateOf(r.name)}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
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
  onImport: (o: ModelOptions) => void
}): React.JSX.Element {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(step.bodies.map((b) => b.name)),
  )
  const [orientation, setOrientation] = useState<Orientation>('file')
  const [turnZ, setTurnZ] = useState<ZTurn | 'auto'>('auto')
  const [into, setInto] = useState<'part' | 'parts'>(step.bodies.length > 1 ? 'parts' : 'part')
  const [thickness, setThickness] = useState('')
  const busy = step.kind === 'importing'
  const toggle = (body: string, on: boolean) =>
    setChosen((s) => {
      const n = new Set(s)
      if (on) n.add(body)
      else n.delete(body)
      return n
    })
  return (
    <Dialog
      {...common}
      title={t.title(name)}
      description={t.description}
      footer={
        <>
          {chosen.size === 0 ? <span className={styles['source']}>{t.noBody}</span> : null}
          <Button onClick={onClose}>{t.cancel}</Button>
          <Button
            variant="primary"
            icon={<Icon name="import" />}
            disabled={busy || chosen.size === 0}
            onClick={() =>
              onImport({
                bodies: step.bodies.map((b) => b.name).filter((b) => chosen.has(b)),
                orientation,
                turnZ,
                into,
                thickness,
              })
            }
          >
            {busy ? t.importing : t.import}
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
            {step.bodies.map((b, i) => (
              <li key={b.name}>
                <Checkbox
                  id={`model-body-${i}`}
                  label={t.body(b.name)}
                  checked={chosen.has(b.name)}
                  disabled={busy}
                  onCheckedChange={(c) => toggle(b.name, c === true)}
                />
                <span className={styles['source']}>{t.bodySize(b.size, b.triangles)}</span>
              </li>
            ))}
          </ul>
        </section>
        <Field label={t.orientation} info={tips.orientation}>
          <Select
            id="model-orientation"
            options={ORIENTATIONS.map((o) => ({ value: o, label: t.orientations[o] }))}
            value={orientation}
            onValueChange={setOrientation}
          />
        </Field>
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
        <Field label={t.into} info={tips.into}>
          <Select
            id="model-into"
            options={(['part', 'parts'] as const).map((p) => ({ value: p, label: t.intos[p] }))}
            value={into}
            onValueChange={setInto}
          />
        </Field>
        {into === 'parts' ? (
          <Field label={t.thickness} info={tips.thickness}>
            <FieldInput
              id="model-thickness"
              value={thickness}
              unit="mm"
              placeholder="–"
              onChange={(e) => setThickness(e.target.value)}
            />
          </Field>
        ) : null}
      </div>
    </Dialog>
  )
}
