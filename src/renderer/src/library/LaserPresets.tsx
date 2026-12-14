// A laser head's presets, one stacked block each, in the tool presets' cells (PresetTable.tsx):
// name, material and finish above power, speed, passes and the fill's interval, angle and Z step.
// The power is a share, shown and typed in percent. Doc: docs/architecture/library.md#laser-head
import { useId } from 'react'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../core/library/item'
import { LASER_TEXT_MAX, type LaserPresetDTO } from '../../../core/library/laser.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import type { QuantityKind, UnitId } from '../../../core/quantity/units'
import { laserMessages } from '../messages/laser'
import { libraryMessages } from '../messages/library'
import {
  Button,
  Checkbox,
  FieldInput,
  Icon,
  IconButton,
  Info,
  LabelInfo,
  Select,
  type FieldMessage,
} from '../ui'
import { percentDto, qdto, quantityOf } from './form'
import { CellLabel, QuantityCell } from './PresetTable'
import styles from './LibraryWindow.module.css'

const m = laserMessages.presets
const tips = m.tips
const ANY = 'any'

type Cell = 'power' | 'speed' | 'passes' | 'lineInterval' | 'angle' | 'zStepPerPass'
const CELLS: readonly { key: Cell; kind: QuantityKind; optional?: true; unit?: UnitId }[] = [
  { key: 'power', kind: 'scalar', unit: '%' },
  { key: 'speed', kind: 'feedRate' },
  { key: 'passes', kind: 'scalar' },
  { key: 'lineInterval', kind: 'length', optional: true },
  { key: 'angle', kind: 'angle', optional: true },
  { key: 'zStepPerPass', kind: 'length', optional: true },
]

export function LaserPresets({
  presets,
  air,
  units,
  messages,
  onChange,
}: {
  presets: readonly LaserPresetDTO[]
  /** The laser has an air assist output. */
  air: boolean
  units: UnitSystem
  messages: (field: string) => FieldMessage[]
  onChange: (presets: LaserPresetDTO[]) => void
}): React.JSX.Element {
  const tipBase = useId()
  const set = (i: number, patch: Partial<LaserPresetDTO>) =>
    onChange(presets.map((p, n) => (n === i ? { ...p, ...patch } : p)))
  const add = () => {
    let n = presets.length + 1
    while (presets.some((p) => p.name === m.defaultName(n))) n += 1
    onChange([
      ...presets,
      {
        name: m.defaultName(n),
        // low power, one pass: a start for a test on scrap, not a recipe
        power: percentDto('20'),
        speed: qdto('feedRate', units === 'mm' ? '1000' : '40', units),
        passes: 1,
      },
    ])
  }
  const valueOf = (p: LaserPresetDTO, key: Cell): QuantityDTO | undefined =>
    key === 'passes' ? qdto('scalar', String(p.passes), units) : p[key]
  const commit = (i: number, key: Cell, v: QuantityDTO | undefined) => {
    if (key === 'passes') {
      const n = v === undefined ? undefined : quantityOf(v)?.canonical
      if (n !== undefined) set(i, { passes: n })
    } else set(i, { [key]: v } as Partial<LaserPresetDTO>)
  }
  const errors = messages('laser.presets')
  return (
    <div className={styles['presets']}>
      {presets.length === 0 ? (
        <LabelInfo info={m.emptyHint} label={laserMessages.about(m.empty)}>
          {m.empty}
        </LabelInfo>
      ) : (
        <ul className={styles['presetList']} aria-label={m.caption}>
          {presets.map((p, i) => {
            const bad = (key: string) => messages(`laser.presets.${i}.${key}`).length > 0
            const tipId = (key: string) => `${tipBase}-${i}-${key}`
            return (
              <li key={i} className={styles['preset']} data-laser="" aria-label={p.name}>
                <div className={styles['pcell']} data-wide="">
                  <span className={styles['pcellLabel']} aria-hidden="true">
                    {m.short.name}
                  </span>
                  <FieldInput
                    aria-label={m.field(p.name, m.columns.name)}
                    aria-invalid={bad('name')}
                    value={p.name}
                    maxLength={LASER_TEXT_MAX}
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
                    text={m.short.materialClass}
                    tip={tips.materialClass}
                    id={tipId('materialClass')}
                  />
                  <Select<string>
                    aria-label={m.field(p.name, m.columns.materialClass)}
                    aria-describedby={tipId('materialClass')}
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
                <div
                  className={styles['pcell']}
                  data-wide=""
                  data-help-article={tips.finish.more.article}
                >
                  <CellLabel text={m.short.finish} tip={tips.finish} id={tipId('finish')} />
                  <FieldInput
                    aria-label={m.field(p.name, m.columns.finish)}
                    aria-describedby={tipId('finish')}
                    aria-invalid={bad('finish')}
                    value={p.finish ?? ''}
                    maxLength={LASER_TEXT_MAX}
                    className={styles['cellName']}
                    onChange={(e) =>
                      set(i, { finish: e.target.value === '' ? undefined : e.target.value })
                    }
                  />
                </div>
                <div className={styles['presetRemove']}>
                  <IconButton
                    label={m.remove(p.name)}
                    icon={<Icon name="delete" />}
                    onClick={() => onChange(presets.filter((_, n) => n !== i))}
                  />
                </div>
                {CELLS.map((c) => (
                  <div
                    key={c.key}
                    className={styles['pcell']}
                    data-wide=""
                    data-help-article={tips[c.key].more.article}
                  >
                    <CellLabel text={m.short[c.key]} tip={tips[c.key]} id={tipId(c.key)} />
                    <QuantityCell
                      label={m.field(p.name, m.columns[c.key])}
                      kind={c.kind}
                      unit={c.unit}
                      value={valueOf(p, c.key)}
                      units={units}
                      optional={c.optional === true}
                      invalid={bad(c.key)}
                      describedBy={tipId(c.key)}
                      onCommit={(v) => commit(i, c.key, v)}
                    />
                  </div>
                ))}
                {air || p.airAssist === true ? (
                  <div
                    className={styles['presetFollow']}
                    data-invalid={bad('airAssist') ? '' : undefined}
                    data-help-article={tips.airAssist.more.article}
                  >
                    <Checkbox
                      label={m.columns.airAssist}
                      checked={p.airAssist === true}
                      aria-describedby={tipId('airAssist')}
                      onCheckedChange={(on) =>
                        set(i, { airAssist: on === true ? true : undefined })
                      }
                    />
                    <Info
                      id={tipId('airAssist')}
                      label={laserMessages.about(m.columns.airAssist)}
                      align="start"
                    >
                      {tips.airAssist}
                    </Info>
                  </div>
                ) : null}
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
