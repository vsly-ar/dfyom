/**
 * Hardening DF219: the quick cut commands. `run.quickCut.check` builds a quick cut's program
 * (`quickCutProgram`, the safe height clamped to the machine's top while connected and homed) with
 * its summary, warnings and, connected and homed, the soft-limit and work-area findings at the live
 * G54; `run.quickCut.start` streams it after the gates of a file run (connected, Idle, homed, a real
 * controller's `$$`, the position verified), a work zero set and no finding. No project needed
 * (machine scope); UI commands, not agent tools (Q50, as the calibration cut).
 * Doc: docs/modes/run-quick-cuts.md#checks-and-start
 */
import { z } from 'zod'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { JobContext, Services } from '../commands/context'
import { defineCommand } from '../commands/define'
import { PlanWarningSchema, type PlanWarning } from '../plan/checks'
import { programGenerator } from '../post/plan-export'
import { travelFrame } from './grbl/envelope'
import { fileSoftLimits } from './program-travel'
import { machineTopZ } from './goto'
import { RunSummarySchema } from './host/protocol'
import { bindJobAbort, envelopeFor, followMap, machineReady, RunPause } from './job'
import { quickCutProgram, QuickCutSpecSchema, type QuickCutProgram } from './quick-cuts'
import type { MachineService, RunStatus } from './service'
import { zeroRightFor } from './zero-level'

const Args = z.object({
  cut: QuickCutSpecSchema,
  /** The shown setup's stock thickness (mm), for the `throughStock` warning. */
  stockThickness: z.number().finite().positive().max(1000).optional(),
  /**
   * SO6: the setup's stock map for an `outline` to follow (`run.job.check`'s `surfaceMap`: the
   * record with its `setupId`, `workZero` and `maxRange`); refused `zero` once the live G54 X/Y
   * moved from the map's, `outlineOnly` for another kind.
   */
  surfaceMap: z.unknown().optional(),
  /**
   * DF712: the cut is made with the tool the status says is in the spindle (its key), so a start
   * after it still knows it; absent: the spindle's tool is not known afterwards.
   */
  toolKey: z.string().max(400).optional(),
})
type Args = z.output<typeof Args>

const Range = z.tuple([z.number(), z.number()])

export const QuickCutCheckResult = z.object({
  lines: z.array(z.string()),
  summary: z.object({
    kind: z.string(),
    title: z.string(),
    extent: z.object({ x: Range, y: Range }),
    bottom: z.number(),
    safeZ: z.number(),
    passes: z.number().int(),
    groove: z.number().optional(),
    /** SO6: the stock map followed: its largest |dz|, range (mm) and the moves split. */
    surface: z.object({ maxDz: z.number(), range: z.number(), split: z.number().int() }).optional(),
    lines: z.number().int(),
    seconds: z.number(),
  }),
  warnings: z.array(
    z.object({
      rule: z.string(),
      message: z.string(),
      params: z.record(z.string(), z.number()),
    }),
  ),
  findings: z.array(PlanWarningSchema).describe('softLimit and workArea findings at the live G54'),
  /** Connected and homed: the safe height clamped and the travel checked. */
  travelChecked: z.boolean(),
})

/** The live machine a check builds against: connected and homed, else nothing. */
function liveMachine(services: Services): { m: MachineService; status: RunStatus } | undefined {
  const m = services.machine
  if (m?.target === undefined) return undefined
  const status = m.status()
  return status.connection.state === 'open' && status.homed ? { m, status } : undefined
}

function build(
  args: Args,
  services: Services,
  live: { m: MachineService; status: RunStatus } | undefined,
  where: string,
): AppResult<QuickCutProgram> {
  const s = live?.m.controllerSettings
  const rates = s === undefined ? undefined : ([s['110'], s['111'], s['112']] as const)
  // SO6: the stock map, once it is this G54's (checked against the live zero when there is one)
  const follow = followMap(args.surfaceMap, undefined, live?.status.workZero)
  if (follow.isErr()) return Err(follow.unwrapErr().withContext(where))
  const heightMap = follow.unwrap().heightMap
  const built = quickCutProgram(args.cut, {
    generator: programGenerator(services.appVersion),
    spindleControl: live?.m.connectedMachine?.spindle.control,
    ...(live === undefined
      ? {}
      : { topZ: machineTopZ(live.status.envelope) - live.status.workZero[2] }),
    ...(rates !== undefined && rates.every((r) => r !== undefined && r > 0)
      ? { maxFeedRate: rates as readonly [number, number, number] }
      : {}),
    stockThickness: args.stockThickness,
    ...(heightMap === undefined ? {} : { heightMap }),
  })
  return built.mapErr((e) => e.withContext(where))
}

function findingsOf(
  live: { m: MachineService; status: RunStatus },
  lines: readonly string[],
  where: string,
): AppResult<PlanWarning[]> {
  const env = envelopeFor(live.m, where)
  if (env.isErr()) return env
  return Ok(
    fileSoftLimits(lines, {
      workZero: live.status.workZero,
      mpos: live.status.mpos,
      ...travelFrame(env.unwrap()),
      workArea: live.status.envelope?.workArea,
    }),
  )
}

export const runQuickCutCheck = defineCommand({
  kind: 'effect',
  name: 'run.quickCut.check',
  summary:
    'Build a quick cut (surface, drill, line) for the tool in the spindle with its summary, warnings and, connected and homed, the soft-limit findings at the live work zero; moves nothing.',
  title: () => 'Check quick cut',
  machine: false,
  agentTool: false,
  args: Args,
  result: QuickCutCheckResult,
  run: async (_doc, args, ctx) => checkQuickCut(args, ctx.services, 'run.quickCut.check'),
})

/**
 * The check of `run.quickCut.check` (also `run.scratchOutline.check`, SO7): the program, its
 * summary and warnings, and connected and homed, the findings at the live G54.
 */
export function checkQuickCut(
  args: z.input<typeof Args>,
  services: Services,
  where: string,
): AppResult<z.output<typeof QuickCutCheckResult>> {
  const parsed = Args.safeParse(args)
  if (!parsed.success)
    return fail('input.malformed', 'the quick cut does not read', {
      where,
      issues: parsed.error.issues.map((i) => ({
        path: i.path.map((k) => (typeof k === 'symbol' ? String(k) : k)),
        rule: i.code,
        message: i.message,
      })),
    })
  const live = liveMachine(services)
  const built = build(parsed.data, services, live, where)
  if (built.isErr()) return built
  const p = built.unwrap()
  let findings: PlanWarning[] = []
  if (live !== undefined) {
    const f = findingsOf(live, p.lines, where)
    if (f.isErr()) return f
    findings = f.unwrap()
  }
  return Ok({
    lines: [...p.lines],
    summary: {
      ...p.summary,
      extent: { x: [...p.summary.extent.x], y: [...p.summary.extent.y] },
      ...(p.summary.surface === undefined ? {} : { surface: { ...p.summary.surface } }),
    },
    warnings: p.warnings.map((w) => ({ ...w, params: { ...w.params } })),
    findings,
    travelChecked: live !== undefined,
  })
}

export const runQuickCutStart = defineCommand({
  kind: 'job',
  name: 'run.quickCut.start',
  summary:
    'Run a quick cut on the connected machine after the run checks (homed, work zero set, inside the travel); the spindle starts and it cuts at once.',
  title: () => 'Quick cut',
  machine: true,
  agentTool: false,
  // job.pause is a feed hold, as a plan run's (DF82)
  pause: { kind: 'handled' },
  args: Args,
  result: RunSummarySchema,
  run: async (_doc, args, ctx) => {
    const pause = new RunPause(() => ctx.services.machine, ctx)
    const unregister = pause.register()
    try {
      return pause.result(await startQuickCut(args, ctx, pause), 'run.quickCut.start')
    } finally {
      pause.over()
      unregister()
    }
  },
})

async function startQuickCut(
  args: Args,
  ctx: JobContext,
  pause: RunPause,
): AsyncAppResult<z.output<typeof RunSummarySchema>> {
  const where = 'run.quickCut.start'
  const ready = machineReady(ctx.services, where)
  if (ready.isErr()) return ready
  const live = ready.unwrap()
  const { m, status } = live
  const workZero = status.workZero
  if (workZero.every((v) => v === 0))
    return fail('run.state', 'set the work zero first: a quick cut runs at G54', {
      where,
      issues: [{ path: [], rule: 'zeroUnset', message: 'set the work zero first' }],
    })
  // DF1558: its heights count from Z0 on the stock top, or `top` under it: with Z0 on a lower surface
  // it would cut too deep and cross the stock below its top
  const level = args.cut.kind === 'outline' ? -(args.cut.top ?? 0) || 0 : 0
  const zero = zeroRightFor({ level, surface: 'the stock top' }, status, where)
  if (zero.isErr()) return zero
  const built = build(args, ctx.services, live, where)
  if (built.isErr()) return built
  const p = built.unwrap()
  const findings = findingsOf(live, p.lines, where)
  if (findings.isErr()) return findings
  const soft = findings.unwrap()
  if (soft.length > 0)
    return fail('run.softLimit', `${soft.length} soft-limit finding(s) at the current work zero`, {
      where,
      data: { workZero: [...workZero], findings: soft },
    })
  // held for the job from here to the stream (no jog or work-zero change in between)
  const reserved = m.reserve(ctx.jobId)
  if (reserved.isErr()) return reserved
  await pause.beforeStart()
  if (pause.stopped) {
    m.release(ctx.jobId)
    pause.started(false)
    return fail('op.aborted', 'the quick cut was stopped before it started', { where })
  }
  ctx.progress({ done: 0, total: p.lines.length, label: 'started' })
  // no plan or file about the job: it marks nothing cut and leaves nothing to resume
  // (docs/modes/run-quick-cuts.md#checks-and-start)
  const started = await m.startJob(
    ctx.jobId,
    {
      lines: p.lines,
      sections: [{ fromLine: 1, label: `Quick cut: ${p.summary.title}` }],
      ...(args.toolKey === undefined ? {} : { toolKey: args.toolKey }),
    },
    {
      progress: (q) => ctx.progress({ done: q.done, total: q.total, label: q.label }),
      phase: (q) => pause.phase(q),
      go: pause.go,
    },
    { workZero, machineKey: m.machineKey ?? '' },
  )
  m.release(ctx.jobId)
  pause.started(started.isOk(), started.isErr() ? started.unwrapErr() : undefined)
  if (started.isErr()) return Err(started.unwrapErr().withContext(where))
  const unbind = bindJobAbort(m, ctx)
  const ended = await started.unwrap().ended
  pause.over()
  unbind()
  if (ended.isErr()) return Err(ended.unwrapErr().withContext(where))
  return Ok(ended.unwrap())
}

export const QUICK_CUT_COMMANDS = [runQuickCutCheck, runQuickCutStart] as const
