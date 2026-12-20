// A tool's stickout in the plan (hardening DF945 TS3, DF966): empty with the recommended one as
// its placeholder, or the one set, for every operation and pass that uses the tool copy. Its (i)
// says what decides the recommended one and the tool's range. Shared by the operation's Tool setup,
// a roughing, decorative or skin pass's own tool, and a setup's Z0 tool.
// Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
import { focusCountsFrom } from '../../../../core/plan/laser-marks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { setStickoutOf } from '../../../../core/plan/set-stickout'
import { toolStickout, type PlanStickout } from '../../../../core/plan/stickout'
import type { UnitSystem } from '../../../../core/project/document'
import { planMessages } from '../../messages/plan'
import { stickoutValue } from '../../messages/stickout'
import { useRegion2d } from '../../shell/ShellContext'
import { FieldIcon, QuantityInput } from '../../ui'
import type { HelpTip } from '../../ui/info/help-tip'
import { defaultUnit, quantityOf } from '../design/model'
import type { fieldMessages } from './fieldMessages'
import { loadedPlanOf } from './model'
import { stickoutInfo } from './stickout-view'

const t = planMessages.inspector

/** A tool copy's stickout as shown: the number, whether a laser's focus counts from it, its (i). */
export interface ShownStickout {
  readonly planned: PlanStickout
  readonly exact: boolean
  readonly info: HelpTip
}

/** The stickout of tool copy `toolId`; undefined without one or while the plan does not load. */
export function useStickout(
  plan: PlanDTO,
  units: UnitSystem,
): (toolId: string | undefined) => ShownStickout | undefined {
  const port = useRegion2d()
  return (toolId) => {
    const loaded = toolId === undefined ? undefined : loadedPlanOf({ unitSystem: units }, plan)
    if (loaded === undefined || toolId === undefined) return undefined
    return toolStickout(loaded, toolId, port).mapOr<ShownStickout | undefined>(
      undefined,
      (planned) => {
        const exact = focusCountsFrom(loaded, toolId, planned.stickout, port)
        const { what, unset, more } = t.tips.stickout
        const why = stickoutInfo(loaded, planned, units, { exact, port })
        return { planned, exact, info: { what, why, unset, more } }
      },
    )
  }
}

export function StickoutField({
  plan,
  toolId,
  units,
  readOnly,
  label = t.stickout,
  messages = [],
  onSet,
  onCancelGesture,
}: {
  plan: PlanDTO
  /** The tool copy in the plan. */
  toolId: string | undefined
  units: UnitSystem
  readOnly: boolean
  label?: string
  /** The field's findings. */
  messages?: ReturnType<typeof fieldMessages>
  /** The stickout as entered; null = the recommended one. */
  onSet: (source: string | null, gesture?: string) => void
  onCancelGesture?: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const shown = useStickout(plan, units)(toolId)
  const set = toolId === undefined ? undefined : setStickoutOf(plan, toolId)
  const recommended =
    shown === undefined ? undefined : stickoutValue(shown.planned.recommended, units)
  return (
    <QuantityInput
      label={label}
      stepKind="xy"
      stepKey="plan.stickout"
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={set === undefined ? undefined : quantityOf(set)}
      optional
      {...(recommended === undefined ? {} : { placeholder: recommended, stepFrom: recommended })}
      illustration={<FieldIcon name="stickout" />}
      info={shown?.info ?? t.tips.stickout}
      readOnly={readOnly}
      messages={[
        ...messages,
        ...(set === undefined
          ? []
          : [
              {
                id: 'stickout.entered',
                severity: 'note' as const,
                text: t.sourceTag.override,
                ...(readOnly
                  ? {}
                  : { fix: { label: t.useRecommendedStickout, onApply: () => onSet(null) } }),
              },
            ]),
      ]}
      onCommit={(q, gesture) => onSet(q?.source ?? null, gesture)}
      {...(onCancelGesture === undefined ? {} : { onCancelGesture })}
    />
  )
}
