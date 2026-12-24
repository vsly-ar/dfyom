// PW14b: the Feeds group of a pass with a tool of its own while it is the shown pass (a decorative
// pass; a skin pass with its own tool or feeds; DF959: a roughing pass): its own feeds, not its
// operation's: the feeds of its machining operation `<op>_<type>`
// (its own tool's preset or calculator, `plan.operation.list`), the level, spindle speed, feed and
// plunge rate (what its generator reads; a roughing pass's also stepdown and stepover) as the
// operation's Feeds group shows them. An edit goes
// to the pass (a skin pass with a tool of its own likewise, docs/modes/onion-skin.md#ui;
// `plan.operation.update { passes: [{ id, feeds }] }`: entered values, locks, preset,
// auto, level, load; a decorative pass's feeds are its own, as a cutting pass's).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw14b,
// docs/modes/roughing.md#the-roughing-passs-feeds-df959
import type { PlanWarning } from '../../../../../core/plan/checks'
import type { PassArg, PassFeedsArgs } from '../../../../../core/plan/passes/edit'
import type { DecorType } from '../../../../../core/plan/passes/model'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import { passPlanOperationId } from '../../../../../core/plan/passes/roughing'
import type { FeedField, PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { InspectorGroup, LabelInfo, StatusChip } from '../../../ui'
import { FeedsGroup } from '../FeedsGroup'
import { FeedsLevel } from '../FeedsLevel'
import { feedFields, machineFeedsLevel, toolDiameter, type PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { adaptiveInput, byEngagement } from './level-inputs'
import { passName } from './PassesTab'
import styles from './Workbench.module.css'

const w = planMessages.workbench

/** The feeds a decorative pass's generator reads (`requests/decor.ts`), and a skin pass's. */
export const DECOR_FEED_FIELDS: readonly FeedField[] = ['spindleSpeed', 'feedRate', 'plungeRate']

export function DecorFeeds({
  plan,
  op,
  view,
  pass,
  type,
  units,
  readOnly,
  findings,
  onPasses,
  onCancelGesture,
}: {
  plan: PlanDTO
  /** The operation the pass belongs to (the selected one). */
  op: FlatOperation
  /** Its row of `plan.operation.list`. */
  view: PlanOperationView | undefined
  pass: PassDTO
  type: DecorType | 'skin' | 'rough'
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const target = op.tileOf ?? op.id
  const id = passPlanOperationId(target, { type })!
  const data = usePlanData(plan.id)
  // its machining operation's row (absent while the pass is off or has no tool)
  const row = data?.operations?.find((o) => o.id === id)
  const entry = data?.toolpaths[id]
  const f = pass.feeds
  // the pass's feeds in the shape the Feeds group reads (an operation's)
  const decorOp: FlatOperation = {
    ...op,
    id,
    overrides: f?.overrides ?? {},
    ...(f?.locked === undefined ? {} : { locked: f.locked }),
    ...(f?.presetName === undefined ? {} : { presetName: f.presetName }),
    ...(f?.preset === undefined ? {} : { preset: f.preset }),
    ...(f?.auto === undefined ? {} : { auto: f.auto }),
    ...(f?.level === undefined ? {} : { level: f.level }),
  }
  const decorView: PlanOperationView | undefined =
    row === undefined || view === undefined
      ? undefined
      : { ...row, kind: view.kind, designOperationIds: view.designOperationIds }
  const rough = type === 'rough'
  const fields = (
    rough && view !== undefined ? feedFields(view.kind, type) : DECOR_FEED_FIELDS
  ).filter((x) => decorView?.feeds[x] != null)
  const onUpdate = (args: object, gesture?: string) =>
    onPasses([{ id: pass.id, feeds: args as PassFeedsArgs }], gesture)
  const title = w.passFeeds(passName(type, view?.kind))
  // switched off: no operation of its own, so no values (its tool is not missing)
  if (!pass.enabled)
    return (
      <section
        className={styles['passFeeds']}
        data-plan-pass-feeds={pass.id}
        data-decor-feeds={type}
      >
        <InspectorGroup title={title} info={planMessages.inspector.tips.feedsGroup}>
          <LabelInfo
            className={styles['muted']}
            label={planMessages.about(w.off)}
            info={planTip('passOff', w.offHint)}
          >
            <StatusChip>{w.off}</StatusChip>
          </LabelInfo>
        </InspectorGroup>
      </section>
    )
  return (
    <section className={styles['passFeeds']} data-plan-pass-feeds={pass.id} data-decor-feeds={type}>
      <FeedsGroup
        plan={plan}
        op={decorOp}
        view={decorView}
        fields={fields}
        hasTool={row?.tool != null}
        units={units}
        readOnly={readOnly}
        // its findings are its operation's `passes.<type>.<field>` ones
        findings={findings.flatMap((x) =>
          x.field?.startsWith(`passes.${type}.`) === true
            ? [{ ...x, field: x.field.slice(`passes.${type}.`.length) }]
            : [],
        )}
        onUpdate={onUpdate}
        onCancelGesture={onCancelGesture}
        title={title}
        level={
          decorView !== undefined && row?.tool != null ? (
            <FeedsLevel
              view={decorView}
              ownLevel={f?.level}
              machineLevel={machineFeedsLevel(plan)}
              toolpath={entry?.toolpath}
              outdated={entry !== undefined && (entry.stale || entry.pendingApply === true)}
              // a roughing operation's cutting pass: its terraces or its clearing
              passType={rough ? (decorView.kind === 'chamfer' ? 'chamfer' : 'clear') : type}
              units={units}
              readOnly={readOnly}
              onLevel={(level) => onUpdate({ level })}
              onLoad={(load) => onUpdate({ load })}
              {...(rough
                ? {
                    adaptive: adaptiveInput(
                      decorView,
                      toolDiameter(plan, decorView.tool?.snapshotId),
                    ),
                    byEngagement: byEngagement(plan, decorView),
                  }
                : {})}
            />
          ) : undefined
        }
      />
    </section>
  )
}
