// The cutting pass's feeds level in the Feeds tab (v0.7 PW11): the level (its own, or the
// machine's), the spindle-load gauge and the pass's time at these values, the level chart behind
// the line's active (i) (each level's stepdown, stepover and time, from `plan.operation.list`
// `levels`), and Why: the factors behind the pass's feeds (`why`), closed by default.
// AC3: the cut load slider (25–120 %, the levels as its stops) under the level.
// AC6: an adaptive pass's optimal load line (a_e · φ) with its (i)'s views: the optimal load
// sketch and the chip thinning chart (explain/AdaptiveViews).
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw11, #levels,
// docs/plans/proposal-adaptive-clearing.md#load-slider-acq1
import { useId, useMemo, useState } from 'react'
import { FEEDS_LEVELS, type FeedsLevel } from '../../../../core/library/machine.dto'
import {
  LEVEL_LOAD,
  LOAD_MAX,
  LOAD_MIN,
  LOAD_STEP,
  levelAtLoad,
} from '../../../../core/feeds-speeds/levels'
import { levelSeconds } from '../../../../core/plan/feeds'
import { FEED_RAISE_MAX } from '../../../../core/toolpath/engagement-feed'
import { feedRange, type FeedRange } from '../../../../core/toolpath/feed-range'
import { passSeconds } from '../../../../core/plan/passes/sections'
import type { Toolpath } from '../../../../core/toolpath/model'
import type { UnitSystem } from '../../../../core/project/document'
import { formatDuration, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import {
  Field,
  Icon,
  Info,
  InfoSlot,
  Select,
  Slider,
  useInfoSlotHost,
  type FieldMessage,
  useShowWhy,
} from '../../ui'
import { Chart, type ChartMark } from '../../ui/explain/Chart'
import {
  ChipThinningChart,
  OptimalLoadSketch,
  optimalLoadAngle,
  thinning,
  type AdaptiveInput,
} from '../../explain'
import { STRATEGY_KEYS } from '../../../../core/plan/strategy'
import { lengthText, type LevelRowView, type PlanOperationView } from './model'
import styles from './Plan.module.css'

const m = planMessages
const t = m.inspector
const l = t.level
const MACHINE = '__machine'
/**
 * The level each operation's toolpath was cut at, known while it is current: an outdated
 * toolpath's times are scaled from its own level, not read as the new one's (a level change
 * outdates it). Keyed by the operation; `toolpath` tells that toolpath apart from a later one
 * (the plan data reload makes new objects of the same toolpath).
 */
const CUT_AT = new Map<string, { toolpath: string; level: FeedsLevel; clearing?: Clearing }>()
type Clearing = 'offset' | 'adaptive'
/**
 * Hardening DF357 (UX audit 2026-12-08 2 #12): the cutting pass's time with each clearing
 * strategy, as last generated (keyed by the operation), with the tool it was cut with: the Time
 * line shows the other strategy's beside this one's ("≈ 18 min · offset ≈ 3 min") while the tool
 * is the same (each at its own level: adaptive's default level differs). Session memory only.
 * Doc: docs/plans/proposal-adaptive-clearing.md#time-beside-the-other-strategy-df357
 */
const STRATEGY_TIME = new Map<
  string,
  Partial<Record<Clearing, { tool: string; seconds: number }>>
>()
const clearingOf = (view: Pick<PlanOperationView, 'strategy' | 'kind'>): Clearing | undefined => {
  const keys: readonly string[] | undefined = STRATEGY_KEYS[view.kind]
  if (keys?.includes('clearing') !== true) return undefined
  return view.strategy['clearing'] === 'adaptive' ? 'adaptive' : 'offset'
}
const toolpathKey = (t: Toolpath): string =>
  `${t.tool}:${t.spindleSpeed}:${t.passes.length}:${t.stats.estimatedSeconds}`

/**
 * The cutting pass's time at each level (s), from its toolpath cut at level `base` (the toolpath's
 * own time there, the others scaled by removal rate); empty without a toolpath or its level.
 */
export function levelTimes(
  view: Pick<PlanOperationView, 'levels'>,
  toolpath: Toolpath | null | undefined,
  passType: string | undefined,
  base: FeedsLevel | undefined,
): Partial<Record<FeedsLevel, number>> {
  const rows = view.levels ?? []
  const now = base
  if (toolpath == null || now === undefined) return {}
  const total = toolpath.stats.estimatedSeconds
  if (!(total > 0)) return {}
  const seconds =
    (passType === undefined ? undefined : passSeconds(toolpath).get(passType)) ?? total
  const share = toolpath.stats.byClass.cutting.seconds / total
  const rateNow = rows.find((r) => r.level === now)?.rate ?? undefined
  return Object.fromEntries(
    rows.flatMap((r) => {
      const s =
        r.level === now ? seconds : levelSeconds(seconds, share, rateNow, r.rate ?? undefined)
      return s === undefined ? [] : [[r.level, s]]
    }),
  )
}

export function FeedsLevel({
  view,
  ownLevel,
  machineLevel,
  toolpath,
  outdated = false,
  passType,
  units,
  readOnly,
  onLevel,
  onLoad,
  adaptive,
  byEngagement = false,
}: {
  view: PlanOperationView
  /** The cutting pass's own level (absent: the machine's). */
  ownLevel: FeedsLevel | undefined
  machineLevel: FeedsLevel
  /** The operation's current toolpath (its time), if generated. */
  toolpath: Toolpath | null | undefined
  /** The toolpath is from before the plan's last change (its level may not be this one). */
  outdated?: boolean
  /** The cutting pass's type, its share of the toolpath's time. */
  passType: string | undefined
  units: UnitSystem
  readOnly: boolean
  /** null: back to the machine's level. */
  onLevel: (level: FeedsLevel | null) => void
  /** AC3: the pass's load (%); null: back to its level's stop. */
  onLoad: (load: number | null) => void
  /** AC6: an adaptive pass's tool Ø, optimal load (its stepover) and programmed chip load. */
  adaptive?: AdaptiveInput | undefined
  /** DF165: the pass feeds by its measured engagement (`engagementFeedApplies`). */
  byEngagement?: boolean
}): React.JSX.Element | null {
  const host = useInfoSlotHost()
  const whyId = useId()
  // PW16: the Show why setting opens it from the start
  // (and follows it when it changes)
  const showWhy = useShowWhy()
  const [whyOpen, setWhyOpen] = useState(showWhy)
  const [whyFrom, setWhyFrom] = useState(showWhy)
  if (whyFrom !== showWhy) {
    setWhyFrom(showWhy)
    setWhyOpen(showWhy)
  }
  // the thumb while dragging (committed on release or key press)
  const [dragged, setDragged] = useState<number | undefined>(undefined)
  // DF403: the factors of the current toolpath; none of an outdated or missing one
  const rated = view.feeds.feedRate?.value
  const range = useMemo(
    () =>
      byEngagement && toolpath != null && !outdated && passType !== undefined && rated !== undefined
        ? feedRange(toolpath, passType, rated)
        : undefined,
    [byEngagement, toolpath, outdated, passType, rated],
  )
  const level = view.level
  const clearing = clearingOf(view)
  if (toolpath != null && level != null && !outdated)
    CUT_AT.set(toolpath.planOperationId, {
      toolpath: toolpathKey(toolpath),
      level: level.value,
      ...(clearing === undefined ? {} : { clearing }),
    })
  if (level == null) return null
  const cut = toolpath == null ? undefined : CUT_AT.get(toolpath.planOperationId)
  const sameCut = toolpath != null && cut !== undefined && cut.toolpath === toolpathKey(toolpath)
  const base = toolpath == null ? undefined : sameCut ? cut.level : level.value
  const times = levelTimes(view, toolpath, passType, base)
  // DF357: a toolpath cut with the other clearing strategy says nothing of this one's time
  const otherCut = sameCut && clearing !== undefined && cut.clearing !== clearing
  const now = otherCut ? undefined : times[level.value]
  if (toolpath != null && !outdated && clearing !== undefined && now !== undefined) {
    const kept = STRATEGY_TIME.get(view.id) ?? {}
    STRATEGY_TIME.set(view.id, {
      ...kept,
      [clearing]: { tool: toolpath.tool, seconds: now },
    })
  }
  const other: Clearing | undefined =
    clearing === undefined ? undefined : clearing === 'adaptive' ? 'offset' : 'adaptive'
  const otherTime = other === undefined ? undefined : STRATEGY_TIME.get(view.id)?.[other]
  const compared =
    other !== undefined && otherTime !== undefined && otherTime.tool === view.tool?.snapshotId
      ? l.otherStrategyTime(other, formatDuration(otherTime.seconds))
      : undefined
  const load = view.spindleLoad ?? null
  const messages: FieldMessage[] = [
    ...(level.held === true
      ? [{ id: 'levelHeld', severity: 'note' as const, title: l.held, text: l.heldHint }]
      : level.aeHeld === true
        ? [{ id: 'levelAeHeld', severity: 'note' as const, title: l.aeHeld, text: l.aeHeldHint }]
        : []),
  ]
  const why = view.why ?? []
  const custom = level.load !== undefined && levelAtLoad(level.load) === undefined
  return (
    <div className={styles['level']} data-feeds-level="">
      {host.slot}
      <Field
        label={l.label}
        info={t.tips.level}
        readOnly={readOnly}
        messages={messages}
        // the machine's level: its name in the box, "Machine" as the provenance tag
        // AC3: a load between the stops: its nearest level, tagged Custom
        {...(custom
          ? { tag: { text: l.cutLoadCustom, title: l.customTip } }
          : ownLevel === undefined && level.load === undefined
            ? { tag: { text: l.machineTag, title: l.machineTip } }
            : {})}
      >
        <Select
          options={[
            {
              value: MACHINE,
              label: l.names[machineLevel] ?? machineLevel,
              description: l.machineOption,
            },
            ...FEEDS_LEVELS.map((v) => ({ value: v, label: l.names[v] ?? v })),
          ]}
          value={level.load !== undefined ? level.value : (ownLevel ?? MACHINE)}
          disabled={readOnly}
          onValueChange={(v) => onLevel(v === MACHINE ? null : (v as FeedsLevel))}
        />
      </Field>
      <CutLoad
        load={dragged ?? level.load ?? LEVEL_LOAD[level.value]}
        readOnly={readOnly}
        onDrag={setDragged}
        onCommit={(v) => {
          setDragged(undefined)
          if (v !== (level.load ?? LEVEL_LOAD[level.value])) onLoad(v)
        }}
      />
      <div className={styles['levelLine']}>
        <LoadGauge load={load} />
        <span className={styles['levelTime']} data-level-time="">
          <span className={styles['muted']}>{l.time}</span>{' '}
          {now === undefined ? '–' : l.timeValue(formatDuration(now))}
          {compared === undefined ? null : (
            <span className={styles['muted']} data-other-strategy="">
              {' · '}
              {compared}
            </span>
          )}
        </span>
        <InfoSlot value={host.el}>
          <Info
            label={m.about(l.about)}
            align="end"
            infoId="plan.feedsLevels"
            testId="feeds-level-info"
            active={[
              {
                kind: 'chart',
                label: l.chartView,
                render: () => (
                  <LevelChart
                    rows={view.levels ?? []}
                    now={level.value}
                    times={times}
                    units={units}
                  />
                ),
              },
            ]}
          >
            {planTip('feedsLevel', l.chartHint)}
          </Info>
        </InfoSlot>
      </div>
      {adaptive !== undefined ? (
        <InfoSlot value={host.el}>
          <OptimalLoad input={adaptive} units={units} />
        </InfoSlot>
      ) : null}
      {byEngagement ? (
        <InfoSlot value={host.el}>
          <ByEngagement range={range} />
        </InfoSlot>
      ) : null}
      {toolpath?.trimmed !== undefined && !outdated ? (
        <InfoSlot value={host.el}>
          <AirTrimmed seconds={toolpath.trimmed.seconds} />
        </InfoSlot>
      ) : null}
      {why.length > 0 ? (
        <div className={styles['why']}>
          <button
            type="button"
            className={styles['whyToggle']}
            aria-expanded={whyOpen}
            aria-controls={whyId}
            onClick={() => setWhyOpen((o) => !o)}
          >
            {l.why}
            <Icon name="chevron-down" className={styles['whyChevron']} />
          </button>
          {whyOpen ? (
            <dl id={whyId} className={styles['whyList']}>
              {why.map((w, i) => (
                <div key={i}>
                  <dt>{w.factor}</dt>
                  <dd>{w.effect}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * AC6: "Optimal load 0.72 mm · φ 40° · × 1.43": the pass's a_e, its engagement angle and the
 * chip thinning factor, with the optimal load sketch and the chip thinning chart under its (i).
 */
function OptimalLoad({
  input,
  units,
}: {
  input: AdaptiveInput
  units: UnitSystem
}): React.JSX.Element {
  const phi = Math.round(optimalLoadAngle(input))
  const k = thinning(input)
  return (
    <div className={styles['levelLine']} data-testid="optimal-load">
      <span className={styles['levelTime']}>
        <span className={styles['muted']}>{l.optimalLoad}</span>{' '}
        {l.optimalLoadValue(lengthText(input.ae, units), phi, k)}
      </span>
      <Info
        label={m.about(l.optimalLoadAbout)}
        align="end"
        infoId="plan.optimalLoad"
        testId="optimal-load-info"
        active={[
          {
            kind: 'sketch',
            label: l.optimalLoadView,
            render: () => <OptimalLoadSketch input={input} units={units} />,
          },
          ...(input.chipLoad !== undefined
            ? [
                {
                  kind: 'chart' as const,
                  label: l.chipThinningView,
                  render: () => <ChipThinningChart input={input} units={units} />,
                },
              ]
            : []),
        ]}
      >
        {planTip('optimalLoad', l.optimalLoadHint)}
      </Info>
    </div>
  )
}

/**
 * DF165: "Feed by engagement", its (i) the rule; DF403: the factors the current toolpath uses and
 * the share of its cut fed faster ("× 0.6–1.5 · 18 % raised"), else the rule's "up to × 1.5".
 */
function ByEngagement({ range }: { range: FeedRange | undefined }): React.JSX.Element {
  return (
    <div className={styles['levelLine']} data-testid="feed-by-engagement">
      <span className={styles['levelTime']}>
        <span className={styles['muted']}>{l.byEngagement}</span>{' '}
        {range === undefined
          ? l.byEngagementValue(FEED_RAISE_MAX)
          : l.byEngagementRange(range.min, range.max, range.raised)}
      </span>
      <Info
        label={m.about(l.byEngagementAbout)}
        align="end"
        infoId="plan.byEngagement"
        testId="feed-by-engagement-info"
      >
        {planTip('byEngagement', l.byEngagementHint)}
      </Info>
    </div>
  )
}

/** SM-13: "Air trimmed · −12 s", its (i) the rule in one line. */
function AirTrimmed({ seconds }: { seconds: number }): React.JSX.Element {
  return (
    <div className={styles['levelLine']} data-testid="feed-air-trimmed">
      <span className={styles['levelTime']}>
        <span className={styles['muted']}>{l.airTrimmed}</span> −{formatDuration(seconds)}
      </span>
      <Info
        label={m.about(l.airTrimmedAbout)}
        align="end"
        infoId="plan.airTrimmed"
        testId="feed-air-trimmed-info"
      >
        {planTip('airTrimmed', l.airTrimmedHint)}
      </Info>
    </div>
  )
}

/** "45 % · Custom", "60 % · Conservative": a load and its level, if it is a stop. */
export const cutLoadText = (load: number): string => {
  const at = levelAtLoad(load)
  return `${l.loadValue(load)} · ${at === undefined ? l.cutLoadCustom : (l.names[at] ?? at)}`
}

/**
 * AC3: the cut load slider, 25–120 % in 5 % steps, ticks at the level stops; arrows step 5 %,
 * Page Up/Down 50 %. Committed on release or key press.
 */
function CutLoad({
  load,
  readOnly,
  onDrag,
  onCommit,
}: {
  load: number
  readOnly: boolean
  onDrag: (v: number) => void
  onCommit: (v: number) => void
}): React.JSX.Element {
  return (
    <Field label={l.cutLoad} info={t.tips.cutLoad} readOnly={readOnly}>
      <CutLoadControl load={load} readOnly={readOnly} onDrag={onDrag} onCommit={onCommit} />
    </Field>
  )
}

/** The slider and its readout; the Field's description reaches the thumb. */
function CutLoadControl({
  load,
  readOnly,
  onDrag,
  onCommit,
  'aria-describedby': describedBy,
}: {
  load: number
  readOnly: boolean
  onDrag: (v: number) => void
  onCommit: (v: number) => void
  'aria-describedby'?: string
}): React.JSX.Element {
  return (
    <div className={styles['cutLoad']} data-cut-load="">
      <Slider
        label={l.cutLoad}
        min={LOAD_MIN}
        max={LOAD_MAX}
        step={LOAD_STEP}
        value={load}
        marks={FEEDS_LEVELS.map((v) => LEVEL_LOAD[v])}
        valueText={cutLoadText}
        disabled={readOnly}
        aria-describedby={describedBy}
        onValueChange={onDrag}
        onValueCommit={onCommit}
        className={styles['cutLoadSlider']}
      />
      <span className={styles['cutLoadValue']} data-testid="cut-load-value" aria-hidden="true">
        {l.loadValue(load)}
      </span>
    </div>
  )
}

/** The spindle load at the pass's values: a short bar, amber from 80 %, red past 100 %. */
function LoadGauge({ load }: { load: number | null }): React.JSX.Element {
  const tone = load === null ? 'none' : load > 100 ? 'over' : load >= 80 ? 'high' : 'ok'
  return (
    <span className={styles['load']} data-tone={tone}>
      <span className={styles['muted']}>{l.load}</span>
      <span
        role="meter"
        aria-label={l.load}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={load === null ? 0 : Math.min(100, Math.round(load))}
        aria-valuetext={load === null ? l.loadNone : l.loadValue(load)}
        className={styles['loadBar']}
      >
        <span style={{ inlineSize: `${load === null ? 0 : Math.min(100, Math.max(0, load))}%` }} />
      </span>
      <span className={styles['loadValue']}>{load === null ? '–' : l.loadValue(load)}</span>
      <Info label={m.about(l.load.toLowerCase())} align="start" testId="feeds-load-info">
        {t.tips.load}
      </Info>
    </span>
  )
}

/**
 * The level chart: one bar per level, its length the pass's time (min, else relative to Normal
 * by the removal rate), its label the level with its stepdown × stepover; the current level in
 * the accent, a level held at Normal muted.
 */
export function LevelChart({
  rows,
  now,
  times,
  units,
}: {
  rows: readonly LevelRowView[]
  now: FeedsLevel
  times: Partial<Record<FeedsLevel, number>>
  units: UnitSystem
}): React.JSX.Element {
  const normalRate = rows.find((r) => r.level === 'normal')?.rate ?? null
  const minutes = rows.every((r) => times[r.level] !== undefined)
  const value = (r: LevelRowView): number =>
    minutes
      ? times[r.level]! / 60
      : normalRate !== null && r.rate !== null && r.rate > 0
        ? normalRate / r.rate
        : 1
  const max = Math.max(...rows.map(value), minutes ? 0.1 : 1.2) * 1.15
  const cut = (r: LevelRowView) =>
    [r.stepdown, r.stepover]
      .filter((v): v is number => v !== null)
      .map((v) => lengthText(v, units))
      .join(' × ')
  const marks: ChartMark[] = [
    {
      kind: 'bars',
      bars: rows.map((r) => ({
        label: [l.names[r.level] ?? r.level, cut(r)].filter(Boolean).join(' · '),
        from: 0,
        to: value(r),
        tone:
          r.level === now ? ('accent' as const) : r.held ? ('muted' as const) : ('normal' as const),
      })),
    },
  ]
  return (
    <div className={styles['levelChart']} data-testid="feeds-level-chart">
      <Chart
        label={l.chartLabel}
        x={{
          min: 0,
          max,
          ...(minutes ? { unit: 'min', title: l.chartRows.time } : { title: l.chartAxis }),
        }}
        marks={marks}
      />
    </div>
  )
}
