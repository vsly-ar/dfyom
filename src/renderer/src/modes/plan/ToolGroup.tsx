// The operation inspector's Tool group: the tool picker (library tools that pass the checks,
// ranked, with their reasons: `plan.tool.suggest`), a Library link, the new-tool dialog and "Why
// this tool"; `PresetField`, the cutting preset (Default, Auto, then the tool copy's presets), is
// the Presets accordion of the operation editor (workbench/OperationEditor.tsx, DF893 PR8).
// Docs: docs/modes/plan-v0.1.md#tool-assignment-and-checks, docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field,
// docs/architecture/library.md#recommended-presets
import { useEffect, useId, useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { LibraryLink } from '../../library/LibraryLink'
import { NewToolDialog } from '../../library/NewToolDialog'
import { factLabel, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { useReplica, useShell } from '../../shell/ShellContext'
import { Button, Field, Icon, InspectorGroup, Select, type FieldMessage } from '../../ui'
import { Slot } from './field-slot'
import { fieldMessages } from './fieldMessages'
import { longerToolPrefill, newToolPrefill } from './finding-fixes'
import { defaultPresetName, findingNames, lengthText, type PlanOperationView } from './model'
import styles from './Plan.module.css'
import { toolValues } from './snapshot-values'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'

const t = planMessages.inspector

export interface Suggestion {
  readonly toolLibraryItemId: string
  readonly name: string
  readonly diameter: number
  readonly reasons: readonly string[]
}

/** `plan.tool.suggest` for the operation, re-read on every revision. */
export function useSuggestions(planId: string, planOperationId: string): Suggestion[] | undefined {
  const { bridge } = useShell()
  const replica = useReplica()
  const revision = replica.status === 'open' ? replica.revision : -1
  const [tools, setTools] = useState<Suggestion[] | undefined>(undefined)
  useEffect(() => {
    let live = true
    void bridge.call('plan.tool.suggest', { planId, planOperationId }).then((r) => {
      if (live) setTools(r.ok ? (r.value as { tools: Suggestion[] }).tools : [])
    })
    return () => {
      live = false
    }
  }, [bridge, planId, planOperationId, revision])
  return tools
}

const DEFAULT_PRESET = '__default'
const AUTO = '__auto'

export function ToolGroup({
  plan,
  op,
  view,
  units,
  readOnly,
  findings,
  suggestions,
  designToolChanged,
  onAssign,
  onAdded,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  /** `useSuggestions`; undefined while loading. */
  suggestions: readonly Suggestion[] | undefined
  /** The design's tool field differs from the plan's (`plan.stale.list`, E4). */
  designToolChanged: boolean
  /** One `plan.tool.assign` with the chosen library tool. */
  onAssign: (toolLibraryItemId: string) => void
  /** The new-tool dialog added a tool: assign it, or say why not. */
  onAdded: (toolLibraryItemId: string) => Promise<AppErrorData | undefined>
}): React.JSX.Element {
  const kind = view?.kind
  // tool picker: the ranked suggestions, plus the current tool when it is not among them
  const current = view?.tool ?? null
  const toolOptions = (suggestions ?? []).map((s) => ({
    value: s.toolLibraryItemId,
    label: t.suggestion(s.name, lengthText(s.diameter, units)),
  }))
  if (current !== null && !toolOptions.some((o) => o.value === current.libraryItemId))
    toolOptions.push({ value: current.libraryItemId, label: t.otherTool(current.name) })
  const chosen = suggestions?.find((s) => s.toolLibraryItemId === current?.libraryItemId)
  // DF541: no tool reaches the depth: New tool… opens pre-filled with a long enough flute
  const longer = findings.map((w) => longerToolPrefill(w, units)).find((x) => x !== undefined)
  const toolMessages: FieldMessage[] = [
    ...fieldMessages(findings, 'tool', units, findingNames(plan), plan.design.part),
    // RL10: short notes; their sentences are the field's (i)
    ...(suggestions !== undefined && suggestions.length === 0
      ? [{ id: 'noSuggestion', severity: 'info' as const, text: t.noSuggestion }]
      : []),
    ...(designToolChanged
      ? [{ id: 'designToolChanged', severity: 'info' as const, text: t.designToolChanged }]
      : []),
  ]
  // where the tool came from (E4's `toolSource`, shown since F5), then why the notes are there
  const toolInfo = [
    op.toolSource === undefined ? undefined : t.toolSourceHint[op.toolSource],
    suggestions !== undefined && suggestions.length === 0 ? t.noSuggestionHint : undefined,
    designToolChanged ? t.designToolChangedHint(op.toolSource) : undefined,
  ]
    .filter((x) => x !== undefined)
    .join(' ')

  const tip = toolInfo === '' ? t.tips.tool : planTip('toolChoice', toolInfo)
  const tipId = useId()
  return (
    // DF896: the picker takes the group's width under its title (DF181), so a long tool name
    // shows whole; its (i) is the group's, whose text (rendered once) describes the picker
    <InspectorGroup title={t.groups.tool} info={tip} infoId={tipId}>
      <Slot field="tool">
        <Field
          label={t.tool}
          layout="full"
          messages={toolMessages}
          readOnly={readOnly}
          info={tip}
          infoId={tipId}
        >
          <Select
            placeholder={t.toolPlaceholder}
            options={toolOptions}
            {...(current === null ? {} : { value: current.libraryItemId })}
            disabled={readOnly || toolOptions.length === 0}
            onValueChange={(id) => {
              if (id !== current?.libraryItemId) onAssign(id)
            }}
          />
        </Field>
      </Slot>
      <div className={styles['libraryActions']}>
        {current !== null ? (
          <LibraryLink target={{ kind: 'tool', itemId: current.libraryItemId }} />
        ) : null}
        {!readOnly ? (
          <NewToolDialog
            units={units}
            operationKind={kind}
            onAdded={onAdded}
            {...(longer === undefined
              ? // DF642: the type that cuts it (a fillet's corner rounding end mill R…)
                (() => {
                  const prefill = newToolPrefill(plan.design.part, op.designOperationIds, units)
                  return prefill === undefined ? {} : { prefill }
                })()
              : {
                  prefill: longer.prefill,
                  trigger: (
                    <Button size="sm" icon={<Icon name="add" />}>
                      {t.newLongerTool(longer.flute)}
                    </Button>
                  ),
                })}
          />
        ) : null}
      </div>
      {chosen !== undefined && chosen.reasons.length > 0 ? (
        <ul className={styles['reasons']} aria-label={t.reasons}>
          {chosen.reasons.map((r) => (
            // RL10: facts as labels, no full stop
            <li key={r}>{factLabel(r)}</li>
          ))}
        </ul>
      ) : null}
    </InspectorGroup>
  )
}

/**
 * The cutting preset of the operation (its cutting pass's feeds, PW4): Default, Auto (calculator)
 * or a preset of the tool copy; one `plan.operation.update` per choice. The operation editor's Presets
 * tab (v0.7 PW5) until ranked presets (PW12).
 */
export function PresetField({
  plan,
  op,
  view,
  readOnly,
  findings,
  onUpdate,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  readOnly: boolean
  findings: readonly PlanWarning[]
  /** One `plan.operation.update`. */
  onUpdate: (args: object) => void
}): React.JSX.Element {
  // presets of the tool copy
  const presets = toolValues(plan, op.tool)?.presets ?? []
  const defaultPreset = defaultPresetName(plan, op.tool)
  const autoUnavailable =
    view !== undefined && typeof view.auto === 'object' ? view.auto.unavailable : undefined
  const presetMessages: FieldMessage[] = [
    ...fieldMessages(findings, 'presetName'),
    ...(autoUnavailable !== undefined
      ? [{ id: 'autoUnavailable', severity: 'note' as const, text: t.autoUnavailable }]
      : []),
  ]

  return (
    <Slot field="presetName">
      <Field
        label={t.preset}
        messages={presetMessages}
        readOnly={readOnly}
        info={
          autoUnavailable === undefined
            ? t.tips.preset
            : planTip('preset', t.autoUnavailableHint(autoUnavailable))
        }
      >
        <Select
          options={[
            {
              value: DEFAULT_PRESET,
              label: t.presetDefault(defaultPreset, autoUnavailable === undefined),
            },
            { value: AUTO, label: t.presetAuto, disabled: autoUnavailable !== undefined },
            ...presets.map((p) => ({
              value: p.name,
              label: p.name,
              // library.md#recommended-presets
              ...(p.recommended === true ? { description: t.presetFollows } : {}),
            })),
          ]}
          value={op.auto === true ? AUTO : (op.presetName ?? DEFAULT_PRESET)}
          disabled={readOnly}
          onValueChange={(v) =>
            onUpdate(
              v === AUTO
                ? { auto: true }
                : v === DEFAULT_PRESET
                  ? { presetName: null, auto: false }
                  : { presetName: v },
            )
          }
        />
      </Field>
    </Slot>
  )
}
