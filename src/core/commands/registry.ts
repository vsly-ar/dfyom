/**
 * Registry of all commands and queries, with name checks.
 * Doc: docs/architecture/commands.md#naming
 */
import { barLimitsHook } from '../design/bar-limits'
import { tilesFollowHook } from '../plan/tiling-commands'
import { passesFollowHook } from '../plan/passes/follow'
import type { Issue } from '../../shared/errors/app-error'
import { fail, None, Ok, Some, type AppResult, type Option } from '../../shared/result'
import { DESIGN_COMMANDS, DESIGN_QUERIES } from '../design/commands'
import {
  DESIGN_TOOL_COMMANDS,
  DESIGN_TOOL_QUERIES,
  designToolAutoChoice,
  toolRechoicePending,
} from '../design/tool-commands'
import { REFERENCE_COMMANDS, REFERENCE_QUERIES } from '../design/reference-commands'
import { SHAPE_COMMANDS, SHAPE_QUERIES } from '../design/shape-commands'
import { SOURCE_COMMANDS, SOURCE_QUERIES } from '../design/source-commands'
import { designMeasure } from '../design/measure'
import { FASTENER_QUERIES } from '../design/fastener/commands'
import { FEATURE_COMMANDS, FEATURE_QUERIES } from '../design/feature-commands'
import { DUPLICATE_COMMANDS } from '../design/duplicate'
import {
  CLONES_COMMANDS,
  CLONES_QUERIES,
  clonesFollowApply,
  clonesFollowHookWith,
} from '../design/clones/commands'
import { HOLE_COMMANDS } from '../design/hole-commands'
import { PATTERN_COMMANDS } from '../design/pattern/commands'
import { ENGRAVING_COMMANDS } from '../design/engraving/commands'
import { TEXT_COMMANDS } from '../design/text/commands'
import { JOINT_COMMANDS } from '../design/joint/commands'
import { EDGE_BREAK_COMMANDS, edgeBreakFollowHook } from '../design/edge-break-commands'
import { edgeList } from '../design/face-edges'
import { PLANE_COMMANDS } from '../design/plane-commands'
import { REMAKE_COMMANDS } from '../design/split/remake'
import { SPLIT_COMMANDS, splitFollowApply, splitFollowHook } from '../design/split/commands'
import { patternFollowHook } from '../design/pattern/follow'
import { lastIdsHook } from '../design/last-ids'
import { disabledFollowHook } from '../design/disabled-follow'
import { TEST_FIT_COMMANDS } from '../design/split/test-fit'
import { SPLIT_QUERIES } from '../design/split/suggest'
import { FEEDS_SPEEDS_QUERIES } from '../feeds-speeds/commands'
import { LIBRARY_COMMANDS, LIBRARY_QUERIES } from '../library/commands'
import { PLAN_COMMANDS, PLAN_QUERIES, planDraftFollow } from '../plan/commands'
import { PLAN_PENDING_SOURCES } from '../plan/pending'
import type {
  AnyCommand,
  ApplyHook,
  ApplyJob,
  ApplyWarnings,
  DocumentHook,
  OpenScan,
  PendingSource,
  AnyQueryDef,
  QueryDef,
} from './define'
import { projectApply, projectPendingGet } from './apply'
import { projectSave, projectSettingsUpdate } from '../project/commands'
import { VARIABLE_COMMANDS, VARIABLE_QUERIES } from '../design/variable-commands'
import { toolpathApplyJob } from '../toolpath/apply-job'
import { toolpathGenerateJob, toolpathGet } from '../toolpath/generate'
import { operationOptimize } from '../plan/optimize-job'
import { planExport } from '../post/plan-export'
import { MANUAL_RUN_COMMANDS, PLAN_RUN_QUERIES, RUN_COMMANDS, RUN_QUERIES } from '../run/commands'
import { LIFECYCLE_COMMANDS, LIFECYCLE_QUERIES } from '../project/lifecycle'
import { historyList, historyRedo, historyUndo } from './history'
import { jobAbort, jobGet, jobList, jobPause, jobResume } from './jobs'

/** `<area>.<object>.<verb>` (or `<area>.<verb>` for area-level actions such as `history.undo`). */
export const NAME_PATTERN =
  /^(project|design|plan|run|library|feedsSpeeds|history|job|app)(\.[a-z][a-zA-Z0-9]*){1,3}$/

/** Commands executed by the dispatcher itself; always registered. */
export const BUILTIN_COMMANDS: readonly AnyCommand[] = [
  projectApply,
  historyUndo,
  historyRedo,
  jobPause,
  jobResume,
  jobAbort,
]

/** Queries answered from dispatcher state (`ctx.jobs`, `ctx.history`); always registered. */
export const BUILTIN_QUERIES: readonly QueryDef[] = [
  jobGet,
  jobList,
  historyList,
  projectPendingGet,
]

/**
 * Project scope: commands and queries of one open project (its dispatcher); added by their
 * features. Doc: docs/architecture/llm-api.md#app-scope-and-project-scope
 */
export const PROJECT_COMMANDS: readonly AnyCommand[] = [
  projectSave,
  projectSettingsUpdate,
  ...VARIABLE_COMMANDS,
  ...DESIGN_COMMANDS,
  ...DESIGN_TOOL_COMMANDS,
  ...SHAPE_COMMANDS,
  ...FEATURE_COMMANDS,
  ...DUPLICATE_COMMANDS,
  ...HOLE_COMMANDS,
  ...CLONES_COMMANDS,
  ...PATTERN_COMMANDS,
  ...ENGRAVING_COMMANDS,
  ...TEXT_COMMANDS,
  ...JOINT_COMMANDS,
  ...EDGE_BREAK_COMMANDS,
  edgeList,
  ...PLANE_COMMANDS,
  ...SPLIT_COMMANDS,
  ...REMAKE_COMMANDS,
  ...TEST_FIT_COMMANDS,
  ...REFERENCE_COMMANDS,
  ...SOURCE_COMMANDS,
  ...PLAN_COMMANDS,
  toolpathGenerateJob,
  operationOptimize,
  planExport,
  ...RUN_COMMANDS,
]
export const PROJECT_QUERIES: readonly AnyQueryDef[] = [
  ...VARIABLE_QUERIES,
  ...DESIGN_QUERIES,
  designMeasure,
  ...DESIGN_TOOL_QUERIES,
  ...SHAPE_QUERIES,
  ...FEATURE_QUERIES,
  ...CLONES_QUERIES,
  ...SPLIT_QUERIES,
  ...REFERENCE_QUERIES,
  ...SOURCE_QUERIES,
  ...PLAN_QUERIES,
  toolpathGet,
  ...RUN_QUERIES,
  ...PLAN_RUN_QUERIES,
]

/** App scope: the instance's app-scope dispatcher (empty document); usable without a project. */
export const APP_SCOPE_COMMANDS: readonly AnyCommand[] = [
  ...LIBRARY_COMMANDS,
  ...LIFECYCLE_COMMANDS,
]
export const APP_SCOPE_QUERIES: readonly QueryDef[] = [
  ...LIBRARY_QUERIES,
  ...FEEDS_SPEEDS_QUERIES,
  ...FASTENER_QUERIES,
  ...LIFECYCLE_QUERIES,
]
/**
 * Machine scope (hardening DF80): manual machine control without a project, on the instance's
 * machine-scope dispatcher (empty document); the job built-ins follow its homing and probing jobs.
 * A subset of the project scope (same definitions, so no new tools). Doc:
 * docs/architecture/llm-api.md#machine-scope-df80
 */
export const MACHINE_SCOPE_COMMANDS: readonly AnyCommand[] = [
  jobPause,
  jobResume,
  jobAbort,
  ...MANUAL_RUN_COMMANDS,
]
export const MACHINE_SCOPE_QUERIES: readonly AnyQueryDef[] = [jobGet, jobList, ...RUN_QUERIES]
let byName: ReadonlyMap<string, AnyCommand> | undefined
/** The project commands by name, built on first use (the hooks run after the module loaded). */
const projectCommandsByName = (): ReadonlyMap<string, AnyCommand> =>
  (byName ??= new Map(PROJECT_COMMANDS.map((c) => [c.name, c])))

/**
 * Document hooks of the app (docs/architecture/commands.md#document-hooks): Clones instances
 * follow an edited source in the same command (`design.clonesFollow`, v0.4 F5), patterns their
 * stock and the operations below them (`design.patternFollow`, patterns P4 follow-up), a part's
 * disabled list its items (`design.disabledFollow`, DF106), split pieces their source (`design.splitFollow`, after the patterns: pieces copy their records). The draft
 * auto-rebuild moved behind Apply in v0.2 P2 (`plan.draftFollow`).
 */
export const APP_HOOKS: readonly DocumentHook[] = [
  // a source split over two faces by an `on` change moves as one first (DF685)
  clonesFollowHookWith((name) => projectCommandsByName().get(name)),
  // edge breaks follow targets moved before or after them (proposal-edge-finishes.md EB1)
  edgeBreakFollowHook,
  patternFollowHook,
  disabledFollowHook,
  splitFollowHook,
  // after the others: copies follow what they changed in tile 1 (docs/modes/tiling.md)
  tilesFollowHook,
  // setup passes follow the operations (Plan workbench PW4)
  passesFollowHook,
  // DF1532: what a round bar does not take, also when a follower made it
  barLimitsHook,
  // last: what the command and the hooks removed keeps its number (alpha C1)
  lastIdsHook,
]

/**
 * Apply hooks of the app, in this order (docs/architecture/apply.md#apply-hooks): the tool
 * choice first, because the rebuild resolves plan tools from the design tool field; then Clones
 * instances take their source's chosen tool (C3) before the rebuild reads them.
 */
export const APPLY_HOOKS: readonly ApplyHook[] = [
  designToolAutoChoice,
  clonesFollowApply,
  splitFollowApply,
  planDraftFollow,
]

/** Apply jobs of the app (docs/architecture/apply.md#apply-jobs): toolpaths of kept-current plans. */
export const APPLY_JOBS: readonly ApplyJob[] = [toolpathApplyJob]

/**
 * Pending keys beyond the design diff (docs/architecture/apply.md#what-is-pending): the tool
 * re-choice after a library change or on open (X2 F6), then the plan ones. They are derived from
 * the document as it is, so opening needs no consistency scan of its own (the registry's `openScan` stays
 * for later checks).
 */
export const PENDING_SOURCES: readonly PendingSource[] = [
  toolRechoicePending,
  ...PLAN_PENDING_SOURCES,
]

/** `ApplyOutcome.warnings`: `design.warning.list` of each affected part (parts it cannot read are left out). */
export const designApplyWarnings: ApplyWarnings = (doc, partIds, ctx) => {
  const query = DESIGN_QUERIES.find((q) => q.name === 'design.warning.list')
  if (query === undefined) return []
  return partIds.flatMap((partId) => {
    if (!Object.hasOwn(doc.parts, partId)) return []
    const r = query.run(doc, { partId }, ctx)
    if (r.isErr()) return []
    const value = r.unwrap() as { warnings?: unknown[] }
    return [{ partId, warnings: value.warnings ?? [] }]
  })
}

/** Hooks, apply hooks, apply jobs and apply warnings of a project registry. */
const APPLY_DEFS = {
  hooks: APP_HOOKS,
  applyHooks: APPLY_HOOKS,
  applyJobs: APPLY_JOBS,
  applyWarnings: designApplyWarnings,
  pendingSources: PENDING_SOURCES,
}

export interface Registry {
  command(name: string): Option<AnyCommand>
  query(name: string): Option<AnyQueryDef>
  /** Built-ins first, then the given commands (queries likewise), in registration order. */
  readonly commands: readonly AnyCommand[]
  readonly queries: readonly AnyQueryDef[]
  /** Run after every successful document command, in this order (commands.md#document-hooks). */
  readonly hooks: readonly DocumentHook[]
  /** Run by `project.apply`, in this order (docs/architecture/apply.md#apply-hooks). */
  readonly applyHooks: readonly ApplyHook[]
  readonly applyJobs: readonly ApplyJob[]
  /** Computes `ApplyOutcome.warnings`; absent = none. */
  readonly applyWarnings?: ApplyWarnings
  /** Pending keys beyond the design diff, in this order (apply.md § What is pending). */
  readonly pendingSources: readonly PendingSource[]
  /** The consistency scan when a dispatcher opens a document; absent = none. */
  readonly openScan?: OpenScan
}

/** Builds a registry (built-ins included). Invalid definitions are bugs → `internal.unexpected`. */
export function createRegistry(defs: {
  readonly commands?: readonly AnyCommand[]
  readonly queries?: readonly AnyQueryDef[]
  readonly hooks?: readonly DocumentHook[]
  readonly applyHooks?: readonly ApplyHook[]
  readonly applyJobs?: readonly ApplyJob[]
  readonly applyWarnings?: ApplyWarnings
  readonly pendingSources?: readonly PendingSource[]
  readonly openScan?: OpenScan
  /** Register the built-ins (default true; the app-scope registry has none: no history, no jobs). */
  readonly builtins?: boolean
}): AppResult<Registry> {
  const builtins = defs.builtins !== false
  const commands = [...(builtins ? BUILTIN_COMMANDS : []), ...(defs.commands ?? [])]
  const queries = [...(builtins ? BUILTIN_QUERIES : []), ...(defs.queries ?? [])]
  const issues: Issue[] = []
  const seen = new Set<string>()
  for (const d of [...commands, ...queries]) {
    const path = [d.name]
    if (seen.has(d.name)) issues.push({ path, rule: 'unique', message: 'duplicate name' })
    seen.add(d.name)
    if (!NAME_PATTERN.test(d.name))
      issues.push({ path, rule: 'naming', message: 'must be <area>.<object>.<verb>' })
    if (d.summary.trim() === '')
      issues.push({ path, rule: 'summary', message: 'summary must not be empty' })
  }
  if (issues.length > 0)
    return fail('internal.unexpected', `${issues.length} invalid command definition(s)`, {
      issues,
      where: 'createRegistry',
    })
  const byCommand = new Map(commands.map((c) => [c.name, c]))
  const byQuery = new Map(queries.map((q) => [q.name, q]))
  const lookup = <T>(m: Map<string, T>, name: string): Option<T> => {
    const v = m.get(name)
    return v === undefined ? None : Some(v)
  }
  return Ok({
    command: (name) => lookup(byCommand, name),
    query: (name) => lookup(byQuery, name),
    commands,
    queries,
    hooks: [...(defs.hooks ?? [])],
    applyHooks: [...(defs.applyHooks ?? [])],
    applyJobs: [...(defs.applyJobs ?? [])],
    ...(defs.applyWarnings === undefined ? {} : { applyWarnings: defs.applyWarnings }),
    pendingSources: [...(defs.pendingSources ?? [])],
    ...(defs.openScan === undefined ? {} : { openScan: defs.openScan }),
  })
}

/** Registry of a project dispatcher: built-ins plus `PROJECT_COMMANDS` / `PROJECT_QUERIES`. */
export function createProjectRegistry(): AppResult<Registry> {
  return createRegistry({
    commands: PROJECT_COMMANDS,
    queries: PROJECT_QUERIES,
    ...APPLY_DEFS,
  })
}

/** Registry of the app-scope dispatcher: library, feeds and speeds, project lifecycle; no built-ins. */
export function createAppScopeRegistry(): AppResult<Registry> {
  return createRegistry({
    commands: APP_SCOPE_COMMANDS,
    queries: APP_SCOPE_QUERIES,
    builtins: false,
  })
}

/** Registry of the machine-scope dispatcher (DF80): manual-control run commands and job built-ins. */
export function createMachineScopeRegistry(): AppResult<Registry> {
  return createRegistry({
    commands: MACHINE_SCOPE_COMMANDS,
    queries: MACHINE_SCOPE_QUERIES,
    builtins: false,
  })
}

/**
 * Project scope plus the library, feeds-and-speeds and fastener entries on one dispatcher, for tests that
 * add library items and use them in a project without an app host. Not used by the app (it runs
 * the two scopes on separate dispatchers); the project lifecycle needs a host and is left out.
 */
export function createAppRegistry(
  /** Test-only extra commands (a test feature kind, design-v0.4.md#implementation-f1). */
  extra: readonly AnyCommand[] = [],
): AppResult<Registry> {
  return createRegistry({
    commands: [...PROJECT_COMMANDS, ...LIBRARY_COMMANDS, ...extra],
    queries: [...PROJECT_QUERIES, ...LIBRARY_QUERIES, ...FEEDS_SPEEDS_QUERIES, ...FASTENER_QUERIES],
    ...APPLY_DEFS,
  })
}
