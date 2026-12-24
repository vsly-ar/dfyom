// The Plan dock's Presets tab (v0.7 PW12): the shown pass's presets ranked by `rank.ts` (built-ins,
// the library's `cuttingPreset` items, the tool's own for the cutting pass), the preset it applied
// (provenance, the Update chip when the library's revision moved on, remove), the cutting pass's
// tool preset choice (`PresetField`, as before), unreadable library files counted, and Save as
// preset… (SavePresetDialog.tsx).
// Doc: docs/plans/proposal-plan-workbench.md#presets, #implementation-pw12
import { useState } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { hasOwnTool, isCutType } from '../../../../../core/plan/passes/fields'
import { floorPlanOperationId } from '../../../../../core/plan/passes/floor-tool'
import { isDecorType, isLaserType } from '../../../../../core/plan/passes/model'
import { skinPlanOperationId } from '../../../../../core/plan/passes/skin'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { operationPasses, type FlatOperation } from '../../../../../core/plan/passes/persisted'
import { passPresets } from '../../../../../core/plan/passes/preset'
import {
  decorPlanOperationId,
  roughPlanOperationId,
} from '../../../../../core/plan/passes/roughing'
import type {
  FeedField,
  PassDTO,
  PlanDTO,
  PlanOperationDTO,
} from '../../../../../core/plan/plan.dto'
import type { PresetPassType } from '../../../../../core/library/cutting-preset.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { presetState } from '../../../../../core/presets/apply'
import { BUILTIN_PRESETS } from '../../../../../core/presets/builtin'
import { PRESETS_SHOWN, type RankedPreset } from '../../../../../core/presets/rank'
import { libraryMessages } from '../../../messages/library'
import { planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import {
  Button,
  Icon,
  IconButton,
  InspectorGroup,
  type GroupSeverity,
  LabelInfo,
  StatusChip,
  Tooltip,
  TruncatedText,
} from '../../../ui'
import { feedFields, type PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { PresetField } from '../ToolGroup'
import { SavePresetDialog } from './SavePresetDialog'
import { useLibraryPresets } from './usePresets'
import { passName as passLabel, passVariantOf } from './PassesTab'
import type { PassRow } from './workbench-model'
import styles from './Workbench.module.css'

const w = planMessages.workbench
const p = w.presetsTab

/** The shown pass's values in use (canonical): its own feeds row (a rough or decorative pass's own operation's). */
function valuesInUse(
  pass: PassDTO,
  view: PlanOperationView | undefined,
  rough: PlanOperationView | undefined,
): Partial<Record<FeedField, number>> {
  const out: Partial<Record<FeedField, number>> = {}
  if (pass.type === 'walls' || pass.type === 'floor') {
    for (const [f, v] of Object.entries(
      (hasOwnTool(pass) ? rough : view)?.finishFeeds?.[pass.type] ?? {},
    ))
      if (v !== null) out[f as FeedField] = v.value
    return out
  }
  const row = hasOwnTool(pass) ? rough : view
  // DF959: a bevel roughing's terrace steps are its chamfer's, no ratio for another pass: a preset
  // neither gives them (`applyPreset`) nor keeps them
  const fields: readonly string[] = view === undefined ? [] : feedFields(view.kind)
  for (const [f, v] of Object.entries(row?.feeds ?? {}))
    if (v !== null && fields.includes(f)) out[f as FeedField] = v.value
  return out
}

/** DF893 PR8: the Presets accordion's remembered open state. */
const PRESETS_KEY = 'plan.presets'

export function PresetsTab({
  plan,
  op,
  flat,
  view,
  shown,
  units,
  readOnly,
  findings,
  onUpdate,
  onPasses,
  collapsible = false,
  severity,
}: {
  plan: PlanDTO
  op: PlanOperationDTO
  flat: FlatOperation
  view: PlanOperationView | undefined
  shown: PassRow | undefined
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onUpdate: (args: object) => void
  onPasses: (passes: readonly PassArg[]) => void
  /**
   * DF893 PR8: in the inspector's one column the group is an accordion, closed until opened
   * (remembered), its summary the applied preset.
   */
  collapsible?: boolean
  severity?: GroupSeverity | undefined
}): React.JSX.Element {
  const lib = useLibraryPresets()
  const [all, setAll] = useState(false)
  const [saving, setSaving] = useState(false)
  // ranked once per library read and plan (recency counts days: no clock tick needed)
  const [now] = useState(() => Date.now())
  const data = usePlanData(plan.id)
  const pass =
    shown === undefined ? undefined : operationPasses(plan, op).find((x) => x.id === shown.id)
  // a roughing pass's (PW15: a decorative pass's) values and tool are its own operation's
  const ownOp =
    pass === undefined
      ? undefined
      : pass.type === 'rough'
        ? roughPlanOperationId(op.tileOf ?? op.id)
        : isDecorType(pass.type)
          ? decorPlanOperationId(op.tileOf ?? op.id, pass.type)
          : pass.type === 'skin'
            ? skinPlanOperationId(op.tileOf ?? op.id)
            : hasOwnTool(pass)
              ? floorPlanOperationId(op.tileOf ?? op.id)
              : undefined
  const rough = ownOp === undefined ? undefined : data?.operations?.find((o) => o.id === ownOp)
  const toolSnapshot =
    pass !== undefined && hasOwnTool(pass)
      ? (rough?.tool?.snapshotId ?? pass.tool ?? op.tool)
      : op.tool
  const ranked =
    pass === undefined
      ? []
      : passPresets(plan, toolSnapshot, pass.type, lib.candidates, now, view?.kind)
  // a laser pass's presets are the machine's, in the Passes tab
  // DF1360: a brush cuts no chip: its feeds have no presets
  if (pass?.type === 'brush') return <></>
  if (pass === undefined || pass.type === 'mark' || isLaserType(pass.type))
    return (
      <InspectorGroup
        title={w.presets}
        {...(collapsible ? { collapsible, rememberKey: PRESETS_KEY } : {})}
      >
        <LabelInfo
          className={styles['muted']}
          label={planMessages.about(w.noParams)}
          info={
            pass !== undefined && isLaserType(pass.type)
              ? planTip('laserPasses', w.laserPresetsHint)
              : planTip('presets', w.noParamsHint)
          }
        >
          {w.noParams}
        </LabelInfo>
      </InspectorGroup>
    )
  const passName = passLabel(pass.type, view?.kind, passVariantOf(plan, op))
  const applied = pass.feeds?.preset
  const state =
    applied === undefined
      ? undefined
      : presetState(applied, [...lib.candidates, ...BUILTIN_PRESETS])
  const isCut = isCutType(pass.type)
  const values = valuesInUse(pass, view, rough)
  const canSave = values.spindleSpeed !== undefined && values.feedRate !== undefined
  // DF307: the tool's own presets are the Tool preset select's, not pass presets; the list shows
  // the pass's own type first (a Profile preset on a Clearing pass waits behind More)
  const rows = ranked.filter((r) => r.candidate.source !== 'tool')
  const exact = rows.filter((r) => r.match.passType)
  const base = exact.length > 0 ? exact : rows
  const shownRows = all ? rows : base.slice(0, PRESETS_SHOWN)
  const hidden = rows.length - shownRows.length
  const toolPreset = isCut && op.tool !== undefined && applied === undefined

  return (
    <InspectorGroup
      title={w.presets}
      {...(collapsible
        ? {
            collapsible,
            rememberKey: PRESETS_KEY,
            severity,
            summary: applied?.name,
          }
        : {})}
    >
      {/* DF307: the tool's preset choice first, apart from the pass presets; an applied pass
          preset stands in for it until removed */}
      {toolPreset ? (
        <div className={styles['presetTool']}>
          <PresetField
            plan={plan}
            op={flat}
            view={view}
            readOnly={readOnly}
            findings={findings}
            onUpdate={onUpdate}
          />
        </div>
      ) : null}
      <div className={styles['presetHead']}>
        <LabelInfo label={planMessages.about(p.about)} info={planTip('presetRank', p.aboutHint)}>
          <span className={styles['shareTitle']}>{p.title(passName)}</span>
        </LabelInfo>
        {lib.unreadable > 0 ? (
          <LabelInfo
            label={planMessages.about(p.unreadable(lib.unreadable))}
            info={planTip('presetUnreadable', p.unreadableHint(lib.unreadable))}
          >
            <StatusChip tone="warning">{p.unreadable(lib.unreadable)}</StatusChip>
          </LabelInfo>
        ) : null}
      </div>

      {applied !== undefined ? (
        <div
          className={styles['presetApplied']}
          role="group"
          aria-label={p.appliedLabel(applied.name)}
        >
          <span className={styles['presetChip']} data-provenance={applied.provenance}>
            {p.provenance[applied.provenance]}
          </span>
          <TruncatedText className={styles['presetName']}>{applied.name}</TruncatedText>
          {state === 'changed' || state === 'missing' ? (
            <LabelInfo
              label={planMessages.about(state === 'changed' ? p.changed : p.missing)}
              info={planTip('presetChanged', state === 'changed' ? p.changedHint : p.missingHint)}
            >
              <StatusChip tone="warning">{state === 'changed' ? p.changed : p.missing}</StatusChip>
            </LabelInfo>
          ) : null}
          {state === 'changed' ? (
            <Tooltip content={p.update} line={w.controlTips.updatePreset}>
              <Button
                size="sm"
                disabled={readOnly}
                onClick={() => onPasses([{ id: pass.id, feeds: { preset: applied.id } }])}
              >
                {p.update}
              </Button>
            </Tooltip>
          ) : null}
          <IconButton
            icon={<Icon name="close" />}
            label={p.remove}
            line={w.controlTips.removePreset}
            disabled={readOnly}
            onClick={() => onPasses([{ id: pass.id, feeds: { preset: null } }])}
          />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <LabelInfo
          className={styles['muted']}
          label={planMessages.about(p.none)}
          info={planTip('presetRank', p.noneHint)}
        >
          {p.none}
        </LabelInfo>
      ) : (
        <ul className={styles['presetList']} aria-label={p.title(passName)}>
          {shownRows.map((r) => (
            <PresetRow
              key={`${r.candidate.source}:${r.candidate.id}`}
              row={r}
              material={libraryMessages.classes}
              applied={applied?.id === r.candidate.id && applied.source === r.candidate.source}
              readOnly={readOnly}
              onApply={() => onPasses([{ id: pass.id, feeds: { preset: r.candidate.id } }])}
            />
          ))}
        </ul>
      )}
      <div className={styles['presetActions']}>
        {all || hidden > 0 ? (
          <Tooltip content={all ? p.fewer : p.more(hidden)} line={w.controlTips.morePresets}>
            <Button size="sm" variant="ghost" onClick={() => setAll((x) => !x)}>
              {all ? p.fewer : p.more(hidden)}
            </Button>
          </Tooltip>
        ) : null}
        {canSave ? (
          <Tooltip content={p.save} line={w.controlTips.savePreset}>
            <Button
              size="sm"
              icon={<Icon name="save" />}
              disabled={readOnly}
              onClick={() => setSaving(true)}
            >
              {p.save}
            </Button>
          </Tooltip>
        ) : (
          <LabelInfo
            className={styles['muted']}
            label={planMessages.about(p.noValues)}
            info={planTip('presetSave', p.noValuesHint)}
          >
            {p.noValues}
          </LabelInfo>
        )}
      </div>
      {saving ? (
        <SavePresetDialog
          plan={plan}
          pass={pass as PassDTO & { type: PresetPassType }}
          passName={passName}
          toolSnapshotId={toolSnapshot}
          values={values}
          provenance={
            isCut &&
            view?.auto === 'on' &&
            !Object.values(view.feeds).some((v) => v?.source === 'override')
              ? 'recommended'
              : 'user'
          }
          library={lib.candidates}
          units={units}
          onClose={() => setSaving(false)}
        />
      ) : null}
    </InspectorGroup>
  )
}

function PresetRow({
  row,
  material,
  applied,
  readOnly,
  onApply,
}: {
  row: RankedPreset
  material: Readonly<Record<string, string>>
  applied: boolean
  readOnly: boolean
  onApply: () => void
}): React.JSX.Element {
  const c = row.candidate
  const m = row.match
  const chips = [
    p.match.tool[m.tool],
    m.material === 'class' && c.key.materialClass !== undefined
      ? (material[c.key.materialClass] ?? '')
      : p.match.material[m.material],
    m.machine === undefined ? '' : p.match.machine[m.machine],
  ].filter((x) => x !== '')
  return (
    <li className={styles['presetRow']} data-applied={applied || undefined}>
      <span
        className={styles['presetChip']}
        data-provenance={c.source === 'tool' ? 'tool' : c.provenance}
      >
        {c.source === 'tool' ? p.toolPreset : p.provenance[c.provenance]}
      </span>
      <TruncatedText className={styles['presetName']}>{c.name}</TruncatedText>
      <span className={styles['presetMatches']}>
        {chips.map((x) => (
          <span key={x} className={styles['sharedChip']}>
            {x}
          </span>
        ))}
      </span>
      {applied ? (
        <StatusChip tone="success">{p.applied}</StatusChip>
      ) : (
        <Tooltip content={p.applyLabel(c.name)} line={w.controlTips.applyPreset}>
          <Button size="sm" disabled={readOnly} onClick={onApply} aria-label={p.applyLabel(c.name)}>
            {p.apply}
          </Button>
        </Tooltip>
      )}
    </li>
  )
}
