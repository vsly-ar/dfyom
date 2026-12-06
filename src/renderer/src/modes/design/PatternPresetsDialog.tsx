// The pattern's Presets dialog (hardening DF107): a modal grid of preview cards, one per preset,
// each a window onto its lattice (`presetThumb` at PREVIEW size), its name, a one-line
// description and its key numbers. It is the shared PresetsDialog shell with the engraving's
// (P12): one radio group with a roving focus, arrows move (up/down a row), Home/End jump, Enter,
// Space or a click applies and closes, Escape or the footer's Close (P10) closes without a change.
// The preset the pattern already is is marked Current and focused on open. Applying is the
// caller's one `design.pattern.update` (one undo step).
// H1 (pattern-presets.md § UI): a segmented control above the grid, Decorative · Heatsink, opens
// on the group of the current preset, else the last one used this session. A heatsink card does
// not apply at once: the dialog shows its parameter step in place of the grid (fin thickness,
// slot width with the library's flat end mills ≤ it, fin height, outer wall, the live read-out
// and warnings); Apply sends the fields and the tool as one gesture, Back or Escape returns.
// H2: the Square, Round and Staggered pin-fin cards and their step (pin size, channel with the
// library's flat end mills ≤ it and the Ø + 0.5 mm suggestion, pin height); the current heatsink
// card's step starts from the pattern's own sizes.
// H3: the Radial fins card and step (fin at the hub, slot with its tool, fin height, hub Ø, part Ø
// and centre from a circle boundary or outline profile, else the face; the count editable).
// Doc: docs/modes/patterns.md#presets-dialog-and-more-presets-df107, docs/conventions/ui.md#pattern-inspector-p1,
// docs/modes/pattern-presets.md#ui, docs/modes/pattern-presets.md#implementation-h2,
// docs/modes/pattern-presets.md#implementation-h3
import { useEffect, useId, useState } from 'react'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import {
  channelCut,
  pinCentres,
  pinFins,
  pinFinsArgs,
  radialFins,
  radialFinsArgs,
  slotCut,
  straightFins,
  straightFinsArgs,
  suggestedChannel,
  type PinFinsLayout,
  type PinKind,
  type RadialFinsLayout,
  type StraightFinsLayout,
} from '../../../../core/design/pattern/heatsink'
import { PATTERN_PRESETS, type PatternPreset } from '../../../../core/design/pattern/presets'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { designMessages, type ReadoutRow } from '../../messages/design'
import { lengthSource } from '../../messages/dfm'
import { useLibraryVersion, useShell } from '../../shell/ShellContext'
import {
  Button,
  Field,
  Icon,
  QuantityInput,
  SegmentedControl,
  Select,
  type FieldMessage,
  type IconName,
} from '../../ui'
import styles from './Design.module.css'
import { defaultUnit } from './model'
import { matchesPreset, presetNumbers } from './pattern-presets'
import { PREVIEW, presetRings, presetThumb, type RingGuide } from './pattern-thumbs'
import { PresetsDialog } from './PresetsDialog'

const p = designMessages.features.pattern
const hs = designMessages.features.heatsink

/** Cards per row (the grid's columns; Up/Down move by a row). */
export const PRESET_COLUMNS = 4

/** The previews, computed once. */
const PREVIEWS = new Map(PATTERN_PRESETS.map((preset) => [preset.id, presetThumb(preset, PREVIEW)]))
/** P10: a polar preset's ring guides, drawn faint behind its cells. */
const RINGS = new Map(PATTERN_PRESETS.map((preset) => [preset.id, presetRings(preset, PREVIEW)]))

export type Group = 'decorative' | 'heatsink'
/** The session's last group (H1), kept with the inspector's remembered steps. */
export const PRESET_GROUP_KEY = 'pattern.presetGroup'

/** The heatsink cards (H1: Straight fins; H2: the three pin fins; H3 adds radial). */
export type HeatsinkId =
  'straightFins' | 'squarePins' | 'roundPins' | 'staggeredPins' | 'radialFins'
interface HeatsinkCard {
  readonly id: HeatsinkId
  readonly icon: IconName
}
const HEATSINK: readonly HeatsinkCard[] = [
  { id: 'straightFins', icon: 'fins-straight' },
  { id: 'squarePins', icon: 'pins-square' },
  { id: 'roundPins', icon: 'pins-round' },
  { id: 'staggeredPins', icon: 'pins-staggered' },
  { id: 'radialFins', icon: 'fins-radial' },
]
/** The pin kind of a pin card. */
const PIN_KIND: Readonly<Record<HeatsinkId, PinKind | undefined>> = {
  straightFins: undefined,
  squarePins: 'square',
  roundPins: 'round',
  staggeredPins: 'staggered',
  radialFins: undefined,
}
/** The card of a pin kind (the inspector's current card). */
export const PIN_CARD: Readonly<Record<PinKind, HeatsinkId>> = {
  square: 'squarePins',
  round: 'roundPins',
  staggered: 'staggeredPins',
}

/** The straight-fins card's sample numbers (the user's heatsink, mm). */
const SAMPLE = { fin: 1.5, slot: 2, height: 10, wall: 1.5, across: 40, along: 40 }
/** The pin cards' sample numbers (the doc's worked example, mm). */
const PIN_SAMPLE = { pin: 3, channel: 2.5, height: 8, across: 40, along: 40 }
/** The radial card's sample numbers (the doc's worked example, mm): 21 slots. */
const RADIAL_SAMPLE = { fin: 1.5, slot: 2, height: 8, hub: 24, outer: 60 }

/** The pocket's default finishing allowance (plan strategy, mm): the step's slot note. */
const ALLOWANCE = 0.2

/** The face and stock the step lays out on (mm). */
export interface HeatsinkFace {
  readonly across: number
  readonly along: number
  /** Material under the face; undefined: no base in the read-out. */
  readonly thickness: number | undefined
  /**
   * H3: the round part the radial step centres on (face frame, mm): a circle boundary
   * or outline profile (`name`), else the face's centre and its smaller side (no name).
   */
  readonly round?:
    | {
        readonly centre: readonly [number, number]
        readonly diameter: number
        readonly name?: string
      }
    | undefined
}

/**
 * The heatsink card the pattern already is, with its sizes in the step's terms (mm): straight
 * fins `fin`, `slot`, `height`, `wall`; pins `pin`, `channel`, `height`. Its step starts from them.
 */
export interface CurrentHeatsink {
  readonly id: HeatsinkId
  readonly values: Readonly<Record<string, number>>
}

/** A library flat end mill (`library.tool.list`), mm. */
export interface FlatEndMill {
  readonly id: string
  readonly name: string
  readonly diameter: number
  readonly fluteLength: number | undefined
}

/** The library's flat end mills, smallest first; refreshed when the library changes. */
export function useFlatEndMills(): FlatEndMill[] {
  const { bridge } = useShell()
  const version = useLibraryVersion()
  const [tools, setTools] = useState<FlatEndMill[]>([])
  useEffect(() => {
    let live = true
    void bridge.call('library.tool.list', {}).then((r) => {
      if (!live || !r.ok) return
      const items = (
        r.value as {
          items: {
            id: string
            name: string
            type?: string
            diameter?: QuantityDTO
            fluteLength?: QuantityDTO
          }[]
        }
      ).items
      const mm = (q: QuantityDTO | undefined) => {
        const v = q === undefined ? undefined : Quantity.fromDTO(q)
        return v?.isOk() ? v.unwrap().canonical : undefined
      }
      setTools(
        items
          .filter((i) => i.type === 'flatEndMill' && (mm(i.diameter) ?? 0) > 0)
          .map((i) => ({
            id: i.id,
            name: i.name,
            diameter: mm(i.diameter)!,
            fluteLength: mm(i.fluteLength),
          }))
          .sort((a, b) => a.diameter - b.diameter),
      )
    })
    return () => {
      live = false
    }
  }, [bridge, version])
  return tools
}

export function PatternPresetsDialog({
  feature,
  onApply,
  heatsink,
}: {
  feature: FeatureDTO
  /** Applies the preset's args (one `design.pattern.update`). */
  onApply: (preset: PatternPreset) => void
  /** H1: the face for the parameter step, and the Apply of a heatsink (one gesture). */
  heatsink?:
    | {
        readonly face: HeatsinkFace | undefined
        readonly units: UnitSystem
        /** The heatsink card the pattern is (the dialog opens on Heatsink, its step pre-filled). */
        readonly current: CurrentHeatsink | undefined
        /** The library's flat end mills (`useFlatEndMills`). */
        readonly tools: readonly FlatEndMill[]
        /** The group last used this session, and its setter (the inspector's remembered steps). */
        readonly lastGroup: Group | undefined
        readonly onGroup: (group: Group) => void
        readonly apply: (
          args: Record<string, unknown>,
          toolLibraryItemId: string | undefined,
        ) => void
      }
    | undefined
}): React.JSX.Element {
  const remembered = heatsink?.lastGroup
  const current = PATTERN_PRESETS.findIndex((preset) => matchesPreset(feature, preset))
  const currentHeatsink = heatsink?.current
  const opening: Group =
    currentHeatsink !== undefined
      ? 'heatsink'
      : current >= 0
        ? 'decorative'
        : (remembered ?? 'decorative')
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState<Group>(opening)
  const [step, setStep] = useState<HeatsinkCard | undefined>(undefined)
  const fins = useStraightFinsStep(
    heatsink?.face,
    heatsink?.units ?? 'mm',
    heatsink?.tools ?? [],
    () => setStep(undefined),
  )
  const pins = usePinFinsStep(heatsink?.face, heatsink?.units ?? 'mm', heatsink?.tools ?? [], () =>
    setStep(undefined),
  )
  const radial = useRadialFinsStep(
    heatsink?.face,
    heatsink?.units ?? 'mm',
    heatsink?.tools ?? [],
    () => setStep(undefined),
  )
  const openChange = (o: boolean) => {
    if (o) {
      setGroup(opening)
      // each step starts from the sample sizes, or the current heatsink's own (H2)
      const values = currentHeatsink?.values
      fins.reset(currentHeatsink?.id === 'straightFins' ? values : undefined)
      pins.reset(
        currentHeatsink !== undefined && PIN_KIND[currentHeatsink.id] !== undefined
          ? values
          : undefined,
      )
      radial.reset(currentHeatsink?.id === 'radialFins' ? values : undefined)
    }
    setStep(undefined)
    setOpen(o)
  }
  const choose = (g: Group) => {
    setGroup(g)
    heatsink?.onGroup(g)
  }

  const header =
    heatsink === undefined || step !== undefined ? undefined : (
      <div className={styles['presetGroups']}>
        <SegmentedControl
          label={p.presetGroupLabel}
          size="sm"
          options={(['decorative', 'heatsink'] as const).map((g) => ({
            value: g,
            label: p.presetGroups[g] ?? g,
            icon: <Icon name={g === 'heatsink' ? 'heatsink' : 'pattern'} />,
          }))}
          value={group}
          onValueChange={choose}
        />
      </div>
    )
  const trigger = (
    <Button size="sm" data-pattern-presets>
      {p.presetsButton}
    </Button>
  )

  if (group === 'heatsink' && heatsink !== undefined) {
    const applied = (args: Record<string, unknown>, tool: string | undefined) => {
      setOpen(false)
      setStep(undefined)
      heatsink.apply(args, tool)
    }
    const stepKind = step === undefined ? undefined : PIN_KIND[step.id]
    return (
      <PresetsDialog<HeatsinkCard>
        title={p.presetsTitle}
        description={p.heatsinkDescription}
        closeLabel={p.presetsClose}
        currentLabel={p.presetCurrent}
        trigger={trigger}
        presets={HEATSINK}
        current={HEATSINK.findIndex((c) => c.id === currentHeatsink?.id)}
        columns={PRESET_COLUMNS}
        name={(c) => p.heatsinkNames[c.id] ?? c.id}
        describe={(c) => p.heatsinkDescriptions[c.id] ?? ''}
        numbers={(c) =>
          c.id === 'radialFins'
            ? p.radialNumbers('1.5 mm', '2 mm', '8 mm')
            : PIN_KIND[c.id] === undefined
              ? p.heatsinkNumbers('1.5 mm', '2 mm', '10 mm')
              : p.pinNumbers(PIN_KIND[c.id] === 'square' ? '3 mm' : 'Ø 3 mm', '2.5 mm', '8 mm')
        }
        preview={(c) => {
          const kind = PIN_KIND[c.id]
          return c.id === 'radialFins' ? (
            <RadialPreview />
          ) : kind === undefined ? (
            <FinsPreview />
          ) : (
            <PinsPreview kind={kind} />
          )
        }}
        icon={(c) => <Icon name={c.icon} />}
        header={header}
        onChoose={(c) => {
          setStep(c)
          return true
        }}
        step={
          step === undefined
            ? undefined
            : step.id === 'radialFins'
              ? radial.step(step, applied)
              : stepKind === undefined
                ? fins.step(applied)
                : pins.step(stepKind, step, applied)
        }
        onApply={() => undefined}
        open={open}
        onOpenChange={openChange}
      />
    )
  }
  return (
    <PresetsDialog
      title={p.presetsTitle}
      description={p.presetsDescription}
      closeLabel={p.presetsClose}
      currentLabel={p.presetCurrent}
      trigger={trigger}
      presets={PATTERN_PRESETS}
      current={current}
      columns={PRESET_COLUMNS}
      name={(preset) => p.presetNames[preset.id] ?? preset.id}
      describe={(preset) => p.presetDescriptions[preset.id] ?? ''}
      numbers={(preset) => presetNumbers(preset, p.presetWords)}
      preview={(preset) => (
        <PresetPreview cells={PREVIEWS.get(preset.id) ?? []} rings={RINGS.get(preset.id) ?? []} />
      )}
      header={header}
      onApply={onApply}
      open={open}
      onOpenChange={openChange}
    />
  )
}

const mmQ = (mm: number): Quantity | undefined => {
  const q = Quantity.parse(`${Math.round(mm * 1e6) / 1e6} mm`, {
    kind: 'length',
    defaultUnit: 'mm',
  })
  return q.isOk() ? q.unwrap() : undefined
}
/** A step's sizes as quantities: `values` (mm) where given, else the sample's. */
function startFrom<K extends string>(
  keys: readonly K[],
  sample: Readonly<Record<K, number>>,
  values: Readonly<Record<string, number>> | undefined,
): Record<K, Quantity | undefined> {
  const out = {} as Record<K, Quantity | undefined>
  for (const k of keys) out[k] = mmQ(values?.[k] ?? sample[k])
  return out
}
const note = (id: string, text: string, severity: FieldMessage['severity'] = 'note') => ({
  id,
  severity,
  text,
})

/** The library's flat end mills that fit a slot or channel (Q206), the largest first. */
const fittingTools = (tools: readonly FlatEndMill[], width: number | undefined) =>
  width === undefined ? [] : tools.filter((t) => t.diameter <= width + 0.02 + 1e-9).reverse()

/** The step's Tool field: the fitting flat end mills, with notes. */
function ToolSelect({
  fitting,
  tool,
  none,
  messages,
  onChange,
}: {
  fitting: readonly FlatEndMill[]
  tool: FlatEndMill | undefined
  none: string
  messages: FieldMessage[]
  onChange: (id: string) => void
}): React.JSX.Element {
  return (
    <div data-heatsink-field="tool">
      <Field label={p.slotTool} messages={messages} info={hs.tips.tool}>
        <Select
          options={fitting.map((t) => ({
            value: t.id,
            label: t.name,
            icon: <Icon name="flat-end-mill" />,
          }))}
          value={tool?.id ?? ''}
          placeholder={none}
          disabled={fitting.length === 0}
          onValueChange={onChange}
        />
      </Field>
    </div>
  )
}

/** A step's length field (the user's units; `stepKey` remembers the adjust step). */
function StepField({
  name,
  tip,
  label,
  value,
  units,
  depth,
  messages = [],
  onCommit,
}: {
  name: string
  /** DF229 HL6: its help tip (`heatsink.tips`). */
  tip: keyof typeof hs.tips
  label: string
  value: Quantity | undefined
  units: UnitSystem
  depth: boolean
  messages?: FieldMessage[]
  onCommit: (q: Quantity) => void
}): React.JSX.Element {
  return (
    <div data-heatsink-field={name}>
      <QuantityInput
        label={label}
        kind="length"
        defaultUnit={defaultUnit('length', units)}
        value={value}
        stepKind={depth ? 'depth' : 'small'}
        stepKey={`heatsink.${name}`}
        info={hs.tips[tip]}
        onCommit={onCommit}
        messages={messages}
      />
    </div>
  )
}

/**
 * A heatsink read-out as a key/value list (H4): the step's Result panel and the inspector, so
 * the numbers scan as a column instead of wrapping as one sentence.
 */
export function ReadoutList({
  rows,
  label,
  ...data
}: {
  rows: readonly ReadoutRow[]
  label: string
} & Record<`data-${string}`, string | boolean>): React.JSX.Element {
  return (
    <dl className={styles['readoutList']} aria-label={label} {...data}>
      {rows.map(([key, value]) => (
        <div key={key} className={styles['readoutRow']} data-readout-row={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A step's body: its card's icon and name, the fields, and beside them the live Result (H4). */
function StepBody({
  card,
  name,
  fields,
  readout,
}: {
  card: HeatsinkCard
  name: string
  fields: React.ReactNode
  /** The read-out's rows, or the no-fit message. */
  readout: readonly ReadoutRow[] | string
}): React.JSX.Element {
  return (
    <div className={styles['heatsinkStep']} data-heatsink-step={card.id}>
      {/* H4: the step's heading takes the focus when it opens (PresetsDialog's `data-step-focus`):
          Tab then walks the fields, and no field's adjust popover opens by itself */}
      <h3 className={styles['heatsinkStepHead']} tabIndex={-1} data-step-focus>
        <Icon name={card.icon} />
        <span className={styles['presetName']}>{name}</span>
      </h3>
      <div className={styles['heatsinkFields']}>{fields}</div>
      <section className={styles['heatsinkResult']} aria-label={p.result}>
        <h3 className={styles['heatsinkResultTitle']}>{p.result}</h3>
        {typeof readout === 'string' ? (
          <p className={styles['heatsinkNoFit']} data-heatsink-readout>
            {readout}
          </p>
        ) : (
          <ReadoutList rows={readout} label={p.result} data-heatsink-readout />
        )}
      </section>
    </div>
  )
}

/** A step's footer: Back and Apply. */
function stepFooter(onBack: () => void, disabled: boolean, onApply: () => void): React.ReactNode {
  return (
    <>
      <Button onClick={onBack} data-heatsink-back>
        {p.back}
      </Button>
      <Button
        variant="primary"
        icon={<Icon name="heatsink" />}
        disabled={disabled}
        data-heatsink-apply
        onClick={onApply}
      >
        {p.apply}
      </Button>
    </>
  )
}

type StepResult = { content: React.ReactNode; footer: React.ReactNode; onBack: () => void }
type ApplyFn = (args: Record<string, unknown>, tool: string | undefined) => void

const FIN_KEYS = ['fin', 'slot', 'height', 'wall'] as const
type FinValues = Record<(typeof FIN_KEYS)[number], Quantity | undefined> & {
  /** Library item id; undefined: the largest flat end mill ≤ the slot. */
  readonly tool: string | undefined
}

/**
 * The Straight fins parameter step (H1): its fields, the slot's tool, the live read-out and
 * warnings, and Back / Apply. Values persist while the dialog is open.
 */
function useStraightFinsStep(
  face: HeatsinkFace | undefined,
  units: UnitSystem,
  tools: readonly FlatEndMill[],
  onBack: () => void,
) {
  const start = (values?: Readonly<Record<string, number>>): FinValues => ({
    ...startFrom(FIN_KEYS, SAMPLE, values),
    tool: undefined,
  })
  const [v, setV] = useState<FinValues>(() => start())
  const slot = v.slot?.canonical
  const fitting = fittingTools(tools, slot)
  const tool = fitting.find((t) => t.id === v.tool) ?? fitting[0]
  const sizes =
    face === undefined ||
    v.fin === undefined ||
    v.slot === undefined ||
    v.height === undefined ||
    v.wall === undefined
      ? undefined
      : {
          fin: v.fin.canonical,
          slot: v.slot.canonical,
          height: v.height.canonical,
          wall: v.wall.canonical,
          across: face.across,
          along: face.along,
          thickness: face.thickness,
        }
  const layout: StraightFinsLayout | undefined =
    sizes === undefined ? undefined : straightFins(sizes)
  const len = (x: number) => lengthSource(x, units)

  const field = (key: (typeof FIN_KEYS)[number], label: string, messages: FieldMessage[] = []) => (
    <StepField
      name={key}
      tip={key}
      label={label}
      value={v[key]}
      units={units}
      depth={key === 'height'}
      messages={messages}
      onCommit={(q) => setV((x) => ({ ...x, [key]: q }))}
    />
  )
  const slotNotes: FieldMessage[] =
    tool === undefined || slot === undefined
      ? []
      : [note('cut', p.slotCut[slotCut(slot, tool.diameter, ALLOWANCE)] ?? '')]
  const height = v.height?.canonical
  const short =
    tool?.fluteLength !== undefined && height !== undefined && height > tool.fluteLength + 1e-9
  const toolNotes: FieldMessage[] =
    tool === undefined
      ? [note('none', p.slotToolNone, 'soft')]
      : [
          ...(tool.fluteLength !== undefined && height !== undefined
            ? [
                note(
                  'flute',
                  p.fluteNote(len(height), len(tool.fluteLength), short),
                  short ? 'soft' : 'note',
                ),
              ]
            : []),
          note('chips', p.chipsNote),
        ]
  const tall = layout !== undefined && layout.ratio > 8
  const readout =
    layout === undefined || sizes === undefined
      ? p.noFit
      : [
          ...p.finsRows(
            layout.slots,
            len(sizes.slot),
            layout.fins,
            len(sizes.fin),
            len(sizes.height),
            layout.ratio,
            layout.base === undefined ? undefined : len(layout.base),
          ),
          p.finsWalls(len(layout.wall)),
        ]

  const step = (apply: ApplyFn): StepResult => ({
    content: (
      <StepBody
        card={HEATSINK[0]!}
        name={p.heatsinkNames['straightFins'] ?? ''}
        readout={readout}
        fields={
          <>
            {field('fin', p.fin, tall ? [note('tall', p.tallFins(layout.ratio), 'soft')] : [])}
            {field('slot', p.slot, slotNotes)}
            <ToolSelect
              fitting={fitting}
              tool={tool}
              none={p.slotToolNone}
              messages={toolNotes}
              onChange={(id) => setV((x) => ({ ...x, tool: id }))}
            />
            {field('height', p.finHeight)}
            {field('wall', p.wall)}
          </>
        }
      />
    ),
    footer: stepFooter(onBack, layout === undefined || sizes === undefined, () => {
      if (layout === undefined || sizes === undefined) return
      apply(straightFinsArgs(sizes, layout), tool?.id)
    }),
    onBack,
  })
  /** The step starts from the sample sizes (or the pattern's own) each time the dialog opens. */
  const reset = (values?: Readonly<Record<string, number>>) => setV(start(values))
  return { step, reset }
}

const PIN_KEYS = ['pin', 'channel', 'height'] as const
type PinValues = Record<(typeof PIN_KEYS)[number], Quantity | undefined> & {
  /** Library item id; undefined: the largest flat end mill ≤ the channel. */
  readonly tool: string | undefined
}

/**
 * The pin-fin parameter step (H2), shared by the three pin cards: pin size (round: diameter),
 * channel with its tool and the Ø + 0.5 mm suggestion (§ DFM Pins), pin height, the live read-out
 * and warnings, Back / Apply. Margin 0: the channels open at every edge. Values persist while the
 * dialog is open (across the three pin cards).
 */
function usePinFinsStep(
  face: HeatsinkFace | undefined,
  units: UnitSystem,
  tools: readonly FlatEndMill[],
  onBack: () => void,
) {
  const start = (values?: Readonly<Record<string, number>>): PinValues => ({
    ...startFrom(PIN_KEYS, PIN_SAMPLE, values),
    tool: undefined,
  })
  const [v, setV] = useState<PinValues>(() => start())
  const len = (x: number) => lengthSource(x, units)

  const step = (kind: PinKind, card: HeatsinkCard, apply: ApplyFn): StepResult => {
    const channel = v.channel?.canonical
    const fitting = fittingTools(tools, channel)
    const tool = fitting.find((t) => t.id === v.tool) ?? fitting[0]
    const sizes =
      face === undefined || v.pin === undefined || channel === undefined || v.height === undefined
        ? undefined
        : {
            kind,
            pin: v.pin.canonical,
            channel,
            height: v.height.canonical,
            across: face.across,
            along: face.along,
            thickness: face.thickness,
          }
    const layout: PinFinsLayout | undefined = sizes === undefined ? undefined : pinFins(sizes)
    const field = (
      key: (typeof PIN_KEYS)[number],
      label: string,
      messages: FieldMessage[] = [],
    ) => (
      <StepField
        name={key}
        tip={key}
        label={label}
        value={v[key]}
        units={units}
        depth={key === 'height'}
        messages={messages}
        onCommit={(q) => setV((x) => ({ ...x, [key]: q }))}
      />
    )
    // § DFM Pins: a channel narrower than Ø + 0.5 mm gets the suggestion as its fix
    const suggested = tool === undefined ? undefined : suggestedChannel(tool.diameter)
    const cut =
      tool === undefined || channel === undefined
        ? undefined
        : channelCut(channel, tool.diameter, ALLOWANCE)
    const suggest =
      suggested !== undefined &&
      channel !== undefined &&
      cut !== 'tooWide' &&
      channel < suggested - 1e-9
    const channelNotes: FieldMessage[] =
      cut === undefined
        ? []
        : [
            {
              ...note('cut', p.channelCut[cut] ?? ''),
              ...(suggest
                ? {
                    fix: {
                      label: p.useChannel(len(suggested)),
                      onApply: () => setV((x) => ({ ...x, channel: mmQ(suggested) })),
                    },
                  }
                : {}),
            },
          ]
    const height = v.height?.canonical
    const short =
      tool?.fluteLength !== undefined && height !== undefined && height > tool.fluteLength + 1e-9
    const toolNotes: FieldMessage[] =
      tool === undefined
        ? [note('none', p.channelToolNone, 'soft')]
        : [
            ...(tool.fluteLength !== undefined && height !== undefined
              ? [
                  note(
                    'flute',
                    p.pinFluteNote(len(height), len(tool.fluteLength), short),
                    short ? 'soft' : 'note',
                  ),
                ]
              : []),
            note('chips', p.pinChipsNote),
          ]
    const tall = layout !== undefined && layout.ratio > 8
    const readout =
      layout === undefined || sizes === undefined
        ? p.noPinFit
        : [
            ...p.pinsRows(
              layout.pins,
              len(sizes.pin),
              kind !== 'square',
              len(sizes.channel),
              len(sizes.height),
              layout.ratio,
              layout.base === undefined ? undefined : len(layout.base),
            ),
            p.pinsBorder(len(layout.border)),
          ]
    return {
      content: (
        <StepBody
          card={card}
          name={p.heatsinkNames[card.id] ?? ''}
          readout={readout}
          fields={
            <>
              {field(
                'pin',
                kind === 'square' ? p.pinSize : p.pinDiameter,
                tall ? [note('tall', p.tallPins(layout.ratio), 'soft')] : [],
              )}
              {field('channel', p.channel, channelNotes)}
              <ToolSelect
                fitting={fitting}
                tool={tool}
                none={p.channelToolNone}
                messages={toolNotes}
                onChange={(id) => setV((x) => ({ ...x, tool: id }))}
              />
              {field('height', p.pinHeight)}
            </>
          }
        />
      ),
      footer: stepFooter(onBack, layout === undefined || sizes === undefined, () => {
        if (layout === undefined || sizes === undefined) return
        apply(pinFinsArgs(sizes, layout), tool?.id)
      }),
      onBack,
    }
  }
  /** The step starts from the sample sizes (or the pattern's own) each time the dialog opens. */
  const reset = (values?: Readonly<Record<string, number>>) => setV(start(values))
  return { step, reset }
}

const RADIAL_KEYS = ['fin', 'slot', 'height', 'hub', 'outer'] as const
type RadialValues = Record<(typeof RADIAL_KEYS)[number], Quantity | undefined> & {
  /** The count chosen; undefined: the most that keep the fin at the hub. */
  readonly count: number | undefined
  /** Library item id; undefined: the largest flat end mill ≤ the slot. */
  readonly tool: string | undefined
}

/**
 * The Radial fins parameter step (H3): fin at the hub, slot with its tool, fin height, hub Ø and
 * part Ø (prefilled from a circle boundary or outline profile, else the face), the count (empty: the most
 * that keep the fin at the hub), the live read-out and warnings, Back / Apply. The lattice is
 * centred on the round part; the slots run one slot width past its rim.
 */
function useRadialFinsStep(
  face: HeatsinkFace | undefined,
  units: UnitSystem,
  tools: readonly FlatEndMill[],
  onBack: () => void,
) {
  const round = face?.round
  const start = (values?: Readonly<Record<string, number>>): RadialValues => {
    const sample = { ...RADIAL_SAMPLE, ...(round === undefined ? {} : { outer: round.diameter }) }
    return {
      ...startFrom(RADIAL_KEYS, sample, values),
      count: values?.['count'],
      tool: undefined,
    }
  }
  const [v, setV] = useState<RadialValues>(() => start())
  const len = (x: number) => lengthSource(x, units)

  const step = (card: HeatsinkCard, apply: ApplyFn): StepResult => {
    const slot = v.slot?.canonical
    const fitting = fittingTools(tools, slot)
    const tool = fitting.find((t) => t.id === v.tool) ?? fitting[0]
    const centre: readonly [number, number] | undefined =
      round?.centre ?? (face === undefined ? undefined : [face.across / 2, face.along / 2])
    const sizes =
      centre === undefined ||
      v.fin === undefined ||
      slot === undefined ||
      v.height === undefined ||
      v.hub === undefined ||
      v.outer === undefined
        ? undefined
        : {
            fin: v.fin.canonical,
            slot,
            height: v.height.canonical,
            hub: v.hub.canonical,
            outer: v.outer.canonical,
            centre,
            count: v.count,
            thickness: face?.thickness,
          }
    const layout: RadialFinsLayout | undefined = sizes === undefined ? undefined : radialFins(sizes)
    // the most that keep the fin, for the count's placeholder and note (with no count chosen)
    const most = sizes === undefined ? undefined : radialFins({ ...sizes, count: undefined })?.most
    const field = (
      key: (typeof RADIAL_KEYS)[number],
      label: string,
      messages: FieldMessage[] = [],
    ) => (
      <StepField
        name={key}
        tip={key === 'fin' ? 'hubFin' : key}
        label={label}
        value={v[key]}
        units={units}
        depth={key === 'height'}
        messages={messages}
        onCommit={(q) => setV((x) => ({ ...x, [key]: q }))}
      />
    )
    const slotNotes: FieldMessage[] =
      tool === undefined || slot === undefined
        ? []
        : [note('cut', p.slotCut[slotCut(slot, tool.diameter, ALLOWANCE)] ?? '')]
    const height = v.height?.canonical
    const short =
      tool?.fluteLength !== undefined && height !== undefined && height > tool.fluteLength + 1e-9
    const toolNotes: FieldMessage[] =
      tool === undefined
        ? [note('none', p.slotToolNone, 'soft')]
        : [
            ...(tool.fluteLength !== undefined && height !== undefined
              ? [
                  note(
                    'flute',
                    p.fluteNote(len(height), len(tool.fluteLength), short),
                    short ? 'soft' : 'note',
                  ),
                ]
              : []),
            note('chips', p.chipsNote),
          ]
    const tall = layout !== undefined && layout.ratio > 8
    // a count above the most thins the fin at the hub below the one asked for
    const over = v.count !== undefined && most !== undefined && v.count > most
    const countNotes: FieldMessage[] =
      most === undefined
        ? []
        : [
            {
              ...note('most', p.countNote(most), over ? 'soft' : 'note'),
              ...(over && most >= 2
                ? {
                    fix: {
                      label: p.useCount(most),
                      onApply: () => setV((x) => ({ ...x, count: undefined })),
                    },
                  }
                : {}),
            },
          ]
    const outerNotes: FieldMessage[] =
      centre === undefined
        ? []
        : [note('centre', p.centreNote(len(centre[0]), len(centre[1]), round?.name))]
    const readout =
      layout === undefined || sizes === undefined
        ? p.noRadialFit
        : p.radialRows(
            layout.count,
            len(sizes.slot),
            len(layout.hubFin),
            len(layout.rimFin),
            len(sizes.height),
            layout.ratio,
            layout.base === undefined ? undefined : len(layout.base),
          )
    return {
      content: (
        <StepBody
          card={card}
          name={p.heatsinkNames[card.id] ?? ''}
          readout={readout}
          fields={
            <>
              {field('fin', p.hubFin, tall ? [note('tall', p.tallHub(layout.ratio), 'soft')] : [])}
              {field('slot', p.slot, slotNotes)}
              <ToolSelect
                fitting={fitting}
                tool={tool}
                none={p.slotToolNone}
                messages={toolNotes}
                onChange={(id) => setV((x) => ({ ...x, tool: id }))}
              />
              {field('height', p.finHeight)}
              {field('hub', p.hub)}
              {field('outer', p.outer, outerNotes)}
              <div data-heatsink-field="count">
                <QuantityInput
                  label={p.radialCount}
                  kind="scalar"
                  defaultUnit="1"
                  optional
                  value={v.count === undefined ? undefined : scalarQ(v.count)}
                  {...(most === undefined || most < 2 ? {} : { placeholder: String(most) })}
                  stepKind="count"
                  stepKey="heatsink.count"
                  info={hs.tips.count}
                  onCommit={(q) => {
                    const n = q?.canonical
                    setV((x) => ({
                      ...x,
                      count: n !== undefined && Number.isInteger(n) && n >= 2 ? n : undefined,
                    }))
                  }}
                  messages={countNotes}
                />
              </div>
            </>
          }
        />
      ),
      footer: stepFooter(onBack, layout === undefined || sizes === undefined, () => {
        if (layout === undefined || sizes === undefined) return
        apply(radialFinsArgs(sizes, layout), tool?.id)
      }),
      onBack,
    }
  }
  /** The step starts from the sample sizes (or the pattern's own) each time the dialog opens. */
  const reset = (values?: Readonly<Record<string, number>>) => setV(start(values))
  return { step, reset }
}

const scalarQ = (n: number): Quantity | undefined => {
  const q = Quantity.parse(String(n), { kind: 'scalar', defaultUnit: '1' })
  return q.isOk() ? q.unwrap() : undefined
}

/**
 * The Radial fins card's preview (H3): the round part's top view at scale, its slots from the hub
 * out past the rim, the part outline over them. Drawn from the sample sizes (21 slots).
 */
function RadialPreview(): React.JSX.Element {
  const st = { ...RADIAL_SAMPLE, centre: [0, 0] as const }
  const l = radialFins(st)!
  const s = 1.25 // px per mm: Ø 60 is 75 px
  const cx = PREVIEW.w / 2
  const cy = PREVIEW.h / 2
  const r = (v: number) => Math.round(v * 10) / 10
  const ri = st.hub / 2
  const ro = st.outer / 2 + st.slot
  const w = (st.slot / 2) * s
  // each slot: a stadium from the hub to past the rim, turned to face out
  const slots = Array.from({ length: l.count }, (_, i) => {
    const a = Math.PI / 2 + (2 * Math.PI * i) / l.count
    const [c, sn] = [Math.cos(a), -Math.sin(a)]
    const p0 = [cx + c * (ri + st.slot / 2) * s, cy + sn * (ri + st.slot / 2) * s]
    const p1 = [cx + c * (ro - st.slot / 2) * s, cy + sn * (ro - st.slot / 2) * s]
    const [nx, ny] = [-sn * w, c * w]
    return (
      `M${r(p0[0]! + nx)} ${r(p0[1]! + ny)}L${r(p1[0]! + nx)} ${r(p1[1]! + ny)}` +
      `A${r(w)} ${r(w)} 0 0 0 ${r(p1[0]! - nx)} ${r(p1[1]! - ny)}` +
      `L${r(p0[0]! - nx)} ${r(p0[1]! - ny)}A${r(w)} ${r(w)} 0 0 0 ${r(p0[0]! + nx)} ${r(p0[1]! + ny)}Z`
    )
  }).join('')
  return (
    <svg
      className={styles['presetPreview']}
      viewBox={`0 0 ${PREVIEW.w} ${PREVIEW.h}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {/* H4: 21 outlined slots ran together at card size; the slots are solid cuts instead */}
      <path className={styles['miniCut']} d={slots} />
      <circle className={styles['miniEdge']} cx={cx} cy={cy} r={r((st.outer / 2) * s)} />
      <circle className={styles['presetRing']} cx={cx} cy={cy} r={r(ri * s)} />
    </svg>
  )
}

/**
 * The Straight fins card's preview: the top view (slots running out of the face's two sides)
 * over a section strip at scale, so the fin height against its thickness reads (pattern-presets.md
 * § UI). Drawn from the sample sizes.
 */
function FinsPreview(): React.JSX.Element {
  const l = straightFins(SAMPLE)!
  const s = 2.2 // px per mm: 40 mm across is 88 px
  const x0 = (PREVIEW.w - SAMPLE.across * s) / 2
  const slots = Array.from({ length: l.slots }, (_, i) => x0 + (l.wall + i * l.pitch) * s)
  const top = 6
  const topH = 34
  const base = PREVIEW.h - 6
  const r = (v: number) => Math.round(v * 10) / 10
  const plan = slots.map(
    (x) => `M${r(x)} ${top}h${r(SAMPLE.slot * s)}v${topH}h${-r(SAMPLE.slot * s)}Z`,
  )
  // the section: the block, cut down by each slot to the fin height
  const y1 = base - 14 * s
  let section = `M${r(x0)} ${r(base)}V${r(y1)}`
  for (const x of slots) {
    const d = r(y1 + SAMPLE.height * s)
    section += `H${r(x)}V${d}H${r(x + SAMPLE.slot * s)}V${r(y1)}`
  }
  section += `H${r(x0 + SAMPLE.across * s)}V${r(base)}Z`
  return (
    <svg
      className={styles['presetPreview']}
      viewBox={`0 0 ${PREVIEW.w} ${PREVIEW.h}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <rect
        className={styles['miniEdge']}
        x={r(x0)}
        y={top}
        width={r(SAMPLE.across * s)}
        height={topH}
        rx={1}
      />
      <path className={styles['miniFill']} d={plan.join('')} />
      <path className={styles['miniEdge']} d={plan.join('')} />
      <path className={styles['miniFill']} d={section} />
      <path className={styles['miniEdge']} d={section} />
    </svg>
  )
}

/**
 * A pin card's preview (H2): a window onto the top view at scale (the cut channels shaded, the
 * pins standing), over a section through the middle row, so the pin height against its size reads.
 * Drawn from the sample sizes.
 */
function PinsPreview({ kind }: { kind: PinKind }): React.JSX.Element {
  const step = { kind, ...PIN_SAMPLE }
  const l = pinFins(step)!
  const centres = pinCentres(step, l)
  const s = 2.2 // px per mm: 40 mm across is 88 px
  const x0 = (PREVIEW.w - PIN_SAMPLE.across * s) / 2
  const top = 6
  const topH = 34
  const base = PREVIEW.h - 6
  const r = (v: number) => Math.round(v * 10) / 10
  const half = PIN_SAMPLE.pin / 2
  // the window: the face's middle band, topH px high
  const v0 = PIN_SAMPLE.along / 2 - topH / s / 2
  const v1 = PIN_SAMPLE.along / 2 + topH / s / 2
  const shown = centres.filter(([, v]) => v - half >= v0 - 1e-9 && v + half <= v1 + 1e-9)
  const px = (u: number) => x0 + u * s
  const py = (v: number) => top + (v - v0) * s
  const pin = ([u, v]: readonly [number, number]) =>
    kind === 'square'
      ? `M${r(px(u - half))} ${r(py(v - half))}h${r(2 * half * s)}v${r(2 * half * s)}h${-r(2 * half * s)}Z`
      : `M${r(px(u - half))} ${r(py(v))}a${r(half * s)} ${r(half * s)} 0 1 0 ${r(2 * half * s)} 0a${r(half * s)} ${r(half * s)} 0 1 0 ${-r(2 * half * s)} 0Z`
  const pins = shown.map(pin).join('')
  const band = `M${r(x0)} ${top}h${r(PIN_SAMPLE.across * s)}v${topH}h${-r(PIN_SAMPLE.across * s)}Z`
  // the section through the row nearest the middle: pins stand on the floor at the pin height
  const mid = PIN_SAMPLE.along / 2
  const rowV = centres.reduce((b, c) => (Math.abs(c[1] - mid) < Math.abs(b - mid) ? c[1] : b), 1e9)
  const row = centres.filter((c) => Math.abs(c[1] - rowV) < 1e-6).sort((a, b) => a[0] - b[0])
  const y1 = base - 14 * s
  const floor = r(y1 + PIN_SAMPLE.height * s)
  let section = `M${r(x0)} ${r(base)}V${floor}`
  for (const [u] of row) section += `H${r(px(u - half))}V${r(y1)}H${r(px(u + half))}V${floor}`
  section += `H${r(x0 + PIN_SAMPLE.across * s)}V${r(base)}Z`
  return (
    <svg
      className={styles['presetPreview']}
      viewBox={`0 0 ${PREVIEW.w} ${PREVIEW.h}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {/* the cut floor shaded, the pins left as stock (even-odd) */}
      <path className={styles['miniFill']} d={band + pins} fillRule="evenodd" />
      <path className={styles['miniEdge']} d={band} />
      <path className={styles['miniEdge']} d={pins} />
      <path className={styles['miniFill']} d={section} />
      <path className={styles['miniEdge']} d={section} />
    </svg>
  )
}
/**
 * A preset's preview: a window onto its lattice, drawn as the mini outlines at PREVIEW size; a
 * polar one over its faint ring guides (P10).
 */
function PresetPreview({
  cells,
  rings,
}: {
  cells: readonly (readonly (readonly [number, number])[])[]
  rings: readonly RingGuide[]
}): React.JSX.Element {
  const r = (v: number) => Math.round(v * 10) / 10
  const d = cells.map((c) => `M${c.map(([x, y]) => `${r(x)} ${r(y)}`).join('L')}Z`).join('')
  const mask = useId()
  return (
    <svg
      className={styles['presetPreview']}
      viewBox={`0 0 ${PREVIEW.w} ${PREVIEW.h}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      {rings.length > 0 ? (
        <>
          {/* the guides only between the cells, never across a hole */}
          <mask id={mask}>
            <rect width={PREVIEW.w} height={PREVIEW.h} fill="white" />
            <path d={d} fill="black" />
          </mask>
          <g mask={`url(#${mask})`}>
            {rings.map((g) => (
              <circle
                key={g.r}
                className={styles['presetRing']}
                cx={r(g.cx)}
                cy={r(g.cy)}
                r={r(g.r)}
                data-ring=""
              />
            ))}
          </g>
        </>
      ) : null}
      <path className={styles['miniFill']} d={d} />
      <path className={styles['miniEdge']} d={d} />
    </svg>
  )
}
