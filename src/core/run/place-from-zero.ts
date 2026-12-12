/**
 * `plan.setup.placeFromZero` (hardening DF620): when the user sets X and/or Y zero in Run for a
 * plan setup, the setup's stock placement follows: the stock corner Run measures
 * (`G54 − zero − travelMin`, stock-corner.ts) becomes the placement on the zeroed axes, one undoable
 * plan edit ("Move stock to the new zero"). The other axis keeps its value. Statuses as
 * `plan.setup.update` (draft, settled design; SQ5); a tile copy is refused as there (its placement
 * follows tile 1). Nothing changes (no history entry) when the placement already is the corner.
 *
 * A UI command (`agentTool: false`): an agent reads `run.status.get`'s `stockCorner` and stores it
 * with `plan.setup.update { placement }`. Pure document command: the renderer passes the new G54
 * (`run.workZero.set`'s answer) and the travel's min ends of the connected envelope.
 * Doc: docs/modes/stock-placement.md#the-stock-follows-the-zero-df620
 */
import { z } from 'zod'
import { Err, Ok } from '../../shared/result'
import { defineCommand } from '../commands/define'
import type { ProjectDoc } from '../project/document'
import { applyPlacement } from '../plan/placement'
import { findPlanDTO, loadPlanDTO } from '../plan/plan'
import { PlanIdSchema, PlanRecordIdSchema, type PlacementDTO } from '../plan/plan.dto'
import { unknownSetup } from '../plan/setups'
import { checkAllowed } from '../plan/status'
import { cornerAt, cornerZero, followedPlacement } from './stock-corner'

export const PLACE_FROM_ZERO = 'plan.setup.placeFromZero'

/** Within this (mm) the placement already is the measured corner: nothing to change. */
export const SAME_PLACEMENT_MM = 0.0005

const Xy = z.tuple([z.number().finite(), z.number().finite()])

export const placeFromZero = defineCommand({
  kind: 'document',
  name: PLACE_FROM_ZERO,
  summary:
    "Set a setup's stock placement on the zeroed axes from the work zero just set in Run (G54 − zero − travel min).",
  title: () => 'Move stock to the new zero',
  machine: false,
  agentTool: false,
  args: z.object({
    planId: PlanIdSchema,
    setupId: PlanRecordIdSchema,
    axes: z
      .array(z.enum(['x', 'y']))
      .min(1)
      .max(2)
      .describe('The axes zeroed'),
    workZero: Xy.describe('The new G54 X, Y in machine coordinates (mm)'),
    travelMin: Xy.describe("The travel's left (X) and front (Y) ends in machine coordinates (mm)"),
  }),
  result: z.object({
    /** The placement changed (else no history entry). */
    moved: z.boolean(),
    before: z.object({ x: z.number().optional(), y: z.number().optional() }).nullable(),
    placement: z.object({ x: z.number().optional(), y: z.number().optional() }),
  }),
  run(draft, args, ctx) {
    const where = PLACE_FROM_ZERO
    const found = findPlanDTO(draft as ProjectDoc, args.planId, where)
    if (found.isErr()) return Err(found.unwrapErr())
    const dto = found.unwrap()
    const allowed = checkAllowed(args.planId, dto.status, where)
    if (allowed.isErr()) return Err(allowed.unwrapErr())
    const setup = dto.setups.find((s) => s.id === args.setupId)
    if (setup === undefined) return unknownSetup(args.setupId, 'setupId', where)
    const loaded = loadPlanDTO(dto, draft.unitSystem, where)
    if (loaded.isErr()) return Err(loaded.unwrapErr())
    const zero = cornerZero(loaded.unwrap(), setup, ctx.services.region2d)
    const corner = cornerAt(args.workZero, zero, args.travelMin)
    const before: PlacementDTO | undefined =
      setup.placement === undefined ? undefined : { ...setup.placement }
    const placement = followedPlacement(corner, args.axes, before)
    const moved = args.axes.some((a) => {
      const was = before?.[a]
      return was === undefined || Math.abs(was - corner[a]) >= SAME_PLACEMENT_MM
    })
    if (!moved) return Ok({ moved, before: before ?? null, placement })
    // lengths in mm whatever the project's units; the tile-copy refusal and the limit as there
    const arg = Object.fromEntries(args.axes.map((a) => [a, `${corner[a]} mm`]))
    const applied = applyPlacement(draft, args.planId, args.setupId, arg, where)
    if (applied.isErr()) return Err(applied.unwrapErr())
    return Ok({ moved, before: before ?? null, placement })
  },
})
