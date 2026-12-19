// The Plan dock's Feeds tab, per finishing pass (v0.7 PW6, proposal § Per-pass feeds): one group
// per enabled `walls` or `floor` pass of the operation, titled by the pass, with the fields it
// enters (`FINISH_FEED_FIELDS`: walls spindle speed and feed rate; floor also plunge rate and
// stepover) as today's FeedField over the pass's resolved feeds (`plan.operation.list`
// `finishFeeds`). A commit sends `plan.operation.update { passes: [{ id, feeds: { overrides } }] }`;
// a finishing pass has no preset, auto mode or locks of its own (its cutting pass's).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw6
import { FINISH_FEED_FIELDS } from '../../../../../core/plan/passes/fields'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { operationPasses, type FlatOperation } from '../../../../../core/plan/passes/persisted'
import type {
  FeedField as FeedFieldName,
  PlanDTO,
  PlanOperationDTO,
} from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { InspectorGroup } from '../../../ui'
import { FeedField } from '../FeedField'
import { Slot } from '../field-slot'
import { toolDiameter, type FeedView, type PlanOperationView } from '../model'
import { passName } from './PassesTab'

const HIDDEN = { state: 'hidden' } as const

export function FinishFeeds({
  plan,
  planOp,
  op,
  view,
  units,
  readOnly,
  onPasses,
  onCancelGesture,
}: {
  plan: PlanDTO
  planOp: PlanOperationDTO
  op: FlatOperation
  view: PlanOperationView
  units: UnitSystem
  readOnly: boolean
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element | null {
  const finishing = operationPasses(plan, planOp).filter(
    (p): p is typeof p & { type: 'walls' | 'floor' } =>
      (p.type === 'walls' || p.type === 'floor') &&
      p.enabled &&
      view.finishFeeds?.[p.type] !== undefined,
  )
  if (finishing.length === 0) return null
  return (
    <>
      {finishing.map((p) => {
        const resolved = view.finishFeeds![p.type]!
        const feeds = Object.fromEntries(
          Object.entries(resolved).map(([f, v]) => [
            f,
            v === null ? null : { ...v, locked: false, recommended: null, lock: HIDDEN },
          ]),
        ) as Record<FeedFieldName, FeedView | null>
        // the pass's own entries in the shape FeedField reads (an operation's)
        const passOp: FlatOperation = { ...op, overrides: p.feeds?.overrides ?? {} }
        const passView: PlanOperationView = { ...view, feeds, presetName: null }
        return (
          <section key={p.id} data-plan-pass-feeds={p.id}>
            <InspectorGroup
              title={planMessages.workbench.passFeeds(passName(p.type, view.kind))}
              info={planMessages.workbench.tips.passFeeds}
            >
              {FINISH_FEED_FIELDS[p.type]
                .filter((f) => feeds[f] != null)
                .map((f) => (
                  <Slot key={f} field={`passes.${p.id}.${f}`}>
                    <FeedField
                      field={f}
                      op={passOp}
                      view={passView}
                      units={units}
                      readOnly={readOnly}
                      findings={[]}
                      onSet={(source, gesture) =>
                        onPasses([{ id: p.id, feeds: { overrides: { [f]: source } } }], gesture)
                      }
                      onLock={() => undefined}
                      onCancelGesture={onCancelGesture}
                      toolDiameter={toolDiameter(plan, view.tool?.snapshotId)}
                    />
                  </Slot>
                ))}
            </InspectorGroup>
          </section>
        )
      })}
    </>
  )
}
