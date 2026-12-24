// A tool's cutting presets (library.md#tool `presets`), one stacked block per preset so every value
// fits the editor without sideways scrolling: name, material class and the chip load derived from
// feed / (speed × flutes), read-only, above spindle speed, feed rate, plunge rate and the optional
// stepdown and stepover (compact labels, full names in the accessible name; DF229 HL3: each cell's
// label has a help tip (i), not a Tab stop, that is the cell's description). Cells parse as the
// fields do (a bare number in the window's unit, L5); an invalid entry stays in the cell, marked,
// and is not committed. A "Recommended" checkbox per preset makes it follow the calculator; typing
// another followed value unticks it (patchPreset); its explanation is the checkbox's (i), and a
// preset that cannot follow shows a reason chip (RL10, labels not sentences).
// Doc: docs/conventions/ui-library-window.md#layout, #recommended-presets
import { useId, useState } from 'react'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../core/library/item'
import type { CuttingPresetDTO } from '../../../core/library/tool.dto'
import type { UnitSystem } from '../../../core/project/document'
import { Quantity } from '../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind, UnitId } from '../../../core/quantity/units'
import { libraryMessages } from '../messages/library'
import {
  Icon,
  Button,
  Checkbox,
  FieldInput,
  IconButton,
  Info,
  InfoTip,
  LabelInfo,
  Select,
  StatusChip,
  type FieldMessage,
} from '../ui'
import {
  displayQuantity,
  followState,
  libraryUnit,
  patchPreset,
  percentText,
  qdto,
  quantityOf,
  type ToolDraft,
  writesUnit,
} from './form'
import type { HelpTip } from '../ui/info/help-tip'
import { defaultPrecision, percentSource } from '../ui/QuantityInput/reading'
import styles from './LibraryWindow.module.css'

const m = libraryMessages.tool.presets
const tips = m.tips
const ANY = 'any'

/** A cell's compact label with its help tip (i) (DF229 HL3); `id` holds the tip's text. */
export function CellLabel({ text, tip, id }: { text: string; tip: HelpTip; id: string }) {
  return (
    <span className={styles['pcellLabel']} aria-hidden="true">
      <span className={styles['pcellText']}>{text}</span>
      <InfoTip id={id} align="start" testId="field-info">
        {tip}
      </InfoTip>
    </span>
  )
}

type QuantityColumn = 'spindleSpeed' | 'feedRate' | 'plungeRate' | 'stepdown' | 'stepover'
const COLUMNS: readonly { key: QuantityColumn; kind: QuantityKind; optional: boolean }[] = [
  { key: 'spindleSpeed', kind: 'spindleSpeed', optional: false },
  { key: 'feedRate', kind: 'feedRate', optional: false },
  { key: 'plungeRate', kind: 'feedRate', optional: false },
  { key: 'stepdown', kind: 'length', optional: true },
  { key: 'stepover', kind: 'length', optional: true },
]

/** Feed per tooth in the window's length unit, or undefined when it cannot be derived. */
export function chipLoad(
  preset: Pick<CuttingPresetDTO, 'spindleSpeed' | 'feedRate'>,
  fluteCount: QuantityDTO | undefined,
  units: UnitSystem,
): string | undefined {
  const feed = quantityOf(preset.feedRate)
  const speed = quantityOf(preset.spindleSpeed)
  const flutes = fluteCount === undefined ? undefined : quantityOf(fluteCount)
  if (feed === undefined || speed === undefined || flutes === undefined) return undefined
  const perTooth = feed.canonical / (speed.canonical * flutes.canonical) // mm per tooth
  if (!Number.isFinite(perTooth) || perTooth <= 0) return undefined
  return units === 'mm' ? `${perTooth.toFixed(3)} mm` : `${(perTooth / 25.4).toFixed(4)}"`
}

/** One quantity cell: parses on commit (blur, Enter); an invalid entry stays, marked. */
export function QuantityCell({
  label,
  kind,
  unit: ownUnit,
  value,
  units,
  optional,
  invalid,
  describedBy,
  onCommit,
  percentOf,
}: {
  label: string
  kind: QuantityKind
  /** The bare-number unit, when not the library's (a laser preset's power in %). */
  unit?: UnitId | undefined
  value: QuantityDTO | undefined
  units: UnitSystem
  optional: boolean
  invalid: boolean
  /** The cell's help tip text (DF229 HL3). */
  describedBy: string
  onCommit: (v: QuantityDTO | undefined) => void
  /** DF258: the tool's diameter (mm): "40%" is that share of it. */
  percentOf?: number | undefined
}): React.JSX.Element {
  const unit = ownUnit ?? libraryUnit(kind, units)
  const shown = (unit === '%' ? percentText(value) : displayQuantity(value, units)?.source) ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  const text = draft ?? shown
  const commit = () => {
    if (draft === null) return
    const typed = draft.trim()
    if (typed === '' && optional) {
      setDraft(null)
      setBad(false)
      onCommit(undefined)
      return
    }
    const source = percentSource(typed, percentOf, unit, defaultPrecision(unit)) ?? typed
    const parsed = Quantity.parse(source, { kind, defaultUnit: unit })
    if (parsed.isErr()) {
      setBad(true)
      return
    }
    setDraft(null)
    setBad(false)
    onCommit(parsed.unwrap().toDTO())
  }
  return (
    <FieldInput
      aria-label={label}
      aria-describedby={describedBy}
      aria-invalid={bad || invalid}
      value={text}
      // "0.05 mm" in an inch window names its unit: a suffix "in" beside it would contradict it
      {...(unit === '1' || (text !== '' && writesUnit(text, kind, unit)) ? {} : { unit })}
      selectOnClick
      className={styles['qcell']}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape' && draft !== null) {
          e.preventDefault()
          e.stopPropagation()
          setDraft(null)
          setBad(false)
        }
      }}
    />
  )
}

/**
 * The "Recommended" checkbox of one preset with its (i), or a reason chip saying why it cannot
 * follow (the sentence in the chip's (i) and the checkbox's description).
 */
function RecommendedCell({
  preset,
  tool,
  invalid,
  onChange,
}: {
  preset: CuttingPresetDTO
  tool: ToolDraft
  invalid: boolean
  onChange: (on: boolean) => void
}): React.JSX.Element {
  const noteId = useId()
  const state = followState(tool, preset.materialClass)
  const on = preset.recommended === true
  return (
    <div
      className={styles['presetFollow']}
      data-invalid={invalid ? '' : undefined}
      data-help-article={tips.recommended.more.article}
    >
      <Checkbox
        label={m.recommended}
        checked={on}
        disabled={!on && !state.ok}
        aria-describedby={noteId}
        onCheckedChange={(c) => onChange(c === true)}
      />
      {state.ok ? null : <StatusChip tone="neutral">{state.short}</StatusChip>}
      <Info
        id={noteId}
        label={libraryMessages.machine.about(state.ok ? m.recommendedAbout : state.short)}
        align="start"
      >
        {state.ok ? tips.recommended : state.reason}
      </Info>
    </div>
  )
}

export function PresetTable({
  presets,
  tool,
  units,
  messages,
  onChange,
}: {
  presets: readonly CuttingPresetDTO[]
  tool: ToolDraft
  units: UnitSystem
  messages: (field: string) => FieldMessage[]
  onChange: (presets: CuttingPresetDTO[]) => void
}): React.JSX.Element {
  const set = (i: number, patch: Partial<CuttingPresetDTO>) =>
    onChange(presets.map((p, n) => (n === i ? patchPreset(p, patch) : p)))
  const add = () => {
    const mm = units === 'mm'
    let n = presets.length + 1
    while (presets.some((p) => p.name === m.defaultName(n))) n += 1
    onChange([
      ...presets,
      {
        name: m.defaultName(n),
        spindleSpeed: qdto('spindleSpeed', '18000', units),
        feedRate: qdto('feedRate', mm ? '1000' : '40', units),
        plungeRate: qdto('feedRate', mm ? '300' : '12', units),
      },
    ])
  }
  const errors = messages('presets')
  const tipBase = useId()
  // DF258: a stepover entered as "40%" is that share of the tool's diameter
  const d = Quantity.fromDTO(tool.diameter)
  const diameter = d.isOk() ? d.unwrap().canonical : undefined
  const tipId = (i: number, key: string) => `${tipBase}-${i}-${key}`
  return (
    <div className={styles['presets']}>
      {presets.length === 0 ? (
        <LabelInfo info={m.emptyHint} label={libraryMessages.machine.about(m.empty)}>
          {m.empty}
        </LabelInfo>
      ) : (
        <ul className={styles['presetList']} aria-label={m.caption}>
          {presets.map((p, i) => {
            const rowIssues = (key: string) => messages(`presets.${i}.${key}`).length > 0
            const load = chipLoad(p, tool.fluteCount, units)
            return (
              <li key={i} className={styles['preset']} aria-label={p.name} data-preset={p.name}>
                <div className={styles['pcell']} data-wide="">
                  <span className={styles['pcellLabel']} aria-hidden="true">
                    {m.columns.name}
                  </span>
                  <FieldInput
                    aria-label={m.field(p.name, m.columns.name)}
                    aria-invalid={rowIssues('name')}
                    value={p.name}
                    maxLength={60}
                    className={styles['cellName']}
                    onChange={(e) => set(i, { name: e.target.value })}
                  />
                </div>
                <div
                  className={styles['pcell']}
                  data-wide=""
                  data-help-article={tips.materialClass.more.article}
                >
                  <CellLabel
                    text={m.columns.materialClass}
                    tip={tips.materialClass}
                    id={tipId(i, 'materialClass')}
                  />
                  <Select<string>
                    aria-label={m.field(p.name, m.columns.materialClass)}
                    aria-describedby={tipId(i, 'materialClass')}
                    options={[
                      { value: ANY, label: m.anyMaterial },
                      ...MATERIAL_CLASSES.map((c) => ({
                        value: c,
                        label: libraryMessages.classes[c],
                      })),
                    ]}
                    value={p.materialClass ?? ANY}
                    className={styles['cellSelect']}
                    onValueChange={(v) =>
                      set(i, { materialClass: v === ANY ? undefined : (v as MaterialClass) })
                    }
                  />
                </div>
                <div className={styles['pcell']} data-help-article={tips.chipLoad.more.article}>
                  <CellLabel
                    text={m.columns.chipLoad}
                    tip={tips.chipLoad}
                    id={tipId(i, 'chipLoad')}
                  />
                  <output
                    aria-label={m.field(p.name, m.columns.chipLoad)}
                    aria-describedby={tipId(i, 'chipLoad')}
                    className={styles['derived']}
                  >
                    {load ?? m.chipLoadNone}
                  </output>
                </div>
                <div className={styles['presetRemove']}>
                  <IconButton
                    label={m.remove(p.name)}
                    icon={<Icon name="delete" />}
                    onClick={() => onChange(presets.filter((_, n) => n !== i))}
                  />
                </div>
                {COLUMNS.map((c) => (
                  <div
                    key={c.key}
                    className={styles['pcell']}
                    data-help-article={tips[c.key].more.article}
                    // DF653: "Cap preset in library" focuses a preset's field (ItemEditor)
                    data-preset-field={c.key}
                  >
                    <CellLabel text={m.short[c.key]} tip={tips[c.key]} id={tipId(i, c.key)} />
                    <QuantityCell
                      label={m.field(p.name, m.columns[c.key])}
                      kind={c.kind}
                      value={p[c.key]}
                      units={units}
                      optional={c.optional}
                      invalid={rowIssues(c.key)}
                      describedBy={tipId(i, c.key)}
                      percentOf={c.key === 'stepover' ? diameter : undefined}
                      onCommit={(v) => set(i, { [c.key]: v } as Partial<CuttingPresetDTO>)}
                    />
                  </div>
                ))}
                <RecommendedCell
                  preset={p}
                  tool={tool}
                  invalid={rowIssues('recommended')}
                  onChange={(on) => set(i, { recommended: on ? true : undefined })}
                />
              </li>
            )
          })}
        </ul>
      )}
      {errors.length > 0 ? (
        <ul className={styles['presetErrors']}>
          {errors.map((e) => (
            <li key={e.id}>{e.text}</li>
          ))}
        </ul>
      ) : null}
      <div>
        <Button size="sm" icon={<Icon name="add" />} onClick={add}>
          {m.add}
        </Button>
      </div>
    </div>
  )
}
