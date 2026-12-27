// Quick cuts (hardening DF219): surface a rectangle, drill a hole or cut a straight line with the
// tool in the spindle, without a plan. The fields become a spec; Preview checks it
// (`run.quickCut.check`: the program, its summary and warnings, the travel at the live G54) and
// draws it in the Run viewport; the workholding guard checks its path here, where the setup's
// items are (`quickCutGuard`, as the jog guard). Start (`run.quickCut.start`) makes the run checks
// again and cuts at once; a real machine's start is confirmed. A standalone section for the Run
// inspector's Quick cuts tab. Labels, not sentences (DF228 RL4): the summary is label: value rows
// and the status a reason chip; the sentences are behind (i)s and in Start's description.
// Doc: docs/modes/run-quick-cuts.md
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { isDeepHole, type Engagement } from '../../../../core/feeds-speeds/suggest'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../../core/library/item'
import { Quantity } from '../../../../core/quantity/quantity'
import { quantityFromSource } from '../../../../core/expression/quantity'
import { UNITS, type UnitId } from '../../../../core/quantity/units'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { machineTopZ } from '../../../../core/run/goto'
import {
  OUTLINE_ONLY_TOOL_TYPES,
  QUICK_CUT_TOOL_TYPES,
  quickCutGuard,
  quickCutProgram,
  type QuickCutContact,
  type QuickCutKind,
  type QuickCutSpecInput,
} from '../../../../core/run/quick-cuts'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { Err, Ok, type Result } from '../../../../shared/result'
import { libraryMessages } from '../../messages/library'
import { formatDuration } from '../../messages/plan'
import { runMessages, runTip } from '../../messages/run'
import { useLibraryVersion, useReplica, useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  ErrorMessage,
  Field,
  Icon,
  Info,
  Progress,
  QuantityInput,
  SegmentedControl,
  Select,
  StatusChip,
  Tooltip,
  type StepKind,
} from '../../ui'
import { NO_REFERENCES } from '../../ui/QuantityInput/reading'
import { cuttingMachine, suggestFeeds } from './cutting-feeds'
import { LaserPowerLine } from './LaserHead'
import { formatLength, isConnected, runGates, type ReasonTone } from './machine-state'
import { ReasonChip, useReasons } from './ReasonChip'
import { contactItem, guardActive } from './run-guard'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { useRunWorkholding } from './useRunWorkholding'
import styles from './Run.module.css'

const m = runMessages.quickCuts
const MM_PER_INCH = 25.4
/** The Tool select's value for a typed diameter. */
const OTHER = 'other'

type XY = { readonly x: string; readonly y: string }
type Pattern = 'x' | 'y' | 'spiral'

/** The cuts the panel offers: the `outline` kind is the scratch outline dialog's (SO4–SO5). */
const PANEL_KINDS = ['surface', 'drill', 'line'] as const satisfies readonly QuickCutKind[]
type PanelKind = (typeof PANEL_KINDS)[number]
/** The tool types the panel's cuts take (a V-bit or tapered ball only scratches an outline). */
const PANEL_TOOL_TYPES = QUICK_CUT_TOOL_TYPES.filter((t) => !OUTLINE_ONLY_TOOL_TYPES.includes(t))
type Direction = 'climb' | 'conventional' | 'both'

/** The fields that belong to one tool in one material. */
const FEED_FIELDS = ['spindle', 'feed', 'plunge', 'stepdown'] as const
type FeedField = (typeof FEED_FIELDS)[number]
type Feeds = Partial<Record<FeedField, string>>

/** The panel's fields as typed (the Run unit; feeds per minute in it). */
interface Draft {
  /** What the feeds were filled for (`feedsKey`). */
  readonly filledFor: string | undefined
  /** The feed fields the user typed since the tool was chosen: never filled over. */
  readonly typed: readonly FeedField[]
  readonly kind: PanelKind
  readonly c1: XY
  readonly c2: XY
  readonly at: XY
  readonly a: XY
  readonly b: XY
  readonly depth: Readonly<Record<PanelKind, string>>
  readonly stepdown: string
  readonly stepover: string
  readonly pattern: Pattern
  readonly direction: Direction
  readonly method: 'peck' | 'helix'
  readonly peck: string
  readonly retract: string
  readonly hole: string
  readonly pitch: string
  readonly ramp: boolean
  readonly toolId: string
  readonly diameter: string
  readonly spindle: string
  readonly feed: string
  readonly plunge: string
  /** The user's own choice; undefined: the plan's stock (alpha UXR13). */
  readonly material: MaterialClass | undefined
  readonly safeZ: string
}

const EMPTY: XY = { x: '', y: '' }

function defaults(units: UnitSystem): Draft {
  const inch = units === 'inch'
  return {
    kind: 'surface',
    c1: EMPTY,
    c2: EMPTY,
    at: EMPTY,
    a: EMPTY,
    b: EMPTY,
    depth: inch
      ? { surface: '0.02', drill: '0.2', line: '0.08' }
      : { surface: '0.5', drill: '5', line: '2' },
    stepdown: inch ? '0.04' : '1',
    stepover: '40',
    pattern: 'x',
    direction: 'climb',
    method: 'peck',
    peck: '',
    retract: inch ? '0.04' : '1',
    hole: '',
    pitch: inch ? '0.02' : '0.5',
    ramp: false,
    toolId: OTHER,
    diameter: inch ? '0.25' : '6',
    spindle: '18000',
    feed: inch ? '40' : '1000',
    plunge: inch ? '12' : '300',
    material: undefined,
    filledFor: undefined,
    typed: [],
    safeZ: inch ? '0.2' : '5',
  }
}

/** The fields as the window left them (kept while the window lives, per unit system). */
let kept: { readonly units: UnitSystem; readonly draft: Draft } | undefined

/** A library tool the panel offers: its values in mm and its usable presets. */
interface LibraryTool {
  readonly id: string
  readonly name: string
  readonly type: (typeof QUICK_CUT_TOOL_TYPES)[number]
  readonly diameter: number
  readonly fluteLength?: number
  readonly presets: readonly ToolPreset[]
}

interface ToolPreset {
  readonly materialClass?: MaterialClass
  readonly spindleSpeed: number
  readonly feedRate: number
  readonly plungeRate: number
  readonly stepdown?: number
}

/**
 * The preset a chosen tool fills the feeds from (alpha UXR13): the material's, else one for any
 * material; never another material's.
 */
const presetFor = (t: LibraryTool, material: MaterialClass): ToolPreset | undefined =>
  t.presets.find((p) => p.materialClass === material) ??
  t.presets.find((p) => p.materialClass === undefined)

/** What feeds belong to: the tool, the material, drilling (deep or not) or cutting sideways, the machine. */
const feedsKey = (
  toolId: string,
  material: MaterialClass,
  kind: Draft['kind'],
  machineId: string | undefined,
  deep: boolean,
): string =>
  [
    toolId,
    material,
    kind === 'drill' ? (deep ? 'deepDrill' : 'drill') : 'cut',
    machineId ?? '',
  ].join('|')

/** The feed fields but those the user typed: `feeds`' value, else unset. */
function refilled(d: Draft, feeds: Feeds): Feeds {
  return Object.fromEntries(
    FEED_FIELDS.filter((f) => !d.typed.includes(f)).map((f) => [f, feeds[f] ?? '']),
  )
}

interface RawTool {
  id: string
  name: string
  type: string
  diameter: QuantityDTO
  fluteLength?: QuantityDTO
  presets?: {
    materialClass?: MaterialClass
    spindleSpeed: QuantityDTO
    feedRate: QuantityDTO
    plungeRate: QuantityDTO
    stepdown?: QuantityDTO
  }[]
}

const canon = (q: QuantityDTO | undefined): number | undefined => {
  if (q === undefined) return undefined
  const r = Quantity.fromDTO(q)
  return r.isOk() ? r.unwrap().canonical : undefined
}

function libraryTool(t: RawTool): LibraryTool | undefined {
  const type = PANEL_TOOL_TYPES.find((x) => x === t.type)
  const diameter = canon(t.diameter)
  if (type === undefined || diameter === undefined || !(diameter > 0)) return undefined
  const flute = canon(t.fluteLength)
  return {
    id: t.id,
    name: t.name,
    type,
    diameter,
    ...(flute === undefined ? {} : { fluteLength: flute }),
    presets: (t.presets ?? []).flatMap((p) => {
      const speeds = [canon(p.spindleSpeed), canon(p.feedRate), canon(p.plungeRate)]
      const stepdown = canon(p.stepdown)
      if (!speeds.every((v) => v !== undefined && v > 0)) return []
      return {
        ...(p.materialClass === undefined ? {} : { materialClass: p.materialClass }),
        spindleSpeed: speeds[0]!,
        feedRate: speeds[1]!,
        plungeRate: speeds[2]!,
        ...(stepdown === undefined ? {} : { stepdown }),
      }
    }),
  }
}

/** The library's tools a quick cut can use (end mills and drills), re-read on library changes. */
function useLibraryTools(): readonly LibraryTool[] {
  const { bridge } = useShell()
  const version = useLibraryVersion()
  const [tools, setTools] = useState<readonly LibraryTool[]>([])
  useEffect(() => {
    let live = true
    void bridge.call('library.tool.list', {}).then((r) => {
      if (!live || !r.ok) return
      const items = (r.value as { items: RawTool[] }).items
      setTools(items.flatMap((t) => libraryTool(t) ?? []))
    })
    return () => {
      live = false
    }
  }, [bridge, version])
  return tools
}

/** What `run.quickCut.check` answers. */
interface Checked {
  readonly lines: readonly string[]
  readonly summary: {
    readonly title: string
    readonly extent: {
      readonly x: readonly [number, number]
      readonly y: readonly [number, number]
    }
    readonly bottom: number
    readonly safeZ: number
    readonly lines: number
    readonly seconds: number
  }
  readonly warnings: readonly { readonly rule: string; readonly message: string }[]
  readonly findings: readonly unknown[]
  readonly travelChecked: boolean
}

/** A field's text as a number: undefined when empty, NaN when not a number. */
function num(t: string): number | undefined {
  if (t.trim() === '') return undefined
  const v = Number(t)
  return Number.isFinite(v) ? v : Number.NaN
}

/** The spec of the draft (mm), or undefined when a needed field is empty or not a number. */
function specOf(
  d: Draft,
  units: UnitSystem,
  tool: LibraryTool | undefined,
): QuickCutSpecInput | undefined {
  const k = units === 'inch' ? MM_PER_INCH : 1
  const len = (t: string) => {
    const v = num(t)
    return v === undefined || Number.isNaN(v) ? undefined : v * k
  }
  const plain = (t: string) => {
    const v = num(t)
    return v === undefined || Number.isNaN(v) ? undefined : v
  }
  const pt = (p: XY): [number, number] | undefined => {
    const x = len(p.x)
    const y = len(p.y)
    return x === undefined || y === undefined ? undefined : [x, y]
  }
  const diameter = tool?.diameter ?? len(d.diameter)
  const spindleSpeed = plain(d.spindle)
  const feedRate = len(d.feed)
  const plungeRate = len(d.plunge)
  const depth = len(d.depth[d.kind])
  const safeZ = len(d.safeZ)
  if (
    diameter === undefined ||
    spindleSpeed === undefined ||
    feedRate === undefined ||
    plungeRate === undefined ||
    depth === undefined
  )
    return undefined
  const common = {
    tool: {
      diameter,
      ...(tool === undefined
        ? {}
        : {
            name: tool.name.slice(0, 60),
            type: tool.type,
            ...(tool.fluteLength === undefined ? {} : { fluteLength: tool.fluteLength }),
          }),
    },
    spindleSpeed,
    feedRate,
    plungeRate,
    depth,
    ...(safeZ === undefined ? {} : { safeZ }),
  }
  const stepdown = len(d.stepdown)
  switch (d.kind) {
    case 'surface': {
      const c1 = pt(d.c1)
      const c2 = pt(d.c2)
      const stepover = plain(d.stepover)
      if (c1 === undefined || c2 === undefined || stepdown === undefined || stepover === undefined)
        return undefined
      return {
        kind: 'surface',
        ...common,
        corners: [c1, c2],
        stepdown,
        stepover,
        pattern: d.pattern,
        direction: d.pattern === 'spiral' && d.direction === 'both' ? 'climb' : d.direction,
      }
    }
    case 'drill': {
      const at = pt(d.at)
      if (at === undefined) return undefined
      const peck = len(d.peck)
      const retract = len(d.retract)
      const hole = len(d.hole)
      const pitch = len(d.pitch)
      return {
        kind: 'drill',
        ...common,
        at,
        method: d.method,
        ...(retract === undefined ? {} : { retract }),
        ...(d.method === 'peck'
          ? peck === undefined
            ? {}
            : { peck }
          : {
              ...(hole === undefined ? {} : { holeDiameter: hole }),
              ...(pitch === undefined ? {} : { pitch }),
              direction: d.direction === 'conventional' ? 'conventional' : 'climb',
            }),
      }
    }
    case 'line': {
      const from = pt(d.a)
      const to = pt(d.b)
      if (from === undefined || to === undefined || stepdown === undefined) return undefined
      return { kind: 'line', ...common, from, to, stepdown, ...(d.ramp ? { ramp: true } : {}) }
    }
  }
}

/** The texts that are not numbers (their fields show the error). */
function invalidTexts(d: Draft): boolean {
  const texts = [
    d.c1.x,
    d.c1.y,
    d.c2.x,
    d.c2.y,
    d.at.x,
    d.at.y,
    d.a.x,
    d.a.y,
    d.b.x,
    d.b.y,
    d.depth[d.kind],
    d.stepdown,
    d.stepover,
    d.peck,
    d.retract,
    d.hole,
    d.pitch,
    d.diameter,
    d.spindle,
    d.feed,
    d.plunge,
    d.safeZ,
  ]
  return texts.some((t) => Number.isNaN(num(t)))
}

export function QuickCutsPanel(): React.JSX.Element {
  const { bridge } = useShell()
  const store = useRunStore()
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const lengthUnit: UnitId = units === 'inch' ? 'in' : 'mm'
  const feedUnit: UnitId = units === 'inch' ? 'in/min' : 'mm/min'
  const status = useRun((s) => s.status)
  const chosenMachine = useRun((s) => s.machineId)
  const guardSetup = useRun((s) => s.guardSetup)
  const guardOff = useRun((s) => s.guardOff)
  const wh = useRunWorkholding()
  // whose limits the calculator keeps to: the plan's machine, without a plan the chosen one
  const machine = cuttingMachine(wh?.plan.dto, chosenMachine)
  const tools = useLibraryTools()

  const [draft, setDraftState] = useState<Draft>(() =>
    kept !== undefined && kept.units === units ? kept.draft : defaults(units),
  )
  const setDraft = (change: Partial<Draft>) =>
    setDraftState((d) => {
      const next = { ...d, ...change }
      kept = { units, draft: next }
      return next
    })
  const [previewed, setPreviewed] = useState(false)
  const [checked, setChecked] = useState<{ key: string; value: Checked } | undefined>()
  const [checkError, setCheckError] = useState<AppErrorData | undefined>()
  const [jobId, setJobId] = useState<string | undefined>()
  const [progress, setProgress] = useState<{ done: number; total?: number } | undefined>()
  const [error, setError] = useState<AppErrorData | undefined>()
  const [ended, setEnded] = useState<'done' | 'stopped' | undefined>()
  const [confirm, setConfirm] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const noMachineId = useId()
  /** The fields whose typed text does not read: the cut waits. */
  const [unread, setUnread] = useState<readonly string[]>([])
  const onInvalid = (field: string, invalid: boolean) =>
    setUnread((u) =>
      u.includes(field) === invalid ? u : invalid ? [...u, field] : u.filter((f) => f !== field),
    )
  const busy = jobId !== undefined
  // A run's start and end make every check still on its way stale at once: the effect's `live`
  // flag only drops when React applies the run's state, and a reply landing before that set the
  // preview again after the run's end had cleared it (DF219 follow-up, run-quick-cuts.md#ui)
  const runEpoch = useRef(0)

  const toUnit = (mm: number) => (units === 'inch' ? mm / MM_PER_INCH : mm)
  const short = (mm: number) => String(Number(toUnit(mm).toFixed(units === 'inch' ? 4 : 3)))
  const tool = tools.find((t) => t.id === draft.toolId)
  const bad = unread.length > 0 || invalidTexts(draft)
  const spec = useMemo(
    () => (bad ? undefined : specOf(draft, units, tool)),
    [draft, units, tool, bad],
  )
  // DF1532: a round bar has no thickness under the cut to count with
  const stockThickness =
    wh?.plan.stock.shape === 'roundBar' ? undefined : wh?.holding.stock.thickness
  const material = draft.material ?? wh?.plan.stock.material.class ?? 'softwood'
  const args = useMemo(
    () =>
      spec === undefined
        ? undefined
        : { cut: spec, ...(stockThickness === undefined ? {} : { stockThickness }) },
    [spec, stockThickness],
  )
  const key = JSON.stringify(args ?? null)
  const homed = isConnected(status) && status.homed
  const zeroKey = status.workZero.join(',')

  // the check again 0.2 s after every change once previewed (and when homing or the zero changes)
  useEffect(() => {
    if (!previewed || args === undefined || busy) return
    let live = true
    const epoch = runEpoch.current
    const timer = setTimeout(() => {
      void bridge.call('run.quickCut.check', args).then((r) => {
        if (!live || epoch !== runEpoch.current) return
        if (!r.ok) {
          setCheckError(r.error)
          setChecked(undefined)
          store.getState().setQuickCutPreview(undefined)
          return
        }
        const value = r.value as Checked
        setCheckError(undefined)
        setChecked({ key, value })
        store.getState().setQuickCutPreview(value.lines)
      })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [bridge, args, key, previewed, busy, homed, zeroKey, store])
  useEffect(() => () => store.getState().setQuickCutPreview(undefined), [store])

  // the job's line while it runs (progress ticks are polled, as the calibration cut's)
  useEffect(() => {
    if (jobId === undefined) return
    const timer = setInterval(() => {
      void bridge.call('job.get', { jobId }).then((r) => {
        const p = r.ok
          ? (r.value as { progress?: { done: number; total?: number } }).progress
          : undefined
        if (p !== undefined) setProgress(p)
      })
    }, 250)
    return () => clearInterval(timer)
  }, [bridge, jobId])

  // the workholding guard on the path (the setup's items, the tool's envelope): run-quick-cuts.md
  const guard = useMemo(():
    { kind: 'none' | 'off' | 'ok' } | { kind: 'hit'; contact: QuickCutContact } => {
    if (spec === undefined) return { kind: 'none' }
    if (guardOff && guardSetup !== undefined) return { kind: 'off' }
    if (!guardActive(status, guardSetup, guardOff)) return { kind: 'none' }
    const built = quickCutProgram(spec, {
      generator: '',
      topZ: machineTopZ(status.envelope) - status.workZero[2],
    })
    if (built.isErr()) return { kind: 'none' }
    const g = guardSetup
    const envelope = g.setup.envelope.map((s) =>
      s.part === 'tool' ? { ...s, radius: Math.max(s.radius, spec.tool.diameter / 2) } : s,
    )
    const contact = quickCutGuard(
      built.unwrap().path,
      {
        envelope,
        prisms: g.setup.prisms,
        margin: g.setup.margin,
        ...(g.setup.stock === undefined ? {} : { stock: g.setup.stock }),
      },
      [g.zero[0], g.zero[1], status.zeroLevel ?? 0],
    )
    return contact === undefined ? { kind: 'ok' } : { kind: 'hit', contact }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the position does not matter, the zero does
  }, [spec, guardSetup, guardOff, homed, zeroKey, status.zeroLevel])

  const connected = isConnected(status)
  const serial = connected && status.connection.target === 'serial'
  const gates = runGates(status, { planChosen: true })
  const current = checked?.key === key ? checked.value : undefined
  const why = busy
    ? m.info.why.running
    : bad || spec === undefined
      ? m.info.why.invalid
      : !connected
        ? runMessages.why.notConnected
        : (gates.start ??
          (status.workZero.every((v) => v === 0)
            ? m.info.why.zeroUnset
            : status.zeroLevelUnknown === true
              ? runMessages.why.zeroLevelUnknown
              : current === undefined
                ? m.info.why.preview
                : current.findings.length > 0 || !current.travelChecked || guard.kind === 'hit'
                  ? m.info.why.fixFirst
                  : null))
  const canStart = why === null && current !== undefined && args !== undefined
  const { reasons, reasonId } = useReasons([why])

  const here = (field: 'c1' | 'c2' | 'at' | 'a' | 'b') =>
    setDraft({ [field]: { x: short(status.wpos[0]), y: short(status.wpos[1]) } })

  // the feeds never stay another tool's: unset until the effect below fills them
  const unset = { filledFor: undefined, spindle: '', feed: '', plunge: '', stepdown: '' }
  const chooseTool = (id: string) => {
    const t = tools.find((x) => x.id === id)
    if (t === undefined) return setDraft({ toolId: OTHER, typed: [], ...unset })
    setDraft({ toolId: id, diameter: short(t.diameter), typed: [], ...unset })
  }
  const typeFeed = (field: FeedField, value: string) =>
    setDraft({
      [field]: value,
      typed: draft.typed.includes(field) ? draft.typed : [...draft.typed, field],
    })

  /** The hole a drill makes, mm: a deep one runs slower (DF1539). */
  const drilled =
    draft.kind === 'drill' && tool?.type === 'drill'
      ? (num(draft.depth.drill) ?? 0) * (units === 'inch' ? MM_PER_INCH : 1)
      : 0
  /** What the calculator suggests for the tool, material and cut shown; undefined: refused. */
  const askFeeds = async (): Promise<Result<Feeds, AppErrorData> | undefined> => {
    // without a machine the calculator knows no spindle limit (a 1 mm tool: 97 000 rpm)
    if (tool === undefined || machine === undefined) return undefined
    const D = tool.diameter
    const stepover = num(draft.stepover) ?? 40
    const pitch = (num(draft.pitch) ?? 0.5) * (units === 'inch' ? MM_PER_INCH : 1)
    const engagement: Engagement =
      draft.kind === 'surface'
        ? { kind: 'stepover', ae: (Math.min(90, Math.max(10, stepover)) / 100) * D }
        : draft.kind === 'drill' && draft.method === 'helix'
          ? { kind: 'helix', ap: pitch > 0 ? pitch : 0.5 }
          : draft.kind === 'drill' && tool.type === 'drill'
            ? { kind: 'drill', ...(drilled > 0 ? { depth: drilled } : {}) }
            : { kind: 'slot' }
    setSuggesting(true)
    const r = await suggestFeeds(bridge, {
      toolId: tool.id,
      materialClass: material,
      engagement,
      machine,
    })
    setSuggesting(false)
    if (r.isErr()) return Err(r.unwrapErr())
    const s = r.unwrap()
    return Ok({
      ...(s.spindleSpeed === null ? {} : { spindle: String(Math.round(s.spindleSpeed.value)) }),
      ...(s.feedRate === null ? {} : { feed: short(s.feedRate.value) }),
      ...(s.plungeRate === null ? {} : { plunge: short(s.plungeRate.value) }),
      ...(s.stepdown === null || draft.kind === 'drill'
        ? {}
        : { stepdown: short(s.stepdown.value) }),
    })
  }
  const suggest = async () => {
    const feeds = await askFeeds()
    if (feeds === undefined || wantedNow.current !== wanted) return
    // asked for: over typed values too
    if (feeds.isOk()) setDraft({ ...feeds.unwrap(), typed: [] })
    else setError(feeds.unwrapErr())
  }

  // The feeds for the tool and material shown, whichever of them changed (the tool, the Material
  // field, the plan's stock): the preset, and the calculator for what it does not say. What
  // neither knows stays unset, and Start waits (docs/modes/run-quick-cuts.md#tool-and-feeds).
  const wanted =
    tool === undefined
      ? undefined
      : feedsKey(tool.id, material, draft.kind, machine?.key, isDeepHole(drilled, tool.diameter))
  const wantedNow = useRef(wanted)
  useEffect(() => {
    wantedNow.current = wanted
    if (tool === undefined || wanted === undefined || busy || draft.filledFor === wanted) return
    const p = presetFor(tool, material)
    const preset: Feeds =
      p === undefined
        ? {}
        : {
            spindle: String(Math.round(p.spindleSpeed)),
            feed: short(p.feedRate),
            plunge: short(p.plungeRate),
            ...(p.stepdown === undefined ? {} : { stepdown: short(p.stepdown) }),
          }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the plan's stock changes it too
    setDraft({ filledFor: wanted, ...refilled(draft, preset) })
    if (machine === undefined || FEED_FIELDS.every((f) => preset[f] !== undefined)) return
    void askFeeds().then((answer) => {
      // another tool or material was chosen meanwhile: its own answer comes. A refusal leaves
      // the fields marked; Suggest feeds says why
      if (answer === undefined || answer.isErr() || wantedNow.current !== wanted) return
      const feeds = answer.unwrap()
      setDraftState((d) => {
        const open = FEED_FIELDS.filter((f) => d[f] === '' && !d.typed.includes(f))
        const next = { ...d, ...Object.fromEntries(open.map((f) => [f, feeds[f] ?? ''])) }
        kept = { units, draft: next }
        return next
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filled once per tool and material
  }, [wanted, busy, draft.filledFor])

  const start = async () => {
    if (!canStart || args === undefined || current === undefined) return
    runEpoch.current++
    setError(undefined)
    setEnded(undefined)
    const r = await bridge.call('run.quickCut.start', args)
    if (!r.ok) {
      setError(r.error)
      return
    }
    const id = (r.value as { jobId: string }).jobId
    setJobId(id)
    setProgress({ done: 0, total: current.lines.length })
    try {
      let w = await bridge.call('job.wait', { jobId: id, timeoutSeconds: 300 })
      while (w.ok && (w.value as { timedOut?: boolean }).timedOut === true)
        w = await bridge.call('job.wait', { jobId: id, timeoutSeconds: 300 })
      const outcome = w.ok
        ? (w.value as { outcome?: { ok: boolean; error?: AppErrorData } }).outcome
        : undefined
      if (outcome?.ok === true) setEnded('done')
      else if (outcome?.error !== undefined) {
        if (outcome.error.code === 'op.aborted' || outcome.error.code === 'machine.reset')
          setEnded('stopped')
        else setError(outcome.error)
      }
    } finally {
      runEpoch.current++
      setJobId(undefined)
      setProgress(undefined)
      // the run's end clears the preview: the next Preview checks again (run-quick-cuts.md)
      setPreviewed(false)
      setChecked(undefined)
      store.getState().setQuickCutPreview(undefined)
    }
  }
  const job = status.job
  const waiting = busy && job?.jobId === jobId && job.phase === 'programPause'
  const continueJob = () => {
    if (job === undefined || jobId === undefined) return
    void bridge.call('run.job.continue', { jobId, pause: job.pause })
  }
  const stop = () => {
    if (jobId !== undefined) void bridge.call('job.abort', { jobId })
  }

  const xyFields = (field: 'c1' | 'c2' | 'at' | 'a' | 'b', label: string) => (
    <div className={styles['quickCutsPair']} data-point={field}>
      <NumberField
        label={`${label} ${m.x}`}
        unit={lengthUnit}
        stepKind="xy"
        onInvalid={onInvalid}
        value={draft[field].x}
        disabled={busy}
        onChange={(x) => setDraft({ [field]: { ...draft[field], x } })}
      />
      <NumberField
        label={`${label} ${m.y}`}
        unit={lengthUnit}
        stepKind="xy"
        onInvalid={onInvalid}
        value={draft[field].y}
        disabled={busy}
        onChange={(y) => setDraft({ [field]: { ...draft[field], y } })}
      />
      <Tooltip content={m.here} line={runMessages.controlTips.here}>
        <Button
          size="sm"
          disabled={busy || !connected}
          aria-label={`${label}: ${m.here}`}
          onClick={() => here(field)}
        >
          {m.here}
        </Button>
      </Tooltip>
    </div>
  )
  const lengthField = (
    label: string,
    stepKind: StepKind,
    value: string,
    onChange: (v: string) => void,
    placeholder?: string,
    needed = false,
  ) => (
    <NumberField
      needed={needed}
      label={label}
      unit={lengthUnit}
      stepKind={stepKind}
      onInvalid={onInvalid}
      value={value}
      disabled={busy}
      onChange={onChange}
      {...(placeholder === undefined ? {} : { placeholder })}
    />
  )
  const directions: readonly Direction[] =
    draft.kind === 'surface' && draft.pattern !== 'spiral'
      ? ['climb', 'conventional', 'both']
      : ['climb', 'conventional']
  const direction = directions.includes(draft.direction) ? draft.direction : 'climb'
  const s = current?.summary
  const fmt = (mm: number) => formatLength(mm, units)

  return (
    <section className={styles['quickCuts']} aria-label={m.title} data-quick-cuts="">
      {/* DF228 RL6: the form, and beside it in a wide dock pane the start, the summary and the
          progress (Run.module.css, the dock pane's container query); one column otherwise */}
      <div className={styles['quickCutsForm']}>
        {/* DF228 RL6: what Quick cuts and the chosen cut do, behind the (i) beside the cut */}
        <div className={styles['quickCutsKind']}>
          <SegmentedControl
            label={m.cut}
            options={PANEL_KINDS.map((k) => ({ value: k, label: m.cuts[k] }))}
            value={draft.kind}
            disabled={busy}
            onValueChange={(kind) => setDraft({ kind })}
          />
          <Info label={runMessages.about(m.title)} align="start" testId="quick-cuts-info">
            {runTip('quickCuts', `${m.info.about} ${m.info.kind[draft.kind]}`)}
          </Info>
        </div>

        {draft.kind === 'surface' ? (
          <>
            {xyFields('c1', m.corner1)}
            {xyFields('c2', m.corner2)}
          </>
        ) : draft.kind === 'drill' ? (
          xyFields('at', m.at)
        ) : (
          <>
            {xyFields('a', m.pointA)}
            {xyFields('b', m.pointB)}
          </>
        )}

        <div className={styles['quickCutsGrid']}>
          {lengthField(m.depth, 'depth', draft.depth[draft.kind], (v) =>
            setDraft({ depth: { ...draft.depth, [draft.kind]: v } }),
          )}
          {draft.kind === 'drill'
            ? null
            : lengthField(
                m.stepdown,
                'stepdown',
                draft.stepdown,
                (v) => typeFeed('stepdown', v),
                undefined,
                true,
              )}
          {draft.kind === 'surface' ? (
            <NumberField
              label={m.stepover}
              unit="%"
              stepKind="percent"
              onInvalid={onInvalid}
              value={draft.stepover}
              disabled={busy}
              onChange={(stepover) => setDraft({ stepover })}
            />
          ) : null}
          {draft.kind === 'drill' && draft.method === 'peck'
            ? lengthField(
                m.peck,
                'stepdown',
                draft.peck,
                (peck) => setDraft({ peck }),
                draft.diameter,
              )
            : null}
          {draft.kind === 'drill'
            ? lengthField(m.retract, 'small', draft.retract, (retract) => setDraft({ retract }))
            : null}
          {draft.kind === 'drill' && draft.method === 'helix' ? (
            <>
              {lengthField(m.holeDiameter, 'small', draft.hole, (hole) => setDraft({ hole }))}
              {lengthField(m.pitch, 'stepdown', draft.pitch, (pitch) => setDraft({ pitch }))}
            </>
          ) : null}
        </div>

        {/* the choices with visible labels (Field's toggle row), as in the design inspectors */}
        {draft.kind === 'surface' ? (
          <Field label={m.pattern} kind="toggle">
            <SegmentedControl
              label={m.pattern}
              size="sm"
              options={(['x', 'y', 'spiral'] as const).map((v) => ({
                value: v,
                label: m.patterns[v],
              }))}
              value={draft.pattern}
              disabled={busy}
              onValueChange={(pattern) => setDraft({ pattern })}
            />
          </Field>
        ) : null}
        {draft.kind === 'drill' ? (
          <Field label={m.method} kind="toggle">
            <SegmentedControl
              label={m.method}
              size="sm"
              options={(['peck', 'helix'] as const).map((v) => ({ value: v, label: m.methods[v] }))}
              value={draft.method}
              disabled={busy}
              onValueChange={(method) => setDraft({ method })}
            />
          </Field>
        ) : null}
        {draft.kind === 'surface' || (draft.kind === 'drill' && draft.method === 'helix') ? (
          <Field label={m.direction} kind="toggle">
            <SegmentedControl
              label={m.direction}
              size="sm"
              options={directions.map((v) => ({ value: v, label: m.directions[v] }))}
              value={direction}
              disabled={busy}
              onValueChange={(d) => setDraft({ direction: d })}
            />
          </Field>
        ) : null}
        {draft.kind === 'line' ? (
          <Checkbox
            label={m.ramp}
            checked={draft.ramp}
            disabled={busy}
            onCheckedChange={(c) => setDraft({ ramp: c === true })}
          />
        ) : null}

        <Field label={m.tool}>
          <Select
            options={[
              ...tools.map((t) => ({ value: t.id, label: t.name })),
              { value: OTHER, label: m.otherTool },
            ]}
            value={tool === undefined ? OTHER : draft.toolId}
            disabled={busy}
            onValueChange={chooseTool}
          />
        </Field>
        <div className={styles['quickCutsGrid']}>
          {tool === undefined
            ? lengthField(m.diameter, 'small', draft.diameter, (diameter) => setDraft({ diameter }))
            : null}
          <NumberField
            label={m.spindle}
            unit="rpm"
            stepKind="rpm"
            onInvalid={onInvalid}
            value={draft.spindle}
            disabled={busy}
            needed
            onChange={(v) => typeFeed('spindle', v)}
          />
          <NumberField
            label={m.feed}
            unit={feedUnit}
            stepKind="feed"
            onInvalid={onInvalid}
            value={draft.feed}
            disabled={busy}
            needed
            onChange={(v) => typeFeed('feed', v)}
          />
          <NumberField
            label={m.plunge}
            unit={feedUnit}
            stepKind="feed"
            onInvalid={onInvalid}
            value={draft.plunge}
            disabled={busy}
            needed
            onChange={(v) => typeFeed('plunge', v)}
          />
          {lengthField(m.safeZ, 'small', draft.safeZ, (safeZ) => setDraft({ safeZ }))}
        </div>
        {tool === undefined ? null : (
          <div className={styles['buttons']}>
            <Field label={m.material}>
              <Select
                options={MATERIAL_CLASSES.map((c) => ({
                  value: c,
                  label: libraryMessages.classes[c],
                }))}
                value={material}
                disabled={busy}
                onValueChange={(chosen) => setDraft({ material: chosen })}
              />
            </Field>
            <Tooltip content={m.suggest} line={runMessages.controlTips.suggest}>
              <Button
                size="sm"
                disabled={busy || suggesting || machine === undefined}
                {...(machine === undefined ? { 'aria-describedby': noMachineId } : {})}
                onClick={() => void suggest()}
              >
                {m.suggest}
              </Button>
            </Tooltip>
            {/* DF1497: no speeds without the machine's spindle limit */}
            {machine === undefined ? (
              <span className={styles['quickCutsFact']} data-no-machine="">
                <StatusChip tone="neutral">{m.noMachine}</StatusChip>
                <Info label={runMessages.about(m.suggest)} align="start">
                  {runTip('quickCuts', m.info.noMachine)}
                </Info>
                <span id={noMachineId} hidden>
                  {m.info.noMachine}
                </span>
              </span>
            ) : null}
          </div>
        )}
      </div>

      <div className={styles['quickCutsSide']}>
        <div className={styles['buttons']}>
          <Button
            disabled={busy || spec === undefined}
            onClick={() => {
              setPreviewed(true)
              setEnded(undefined)
            }}
          >
            {m.preview}
          </Button>
          {busy ? (
            <Button variant="danger" onClick={stop}>
              {m.stop}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={<Icon name="play" />}
              disabled={!canStart}
              {...(why === null ? {} : { 'aria-describedby': reasonId(why) })}
              onClick={() => (serial ? setConfirm(true) : void start())}
            >
              {serial ? m.startReal : m.start}
            </Button>
          )}
        </div>

        {s === undefined || current === undefined ? null : (
          <dl className={`${styles['facts']} ${styles['quickCutsSummary']}`} data-summary="">
            <Fact label={m.summary.cut}>{s.title}</Fact>
            <Fact label={m.summary.program}>
              {m.summary.programValue(s.lines, formatDuration(s.seconds))}
            </Fact>
            <Fact label={m.summary.reach}>
              {m.summary.reachValue(
                fmt(s.extent.x[0]),
                fmt(s.extent.x[1]),
                fmt(s.extent.y[0]),
                fmt(s.extent.y[1]),
                unit,
              )}
            </Fact>
            <Fact label={m.summary.bottom}>{m.summary.bottomValue(fmt(-s.bottom), unit)}</Fact>
            <Fact
              label={m.summary.stock}
              {...(stockThickness === undefined ? { info: m.info.noStock, tone: 'warning' } : {})}
            >
              {stockThickness === undefined
                ? m.summary.unknown
                : m.summary.length(fmt(stockThickness), unit)}
            </Fact>
            <Fact label={m.safeZ}>{m.summary.length(fmt(s.safeZ), unit)}</Fact>
            {current.warnings.map((w) => (
              <Fact
                key={w.rule}
                label={m.summary.warning}
                tone="warning"
                info={w.message}
                data={{ 'data-warning': w.rule }}
              >
                {m.summary.warnings[w.rule] ?? w.rule}
              </Fact>
            ))}
            <Fact
              label={m.summary.travel}
              data={{
                'data-travel':
                  current.findings.length > 0 ? 'finding' : String(current.travelChecked),
              }}
              {...(current.findings.length > 0
                ? { tone: 'danger', info: m.info.finding }
                : current.travelChecked
                  ? { tone: 'success', info: m.info.travelOk }
                  : { tone: 'neutral', info: m.info.travelNotChecked })}
            >
              {current.findings.length > 0
                ? m.summary.outside
                : current.travelChecked
                  ? m.summary.inside
                  : m.summary.notChecked}
            </Fact>
            <Fact
              label={m.summary.workholding}
              data={{ 'data-guard': guard.kind }}
              {...(guard.kind === 'hit' && guardSetup !== undefined
                ? {
                    tone: 'danger',
                    info: m.info.guardHit(
                      contactItem(guardSetup, guard.contact),
                      runMessages.guard.part[guard.contact.part],
                      fmt(guard.contact.work[0]),
                      fmt(guard.contact.work[1]),
                    ),
                  }
                : guard.kind === 'ok'
                  ? { tone: 'success', info: m.info.guardOk }
                  : guard.kind === 'off'
                    ? { tone: 'warning', info: m.info.guardOff }
                    : { tone: 'neutral', info: m.info.guardNone })}
            >
              {guard.kind === 'hit' && guardSetup !== undefined
                ? m.summary.near(contactItem(guardSetup, guard.contact))
                : guard.kind === 'ok'
                  ? m.summary.clear
                  : guard.kind === 'off'
                    ? m.summary.guardOff
                    : m.summary.notChecked}
            </Fact>
          </dl>
        )}
        {checkError === undefined ? null : <ErrorMessage error={checkError} />}
        {busy && progress !== undefined ? (
          <>
            <Progress
              label={m.progress}
              value={progress.done}
              max={progress.total ?? current?.lines.length ?? 1}
              valueText={m.running(progress.done, progress.total ?? 0)}
            />
            {waiting ? (
              <div className={styles['buttons']} data-quick-cut-pause="">
                <span role="status" aria-label={m.paused}>
                  <StatusChip tone="warning">{m.paused}</StatusChip>
                </span>
                <Info label={runMessages.about(m.paused)} align="start">
                  {runTip('quickCuts', m.info.waitPause)}
                </Info>
                <Button size="sm" onClick={continueJob}>
                  {m.continue}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {/* the status: why Start is disabled (its sentence in the (i) and Start's description),
            or Done / Stopped after a run */}
        <ReasonChip
          reasons={reasons}
          status={
            ended === 'done'
              ? { label: m.done, tone: 'success' }
              : ended === 'stopped'
                ? { label: m.stopped, tone: 'warning' }
                : undefined
          }
        />
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={m.confirm.title}
        description={m.confirm.description(draft.spindle)}
        extra={<LaserPowerLine status={status} />}
        confirmLabel={m.confirm.confirm}
        onConfirm={() => void start()}
      />
    </section>
  )
}

/** The unit a panel field counts in: what a bare number means and what the draft keeps. */
const kindOf = (unit: UnitId) => UNITS[unit].kind

/** A committed value as the draft keeps it: a plain number in the field's unit. */
const plainNumber = (q: Quantity, unit: UnitId): string =>
  String(Number((q.canonical / UNITS[unit].factor.toNumber()).toFixed(6)))

/**
 * A field of the panel: the quantity field of the inspectors, with its expressions and its adjust
 * steps under the box (DF1475). Steps are live, typing commits on Enter or when the field is left.
 */
function NumberField({
  label,
  unit,
  stepKind,
  value,
  onChange,
  onInvalid,
  disabled = false,
  placeholder,
  needed = false,
}: {
  label: string
  unit: UnitId
  stepKind: StepKind
  value: string
  onChange: (v: string) => void
  /** The field holds a text that does not read (the cut waits), or no longer does. */
  onInvalid: (field: string, invalid: boolean) => void
  disabled?: boolean
  placeholder?: string
  /** An empty field is marked: the cut does not start without it. */
  needed?: boolean
}): React.JSX.Element {
  const read = num(value)
  // the inspectors keep what was typed ("10 + 20"); the draft keeps the number it stands for
  const [typed, setTyped] = useState<{ readonly source: string; readonly plain: string }>()
  const source = typed?.plain === value ? typed.source : value
  const parsed = quantityFromSource(
    source,
    { kind: kindOf(unit), defaultUnit: unit },
    NO_REFERENCES,
  )
  const quantity =
    read !== undefined && !Number.isNaN(read) && parsed.isOk() ? parsed.unwrap() : undefined
  // a field that goes away takes its bad text with it
  const report = useRef(onInvalid)
  useEffect(() => {
    report.current = onInvalid
  })
  useEffect(() => () => report.current(label, false), [label])
  // DF228 RL6: its own container, so a field half a pane wide puts its label above the input
  // (Field's narrow-container rule) instead of squashing the input beside the label
  return (
    <div className={styles['quickCutsCell']}>
      <QuantityInput
        label={label}
        kind={kindOf(unit)}
        defaultUnit={unit}
        stepKind={stepKind}
        stepKey={`quickCuts.${label}`}
        value={quantity}
        optional
        readOnly={disabled}
        {...(placeholder === undefined || placeholder === '' ? {} : { placeholder })}
        messages={
          needed && quantity === undefined
            ? [{ id: 'unset', severity: 'error', text: m.unset }]
            : []
        }
        onInvalidChange={(invalid) => onInvalid(label, invalid)}
        onCommit={(q) => {
          const plain = q === undefined ? '' : plainNumber(q, unit)
          setTyped(q === undefined ? undefined : { source: q.source, plain })
          onChange(plain)
        }}
      />
    </div>
  )
}

/**
 * A summary row: its label, a short value (a chip when it has a tone) and the explanation behind
 * an (i) (labels, not sentences, DF228 RL4).
 */
export function Fact({
  label,
  children,
  tone,
  info,
  data,
}: {
  label: string
  children: ReactNode
  tone?: ReasonTone
  info?: string
  data?: Readonly<Record<`data-${string}`, string>>
}): React.JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd className={styles['quickCutsFact']} {...data}>
        {tone === undefined ? children : <StatusChip tone={tone}>{children}</StatusChip>}
        {info === undefined ? null : (
          <Info label={runMessages.about(label)} align="start">
            {runTip('quickCuts', info)}
          </Info>
        )}
      </dd>
    </>
  )
}
