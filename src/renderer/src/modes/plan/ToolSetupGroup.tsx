// The operation inspector's Tool setup accordion (Cut tab, closed by default): the stickout (the
// recommended one or the user's, for the tool's whole plan) and the Z reference of the tool run the operation starts
// (ZRefFields.tsx, DF69). Docs: docs/conventions/inspector-layout.md#per-inspector-target-layout,
// docs/modes/z-reference.md#implementation-notes-df69
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { Quantity } from '../../../../core/quantity/quantity'
import { planMessages } from '../../messages/plan'
import { FieldIcon, InspectorGroup, QuantityInput } from '../../ui'
import { defaultUnit, quantityOf } from '../design/model'
import { severityOf, Slot } from './field-slot'
import { fieldMessages } from './fieldMessages'
import { feedQuantity, type PlanOperationView } from './model'
import { ZRefFields } from './ZRefFields'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'

const t = planMessages.inspector

export function ToolSetupGroup({
  plan,
  op,
  view,
  tool,
  units,
  readOnly,
  findings,
  onUpdate,
  onCancelGesture,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView | undefined
  /** The operation's tool name. */
  tool: string
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  /** One `plan.operation.update`; `gesture` for a live adjust-panel step. */
  onUpdate: (args: object, gesture?: string) => void
  /** Escape in a field's adjust popover (QuantityInput `onCancelGesture`). */
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const lengthUnit = defaultUnit('length', units)
  const stickoutValue: Quantity | undefined =
    op.stickout !== undefined
      ? quantityOf(op.stickout)
      : view?.stickout != null
        ? feedQuantity('stepdown', view.stickout, units)
        : undefined
  const severity = severityOf(
    findings.filter((w) => w.field !== undefined && (w.field === 'stickout' || w.field === 'zRef')),
  )
  return (
    <InspectorGroup
      title={t.groups.toolSetup}
      collapsible
      rememberKey="plan.toolSetup"
      summary={t.toolSetupSummary(stickoutValue?.source)}
      severity={severity}
    >
      <Slot field="stickout">
        <QuantityInput
          label={t.stickout}
          stepKind="xy"
          kind="length"
          defaultUnit={lengthUnit}
          value={stickoutValue}
          illustration={<FieldIcon name="stickout" />}
          info={t.tips.stickout}
          readOnly={readOnly}
          messages={[
            ...fieldMessages(findings, 'stickout'),
            ...(op.stickout !== undefined
              ? [
                  {
                    id: 'stickout.entered',
                    severity: 'note' as const,
                    text: t.sourceTag.override,
                    ...(readOnly
                      ? {}
                      : {
                          fix: {
                            label: t.useRecommendedStickout,
                            onApply: () => onUpdate({ stickout: null }),
                          },
                        }),
                  },
                ]
              : []),
          ]}
          onCommit={(q, gesture) => onUpdate({ stickout: q.source }, gesture)}
          onCancelGesture={onCancelGesture}
        />
      </Slot>
      {/* DF69: the Z reference of the tool run this operation starts */}
      <Slot field="zRef">
        <ZRefFields
          plan={plan}
          op={op}
          tool={tool}
          units={units}
          readOnly={readOnly}
          findings={findings}
        />
      </Slot>
    </InspectorGroup>
  )
}
