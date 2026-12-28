/**
 * Tool resolution from the design tool field: which tool `plan.create` and a rebuild assign to a
 * plan operation (the assignment table), and the derived findings `plan.designToolReplaced`,
 * `plan.designToolFailed` and `plan.toolUnresolved` of `toolSource: 'design'` operations.
 * Pure: the library arrives as items; the plan is read only from its own record.
 * Doc: docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field
 */
import type { Region2dPort } from '../geometry/2d/port'
import type { LibraryItem } from '../library/library-item'
import { Tool } from '../library/tool'
import type { PlanWarning } from './checks'
import { planDesignTool } from './design-tool'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO } from './plan.dto'
import { failedCheck, suggestTools, type ToolSuggestion } from './suggest'

export type ToolResolution =
  /** The design's specific tool: the plan's copy of the design's snapshot. */
  | { readonly kind: 'copy'; readonly snapshotId: string }
  /** A library tool (the plan takes or reuses a copy). */
  | { readonly kind: 'item'; readonly item: LibraryItem }
  /** No tool: a locked generalized tool without a matching library tool that passes. */
  | { readonly kind: 'none' }
  /** Nothing fits: the operation keeps its current tool (a new one stays without). */
  | { readonly kind: 'keep' }

/**
 * The assignment table (docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field):
 * specific unlocked → the design's tool if it passes the plan checks, else the first suggestion
 * (none fits: the design's tool, its checks report why); specific locked → the design's tool,
 * always; generalized unlocked or none → the first suggestion (matching tools rank first);
 * generalized locked → the best matching suggestion, else no tool.
 */
export function resolveTool(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  library: readonly LibraryItem[],
  port?: Region2dPort,
): ToolResolution {
  const suggestions = suggestTools(plan, op, library, port)
  const item = (s: ToolSuggestion | undefined): ToolResolution => {
    const found = library.find((i) => i.id === s?.toolLibraryItemId)
    return found === undefined ? { kind: 'keep' } : { kind: 'item', item: found }
  }
  const design = planDesignTool(plan, op)
  if (design.isNone()) return item(suggestions[0])
  const d = design.unwrap()
  if (d.specific !== undefined) {
    const copy: ToolResolution = { kind: 'copy', snapshotId: d.specific.snapshotId }
    if (d.locked || suggestions.length === 0) return copy
    return failedCheck(plan, op, d.specific.tool, port) === undefined ? copy : item(suggestions[0])
  }
  if (!d.locked) return item(suggestions[0])
  const match = suggestions.find((s) => s.matchesDesign)
  return match === undefined ? { kind: 'none' } : item(match)
}

/** "20.5 mm": a length in the core's messages (agents read mm). */
const mmText = (v: number) => `${Math.round(v * 100) / 100} mm`

const FIXES = 'assign another tool in the plan, change the machine, or change the design'

/**
 * Findings of the design tool field, derived from the plan's record on every call (operations
 * with `toolSource: 'design'` only; a plan assignment wins inside the plan):
 * - `plan.designToolReplaced` (info): an unlocked specific design tool fails a plan check and
 *   another tool is assigned;
 * - `plan.designToolFailed` (error): a locked specific design tool fails a plan check (it stays);
 * - `plan.toolUnresolved` (error): a locked generalized tool has no matching library tool; rule
 *   `noFittingTool`: an unlocked one (or none) where no library tool passes the plan checks, with
 *   the check the smallest library tool fails (`params.check`, `closest`).
 * `params.alternatives` / `alternativeIds` list the fitting library tools (comma-separated).
 */
export function designToolFindings(
  plan: LoadedPlan,
  library: readonly LibraryItem[],
  port?: Region2dPort,
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const op of plan.operations) {
    if (op.toolSource !== 'design') continue
    const design = planDesignTool(plan, op)
    // an unlocked design tool (or none) that no library tool passes leaves the operation without
    // a tool: name the limit, not only "no tool assigned"
    if (op.tool === undefined && !design.mapOr(false, (d) => d.locked)) {
      const unfit = noFittingTool(
        plan,
        op,
        library,
        design.mapOr(undefined, (d) => d.label),
        port,
      )
      if (unfit !== undefined) out.push(unfit)
      continue
    }
    if (design.isNone()) continue
    const d = design.unwrap()
    const alternatives = () => {
      const s = suggestTools(plan, op, library, port)
      return {
        alternatives: s.map((t) => t.name).join(', '),
        alternativeIds: s.map((t) => t.toolLibraryItemId).join(','),
      }
    }
    const listed = (a: { alternatives: string }) =>
      a.alternatives === '' ? 'no library tool fits' : `fitting: ${a.alternatives}`
    const base = { planOperationId: op.id, field: 'tool' }
    if (d.specific !== undefined) {
      const assigned = op.tool === d.specific.snapshotId
      // the assigned design tool as the plan uses it; another one as resolution judged it
      const failed = assigned
        ? failedCheck(plan, op, undefined, port)
        : failedCheck(plan, op, d.specific.tool, port)
      if (failed === undefined) continue
      const check = {
        check: failed.rule,
        checkField: failed.field ?? 'tool',
        designTool: d.label,
        ...boreOf(failed),
      }
      if (d.locked && assigned) {
        const a = alternatives()
        out.push({
          ...base,
          code: 'plan.designToolFailed',
          severity: 'error',
          message: `the design's locked tool ${d.label} fails the plan check: ${failed.message} (${listed(a)}); ${FIXES}`,
          rule: failed.rule,
          params: { ...check, ...a },
        })
      } else if (!d.locked && op.tool !== undefined && !assigned) {
        // a copy the plan no longer has reads "a missing tool", never its id (DF43)
        const name = plan.tools.get(op.tool)?.name ?? 'a missing tool'
        out.push({
          ...base,
          code: 'plan.designToolReplaced',
          severity: 'info',
          message: `the design's tool ${d.label} fails the plan check (${failed.message}): ${name} is assigned instead`,
          rule: failed.rule,
          params: { ...check, tool: name },
        })
      }
    } else if (d.locked && op.tool === undefined) {
      const a = alternatives()
      out.push({
        ...base,
        code: 'plan.toolUnresolved',
        severity: 'error',
        message: `no library tool matching the design's locked ${d.label} passes the plan checks (${listed(a)}); add one to the library or ${FIXES}`,
        rule: 'noMatchingTool',
        params: { designTool: d.label, ...a },
      })
    }
  }
  return out
}

/** Checks of a tool's Ø against its hole. */
const HOLE_SIZE_CHECKS = new Set(['helixDiameter', 'drillDiameter'])

/** The hole a mill does not bore: its text names the range of diameters that does (DF1613). */
const boreOf = (failed: PlanWarning): object =>
  failed.rule === 'helixDiameter'
    ? { hole: failed.params?.['hole'], bottom: failed.params?.['bottom'] }
    : {}

/** Checks a longer tool cures: flutes or a reach shorter than the depth (DF541). */
const LENGTH_CHECKS = new Set(['fluteLength', 'reach'])

/**
 * DF541 (UX audit 3 H4b): how much a tool is short of a length check (mm): the depth (with a
 * drill's tip) less the flute length or its reach; undefined for other checks.
 */
function shortfall(failed: PlanWarning): { needed: number; has: number } | undefined {
  if (failed.rule === undefined || !LENGTH_CHECKS.has(failed.rule)) return undefined
  const p = (failed.params ?? {}) as Readonly<Record<string, unknown>>
  const n = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : undefined)
  const depth = n('depth')
  const has = failed.rule === 'reach' ? n('reach') : n('fluteLength')
  if (depth === undefined || has === undefined) return undefined
  return { needed: depth + (n('tip') ?? 0), has }
}

/**
 * `plan.toolUnresolved`, rule `noFittingTool`: no library tool passes the plan checks of an
 * operation left without a tool. The limit named is the first check the **closest** library tool
 * of the right type fails (any tool when none has it): the smallest, the likeliest to fit a
 * corner, slot or pocket, e.g. "the corner radius 1 mm is smaller than the tool radius 2 mm";
 * DF541: when the smallest is short of the depth (flute or reach), the one short by the least
 * (a through profile in 20 mm: Flat 6, flute 20 mm, needs 20.5 mm, not Flat 3), with `needed`,
 * `has` and the closest tool's type, Ø and overall length for the new-tool fix. Undefined when a
 * tool passes (resolution kept none for another reason) or the library has no tools.
 */
function noFittingTool(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  library: readonly LibraryItem[],
  designTool: string | undefined,
  port?: Region2dPort,
): PlanWarning | undefined {
  const tools = library
    .map((i) => i.values)
    .filter((t): t is Tool => t instanceof Tool)
    .sort((a, b) => a.diameter.canonical - b.diameter.canonical)
  const judged: { tool: Tool; failed: PlanWarning }[] = []
  for (const tool of tools) {
    const failed = failedCheck(plan, op, tool, port)
    if (failed === undefined) return undefined
    judged.push({ tool, failed })
  }
  // the smallest of the right type; a drill or chamfer mill smaller than every end mill says less
  const right = judged.filter((j) => j.failed.rule !== 'toolType')
  // DF1613: a tool of a size that makes the hole says more than one of another size, a mill's
  // range more than another drill
  const sized = right.find((j) => !HOLE_SIZE_CHECKS.has(j.failed.rule ?? ''))
  const mill = right.find((j) => j.failed.rule === 'helixDiameter')
  const smallest = sized ?? mill ?? right[0] ?? judged[0]
  if (smallest === undefined) return undefined
  // DF541: a depth no small tool reaches names the tool short by the least
  let pick = smallest
  if (shortfall(smallest.failed) !== undefined)
    for (const j of right) {
      const s = shortfall(j.failed)
      const best = shortfall(pick.failed)!
      if (s !== undefined && s.needed - s.has < best.needed - best.has - 1e-9) pick = j
    }
  const { tool: closest, failed } = pick
  const short = shortfall(failed)
  const lengths =
    short === undefined
      ? ''
      : ` (${failed.rule === 'reach' ? 'reaches' : 'flute'} ${mmText(short.has)}, needs ${mmText(short.needed)})`
  return {
    planOperationId: op.id,
    field: 'tool',
    code: 'plan.toolUnresolved',
    severity: 'error',
    message: `no library tool passes the plan checks; the ${pick === smallest ? 'smallest' : 'closest'}, ${closest.name}, fails: ${failed.message}${lengths}; add a tool that fits to the library or change the design`,
    rule: 'noFittingTool',
    params: {
      ...failed.params,
      check: failed.rule ?? '',
      checkField: failed.field ?? 'tool',
      closest: closest.name,
      ...(short === undefined
        ? {}
        : {
            needed: short.needed,
            has: short.has,
            closestType: closest.type,
            closestDiameter: closest.diameter.canonical,
            closestOverallLength: closest.overallLength.canonical,
          }),
      ...(designTool !== undefined && { designTool }),
      alternatives: '',
      alternativeIds: '',
    },
  }
}

/**
 * UX audit 2026-12-08 #2 (hardening DF298): one cause, one finding. An operation left without a
 * tool because no library tool fits (or none matches its locked design tool) has
 * `plan.toolUnresolved`, which names the limit; its `plan.check` `noTool` ("no tool assigned")
 * says the same less well and is dropped. DF543: so is its `plan.zRef` `none` ("no surface to
 * touch off"), which a plan with no tools showed on a pocket on a facing's floor. In place.
 * Doc: docs/modes/plan-v0.2.md#tool-resolution-from-the-design-tool-field
 */
export function dropShadowedNoTool(findings: PlanWarning[]): void {
  const unresolved = new Set(
    findings.filter((f) => f.code === 'plan.toolUnresolved').map((f) => f.planOperationId),
  )
  // DF543 (UX audit 3 H3): an operation without a tool has nothing to touch off with (and the
  // cuts before it, without tools too, leave no surface): its `plan.zRef` `none` repeats that
  const toolless = new Set([
    ...unresolved,
    ...findings
      .filter((f) => f.code === 'plan.check' && f.rule === 'noTool')
      .map((f) => f.planOperationId),
  ])
  if (toolless.size === 0) return
  const keep = findings.filter(
    (f) =>
      !(f.code === 'plan.check' && f.rule === 'noTool' && unresolved.has(f.planOperationId)) &&
      !(f.code === 'plan.zRef' && f.rule === 'none' && toolless.has(f.planOperationId)),
  )
  findings.splice(0, findings.length, ...keep)
}
