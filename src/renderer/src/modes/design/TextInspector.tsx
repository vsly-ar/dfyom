// The text inspector (docs/modes/text.md#ui): name, the read-out, then the groups Text (the text
// box, the font), Layout (height, spacings, alignment), Placement (On, position, anchor; rotation
// and mirror behind More), Cut (Engrave or Pocket, depth, the owned operation's tool) and Detach.
// The conventions of the other feature inspectors (docs/conventions/inspector-layout.md): errors
// and findings at their field, the rest under Findings; every edit is one `design.text.set`,
// typing in the text box one undo step (TextBox.tsx).
import { useId, useState } from 'react'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { isSingleLine, type FontRef } from '../../../../core/design/text/text'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { textLines } from '../../../../core/text/font'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { designMessages } from '../../messages/design'
import { dfmMessages } from '../../messages/dfm'
import { textMessages } from '../../messages/text'
import { useCancelGesture } from '../../shell/hooks'
import { useShell } from '../../shell/ShellContext'
import {
  AnchorPicker,
  Button,
  ErrorMessage,
  Field,
  InspectorGroup,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  Tooltip,
  WarningList,
  type AnchorValue,
  type FieldMessage,
  type GroupSeverity,
  type StepKind,
} from '../../ui'
import { ShowInPlan } from '../design-plan-link'
import { DesignNote } from '../../notes/Note'
import { CutField } from './CutField'
import { warningLabels, warningView } from './design-warnings'
import styles from './Design.module.css'
import { ownedBlock, warningFeatureField } from './feature-view'
import { FontPicker, type FontChoice } from './FontPicker'
import {
  axisNames,
  defaultUnit,
  dfmNames,
  onChoices,
  quantityOf,
  surfaceDirection,
  type DesignPart,
} from './model'
import { NameField } from './NameField'
import { placeErrors, refusalText, type FieldError } from './OperationFields'
import { TextBox } from './TextBox'
import { ToolField } from './ToolField'
import { useCommand, useDesignSelection, type DesignWarnings } from './useDesign'

const m = designMessages
const x = textMessages

/** Adjust steps per field (inspector-layout.md § Step assignment per field). */
const STEP: Record<string, StepKind> = {
  height: 'small',
  letterSpacing: 'small',
  'center.0': 'xy',
  'center.1': 'xy',
  rotation: 'rotation',
  depth: 'depth',
}
const SHOWN = new Set([
  'text',
  'font',
  'height',
  'letterSpacing',
  'lineSpacing',
  'align',
  'on',
  'center',
  'anchor',
  'rotation',
  'mirror',
  'cut',
  'depth',
  'tool',
])
const CENTRE: AnchorValue = { u: 'centre', v: 'centre' }

export function TextInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const { bridge } = useShell()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [errors, setErrors] = useState<FieldError[]>([])
  const units = part.units
  const pocketWhy = useId()

  const text = String(feature['text'])
  const font = feature['font'] as FontRef
  const single = isSingleLine(font)
  const center = feature['center'] as [QuantityDTO, QuantityDTO]
  const anchor = (feature['anchor'] as AnchorValue | undefined) ?? CENTRE
  const { owned, ownedIds, index } = ownedBlock(part, feature.id)
  const op = owned[0]
  const table = part.table
  const ons = table ? onChoices(part.dto, table, index, 'pocket') : []
  const direction = surfaceDirection(table, feature.on)
  const axes = axisNames(direction)

  const findings = warnings.warnings.filter((w) => ownedIds.has(w.operation))
  const fieldOf = (w: DfmWarning): string | undefined => {
    if (w.parameter === 'tool') return 'tool'
    const o = part.dto.operations.find((y) => y.id === w.operation)
    return o === undefined ? w.parameter : warningFeatureField(feature, o, w)
  }
  const unplaced = findings.filter((w) => !SHOWN.has((fieldOf(w) ?? '').split('.')[0]!))

  const update = async (args: Record<string, unknown>, path: string, gesture?: string) => {
    const r = await call(
      'design.text.set',
      { partId: part.dto.id, featureId: feature.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    const placed = r.ok ? { errors: [], summary: undefined } : placeErrors(r.error, path)
    setErrors(placed.errors)
    setSummary(placed.summary)
  }
  const setFont = (choice: FontChoice) => void update({ font: choice }, 'font')
  const detach = async () => {
    const r = await call('design.text.detach', { partId: part.dto.id, featureId: feature.id })
    if (r.ok) select((r.value as { operationIds: string[] }).operationIds[0] ?? null)
    else setSummary(r.error)
  }

  const messagesAt = (path: string): FieldMessage[] => [
    ...errors
      .filter((e) => e.path === path || e.path.startsWith(`${path}.`))
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...findings
      .filter((w) => fieldOf(w) === path)
      .map((w): FieldMessage => ({
        id: `${w.code}:${w.operation}:${path}`,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, units, dfmNames(part.dto)),
      })),
  ]
  const problemAt = (paths: readonly string[]): GroupSeverity | undefined => {
    const all = paths.flatMap(messagesAt)
    if (all.some((y) => y.severity === 'error')) return 'error'
    return all.some((y) => y.severity === 'hard' || y.severity === 'soft') ? 'warning' : undefined
  }

  const quantityField = (
    path: string,
    label: string,
    kind: 'length' | 'angle' | 'scalar',
    dto: QuantityDTO | undefined,
    commit: (source: string) => Record<string, unknown> = (source) => ({ [path]: source }),
    placeholder?: string,
  ) => (
    <div key={path} data-feature-field={path}>
      <QuantityInput
        label={label}
        kind={kind}
        defaultUnit={defaultUnit(kind, units)}
        value={dto === undefined ? undefined : quantityOf(dto)}
        stepKind={STEP[path] ?? 'small'}
        stepKey={`text.${path}`}
        {...(placeholder === undefined ? {} : { placeholder })}
        info={x.tips[(path.startsWith('center') ? 'center' : path) as keyof typeof x.tips]}
        onCommit={(q: Quantity, gesture?: string) => void update(commit(q.source), path, gesture)}
        onCancelGesture={cancelGesture}
        messages={messagesAt(path)}
      />
    </div>
  )

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={feature.name}
        itemId={feature.id}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={m.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField
          label={m.inspector.name}
          name={feature.name}
          onCommit={(name) => void update({ name }, 'name')}
        />
        <DesignNote part={part.dto} id={feature.id} name={feature.name} />
        <CutField part={part} id={feature.id} />
        <p className={styles['muted']} data-text-readout>
          {x.readout(textLines(text).length, [...text.replace(/\s/gu, '')].length)}
        </p>

        <InspectorGroup title={x.groups.text}>
          <div data-feature-field="text">
            <TextBox
              text={text}
              messages={messagesAt('text')}
              onSend={(next, gesture) => update({ text: next }, 'text', gesture)}
            />
          </div>
          <div data-feature-field="font">
            <FontPicker
              font={font}
              messages={messagesAt('font')}
              onPick={setFont}
              onFile={() =>
                void bridge.files.chooseFont().then((file) => {
                  if (file !== null) setFont({ file })
                })
              }
            />
          </div>
        </InspectorGroup>

        <InspectorGroup title={x.groups.layout}>
          {quantityField('height', x.height, 'length', feature['height'] as QuantityDTO)}
          {quantityField(
            'letterSpacing',
            x.letterSpacing,
            'length',
            feature['letterSpacing'] as QuantityDTO,
          )}
          {quantityField(
            'lineSpacing',
            x.lineSpacing,
            'scalar',
            feature['lineSpacing'] as QuantityDTO,
          )}
          <div data-feature-field="align">
            <Field label={x.align} kind="toggle" messages={messagesAt('align')} info={x.tips.align}>
              <SegmentedControl<string>
                label={x.align}
                options={['left', 'center', 'right'].map((v) => ({
                  value: v,
                  label: x.aligns[v] ?? v,
                }))}
                value={String(feature['align'])}
                onValueChange={(align) =>
                  align !== feature['align'] && void update({ align }, 'align')
                }
              />
            </Field>
          </div>
        </InspectorGroup>

        <InspectorGroup title={x.groups.placement}>
          <div data-feature-field="on">
            <Field label={x.on} messages={messagesAt('on')} info={x.tips.on}>
              <Select
                options={ons.map((c) => ({ value: c.id, label: c.label, group: c.group }))}
                value={feature.on}
                onValueChange={(on) => void update({ on }, 'on')}
              />
            </Field>
          </div>
          {([0, 1] as const).map((i) =>
            quantityField(
              `center.${i}`,
              x.center(i === 0 ? axes.u : axes.v),
              'length',
              center[i],
              (s) => ({
                center: [0, 1].map((k) => (k === i ? s : center[k as 0 | 1].source)),
              }),
            ),
          )}
          <div data-feature-field="anchor">
            <Field
              label={x.anchor}
              kind="toggle"
              messages={messagesAt('anchor')}
              info={x.tips.anchor}
            >
              <AnchorPicker
                label={x.anchor}
                value={anchor}
                caption={m.anchorPoint(direction, anchor)}
                pointLabel={(p) => m.anchorPoint(direction, p)}
                onValueChange={(a) => void update({ anchor: a }, 'anchor')}
              />
            </Field>
          </div>
          <InspectorGroup.More
            fields={[x.rotation, x.mirror]}
            rememberKey="text.placement.more"
            forceOpen={
              feature['rotation'] !== undefined ||
              feature['mirror'] === true ||
              problemAt(['rotation', 'mirror']) !== undefined
            }
          >
            {quantityField(
              'rotation',
              x.rotation,
              'angle',
              feature['rotation'] as QuantityDTO | undefined,
              undefined,
              '0°',
            )}
            <div data-feature-field="mirror">
              <Field
                label={x.mirror}
                kind="toggle"
                messages={messagesAt('mirror')}
                info={x.tips.mirror}
              >
                <Switch
                  label={x.mirror}
                  hideLabel
                  checked={feature['mirror'] === true}
                  onCheckedChange={(mirror) => void update({ mirror }, 'mirror')}
                />
              </Field>
            </div>
          </InspectorGroup.More>
        </InspectorGroup>

        <InspectorGroup title={x.groups.cut}>
          <div data-feature-field="cut">
            <Field label={x.cut} kind="toggle" messages={messagesAt('cut')} info={x.tips.cut}>
              <SegmentedControl<string>
                label={x.cut}
                options={['engrave', 'pocket'].map((v) => ({
                  value: v,
                  label: x.cuts[v] ?? v,
                  ...(v === 'pocket' && single ? { disabled: true, describedBy: pocketWhy } : {}),
                }))}
                value={String(feature['cut'])}
                onValueChange={(cut) => cut !== feature['cut'] && void update({ cut }, 'cut')}
              />
            </Field>
          </div>
          {single ? (
            <span id={pocketWhy} hidden>
              {x.pocketHint}
            </span>
          ) : null}
          {quantityField('depth', x.depth, 'length', feature['depth'] as QuantityDTO)}
          {op === undefined ? null : (
            <div data-feature-field="tool">
              <ToolField
                part={part}
                op={op}
                warnings={warnings.warnings.filter((w) => w.operation === op.id)}
                label={x.tool}
              />
            </div>
          )}
        </InspectorGroup>

        {unplaced.length > 0 ? (
          <InspectorGroup title={m.features.findings}>
            <WarningList
              labels={warningLabels}
              items={unplaced.map((w) => warningView(w, part, undefined, select))}
            />
          </InspectorGroup>
        ) : null}
        <div className={styles['pickerActions']}>
          <Tooltip content={x.detach} line={x.detachLine}>
            <Button size="sm" onClick={() => void detach()}>
              {x.detach}
            </Button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
