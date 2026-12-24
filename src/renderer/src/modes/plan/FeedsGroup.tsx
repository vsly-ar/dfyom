// The operation inspector's Feeds tab (S5): the feeds level (PW11, FeedsLevel.tsx), one FeedField per feeds field of the operation's kind,
// the values adapted to the plan machine (DF139), the chip load and "Show calculation"
// (FeedsCalculation.tsx). Without a tool, a note says why there is nothing to show.
// Docs: docs/modes/plan-v0.1.md#feeds-and-speeds, docs/conventions/inspector-layout.md#per-inspector-target-layout
import type { PlanWarning } from '../../../../core/plan/checks'
import type { FeedField as FeedFieldName, PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { InspectorGroup, LabelInfo, type GroupSeverity } from '../../ui'
import { AdaptedFeeds } from './AdaptedFeeds'
import { FeedField } from './FeedField'
import { FeedsCalculation } from './FeedsCalculation'
import { severityOf, Slot } from './field-slot'
import { planTool, stepoverViews } from './workbench/learning'
import { adaptLimits } from './machine-limits'
import { lengthText, snapshotName, toolDiameter, type PlanOperationView } from './model'
import styles from './Plan.module.css'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'

const m = planMessages
const t = m.inspector

export function FeedsGroup({
  plan,
  op,
  view,
  fields,
  hasTool,
  units,
  readOnly,
  findings,
  onUpdate,
  onCancelGesture,
  level,
  title,
  severity,
  calculated = true,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  /** The feeds fields of the operation's kind (`feedFields`). */
  fields: readonly FeedFieldName[]
  /** The operation has a tool: without one nothing resolves. */
  hasTool: boolean
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  /** One `plan.operation.update`; `gesture` for a live adjust-panel step. */
  onUpdate: (args: object, gesture?: string) => void
  /** Escape in a field's adjust popover (QuantityInput `onCancelGesture`). */
  onCancelGesture: (gesture: string) => Promise<boolean>
  /** PW11: the cutting pass's feeds level (FeedsLevel.tsx), first in the group. */
  level?: React.ReactNode
  /** PW14b: the group's title (a decorative pass's feeds); absent: Feeds. */
  title?: string
  /**
   * DF893 PR9: the group's marker (the dock's Feeds tab dot before PR8); absent: from the
   * findings about the group's own fields.
   */
  severity?: GroupSeverity | undefined
  /** DF1360: false: nothing is calculated for it (a brush), so no calculation to show. */
  calculated?: boolean
}): React.JSX.Element {
  const marker =
    severity ??
    severityOf(
      findings.filter(
        (f) => f.field !== undefined && (fields as readonly string[]).includes(f.field),
      ),
    )
  return (
    <InspectorGroup title={title ?? t.groups.feeds} info={t.tips.feedsGroup} severity={marker}>
      {hasTool && view !== undefined ? (
        <>
          {level}
          {fields.map((f) => (
            <Slot key={f} field={f}>
              <FeedField
                field={f}
                op={op}
                view={view}
                units={units}
                readOnly={readOnly}
                findings={findings}
                onSet={(source, gesture) => onUpdate({ overrides: { [f]: source } }, gesture)}
                onCancelGesture={onCancelGesture}
                onLock={(locked) => onUpdate({ locks: { [f]: locked } })}
                toolDiameter={toolDiameter(plan, view?.tool?.snapshotId)}
                // PW16: the stepover's sketch (neighbouring cuts, their scallop)
                views={
                  f === 'stepover'
                    ? stepoverViews(
                        planTool(plan, units, view.tool?.snapshotId),
                        view.feeds.stepover?.value,
                        units,
                      )
                    : undefined
                }
              />
            </Slot>
          ))}
          <AdaptedFeeds
            machine={snapshotName(plan, plan.machine)}
            fields={fields.flatMap((f) => {
              const v = view.feeds[f]
              return v?.adapted === undefined || op.overrides[f] !== undefined
                ? []
                : [{ field: f, to: v.value, ...v.adapted }]
            })}
            limits={adaptLimits(plan)}
            units={units}
          />
          {view.chipLoad !== null ? (
            <LabelInfo
              className={styles['muted']}
              label={m.about(t.chipLoadLabel)}
              info={t.tips.chipLoad}
            >
              {t.chipLoad(lengthText(view.chipLoad, units))}
            </LabelInfo>
          ) : null}
          {calculated ? (
            <FeedsCalculation
              planId={plan.id}
              planOperationId={op.id}
              fields={fields}
              presetName={view.presetName}
            />
          ) : null}
        </>
      ) : (
        <LabelInfo label={m.about(t.groups.feeds)} info={planTip('toolChoice', t.feedsNoToolHint)}>
          {t.feedsNoTool}
        </LabelInfo>
      )}
    </InspectorGroup>
  )
}
