// The machine editor's "Bed holes" accordion (Machine tab, Library window; hardening DF198 BH1):
// the grids (first hole, pitch, columns and rows; up to 4), the extra holes (Paste… takes `x, y`
// lines or a CSV file), the left-out holes (labels, or a click in the preview), the hole Ø and
// thread, Flush inserts (BH8), the bolt's head, and the 2D preview of the travel with the holes.
// Closed while the machine has no pattern. Hardening DF198 BH7: also in Run's Machine settings (`measure`), where
// Grid 1 gains Measure: "Use current position" as its first hole and "Check a far hole" (the pitch
// that fits, the skew; BedMeasure.tsx).
// Doc: docs/modes/bed-hole-pattern.md#1-define-the-pattern-library-and-run
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Quantity } from '../../../core/quantity/quantity'
import { BED_LIMITS, bedGridLabels, bedHolesMm } from '../../../core/library/bed'
import type { BedDTO } from '../../../core/library/bed.dto'
import type { UnitSystem } from '../../../core/project/document'
import type { QuantityDTO } from '../../../core/quantity/quantity.dto'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { libraryMessages } from '../messages/library'
import {
  Button,
  Dialog,
  Field,
  FieldIcon,
  FieldInput,
  Icon,
  IconButton,
  Info,
  InfoTip,
  InspectorGroup,
  QuantityInput,
  Switch,
  Tooltip,
  type FieldIconName,
  type FieldMessage,
} from '../ui'
import {
  draftPatternMm,
  holeListText,
  newBed,
  nextGrid,
  parseHoleList,
  parseLabels,
  toggledLabel,
  withOmitFollowing,
} from './bed-form'
import { BedMeasure } from './BedMeasure'
import { BedPreview, type PreviewHole } from './BedPreview'
import type { BedPosition } from './PositionGate'
import type { HelpTip } from '../ui/info/help-tip'
import { QuantityField } from './fields'
import { quantityOf, type QDto } from './form'
import styles from './BedHoles.module.css'
import formStyles from './LibraryForm.module.css'

const B = libraryMessages.machine.bed
/** DF229 HL3: the group's and every field's help tip. */
const tips = B.tips
type Grid = BedDTO['grids'][number]
const GRID_FIELDS = ['at.0', 'at.1', 'pitch.0', 'pitch.1', 'count.0', 'count.1'] as const

/** Every form field key of the bed (issue mapping, MACHINE_FIELDS). */
export const BED_FIELDS: readonly string[] = [
  'bed',
  'bed.grids',
  ...Array.from({ length: BED_LIMITS.grids }, (_, i) =>
    GRID_FIELDS.map((f) => `bed.grids.${i}.${f}`),
  ).flat(),
  'bed.extra',
  'bed.omit',
  'bed.holeDiameter',
  'bed.thread',
  'bed.inserts',
  'bed.bolt.headDiameter',
  'bed.bolt.headHeight',
]

const whole = (q: Quantity): AppResult<Quantity> =>
  Number.isInteger(q.canonical) && q.canonical >= 1 && q.canonical <= BED_LIMITS.count
    ? Ok(q)
    : fail('model.invariant', 'not a whole number from 1 to 100', {
        issues: [{ path: ['exact'], rule: 'count', message: B.countError }],
      })

const countQuantity = (n: number): Quantity | undefined => {
  const q = Quantity.parse(String(n), { kind: 'scalar', defaultUnit: '1' })
  return q.isOk() ? q.unwrap() : undefined
}

export function BedHolesGroup({
  value,
  travel,
  workArea,
  units,
  messages,
  onChange,
  measure,
}: {
  value: BedDTO | undefined
  travel: { x: QuantityDTO; y: QuantityDTO }
  /** The usable stretch per axis from the travel's left/front ends, when marked (mm). */
  workArea?: { x: readonly [number, number]; y: readonly [number, number] } | undefined
  units: UnitSystem
  messages: (field: string) => FieldMessage[]
  onChange: (bed: BedDTO | undefined) => void
  /** DF198 BH7, Run only: the spindle's position for Grid 1's Measure, or why not. */
  measure?: BedPosition | undefined
}): React.JSX.Element {
  const run = measure !== undefined
  const problems = BED_FIELDS.flatMap(messages)
  const problem = problems.some((x) => x.severity === 'error' || x.severity === 'hard')
  const pattern = useMemo(() => (value === undefined ? undefined : draftPatternMm(value)), [value])
  const holes = useMemo<PreviewHole[]>(() => {
    if (pattern === undefined) return []
    const omit = new Set(pattern.omit ?? [])
    const grid = bedGridLabels(pattern)
    return bedHolesMm({ ...pattern, omit: [] }).map((h) => ({
      ...h,
      grid: grid.has(h.label),
      omitted: grid.has(h.label) && omit.has(h.label),
    }))
  }, [pattern])
  const shown = holes.filter((h) => !h.omitted).length
  return (
    <InspectorGroup
      title={B.title}
      collapsible
      rememberKey={run ? 'run.machine.bed' : 'library.machine.bed'}
      defaultOpen={value !== undefined}
      forceOpen={problem}
      summary={value === undefined ? B.summaryNone : B.summary(shown)}
      severity={problem ? 'error' : undefined}
      info={tips.group}
      {...(run ? { infoLabel: libraryMessages.machine.about(B.title) } : {})}
      className={styles['group']}
      data-bed-group=""
    >
      {value === undefined ? (
        <>
          {/* DF228: a label on screen, the sentence behind its (i) */}
          <p className={formStyles['gate']}>
            <span className={formStyles['groupNote']}>{B.noneShort}</span>
            <Info label={libraryMessages.machine.about(B.noneShort)} align="start">
              {B.none}
            </Info>
          </p>
          <div className={formStyles['actions']}>
            <Button size="sm" onClick={() => onChange(newBed(travel, units))}>
              {B.add}
            </Button>
          </div>
        </>
      ) : (
        <BedFields
          value={value}
          travel={travel}
          workArea={workArea}
          units={units}
          messages={messages}
          onChange={(next) => onChange(next === undefined ? next : withOmitFollowing(value, next))}
          holes={holes}
          measure={measure}
        />
      )}
    </InspectorGroup>
  )
}

function BedFields({
  value,
  travel,
  workArea,
  units,
  messages,
  onChange,
  holes,
  measure,
}: {
  value: BedDTO
  travel: { x: QuantityDTO; y: QuantityDTO }
  workArea?: { x: readonly [number, number]; y: readonly [number, number] } | undefined
  units: UnitSystem
  messages: (field: string) => FieldMessage[]
  onChange: (bed: BedDTO | undefined) => void
  holes: readonly PreviewHole[]
  measure?: BedPosition | undefined
}): React.JSX.Element {
  const set = (patch: Partial<BedDTO>) => onChange({ ...value, ...patch })
  const setGrid = (i: number, g: Grid) =>
    set({ grids: value.grids.map((x, n) => (n === i ? g : x)) })
  const omit = value.omit ?? []
  const setOmit = (labels: string[]) => {
    const { omit: _omit, ...rest } = value
    onChange(labels.length === 0 ? rest : { ...rest, omit: labels })
  }
  // the group-level problems (too many holes, none): those no grid field shows
  const childIds = new Set(
    value.grids.flatMap((_, i) =>
      GRID_FIELDS.flatMap((f) => messages(`bed.grids.${i}.${f}`).map((x) => x.id)),
    ),
  )
  const gridProblems = messages('bed.grids').filter((x) => !childIds.has(x.id))
  const tx = quantityOf(travel.x)?.canonical ?? 0
  const ty = quantityOf(travel.y)?.canonical ?? 0
  const len = (
    field: string,
    label: string,
    v: QuantityDTO,
    icon: FieldIconName,
    onValue: (q: QDto<'length'>) => void,
    info: HelpTip,
  ) => (
    <QuantityField
      key={field}
      field={field}
      stepKind="xy"
      label={label}
      kind="length"
      value={v}
      units={units}
      icon={icon}
      messages={messages}
      info={info}
      onChange={(q) => {
        if (q !== undefined) onValue(q)
      }}
    />
  )
  const count = (i: number, axis: 0 | 1, g: Grid) => (
    <QuantityInput
      key={`count.${axis}`}
      label={axis === 0 ? B.columns : B.rows}
      info={axis === 0 ? tips.columns : tips.rows}
      kind="scalar"
      defaultUnit="1"
      value={countQuantity(g.count[axis])}
      validate={whole}
      stepKind="count"
      stepMax={BED_LIMITS.count}
      stepKey={`library.bed.count.${axis}`}
      illustration={<FieldIcon name={axis === 0 ? 'cloneColumns' : 'cloneRows'} />}
      messages={messages(`bed.grids.${i}.count.${axis}`)}
      onCommit={(q) =>
        setGrid(i, {
          ...g,
          count: axis === 0 ? [q.canonical, g.count[1]] : [g.count[0], q.canonical],
        })
      }
    />
  )
  const xy = (p: Grid['at'], axis: 0 | 1, q: QuantityDTO): Grid['at'] =>
    (axis === 0 ? [q, p[1]] : [p[0], q]) as Grid['at']
  return (
    <>
      {value.grids.map((g, i) => (
        <div key={i} role="group" aria-label={B.grid(i + 1)} className={styles['grid']}>
          <div className={styles['gridHead']}>
            <span aria-hidden="true">{B.grid(i + 1)}</span>
            <IconButton
              label={B.removeGrid(i + 1)}
              icon={<Icon name="delete" />}
              onClick={() => set({ grids: value.grids.filter((_, n) => n !== i) })}
            />
          </div>
          <div className={styles['pair']}>
            {len(
              `bed.grids.${i}.at.0`,
              B.firstX,
              g.at[0],
              'positionX',
              (q) => setGrid(i, { ...g, at: xy(g.at, 0, q) }),
              tips.firstX,
            )}
            {len(
              `bed.grids.${i}.at.1`,
              B.firstY,
              g.at[1],
              'positionY',
              (q) => setGrid(i, { ...g, at: xy(g.at, 1, q) }),
              tips.firstY,
            )}
          </div>
          <div className={styles['pair']}>
            {len(
              `bed.grids.${i}.pitch.0`,
              B.pitchX,
              g.pitch[0],
              'cloneStepU',
              (q) => setGrid(i, { ...g, pitch: xy(g.pitch, 0, q) }),
              tips.pitchX,
            )}
            {len(
              `bed.grids.${i}.pitch.1`,
              B.pitchY,
              g.pitch[1],
              'cloneStepV',
              (q) => setGrid(i, { ...g, pitch: xy(g.pitch, 1, q) }),
              tips.pitchY,
            )}
          </div>
          <div className={styles['pair']}>
            {count(i, 0, g)}
            {count(i, 1, g)}
          </div>
          {i === 0 && measure !== undefined ? (
            <BedMeasure
              grid={g}
              holes={holes}
              units={units}
              position={measure}
              onChange={(next) => setGrid(0, next)}
            />
          ) : null}
        </div>
      ))}
      {gridProblems.map((e) => (
        <p key={e.id} role="alert" className={formStyles['groupError']}>
          {e.text}
        </p>
      ))}
      <div className={formStyles['actions']}>
        {/* DF229 HL7: at the limit it stays focusable (aria-disabled), so its tooltip says why */}
        {value.grids.length >= BED_LIMITS.grids ? (
          <Tooltip content={B.addGrid} line={libraryMessages.controlTips.maxGrids}>
            <Button size="sm" aria-disabled>
              {B.addGrid}
            </Button>
          </Tooltip>
        ) : (
          <Button
            size="sm"
            onClick={() => set({ grids: [...value.grids, nextGrid(value, travel, units)] })}
          >
            {B.addGrid}
          </Button>
        )}
      </div>
      <ExtraHoles value={value} units={units} messages={messages} onChange={onChange} />
      <OmitField omit={omit} messages={messages('bed.omit')} onChange={setOmit} />
      {len(
        'bed.holeDiameter',
        B.holeDiameter,
        value.holeDiameter,
        'diameter',
        (holeDiameter) => set({ holeDiameter }),
        tips.holeDiameter,
      )}
      <Field label={B.thread} messages={messages('bed.thread')} info={tips.thread}>
        <FieldInput
          value={value.thread ?? ''}
          maxLength={BED_LIMITS.thread}
          placeholder={B.threadPlaceholder}
          onChange={(e) => {
            const { thread: _thread, ...rest } = value
            onChange(e.target.value === '' ? rest : { ...rest, thread: e.target.value })
          }}
        />
      </Field>
      {/* BH8: flush metal inserts at the spoilboard top; a breakthrough over a hole warns */}
      <Field label={B.inserts} kind="toggle" info={tips.inserts} messages={messages('bed.inserts')}>
        <Switch
          label={B.inserts}
          hideLabel
          checked={value.inserts === true}
          onCheckedChange={(on) => {
            const { inserts: _inserts, ...rest } = value
            onChange(on ? { ...rest, inserts: true } : rest)
          }}
        />
      </Field>
      <div className={styles['pair']}>
        {len(
          'bed.bolt.headDiameter',
          B.boltHead,
          value.bolt.headDiameter,
          'diameter',
          (headDiameter) => set({ bolt: { ...value.bolt, headDiameter } }),
          tips.boltHead,
        )}
        {len(
          'bed.bolt.headHeight',
          B.boltHeight,
          value.bolt.headHeight,
          'height',
          (headHeight) => set({ bolt: { ...value.bolt, headHeight } }),
          tips.boltHeight,
        )}
      </div>
      <BedPreview
        travel={[tx, ty]}
        workArea={workArea}
        holes={holes}
        holeDiameter={quantityOf(value.holeDiameter)?.canonical}
        units={units}
        onToggle={(label) => setOmit(toggledLabel(omit, label))}
      />
      <div className={formStyles['actions']}>
        <Button size="sm" variant="ghost" onClick={() => onChange(undefined)}>
          {B.remove}
        </Button>
      </div>
    </>
  )
}

/** Left out: labels typed (committed on blur or Enter), or toggled by a click in the preview. */
function OmitField({
  omit,
  messages,
  onChange,
}: {
  omit: readonly string[]
  messages: FieldMessage[]
  onChange: (labels: string[]) => void
}): React.JSX.Element {
  const joined = omit.join(', ')
  const [text, setText] = useState(joined)
  const last = useRef(joined)
  useEffect(() => {
    if (joined !== last.current) {
      last.current = joined
      setText(joined)
    }
  }, [joined])
  const commit = () => {
    const labels = parseLabels(text)
    last.current = labels.join(', ')
    setText(last.current)
    if (last.current !== joined) onChange(labels)
  }
  return (
    <Field label={B.omit} messages={messages} info={tips.omit}>
      <FieldInput
        value={text}
        placeholder={B.omitPlaceholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
    </Field>
  )
}

/** Extra holes: the count, and Paste… (a text of `x, y` lines or a CSV file) to replace them. */
function ExtraHoles({
  value,
  units,
  messages,
  onChange,
}: {
  value: BedDTO
  units: UnitSystem
  messages: (field: string) => FieldMessage[]
  onChange: (bed: BedDTO) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const tipId = useId()
  const file = useRef<HTMLInputElement>(null)
  const parsed = parseHoleList(text, units)
  const n = value.extra?.length ?? 0
  const tooMany = parsed.points.length > BED_LIMITS.extra
  const apply = () => {
    const { extra: _extra, ...rest } = value
    onChange(parsed.points.length === 0 ? rest : { ...rest, extra: parsed.points })
    setOpen(false)
  }
  return (
    <>
      <div
        className={styles['listRow']}
        data-bed-extra=""
        // F1 on Paste… opens the article (DF229, inspector-layout.md rule 10)
        data-help-article={tips.extra.more.article}
      >
        <span className={styles['listLabel']}>
          {B.extra}
          {/* DF229 HL3: the row's help tip, the Paste… button's description; not a Tab stop */}
          <InfoTip id={tipId} align="start" testId="field-info">
            {tips.extra}
          </InfoTip>
        </span>
        <span className={styles['listValue']}>{n === 0 ? B.extraNone : B.extraCount(n)}</span>
        <Button
          size="sm"
          aria-describedby={tipId}
          onClick={() => {
            setText(holeListText(value.extra, units))
            setOpen(true)
          }}
        >
          {B.paste}
        </Button>
      </div>
      {messages('bed.extra').map((e) => (
        <p key={e.id} role="alert" className={formStyles['groupError']}>
          {e.text}
        </p>
      ))}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={B.pasteTitle}
        description={B.pasteDescription(units === 'mm' ? 'mm' : 'inches')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {B.cancel}
            </Button>
            <Button
              variant="primary"
              icon={<Icon name="check" />}
              disabled={parsed.badLines.length > 0 || tooMany}
              onClick={apply}
            >
              {B.pasteApply(parsed.points.length)}
            </Button>
          </>
        }
      >
        <label className={styles['listLabel']} htmlFor="bed-extra-text">
          {B.pasteLabel}
        </label>
        <textarea
          id="bed-extra-text"
          className={styles['paste']}
          value={text}
          spellCheck={false}
          placeholder={B.pastePlaceholder}
          onChange={(e) => setText(e.target.value)}
        />
        {parsed.badLines.length > 0 ? (
          <p role="alert" className={formStyles['groupError']}>
            {B.pasteBadLines(parsed.badLines)}
          </p>
        ) : null}
        {tooMany ? (
          <p role="alert" className={formStyles['groupError']}>
            {B.pasteTooMany(BED_LIMITS.extra)}
          </p>
        ) : null}
        <div className={formStyles['actions']}>
          <Button size="sm" variant="ghost" onClick={() => file.current?.click()}>
            {B.pasteFile}
          </Button>
          <input
            ref={file}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f !== undefined) void f.text().then(setText)
            }}
          />
        </div>
      </Dialog>
    </>
  )
}
