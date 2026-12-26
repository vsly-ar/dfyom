// Strategy group of the plan inspector (v0.2, strategy editing phase 1): the operation kind's
// pass-strategy parameters, only those that apply. Choices are segmented controls (the drilling
// cycle a Select, its options by tool type); lengths and angles are QuantityInputs showing the
// entered value or the resolved default, with "Use default" on an entered one. Every edit is one
// `plan.operation.update { strategy }` command (sent as pass edits, PW4). v0.7 PW5: the Plan
// dock's Passes tab shows one group per pass, its keys only (`passKeys`, the pass type's
// `fieldsOf`), titled by the pass; v0.7 PW16: the pass's (i) on the title (its views, `passInfo`)
// and its fields' sketches (`paramViews`). Doc: docs/conventions/ui.md#plan-mode-task-37
// (Strategy), docs/modes/plan-v0.1.md#pass-strategies-v01
import type { ReactNode } from 'react'
import type { PlanWarning } from '../../../../core/plan/checks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { StrategyKey } from '../../../../core/plan/strategy'
import type { UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { fail, Ok, type AppResult } from '../../../../shared/result'
import { planMessages } from '../../messages/plan'
import {
  Field,
  FieldIcon,
  QuantityInput,
  SegmentedControl,
  Select,
  type FieldIconName,
  type FieldMessage,
  type StepKind,
  type ActiveView,
  type TipContent,
  InspectorGroup,
} from '../../ui'
import { defaultUnit, quantityOf } from '../design/model'
import { fieldMessages } from './fieldMessages'
import { Slot } from './field-slot'
import {
  ANGLE_KEYS,
  CHOICE_KEYS,
  ownPassKeys,
  shownStrategyKeys,
  strategyQuantity,
  toolDiameter,
  type PlanOperationView,
} from './model'
import { toolValues } from './snapshot-values'
import { CutSizeLine } from './CutSize'
import { MarginSides } from './MarginSides'
import type { HelpTip } from '../../ui/info/help-tip'
import type { FlatOperation } from '../../../../core/plan/passes/persisted'

const t = planMessages.inspector
const s = t.strategy

/** Values each choice offers, per kind (a profile enters by ramp or plunge, a chamfer is plunged or contoured). */
function choiceValues(key: StrategyKey, kind: PlanOperationView['kind']): readonly string[] {
  switch (key) {
    case 'direction':
    case 'finishDirection':
      return ['climb', 'conventional']
    // PW13: the walls pass's leads, the clearing's order
    case 'lead':
      return ['arc', 'line', 'none']
    case 'order':
      return ['depth', 'region']
    case 'pattern':
    case 'floorPattern':
      return ['zigzag', 'oneWay']
    case 'axis':
      return ['x', 'y']
    case 'springPass':
    case 'bothWays':
    case 'outline':
    case 'toolOut':
    case 'testStrip':
      return ['off', 'on']
    case 'spotMotion':
      return ['swirl', 'touch']
    case 'workAreaClip':
      return ['off', 'x', 'y', 'xy']
    case 'entry':
      return kind === 'profile'
        ? ['ramp', 'plunge']
        : kind === 'chamfer'
          ? ['plunge', 'contour']
          : ['helix', 'ramp', 'plunge']
    default:
      return []
  }
}

const ICON: Partial<Record<StrategyKey, FieldIconName>> = {
  overshoot: 'length',
  helixDiameter: 'diameter',
  rampAngle: 'chamfer',
  finishAllowance: 'allowance',
  finishStepdown: 'finishStepdown',
  peckDepth: 'depth',
  chipBreakBack: 'chipBreak',
  helixPitch: 'stepdown',
  breakthrough: 'breakthrough',
  floorAllowance: 'allowance',
  peckDecrement: 'depth',
  minPeck: 'depth',
  stockRadial: 'allowance',
  stockAxial: 'allowance',
  leadRadius: 'diameter',
  helixAngle: 'chamfer',
  sizeAdjustment: 'diameter',
  // PW14
  depthMax: 'depth',
  pitch: 'stepover',
  lineInterval: 'stepover',
  overscan: 'length',
  scallop: 'allowance',
  // DF1360
  press: 'depth',
  spacing: 'stepover',
  // DF886
  tipOffset: 'depth',
  strokeLength: 'length',
  boundaryOffset: 'allowance',
  angle: 'rowAngle',
  angle2: 'rowAngle',
  centreX: 'positionX',
  centreY: 'positionY',
}

/** The strategy parameters entered as a quantity (every other key is a choice). */
type QuantityStrategyKey = Exclude<
  StrategyKey,
  | 'direction'
  | 'pattern'
  | 'axis'
  | 'entry'
  | 'cycle'
  | 'springPass'
  | 'clearing'
  | 'bothWays'
  | 'workAreaClip'
  | 'finishDirection'
  | 'floorPattern'
  | 'lead'
  | 'order'
  | 'laserPreset'
  | 'outline'
  | 'toolOut'
  | 'testStrip'
  | 'spotMotion'
  | 'marginSides'
  | NumberKey
>

/** PW14: a decorative pass's plain numbers (percent, the seed): a scalar field. */
type DecorNumberKey =
  'depthMin' | 'strokeMin' | 'overlap' | 'variation' | 'seed' | 'waves' | 'morph'
/** DF234 LZ4: and a laser mark's power (percent) and runs. */
type NumberKey = DecorNumberKey | 'power' | 'passes' | 'dwell'
const NUMBER_STEP: Record<NumberKey, StepKind> = {
  power: 'small',
  passes: 'small',
  // DF1359: tenths of a second
  dwell: 'small',
  depthMin: 'small',
  strokeMin: 'small',
  overlap: 'small',
  variation: 'small',
  seed: 'small',
  waves: 'small',
  morph: 'small',
}
const isNumberKey = (key: StrategyKey): key is NumberKey => key in NUMBER_STEP

/** Adjust steps per strategy length (inspector-layout.md § Step assignment per field). */
const STRATEGY_STEP: Record<QuantityStrategyKey, StepKind> = {
  overshoot: 'small',
  helixDiameter: 'small',
  rampAngle: 'angle',
  finishAllowance: 'fit',
  finishStepdown: 'stepdown',
  cornerRadius: 'fit',
  peckDepth: 'stepdown',
  chipBreakBack: 'fit',
  helixPitch: 'stepdown',
  breakthrough: 'depth',
  floorAllowance: 'fit',
  peckDecrement: 'fit',
  minPeck: 'fit',
  stockRadial: 'fit',
  stockAxial: 'fit',
  leadRadius: 'small',
  helixAngle: 'angle',
  // FR1: hundredths of a mm
  sizeAdjustment: 'tolerance',
  // PW14
  depthMax: 'fit',
  pitch: 'small',
  scallop: 'fit',
  tipOffset: 'fit',
  strokeLength: 'small',
  boundaryOffset: 'small',
  // DF891
  margin: 'small',
  angle: 'angle',
  angle2: 'angle',
  // PW15
  centreX: 'small',
  centreY: 'small',
  hub: 'small',
  spot: 'small',
  press: 'fit',
  spacing: 'small',
  ramp: 'small',
  speed: 'small',
  zStepPerPass: 'fit',
  // LZ6
  lineInterval: 'fit',
  overscan: 'small',
}
const isQuantityKey = (key: StrategyKey): key is QuantityStrategyKey => key in STRATEGY_STEP

export function isThrough(
  plan: PlanDTO,
  view: Pick<PlanOperationView, 'designOperationIds'>,
): boolean {
  const design = plan.design.part.operations.find((o) => o.id === view.designOperationIds[0])
  // a through profile has no depth (a blind `on` groove stops at its depth: no breakthrough)
  if (design?.kind === 'profile') return (design as { depth?: unknown }).depth === undefined
  // a pattern's through pocket (patterns P4)
  if (design?.kind === 'pocket') return (design as { through?: boolean }).through === true
  // DF147 SL3: a through Line
  if (design?.kind === 'line') return (design as { depth?: unknown }).depth === 'through'
  return (design as { bottom?: string } | undefined)?.bottom === 'through'
}

export function StrategyGroup({
  plan,
  op,
  view,
  units,
  readOnly,
  findings,
  onUpdate,
  onCancelGesture,
  passKeys,
  title = t.groups.strategy,
  slope = false,
  ownPass = false,
  paramViews,
  passInfo,
  lead,
  tail,
}: {
  plan: PlanDTO
  op: FlatOperation
  view: PlanOperationView
  units: UnitSystem
  readOnly: boolean
  findings: readonly PlanWarning[]
  /** PW5: only these keys (a pass's own, `fieldsOf`); absent: every key of the kind. */
  passKeys?: readonly StrategyKey[] | undefined
  /** DF280 slice 2: a slope finish: its `angle` is the pass direction, Across | Along. */
  slope?: boolean
  /** A decorative pass or a slope finish: all of `passKeys` apply (`ownPassKeys`). */
  ownPass?: boolean
  /** The group's title (PW5: the pass's name). */
  title?: string
  /** PW16: a field's (i) views (its sketch from real data), by key; none: a plain (i). */
  paramViews?:
    | ((
        key: StrategyKey,
        strategy: PlanOperationView['strategy'],
      ) => readonly ActiveView[] | undefined)
    | undefined
  /** PW16: the pass's active (i) on the title: its tip, views and stable id. */
  passInfo?:
    { tip: TipContent; label: string; views: readonly ActiveView[]; id: string } | undefined
  /**
   * U9: the pass's own fields before its params, inside the group under its title (a roughing
   * or decorative pass's Tool), not above the title where they read as the operation's.
   */
  lead?: ReactNode
  /** FP1: after its params, before the More row (a facing's finish pattern). */
  tail?: ReactNode
  /** One `plan.operation.update`; `gesture` for a live adjust-panel step. */
  onUpdate: (args: object, gesture?: string) => void
  /** Escape in a field's adjust popover (QuantityInput `onCancelGesture`). */
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const set = (key: StrategyKey, value: string | null, gesture?: string) =>
    onUpdate({ strategy: { [key]: value } }, gesture)
  const keys =
    ownPass && passKeys !== undefined
      ? ownPassKeys(view.kind, passKeys)
      : shownStrategyKeys(view.kind, view.strategy, isThrough(plan, view)).filter(
          (k) => passKeys === undefined || passKeys.includes(k),
        )
  const toolType = toolValues(plan, op.tool)?.type
  const toolD = toolDiameter(plan, op.tool)

  // S5: entry details, allowance and finish stepdown are rarely changed: a More row (DF256:
  // a facing's overshoot and its clip are main fields)
  // (inspector-layout.md § Per-inspector target layout), open while a problem is in it
  // (a pass whose keys are all rare, the walls pass, shows them in the open group)
  // PW13: the advanced options stay behind More even then
  const rareKeys = keys.filter((k) => !ADVANCED_KEYS.has(k)).every((k) => RARE_KEYS.has(k))
    ? ADVANCED_KEYS
    : RARE_KEYS
  const rare = keys.filter((k) => rareKeys.has(k))
  // DF136 H2 (Q208): the thin-wall hint opens it too (its fix is the point)
  const rareProblem = findings.some(
    (w) =>
      (w.severity !== 'info' || w.code === 'plan.thinWallFinish') &&
      rare.some((k) => w.field === `strategy.${k}`),
  )
  /** Q208: the thin-wall hint's fix sets the finish stepdown it suggests. */
  const withFixes = (key: StrategyKey, messages: FieldMessage[]): FieldMessage[] => {
    // DF255/DF256: a facing past the travel or work area offers to clip it on that axis
    if (key === 'overshoot' && !readOnly) {
      const now = String(view.strategy['workAreaClip'] ?? 'off')
      const own = findings.filter((w) => w.field === 'strategy.overshoot')
      return messages.map((m) => {
        // `fieldMessages` ids end with the finding's index among the field's
        const axis = own[Number(m.id.split(':').at(-1))]?.params['clip']
        if (axis !== 'x' && axis !== 'y') return m
        const next = now === 'off' || now === axis ? axis : 'xy'
        return {
          ...m,
          fix: { label: s.clipFix(axis.toUpperCase()), onApply: () => set('workAreaClip', next) },
        }
      })
    }
    if (key !== 'finishStepdown' || readOnly) return messages
    const hint = findings.find((w) => w.code === 'plan.thinWallFinish')
    const suggested = hint?.params?.['suggested']
    if (typeof suggested !== 'number') return messages
    const q = strategyQuantity('finishStepdown', suggested, units)
    if (q === undefined) return messages
    return messages.map((m) =>
      m.id.startsWith('plan.thinWallFinish:')
        ? { ...m, fix: { label: s.useStep(q.source), onApply: () => set(key, q.source) } }
        : m,
    )
  }
  const field = (key: StrategyKey) => {
    const resolved = view.strategy[key]
    const label = s.labels[key]
    // DF280 slice 2: a slope finish runs across the slope (angle 0, the default) or along it
    if (key === 'angle' && slope) {
      const along = typeof resolved === 'number' && resolved >= 45
      return (
        <Slot key={key} field="strategy.angle">
          <Field
            label={s.slopeDirection}
            kind="toggle"
            readOnly={readOnly}
            info={s.tips.slopeDirection}
            messages={fieldMessages(findings, 'strategy.angle', units)}
          >
            <SegmentedControl<string>
              label={s.slopeDirection}
              options={['across', 'along'].map((v) => ({
                value: v,
                label: s.choices['slopeDirection']?.[v] ?? v,
              }))}
              value={along ? 'along' : 'across'}
              disabled={readOnly}
              onValueChange={(v) => {
                if ((v === 'along') !== along) set('angle', v === 'along' ? '90°' : null)
              }}
            />
          </Field>
        </Slot>
      )
    }
    // DF891 PM3: the slope pass margin's sides, four toggles by part side
    if (key === 'marginSides')
      return (
        <Slot key={key} field="strategy.marginSides">
          <Field
            label={label}
            kind="toggle"
            readOnly={readOnly}
            info={s.tips.marginSides}
            messages={fieldMessages(findings, 'strategy.marginSides', units)}
          >
            <MarginSides
              label={label}
              value={typeof resolved === 'string' ? resolved : ''}
              disabled={readOnly}
              onChange={(v) => set('marginSides', v)}
            />
          </Field>
        </Slot>
      )
    if (key === 'cycle')
      return (
        <Slot key={key} field="strategy.cycle">
          <CycleField
            key={key}
            value={String(resolved ?? '')}
            stored={op.strategy.cycle !== undefined}
            toolType={toolType}
            readOnly={readOnly}
            messages={fieldMessages(findings, 'strategy.cycle')}
            onChange={(v) => set('cycle', v)}
          />
        </Slot>
      )
    // AC1: the clearing strategy, a Select (more strategies to come: rest, trochoidal)
    if (key === 'clearing')
      return (
        <Slot key={key} field="strategy.clearing">
          <Field label={label} readOnly={readOnly} info={s.tips.clearing}>
            <Select
              options={['offset', 'adaptive'].map((v) => ({
                value: v,
                label: s.choices['clearing']?.[v] ?? v,
              }))}
              value={String(resolved ?? 'offset')}
              disabled={readOnly}
              onValueChange={(v) => {
                if (v !== String(resolved ?? 'offset')) set('clearing', v === 'offset' ? null : v)
              }}
            />
          </Field>
        </Slot>
      )
    if (CHOICE_KEYS.has(key))
      return (
        <Slot key={key} field={`strategy.${key}`}>
          <Field
            label={label}
            kind="toggle"
            readOnly={readOnly}
            info={key === 'bothWays' && view.kind === 'facing' ? s.tips.coverBothWays : s.tips[key]}
            views={paramViews?.(key, view.strategy)}
            viewsId={`plan.param.${key}`}
            // DF256: the stock a clipped facing cannot reach
            {...(key === 'workAreaClip'
              ? { messages: fieldMessages(findings, `strategy.${key}`, units) }
              : {})}
          >
            <SegmentedControl<string>
              label={label}
              options={choiceValues(key, view.kind).map((v) => ({
                value: v,
                label: s.choices[key]?.[v] ?? v,
              }))}
              value={String(resolved ?? choiceDefault(key, view.strategy))}
              disabled={readOnly}
              onValueChange={(v) => {
                if (v !== resolved || op.strategy[key] === undefined) set(key, v)
              }}
            />
          </Field>
        </Slot>
      )
    if (isNumberKey(key)) {
      const stored = op.strategy[key]
      return (
        <Slot key={key} field={`strategy.${key}`}>
          <StrategyNumber
            strategyKey={key}
            label={label}
            stored={typeof stored === 'number' ? stored : undefined}
            resolved={typeof resolved === 'number' ? resolved : undefined}
            readOnly={readOnly}
            findings={fieldMessages(findings, `strategy.${key}`, units)}
            onSet={(v, gesture) => set(key, v, gesture)}
            onCancelGesture={onCancelGesture}
          />
        </Slot>
      )
    }
    if (!isQuantityKey(key)) return null
    const stored = op.strategy[key] as QuantityDTO | undefined
    const throughDepth = view.throughDepth ?? null
    const cutDepth =
      key === 'breakthrough' && throughDepth !== null && typeof resolved === 'number' ? (
        <CutDepthField
          key="cutDepth"
          throughDepth={throughDepth}
          breakthrough={resolved}
          units={units}
          readOnly={readOnly}
          onSet={(v, gesture) => set('breakthrough', v, gesture)}
          onCancelGesture={onCancelGesture}
        />
      ) : null
    // FR1: the cut size line under the size adjustment (docs/modes/fits.md#ui)
    const cutSize =
      key === 'sizeAdjustment' ? (
        <CutSizeLine
          key="cutSize"
          design={plan.design.part.operations.find((o) => o.id === view.designOperationIds[0])}
          adjustment={stored}
          units={units}
          readOnly={readOnly}
          onSet={(v) => set('sizeAdjustment', v)}
          onCancelGesture={onCancelGesture}
        />
      ) : null
    return [
      cutDepth,
      <Slot key={key} field={`strategy.${key}`}>
        <StrategyQuantity
          strategyKey={key}
          label={label}
          stored={stored}
          resolved={
            typeof resolved === 'number' ? resolved : quantityDefault(key, view.strategy, toolD)
          }
          units={units}
          readOnly={readOnly}
          findings={withFixes(key, fieldMessages(findings, `strategy.${key}`, units))}
          views={paramViews?.(key, view.strategy)}
          onSet={(v, gesture) => set(key, v, gesture)}
          onCancelGesture={onCancelGesture}
        />
      </Slot>,
      cutSize,
    ]
  }

  return (
    <InspectorGroup
      title={title}
      {...(passInfo === undefined
        ? {}
        : {
            info: passInfo.tip,
            infoLabel: passInfo.label,
            views: passInfo.views,
            viewsId: passInfo.id,
          })}
    >
      {lead}
      {keys.filter((k) => !rareKeys.has(k)).map(field)}
      {tail}
      {rare.length > 0 ? (
        <InspectorGroup.More
          fields={rare.map((k) => s.labels[k])}
          rememberKey="plan.strategyMore"
          forceOpen={rareProblem}
        >
          {rare.map(field)}
        </InspectorGroup.More>
      ) : null}
    </InspectorGroup>
  )
}

/**
 * A choice's shown value when it resolves to nothing (absent = its default): PW13's walls
 * direction follows the clearing's, leads are arcs, the order is by depth.
 */
function choiceDefault(key: StrategyKey, resolved: PlanOperationView['strategy']): string {
  switch (key) {
    case 'springPass':
    case 'bothWays':
    case 'workAreaClip':
      return 'off'
    case 'spotMotion':
      return 'swirl'
    case 'finishDirection':
      return String(resolved['direction'] ?? 'climb')
    // DF1002: the floor level's pattern follows the clearing's
    case 'floorPattern':
      return String(resolved['pattern'] ?? 'zigzag')
    case 'lead':
      return 'arc'
    case 'order':
      return 'depth'
    default:
      return ''
  }
}

/** PW13: a length or angle shown when it resolves to nothing: the lead radius D/2, the helix angle the ramp angle's. */
function quantityDefault(
  key: StrategyKey,
  resolved: PlanOperationView['strategy'],
  toolD: number | undefined,
): number | undefined {
  if (key === 'leadRadius') return toolD === undefined ? undefined : toolD / 2
  // FR1: absent is 0 (DF891: a slope pass's margin too)
  if (key === 'sizeAdjustment' || key === 'margin') return 0
  if (key === 'helixAngle') {
    const ramp = resolved['rampAngle']
    return typeof ramp === 'number' ? ramp : undefined
  }
  return undefined
}

/**
 * PW14: a decorative pass's percent or seed: a bare number, the entered value or the resolved
 * default (tagged), "Use default" on an entered one.
 */
export function StrategyNumber({
  strategyKey,
  label,
  stored,
  resolved,
  readOnly,
  findings,
  onSet,
  onCancelGesture,
}: {
  strategyKey: NumberKey
  label: string
  stored: number | undefined
  resolved: number | undefined
  readOnly: boolean
  findings: FieldMessage[]
  onSet: (source: string | null, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const shown = stored ?? resolved
  const q =
    shown === undefined
      ? undefined
      : Quantity.parse(String(+shown.toFixed(2)), { kind: 'scalar', defaultUnit: '1' })
  const tag =
    stored === undefined && resolved !== undefined
      ? { text: s.defaultTag, title: s.defaultTip }
      : undefined
  const messages: FieldMessage[] =
    stored === undefined || readOnly
      ? findings
      : [
          ...findings,
          {
            id: 'strategy.source',
            severity: 'note',
            text: s.entered,
            fix: { label: s.useDefault, onApply: () => onSet(null) },
          },
        ]
  return (
    <QuantityInput
      label={label}
      kind="scalar"
      defaultUnit="1"
      value={q?.isOk() === true ? q.unwrap() : undefined}
      stepKind={NUMBER_STEP[strategyKey]}
      stepKey={`plan.strategy.${strategyKey}`}
      {...(tag !== undefined ? { tag } : {})}
      illustration={
        <FieldIcon
          name={
            strategyKey === 'seed' ? 'length' : strategyKey === 'morph' ? 'corner' : 'allowance'
          }
        />
      }
      info={s.tips[strategyKey]}
      readOnly={readOnly}
      messages={messages}
      onCommit={(v, gesture) => onSet(v.source, gesture)}
      onCancelGesture={onCancelGesture}
    />
  )
}

/**
 * PW13's advanced options (docs/plans/proposal-plan-workbench.md#implementation-pw13): always
 * behind the More row, also in a group whose other keys are all rare (the walls pass).
 */
const ADVANCED_KEYS: ReadonlySet<StrategyKey> = new Set<StrategyKey>([
  'finishDirection',
  'lead',
  'leadRadius',
  'order',
  'helixAngle',
])

/** Strategy parameters behind the group's More row (changed in under ~1 in 5 uses). */
const RARE_KEYS: ReadonlySet<StrategyKey> = new Set<StrategyKey>([
  ...ADVANCED_KEYS,
  'helixDiameter',
  'rampAngle',
  'finishAllowance',
  'finishStepdown',
  'cornerRadius',
  'springPass',
  'bothWays',
  'peckDecrement',
  'minPeck',
  // FR1: a walls pass key (the walls pass shows its keys open)
  'sizeAdjustment',
])

/**
 * A through profile's cut depth (DF23), the alternative input of Breakthrough as the chamfer's
 * Depth is of its Width: it shows the material below the stock face + the breakthrough; a commit
 * stores the breakthrough that depth gives (one `plan.operation.update`). Less than the material
 * is refused at the field.
 */
function CutDepthField({
  throughDepth,
  breakthrough,
  units,
  readOnly,
  onSet,
  onCancelGesture,
}: {
  /** mm */
  throughDepth: number
  /** Resolved breakthrough, mm. */
  breakthrough: number
  units: UnitSystem
  readOnly: boolean
  onSet: (source: string, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const material = strategyQuantity('breakthrough', throughDepth, units)?.source ?? ''
  const validate = (q: Quantity): AppResult<Quantity> =>
    q.canonical >= throughDepth - 1e-9
      ? Ok(q)
      : fail('model.invariant', 'shallower than the material', {
          issues: [{ path: ['exact'], rule: 'min', message: s.cutDepthTooShallow(material) }],
        })
  return (
    <QuantityInput
      label={s.cutDepth}
      stepKind="depth"
      stepKey="plan.cutDepth"
      kind="length"
      defaultUnit={defaultUnit('length', units)}
      value={strategyQuantity('breakthrough', throughDepth + breakthrough, units)}
      illustration={<FieldIcon name="depth" />}
      readOnly={readOnly}
      validate={validate}
      info={{ ...s.tips.cutDepth, why: s.cutDepthHint(material) }}
      onCommit={(q, gesture) => {
        const b = strategyQuantity('breakthrough', Math.max(0, q.canonical - throughDepth), units)
        if (b !== undefined) onSet(b.source, gesture)
      }}
      onCancelGesture={onCancelGesture}
    />
  )
}

function CycleField({
  value,
  stored,
  toolType,
  readOnly,
  messages,
  onChange,
}: {
  value: string
  stored: boolean
  toolType: string | undefined
  readOnly: boolean
  messages: FieldMessage[]
  onChange: (cycle: string | null) => void
}): React.JSX.Element {
  const fits =
    toolType === undefined
      ? []
      : toolType === 'drill'
        ? ['simple', 'peck', 'chipBreak']
        : toolType === 'chamferMill'
          ? ['simple']
          : ['helix']
  const names = s.choices['cycle']!
  const options = fits.map((c) => ({ value: c, label: names[c] ?? c }))
  if (value !== '' && !fits.includes(value))
    options.push({ value, label: s.notForTool(names[value] ?? value) })
  // a stored cycle that broke (another tool) gets the way back on its error
  const shown =
    stored && !readOnly
      ? messages.map((m, i) =>
          i === 0 && m.fix === undefined
            ? { ...m, fix: { label: s.useDefault, onApply: () => onChange(null) } }
            : m,
        )
      : messages
  return (
    <Field label={s.labels.cycle} messages={shown} readOnly={readOnly} info={s.tips.cycle}>
      <Select
        options={options}
        {...(value === '' ? {} : { value })}
        disabled={readOnly || options.length === 0}
        onValueChange={(v) => {
          if (v !== value || !stored) onChange(v)
        }}
      />
    </Field>
  )
}

export function StrategyQuantity({
  strategyKey,
  label,
  stored,
  resolved,
  units,
  readOnly,
  findings,
  views,
  info,
  onSet,
  onCancelGesture,
}: {
  strategyKey: QuantityStrategyKey
  label: string
  stored: QuantityDTO | undefined
  resolved: number | undefined
  units: UnitSystem
  readOnly: boolean
  findings: FieldMessage[]
  /** PW16: the field's sketch views. */
  views?: readonly ActiveView[] | undefined
  /** Its (i) in a pass where the key means something else. */
  info?: HelpTip | undefined
  onSet: (source: string | null, gesture?: string) => void
  onCancelGesture: (gesture: string) => Promise<boolean>
}): React.JSX.Element {
  const kind =
    strategyKey === 'speed' ? 'feedRate' : ANGLE_KEYS.has(strategyKey) ? 'angle' : 'length'
  const value =
    stored !== undefined
      ? quantityOf(stored)
      : resolved !== undefined
        ? strategyQuantity(strategyKey, resolved, units)
        : undefined
  const fix =
    stored !== undefined && !readOnly
      ? { label: s.useDefault, onApply: () => onSet(null) }
      : undefined
  // a default is a tag on the title row; an entered value keeps its line with "Use default"
  // (docs/conventions/inspector-layout.md#info-tips-df105 rule 3)
  const note: FieldMessage = { id: 'strategy.source', severity: 'note', text: s.entered }
  // (no value at all, a laser mark's without a preset, is no default)
  const tag =
    stored === undefined && value !== undefined
      ? { text: s.defaultTag, title: s.defaultTip }
      : undefined
  // Only the top message shows its fix: a finding about the entered value carries "Use default".
  const host = fix === undefined ? -1 : findings.findIndex((m) => m.fix === undefined)
  const messages: FieldMessage[] =
    fix === undefined
      ? stored === undefined
        ? findings
        : [...findings, note]
      : host < 0
        ? [...findings, { ...note, fix }]
        : [...findings.map((m, i) => (i === host ? { ...m, fix } : m)), note]
  return (
    <QuantityInput
      label={label}
      kind={kind}
      defaultUnit={
        kind === 'feedRate' ? (units === 'mm' ? 'mm/min' : 'in/min') : defaultUnit(kind, units)
      }
      value={value}
      stepKind={STRATEGY_STEP[strategyKey]}
      stepKey={`plan.strategy.${strategyKey}`}
      {...(tag !== undefined ? { tag } : {})}
      illustration={<FieldIcon name={ICON[strategyKey] ?? 'length'} />}
      info={info ?? s.tips[strategyKey]}
      views={views}
      viewsId={`plan.param.${strategyKey}`}
      readOnly={readOnly}
      messages={messages}
      onCommit={(q, gesture) => onSet(q.source, gesture)}
      onCancelGesture={onCancelGesture}
    />
  )
}
