// The layer joint inspector (DF185, layer-joints.md § UI): name, Cut, the read-out (height · inner
// glue flat), then Joint (Side: Ridge or Groove; Outline: the wall's outer face; Inner wall, for
// the wall check) and Profile (Width, Angle, Glue flat; Clearance on a groove), and the Cut group
// with one tool field per owned operation. Errors and findings at their field, the rest under
// Findings (inspector-layout.md). Every edit is one `design.joint.set` (one undo step).
// Doc: docs/modes/layer-joints.md#ui, docs/conventions/ui.md#layer-joint-inspector
import { useState } from 'react'
import { jointInnerFlat, ridgeHeight } from '../../../../core/design/joint/joint'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d } from '../../shell/ShellContext'
import {
  ErrorMessage,
  Field,
  InspectorGroup,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  WarningList,
  type FieldMessage,
  type StepKind,
} from '../../ui'
import { warningLabels, warningView } from './DesignInspector'
import styles from './Design.module.css'
import { CutField } from './CutField'
import { operationUnits, warningFeatureField } from './feature-view'
import { NameField } from './NameField'
import { placeErrors, refusalText, type FieldError } from './OperationFields'
import { ToolField } from './ToolField'
import { defaultUnit, dfmNames, quantityOf, type DesignPart } from './model'
import { useCommand, useDesignSelection, type DesignWarnings } from './useDesign'

const m = designMessages
const t = m.inspector
const j = designMessages.features.joint

/** The Inner wall select's value for none. */
const NONE = 'none'

const STEP: Record<string, StepKind> = {
  width: 'small',
  angle: 'rotation',
  flat: 'small',
  clearance: 'small',
}

export function JointInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const port = useRegion2d()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [errors, setErrors] = useState<FieldError[]>([])
  const units = part.units

  const side = feature['side'] as 'ridge' | 'groove'
  const outline = feature['outline'] as string
  const inner = feature['inner'] as string | undefined
  const q = (k: string) => quantityOf(feature[k] as QuantityDTO)
  const unit = operationUnits(part).find((u) => u.id === feature.id)
  const owned = unit?.kind === 'feature' ? unit.ops : []
  const ownedIds = new Set([feature.id, ...owned.map((o) => o.id)])
  // the walls a joint can follow: pockets and profiles that are not its own
  const walls = part.dto.operations.filter(
    (o) => (o.kind === 'pocket' || o.kind === 'profile') && !ownedIds.has(o.id),
  )
  const wallOption = (o: { id: string; name: string }) => ({ value: o.id, label: o.name })

  const width = q('width')?.canonical
  const angle = q('angle')?.canonical
  const flat = q('flat')?.canonical
  const height = width === undefined || angle === undefined ? undefined : ridgeHeight(width, angle)
  const innerFlat =
    port === undefined || part.loaded === undefined || width === undefined || flat === undefined
      ? undefined
      : jointInnerFlat(port, part.loaded.part.operations, part.dto.shapes ?? [], {
          outline,
          inner,
          width,
          flat,
        })
  const round = (x: number) => lengthSource(Math.round(x * 100) / 100, units)

  const findings = warnings.warnings.filter((w) => ownedIds.has(w.operation))
  const fieldOf = (w: DfmWarning): string | undefined => {
    if (w.parameter === 'tool') return 'tool'
    if (w.operation === feature.id) return w.parameter
    const op = part.dto.operations.find((o) => o.id === w.operation)
    return op === undefined ? w.parameter : warningFeatureField(feature, op, w)
  }
  const shown = new Set(['side', 'outline', 'inner', 'width', 'angle', 'flat', 'clearance', 'tool'])
  const unplaced = findings.filter((w) => {
    const f = fieldOf(w)
    return f === undefined || !shown.has(f.split('.')[0]!)
  })

  const update = async (args: Record<string, unknown>, path: string, gesture?: string) => {
    const r = await call(
      'design.joint.set',
      { partId: part.dto.id, featureId: feature.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setErrors([])
      setSummary(undefined)
      return
    }
    const placed = placeErrors(r.error, path)
    setErrors(placed.errors)
    setSummary(placed.summary)
  }

  const messagesAt = (path: string): FieldMessage[] => [
    ...errors
      .filter((x) => x.path === path || x.path.startsWith(`${path}.`))
      .map((x, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: x.text })),
    ...findings
      .filter((w) => fieldOf(w) === path)
      .map((w): FieldMessage => ({
        id: `${w.code}:${w.operation}:${path}`,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, units, dfmNames(part.dto)),
      })),
  ]

  const quantityField = (
    path: 'width' | 'angle' | 'flat' | 'clearance',
    label: string,
    kind: 'length' | 'angle',
    info?: string,
  ) => (
    <div key={path} data-feature-field={path}>
      <QuantityInput
        label={label}
        kind={kind}
        defaultUnit={defaultUnit(kind, units)}
        value={q(path)}
        stepKind={STEP[path] ?? 'xy'}
        stepKey={`joint.${path}`}
        {...(info === undefined ? {} : { info })}
        onCommit={(v: Quantity, gesture?: string) =>
          void update({ [path]: v.source }, path, gesture)
        }
        onCancelGesture={cancelGesture}
        messages={messagesAt(path)}
      />
    </div>
  )

  return (
    <div className={styles['inspector']}>
      <PanelHeader title={feature.name} itemId={feature.id} />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={designMessages.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField
          label={t.name}
          name={feature.name}
          onCommit={(name) => void update({ name }, 'name')}
        />
        <CutField part={part} id={feature.id} />
        <p className={styles['muted']} data-joint-readout>
          {j.readout(
            height === undefined ? undefined : round(height),
            innerFlat === undefined ? undefined : round(innerFlat),
          )}
        </p>

        <InspectorGroup title={j.groups.joint}>
          <div data-feature-field="side">
            <Field label={j.side} kind="toggle" messages={messagesAt('side')} info={j.sideNote}>
              <SegmentedControl<string>
                label={j.side}
                options={(['ridge', 'groove'] as const).map((v) => ({
                  value: v,
                  label: j.sides[v],
                }))}
                value={side}
                onValueChange={(v) => {
                  if (v !== side) void update({ side: v }, 'side')
                }}
              />
            </Field>
          </div>
          <div data-feature-field="outline">
            <Field label={j.outline} messages={messagesAt('outline')} info={j.outlineNote}>
              <Select
                options={walls.map(wallOption)}
                value={outline}
                onValueChange={(v) => {
                  if (v !== outline) void update({ outline: v }, 'outline')
                }}
              />
            </Field>
          </div>
          <div data-feature-field="inner">
            <Field label={j.inner} messages={messagesAt('inner')} info={j.innerNote}>
              <Select
                options={[
                  { value: NONE, label: j.noInner },
                  ...walls.filter((o) => o.id !== outline).map(wallOption),
                ]}
                value={inner ?? NONE}
                onValueChange={(v) => {
                  if (v !== (inner ?? NONE)) void update({ inner: v === NONE ? null : v }, 'inner')
                }}
              />
            </Field>
          </div>
        </InspectorGroup>

        <InspectorGroup title={j.groups.profile}>
          {quantityField('width', j.width, 'length', j.widthNote)}
          {quantityField('angle', j.angle, 'angle', j.angleNote)}
          {quantityField('flat', j.flat, 'length', j.flatNote)}
          {side === 'groove'
            ? quantityField('clearance', j.clearance, 'length', j.clearanceNote)
            : null}
        </InspectorGroup>

        {owned.length === 0 ? null : (
          <InspectorGroup title={j.groups.cut}>
            {owned.map((op) => (
              <div key={op.id} data-feature-field="tool">
                <ToolField
                  part={part}
                  op={op}
                  warnings={warnings.warnings.filter((w) => w.operation === op.id)}
                  label={j.tool(op.id.slice(feature.id.length + 1))}
                />
              </div>
            ))}
          </InspectorGroup>
        )}

        {unplaced.length > 0 ? (
          <InspectorGroup title={m.features.findings}>
            <WarningList
              labels={warningLabels}
              items={unplaced.map((w) => warningView(w, part, undefined, select))}
            />
          </InspectorGroup>
        ) : null}
      </div>
    </div>
  )
}
