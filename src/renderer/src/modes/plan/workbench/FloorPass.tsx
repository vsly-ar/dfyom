// The floor finish of a facing or a flat pocket in the dock (Passes tab): the finish pattern in small pictures and,
// with a floor pass, its tool (a facing's: the operation's, or one of its own), stepover, leave and angles. The
// one place for them: shown with the floor pass and under its cutting pass's params.
// Doc: docs/modes/covering-finish.md#in-plan
import type { ComponentProps, ReactNode } from 'react'
import type { PlanWarning } from '../../../../../core/plan/checks'
import { isCoverPattern } from '../../../../../core/plan/passes/cover'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import { fieldsOf } from '../../../../../core/plan/passes/fields'
import type { FlatOperation } from '../../../../../core/plan/passes/persisted'
import type { PassDTO, PlanDTO } from '../../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../../core/project/document'
import { planMessages } from '../../../messages/plan'
import { Field, Select } from '../../../ui'
import { fieldMessages } from '../fieldMessages'
import type { PlanOperationView } from '../model'
import { usePlanData } from '../plan-store'
import { Slot } from '../field-slot'
import { PassZRef } from '../PassZRef'
import { StickoutField } from '../StickoutField'
import { StrategyGroup } from '../StrategyGroup'
import { useLibraryItems } from '../usePlan'
import { finishRow, FinishFeed } from './FinishFeeds'
import { FinishPattern } from './FinishPattern'
import { finishPatternArgs } from './workbench-model'

const w = planMessages.workbench
const OPERATION = '__operation'
const END_MILLS = new Set(['flatEndMill', 'bullNoseEndMill'])
const PREFIX = 'passes.floor.'

/** The findings with the floor pass's as its group's `strategy.<field>`. */
const ofGroup = (findings: readonly PlanWarning[]): PlanWarning[] =>
  findings.map((f) =>
    f.field?.startsWith(PREFIX) === true
      ? { ...f, field: `strategy.${f.field.slice(PREFIX.length)}` }
      : f,
  )

/** The pattern choice; without a floor pass, or with it off, it is the operation's own floor. */
export function FloorPattern({
  kind,
  plan,
  pass,
  units,
  readOnly,
  findings,
  onPasses,
}: {
  kind: 'facing' | 'pocket'
  plan: PlanDTO
  pass: PassDTO | undefined
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[]) => void
}): React.JSX.Element {
  const chosen = pass?.enabled === true ? pass.params.floorPattern : undefined
  const cover = isCoverPattern(chosen)
  return (
    <Slot field="passes.floor.pattern">
      <FinishPattern
        kind={kind}
        value={cover ? chosen : kind === 'pocket' ? 'offset' : 'lines'}
        readOnly={readOnly}
        messages={cover ? fieldMessages(ofGroup(findings), 'strategy.floorPattern', units) : []}
        onChoose={(c) => onPasses(finishPatternArgs(plan, pass, c))}
      />
    </Slot>
  )
}

export function FloorPass({
  plan,
  op,
  view,
  pass,
  units,
  readOnly,
  pattern,
  findings,
  onPasses,
  onUpdate,
  onCancelGesture,
  passInfo,
  paramViews,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView
  /** The floor pass. */
  pass: PassDTO
  units: UnitSystem
  readOnly: boolean
  /** The pattern choice, where this group has it. */
  pattern?: ReactNode
  findings: readonly PlanWarning[]
  onPasses: (passes: readonly PassArg[], gesture?: string) => void
  onUpdate: (args: object, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
  passInfo?: ComponentProps<typeof StrategyGroup>['passInfo']
  paramViews?: ComponentProps<typeof StrategyGroup>['paramViews']
}): React.JSX.Element {
  const target = op.tileOf ?? op.id
  const operations = usePlanData(plan.id)?.operations
  const row = finishRow(operations, op, view, pass)
  const tools = useLibraryItems('tool')
  const cover = isCoverPattern(pass.params.floorPattern)
  const about = ofGroup(findings)
  // a pocket's floor cuts with the pocket's tool
  const ownTool = view.kind === 'facing'
  const copy = plan.snapshots.find((s) => s.id === pass.tool)
  const current = copy?.kind === 'tool' ? copy.libraryItemId : undefined
  const options = [
    { value: OPERATION, label: w.floorToolOperation },
    ...(tools ?? [])
      .filter((t) => END_MILLS.has(String(t['type'])))
      .map((t) => ({ value: t.id, label: t.name })),
  ]
  // a copied tool no longer in the library keeps its name
  if (pass.tool !== undefined && !options.some((o) => o.value === current))
    options.push({
      value: current ?? pass.tool,
      label: String((copy?.values as { name?: unknown } | undefined)?.name ?? pass.tool),
    })
  const lead = (
    <>
      {pattern}
      {!ownTool ? null : (
        <Slot field="passes.floor.tool">
          <Field
            label={w.floorTool}
            info={w.tips.floorTool}
            messages={fieldMessages(about, 'strategy.tool', units)}
          >
            <Select
              aria-label={w.floorTool}
              options={options}
              value={pass.tool === undefined ? OPERATION : (current ?? pass.tool)}
              disabled={readOnly}
              onValueChange={(v) => onPasses([{ id: pass.id, tool: v === OPERATION ? null : v }])}
            />
          </Field>
        </Slot>
      )}
      {!ownTool || pass.tool === undefined ? null : (
        <>
          <Slot field="passes.floor.stickout">
            <StickoutField
              plan={plan}
              toolId={pass.tool}
              units={units}
              readOnly={readOnly}
              messages={fieldMessages(about, 'strategy.stickout', units)}
              onSet={(stickout) => onPasses([{ id: pass.id, stickout }])}
            />
          </Slot>
          <PassZRef
            plan={plan}
            target={target}
            type="floor"
            tool={pass.tool}
            units={units}
            readOnly={readOnly}
            findings={findings}
          />
        </>
      )}
      {cover && row !== undefined ? (
        <FinishFeed
          plan={plan}
          op={op}
          view={row}
          pass={pass}
          type="floor"
          field="stepover"
          units={units}
          readOnly={readOnly}
          findings={findings}
          onPasses={onPasses}
          onCancelGesture={onCancelGesture}
        />
      ) : null}
    </>
  )
  return (
    <StrategyGroup
      lead={lead}
      plan={plan}
      op={{ ...op, ...(pass.tool === undefined ? {} : { tool: pass.tool }) }}
      view={{
        ...(row ?? { ...view, strategy: {} }),
        kind: view.kind,
        designOperationIds: view.designOperationIds,
      }}
      units={units}
      readOnly={readOnly}
      findings={about}
      // the pictures choose a covering pattern; rows are zigzag or one way
      passKeys={fieldsOf('floor', view.kind).filter(
        (k) => k !== 'floorPattern' || (!cover && ownTool),
      )}
      title={w.passTypes.floor}
      onUpdate={onUpdate}
      onCancelGesture={onCancelGesture}
      passInfo={passInfo}
      paramViews={paramViews}
    />
  )
}
