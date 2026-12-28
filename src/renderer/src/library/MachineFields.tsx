// The machine form, shared by the Library window's editor (`full`: adds acceleration, motion
// planning `$11`/`$12`, steps per mm and notes, in three tabs Machine / Motion / Spindle, DF110)
// and the quick "New machine…" dialog (`quick`: the v0.1 fields, the Z height of DF68 and, since
// DF562, the acceleration with DF570's assumed value as its placeholder; no tabs); Run's Machine
// settings (`run`: what Run uses, the acceleration too since DF581).
// The Spindle tab ends with the holder (collet nut and body, DF132 H1), in the full form only.
// GRBL controller and manual tool change are fixed values (library.md#machine).
// Docs: docs/conventions/ui-library-window.md#layout, L4;
// docs/conventions/inspector-layout.md#per-inspector-target-layout
import { useId } from 'react'
import { ASSUMED_ACCELERATION } from '../../../core/toolpath/motion-time'
import {
  HOMING_CORNERS,
  PROBE_KINDS,
  FEEDS_LEVELS,
  RIGIDITY_PRESETS,
  type ProbeDTO,
  type ToolChangeDTO,
} from '../../../core/library/machine.dto'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind } from '../../../core/quantity/units'
import { laserMessages } from '../messages/laser'
import { libraryMessages } from '../messages/library'
import {
  Field,
  InspectorGroup,
  SegmentedControl,
  Select,
  Switch,
  Tabs,
  type FieldIconName,
  type FieldMessage,
  type HelpTip,
  type StepKind,
} from '../ui'
import { lengthSource } from '../messages/dfm'
import { Button, Tooltip } from '../ui'
import { AXES, qdto, type Axis, type MachineDraft, type QDto } from './form'
import { FixedField, NameField, NotesGroup, QuantityField, type FormProps } from './fields'
import { HolderGroup } from './HolderGroup'
import { LASER_FIELDS, LaserTab } from './LaserTab'
import { BED_FIELDS, BedHolesGroup } from './BedHolesGroup'
import { PositionGate, type BedPosition, type PositionGateShort } from './PositionGate'
import { draftWorkArea } from './bed-form'
import styles from './LibraryForm.module.css'

const m = libraryMessages.machine
/** DF229 HL2: every field's help tip, by field path. */
const tips: Readonly<Record<string, HelpTip | undefined>> = m.tips

/**
 * DF1596: `$30` and `$31` belong to one field each: the usable spindle speed, or the PWM limit
 * once one is entered (library.md, `spindle.controllerMaxSpeed`). The other names no setting.
 */
function tipOf(field: string, spindle: MachineDraft['spindle']): HelpTip | undefined {
  const tip = tips[field]
  const pwm = { max: spindle.controllerMaxSpeed, min: spindle.controllerMinSpeed }
  const other =
    field === 'spindle.maxSpeed'
      ? pwm.max !== undefined
      : field === 'spindle.minSpeed'
        ? pwm.min !== undefined
        : field === 'spindle.controllerMaxSpeed'
          ? pwm.max === undefined
          : field === 'spindle.controllerMinSpeed' && pwm.min === undefined
  if (tip === undefined || !other) return tip
  const { grbl: _, ...rest } = tip
  return rest
}

/** The `$N` chip of a field that mirrors a GRBL setting (its tip's first setting). */
function codeOf(tip: HelpTip | undefined): number | undefined {
  const g = tip?.grbl
  return typeof g === 'number' ? g : g?.[0]
}

const g = libraryMessages.window.groups
const tabs = libraryMessages.window.machineTabs
const AXIS_ICON: Record<Axis, FieldIconName> = { x: 'length', y: 'width', z: 'depth' }

/** Every field key of the machine form (issue mapping). */
export const MACHINE_FIELDS: readonly string[] = [
  'name',
  ...AXES.map((a) => `travel.${a}`),
  ...AXES.map((a) => `maxFeedRate.${a}`),
  ...AXES.map((a) => `acceleration.${a}`),
  'junctionDeviation',
  'arcTolerance',
  ...AXES.map((a) => `stepsPerMm.${a}`),
  'spindle.maxSpeed',
  'spindle.minSpeed',
  'spindle.controllerMinSpeed',
  'spindle.controllerMaxSpeed',
  'spindle.power',
  'rigidity',
  'feedsLevel',
  'homingCorner',
  'pullOff',
  'softLimits',
  'noseToTable',
  'spoilboardThickness',
  'probePlateSize',
  'probePlateThickness',
  'toolChange',
  'toolChange.z',
  'toolChange.x',
  'toolChange.y',
  // DF172 R2: the tool setter spot (TS2)
  'toolSetter',
  'toolSetter.x',
  'toolSetter.y',
  'probe',
  'probe.kind',
  'probe.wallOffsetX',
  'probe.wallOffsetY',
  'probe.tipDiameter',
  'probe.fastFeed',
  'probe.slowFeed',
  'probe.retract',
  'probe.carriage3d',
  'holder',
  'holder.preset',
  'holder.nutDiameter',
  'holder.nutLength',
  'holder.bodyDiameter',
  'holder.maxShank',
  'holder.colletDepth',
  // DF198 BH1: the bed hole pattern (Machine tab)
  ...BED_FIELDS,
  // DF234 LZ2: the laser head (Laser tab)
  ...LASER_FIELDS,
  'travel',
  'maxFeedRate',
  'acceleration',
  'stepsPerMm',
  'spindle',
  'programUnits',
  'notes',
]

type MachineTab = 'machine' | 'motion' | 'spindle' | 'laser' | 'controller'

/** The full form's tab of a field key (its first path segment): a problem marks the tab. */
function tabOf(field: string): MachineTab {
  const head = field.split('.')[0]
  // the collet nut belongs to the spindle (tool-holder.md § Implementation (H1))
  if (head === 'spindle' || head === 'holder') return 'spindle'
  if (head === 'laser') return 'laser'
  if (
    head === 'maxFeedRate' ||
    head === 'acceleration' ||
    head === 'junctionDeviation' ||
    head === 'arcTolerance' ||
    head === 'stepsPerMm'
  )
    return 'motion'
  return 'machine'
}

/** The worst problem among the tab's fields (the name sits above the tabs). */
function tabSeverity(
  tab: MachineTab,
  messages: (field: string) => FieldMessage[],
): 'error' | 'warning' | undefined {
  const all = MACHINE_FIELDS.filter((f) => f !== 'name' && tabOf(f) === tab).flatMap(messages)
  if (all.some((x) => x.severity === 'error' || x.severity === 'hard')) return 'error'
  if (all.some((x) => x.severity === 'soft')) return 'warning'
  return undefined
}

/**
 * DF172 TS2: "Use current position" for the tool setter spot (Run only): the live machine X/Y
 * while homed and Idle, else why not (`reason`, a sentence for the chip's (i) and the button's
 * description; `short`, the chip). DF198 BH7: `bed`, the same for Bed holes › Measure, in the
 * placement frame (mm from the travel's left/front ends).
 */
export interface CurrentPosition {
  readonly xy?: readonly [number, number] | undefined
  readonly reason?: string | undefined
  readonly short?: PositionGateShort | undefined
  readonly bed?: BedPosition | undefined
}

export function MachineFields({
  values,
  onChange,
  units,
  messages,
  variant,
  currentPosition,
  controllerTab,
}: FormProps<MachineDraft> & {
  readonly currentPosition?: CurrentPosition | undefined
  /**
   * Hardening DF231: the full form's Controller tab, the `$$` the machine keeps, read-only
   * (docs/conventions/ui-library-window.md#controller-settings-df231); no tab without it.
   */
  readonly controllerTab?: React.ReactNode
}): React.JSX.Element {
  const full = variant === 'full'
  const set = (patch: Partial<MachineDraft>) => onChange({ ...values, ...patch })
  const spindle = (patch: Partial<MachineDraft['spindle']>) =>
    set({ spindle: { ...values.spindle, ...patch } })
  const q = <K extends QuantityKind>(
    field: string,
    stepKind: StepKind,
    label: string,
    kind: K,
    value: QuantityDTO | undefined,
    icon: FieldIconName,
    onValue: (v: QDto<K> | undefined) => void,
    opts: { optional?: boolean; placeholder?: string } = {},
  ) => (
    <QuantityField
      key={field}
      field={field}
      stepKind={stepKind}
      label={label}
      kind={kind}
      value={value}
      units={units}
      icon={icon}
      messages={messages}
      info={tipOf(field, values.spindle)}
      code={codeOf(tipOf(field, values.spindle))}
      optional={opts.optional ?? false}
      placeholder={opts.placeholder}
      onChange={onValue}
    />
  )
  const axes = (
    field: 'travel' | 'maxFeedRate',
    kind: QuantityKind,
    label: (a: string) => string,
  ) =>
    AXES.map((a) =>
      q(
        `${field}.${a}`,
        field === 'travel' ? 'xy' : 'feed',
        label(a.toUpperCase()),
        kind,
        values[field][a],
        AXIS_ICON[a],
        (v) => {
          if (v !== undefined) set({ [field]: { ...values[field], [a]: v } })
        },
      ),
    )

  /**
   * An optional all-or-none group of three scalar axes (acceleration, steps per mm); DF562: an
   * empty axis shows `placeholder` (acceleration: the value assumed without one).
   */
  const scalarAxes = (
    field: 'acceleration' | 'stepsPerMm',
    title: string,
    label: (axis: string) => string,
    placeholder?: (axis: number) => string,
  ) => (
    <InspectorGroup title={title}>
      {AXES.map((a) =>
        q(
          `${field}.${a}`,
          'machine',
          label(a.toUpperCase()),
          'scalar',
          values[field]?.[a],
          AXIS_ICON[a],
          (v) => set({ [field]: { ...values[field], [a]: v } }),
          placeholder === undefined
            ? { optional: true }
            : { optional: true, placeholder: placeholder(AXES.indexOf(a)) },
        ),
      )}
      {messages(field).map((e) => (
        <p key={e.id} role="alert" className={styles['groupError']}>
          {e.text}
        </p>
      ))}
    </InspectorGroup>
  )

  const name = (
    <NameField value={values.name} messages={messages('name')} onChange={(name) => set({ name })} />
  )
  const travel = (
    <InspectorGroup title={m.travel}>{axes('travel', 'length', m.travelAxis)}</InspectorGroup>
  )
  const maxFeed = (
    <InspectorGroup title={m.maxFeed}>
      {axes('maxFeedRate', 'feedRate', m.maxFeedAxis)}
    </InspectorGroup>
  )
  // DF562: acceleration in both the editor and the New machine dialog, empty = DF570's assumed
  // value (the placeholder)
  const acceleration = scalarAxes('acceleration', m.acceleration, m.accelerationAxis, (i) =>
    m.accelerationAssumed(ASSUMED_ACCELERATION[i]!),
  )
  // DF68: the Z headroom estimate's distances, in both variants (a safety check)
  const zHeight = (
    <InspectorGroup title={m.zHeight}>
      {q(
        'noseToTable',
        'depth',
        m.noseToTable,
        'length',
        values.noseToTable,
        'clearance',
        (noseToTable) => set({ noseToTable }),
        { optional: true },
      )}
      {q(
        'spoilboardThickness',
        'depth',
        m.spoilboardThickness,
        'length',
        values.spoilboardThickness,
        'depth',
        (spoilboardThickness) => set({ spoilboardThickness }),
        { optional: true },
      )}
      {/* DF69: room for the touch plate at the Z touch-off spot */}
      {q(
        'probePlateSize',
        'depth',
        m.probePlateSize,
        'length',
        values.probePlateSize,
        'width',
        (probePlateSize) => set({ probePlateSize }),
        { optional: true },
      )}
      {/* M4: Run's "Probe Z" sets Z0 at the contact minus the plate thickness */}
      {q(
        'probePlateThickness',
        'depth',
        m.probePlateThickness,
        'length',
        values.probePlateThickness,
        'depth',
        (probePlateThickness) => set({ probePlateThickness }),
        { optional: true },
      )}
    </InspectorGroup>
  )
  // v0.5 RV4: the probe for X/Y probing and its feeds (run-probing.md#probe-settings-rv4)
  const probe = (patch: Partial<ProbeDTO>) =>
    set({ probe: { ...(values.probe ?? { kind: 'zPlate' }), ...patch } })
  const kind = values.probe?.kind ?? 'zPlate'
  const probeSettings = [
    <Field
      key="probe.kind"
      label={m.probeKind}
      info={tips['probe.kind']}
      messages={messages('probe.kind')}
    >
      <Select
        options={PROBE_KINDS.map((k) => ({ value: k, label: m.probeKinds[k] }))}
        value={kind}
        onValueChange={(k) => probe({ kind: k })}
      />
    </Field>,
    ...(kind === 'xyzPlate'
      ? [
          q(
            'probe.wallOffsetX',
            'small',
            m.probeWallOffsetX,
            'length',
            values.probe?.wallOffsetX,
            'positionX',
            (wallOffsetX) => probe({ wallOffsetX }),
            { optional: true },
          ),
          q(
            'probe.wallOffsetY',
            'small',
            m.probeWallOffsetY,
            'length',
            values.probe?.wallOffsetY,
            'positionY',
            (wallOffsetY) => probe({ wallOffsetY }),
            { optional: true },
          ),
        ]
      : []),
    ...(kind === '3d'
      ? [
          q(
            'probe.tipDiameter',
            'small',
            m.probeTipDiameter,
            'length',
            values.probe?.tipDiameter,
            'ballTip',
            (tipDiameter) => probe({ tipDiameter }),
            { optional: true },
          ),
        ]
      : []),
    q(
      'probe.fastFeed',
      'feed',
      m.probeFastFeed,
      'feedRate',
      values.probe?.fastFeed,
      'plunge',
      (fastFeed) => probe({ fastFeed }),
      { optional: true },
    ),
    q(
      'probe.slowFeed',
      'feed',
      m.probeSlowFeed,
      'feedRate',
      values.probe?.slowFeed,
      'plunge',
      (slowFeed) => probe({ slowFeed }),
      { optional: true },
    ),
    q(
      'probe.retract',
      'small',
      m.probeRetract,
      'length',
      values.probe?.retract,
      'retract',
      (retract) => probe({ retract }),
      { optional: true },
    ),
    // hardening DF172: an offset 3D probe beside the spindle (run-tool-setter-outline.md#safety)
    <Field
      key="probe.carriage3d"
      label={m.probeCarriage3d}
      kind="toggle"
      info={tips['probe.carriage3d']}
      messages={messages('probe.carriage3d')}
    >
      <Switch
        label={m.probeCarriage3d}
        hideLabel
        checked={values.probe?.carriage3d === true}
        onCheckedChange={(carriage3d) => probe({ carriage3d })}
      />
    </Field>,
  ]
  const spindleGroup = (
    <InspectorGroup title={m.spindle}>
      <Field label={m.control} kind="toggle" info={tips['spindle.control']}>
        <SegmentedControl<'manual' | 'gcode'>
          label={m.control}
          options={[
            { value: 'manual', label: m.controls.manual },
            { value: 'gcode', label: m.controls.gcode },
          ]}
          value={values.spindle.control}
          onValueChange={(control) => spindle({ control })}
        />
      </Field>
      {q(
        'spindle.maxSpeed',
        'rpm',
        m.maxSpeed,
        'spindleSpeed',
        values.spindle.maxSpeed,
        'spindle',
        (v) => {
          if (v !== undefined) spindle({ maxSpeed: v })
        },
      )}
      {q(
        'spindle.minSpeed',
        'rpm',
        m.minSpeed,
        'spindleSpeed',
        values.spindle.minSpeed,
        'spindle',
        (minSpeed) => spindle({ minSpeed }),
        { optional: true },
      )}
      {values.spindle.control === 'gcode' ? (
        <>
          {q(
            'spindle.controllerMinSpeed',
            'rpm',
            m.controllerMinSpeed,
            'spindleSpeed',
            values.spindle.controllerMinSpeed,
            'spindle',
            (controllerMinSpeed) => spindle({ controllerMinSpeed }),
            { optional: true },
          )}
          {q(
            'spindle.controllerMaxSpeed',
            'rpm',
            m.controllerMaxSpeed,
            'spindleSpeed',
            values.spindle.controllerMaxSpeed,
            'spindle',
            (controllerMaxSpeed) => spindle({ controllerMaxSpeed }),
            { optional: true },
          )}
        </>
      ) : null}
      {q(
        'spindle.power',
        'rpm',
        m.power,
        'power',
        values.spindle.power,
        'tool',
        (power) => spindle({ power }),
        { optional: true },
      )}
    </InspectorGroup>
  )
  const rigidity = (
    <Field label={m.rigidity} info={tips['rigidity']} messages={messages('rigidity')}>
      <Select
        options={RIGIDITY_PRESETS.map((r) => ({ value: r, label: m.rigidities[r] }))}
        value={values.rigidity ?? 'extrusion'}
        onValueChange={(rigidity) => set({ rigidity })}
      />
    </Field>
  )
  // v0.7 PW11: the passes' default feeds level (absent = Normal)
  const feedsLevel = (
    <Field label={m.feedsLevel} info={tips['feedsLevel']} messages={messages('feedsLevel')}>
      <Select
        options={FEEDS_LEVELS.map((v) => ({ value: v, label: m.feedsLevels[v] }))}
        value={values.feedsLevel ?? 'normal'}
        onValueChange={(feedsLevel) => set({ feedsLevel })}
      />
    </Field>
  )
  const programUnits = (
    <Field label={m.programUnits} kind="toggle" info={tips['programUnits']}>
      <SegmentedControl<'mm' | 'in'>
        label={m.programUnits}
        options={[
          { value: 'mm', label: m.units.mm },
          { value: 'in', label: m.units.in },
        ]}
        value={values.programUnits}
        onValueChange={(programUnits) => set({ programUnits })}
      />
    </Field>
  )

  const homing = (
    <InspectorGroup
      // in Run the navigator already has a "Homing" region (a landmark's name is unique)
      title={variant === 'run' ? m.homingLimits : m.homing}
    >
      <Field
        label={m.homingCorner}
        messages={messages('homingCorner')}
        info={tips['homingCorner']}
        code={23}
      >
        <Select
          options={HOMING_CORNERS.map((c) => ({ value: c, label: m.homingCorners[c] }))}
          value={values.homingCorner ?? 'backRight'}
          onValueChange={(homingCorner) => set({ homingCorner })}
        />
      </Field>
      {q(
        'pullOff',
        'depth',
        m.pullOff,
        'length',
        values.pullOff,
        'depth',
        (pullOff) => set({ pullOff }),
        { optional: true },
      )}
      <Field
        label={m.softLimits}
        kind="toggle"
        info={tips['softLimits']}
        code={20}
        messages={messages('softLimits')}
      >
        <Switch
          label={m.softLimits}
          hideLabel
          checked={values.softLimits ?? true}
          onCheckedChange={(softLimits) => set({ softLimits })}
        />
      </Field>
    </InspectorGroup>
  )

  // DF169: where tool changes wait, machine coordinates (G53); an emptied group is unset
  const toolChange = (patch: Partial<ToolChangeDTO>) => {
    const next = { ...values.toolChange, ...patch }
    const kept = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined))
    set({ toolChange: Object.keys(kept).length === 0 ? undefined : (kept as ToolChangeDTO) })
  }
  const toolChangeGroup = (
    <InspectorGroup title={m.toolChange}>
      {q(
        'toolChange.z',
        'depth',
        m.toolChangeZ,
        'length',
        values.toolChange?.z,
        'clearance',
        (z) => toolChange({ z }),
        { optional: true },
      )}
      {q(
        'toolChange.x',
        'xy',
        m.toolChangeX,
        'length',
        values.toolChange?.x,
        'positionX',
        (x) => toolChange({ x }),
        { optional: true },
      )}
      {q(
        'toolChange.y',
        'xy',
        m.toolChangeY,
        'length',
        values.toolChange?.y,
        'positionY',
        (y) => toolChange({ y }),
        { optional: true },
      )}
      {messages('toolChange').map((e) => (
        <p key={e.id} role="alert" className={styles['groupError']}>
          {e.text}
        </p>
      ))}
    </InspectorGroup>
  )

  // DF172 TS2: the tool setter spot, machine X/Y (both or none); "Use current position" in Run
  const setterXY = (patch: { x?: QDto<'length'> | undefined; y?: QDto<'length'> | undefined }) => {
    const next = { ...values.toolSetter, ...patch }
    set({
      toolSetter:
        next.x === undefined && next.y === undefined
          ? undefined
          : (next as NonNullable<MachineDraft['toolSetter']>),
    })
  }
  // the number alone, in the library unit (as typed): "-512.5", not "-512.5 mm"
  const lengthDto = (mm: number) =>
    qdto('length', lengthSource(mm, units).replace(/ mm$|"$/, ''), units)
  const useXY = currentPosition?.xy
  const setterSet = values.toolSetter?.x !== undefined && values.toolSetter?.y !== undefined
  const zMarked =
    (values as { workArea?: { z?: { min?: unknown } } }).workArea?.z?.min !== undefined
  const toolChangeXYUnset = values.toolChange?.x === undefined && values.toolChange?.y === undefined
  const setterReasonId = useId()
  const toolSetterGroup = (
    <InspectorGroup
      title={m.toolSetter}
      info={tips['toolSetter']}
      // DF228 copy sweep: the sentence behind the group's (i), a Tab stop in Run
      {...(variant === 'run' ? { infoLabel: m.about(m.toolSetter) } : {})}
    >
      {q(
        'toolSetter.x',
        'xy',
        m.toolSetterX,
        'length',
        values.toolSetter?.x,
        'positionX',
        (x) => setterXY({ x }),
        { optional: true },
      )}
      {q(
        'toolSetter.y',
        'xy',
        m.toolSetterY,
        'length',
        values.toolSetter?.y,
        'positionY',
        (y) => setterXY({ y }),
        { optional: true },
      )}
      {messages('toolSetter').map((e) => (
        <p key={e.id} role="alert" className={styles['groupError']}>
          {e.text}
        </p>
      ))}
      <div className={styles['actions']}>
        {currentPosition === undefined ? null : (
          <Tooltip content={m.toolSetterUse} line={libraryMessages.controlTips.toolSetterUse}>
            <Button
              size="sm"
              disabled={useXY === undefined}
              aria-describedby={useXY === undefined ? setterReasonId : undefined}
              onClick={() =>
                useXY === undefined
                  ? undefined
                  : set({ toolSetter: { x: lengthDto(useXY[0]), y: lengthDto(useXY[1]) } })
              }
            >
              {m.toolSetterUse}
            </Button>
          </Tooltip>
        )}
        {values.toolSetter === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={() => set({ toolSetter: undefined })}>
            {m.toolSetterClear}
          </Button>
        )}
        {setterSet && toolChangeXYUnset ? (
          <Tooltip
            content={m.toolSetterWaitHere}
            line={libraryMessages.controlTips.toolSetterWaitHere}
          >
            <Button
              size="sm"
              variant="ghost"
              onClick={() => toolChange({ x: values.toolSetter!.x, y: values.toolSetter!.y })}
            >
              {m.toolSetterWaitHere}
            </Button>
          </Tooltip>
        ) : null}
      </div>
      {/* DF228 copy sweep: why not, as a chip with the sentence in its (i) */}
      {currentPosition?.reason === undefined || useXY !== undefined ? null : (
        <PositionGate
          id={setterReasonId}
          reason={currentPosition.reason}
          short={currentPosition.short}
        />
      )}
      {setterSet && !zMarked ? (
        <PositionGate
          reason={m.toolSetterCalibrateZHint}
          short={{ label: m.toolSetterCalibrateZShort, tone: 'warning' }}
          data-setter-calibrate=""
        />
      ) : null}
    </InspectorGroup>
  )

  // v0.5 RV2: Run's "Machine settings" (DF228 RL8: a dock tab, these its top-level groups flowing
  // into columns): what Run uses, no name, no tabs
  // (docs/conventions/ui.md#run-settings-v05-rv2)
  if (variant === 'run')
    return (
      <>
        <InspectorGroup title={m.probe}>
          {q(
            'probePlateThickness',
            'depth',
            m.probePlateThickness,
            'length',
            values.probePlateThickness,
            'depth',
            (probePlateThickness) => set({ probePlateThickness }),
            { optional: true },
          )}
          {q(
            'probePlateSize',
            'depth',
            m.probePlateSize,
            'length',
            values.probePlateSize,
            'width',
            (probePlateSize) => set({ probePlateSize }),
            { optional: true },
          )}
          {probeSettings}
        </InspectorGroup>
        {travel}
        {/* DF198 BH7: the bed's holes, measured with the spindle (bed-hole-pattern.md § 1) */}
        <BedHolesGroup
          value={values.bed}
          travel={values.travel}
          workArea={draftWorkArea(values)}
          units={units}
          messages={messages}
          onChange={(bed) => set({ bed })}
          measure={currentPosition?.bed ?? {}}
        />
        {homing}
        {toolChangeGroup}
        {toolSetterGroup}
        {maxFeed}
        {/* DF581: what the virtual machine and the estimate use, the assumed value when empty */}
        {acceleration}
        {spindleGroup}
      </>
    )

  // the quick "New machine…" dialog: the v0.1 fields in one column, as before
  if (!full)
    return (
      <>
        {name}
        {travel}
        {maxFeed}
        {acceleration}
        {zHeight}
        {spindleGroup}
        {rigidity}
        {programUnits}
      </>
    )

  // the Library window: Machine (frame, travel, heights, homing, controller, notes) / Motion
  // (feeds, acceleration, motion planning, drive) / Spindle (DF110)
  const machineTab = (
    <div className={styles['tabBody']}>
      {rigidity}
      {feedsLevel}
      {travel}
      {/* DF198 BH1: the bed's bolt holes, below the travel (bed-hole-pattern.md § 1) */}
      <BedHolesGroup
        value={values.bed}
        travel={values.travel}
        workArea={draftWorkArea(values)}
        units={units}
        messages={messages}
        onChange={(bed) => set({ bed })}
      />
      {zHeight}
      <InspectorGroup title={m.probe}>{probeSettings}</InspectorGroup>
      {homing}
      {toolChangeGroup}
      {toolSetterGroup}
      <InspectorGroup title={g.controller}>
        <FixedField label={m.controller} value={m.controllerValue} info={tips['controller']} />
        <FixedField label={m.toolChanger} value={m.toolChangerValue} info={tips['toolChanger']} />
        {programUnits}
      </InspectorGroup>
      <NotesGroup
        kind="machine"
        value={values.notes}
        messages={messages('notes')}
        onChange={(notes) => set({ notes })}
      />
    </div>
  )
  const motionTab = (
    <div className={styles['tabBody']}>
      {maxFeed}
      {acceleration}
      <InspectorGroup title={m.motion}>
        {q(
          'junctionDeviation',
          'tolerance',
          m.junctionDeviation,
          'length',
          values.junctionDeviation,
          'corner',
          (junctionDeviation) => set({ junctionDeviation }),
          { optional: true },
        )}
        {q(
          'arcTolerance',
          'tolerance',
          m.arcTolerance,
          'length',
          values.arcTolerance,
          'arcTolerance',
          (arcTolerance) => set({ arcTolerance }),
          { optional: true },
        )}
      </InspectorGroup>
      {scalarAxes('stepsPerMm', m.stepsPerMm, m.stepsPerMmAxis)}
    </div>
  )
  return (
    <>
      {name}
      <Tabs<MachineTab>
        label={tabs.label}
        rememberKey="library.machine"
        sticky
        items={[
          {
            value: 'machine',
            label: tabs.machine,
            content: machineTab,
            severity: tabSeverity('machine', messages),
          },
          {
            value: 'motion',
            label: tabs.motion,
            content: motionTab,
            severity: tabSeverity('motion', messages),
          },
          {
            value: 'spindle',
            label: tabs.spindle,
            content: (
              <div className={styles['tabBody']}>
                {spindleGroup}
                {/* DF132 H1: the collet nut and spindle body, for the clamp checks */}
                <HolderGroup
                  value={values.holder}
                  units={units}
                  messages={messages}
                  onChange={(holder) => set({ holder })}
                />
              </div>
            ),
            severity: tabSeverity('spindle', messages),
          },
          {
            value: 'laser',
            label: laserMessages.tab,
            content: (
              <div className={styles['tabBody']}>
                <LaserTab
                  value={values.laser}
                  units={units}
                  messages={messages}
                  onChange={(laser) => set({ laser })}
                />
              </div>
            ),
            severity: tabSeverity('laser', messages),
          },
          ...(controllerTab === undefined
            ? []
            : [
                {
                  value: 'controller' as const,
                  label: tabs.controller,
                  content: <div className={styles['tabBody']}>{controllerTab}</div>,
                },
              ]),
        ]}
      />
    </>
  )
}
