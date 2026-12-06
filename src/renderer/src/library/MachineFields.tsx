// The machine form, shared by the Library window's editor (`full`: adds acceleration, motion
// planning `$11`/`$12`, steps per mm and notes, in three tabs Machine / Motion / Spindle, DF110)
// and the quick "New machine…" dialog (`quick`: the v0.1 fields and the Z height of DF68, no tabs).
// The Spindle tab ends with the holder (collet nut and body, DF132 H1), in the full form only.
// GRBL controller and manual tool change are fixed values (library.md#machine).
// Docs: docs/conventions/ui-library-window.md#layout, L4;
// docs/conventions/inspector-layout.md#per-inspector-target-layout
import { useId } from 'react'
import {
  HOMING_CORNERS,
  PROBE_KINDS,
  RIGIDITY_PRESETS,
  type ProbeDTO,
  type ToolChangeDTO,
} from '../../../core/library/machine.dto'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind } from '../../../core/quantity/units'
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
  type StepKind,
} from '../ui'
import { lengthSource } from '../messages/dfm'
import { Button } from '../ui'
import { AXES, qdto, type Axis, type MachineDraft, type QDto } from './form'
import { FixedField, NameField, NotesGroup, QuantityField, type FormProps } from './fields'
import { HolderGroup } from './HolderGroup'
import { BED_FIELDS, BedHolesGroup } from './BedHolesGroup'
import { PositionGate, type BedPosition, type PositionGateShort } from './PositionGate'
import { draftWorkArea } from './bed-form'
import styles from './LibraryForm.module.css'

const m = libraryMessages.machine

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
  // DF198 BH1: the bed hole pattern (Machine tab)
  ...BED_FIELDS,
  'travel',
  'maxFeedRate',
  'acceleration',
  'stepsPerMm',
  'spindle',
  'programUnits',
  'notes',
]

type MachineTab = 'machine' | 'motion' | 'spindle' | 'controller'

/** The full form's tab of a field key (its first path segment): a problem marks the tab. */
function tabOf(field: string): MachineTab {
  const head = field.split('.')[0]
  // the collet nut belongs to the spindle (tool-holder.md § Implementation (H1))
  if (head === 'spindle' || head === 'holder') return 'spindle'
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

function Choice({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <div className={styles['choice']}>
      <span className={styles['caption']} aria-hidden="true">
        {caption}
      </span>
      {children}
    </div>
  )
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
    opts: { optional?: boolean; info?: string } = {},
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
      info={opts.info}
      optional={opts.optional ?? false}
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

  /** An optional all-or-none group of three scalar axes (acceleration, steps per mm). */
  const scalarAxes = (
    field: 'acceleration' | 'stepsPerMm',
    title: string,
    label: (axis: string) => string,
    note: string,
  ) => (
    <InspectorGroup title={title}>
      {AXES.map((a, i) =>
        q(
          `${field}.${a}`,
          'machine',
          label(a.toUpperCase()),
          'scalar',
          values[field]?.[a],
          AXIS_ICON[a],
          (v) => set({ [field]: { ...values[field], [a]: v } }),
          i === 0 ? { optional: true, info: note } : { optional: true },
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
        { optional: true, info: m.noseToTableNote },
      )}
      {q(
        'spoilboardThickness',
        'depth',
        m.spoilboardThickness,
        'length',
        values.spoilboardThickness,
        'depth',
        (spoilboardThickness) => set({ spoilboardThickness }),
        { optional: true, info: m.spoilboardThicknessNote },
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
        { optional: true, info: m.probePlateSizeNote },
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
        { optional: true, info: m.probePlateThicknessNote },
      )}
    </InspectorGroup>
  )
  // v0.5 RV4: the probe for X/Y probing and its feeds (run-probing.md#probe-settings-rv4)
  const probe = (patch: Partial<ProbeDTO>) =>
    set({ probe: { ...(values.probe ?? { kind: 'zPlate' }), ...patch } })
  const kind = values.probe?.kind ?? 'zPlate'
  const probeSettings = [
    <Field key="probe.kind" label={m.probeKind} messages={messages('probe.kind')}>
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
            { optional: true, info: m.probeWallOffsetNote },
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
            { optional: true, info: m.probeTipDiameterNote },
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
      { optional: true, info: m.probeFastFeedNote },
    ),
    q(
      'probe.slowFeed',
      'feed',
      m.probeSlowFeed,
      'feedRate',
      values.probe?.slowFeed,
      'plunge',
      (slowFeed) => probe({ slowFeed }),
      { optional: true, info: m.probeSlowFeedNote },
    ),
    q(
      'probe.retract',
      'small',
      m.probeRetract,
      'length',
      values.probe?.retract,
      'retract',
      (retract) => probe({ retract }),
      { optional: true, info: m.probeRetractNote },
    ),
    // hardening DF172: an offset 3D probe beside the spindle (run-tool-setter-outline.md#safety)
    <Field
      key="probe.carriage3d"
      label={m.probeCarriage3d}
      kind="toggle"
      info={m.probeCarriage3dNote}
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
      <Choice caption={m.control}>
        <SegmentedControl<'manual' | 'gcode'>
          label={m.control}
          options={[
            { value: 'manual', label: m.controls.manual },
            { value: 'gcode', label: m.controls.gcode },
          ]}
          value={values.spindle.control}
          onValueChange={(control) => spindle({ control })}
        />
      </Choice>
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
        { optional: true, info: m.minSpeedNote },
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
            { optional: true, info: m.controllerRangeNote },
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
        { optional: true, info: m.powerNote },
      )}
    </InspectorGroup>
  )
  const rigidity = (
    <Field label={m.rigidity} messages={messages('rigidity')}>
      <Select
        options={RIGIDITY_PRESETS.map((r) => ({ value: r, label: m.rigidities[r] }))}
        value={values.rigidity ?? 'extrusion'}
        onValueChange={(rigidity) => set({ rigidity })}
      />
    </Field>
  )
  const programUnits = (
    <Choice caption={m.programUnits}>
      <SegmentedControl<'mm' | 'in'>
        label={m.programUnits}
        options={[
          { value: 'mm', label: m.units.mm },
          { value: 'in', label: m.units.in },
        ]}
        value={values.programUnits}
        onValueChange={(programUnits) => set({ programUnits })}
      />
    </Choice>
  )

  const homing = (
    <InspectorGroup
      // in Run the navigator already has a "Homing" region (a landmark's name is unique)
      title={variant === 'run' ? m.homingLimits : m.homing}
    >
      <Field label={m.homingCorner} messages={messages('homingCorner')} info={m.homingCornerNote}>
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
        { optional: true, info: m.pullOffNote },
      )}
      <Switch
        label={m.softLimits}
        checked={values.softLimits ?? true}
        onCheckedChange={(softLimits) => set({ softLimits })}
      />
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
        { optional: true, info: m.toolChangeZNote },
      )}
      {q(
        'toolChange.x',
        'xy',
        m.toolChangeX,
        'length',
        values.toolChange?.x,
        'positionX',
        (x) => toolChange({ x }),
        { optional: true, info: m.toolChangeXNote },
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
      info={m.toolSetterHint}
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
          <Button
            size="sm"
            disabled={useXY === undefined}
            title={currentPosition.reason ?? m.toolSetterUseHint}
            aria-describedby={useXY === undefined ? setterReasonId : undefined}
            onClick={() =>
              useXY === undefined
                ? undefined
                : set({ toolSetter: { x: lengthDto(useXY[0]), y: lengthDto(useXY[1]) } })
            }
          >
            {m.toolSetterUse}
          </Button>
        )}
        {values.toolSetter === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={() => set({ toolSetter: undefined })}>
            {m.toolSetterClear}
          </Button>
        )}
        {setterSet && toolChangeXYUnset ? (
          <Button
            size="sm"
            variant="ghost"
            title={m.toolSetterWaitHereHint}
            onClick={() => toolChange({ x: values.toolSetter!.x, y: values.toolSetter!.y })}
          >
            {m.toolSetterWaitHere}
          </Button>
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
            { optional: true, info: m.probePlateThicknessNote },
          )}
          {q(
            'probePlateSize',
            'depth',
            m.probePlateSize,
            'length',
            values.probePlateSize,
            'width',
            (probePlateSize) => set({ probePlateSize }),
            { optional: true, info: m.probePlateSizeNote },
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
        <FixedField label={m.controller} value={m.controllerValue} />
        <FixedField label={m.toolChanger} value={m.toolChangerValue} info={m.toolChangerHint} />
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
      {scalarAxes('acceleration', m.acceleration, m.accelerationAxis, m.accelerationNote)}
      <InspectorGroup title={m.motion}>
        {q(
          'junctionDeviation',
          'tolerance',
          m.junctionDeviation,
          'length',
          values.junctionDeviation,
          'corner',
          (junctionDeviation) => set({ junctionDeviation }),
          { optional: true, info: m.junctionDeviationNote },
        )}
        {q(
          'arcTolerance',
          'tolerance',
          m.arcTolerance,
          'length',
          values.arcTolerance,
          'arcTolerance',
          (arcTolerance) => set({ arcTolerance }),
          { optional: true, info: m.arcToleranceNote },
        )}
      </InspectorGroup>
      {scalarAxes('stepsPerMm', m.stepsPerMm, m.stepsPerMmAxis, m.stepsPerMmNote)}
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
