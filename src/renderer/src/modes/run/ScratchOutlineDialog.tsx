// Scratch outline (SO4): a shallow witness line cut with the tool in the spindle around the stock
// (the groove `gap` inside its edges) or the part (outside it), to check the stock's position and
// the zero. Run › Probing opens it at the window's end edge (the 3D view stays visible). The loops
// come from core (`scratchLoops`), split at the workholding (`skipKeepOuts`, SO3) while the guard
// is on and trusted, and become a quick cut of kind `outline` at the stock top of the current zero
// (`top = −zeroLevel`: Z = −s − depth); `run.quickCut.check` checks it 0.2 s after a change and the
// Run 3D view draws it (`quickCutPreview`); Scratch starts it (`run.quickCut.start`, confirmed on
// a real machine), Hold/Resume and Stop while it runs, Scratch again after. Feeds: the
// calculator's at the scratch's cut (`scratchEngagement`), capped at the tool's preset
// (`scratchFeeds`). Labels on screen; the sentences under (i)s.
// SO5: from the setup-change prompt (`scratchBack`) the footer's Back to setup change (and Esc)
// reopen it; while a setup change to the run setup is pending the tool in the spindle is the last
// tool of the setup before (`setupChangeTools`, DF208), and a scratch done is noted on its start
// card (`noteScratched`).
// SO6: **Trace first** jogs along the scratch's own paths at the trace height with the spindle off
// (`scratchTraceMoves`, Trace outline's moves; guarded, Stop cancels the jog), and with a stock map
// of the setup **Follow the surface map** (on when the map is complete) sends it with the check and
// the start (`surfaceMap`), so the line keeps its depth on a warped top; the summary's Surface row
// says what it followed, or that there is no map.
// Hardening DF632 (UX audit 2026-12-12 H3): never wider than the dialog: the footer wraps (Stop at
// the start edge, the primary Scratch last), the return button reads "Back" (its name and tip "Back
// to setup change"), Spindle · Feed · Plunge share one row, and the dialog stops below the DRO's
// rows (Dialog's end placement). DF636 (L3): the summary's sizes at their own digits ("100 × 60 mm
// · gap 1 mm") and its coordinates with the minus sign.
// Doc: docs/plans/proposal-scratch-outline.md#the-scratch-dialog, docs/modes/run-quick-cuts.md#scratch-an-outline
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MATERIAL_CLASSES, type MaterialClass } from '../../../../core/library/item'
import type { Tool } from '../../../../core/library/tool'
import type { ProjectDoc } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { goToLimits, machineTopZ, type Vec3 } from '../../../../core/run/goto'
import { defaultTraceHeight } from '../../../../core/run/outline-trace'
import {
  quickCutGuard,
  quickCutProgram,
  type QuickCutContact,
  type QuickCutTool,
} from '../../../../core/run/quick-cuts'
import {
  partScratchProfiles,
  SCRATCH,
  SCRATCH_TOOL_TYPES,
  scratchDepth,
  scratchEngagement,
  scratchFeeds,
  scratchLoops,
  scratchGrooveEdges,
  scratchOutlineSpec,
  scratchToolOf,
  scratchTraceMoves,
  skipKeepOuts,
  type ScratchFeeds,
  type ScratchOutline,
  type PartProfile,
  type ScratchOutlineChoice,
} from '../../../../core/run/scratch-outline'
import type { Region2dPort } from '../../../../core/geometry/2d/port'
import type { RunStatus } from '../../../../core/run/service'
import type { PlanStock, Side } from '../../../../core/run/xy-zero'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { libraryMessages } from '../../messages/library'
import { formatDuration } from '../../messages/plan'
import { runMessages, runTip } from '../../messages/run'
import { useLibraryVersion, useRegion2d, useSettings, useShell } from '../../shell/ShellContext'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  ErrorMessage,
  Field,
  FieldInput,
  Icon,
  Info,
  Progress,
  SegmentedControl,
  Select,
  StatusChip,
  Tooltip,
} from '../../ui'
import { LaserPowerLine } from './LaserHead'
import { follow } from './CheckAlignmentDialog'
import { parseGoToField } from './GoToDialog'
import { useJogControls, useMachineJog } from './JogPad'
import { useMoveGuard } from './MoveGuardFinding'
import { traceGate } from './OutlineTraceDialog'
import { planOnBar, formatLength, isConnected, runGates, withMinus } from './machine-state'
import { holdsCopy } from '../../../../core/run/spindle-tool'
import { setupChangeTools, setupClearance, setupPlacement, setupStock } from './plan-info'
import { cuttingMachine, suggestFeeds } from './cutting-feeds'
import { Fact } from './QuickCutsPanel'
import { surfaceRange as mapRange } from './SurfaceHeatMap'
import { ReasonChip, useReasons } from './ReasonChip'
import { contactItem, guardActive, wcoOf, type JogGuardSetup } from './run-guard'
import { NO_PLAN, useRun, useRunStore, useRunUnits } from './run-store'
import { RunDialogFooter } from './RunStop'
import { followArg, surfaceMapKey } from './SurfaceMapDialog'
import { useRunWorkholding } from './useRunWorkholding'
import styles from './Run.module.css'

const m = runMessages.scratch
/** The Tool select's value for the tool in the spindle (the plan's, Q189) and a typed Ø. */
const SPINDLE = 'spindle'
const OTHER = 'other'
const ZERO_CORNERS: readonly (readonly [Side, Side])[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
]

/** A tool the dialog offers: the quick cut's tool, its first preset, its library item. */
interface ScratchTool {
  readonly id: string
  readonly name: string
  readonly tool: QuickCutTool
  readonly preset?: ScratchFeeds
  /** The library item the calculator reads (`feedsSpeeds.suggest`). */
  readonly libraryId?: string
}

interface RawTool {
  id: string
  name: string
  type: string
  diameter: QuantityDTO
  fluteLength?: QuantityDTO
  cornerRadius?: QuantityDTO
  angle?: QuantityDTO
  tipDiameter?: QuantityDTO
  taperAngle?: QuantityDTO
  presets?: { spindleSpeed: QuantityDTO; feedRate: QuantityDTO; plungeRate: QuantityDTO }[]
}

const canon = (q: QuantityDTO | undefined): number | undefined => {
  if (q === undefined) return undefined
  const r = Quantity.fromDTO(q)
  return r.isOk() ? r.unwrap().canonical : undefined
}
const opt = <K extends string>(k: K, v: number | undefined): Partial<Record<K, number>> =>
  (v === undefined ? {} : { [k]: v }) as Partial<Record<K, number>>

function presetOf(
  p:
    | {
        spindleSpeed: number | undefined
        feedRate: number | undefined
        plungeRate: number | undefined
      }
    | undefined,
): ScratchFeeds | undefined {
  if (p === undefined) return undefined
  const { spindleSpeed, feedRate, plungeRate } = p
  return spindleSpeed !== undefined && feedRate !== undefined && plungeRate !== undefined
    ? { spindleSpeed, feedRate, plungeRate }
    : undefined
}

function libraryScratchTool(t: RawTool): ScratchTool | undefined {
  const type = SCRATCH_TOOL_TYPES.find((x) => x === t.type)
  const diameter = canon(t.diameter)
  if (type === undefined || diameter === undefined || !(diameter > 0)) return undefined
  const p = t.presets?.[0]
  const preset = presetOf(
    p && {
      spindleSpeed: canon(p.spindleSpeed),
      feedRate: canon(p.feedRate),
      plungeRate: canon(p.plungeRate),
    },
  )
  return {
    id: t.id,
    name: t.name,
    libraryId: t.id,
    tool: {
      name: t.name.slice(0, 60),
      diameter,
      type,
      ...opt('fluteLength', canon(t.fluteLength)),
      ...opt('cornerRadius', canon(t.cornerRadius)),
      ...opt('angle', canon(t.angle)),
      ...opt('tipDiameter', canon(t.tipDiameter)),
      ...opt('taperAngle', canon(t.taperAngle)),
    },
    ...(preset === undefined ? {} : { preset }),
  }
}

/** The plan's tool in the spindle as a scratch tool (undefined: a drill or another type). */
function planScratchTool(t: Tool, libraryId: string | undefined): ScratchTool | undefined {
  const of = scratchToolOf(t)
  if (of === undefined) return undefined
  return {
    id: SPINDLE,
    name: t.name,
    ...(libraryId === undefined ? {} : { libraryId }),
    ...of,
  }
}

/** The library's tools a scratch can use, re-read on library changes. */
function useScratchTools(): readonly ScratchTool[] {
  const { bridge } = useShell()
  const version = useLibraryVersion()
  const [tools, setTools] = useState<readonly ScratchTool[]>([])
  useEffect(() => {
    let live = true
    void bridge.call('library.tool.list', {}).then((r) => {
      if (!live || !r.ok) return
      const items = (r.value as { items: RawTool[] }).items
      setTools(items.flatMap((t) => libraryScratchTool(t) ?? []))
    })
    return () => {
      live = false
    }
  }, [bridge, version])
  return tools
}

/** What `run.quickCut.check` answers (the fields the dialog shows). */
interface Checked {
  readonly lines: readonly string[]
  readonly summary: {
    readonly bottom: number
    readonly safeZ: number
    readonly lines: number
    readonly seconds: number
    readonly groove?: number
    /** SO6: the stock map followed. */
    readonly surface?: { readonly maxDz: number; readonly range: number; readonly split: number }
  }
  readonly warnings: readonly { readonly rule: string; readonly message: string }[]
  readonly findings: readonly unknown[]
  readonly travelChecked: boolean
}

/**
 * The scratch's loops split at the keep-outs while the guard is on (`guardSetup`), by value (the
 * stock, the tool and the spindle's X/Y as keys); a refusal's message as `err`.
 */
function useScratch(p: {
  readonly stockKey: string
  readonly toolKey: string
  readonly gap: number | undefined
  readonly depth: number | undefined
  readonly outline: ScratchOutlineChoice
  readonly profiles: readonly PartProfile[]
  readonly port: Region2dPort | undefined
  readonly spindleKey: string
  readonly guardSetup: JogGuardSetup | undefined
}): { ok: ScratchOutline } | { err: string } | undefined {
  const { stockKey, toolKey, gap, depth, outline, profiles, port, spindleKey, guardSetup } = p
  return useMemo(() => {
    if (stockKey === '' || toolKey === '' || gap === undefined || depth === undefined)
      return undefined
    const tool = JSON.parse(toolKey) as QuickCutTool
    const loops = scratchLoops(
      {
        outline,
        stock: JSON.parse(stockKey) as Pick<PlanStock, 'length' | 'width' | 'zero'>,
        profiles,
        tool,
        gap,
        depth,
        ...(spindleKey === ''
          ? {}
          : { spindle: spindleKey.split(',').map(Number) as [number, number] }),
      },
      port,
    )
    if (loops.isErr())
      return { err: loops.unwrapErr().issues?.[0]?.message ?? loops.unwrapErr().message }
    if (guardSetup === undefined) return { ok: loops.unwrap() }
    const split = skipKeepOuts(loops.unwrap(), {
      envelope: guardSetup.setup.envelope.map((e) =>
        e.part === 'tool' ? { ...e, radius: Math.max(e.radius, tool.diameter / 2) } : e,
      ),
      prisms: guardSetup.setup.prisms,
      margin: guardSetup.setup.margin,
      names: guardSetup.names,
      offset: guardSetup.zero,
    })
    return split.isErr()
      ? { err: split.unwrapErr().issues?.[0]?.message ?? split.unwrapErr().message }
      : { ok: split.unwrap() }
  }, [stockKey, toolKey, gap, depth, outline, profiles, port, spindleKey, guardSetup])
}

/** Mounted with the run dialogs; open while the run store's `scratchOpen` is set. */
export function ScratchOutlineDialog({
  doc,
}: {
  doc: ProjectDoc | undefined
}): React.JSX.Element | null {
  const open = useRun((s) => s.scratchOpen)
  return open ? <ScratchOpen doc={doc} /> : null
}

/** "the stock is too small …" as a sentence. */
const sentence = (t: string) =>
  `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`

function ScratchOpen({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const { bridge } = useShell()
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const chosenMachine = useRun((s) => s.machineId)
  const guardSetup = useRun((s) => s.guardSetup)
  const guardOff = useRun((s) => s.guardOff)
  // SO5: opened from the setup-change prompt, and the setup change still pending
  const back = useRun((s) => s.scratchBack)
  const setupChange = useRun((s) => s.setupChange)
  const units = useRunUnits(doc)
  const unit = runMessages.dro.units[units]
  const feedUnit = units === 'inch' ? 'in/min' : 'mm/min'
  const wh = useRunWorkholding()
  const machine = cuttingMachine(wh?.plan.dto, chosenMachine)
  const port = useRegion2d()
  const library = useScratchTools()

  const f = (mm: number) => formatLength(mm, units)
  const toUnit = (mm: number) => (units === 'inch' ? mm / 25.4 : mm)
  const short = (mm: number) => String(Number(toUnit(mm).toFixed(units === 'inch' ? 4 : 3)))
  // DF636: a coordinate read-out ("−0.100"); a size at its own digits ("100", "0.5")
  const coord = (mm: number) => withMinus(f(mm))
  const size = (mm: number) => withMinus(short(mm))

  // ── The stock: the plan setup's, or typed (Check alignment's plan-less fields) ─────────────
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const planStock = setupStock(
    plan === undefined ? undefined : setupPlacement(plan, setupId, units),
  )
  const [sizeTexts, setSizeTexts] = useState<readonly [string, string]>(() => [
    formatLength(100, units),
    formatLength(100, units),
  ])
  const [zeroAt, setZeroAt] = useState('-1,-1')
  const entered = sizeTexts.map((t) => parseGoToField(t, units))
  const stock: Pick<PlanStock, 'length' | 'width' | 'zero'> | undefined =
    planStock ??
    (entered.every((v) => v !== undefined && v > 0)
      ? (() => {
          const [l, w] = entered as [number, number]
          const [sx, sy] = zeroAt.split(',').map(Number) as [number, number]
          return { length: l, width: w, zero: [sx < 0 ? 0 : l, sy < 0 ? 0 : w] as const }
        })()
      : undefined)

  // ── The part outline (the through outside profiles still to cut) ─────────────────────────
  const profiles = useMemo(
    () =>
      wh === undefined || port === undefined ? [] : partScratchProfiles(wh.plan, wh.setup, port),
    [wh, port],
  )
  const hasPart = profiles.some((p) => !p.cut)
  // DF649: why Part and Both wait, as a chip beside them and the disabled segments' description
  const noPartId = `${useId()}-no-part`
  const noMachineId = `${useId()}-no-machine`

  // ── The fields ──────────────────────────────────────────────────────────────────────────────
  const [outline, setOutline] = useState<ScratchOutlineChoice>('stock')
  // 1 mm, or 0.04 in in an inch Run unit (proposal § The outline)
  const [gapText, setGapText] = useState(() => (units === 'inch' ? '0.04' : String(SCRATCH.gap)))
  const [depthText, setDepthText] = useState(() => short(scratchDepth(units)))
  const gap = parseGoToField(gapText, units)
  const depth = parseGoToField(depthText, units)

  // the tool in the spindle (Q189: the plan's), the library's, or a typed Ø; none chosen: no
  // default (SOQ5, the offset depends on the Ø)
  // SO5: at a setup change to this setup, the last tool of the setup before (DF208)
  const changing = wh !== undefined && setupChange === wh.setup.id
  const spindleToolId = useMemo(() => {
    if (wh === undefined) return undefined
    return changing
      ? setupChangeTools(wh.plan.dto, wh.setup.id).inSpindle?.id
      : [...wh.plan.tools].find(([, t]) => t === wh.tool?.tool)?.[0]
  }, [wh, changing])
  const spindleTool = useMemo(() => {
    if (wh === undefined) return undefined
    const key = spindleToolId
    const t = key === undefined ? undefined : wh.plan.tools.get(key)
    if (t === undefined) return undefined
    const libraryId = wh.plan.dto.snapshots.find((s) => s.id === key)?.libraryItemId
    return planScratchTool(t, libraryId)
  }, [wh, spindleToolId])
  const tools = useMemo(
    () => [...(spindleTool === undefined ? [] : [spindleTool]), ...library],
    [spindleTool, library],
  )
  const [toolId, setToolId] = useState<string>(() => (spindleTool === undefined ? '' : SPINDLE))
  const [diaText, setDiaText] = useState('')
  const chosen = tools.find((t) => t.id === toolId)
  // DF712: scratched with the tool main knows is in: it still knows it afterwards
  const copy = wh?.plan.dto.snapshots.find((s) => s.id === spindleToolId)
  const known = status.toolInSpindle
  const heldKey =
    toolId === SPINDLE && copy !== undefined && known !== undefined && holdsCopy(known, copy)
      ? known.tool?.key
      : undefined
  const typedD = toolId === OTHER ? parseGoToField(diaText, units) : undefined
  const tool: QuickCutTool | undefined =
    chosen?.tool ?? (typedD !== undefined && typedD > 0 ? { diameter: typedD } : undefined)
  const [material, setMaterial] = useState<MaterialClass>(
    () => wh?.plan.stock.material.class ?? 'softwood',
  )
  const [feeds, setFeeds] = useState<{ spindle: string; feed: string; plunge: string }>({
    spindle: '',
    feed: '',
    plunge: '',
  })
  const [suggesting, setSuggesting] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>()

  const fill = (v: ScratchFeeds) =>
    setFeeds({
      spindle: String(Math.round(v.spindleSpeed)),
      feed: short(v.feedRate),
      plunge: short(v.plungeRate),
    })
  /** The preset's feeds at once, then the calculator's at the scratch's cut capped at them. */
  const suggest = async (t: ScratchTool | undefined) => {
    if (t === undefined) return
    if (t.preset !== undefined) fill(t.preset)
    // DF1497: without a machine the calculator knows no spindle limit
    if (t.libraryId === undefined || machine === undefined || depth === undefined || !(depth > 0))
      return
    const { engagement, locked } = scratchEngagement(t.tool, depth)
    setSuggesting(true)
    const r = await suggestFeeds(bridge, {
      toolId: t.libraryId,
      materialClass: material,
      engagement,
      locked,
      machine,
    })
    setSuggesting(false)
    if (r.isErr()) return
    const s = r.unwrap()
    const suggested =
      s.spindleSpeed === null || s.feedRate === null || s.plungeRate === null
        ? undefined
        : {
            spindleSpeed: s.spindleSpeed.value,
            feedRate: s.feedRate.value,
            plungeRate: s.plungeRate.value,
          }
    const v = scratchFeeds({ preset: t.preset, suggested })
    if (v !== undefined) fill(v)
  }
  // the feeds of the tool first shown (the spindle's), once its library copy is known
  const filled = useRef(false)
  useEffect(() => {
    if (filled.current || chosen === undefined) return
    filled.current = true
    void suggest(chosen)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the first tool
  }, [chosen])
  const chooseTool = (id: string) => {
    setToolId(id)
    filled.current = true
    void suggest(tools.find((t) => t.id === id))
  }

  const k = units === 'inch' ? 25.4 : 1
  const numOf = (t: string) => (t.trim() === '' ? undefined : Number(t))
  const spindleSpeed = numOf(feeds.spindle)
  const feedRate = numOf(feeds.feed)
  const plungeRate = numOf(feeds.plunge)
  const feedsOk = [spindleSpeed, feedRate, plungeRate].every(
    (v) => v !== undefined && Number.isFinite(v) && v > 0,
  )

  // ── The loops, the keep-outs, the spec ─────────────────────────────────────────────────────
  const connected = isConnected(status)
  const homed = connected && status.homed
  const spindleAt: [number, number] | undefined = connected
    ? [Math.round(status.wpos[0] * 10) / 10, Math.round(status.wpos[1] * 10) / 10]
    : undefined
  const guarded = guardActive(status, guardSetup, guardOff)
  const top = -(status.zeroLevel ?? 0)
  const clearance = plan === undefined ? undefined : setupClearance(plan, setupId)
  const spindleKey = spindleAt?.join(',') ?? ''
  // SO6: the setup's stock map (SOQ8), followed while ticked; ticked at first when it is complete
  const surfaceMaps = useSettings((st) => st.settings.surfaceMaps)
  const maxRange = useSettings((st) => st.settings.surfaceMapMaxRange)
  const mapRecord =
    wh === undefined || planId === undefined || planId === NO_PLAN
      ? undefined
      : (surfaceMaps[surfaceMapKey(planId, wh.setup.id)] ?? undefined)
  const mapComplete =
    mapRecord !== undefined &&
    mapRecord.z.every((v, i) => v !== null || mapRecord.skipped?.includes(i) === true)
  const [followMap, setFollowMap] = useState<boolean | undefined>(undefined)
  const following = mapRecord !== undefined && (followMap ?? mapComplete)
  // by value: the stock, the tool and the spindle's position as keys
  const stockKey = stock === undefined ? '' : JSON.stringify(stock)
  const toolKey = tool === undefined ? '' : JSON.stringify(tool)
  const scratch = useScratch({
    stockKey,
    toolKey,
    gap,
    depth,
    outline,
    profiles,
    port,
    spindleKey,
    guardSetup: guarded ? guardSetup : undefined,
  })
  const done = scratch !== undefined && 'ok' in scratch ? scratch.ok : undefined
  const spec =
    done === undefined || tool === undefined || !feedsOk
      ? undefined
      : scratchOutlineSpec(
          done,
          tool,
          { spindleSpeed: spindleSpeed!, feedRate: feedRate! * k, plungeRate: plungeRate! * k },
          clearance,
          top,
        )
  const stockThickness = wh?.holding.stock.thickness
  const args =
    spec === undefined
      ? undefined
      : {
          cut: spec,
          ...(stockThickness === undefined ? {} : { stockThickness }),
          ...(following ? { surfaceMap: followArg(mapRecord, maxRange) } : {}),
        }
  const key = JSON.stringify(args ?? null)

  // ── The check (0.2 s after a change) and the preview in the 3D view ────────────────────────
  const [checked, setChecked] = useState<{ key: string; value: Checked } | undefined>()
  const [checkError, setCheckError] = useState<AppErrorData | undefined>()
  const [jobId, setJobId] = useState<string | undefined>()
  const [progress, setProgress] = useState<{ done: number; total?: number } | undefined>()
  const [ended, setEnded] = useState<'done' | 'stopped' | undefined>()
  const [confirm, setConfirm] = useState(false)
  const busy = jobId !== undefined
  const runEpoch = useRef(0)
  const clearPreview = () => {
    store.getState().setQuickCutPreview(undefined)
    store.getState().setScratchPreview(undefined)
  }
  const zeroKey = status.workZero.join(',')
  useEffect(() => {
    if (args === undefined || busy) {
      if (!busy) clearPreview()
      return
    }
    let live = true
    const epoch = runEpoch.current
    const timer = setTimeout(() => {
      void bridge.call('run.quickCut.check', args).then((r) => {
        if (!live || epoch !== runEpoch.current) return
        if (!r.ok) {
          setCheckError(r.error)
          setChecked(undefined)
          clearPreview()
          return
        }
        const value = r.value as Checked
        setCheckError(undefined)
        setChecked({ key, value })
        store.getState().setQuickCutPreview(value.lines)
        // SO5: the groove's edges and the start on the stock top
        const paths = args.cut.paths
        const start = paths[0]?.points[0]
        // DF630: a 2D-library trap shows no groove rather than part of it
        const grooves =
          port === undefined || value.summary.groove === undefined
            ? undefined
            : scratchGrooveEdges(paths, value.summary.groove, port)
        const edges = grooves?.isOk() === true ? grooves.unwrap() : undefined
        store
          .getState()
          .setScratchPreview(
            edges === undefined || start === undefined
              ? undefined
              : { edges, start: [start[0], start[1]] },
          )
      })
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `args` by value: its key
  }, [bridge, key, busy, homed, zeroKey, store, port])
  useEffect(
    () => () => {
      store.getState().setQuickCutPreview(undefined)
      store.getState().setScratchPreview(undefined)
    },
    [store],
  )

  // the job's progress while it runs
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

  // the workholding guard on the whole program (the rapids over a skipped item included)
  const guard = useMemo(():
    { kind: 'none' | 'off' | 'ok' } | { kind: 'hit'; contact: QuickCutContact } => {
    if (spec === undefined) return { kind: 'none' }
    if (guardOff && guardSetup !== undefined) return { kind: 'off' }
    if (!guarded) return { kind: 'none' }
    const built = quickCutProgram(spec, {
      generator: '',
      topZ: machineTopZ(status.envelope) - status.workZero[2],
    })
    if (built.isErr()) return { kind: 'none' }
    const g = guardSetup!
    const envelope = g.setup.envelope.map((s) =>
      s.part === 'tool' ? { ...s, radius: Math.max(s.radius, spec.tool.diameter / 2) } : s,
    )
    const contact = quickCutGuard(
      built.unwrap().path,
      { envelope, prisms: g.setup.prisms, margin: g.setup.margin },
      [g.zero[0], g.zero[1], status.zeroLevel ?? 0],
    )
    return contact === undefined ? { kind: 'ok' } : { kind: 'hit', contact }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the position does not matter, the zero does
  }, [spec, guardSetup, guardOff, guarded, zeroKey, status.zeroLevel])

  // ── Trace first (SO6, SOQ12): the scratch's paths at the trace height, spindle off ─────────
  const controls = useJogControls(doc)
  const machineJog = useMachineJog(doc)
  const jogFeed = {
    xy: controls.feed,
    z: machineJog.maxZ === undefined ? controls.feed : Math.min(controls.feed, machineJog.maxZ),
  }
  const traceHeight = defaultTraceHeight(clearance)
  const traceOf = (st: RunStatus) =>
    done === undefined
      ? undefined
      : scratchTraceMoves(done.loops, {
          from: [st.mpos[0], st.mpos[1], st.mpos[2]],
          wco: wcoOf(st),
          zeroLevel: st.zeroLevel,
          height: traceHeight,
          top: machineTopZ(goToLimits(st)),
          envelope: goToLimits(st),
        })
  const [trace, setTrace] = useState<'moving' | 'done' | 'stopped' | undefined>()
  const tracing = trace === 'moving'
  const planned = connected && homed ? traceOf(status) : undefined
  const traceSteps = planned?.isOk() === true ? planned.unwrap() : undefined
  const here: Vec3 = [status.mpos[0], status.mpos[1], status.mpos[2]]
  const traceGuard = useMoveGuard(here, tracing ? [] : (traceSteps?.map((st) => st.to) ?? []))
  const abort = useRef(false)
  useEffect(
    () => () => {
      abort.current = true
    },
    [],
  )
  // a new scratch (another outline, tool or gap) forgets the last trace
  const traceKey = JSON.stringify(done?.loops.map((l) => [l.points[0], l.points.length]) ?? null)
  const [tracedKey, setTracedKey] = useState(traceKey)
  const traceEnded = tracing || tracedKey === traceKey ? trace : undefined

  // ── Gates ───────────────────────────────────────────────────────────────────────────────────
  const gates = runGates(status, { planChosen: true, roundBar: planOnBar(doc, planId) })
  const current = checked?.key === key ? checked.value : undefined
  const badText = [gapText, depthText, diaText, ...sizeTexts].some(
    (t) => t.trim() !== '' && parseGoToField(t, units) === undefined,
  )
  const badFeeds = [feeds.spindle, feeds.feed, feeds.plunge].some(
    (t) => t.trim() !== '' && !Number.isFinite(Number(t)),
  )
  const refused = scratch !== undefined && 'err' in scratch ? sentence(scratch.err) : undefined
  const why = busy
    ? m.why.running
    : tracing
      ? m.why.tracing
      : tool === undefined
        ? m.why.noTool
        : stock === undefined
          ? m.why.noStock
          : badText || badFeeds || gap === undefined || depth === undefined
            ? m.why.invalid
            : [feeds.spindle, feeds.feed, feeds.plunge].some((t) => t.trim() === '')
              ? m.why.noFeeds
              : !feedsOk
                ? m.why.invalid
                : (refused ??
                  (!connected
                    ? runMessages.why.notConnected
                    : (gates.start ??
                      (status.workZero.every((v) => v === 0)
                        ? m.why.zeroUnset
                        : status.zeroLevelUnknown === true
                          ? runMessages.why.zeroLevelUnknown
                          : current === undefined
                            ? m.why.checking
                            : current.findings.length > 0 ||
                                !current.travelChecked ||
                                guard.kind === 'hit'
                              ? m.why.fixFirst
                              : null))))
  const canStart = why === null && current !== undefined && args !== undefined
  const traceWhy = busy
    ? m.why.running
    : tracing
      ? null
      : done === undefined
        ? (refused ?? (tool === undefined ? m.why.noTool : m.why.invalid))
        : (traceGate(status, planOnBar(doc, planId)) ??
          (planned?.isErr() === true
            ? sentence(planned.unwrapErr().message)
            : traceGuard.finding !== undefined
              ? m.why.traceGuard(traceGuard.finding.item)
              : null))
  const { reasons, reasonId } = useReasons([why])
  const traceReasons = useReasons([traceWhy])
  const serial = connected && status.connection.target === 'serial'

  // ── Scratch, Hold/Resume, Stop ──────────────────────────────────────────────────────────────
  const start = async () => {
    if (!canStart || args === undefined || current === undefined) return
    runEpoch.current++
    setError(undefined)
    setEnded(undefined)
    setTrace(undefined)
    const r = await bridge.call('run.quickCut.start', {
      ...args,
      ...(heldKey === undefined ? {} : { toolKey: heldKey }),
    })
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
      if (outcome?.ok === true) {
        setEnded('done')
        // SO5: the setup change's start card notes it; DF649: Run › Probing too
        store.getState().noteScratched(wh?.setup.id)
      } else if (outcome?.error !== undefined) {
        if (outcome.error.code === 'op.aborted' || outcome.error.code === 'machine.reset')
          setEnded('stopped')
        else setError(outcome.error)
      }
    } finally {
      runEpoch.current++
      setJobId(undefined)
      setProgress(undefined)
      setChecked(undefined)
    }
  }
  const held = busy && status.state.startsWith('Hold')
  const hold = () => {
    if (jobId !== undefined) void bridge.call(held ? 'job.resume' : 'job.pause', { jobId })
  }
  const stop = () => {
    if (jobId !== undefined) void bridge.call('job.abort', { jobId })
  }
  const runTrace = async () => {
    if (traceWhy !== null) return
    // from the live position: the machine may have moved since the last render
    const r = traceOf(store.getState().status)
    if (r === undefined || r.isErr() || r.unwrap().length === 0) return
    const todo = r.unwrap()
    abort.current = false
    setEnded(undefined)
    setTracedKey(traceKey)
    setTrace('moving')
    const sent = await store
      .getState()
      .moveTo(todo.map((x) => ({ to: x.to, feed: x.axis === 'z' ? jogFeed.z : jogFeed.xy })))
    const arrived = sent && (await follow(store, todo, abort))
    if (abort.current) return
    setTrace(arrived ? 'done' : 'stopped')
  }
  const stopTrace = () => {
    void store.getState().jogCancel()
  }
  const close = () => {
    if (busy) return
    if (tracing) {
      abort.current = true
      void store.getState().jogCancel()
    }
    if (back) store.getState().backToSetupChange()
    else store.getState().setScratchOpen(false)
  }

  // ── Texts ───────────────────────────────────────────────────────────────────────────────────
  const s = current?.summary
  const groove = s?.groove
  const first = spec?.paths[0]?.points[0]
  const toolName = chosen?.name ?? (tool === undefined ? '' : `${f(tool.diameter)} ${unit}`)
  const outlineValue =
    done === undefined || gap === undefined
      ? ''
      : outline === 'stock' && stock !== undefined
        ? m.summary.stockValue(size(stock.length), size(stock.width), size(gap), unit)
        : outline === 'part'
          ? m.summary.partValue(done.loops.length, size(gap), unit)
          : m.summary.bothValue(done.loops.length, size(gap), unit)
  const notes = done?.notes ?? []

  return (
    <Dialog
      open
      placement="end"
      onOpenChange={(o) => (o ? undefined : close())}
      title={m.title}
      description={m.description}
      hideDescription
      footer={
        <RunDialogFooter>
          {back ? (
            <Tooltip content={m.backTo}>
              <Button disabled={busy} aria-label={m.backTo} onClick={close}>
                {m.back}
              </Button>
            </Tooltip>
          ) : (
            <Button disabled={busy} onClick={close}>
              {m.close}
            </Button>
          )}
          {busy ? null : tracing ? (
            <Button variant="danger" onClick={stopTrace}>
              {m.stopTrace}
            </Button>
          ) : (
            <Button
              icon={<Icon name="jog" />}
              disabled={traceWhy !== null}
              {...(traceWhy === null
                ? {}
                : { 'aria-describedby': traceReasons.reasonId(traceWhy) })}
              onClick={() => void runTrace()}
            >
              {m.trace}
            </Button>
          )}
          {busy ? (
            <>
              <Button onClick={hold}>{held ? m.resume : m.hold}</Button>
              <Button variant="danger" onClick={stop}>
                {m.stop}
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              icon={<Icon name="play" />}
              disabled={!canStart}
              {...(why === null ? {} : { 'aria-describedby': reasonId(why) })}
              onClick={() => (serial ? setConfirm(true) : void start())}
            >
              {ended === 'done' ? m.again : serial ? m.scratchReal : m.scratch}
            </Button>
          )}
        </RunDialogFooter>
      }
    >
      <div className={styles['xyZero']} data-scratch-outline="">
        <div className={styles['quickCutsKind']}>
          <SegmentedControl<ScratchOutlineChoice>
            label={m.outline}
            size="sm"
            options={(['stock', 'part', 'both'] as const).map((v) => ({
              value: v,
              label: m.outlines[v],
              ...(v !== 'stock' && !hasPart ? { disabled: true, describedBy: noPartId } : {}),
            }))}
            value={outline}
            disabled={busy}
            onValueChange={setOutline}
          />
          {hasPart ? null : (
            <>
              <StatusChip tone="neutral">{m.noPart}</StatusChip>
              <span id={noPartId} hidden>
                {m.info.noPart}
              </span>
            </>
          )}
          <Info label={runMessages.about(m.title)} align="start" testId="scratch-info">
            {runTip('quickCuts', hasPart ? m.info.about : `${m.info.about} ${m.info.noPart}`)}
          </Info>
        </div>
        {planStock === undefined ? (
          <>
            <div className={styles['quickCutsGrid']}>
              {([m.length, m.width] as const).map((label, i) => (
                <div key={label} className={styles['quickCutsCell']}>
                  <Field label={label}>
                    <FieldInput
                      unit={unit}
                      inputMode="decimal"
                      value={sizeTexts[i]}
                      readOnly={busy}
                      onChange={(e) =>
                        setSizeTexts(
                          i === 0 ? [e.target.value, sizeTexts[1]] : [sizeTexts[0], e.target.value],
                        )
                      }
                    />
                  </Field>
                </div>
              ))}
            </div>
            <SegmentedControl<string>
              label={m.zeroAt}
              size="sm"
              options={ZERO_CORNERS.map((c) => ({
                value: `${c[0]},${c[1]}`,
                label: runMessages.checkAlign.zeroCorners[`${c[0]},${c[1]}`]!,
              }))}
              value={zeroAt}
              onValueChange={setZeroAt}
              disabled={busy}
            />
          </>
        ) : null}
        <div className={styles['quickCutsGrid']}>
          <div className={styles['quickCutsCell']}>
            <Field label={m.gap} info={runTip('quickCuts', m.info.gap)}>
              <FieldInput
                unit={unit}
                inputMode="decimal"
                value={gapText}
                readOnly={busy}
                onChange={(e) => setGapText(e.target.value)}
              />
            </Field>
          </div>
          <div className={styles['quickCutsCell']}>
            <Field label={m.depth} info={runTip('quickCuts', m.info.depth)}>
              <FieldInput
                unit={unit}
                inputMode="decimal"
                value={depthText}
                readOnly={busy}
                onChange={(e) => setDepthText(e.target.value)}
              />
            </Field>
          </div>
        </div>
        <Field label={m.tool} info={runTip('quickCuts', m.info.tool)}>
          <Select
            options={[
              ...tools.map((t) => ({
                value: t.id,
                label: t.id === SPINDLE ? m.inSpindle(t.name) : t.name,
              })),
              { value: OTHER, label: m.otherTool },
            ]}
            {...(toolId === '' ? {} : { value: toolId })}
            placeholder={m.chooseTool}
            disabled={busy}
            onValueChange={chooseTool}
          />
        </Field>
        {/* DF632: Spindle · Feed · Plunge on one row (a typed Ø: two rows of two) */}
        <div className={styles['quickCutsGrid']} data-cols={toolId === OTHER ? undefined : 3}>
          {toolId === OTHER ? (
            <div className={styles['quickCutsCell']}>
              <Field label={m.diameter}>
                <FieldInput
                  unit={unit}
                  inputMode="decimal"
                  value={diaText}
                  readOnly={busy}
                  onChange={(e) => setDiaText(e.target.value)}
                />
              </Field>
            </div>
          ) : null}
          {(
            [
              ['spindle', m.spindle, undefined],
              ['feed', m.feed, feedUnit],
              ['plunge', m.plunge, feedUnit],
            ] as const
          ).map(([name, label, u]) => (
            <div key={name} className={styles['quickCutsCell']}>
              <Field
                label={label}
                messages={
                  feeds[name].trim() === '' || Number.isFinite(Number(feeds[name]))
                    ? []
                    : [{ id: 'invalid', severity: 'error', text: m.invalid }]
                }
              >
                <FieldInput
                  {...(u === undefined ? {} : { unit: u })}
                  inputMode="decimal"
                  value={feeds[name]}
                  readOnly={busy}
                  onChange={(e) => setFeeds({ ...feeds, [name]: e.target.value })}
                />
              </Field>
            </div>
          ))}
        </div>
        {chosen?.libraryId === undefined ? null : (
          <div className={styles['buttons']}>
            <Field label={m.material}>
              <Select
                options={MATERIAL_CLASSES.map((c) => ({
                  value: c,
                  label: libraryMessages.classes[c],
                }))}
                value={material}
                disabled={busy}
                onValueChange={setMaterial}
              />
            </Field>
            <Button
              size="sm"
              disabled={busy || suggesting || machine === undefined}
              {...(machine === undefined ? { 'aria-describedby': noMachineId } : {})}
              onClick={() => void suggest(chosen)}
            >
              {m.suggest}
            </Button>
            <Info label={runMessages.about(m.suggest)} align="start">
              {runTip(
                'quickCuts',
                machine === undefined ? runMessages.quickCuts.info.noMachine : m.info.feeds,
              )}
            </Info>
            {/* DF1509: no machine, no limit to keep to: the feeds are the user's (or the preset's) */}
            {machine === undefined ? (
              <span className={styles['quickCutsFact']} data-no-machine="">
                <StatusChip tone="neutral">{runMessages.quickCuts.noMachine}</StatusChip>
                <span id={noMachineId} hidden>
                  {runMessages.quickCuts.info.noMachine}
                </span>
              </span>
            ) : null}
          </div>
        )}

        {mapRecord === undefined ? null : (
          <div className={styles['buttons']}>
            <Checkbox
              label={m.followMap}
              checked={following}
              disabled={busy || tracing}
              onCheckedChange={(c) => setFollowMap(c === true)}
            />
            <Info label={runMessages.about(m.followMap)} align="start">
              {runTip(
                'quickCuts',
                m.info.followMap(
                  new Date(mapRecord.date).toLocaleDateString(),
                  f(mapRange(mapRecord.z)),
                  unit,
                ),
              )}
            </Info>
          </div>
        )}
        {s === undefined || current === undefined ? null : (
          <dl className={`${styles['facts']} ${styles['quickCutsSummary']}`} data-summary="">
            <Fact label={m.summary.outline}>{outlineValue}</Fact>
            {groove === undefined ? null : (
              <Fact label={m.summary.groove} info={m.info.groove(size(groove), unit)}>
                {m.summary.length(size(groove), unit)}
              </Fact>
            )}
            <Fact label={m.summary.program}>
              {runMessages.quickCuts.summary.programValue(s.lines, formatDuration(s.seconds))}
            </Fact>
            <Fact label={m.summary.bottom}>{m.summary.bottomValue(coord(s.bottom), unit)}</Fact>
            {Math.abs(top) < 1e-9 ? null : (
              <Fact
                label={m.summary.zRef}
                tone="warning"
                info={m.info.zBelow(f(top), f(s.bottom), unit)}
                data={{ 'data-zref': String(top) }}
              >
                {m.summary.zBelow}
              </Fact>
            )}
            <Fact label={m.summary.safeZ}>{m.summary.length(coord(s.safeZ), unit)}</Fact>
            {wh === undefined ? null : s.surface !== undefined ? (
              <Fact
                label={m.summary.surface}
                tone="success"
                info={m.info.followed(f(s.surface.maxDz), f(s.surface.range), unit)}
                data={{ 'data-surface': 'followed' }}
              >
                {m.summary.surfaceValue(f(s.surface.maxDz), unit)}
              </Fact>
            ) : (
              <Fact
                label={m.summary.surface}
                tone={mapRecord === undefined ? 'neutral' : 'warning'}
                info={mapRecord === undefined ? m.info.noMap : m.info.notFollowed}
                data={{ 'data-surface': mapRecord === undefined ? 'none' : 'off' }}
              >
                {mapRecord === undefined ? m.summary.noMap : m.summary.notFollowed}
              </Fact>
            )}
            {first === undefined ? null : (
              <Fact label={m.summary.start} info={m.info.start}>
                {m.summary.startValue(coord(first[0]), coord(first[1]), unit)}
              </Fact>
            )}
            {notes.map((n, i) =>
              n.rule === 'skipped' ? (
                <Fact
                  key={`${n.rule}-${i}`}
                  label={m.summary.skip}
                  tone="warning"
                  info={m.info.skip(n.message)}
                  data={{ 'data-note': n.rule }}
                >
                  {m.summary.skipValue(String(n.params['item']))}
                </Fact>
              ) : (
                <Fact
                  key={`${n.rule}-${i}`}
                  label={m.summary.note}
                  tone="neutral"
                  info={n.message}
                  data={{ 'data-note': n.rule }}
                >
                  {m.summary.notes[n.rule] ?? n.rule}
                </Fact>
              ),
            )}
            {current.warnings.map((w) => (
              <Fact
                key={w.rule}
                label={runMessages.quickCuts.summary.warning}
                tone="warning"
                info={w.message}
                data={{ 'data-warning': w.rule }}
              >
                {runMessages.quickCuts.summary.warnings[w.rule] ?? w.rule}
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
                ? runMessages.quickCuts.summary.outside
                : current.travelChecked
                  ? runMessages.quickCuts.summary.inside
                  : runMessages.quickCuts.summary.notChecked}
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
                      f(guard.contact.work[0]),
                      f(guard.contact.work[1]),
                    ),
                  }
                : guard.kind === 'ok'
                  ? { tone: 'success', info: m.info.guardOk }
                  : guard.kind === 'off'
                    ? { tone: 'warning', info: m.info.guardOff }
                    : { tone: 'neutral', info: m.info.guardNone })}
            >
              {guard.kind === 'hit' && guardSetup !== undefined
                ? runMessages.quickCuts.summary.near(contactItem(guardSetup, guard.contact))
                : guard.kind === 'ok'
                  ? runMessages.quickCuts.summary.clear
                  : guard.kind === 'off'
                    ? runMessages.quickCuts.summary.guardOff
                    : runMessages.quickCuts.summary.notChecked}
            </Fact>
          </dl>
        )}
        {checkError === undefined ? null : <ErrorMessage error={checkError} />}
        {busy && progress !== undefined ? (
          <Progress
            label={m.progress}
            value={progress.done}
            max={progress.total ?? current?.lines.length ?? 1}
            valueText={m.running(progress.done, progress.total ?? 0)}
          />
        ) : null}
        <ReasonChip
          reasons={reasons}
          {...(ended === 'done' ? { next: m.info.done } : {})}
          status={
            held
              ? { label: m.held, tone: 'warning' }
              : ended === 'done'
                ? { label: m.done, tone: 'success' }
                : ended === 'stopped'
                  ? { label: m.stopped, tone: 'warning' }
                  : traceEnded === 'moving'
                    ? { label: m.tracing, tone: 'busy' }
                    : traceEnded === 'done'
                      ? { label: m.traced, tone: 'success' }
                      : traceEnded === 'stopped'
                        ? { label: m.traceStopped, tone: 'warning' }
                        : undefined
          }
        />
        {traceReasons.reasons.map((r) => (
          <span key={r.id} id={r.id} hidden>
            {r.text}
          </span>
        ))}
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={m.confirm.title}
        description={m.confirm.description(
          feeds.spindle,
          depth === undefined ? depthText : f(depth),
          unit,
          toolName,
        )}
        extra={<LaserPowerLine status={status} />}
        confirmLabel={m.confirm.confirm}
        onConfirm={() => void start()}
      />
    </Dialog>
  )
}
