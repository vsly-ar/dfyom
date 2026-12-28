// The tool form, shared by the Library window's editor (`full`: every field of library.md#tool in
// the groups Geometry with the tool drawing, Presets, and Details collapsed: material, coating,
// notes, DF1; DF132 H6: the tool's own holder, `HolderGroup`) and the quick "New tool…" dialog (`quick`: the fields v0.1 needs). Per-type fields
// show for their type only (corner radius for a bull nose, point angle for a drill); a tapered ball
// end mill's in vendor order with their read-outs (tapered-ball-nose.md § Library window, T3).
// Doc: docs/conventions/ui-library-window.md#layout, L4
import { useState } from 'react'
import {
  BRUSH_WIRES,
  TOOL_MATERIALS,
  TOOL_TYPES,
  type BrushWire,
  type ToolMaterial,
} from '../../../core/library/tool.dto'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { libraryMessages } from '../messages/library'
import { Field, FieldInput, InspectorGroup, Select, type StepKind } from '../ui'
import type { HelpTip } from '../ui/info/help-tip'
import {
  followDraft,
  withConeFlutes,
  stickoutPlaceholders,
  taperedNotes,
  type QDto,
  toolName,
  withToolType,
  type ToolDraft,
} from './form'
import {
  Focusable,
  NameField,
  NotesField,
  QuantityField,
  WithAside,
  type FormProps,
} from './fields'
import { HolderGroup, holderChoiceLabel } from './HolderGroup'
import { PresetTable } from './PresetTable'
import { ToolDrawing, type ToolDimension } from './ToolDrawing'
import styles from './LibraryForm.module.css'

const m = libraryMessages.tool
/** DF229 HL3: every field's help tip (Name and Notes exempt, HLQ7). */
const tips = m.tips
const NO_MATERIAL = 'none'
const NO_WIRE = 'none'
/** The tool form's quantity fields. */
type ToolQuantityField =
  | 'diameter'
  | 'cornerRadius'
  | 'angle'
  | 'tipDiameter'
  | 'fluteLength'
  | 'maxStickout'
  | 'minStickout'
  | 'shankDiameter'
  | 'fluteCount'
  | 'pointAngle'
  | 'taperAngle'
  | 'overallLength'
  | 'maxSpeed'
  | 'wireDiameter'
/** Adjust steps per tool field (inspector-layout.md § Step assignment per field). */
const TOOL_STEP: Record<ToolQuantityField, StepKind> = {
  diameter: 'small',
  cornerRadius: 'small',
  tipDiameter: 'small',
  shankDiameter: 'small',
  fluteLength: 'xy',
  maxStickout: 'xy',
  minStickout: 'xy',
  overallLength: 'xy',
  fluteCount: 'count',
  angle: 'angle',
  pointAngle: 'angle',
  taperAngle: 'angle',
  maxSpeed: 'rpm',
  wireDiameter: 'small',
}

/** Every field key of the tool form (issue mapping, focus on the first invalid one). */
export const TOOL_FIELDS: readonly string[] = [
  'name',
  'type',
  'diameter',
  'cornerRadius',
  'fluteLength',
  'overallLength',
  'maxStickout',
  'minStickout',
  'shankDiameter',
  'fluteCount',
  'pointAngle',
  'angle',
  'tipDiameter',
  'taperAngle',
  'maxSpeed',
  'wire',
  'wireDiameter',
  'toolMaterial',
  'coating',
  'presets',
  'maxFeedRate',
  'maxPlungeRate',
  'notes',
  'holder',
  'holder.preset',
  'holder.nutDiameter',
  'holder.nutLength',
  'holder.bodyDiameter',
  'holder.maxShank',
  'holder.colletDepth',
]

/** The full form's collapsed Details group (DF1): secondary fields, the cutting geometry stays open. */
const DETAIL_FIELDS: readonly string[] = [
  'overallLength',
  'toolMaterial',
  'coating',
  'notes',
  ...TOOL_FIELDS.filter((f) => f.startsWith('holder')),
]

const DIMENSIONS: ReadonlySet<string> = new Set([
  'diameter',
  'cornerRadius',
  'fluteLength',
  'overallLength',
  'maxStickout',
  'minStickout',
  'shankDiameter',
  'pointAngle',
  'angle',
  'tipDiameter',
  'taperAngle',
])

export function ToolFields({
  values,
  onChange,
  units,
  messages,
  variant,
  autoName = false,
  takenNames = [],
  colletDepths = [],
  onNameTyped,
  detailsOpen: detailsOpenProp,
  onDetailsOpenChange,
}: FormProps<ToolDraft> & {
  /** The name follows type and diameter (`toolName`) until the user types one. */
  autoName?: boolean
  /** The other tools' names: the suggested name avoids them ("Flat 6 (2)", DF47). */
  takenNames?: readonly string[]
  /** Each library machine's collet depth (`machineColletDepths`), for the min stickout. */
  colletDepths?: readonly (number | undefined)[]
  onNameTyped?: () => void
  /** The Details group is open (`full`; the window keeps it across items, DF1); else local. */
  detailsOpen?: boolean
  onDetailsOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const full = variant === 'full'
  const [detailsLocal, setDetailsLocal] = useState(false)
  const detailsOpen = detailsOpenProp ?? detailsLocal
  const setDetailsOpen = onDetailsOpenChange ?? setDetailsLocal
  const detailsInvalid = DETAIL_FIELDS.some((f) => messages(f).some((x) => x.severity === 'error'))
  const detailsSummary =
    [
      values.toolMaterial === undefined ? undefined : m.materials[values.toolMaterial],
      values.coating,
      values.holder === undefined
        ? undefined
        : libraryMessages.tool.holder.summary(holderChoiceLabel(values.holder)),
    ]
      .filter((x) => x !== undefined && x !== '')
      .join(' · ') || undefined
  const chamfer = values.type === 'chamferMill'
  const tapered = values.type === 'taperedBallEndMill'
  const rounding = values.type === 'cornerRoundingMill'
  const brush = values.type === 'brush'
  const [focused, setFocused] = useState<ToolDimension | undefined>(undefined)
  // the read-outs beside a tapered ball's fields and the Q153 hint, after the field's own issues
  const notes = taperedNotes(values, units)
  const fieldMessages = (f: string) => [...messages(f), ...(notes[f as keyof typeof notes] ?? [])]
  // recommended presets follow every change of the tool (library.md#recommended-presets)
  const commit = (draft: ToolDraft) => onChange(followDraft(draft, units))
  const set = (patch: Partial<ToolDraft>) =>
    commit(withConeFlutes(values, { ...values, ...patch }, units))
  const onFocusField = full
    ? (f: string | undefined) =>
        setFocused(f !== undefined && DIMENSIONS.has(f) ? (f as ToolDimension) : undefined)
    : undefined
  const computed = stickoutPlaceholders(values, colletDepths, units)
  const quantity = (
    field: ToolQuantityField,
    kind: 'length' | 'scalar' | 'angle' | 'spindleSpeed',
    icon: Parameters<typeof QuantityField>[0]['icon'],
    opts: { optional?: boolean; info?: HelpTip; placeholder?: string; label?: string } = {},
    onCommit: (v: QuantityDTO | undefined) => void = (v) => set({ [field]: v }),
  ) => (
    <QuantityField
      field={field}
      stepKind={TOOL_STEP[field]}
      {...(field === 'fluteCount' ? { stepMax: 12 } : {})}
      label={opts.label ?? (m[field as keyof typeof m] as string)}
      kind={kind}
      value={values[field] as QuantityDTO | undefined}
      units={units}
      icon={icon}
      messages={fieldMessages}
      info={opts.info ?? tips[field as keyof typeof tips]}
      optional={opts.optional ?? false}
      placeholder={opts.placeholder}
      onChange={onCommit}
      onFocusField={onFocusField}
    />
  )

  // a tapered ball end mill in vendor order: tip, taper angle, shank, large end (DC); the shank
  // shows in the quick dialog too, as the large end follows it
  const taperedFields = (
    <>
      {quantity('tipDiameter', 'length', 'ballTip', { label: m.ballTip, info: tips.ballTip })}
      {quantity('taperAngle', 'angle', 'taperAngle', { label: m.taperAngle })}
      {quantity('shankDiameter', 'length', 'shank', { optional: true }, (v) => {
        const shank = v as QDto<'length'> | undefined
        // the large end follows the shank while they are equal (a new one starts equal)
        const follow = sameLength(values.diameter, values.shankDiameter)
        set({ shankDiameter: shank, ...(follow && shank !== undefined ? { diameter: shank } : {}) })
      })}
      {quantity('diameter', 'length', 'diameter', { label: m.largeEnd, info: tips.largeEnd }, (d) =>
        set({ diameter: d as QDto<'length'> }),
      )}
    </>
  )

  // docs/architecture/library.md#brush
  const brushFields = (
    <>
      <Focusable field="wire" onFocusField={onFocusField}>
        <Field label={m.wire} messages={messages('wire')} info={tips.wire}>
          <Select<string>
            options={[
              { value: NO_WIRE, label: m.noMaterial },
              ...BRUSH_WIRES.map((w) => ({ value: w, label: m.wires[w] })),
            ]}
            value={values.wire ?? NO_WIRE}
            onValueChange={(w) => set({ wire: w === NO_WIRE ? undefined : (w as BrushWire) })}
          />
        </Field>
      </Focusable>
      {quantity('wireDiameter', 'length', 'diameter', {
        optional: true,
        placeholder: m.noMaterial,
      })}
      {quantity('maxSpeed', 'spindleSpeed', 'spindle', {
        optional: true,
        placeholder: m.maxSpeedNone,
      })}
    </>
  )

  const geometry = (
    <>
      <Focusable field="type" onFocusField={onFocusField}>
        <Field label={m.type} messages={messages('type')} info={tips.type}>
          {/* one type for chamfer mills and V-bits (H-F): "V-bit" in its hint (task U4) */}
          <Select
            options={TOOL_TYPES.map((t) => ({
              value: t,
              label: m.types[t],
              ...(t === 'chamferMill' ? { description: m.chamferHint } : {}),
              ...(t === 'brush' ? { description: m.brushHint } : {}),
            }))}
            value={values.type}
            onValueChange={(type) => commit(withToolType(values, type, units))}
          />
        </Field>
      </Focusable>
      {tapered ? taperedFields : quantity('diameter', 'length', 'diameter')}
      {values.type === 'bullNoseEndMill' ? quantity('cornerRadius', 'length', 'corner') : null}
      {/* EB7: a corner rounding end mill's radius and pilot */}
      {rounding
        ? quantity('cornerRadius', 'length', 'corner', {
            label: m.roundingRadius,
            info: tips.roundingRadius,
          })
        : null}
      {rounding
        ? quantity('tipDiameter', 'length', 'tipDiameter', {
            optional: true,
            label: m.pilot,
            info: tips.pilot,
            placeholder: m.pilotNone,
          })
        : null}
      {chamfer ? quantity('angle', 'angle', 'chamfer') : null}
      {chamfer
        ? quantity('tipDiameter', 'length', 'tipDiameter', {
            optional: true,
            placeholder: m.tipPointed,
          })
        : null}
      {brush
        ? quantity('fluteLength', 'length', 'fluteLength', {
            label: m.bristleLength,
            info: tips.bristleLength,
          })
        : quantity('fluteLength', 'length', 'fluteLength')}
      {/* the stickout, not the overall length, is the length people set (DF26), so the full form
          has the overall length under Details; the quick dialog has no Details, and the computed
          stickouts count from it (DF945) */}
      {full ? null : quantity('overallLength', 'length', 'overallLength')}
      {quantity('maxStickout', 'length', 'stickout', { optional: true, placeholder: computed.max })}
      {quantity('minStickout', 'length', 'minStickout', {
        optional: true,
        placeholder: computed.min,
      })}
      {full && !tapered ? quantity('shankDiameter', 'length', 'shank', { optional: true }) : null}
      {brush ? brushFields : quantity('fluteCount', 'scalar', 'tool')}
      {values.type === 'drill' ? quantity('pointAngle', 'angle', 'chamfer') : null}
    </>
  )

  const material = (
    <Field label={m.toolMaterial} messages={messages('toolMaterial')} info={tips.toolMaterial}>
      <Select<string>
        options={[
          ...(full ? [{ value: NO_MATERIAL, label: m.noMaterial }] : []),
          ...TOOL_MATERIALS.map((t) => ({ value: t, label: m.materials[t] })),
        ]}
        value={values.toolMaterial ?? NO_MATERIAL}
        onValueChange={(v) =>
          set({ toolMaterial: v === NO_MATERIAL ? undefined : (v as ToolMaterial) })
        }
      />
    </Field>
  )

  const name = (
    <NameField
      value={autoName && values.name === '' ? toolName(values, takenNames) : values.name}
      messages={messages('name')}
      onChange={(n) => {
        onNameTyped?.()
        set({ name: n })
      }}
    />
  )

  if (!full)
    return (
      <>
        {name}
        <div className={styles['group']}>{geometry}</div>
        {brush ? null : material}
      </>
    )

  return (
    <>
      {name}
      <InspectorGroup title={libraryMessages.window.groups.geometry}>
        <WithAside aside={<ToolDrawing type={values.type} focused={focused} />}>
          {geometry}
        </WithAside>
      </InspectorGroup>
      <InspectorGroup
        title={brush ? m.maxFeedRate : libraryMessages.window.groups.presets}
        info={brush ? tips.maxFeedRate : m.presets.tips.group}
      >
        {brush ? null : (
          <PresetTable
            presets={values.presets}
            tool={values}
            units={units}
            messages={messages}
            onChange={(presets) => set({ presets })}
          />
        )}
        {/* DF860: the tool's caps, a hard ceiling of every feed with it (feeds-speeds.md) */}
        {(['maxFeedRate', 'maxPlungeRate'] as const).map((field) => (
          <QuantityField
            key={field}
            field={field}
            stepKind="feed"
            label={m[field]}
            kind="feedRate"
            value={values[field]}
            units={units}
            icon={field === 'maxFeedRate' ? 'feed' : 'plunge'}
            messages={messages}
            info={tips[field]}
            optional
            placeholder={m.noCap}
            onChange={(v) => set({ [field]: v })}
          />
        ))}
      </InspectorGroup>
      <InspectorGroup
        title={libraryMessages.window.groups.details}
        collapsible
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        // a field inside with an issue opens it: Save focuses the first invalid field
        forceOpen={detailsInvalid}
        summary={detailsSummary}
      >
        {quantity('overallLength', 'length', 'overallLength')}
        {brush ? null : (
          <>
            {material}
            <Field label={m.coating} messages={messages('coating')} info={tips.coating}>
              <FieldInput
                value={values.coating ?? ''}
                maxLength={60}
                onChange={(e) =>
                  set({ coating: e.target.value === '' ? undefined : e.target.value })
                }
              />
            </Field>
          </>
        )}
        {/* DF132 H6: a tool in its own holder (an extension) overrides the machine's */}
        <HolderGroup
          variant="tool"
          value={values.holder}
          units={units}
          messages={messages}
          onChange={(holder) => set({ holder })}
        />
        <NotesField
          value={values.notes}
          messages={messages('notes')}
          onChange={(notes) => set({ notes })}
        />
      </InspectorGroup>
    </>
  )
}

/** Two lengths are the same value (the large end still equals the shank it followed). */
function sameLength(a: QuantityDTO | undefined, b: QuantityDTO | undefined): boolean {
  if (a === undefined || b === undefined) return false
  return a.exact.num === b.exact.num && a.exact.den === b.exact.den
}
