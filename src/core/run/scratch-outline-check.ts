/**
 * Scratch outline SO7: `run.scratchOutline.check`, the agent's read of a scratch (SOQ13 (b)): the
 * plan setup's stock (and part) outline with the tool in the spindle at that setup's start (Q189:
 * the last tool of the setup before, else the setup's first; or `toolId`), split at the setup's
 * workholding as planned (`skipKeepOuts`), built as the quick cut of kind `outline` at Z0 on the
 * stock top with the tool's preset feeds, and checked as `run.quickCut.check` checks it (the
 * travel findings while connected and homed). A query: moves nothing; the start stays `run.quickCut.start`
 * in the UI (Q50). Doc: docs/plans/proposal-scratch-outline.md#agent-api
 */
import { refuseStockShape } from '../plan/stock-gate'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import { defineQuery } from '../commands/define'
import { resolveHolder } from '../library/holder'
import { setupXY, stockSizeOf } from '../plan/aids'
import { setupAlignment } from '../plan/alignment'
import { cutTest } from '../plan/cut'
import { toolStickout } from '../plan/stickout'
import { machinedDoc } from '../plan/left-out'
import { loadPlan, type LoadedPlan } from '../plan/plan'
import { PlanIdSchema, PlanRecordIdSchema, type SetupDTO } from '../plan/plan.dto'
import { toolEnvelope } from '../plan/workholding/envelope'
import { holderSizes } from '../plan/workholding/findings'
import { setupWorkholding } from '../plan/workholding/setup'
import type { ProjectDoc } from '../project/document'
import { checkQuickCut, QuickCutCheckResult } from './quick-cut-job'
import {
  partScratchProfiles,
  scratchFeeds,
  scratchLoops,
  scratchOutlineSpec,
  scratchToolOf,
  skipKeepOuts,
} from './scratch-outline'

const WHERE = 'run.scratchOutline.check'

const Args = z.object({
  planId: PlanIdSchema,
  setupId: PlanRecordIdSchema.optional(),
  outline: z.enum(['stock', 'part', 'both']).optional(),
  depth: z.number().min(0.02).max(1).optional().describe('mm, default 0.1'),
  gap: z.number().min(0).max(50).optional().describe('mm, default 1'),
  toolId: PlanRecordIdSchema.optional().describe("a plan tool; default: the spindle's"),
})
type Args = z.output<typeof Args>

const Result = QuickCutCheckResult.omit({ lines: true }).extend({
  tool: z.object({ id: z.string(), name: z.string() }),
  groove: z.number().describe('groove width at the depth (mm)'),
  notes: z
    .array(z.object({ rule: z.string(), message: z.string() }))
    .describe('skipped (a clamp or bolt on the line), inKerf, outlineCut, offStock'),
})

/** Q189 at the setup's start: the last tool of the setup before, else the setup's first. */
function spindleToolId(plan: LoadedPlan, setup: SetupDTO): string | undefined {
  const i = plan.setups.findIndex((s) => s.id === setup.id)
  const before = i > 0 ? plan.setups[i - 1] : undefined
  const last = before?.operations.findLast((o) => o.tool !== undefined)?.tool
  if (last !== undefined) return last
  const isCut = cutTest(plan.dto.design.part)
  return setup.operations.find((o) => o.tool !== undefined && !isCut(o))?.tool
}

function refuse(path: string, rule: string, message: string): AppResult<never> {
  return fail('input.malformed', message, {
    where: WHERE,
    issues: [{ path: [path], rule, message }],
  })
}

export function checkScratchOutline(
  doc: ProjectDoc,
  args: Args,
  services: Services,
): AppResult<z.output<typeof Result>> {
  const shape = refuseStockShape(doc, args.planId, WHERE)
  if (shape.isErr()) return Err(shape.unwrapErr())
  const loaded = loadPlan(machinedDoc(doc, args.planId, services), args.planId, WHERE)
  if (loaded.isErr()) return Err(loaded.unwrapErr())
  const plan = loaded.unwrap()
  const setup =
    args.setupId === undefined ? plan.setups[0] : plan.setups.find((s) => s.id === args.setupId)
  if (setup === undefined) return refuse('setupId', 'unknownSetup', 'no such setup')
  const toolId = args.toolId ?? spindleToolId(plan, setup)
  const planTool = toolId === undefined ? undefined : plan.tools.get(toolId)
  if (toolId === undefined || planTool === undefined)
    return refuse('toolId', 'noTool', 'no tool: give toolId (a tool of the plan)')
  const of = scratchToolOf(planTool)
  if (of === undefined) return refuse('toolId', 'notEndMill', 'a drill cannot cut sideways')
  const feeds = scratchFeeds({ preset: of.preset })
  if (feeds === undefined) return refuse('toolId', 'noFeeds', 'the tool has no preset feeds')

  // the setup's stock seen from above, the work zero in the setup frame (as the dialog's)
  const [length, width] = setupXY(setup, stockSizeOf(plan))
  const zero = setupAlignment(plan, setup).zero
  const stock = { length, width, zero: [zero[0], zero[1]] as const }
  const port = services.region2d
  const loops = scratchLoops(
    {
      outline: args.outline ?? 'stock',
      stock,
      ...(args.outline === undefined || args.outline === 'stock'
        ? {}
        : { profiles: partScratchProfiles(plan, setup, port) }),
      tool: of.tool,
      ...(args.gap === undefined ? {} : { gap: args.gap }),
      ...(args.depth === undefined ? {} : { depth: args.depth }),
    },
    port,
  )
  if (loops.isErr()) return Err(loops.unwrapErr().withContext(WHERE))

  // the keep-outs as planned (bed bolts at their planned holes; the dialog places them live)
  const holding = setupWorkholding(setup, plan)
  let outline = loops.unwrap()
  if (holding.prisms.length > 0) {
    const holder = resolveHolder(planTool, plan.machine).mapOr(undefined, holderSizes)
    const split = skipKeepOuts(outline, {
      envelope: toolEnvelope(
        {
          diameter: planTool.diameter.canonical,
          ...planTool.shankDiameter.mapOr<{ shankDiameter?: number }>({}, (q) => ({
            shankDiameter: q.canonical,
          })),
        },
        toolStickout(plan, toolId, port).mapOr<number | undefined>(undefined, (s) => s.stickout),
        holder,
      ),
      prisms: holding.prisms,
      margin: holding.margin,
      names: Object.fromEntries(holding.items.map((i) => [i.id, i.name])),
      offset: stock.zero,
    })
    if (split.isErr()) return Err(split.unwrapErr().withContext(WHERE))
    outline = split.unwrap()
  }
  const spec = scratchOutlineSpec(outline, of.tool, feeds, holding.clearance)
  const checked = checkQuickCut(
    { cut: spec, stockThickness: holding.stock.thickness },
    services,
    WHERE,
  )
  if (checked.isErr()) return checked
  const { lines: _lines, ...rest } = checked.unwrap()
  return Ok({
    ...rest,
    tool: { id: toolId, name: planTool.name },
    groove: outline.groove,
    notes: outline.notes.map((n) => ({ rule: n.rule, message: n.message })),
  })
}

export const runScratchOutlineCheck = defineQuery({
  name: WHERE,
  summary:
    "A scratch outline's program (a 0.1 mm witness groove around a setup's stock or part, the spindle's tool) with notes and travel findings; the user cuts it in Run.",
  // tools/list budget (DF1198): callable, the primer names it (llm-api.md, unlisted tools)
  listed: false,
  args: Args,
  result: Result,
  run: (doc, args, ctx) => checkScratchOutline(doc, args, ctx.services),
})
