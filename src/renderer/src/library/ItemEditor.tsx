// The Library window's item editor: every field of the selected item's kind (ToolFields /
// MachineFields / StockFields / WorkholdingFields, `full`), validated as typed by the core models (L3), the draft's
// "Unsaved" state, a variant's parent (DF13), a conflict note with Reload / Overwrite, and the
// actions Duplicate, New variant (stock), Remove…; a built-in workholding device (WL3) is
// read-only with the "Built-in" chip and its (i), and offers only Duplicate and its Default switch;
// Import $$… (machines), Revert and Save; a saved machine's Controller tab shows the `$$` it keeps
// (DF231). Hardening DF228 RL10: labels, not sentences (the empty
// editor's label, the chip's (i), the conflict's title with its sentence behind an (i)).
// Doc: docs/conventions/ui-library-window.md#layout, #behaviour-with-projects,
// docs/conventions/ui.md#labels-not-sentences-df228
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LibraryTabKind } from '../../../core/library/item'
import { isBuiltinWorkholding } from '../../../core/library/workholding-builtins'
import { libraryMessages } from '../messages/library'
import { sentence } from '../messages/plan'
import {
  Icon,
  Button,
  ConfirmDialog,
  ErrorMessage,
  Info,
  LabelInfo,
  StatusChip,
  Tooltip,
  revealInInspector,
  useFieldLabelWidth,
  type FieldMessage,
} from '../ui'
import { useStore } from 'zustand'
import {
  draftIssues,
  machineColletDepths,
  nameTaken,
  unmatchedIssues,
  type MachineDraft,
  type StockDraft,
  type ToolDraft,
  type WorkholdingDraft,
} from './form'
import { InvalidFieldContext } from './fields'
import { GrblImportDialog } from './GrblImportDialog'
import { KeptControllerSettings } from './KeptControllerSettings'
import { issueMessages } from './LibraryForm'
import type { LibraryStore } from './library-store'
import { MACHINE_FIELDS, MachineFields } from './MachineFields'
import { STOCK_FIELDS, StockFields } from './StockFields'
import { TOOL_FIELDS, ToolFields } from './ToolFields'
import { WORKHOLDING_FIELDS, WorkholdingFields } from './WorkholdingFields'
import { isDefaultRow } from './workholding-view'
import styles from './LibraryWindow.module.css'
import { TooltipSlot } from '../ui/Tooltip/TooltipSlot'

const w = libraryMessages.window
const wh = libraryMessages.workholding
const FIELDS: Record<LibraryTabKind, readonly string[]> = {
  tool: TOOL_FIELDS,
  machine: MACHINE_FIELDS,
  stock: STOCK_FIELDS,
  workholding: WORKHOLDING_FIELDS,
}

export function ItemEditor({
  store,
  used,
  projectName,
}: {
  store: LibraryStore
  used: ReadonlySet<string>
  projectName: string | undefined
}): React.JSX.Element {
  const s = useStore(store)
  const ref = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  // DF1596: a label longer than the 200 px column widens it where the inputs have the room
  const fitLabels = useFieldLabelWidth(200)
  const d = s.draft
  const units = s.units()
  const dirty = s.isDirty()
  const live = useMemo(() => (d === null ? [] : draftIssues(d.values, d.autoName)), [d])
  // the last failed command's issues while the draft is unchanged, else the live ones
  const issues = s.error !== undefined && s.error.issues.length > 0 ? s.error.issues : live
  const taken = s.otherNames()
  // a name that repeats another item's is allowed, with a soft warning (DF47)
  const typedName = d === null || d.autoName ? '' : d.values.name
  const duplicate: FieldMessage[] =
    d !== null && nameTaken(typedName, taken)
      ? [
          {
            id: 'nameTaken',
            severity: 'soft',
            text: libraryMessages.nameTaken(d.kind, typedName.trim()),
          },
        ]
      : []
  const messages = (field: string) =>
    field === 'name'
      ? [...issueMessages(issues, field), ...duplicate]
      : issueMessages(issues, field)

  useEffect(() => {
    if (s.failures === 0) return
    // a field in another machine tab or a closed accordion is shown first (DF110)
    const invalid = ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (invalid === null || invalid === undefined) return
    revealInInspector(invalid)
    invalid.focus()
    // from an effect the reveal's tab switch commits a frame later (as revealPlanField): again then
    if (document.activeElement !== invalid) requestAnimationFrame(() => invalid.focus())
  }, [s.failures])

  // Hardening DF653: an open request naming one of the tool's presets ("Cap preset in library")
  // focuses that preset's field once the item shows, once per request and form (opening the
  // window may show the item twice: the field of the form that stays is the one focused)
  const target = s.context.target
  const draftId = d?.id
  const formKey = s.formKey
  const focused = useRef<string | undefined>(undefined)
  useEffect(() => {
    const p = target?.preset
    if (target === null || p === undefined || draftId !== target.itemId) return
    const key = `${target.seq}:${formKey}`
    if (focused.current === key) return
    const row = [...(ref.current?.querySelectorAll<HTMLElement>('[data-preset]') ?? [])].find(
      (r) => r.dataset['preset'] === p.name,
    )
    const input = row?.querySelector<HTMLInputElement>(`[data-preset-field="${p.field}"] input`)
    if (input === null || input === undefined) return
    focused.current = key
    // the Presets group is no accordion: scrolling it into view is enough
    input.scrollIntoView?.({ block: 'center' })
    input.focus()
    input.select()
  }, [target, draftId, formKey])

  if (d === null) {
    // an empty list already says how to create the first item; the editor adds nothing
    const listing = s.lists[s.tab]
    const any = listing.items.length > 0 || listing.errors.length > 0
    return (
      <div className={styles['noSelection']}>
        {any ? (
          <LabelInfo info={w.noSelectionHint} label={libraryMessages.machine.about(w.noSelection)}>
            {w.noSelection}
          </LabelInfo>
        ) : null}
      </div>
    )
  }

  const name = s.draftName()
  // a built-in workholding device: shown read-only, duplicated to change it (WL3)
  const builtIn = d.kind === 'workholding' && d.id !== null && isBuiltinWorkholding(d.id)
  const listed = d.id === null ? undefined : s.lists[d.kind].items.find((i) => i.id === d.id)
  // stock variants (DF13): the parent's name, and the variants that block removing a parent
  const parent =
    d.parentId === undefined ? undefined : s.lists.stock.items.find((i) => i.id === d.parentId)
  const hasVariants =
    d.kind === 'stock' && d.id !== null && s.lists.stock.items.some((i) => i.parentId === d.id)
  const rest = s.error === undefined ? [] : unmatchedIssues(s.error.issues, FIELDS[d.kind])
  const showError = s.error !== undefined && (s.error.issues.length === 0 || rest.length > 0)
  const form = {
    units,
    messages,
    variant: 'full' as const,
  }

  return (
    <div className={styles['editor']} ref={ref}>
      <div className={styles['editorHead']}>
        <h2 className={styles['editorTitle']}>{name}</h2>
        {dirty ? <StatusChip tone="warning">{w.unsaved}</StatusChip> : null}
        {builtIn ? (
          <span className={styles['headChip']}>
            <StatusChip tone="neutral">{wh.builtIn}</StatusChip>
            <Info label={libraryMessages.machine.about(wh.builtIn)} align="start">
              {wh.builtInHint}
            </Info>
          </span>
        ) : null}
        {d.id !== null && used.has(d.id) ? (
          // the shared Tooltip on hover only (DF229 HL7): the window shows no project name (D45)
          projectName === undefined ? (
            <StatusChip tone="neutral">{w.used}</StatusChip>
          ) : (
            <Tooltip content={w.usedHint(projectName)} side="top">
              <span className={styles['headChip']}>
                <StatusChip tone="neutral">{w.used}</StatusChip>
              </span>
            </Tooltip>
          )
        ) : null}
      </div>
      {parent !== undefined ? (
        <p className={styles['variantOf']}>
          <button
            type="button"
            className={styles['variantLink']}
            onClick={() => s.select('stock', parent.id)}
          >
            {w.variantOf(parent.name)}
          </button>
        </p>
      ) : null}
      {s.conflict !== null ? (
        <div role="alert" className={styles['conflict']}>
          {/* a short title on screen; the alert also carries the sentence (visually hidden) */}
          <p className={styles['conflictTitle']}>
            <span>{s.conflict === 'stale' ? w.conflictStaleShort : w.conflictRemovedShort}</span>
            <span className={styles['srOnly']}>
              {s.conflict === 'stale' ? w.conflictStale : w.conflictRemoved}
            </span>
            <Info
              label={libraryMessages.machine.about(
                s.conflict === 'stale' ? w.conflictStaleShort : w.conflictRemovedShort,
              )}
              align="start"
            >
              {s.conflict === 'stale' ? w.conflictStale : w.conflictRemoved}
            </Info>
          </p>
          <div className={styles['conflictActions']}>
            {s.conflict === 'stale' ? (
              <Button size="sm" onClick={() => void s.reload()}>
                {w.reload}
              </Button>
            ) : (
              <Button size="sm" onClick={() => s.revert()}>
                {w.discard}
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              icon={<Icon name="save" />}
              onClick={() => void s.overwrite()}
            >
              {w.overwrite}
            </Button>
          </div>
        </div>
      ) : null}
      {showError ? (
        <ErrorMessage
          error={{ ...s.error!, issues: rest }}
          message={
            rest.length > 0
              ? `${libraryMessages.saveFailed} ${rest.map((i) => sentence(i.message)).join(' ')}`
              : libraryMessages.saveFailed
          }
        />
      ) : null}
      <div
        className={styles['fieldsScroll']}
        data-scrolled={scrolled || undefined}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
      >
        {/* DF354: remounted when the item is shown again (Revert drops typed text) */}
        <InvalidFieldContext.Provider value={s.setFieldInvalid}>
          <div className={styles['formBody']} key={s.formKey} ref={fitLabels}>
            {d.values.kind === 'tool' ? (
              <ToolFields
                {...form}
                values={d.values}
                onChange={(v: ToolDraft) => s.edit(v)}
                autoName={d.autoName}
                takenNames={taken}
                colletDepths={machineColletDepths(s.lists.machine.items)}
                onNameTyped={() => s.edit(d.values, { nameTyped: true })}
                detailsOpen={s.toolDetailsOpen}
                onDetailsOpenChange={(open) => s.setToolDetailsOpen(open)}
              />
            ) : d.values.kind === 'workholding' ? (
              <WorkholdingFields
                // a fresh form per item: Range opens when the item has one (WL3)
                key={d.id ?? 'new'}
                {...form}
                values={d.values}
                readOnly={builtIn}
                onChange={(v: WorkholdingDraft) => s.edit(v)}
                defaultSwitch={
                  builtIn
                    ? {
                        checked: listed !== undefined && isDefaultRow(listed),
                        // a built-in default cannot be switched off: nothing else would be it
                        disabled: listed === undefined || isDefaultRow(listed),
                        onChange: (on) => {
                          if (on) void s.makeBuiltinDefault()
                        },
                      }
                    : {
                        checked: d.values.default === true,
                        disabled: false,
                        onChange: (on) => {
                          const { default: _default, ...rest } = d.values as WorkholdingDraft
                          s.edit(on ? { ...rest, default: true } : rest)
                        },
                      }
                }
              />
            ) : d.values.kind === 'machine' ? (
              <MachineFields
                {...form}
                values={d.values}
                onChange={(v: MachineDraft) => s.edit(v)}
                // DF231: the controller's $$ the saved machine keeps, read-only
                controllerTab={d.id === null ? undefined : <KeptControllerSettings item={listed} />}
              />
            ) : (
              <StockFields
                {...form}
                values={d.values}
                onChange={(v: StockDraft) => s.edit(v)}
                autoName={d.autoName}
                takenNames={taken}
                onNameTyped={() => s.edit(d.values, { nameTyped: true })}
              />
            )}
          </div>
        </InvalidFieldContext.Provider>
      </div>
      <div role="group" className={styles['editorActions']} aria-label={w.actions}>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="copy" />}
          disabled={d.id === null}
          onClick={() => s.duplicate()}
        >
          {w.duplicate}
        </Button>
        {d.kind === 'stock' ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="add" />}
            disabled={d.id === null}
            onClick={() => s.newVariant()}
          >
            {w.newVariant}
          </Button>
        ) : null}
        {builtIn ? null : (
          <ConfirmDialog
            title={w.removeTitle(name)}
            description={w.removeDescription}
            confirmLabel={w.removeConfirm(d.kind)}
            destructive
            open={s.removing}
            onOpenChange={(o) => {
              if (o && hasVariants) return
              s.setRemoving(o)
            }}
            onConfirm={() => void s.remove()}
            trigger={
              hasVariants && d.id !== null ? (
                // DF229 HL7: focusable (aria-disabled) so its tooltip says why; no dialog then
                <TooltipSlot tip={w.remove} line={libraryMessages.controlTips.removeVariants}>
                  <Button size="sm" variant="ghost" icon={<Icon name="delete" />} aria-disabled>
                    {w.remove}
                  </Button>
                </TooltipSlot>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Icon name="delete" />}
                  disabled={d.id === null}
                >
                  {w.remove}
                </Button>
              )
            }
          />
        )}
        {d.kind === 'machine' ? (
          <GrblImportDialog
            id={d.id}
            revision={d.revision}
            disabled={d.id === null || dirty || s.saving}
            onImported={() => s.reload()}
          />
        ) : null}
        <span className={styles['spacer']} />
        {builtIn ? null : (
          <>
            <Button
              size="sm"
              icon={<Icon name="rotate-ccw" />}
              disabled={!dirty || s.saving}
              onClick={() => s.revert()}
            >
              {w.revert}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Icon name="save" />}
              disabled={!dirty || s.saving}
              onClick={() => void s.save()}
            >
              {w.save}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
