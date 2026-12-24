/**
 * Derived passes (proposal PW2): the passes today's flat strategy of a plan operation implies,
 * computed on every evaluation and never stored. A pocket gives `rough` + `walls`, a profile
 * `profile` + `walls` (a roughing profile `rough` + `walls`), a facing `rough`, a drilling
 * `drill` (FR2: a helical bore with its walls pass `drill` + `walls`), a chamfer `chamfer`, a Line `engrave`, a witness mark `mark`. The `walls` pass is
 * disabled when the finishing allowance is 0. Each pass carries its own feeds (PW3), resolved
 * per pass by the evaluation (`resolvePassFeeds`, plan/feeds.ts) from the same shapes.
 * Doc: docs/plans/proposal-plan-workbench.md#pass-model-core-headless
 */
import type { Operation } from '../../design/operation'
import type { AidGeometry } from '../aids'
import type { PassFeeds } from '../feeds'
import type { PlanOperationInput } from '../inputs'
import type { ResolvedStrategy } from '../strategy'
import type {
  DecorParams,
  DecorType,
  DerivedPass,
  FloorParams,
  OperationRef,
  PassShape,
} from './model'

/** What the passes' shapes are derived from (an aid: a witness `mark` or a registration hole). */
export interface ShapeInput {
  readonly planOperationId: string
  readonly operations: readonly Operation[]
  readonly strategy: ResolvedStrategy
  readonly aid?: AidGeometry | { readonly kind: AidGeometry['kind'] }
  readonly toolSnapshotId: string
  /** PW14: a decorative operation's pass (`<op>_<type>`): its only pass. */
  readonly decor?: { readonly type: DecorType; readonly params: DecorParams }
}

/** What derivation reads of a plan operation's input. */
export type DeriveInput = ShapeInput &
  Pick<PlanOperationInput, 'feeds' | 'passFeeds' | 'planOperationId'>

/**
 * The passes of one plan operation, in cutting order, each with its own feeds (PW3). A pass the
 * evaluation resolved no feeds for (none today: both derive from the same shapes) keeps the
 * operation's.
 */
export function derivePasses(input: DeriveInput): readonly DerivedPass[] {
  return passShapes(input).map(
    (p) =>
      ({
        ...p,
        feeds: input.passFeeds.find((f) => f.pass === p.id) ?? asPass(input.feeds, p.id),
      }) as DerivedPass,
  )
}

const asPass = (feeds: PlanOperationInput['feeds'], pass: string): PassFeeds => ({
  ...feeds,
  pass,
  why: [],
})

/**
 * The passes' shapes of one plan operation, in cutting order. Each targets every design
 * operation of the plan operation (several for grouped drillings, chamfers and clone groups), or
 * the aid.
 */
export function passShapes(input: ShapeInput): readonly PassShape[] {
  const s = input.strategy
  const targets: readonly OperationRef[] =
    input.aid === undefined
      ? input.operations.map((o) => ({ kind: 'operation', id: o.id }))
      : [{ kind: 'aid', id: input.planOperationId }]
  const common = { enabled: true, targets, tool: input.toolSnapshotId }
  if (input.aid?.kind === 'mark')
    return [{ ...common, id: 'mark', type: 'mark', params: { kind: 'mark' } }]
  // PW14: a decorative operation is cut by its decorative pass alone
  if (input.decor !== undefined) {
    const { type, params } = input.decor
    return [{ ...common, id: type, type, params } as PassShape]
  }
  // PW6: a floor pass where the strategy resolved its allowance (an enabled floor pass)
  const floorOf = (
    floorAllowance: number | undefined,
    own: Omit<FloorParams, 'floorAllowance'> = {},
  ): PassShape[] =>
    floorAllowance === undefined
      ? []
      : [
          {
            ...common,
            id: 'floor',
            type: 'floor',
            params: { floorAllowance, ...own },
          },
        ]
  switch (s.kind) {
    case 'facing': {
      // DF1002: the floor pattern resolves only with the floor pass (its allowance)
      if (s.floorAllowance === undefined)
        return [{ ...common, id: 'clear', type: 'clear', params: s }]
      const {
        floorAllowance,
        floorPattern,
        angle,
        angle2,
        bothWays,
        centreX,
        centreY,
        morph,
        ...main
      } = s
      return [
        { ...common, id: 'clear', type: 'clear', params: main },
        ...floorOf(floorAllowance, {
          ...(floorPattern === undefined ? {} : { floorPattern }),
          ...(angle === undefined ? {} : { angle }),
          ...(angle2 === undefined ? {} : { angle2 }),
          ...(bothWays === undefined ? {} : { bothWays }),
          ...(centreX === undefined ? {} : { centreX }),
          ...(centreY === undefined ? {} : { centreY }),
          ...(morph === undefined ? {} : { morph }),
        }),
      ]
    }
    case 'pocket':
    case 'profile': {
      const { finishAllowance, finishStepdown, ...rest0 } = s
      // PW13: the walls pass's direction and leads
      const { finishDirection, lead, leadRadius, sizeAdjustment, ...rest } = rest0
      const { springPass, ...noSpring } = rest
      const { floorAllowance, floorPattern, angle, angle2, centreX, centreY, morph, ...main } =
        noSpring.kind === 'pocket'
          ? noSpring
          : {
              ...noSpring,
              floorAllowance: undefined,
              floorPattern: undefined,
              angle: undefined,
              angle2: undefined,
              centreX: undefined,
              centreY: undefined,
              morph: undefined,
            }
      const walls: PassShape = {
        ...common,
        id: 'walls',
        type: 'walls',
        enabled: finishAllowance !== 0,
        params: {
          finishAllowance,
          finishStepdown,
          ...(springPass === undefined ? {} : { springPass }),
          ...(finishDirection === undefined ? {} : { finishDirection }),
          ...(lead === undefined ? {} : { lead }),
          ...(leadRadius === undefined ? {} : { leadRadius }),
          // FR1: the walls' size adjustment (the generators read it through the cut geometry)
          ...(sizeAdjustment === undefined ? {} : { sizeAdjustment }),
        },
      }
      const op = input.operations[0]
      const roughing = op?.kind === 'profile' && op.roughing === true
      if (main.kind === 'profile' && !roughing)
        return [{ ...common, id: 'profile', type: 'profile', params: main }, walls]
      return [
        { ...common, id: 'clear', type: 'clear', params: main },
        walls,
        ...floorOf(floorAllowance, {
          ...(floorPattern === undefined ? {} : { floorPattern }),
          ...(angle === undefined ? {} : { angle }),
          ...(angle2 === undefined ? {} : { angle2 }),
          ...(centreX === undefined ? {} : { centreX }),
          ...(centreY === undefined ? {} : { centreY }),
          ...(morph === undefined ? {} : { morph }),
        }),
      ]
    }
    case 'drilling': {
      // FR2: a helical bore's walls pass carries its lap (docs/modes/fits.md#bores-fr2)
      const { finishAllowance, finishStepdown, sizeAdjustment, ...drill } = s
      // without them its params stay the very strategy (today's passes)
      const plain = finishAllowance === undefined && sizeAdjustment === undefined
      const cut: PassShape = { ...common, id: 'drill', type: 'drill', params: plain ? s : drill }
      if (finishAllowance === undefined || finishStepdown === undefined) return [cut]
      return [
        cut,
        {
          ...common,
          id: 'walls',
          type: 'walls',
          enabled: finishAllowance !== 0,
          params: {
            finishAllowance,
            finishStepdown,
            ...(sizeAdjustment === undefined ? {} : { sizeAdjustment }),
          },
        },
      ]
    }
    case 'chamfer':
      return [{ ...common, id: 'chamfer', type: 'chamfer', params: s }]
    case 'line':
      return [{ ...common, id: 'engrave', type: 'engrave', params: s }]
    case 'mark':
      // DF234 LZ7: no cutting pass (its laser pass is stored, docs/modes/design-mark.md#plan)
      return []
    case 'surfaceFinish':
      // DF1359: cut by its decorative pass (`decor` above)
      return []
  }
}
