// The machine editor's Laser tab (Library window only, DF234 LZ2): none, with the modules that have
// confirmed values as a starting point; else the module, its measured position, its output and its
// presets. An empty offset or focus reads "Not measured": never 0.
// Docs: docs/architecture/library.md#laser-head, docs/conventions/ui-library-window.md#laser-tab
import { LASER_MODULES, type LaserModuleId } from '../../../core/library/laser'
import {
  LASER_AIR_OUTPUTS,
  LASER_WIRINGS,
  type LaserAirOutput,
} from '../../../core/library/laser.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind } from '../../../core/quantity/units'
import { laserMessages as m } from '../messages/laser'
import {
  Button,
  Field,
  FieldInput,
  Info,
  InspectorGroup,
  Select,
  Switch,
  type FieldIconName,
  type FieldMessage,
  type StepKind,
} from '../ui'
import { QuantityField } from './fields'
import { newLaser, type LaserDraft, type QDto } from './form'
import { LaserPresets } from './LaserPresets'
import styles from './LibraryForm.module.css'

/** Every field key of the tab (issue mapping). */
export const LASER_FIELDS: readonly string[] = [
  'laser.name',
  'laser.power',
  'laser.wavelength',
  'laser.spotSize',
  'laser.pointer',
  'laser.offset',
  'laser.offset.x',
  'laser.offset.y',
  'laser.focusBelowNose',
  'laser.focusDistance',
  'laser.wiring',
  'laser.separateSignalConfirmed',
  'laser.control.maxS',
  'laser.control.minS',
  'laser.airAssist',
  'laser.presets',
]

const MODULES = Object.keys(LASER_MODULES) as LaserModuleId[]

export interface LaserTabProps {
  readonly value: LaserDraft | undefined
  readonly units: UnitSystem
  readonly messages: (field: string) => FieldMessage[]
  readonly onChange: (laser: LaserDraft | undefined) => void
}

export function LaserTab(props: LaserTabProps): React.JSX.Element {
  const { value, units, onChange } = props
  if (value !== undefined) return <LaserFields {...props} value={value} />
  return (
    <InspectorGroup title={m.title} info={m.tips.group}>
      <p className={styles['gate']}>
        <span className={styles['groupNote']}>{m.none}</span>
        <Info label={m.about(m.none)} align="start">
          {m.noneHint}
        </Info>
      </p>
      <div className={styles['actions']}>
        {MODULES.map((id) => (
          <Button key={id} size="sm" onClick={() => onChange(newLaser(units, id))}>
            {m.addModule(LASER_MODULES[id].name)}
          </Button>
        ))}
        <Button size="sm" onClick={() => onChange(newLaser(units))}>
          {m.addOther}
        </Button>
      </div>
    </InspectorGroup>
  )
}

function LaserFields({
  value,
  units,
  messages,
  onChange,
}: LaserTabProps & { readonly value: LaserDraft }): React.JSX.Element {
  const set = (patch: Partial<LaserDraft>) => onChange({ ...value, ...patch })
  const q = <K extends QuantityKind>(
    field: string,
    stepKind: StepKind,
    tip: keyof typeof m.tips & keyof typeof m,
    kind: K,
    v: QuantityDTO | undefined,
    icon: FieldIconName,
    onValue: (v: QDto<K> | undefined) => void,
    placeholder?: string,
  ) => (
    <QuantityField
      field={`laser.${field}`}
      stepKind={stepKind}
      label={m[tip] as string}
      kind={kind}
      value={v}
      units={units}
      icon={icon}
      messages={messages}
      info={m.tips[tip]}
      code={tip === 'maxS' ? 30 : tip === 'minS' ? 31 : undefined}
      optional
      placeholder={placeholder}
      onChange={onValue}
    />
  )
  const offsetProblems = messages('laser.offset').filter(
    (x) => !['x', 'y'].some((a) => messages(`laser.offset.${a}`).some((y) => y.id === x.id)),
  )
  return (
    <>
      <InspectorGroup title={m.title} info={m.tips.group}>
        <Field label={m.name} messages={messages('laser.name')}>
          <FieldInput
            face="text"
            value={value.name}
            maxLength={60}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        {q('power', 'count', 'power', 'power', value.power, 'spindle', (power) => set({ power }))}
        {q('wavelength', 'count', 'wavelength', 'scalar', value.wavelength, 'feed', (wavelength) =>
          set({ wavelength }),
        )}
        {q('spotSize', 'tolerance', 'spotSize', 'length', value.spotSize, 'diameter', (spotSize) =>
          set({ spotSize }),
        )}
        <Field
          label={m.pointer}
          kind="toggle"
          info={m.tips.pointer}
          messages={messages('laser.pointer')}
        >
          <Switch
            label={m.pointer}
            hideLabel
            checked={value.pointer === true}
            onCheckedChange={(on) => set({ pointer: on ? true : undefined })}
          />
        </Field>
        <div className={styles['actions']}>
          <Button size="sm" variant="ghost" onClick={() => onChange(undefined)}>
            {m.remove}
          </Button>
        </div>
      </InspectorGroup>
      <InspectorGroup title={m.position}>
        {q(
          'offset.x',
          'small',
          'offsetX',
          'length',
          value.offset?.x,
          'positionX',
          (x) => set({ offset: { ...value.offset, x } }),
          m.notMeasured,
        )}
        {q(
          'offset.y',
          'small',
          'offsetY',
          'length',
          value.offset?.y,
          'positionY',
          (y) => set({ offset: { ...value.offset, y } }),
          m.notMeasured,
        )}
        {offsetProblems.map((e) => (
          <p key={e.id} role="alert" className={styles['groupError']}>
            {e.text}
          </p>
        ))}
        {q(
          'focusBelowNose',
          'small',
          'focusBelowNose',
          'length',
          value.focusBelowNose,
          'stickout',
          (focusBelowNose) => set({ focusBelowNose }),
          m.notMeasured,
        )}
        {q(
          'focusDistance',
          'small',
          'focusDistance',
          'length',
          value.focusDistance,
          'clearance',
          (focusDistance) => set({ focusDistance }),
          m.notMeasured,
        )}
      </InspectorGroup>
      <InspectorGroup title={m.output}>
        <Field label={m.wiring} info={m.tips.wiring} messages={messages('laser.wiring')}>
          <Select
            options={LASER_WIRINGS.map((w) => ({ value: w, label: m.wirings[w] }))}
            value={value.wiring ?? 'sharedPwm'}
            // another wiring is another measurement: never carried over
            onValueChange={(wiring) => set({ wiring, separateSignalConfirmed: undefined })}
          />
        </Field>
        {value.wiring === 'ownOutput' ? (
          <Field
            label={m.separateSignalConfirmed}
            kind="toggle"
            info={m.tips.separateSignalConfirmed}
            messages={messages('laser.separateSignalConfirmed')}
          >
            <Switch
              label={m.separateSignalConfirmed}
              hideLabel
              checked={value.separateSignalConfirmed === true}
              onCheckedChange={(on) => set({ separateSignalConfirmed: on ? true : undefined })}
            />
          </Field>
        ) : null}
        {q(
          'control.maxS',
          'count',
          'maxS',
          'scalar',
          value.control?.maxS,
          'machine',
          (maxS) => set({ control: { ...value.control, maxS } }),
          '1000',
        )}
        {q(
          'control.minS',
          'count',
          'minS',
          'scalar',
          value.control?.minS,
          'machine',
          (minS) => set({ control: { ...value.control, minS } }),
          '0',
        )}
        <Field label={m.airAssist} info={m.tips.airAssist} messages={messages('laser.airAssist')}>
          <Select<LaserAirOutput | 'none'>
            options={(['none', ...LASER_AIR_OUTPUTS] as const).map((o) => ({
              value: o,
              label: m.airOutputs[o],
            }))}
            value={value.airAssist ?? 'none'}
            onValueChange={(o) => set({ airAssist: o === 'none' ? undefined : o })}
          />
        </Field>
      </InspectorGroup>
      <InspectorGroup title={m.presets.title}>
        <LaserPresets
          presets={value.presets ?? []}
          air={value.airAssist !== undefined}
          units={units}
          messages={messages}
          onChange={(presets) => set({ presets })}
        />
      </InspectorGroup>
    </>
  )
}
