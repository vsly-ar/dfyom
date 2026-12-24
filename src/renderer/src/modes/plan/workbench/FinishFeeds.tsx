// The Plan dock's Feeds tab, per finishing pass (v0.7 PW6, proposal § Per-pass feeds): one group
// per enabled `walls` or `floor` pass of the operation, titled by the pass, with the fields it
// enters (`FINISH_FEED_FIELDS`: walls spindle speed and feed rate; floor also plunge rate and
// stepover) as today's FeedField over the pass's resolved feeds (`plan.operation.list`
// `finishFeeds`). A commit sends `plan.operation.update { passes: [{ id, feeds: { overrides } }] }`;
// a finishing pass has no preset, auto mode or locks of its own (its cutting pass's).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw6
import type { PlanWarning } from '../../../../../core/plan/checks'
import { isCoverPattern } from '../../../../../core/plan/passes/cover'
import { FINISH_FEED_FIELDS, hasOwnTool } from '../../../../../core/plan/passes/fields'
import { floorPlanOperationId } from '../../../../../core/plan/passes/floor-tool'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { operationPasses, type FlatOperation } from '../../../../../core/plan/passes/persisted'
import type {
  FeedField as FeedFieldName,
  PassDTO,
  PlanDTO,
  PlanOperationDTO,
} from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { InspectorGroup } from '../../../ui'
import { FeedField } from '../FeedField'
import { Slot } from '../field-slot'
import { toolDiameter, type FeedView, type PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { passName } from './PassesTab'

const HIDDEN = { state: 'hidden' } as const

type FinishPassDTO = PassDTO & { readonly type: 'walls' | 'floor' }

/**
 * The row of `plan.operation.list` finishing pass `pass` of `op` is resolved in: the operation's,
 * or its own (`<op>_floor`) where it has a tool of its own; undefined while that is not listed.
 */
export const finishRow = (
  operations: readonly PlanOperationView[] | undefined,
  op: Pick<FlatOperation, 'id' | 'tileOf'>,
  view: PlanOperationView,
  pass: Pick<PassDTO, 'type' | 'tool'>,
): PlanOperationView | undefined =>
  hasOwnTool(pass)
    ? operations?.find((o) => o.id === floorPlanOperationId(op.tileOf ?? op.id))
    : view

/** One field of a finishing pass's own feeds. */
export function FinishFeed({
  plan,
  op,
  view,
  pass,
  type,
  field,
  units,
  readOnly,
  findings,
  onPasses,
  onCancelGesture,
}: {
  plan: PlanDTO
  op: FlatOperation
  /** The pass's row (`finishRow`). */
  view: PlanOperationView
  pass: PassDTO
  type: 'walls' | 'floor'
  field: FeedFieldName
  units: UnitSystem
  readOnly: boolean
  /** The operation's findings (`passes.<type>.<field>` ones are the pass's). */
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element | null {
  const resolved = view.finishFeeds?.[type]
  if (resolved?.[field] == null) return null
  const feeds = Object.fromEntries(
    Object.entries(resolved).map(([f, v]) => [
      f,
      v === null ? null : { ...v, locked: false, recommended: null, lock: HIDDEN },
    ]),
  ) as Record<FeedFieldName, FeedView | null>
  // the pass's own entries in the shape FeedField reads (an operation's)
  const passOp: FlatOperation = { ...op, overrides: pass.feeds?.overrides ?? {} }
  const at = `passes.${type}.${field}`
  return (
    <Slot field={at}>
      <FeedField
        field={field}
        op={passOp}
        view={{ ...view, feeds, presetName: null }}
        units={units}
        readOnly={readOnly}
        findings={findings.flatMap((f) => (f.field === at ? [{ ...f, field }] : []))}
        onSet={(source, gesture) =>
          onPasses([{ id: pass.id, feeds: { overrides: { [field]: source } } }], gesture)
        }
        onLock={() => undefined}
        onCancelGesture={onCancelGesture}
        toolDiameter={toolDiameter(plan, view.tool?.snapshotId)}
      />
    </Slot>
  )
}

export function FinishFeeds({
  plan,
  planOp,
  op,
  view,
  units,
  readOnly,
  findings,
  onPasses,
  onCancelGesture,
}: {
  plan: PlanDTO
  planOp: PlanOperationDTO
  op: FlatOperation
  view: PlanOperationView
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element | null {
  const operations = usePlanData(plan.id)?.operations
  const finishing = operationPasses(plan, planOp).flatMap((p) => {
    if (!(p.type === 'walls' || p.type === 'floor') || !p.enabled) return []
    const row = finishRow(operations, op, view, p)
    return row?.finishFeeds?.[p.type] === undefined ? [] : [{ p: p as FinishPassDTO, row }]
  })
  if (finishing.length === 0) return null
  return (
    <>
      {finishing.map(({ p, row }) => (
        <section key={p.id} data-plan-pass-feeds={p.id}>
          <InspectorGroup
            title={planMessages.workbench.passFeeds(passName(p.type, view.kind))}
            info={planMessages.workbench.tips.passFeeds}
          >
            {FINISH_FEED_FIELDS[p.type]
              // a covering pattern's stepover is with the pattern (FloorPass)
              .filter((f) => f !== 'stepover' || !isCoverPattern(p.params.floorPattern))
              .map((f) => (
                <FinishFeed
                  key={f}
                  plan={plan}
                  op={op}
                  view={row}
                  pass={p}
                  type={p.type}
                  field={f}
                  units={units}
                  readOnly={readOnly}
                  findings={findings}
                  onPasses={onPasses}
                  onCancelGesture={onCancelGesture}
                />
              ))}
          </InspectorGroup>
        </section>
      ))}
    </>
  )
}
