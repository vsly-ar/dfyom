// The operation inspector's Z reference (hardening DF69), for the first plan operation of a tool
// run only: "Z from" (the tool-change row's menu, ToolChanges.tsx) with the run's `plan.zRef`
// findings, and the touch-off spot's X and Y in the project units, the keyboard way to move the
// spot the viewport drags. Entering one commits `plan.operation.update { zRef: { surface?, at } }`
// with the other kept (the stored surface kept); a moved spot offers "Use default spot".
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/z-reference.md#implementation-notes-df69
import { useState } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO, PlanOperationDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import type { Quantity } from '../../../../core/quantity/quantity'
import { flatnessLength } from '../../messages/library'
import { planMessages, sentence } from '../../messages/plan'
import { Field, QuantityInput, type FieldMessage } from '../../ui'
import { defaultUnit } from '../design/model'
import { feedQuantity, findingNames } from './model'
import { fieldMessages } from './fieldMessages'
import { usePlanCommand, usePlanState } from './plan-store'
import { ZRefButton } from './ToolChanges'
import { ZRefPickDialog } from './ZRefPickDialog'

const m = planMessages.toolChanges

export function ZRefFields({
  plan,
  op,
  tool,
  units,
  readOnly,
  findings,
}: {
  plan: PlanDTO
  op: PlanOperationDTO
  /** The run's tool name, for the button's accessible name. */
  tool: string
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
}): React.JSX.Element | null {
  const call = usePlanCommand()
  const run = usePlanState((s) => s.data?.zRefs.find((r) => r.planOperationId === op.id))
  const [refusal, setRefusal] = useState<string | undefined>(undefined)
  const [picking, setPicking] = useState(false)
  if (run === undefined) return null
  // DF670: an error of the run's reference offers the semi-manual pick as its fix
  const pickable = !readOnly && (run.pickable ?? []).length > 0
  const z = run.zRef
  const stored = op.zRef
  const surface = stored?.surface === undefined ? {} : { surface: stored.surface }
  const update = async (zRef: object | null) => {
    const r = await call('plan.operation.update', {
      planId: plan.id,
      planOperationId: op.id,
      zRef,
    })
    setRefusal(r.ok ? undefined : m.zRefused(sentence(r.error.message)))
  }
  const commit = (axis: 0 | 1, q: Quantity) => {
    if (z === null) return
    const at = [`${z.at[0]} mm`, `${z.at[1]} mm`]
    at[axis] = q.source
    void update({ ...surface, at })
  }
  const zMessages: FieldMessage[] = [
    ...fieldMessages(findings, 'zRef', units, findingNames(plan)).map((f) =>
      pickable && f.severity === 'error'
        ? { ...f, fix: { label: m.zPickFix, onApply: () => setPicking(true) } }
        : f,
    ),
    ...(refusal === undefined
      ? []
      : [{ id: 'refused', severity: 'error' as const, text: refusal }]),
    // DF1132: an uneven stock's raw top: how much it may be off where it is not touched
    ...(z?.top !== true || run.place?.raw === undefined
      ? []
      : [
          {
            id: 'zRef.raw',
            severity: 'note' as const,
            text: m.zUneven(flatnessLength(run.place.raw.off, units), run.place.raw.over === true),
          },
        ]),
    // DF1215: a choice makes no toolpath stale, so no Apply appears: it is in the next export
    ...(stored === undefined
      ? []
      : [{ id: 'zRef.export', severity: 'note' as const, text: m.zAtExport }]),
  ]
  const moved: FieldMessage[] =
    stored?.at === undefined
      ? []
      : [
          {
            id: 'zRef.at.entered',
            severity: 'note',
            text: m.zSpotMoved,
            ...(readOnly
              ? {}
              : {
                  fix: {
                    label: m.zSpotDefault,
                    onApply: () => void update(stored.surface === undefined ? null : surface),
                  },
                }),
          },
        ]
  const unit = defaultUnit('length', units)
  // DF1592: no place clear of the workholding: none is named
  const spot = (axis: 0 | 1) =>
    z === null || z.blocked === true ? undefined : feedQuantity('stepdown', z.at[axis], units)
  return (
    <>
      <Field
        label={m.zFrom}
        messages={zMessages}
        readOnly={readOnly}
        kind="toggle"
        info={planMessages.inspector.tips.zFrom}
      >
        <ZRefButton
          planId={plan.id}
          run={run}
          tool={tool}
          units={units}
          editable={!readOnly}
          storedSurface={stored?.surface}
          stored={stored !== undefined}
          onRefused={setRefusal}
        />
      </Field>
      <ZRefPickDialog
        open={picking}
        onOpenChange={setPicking}
        planId={plan.id}
        run={run}
        units={units}
      />
      {z === null ? null : (
        <>
          <QuantityInput
            label={m.zSpotX}
            info={planMessages.inspector.tips.zSpotX}
            stepKind="xy"
            kind="length"
            defaultUnit={unit}
            value={spot(0)}
            readOnly={readOnly}
            messages={moved}
            onCommit={(q) => commit(0, q)}
          />
          <QuantityInput
            label={m.zSpotY}
            info={planMessages.inspector.tips.zSpotY}
            stepKind="xy"
            kind="length"
            defaultUnit={unit}
            value={spot(1)}
            readOnly={readOnly}
            onCommit={(q) => commit(1, q)}
          />
        </>
      )}
    </>
  )
}
