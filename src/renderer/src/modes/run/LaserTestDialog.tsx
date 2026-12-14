// Laser calibration (DF234 LZ5): three tests from the place the tool tip stands at (`run.laserTest.
// check`, `.start`): Offset (the tool's mark and the beam on it), Focus (lines at stepped heights)
// and Grid (power × speed, ending in a preset). The dialog waits while its run goes: the head
// changes and the steps before the laser fires are the run's own dialogs (LaserHead.tsx). Then it
// shows what was measured or asks for the line or square that came out best, and saves it to the
// library machine (`run.laser.calibrate`). The fields are limits, never advice for a material.
// Doc: docs/modes/run-laser-calibration.md
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../../core/library/item'
import type { LaserDTO } from '../../../../core/library/laser.dto'
import type { MachineValuesDTO } from '../../../../core/library/machine.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { ProjectDoc } from '../../../../core/project/document'
import { LASER_TESTS, type LaserTestKind } from '../../../../core/run/laser-switch'
import {
  focusHeight,
  FOCUS_TEST,
  GRID,
  laserOffset,
  type FocusLine,
  type LaserCell,
} from '../../../../core/run/laser-tests'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { libraryMessages } from '../../messages/library'
import { formatDuration } from '../../messages/plan'
import { runMessages, runTip } from '../../messages/run'
import { useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  Dialog,
  ErrorMessage,
  Field,
  FieldInput,
  Icon,
  LabelInfo,
  SegmentedControl,
  Select,
  StatusChip,
} from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { useMachineJog } from './JogPad'
import { LaserSafetyList, useLaserSafety } from './LaserHead'
import {
  activeJob,
  formatStep,
  fromMm,
  isConnected,
  runGates,
  toMm,
  withMinus,
} from './machine-state'
import { useControllerSettings } from './MachineSettingsGroup'
import {
  NO_PLAN,
  useRun,
  useRunStore,
  useRunUnits,
  type LaserFactsView,
  type LaserTestRun,
} from './run-store'
import { RunDialogFooter } from './RunStop'
import styles from './Run.module.css'

const m = runMessages.laserTest
type Units = ProjectDoc['unitSystem']
type Range2 = readonly [number, number]

/** What `run.laserTest.check` answers. */
interface Checked {
  readonly lines: number
  readonly seconds: number
  readonly laser: LaserFactsView
  readonly area?: { readonly x: Range2; readonly y: Range2 }
  readonly keepClear?: { readonly x: Range2; readonly y: Range2 }
  readonly cells?: readonly LaserCell[]
  readonly focusLines?: readonly FocusLine[]
  readonly problems: readonly { readonly rule: string; readonly message: string }[]
  readonly warnings: readonly { readonly rule: string; readonly message: string }[]
  readonly findings: readonly unknown[]
}

const canonical = (q: QuantityDTO | undefined): number | undefined =>
  q === undefined
    ? undefined
    : Quantity.fromDTO(q).mapOr<number | undefined>(undefined, (v) => v.canonical)
/** A length or speed as typed: no trailing zeros. */
const short = (mm: number, units: Units, digits = units === 'inch' ? 4 : 3): string =>
  withMinus(formatStep(Number(fromMm(mm, units).toFixed(digits))))
const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))

/**
 * Mounted with the run dialogs; open while the run store's `laserTestOpen` is set and no run goes:
 * the run's own dialogs (head change, steps, failure) take its place.
 */
export function LaserTestDialog({
  doc,
}: {
  doc: ProjectDoc | undefined
}): React.JSX.Element | null {
  const open = useRun((s) => s.laserTestOpen)
  const away = useRun((s) => activeJob(s.status) !== undefined || s.failureOpen)
  return open ? <LaserTestOpen doc={doc} shown={!away} /> : null
}

type Texts = Record<
  | 'stickout'
  | 'power'
  | 'speed'
  | 'powerFrom'
  | 'powerTo'
  | 'columns'
  | 'speedFrom'
  | 'speedTo'
  | 'rows'
  | 'interval'
  | 'passes'
  | 'scrapX'
  | 'scrapY',
  string
>

function LaserTestOpen({
  doc,
  shown,
}: {
  doc: ProjectDoc | undefined
  shown: boolean
}): React.JSX.Element {
  const { bridge } = useShell()
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const last = useRun((s) => s.laserTest)
  const refused = useRun((s) => s.actionError)
  const starting = useRun((s) => s.pending.includes('run.laserTest.start'))
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const key = useMachineJog(doc).key
  const controller = useControllerSettings()
  const [writes, setWrites] = useState(0)
  const item = useLibraryItems('machine', writes)?.find((x) => x.id === key) as
    (MachineValuesDTO & { id: string; revision: number }) | undefined
  const laser = item?.laser
  const hasPlan = doc !== undefined && planId !== undefined && planId !== NO_PLAN
  const whyId = useId()

  const [test, setTest] = useState<LaserTestKind>(last?.test ?? 'offset')
  const [edits, setEdits] = useState<Partial<Texts>>({})
  const [on, setOn] = useState<'stock' | 'scrap'>('scrap')
  const [clear, setClear] = useState(false)
  const [toolOut, setToolOut] = useState(false)
  const [checked, setChecked] = useState<{ key: string; value: Checked } | undefined>(undefined)
  const [checkError, setCheckError] = useState<AppErrorData | undefined>(undefined)
  const [tried, setTried] = useState(false)

  // the fields start at the limits of the laser and the machine: no advice for a material
  const topSpeed = Math.min(
    canonical(item?.maxFeedRate.x) ?? Infinity,
    canonical(item?.maxFeedRate.y) ?? Infinity,
    controller?.['110'] ?? Infinity,
    controller?.['111'] ?? Infinity,
  )
  const speedText = (v: number) =>
    Number.isFinite(v) ? short(v, units, units === 'inch' ? 1 : 0) : ''
  const spot = canonical(laser?.spotSize)
  const texts: Texts = {
    stickout: '',
    power: '',
    speed: '',
    powerFrom: '20',
    powerTo: '100',
    columns: String(GRID.steps),
    speedFrom: speedText(Math.floor(topSpeed / 5)),
    speedTo: speedText(Math.floor(topSpeed)),
    rows: String(GRID.steps),
    interval: spot === undefined ? '' : String(spot),
    passes: '1',
    scrapX: '',
    scrapY: '',
    ...edits,
  }
  const n = (k: keyof Texts) => numberOf(texts[k])
  const used: (keyof Texts)[] = [
    ...(test === 'offset' ? [] : (['stickout'] as const)),
    ...(test === 'focus' ? (['power', 'speed'] as const) : []),
    ...(test === 'grid'
      ? ([
          'powerFrom',
          'powerTo',
          'columns',
          'speedFrom',
          'speedTo',
          'rows',
          'interval',
          'passes',
        ] as const)
      : []),
    ...(test !== 'offset' && on === 'scrap' ? (['scrapX', 'scrapY'] as const) : []),
  ]
  const invalid = used.some((k) => texts[k].trim() !== '' && !Number.isFinite(n(k)))
  const empty = used.some((k) => texts[k].trim() === '')
  const length = (k: keyof Texts) => toMm(n(k), units)
  const spec =
    test === 'offset'
      ? { test, toolOut }
      : test === 'focus'
        ? {
            test,
            toolOut,
            stickout: length('stickout'),
            power: n('power') / 100,
            speed: length('speed'),
          }
        : {
            test,
            toolOut,
            stickout: length('stickout'),
            power: { from: n('powerFrom') / 100, to: n('powerTo') / 100, steps: n('columns') },
            speed: { from: length('speedFrom'), to: length('speedTo'), steps: n('rows') },
            interval: n('interval'),
            passes: n('passes'),
          }
  const args =
    invalid || empty
      ? undefined
      : {
          spec,
          ...(test === 'offset'
            ? {}
            : {
                place:
                  on === 'stock' && hasPlan
                    ? { on, planId, ...(setupId === undefined ? {} : { setupId }) }
                    : { on: 'scrap', size: [length('scrapX'), length('scrapY')], clear },
              }),
        }
  const connected = isConnected(status)
  const machineWhy =
    key === undefined || item === undefined
      ? m.noMachine
      : !connected
        ? runMessages.why.notConnected
        : laser === undefined
          ? m.noLaser
          : !status.homed
            ? m.homeFirst
            : status.state !== 'Idle'
              ? m.idleFirst
              : status.spindle > 0
                ? m.spindleFirst
                : null
  const ready = machineWhy === null && shown
  // the check again on every change of the fields and of the place the tip stands at
  const argsKey = JSON.stringify([args, status.wpos, status.workZero, item?.revision])
  const argsText = args === undefined ? undefined : JSON.stringify(args)
  useEffect(() => {
    if (!ready || argsText === undefined) return
    let live = true
    const timer = setTimeout(() => {
      void bridge.call('run.laserTest.check', JSON.parse(argsText) as object).then((r) => {
        if (!live) return
        setCheckError(r.ok ? undefined : r.error)
        setChecked(r.ok ? { key: argsKey, value: r.value as Checked } : undefined)
      })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [bridge, argsKey, argsText, ready])
  const current = args === undefined ? undefined : checked?.value
  const fresh = checked?.key === argsKey

  const check = useMemo(
    () =>
      current === undefined
        ? undefined
        : { state: 'done' as const, key: 'laserTest', findings: [], laser: current.laser },
    [current],
  )
  const safety = useLaserSafety(check, shown)
  const gates = runGates(status, { planChosen: true })
  const why =
    machineWhy ??
    (invalid
      ? m.invalid
      : empty
        ? m.fields
        : checkError !== undefined
          ? m.fixFirst
          : !fresh
            ? m.checking
            : current !== undefined && current.problems.length + current.findings.length > 0
              ? m.fixFirst
              : (gates.start ?? safety.gate))

  const start = async () => {
    if (args === undefined || item === undefined || current === undefined) return
    setTried(true)
    const { cells, focusLines } = current
    await store.getState().startLaserTest(args, {
      test,
      machineId: item.id,
      cells,
      focusLines,
      ...(test === 'grid' ? { passes: n('passes'), interval: n('interval') } : {}),
    })
  }

  const field = (k: keyof Texts, label: string, info?: string) => (
    <div className={styles['quickCutsCell']}>
      <Field
        label={label}
        {...(info === undefined ? {} : { info: runTip('laserTest', info) })}
        messages={
          texts[k].trim() === '' || Number.isFinite(n(k))
            ? []
            : [{ id: 'invalid', severity: 'error', text: m.invalid }]
        }
      >
        <FieldInput
          inputMode="decimal"
          value={texts[k]}
          onChange={(e) => setEdits((was) => ({ ...was, [k]: e.target.value }))}
        />
      </Field>
    </div>
  )
  const close = () => store.getState().setLaserTestOpen(false)
  const result =
    last !== undefined && last.test === test && last.machineId === key ? last : undefined

  return (
    <Dialog
      open={shown}
      placement="end"
      primaryKey={false}
      onOpenChange={(o) => (o || !shown ? undefined : close())}
      title={m.title}
      description={m.description}
      hideDescription
      about={{ label: m.info, more: { article: 'laser-head', anchor: 'calibration' } }}
      footer={
        <RunDialogFooter>
          <Button onClick={close}>{m.close}</Button>
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={why !== null || starting}
            aria-describedby={whyId}
            onClick={() => void start()}
          >
            {m.start}
          </Button>
        </RunDialogFooter>
      }
    >
      <div className={styles['xyZero']} data-laser-test={test}>
        <SegmentedControl
          label={m.test}
          options={LASER_TESTS.map((v) => ({ value: v, label: m.tests[v] }))}
          value={test}
          onValueChange={(v) => {
            setTest(v)
            setChecked(undefined)
            setCheckError(undefined)
          }}
        />
        <Measured laser={laser} units={units} />
        {result === undefined || item === undefined ? null : (
          <Result
            key={`${result.jobId}`}
            run={result}
            item={item}
            units={units}
            stickout={length('stickout')}
            stickoutField={field('stickout', `${m.stickout} (${unit})`, m.stickoutHint)}
            onSaved={() => setWrites((v) => v + 1)}
          />
        )}
        <section className={styles['laserTestForm']} aria-label={m.tests[test]}>
          <LabelInfo
            label={runMessages.about(m.tip[test])}
            info={runTip('laserTest', m.tipHint[test])}
          >
            <strong>{m.tip[test]}</strong>
          </LabelInfo>
          {test === 'offset' ? null : (
            <>
              <div className={styles['laserFields']}>
                {/* the Offset test's focus height needs it only afterwards */}
                {field('stickout', `${m.stickout} (${unit})`, m.stickoutHint)}
                {test === 'focus' ? field('power', m.power) : null}
                {test === 'focus' ? field('speed', m.speed(unit)) : null}
                {test === 'grid' ? field('interval', m.interval, m.intervalHint) : null}
                {test === 'grid' ? field('passes', m.passes) : null}
              </div>
              {test === 'grid' ? (
                <div className={styles['laserFields']}>
                  {field('powerFrom', m.powerFrom, m.limitsHint)}
                  {field('powerTo', m.powerTo)}
                  {field('columns', m.columns)}
                  {field('speedFrom', m.speedFrom(unit), m.limitsHint)}
                  {field('speedTo', m.speedTo(unit))}
                  {field('rows', m.rows)}
                </div>
              ) : null}
              <LabelInfo
                as="span"
                label={runMessages.about(m.place)}
                info={runTip('laserTest', m.placeHint)}
              >
                <SegmentedControl
                  label={m.place}
                  size="sm"
                  options={(hasPlan ? (['scrap', 'stock'] as const) : (['scrap'] as const)).map(
                    (v) => ({ value: v, label: m.places[v] }),
                  )}
                  value={hasPlan ? on : 'scrap'}
                  onValueChange={setOn}
                />
              </LabelInfo>
              {on === 'stock' && hasPlan ? null : (
                <>
                  <div className={styles['laserFields']}>
                    {field('scrapX', m.scrapX(unit))}
                    {field('scrapY', m.scrapY(unit))}
                  </div>
                  <Checkbox
                    label={m.clear}
                    checked={clear}
                    onCheckedChange={(c) => setClear(c === true)}
                  />
                  {current?.keepClear === undefined ? null : (
                    <LabelInfo
                      as="span"
                      label={runMessages.about(m.clear)}
                      info={runTip('laserTest', m.keepClearHint)}
                    >
                      <span className={styles['mono']} data-keep-clear="">
                        {m.keepClear(
                          short(current.keepClear.x[0], units, 1),
                          short(current.keepClear.x[1], units, 1),
                          short(current.keepClear.y[0], units, 1),
                          short(current.keepClear.y[1], units, 1),
                          unit,
                        )}
                      </span>
                    </LabelInfo>
                  )}
                </>
              )}
            </>
          )}
          <LabelInfo
            as="span"
            label={runMessages.about(m.toolOut)}
            info={runTip('laserTest', m.toolOutHint)}
          >
            <Checkbox
              label={m.toolOut}
              checked={toolOut}
              onCheckedChange={(c) => setToolOut(c === true)}
            />
          </LabelInfo>
          {current?.area === undefined ? null : (
            <dl className={styles['facts']} data-test-size="">
              <dt>{m.size}</dt>
              <dd className={styles['mono']}>
                {m.program(
                  short(current.area.x[1] - current.area.x[0], units, 1),
                  short(current.area.y[1] - current.area.y[0], units, 1),
                  unit,
                  formatDuration(current.seconds),
                )}
              </dd>
            </dl>
          )}
          {current?.problems.map((p) => (
            <p key={p.rule} className={styles['why']} data-problem={p.rule}>
              {p.message}
            </p>
          ))}
          {current !== undefined && current.findings.length > 0 ? (
            <p className={styles['why']} data-problem="travel">
              {m.travel}
            </p>
          ) : null}
          {current !== undefined && current.warnings.length > 0 ? (
            <LabelInfo
              as="span"
              label={runMessages.about(m.nozzleUnchecked)}
              info={runTip('laserTest', m.nozzleUncheckedHint)}
            >
              <StatusChip tone="warning">{m.nozzleUnchecked}</StatusChip>
            </LabelInfo>
          ) : null}
          {checkError === undefined || args === undefined ? null : (
            <ErrorMessage error={checkError} />
          )}
          <LaserSafetyList safety={safety} />
          <p id={whyId} className={styles['why']} role="status">
            {why ?? ''}
          </p>
          {refused === undefined || !tried ? null : <ErrorMessage error={refused} />}
        </section>
      </div>
    </Dialog>
  )
}

/** What the machine has: measured, or "Not measured" (never 0). */
function Measured({
  laser,
  units,
}: {
  laser: LaserDTO | undefined
  units: Units
}): React.JSX.Element | null {
  if (laser === undefined) return null
  const unit = runMessages.dro.units[units]
  const x = canonical(laser.offset?.x)
  const y = canonical(laser.offset?.y)
  const focus = canonical(laser.focusBelowNose)
  return (
    <dl className={styles['facts']} data-measured="">
      <dt>{m.offset}</dt>
      <dd>
        {x === undefined || y === undefined ? (
          m.notMeasured
        ) : (
          <span className={styles['mono']}>
            {m.offsetText(short(x, units), short(y, units), unit)}
          </span>
        )}
      </dd>
      <dt>{m.focusBelowNose}</dt>
      <dd>
        {focus === undefined ? (
          m.notMeasured
        ) : (
          <span className={styles['mono']}>{`${short(focus, units)} ${unit}`}</span>
        )}
      </dd>
    </dl>
  )
}

/** The last test of this kind on this machine: what it says, or the pick, and Save. */
function Result({
  run,
  item,
  units,
  stickout,
  stickoutField,
  onSaved,
}: {
  run: LaserTestRun
  item: MachineValuesDTO & { id: string; revision: number }
  units: Units
  /** mm; NaN: not entered. */
  stickout: number
  stickoutField: ReactNode
  onSaved: () => void
}): React.JSX.Element | null {
  const { bridge } = useShell()
  const unit = runMessages.dro.units[units]
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [written, setWritten] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState('')
  const [line, setLine] = useState<FocusLine | undefined>(undefined)
  const [cell, setCell] = useState<LaserCell | undefined>(undefined)
  const [name, setName] = useState('')
  const [finish, setFinish] = useState('')
  const [material, setMaterial] = useState<MaterialClass | ''>('')
  // until the list read again shows the last write, `item` is stale (as the Work area dialog)
  const waiting = saving || item.revision < written

  const save = async (values: object) => {
    setSaving(true)
    const r = await bridge.call('run.laser.calibrate', {
      machineId: item.id,
      revision: item.revision,
      ...values,
    })
    setSaving(false)
    setError(r.ok ? undefined : r.error)
    if (!r.ok) return
    setWritten((r.value as { revision: number }).revision)
    setSaved(JSON.stringify(values))
    onSaved()
  }
  /** Save, or what was saved with these very values. */
  const saveButton = (label: string, values: object | undefined) => (
    <div className={styles['buttons']}>
      <Button
        disabled={waiting || values === undefined || saved === JSON.stringify(values)}
        onClick={() => (values === undefined ? undefined : void save(values))}
      >
        {label}
      </Button>
      {values !== undefined && saved === JSON.stringify(values) ? (
        <LabelInfo
          as="span"
          label={runMessages.about(m.saved)}
          info={runTip('laserTest', m.savedHint)}
        >
          <span role="status">{m.saved}</span>
        </LabelInfo>
      ) : null}
    </div>
  )

  let body: React.JSX.Element
  if (run.test === 'offset') {
    if (run.mark === undefined && run.focus === undefined) return null
    const offset = run.mark === undefined ? undefined : laserOffset(run.mark.tip, run.mark.beam)
    const focus =
      run.focus === undefined || !Number.isFinite(stickout)
        ? undefined
        : focusHeight(run.focus.tip[2], run.focus.beam[2], stickout)
    const values = {
      ...(offset?.isOk() === true ? { offset: offset.unwrap() } : {}),
      ...(focus?.isOk() === true ? { focusBelowNose: focus.unwrap() } : {}),
    }
    const failed =
      offset?.isErr() === true
        ? offset.unwrapErr()
        : focus?.isErr() === true
          ? focus.unwrapErr()
          : undefined
    body = (
      <>
        {run.focus === undefined ? null : stickoutField}
        <dl className={styles['facts']}>
          <dt>{m.offset}</dt>
          <dd>
            {offset?.isOk() === true ? (
              <span className={styles['mono']}>
                {m.offsetText(
                  short(offset.unwrap().x, units),
                  short(offset.unwrap().y, units),
                  unit,
                )}
              </span>
            ) : (
              m.notMeasured
            )}
          </dd>
          <dt>{m.focusBelowNose}</dt>
          <dd>
            {focus?.isOk() === true ? (
              <span className={styles['mono']}>{`${short(focus.unwrap(), units)} ${unit}`}</span>
            ) : run.focus === undefined ? (
              m.notMeasured
            ) : (
              m.needStickout
            )}
          </dd>
        </dl>
        {run.mark !== undefined && !run.mark.fired ? (
          <LabelInfo
            as="span"
            label={runMessages.about(m.notFired)}
            info={runTip('laserTest', m.notFiredHint)}
          >
            <StatusChip tone="warning">{m.notFired}</StatusChip>
          </LabelInfo>
        ) : null}
        {failed === undefined ? null : <ErrorMessage error={failed.toJSON()} />}
        {saveButton(m.save, Object.keys(values).length === 0 ? undefined : values)}
      </>
    )
  } else if (run.test === 'focus') {
    const lines = run.focusLines ?? []
    body = (
      <>
        <LabelInfo
          as="span"
          label={runMessages.about(m.thinnest)}
          info={runTip('laserTest', m.thinnestHint)}
        >
          {m.thinnest}
        </LabelInfo>
        <FocusPicture lines={lines} chosen={line} units={units} onChoose={setLine} />
        {line !== undefined && (line.index === 0 || line.index === lines.length - 1) ? (
          <LabelInfo
            as="span"
            label={runMessages.about(m.atEnd)}
            info={runTip('laserTest', m.atEndHint)}
          >
            <StatusChip tone="warning">{m.atEnd}</StatusChip>
          </LabelInfo>
        ) : null}
        {saveButton(
          m.save,
          line === undefined ? undefined : { focusBelowNose: line.focusBelowNose },
        )}
      </>
    )
  } else {
    const taken = item.laser?.presets?.some((p) => p.name === name.trim()) === true
    const preset =
      cell === undefined || name.trim() === ''
        ? undefined
        : {
            preset: {
              name: name.trim(),
              ...(material === '' ? {} : { materialClass: material }),
              ...(finish.trim() === '' ? {} : { finish: finish.trim() }),
              power: cell.power,
              speed: cell.speed,
              passes: run.passes ?? 1,
              lineInterval: run.interval,
            },
          }
    // its own name is taken once it is saved: that is the saved one
    const clash = taken && saved !== JSON.stringify(preset)
    body = (
      <>
        <LabelInfo
          as="span"
          label={runMessages.about(m.best)}
          info={runTip('laserTest', m.bestHint)}
        >
          {m.best}
        </LabelInfo>
        <GridPicture cells={run.cells ?? []} chosen={cell} units={units} onChoose={setCell} />
        {cell === undefined ? null : (
          <>
            <p className={styles['mono']} role="status" data-chosen-cell="">
              {cellText(cell, units)}
            </p>
            {cell.reached === undefined ? null : (
              <LabelInfo
                as="span"
                label={runMessages.about(m.speed(unit))}
                info={runTip('laserTest', m.reachedHint)}
              >
                {m.reached(short(cell.reached, units, units === 'inch' ? 1 : 0), unit)}
              </LabelInfo>
            )}
            <div className={styles['laserFields']}>
              <div className={styles['quickCutsCell']}>
                <Field
                  label={m.presetName}
                  messages={clash ? [{ id: 'taken', severity: 'error', text: m.nameTaken }] : []}
                >
                  <FieldInput value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              </div>
              <div className={styles['quickCutsCell']}>
                <Field label={m.material}>
                  <Select
                    options={MATERIAL_CLASSES.map((c) => ({
                      value: c,
                      label: libraryMessages.classes[c],
                    }))}
                    {...(material === '' ? {} : { value: material })}
                    placeholder={m.noMaterial}
                    onValueChange={setMaterial}
                  />
                </Field>
              </div>
              <div className={styles['quickCutsCell']}>
                <Field label={m.finish}>
                  <FieldInput value={finish} onChange={(e) => setFinish(e.target.value)} />
                </Field>
              </div>
            </div>
            {saveButton(m.savePreset, clash ? undefined : preset)}
          </>
        )}
      </>
    )
  }
  return (
    <section className={styles['laserTestForm']} aria-label={m.result} data-laser-result={run.test}>
      {body}
      {error === undefined ? null : <ErrorMessage error={error} />}
    </section>
  )
}

const cellText = (c: LaserCell, units: Units): string =>
  m.cellLabel(
    formatStep(Number((c.power * 100).toFixed(1))),
    short(c.speed, units, units === 'inch' ? 1 : 0),
    runMessages.dro.units[units],
  )

/**
 * The grid as it lies on the piece, seen from above with the front at the bottom: the squares are
 * buttons, shaded by the energy they got per millimetre, the strokes that count beside them.
 */
function GridPicture({
  cells,
  chosen,
  units,
  onChoose,
}: {
  cells: readonly LaserCell[]
  chosen: LaserCell | undefined
  units: Units
  onChoose: (c: LaserCell) => void
}): React.JSX.Element {
  const columns = Math.max(0, ...cells.map((c) => c.column)) + 1
  const rows = Math.max(0, ...cells.map((c) => c.row)) + 1
  const most = Math.max(...cells.map((c) => c.power / c.speed))
  const strokes = (n: number) =>
    Array.from({ length: n }, (_, i) => <i key={i} className={styles['laserStroke']} />)
  return (
    <div
      className={styles['laserGrid']}
      role="group"
      aria-label={m.best}
      style={{ gridTemplateColumns: `max-content repeat(${columns}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: rows }, (_, i) => rows - 1 - i).flatMap((row) => [
        <span key={`r${row}`} className={styles['laserTicks']} data-of="row" aria-hidden="true">
          {strokes(row + 1)}
        </span>,
        ...cells
          .filter((c) => c.row === row)
          .sort((a, b) => a.column - b.column)
          .map((c) => {
            const on = chosen?.column === c.column && chosen.row === c.row
            return (
              <button
                key={`${c.column}-${c.row}`}
                type="button"
                className={styles['laserCell']}
                aria-pressed={on}
                aria-label={cellText(c, units)}
                data-cell={`${c.column + 1}-${c.row + 1}`}
                style={
                  {
                    '--burn': `${Math.round(8 + 72 * Math.sqrt(c.power / c.speed / most))}%`,
                  } as React.CSSProperties
                }
                onClick={() => onChoose(c)}
              />
            )
          }),
      ])}
      <span />
      {Array.from({ length: columns }, (_, c) => (
        <span key={`c${c}`} className={styles['laserTicks']} data-of="column" aria-hidden="true">
          {strokes(c + 1)}
        </span>
      ))}
    </div>
  )
}

/** The focus lines from above, the front one at the bottom, each with the height it stands for. */
function FocusPicture({
  lines,
  chosen,
  units,
  onChoose,
}: {
  lines: readonly FocusLine[]
  chosen: FocusLine | undefined
  units: Units
  onChoose: (l: FocusLine) => void
}): React.JSX.Element {
  const unit = runMessages.dro.units[units]
  const length = (i: number) =>
    i === 0
      ? FOCUS_TEST.front
      : i === (lines.length - 1) / 2
        ? FOCUS_TEST.middle
        : FOCUS_TEST.length
  return (
    <div className={styles['laserLines']} role="group" aria-label={m.thinnest}>
      {[...lines].reverse().map((l) => (
        <button
          key={l.index}
          type="button"
          className={styles['laserLine']}
          aria-pressed={chosen?.index === l.index}
          aria-label={m.lineLabel(l.index + 1, short(l.focusBelowNose, units), unit)}
          data-focus-line={l.index + 1}
          onClick={() => onChoose(l)}
        >
          <i style={{ inlineSize: `${(length(l.index) / FOCUS_TEST.front) * 100}%` }} />
          <span className={styles['mono']}>{short(l.focusBelowNose, units)}</span>
        </button>
      ))}
    </div>
  )
}
