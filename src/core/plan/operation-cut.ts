/**
 * What a plan operation cuts and how its strategy resolves, before its feeds: shared by the
 * evaluation (`evaluateOperation`) and the recommended stickout, which must not depend on feeds
 * (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945).
 */
import { None, type Option } from '../../shared/result'
import type { Operation } from '../design/operation'
import type { OperationKind } from '../design/part.dto'
import type { Region2dPort } from '../geometry/2d/port'
import type { CuttingPreset, Tool } from '../library/tool'
import type { AidDTO } from './alignment.dto'
import { aidDrilling, aidOf, markDepthWith, mmLength, spoilboardDepth } from './aids'
import { knownEdgesOf } from './edge-runs'
import { settingsOf, type OperationSettings } from './passes/persisted'
import { designOperations, setupOf, type LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO, StrategyDTO } from './plan.dto'
import { setupRotation } from './setups'
import {
  resolveStrategy,
  type ChamferRecesses,
  type ResolvedStrategy,
  type StrategyContext,
} from './strategy'
import { planRecesses, planTipRooms } from './through'

/**
 * A plan operation to evaluate: its DTO, optionally with the settings to evaluate it with instead
 * of its passes' (a command's state before it writes them, `plan.operation.update`).
 */
export type EvaluatedOperation = PlanOperationDTO & { readonly settings?: OperationSettings }

/** What a plan operation machines and the settings of its passes. */
export interface OperationBase {
  readonly settings: OperationSettings
  /** The strategy as stored (without walls: no finishing allowance). */
  readonly stored: StrategyDTO
  /** An alignment aid (S14) and the setup it lies in. */
  readonly aid: AidDTO | undefined
  readonly setup: SetupDTO | undefined
  readonly ops: readonly Operation[]
  readonly kind: OperationKind
}

export function operationBase(plan: LoadedPlan, op: EvaluatedOperation): OperationBase {
  // PW4: the values live in the setup's passes (an operation's view: `settingsOf`)
  const settings = op.settings ?? settingsOf(plan.dto, op)
  const stored: StrategyDTO = settings.wallsOff
    ? { ...settings.strategy, finishAllowance: mmLength(0) }
    : settings.strategy
  // alignment aids (S14): a registration hole is a through drilling on the setup's stock face, a
  // witness mark a V-bit cut fed as a chamfer of its depth
  const aid = aidOf(op)
  const setup = aid === undefined ? undefined : setupOf(plan, op.id)
  const hole = setup === undefined ? undefined : aidDrilling(plan, setup, op)
  const ops = hole !== undefined ? [hole] : designOperations(plan, op)
  const kind: OperationKind =
    aid?.kind === 'witnessMark' ? 'chamfer' : (op.laser?.kind ?? ops[0]?.kind ?? 'facing')
  return { settings, stored, aid, setup, ops, kind }
}

/** The resolved strategy of an operation and what it was resolved from. */
export interface OperationCut {
  readonly sctx: StrategyContext
  readonly strategy: ResolvedStrategy
  /** DF679: the walls around its chamfers and spots; absent for other kinds. */
  readonly recesses: ChamferRecesses | undefined
  /** A witness mark's depth (mm). */
  readonly markDepth: number | undefined
}

/**
 * The strategy of `op` with `tool`. `feeds`: the preset and the helix pitch cap its stepdowns
 * follow; none of them moves how deep it cuts.
 */
export function operationCut(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  base: OperationBase,
  tool: Option<Tool>,
  port: Region2dPort | undefined,
  feeds: { readonly preset: Option<CuttingPreset>; readonly helixPitchCap: Option<number> } = {
    preset: None,
    helixPitchCap: None,
  },
): OperationCut {
  const { settings, stored, aid, setup, ops, kind } = base
  const spots = ops.some((o) => o.kind === 'drilling' && o.bottom === 'spot')
  const recesses =
    (kind === 'chamfer' || spots) && aid === undefined ? planRecesses(plan, port) : undefined
  // DF886: what the cuts before each chamfer leave its tip
  const tipRooms = kind === 'chamfer' && aid === undefined ? planTipRooms(plan, port) : undefined
  const edges = knownEdgesOf(plan.dto)
  const sctx: StrategyContext = {
    ops,
    allOps: plan.part.operations,
    stock: plan.stock,
    planes: plan.part.planes,
    units: plan.units,
    tool,
    preset: feeds.preset,
    ...(feeds.helixPitchCap.isSome() ? { helixPitchCap: feeds.helixPitchCap.unwrap() } : {}),
    ...(settings.floor === true ? { floor: true } : {}),
    // FR2: a helical bore's lap (docs/modes/fits.md#bores-fr2)
    ...(settings.boreWalls === true ? { walls: true } : {}),
    // DF671: a facing's default rows follow the stock's length on the machine
    rotation: setupRotation(setup ?? setupOf(plan, op.id)),
    ...(recesses === undefined ? {} : { recesses }),
    ...(tipRooms === undefined ? {} : { tipRooms }),
    ...(settings.bevelRough === undefined ? {} : { bevelRough: settings.bevelRough.role }),
    // DF1168: a round mouth that is not level, or beside a wall, is cut along its real edges
    ...(kind === 'chamfer' && aid === undefined && edges !== undefined ? { edges } : {}),
  }
  const markDepth =
    aid?.kind === 'witnessMark'
      ? markDepthWith(aid, tool.isSome() ? tool.unwrap() : undefined)
      : undefined
  const strategy: ResolvedStrategy =
    // LZ6: a laser pass's operation has no cut to resolve either
    aid?.kind === 'witnessMark' || op.laser !== undefined
      ? {
          kind: 'chamfer',
          entry: 'plunge',
          rampAngle: 3,
          cutDepth: markDepth ?? 0,
          passDepth: markDepth ?? 0,
        }
      : resolveStrategy(
          kind,
          aid?.kind === 'registrationHole'
            ? { ...stored, breakthrough: mmLength(spoilboardDepth(aid)) }
            : stored,
          sctx,
        )
  return { sctx, strategy, recesses, markDepth }
}
