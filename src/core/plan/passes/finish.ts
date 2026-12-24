/**
 * A surface finish's pass (DF1359): which pass and tools each kind of finish takes, its default
 * params and the tool a new one gets. The pass is a decorative one with a tool of its own
 * (`<op>_perlee` in the machining view, passes/roughing.ts).
 * Doc: docs/modes/surface-finish.md#plan
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import type { OperationDTO, SurfaceFinishKind } from '../../design/part.dto'
import type { LibraryItem } from '../../library/library-item'
import { Tool } from '../../library/tool'
import { Quantity } from '../../quantity/quantity'
import type { QuantityDTO } from '../../quantity/quantity.dto'
import type { ToolpathToolType } from '../../toolpath/model'
import type { BuildContext } from '../build'
import type { PlanDTO, PlanOperationDTO, StrategyDTO } from '../plan.dto'
import { mmLength } from '../aids'
import { decorTool } from './decor'
import type { DecorType } from './model'

type FinishDTO = Extract<OperationDTO, { kind: 'surfaceFinish' }>

/**
 * Per kind of finish: its pass and the tool types a default is chosen from (first first). A soft
 * polishing point is one more entry.
 */
export const FINISHES: Readonly<
  Record<
    SurfaceFinishKind['kind'],
    {
      readonly pass: DecorType
      readonly tools: readonly ToolpathToolType[]
    }
  >
> = {
  perlage: { pass: 'perlee', tools: ['flatEndMill'] },
  brushed: { pass: 'brush', tools: ['brush'] },
}

/** Perlage's max depth (mm) as a surface finish. */
const PERLAGE_DEPTH = 0.05

/**
 * The params a finish gives its pass: perlage its default depth (a touch spot has its own,
 * `resolveDecor`), a brushed one its grain's angle.
 */
export const finishParams = (
  { finish }: FinishDTO,
  { spotMotion }: Pick<StrategyDTO, 'spotMotion'>,
): Pick<StrategyDTO, 'depthMax' | 'angle'> =>
  finish.kind === 'brushed'
    ? { angle: finish.angle }
    : spotMotion === 'touch'
      ? {}
      : { depthMax: mmLength(PERLAGE_DEPTH) }

/** The surface finish a plan operation cuts; undefined for any other operation. */
export function finishOf(
  plan: Pick<PlanDTO, 'design'>,
  op: Pick<PlanOperationDTO, 'designOperationIds'> | undefined,
): FinishDTO | undefined {
  const d = plan.design.part.operations.find((o) => o.id === op?.designOperationIds[0])
  return d?.kind === 'surfaceFinish' ? d : undefined
}

const mm = (q: QuantityDTO): number => Quantity.fromDTO(q).mapOr(Infinity, (v) => v.canonical)

/** The narrowest side (mm) of an inline shape; none for a named one, whose size is not known here. */
function narrowest(shape: FinishDTO['shape']): number {
  if (shape?.kind === 'rectangle') return Math.min(mm(shape.length), mm(shape.width))
  return shape?.kind === 'circle' ? mm(shape.diameter) : Infinity
}

/**
 * The tool a finish gets by default: a flat end mill the plan already has in its program, so it
 * costs no new tool: the one that cut the floor it stands on, else the largest at most half as wide
 * as the finished area; none: the library's (`decorTool`). A copy in the plan or a library item. A
 * brush may be as wide as the area: only the walls hold it off.
 */
export function finishTool(
  plan: PlanDTO,
  finish: FinishDTO,
  library: readonly LibraryItem[],
): { readonly copy: string } | { readonly item: LibraryItem } | undefined {
  const { pass, tools } = FINISHES[finish.finish.kind]
  const owner = plan.design.part.operations.find((o) => o.id === finish.on.split('.')[0])
  const floor =
    owner?.kind === 'pocket'
      ? owner.shape
      : owner?.kind === 'facing' && owner.region !== undefined && 'shape' in owner.region
        ? owner.region.shape
        : undefined
  const most =
    pass === 'brush'
      ? Math.min(narrowest(finish.shape), narrowest(floor))
      : Math.min(narrowest(finish.shape), narrowest(floor)) / 2
  const users = plan.setups.flatMap((s) => [
    ...s.operations.map((o) => ({ tool: o.tool, cuts: o.designOperationIds })),
    ...s.passes.map((p) => ({ tool: p.tool, cuts: [] as readonly string[] })),
  ])
  const fitting = users.flatMap((u) => {
    const copy = plan.snapshots.find((s) => s.id === u.tool)
    if (copy?.kind !== 'tool' || !tools.includes(copy.values.type)) return []
    const diameter = mm(copy.values.diameter)
    return diameter <= most + 1e-9 ? [{ id: copy.id, diameter, cuts: u.cuts }] : []
  })
  const own = fitting.find((t) => owner !== undefined && t.cuts.includes(owner.id))
  const best =
    own ??
    fitting.reduce<(typeof fitting)[number] | undefined>(
      (a, b) => (a === undefined || b.diameter > a.diameter ? b : a),
      undefined,
    )
  if (best !== undefined) return { copy: best.id }
  const fits = library.filter(
    (i) => i.values instanceof Tool && i.values.diameter.canonical <= most + 1e-9,
  )
  const item = decorTool(pass, fits) ?? decorTool(pass, library)
  return item === undefined ? undefined : { item }
}

/** `finishTool`'s choice as a tool copy of `plan` (`copyOf` adds one); undefined: none. */
export function finishToolCopy(
  plan: PlanDTO,
  finish: FinishDTO,
  c: Pick<BuildContext, 'tools'>,
  copyOf: (item: LibraryItem) => AppResult<string>,
): AppResult<string | undefined> {
  const found = finishTool(plan, finish, c.tools)
  if (found === undefined) return Ok(undefined)
  if ('copy' in found) return Ok(found.copy)
  const id = copyOf(found.item)
  return id.isErr() ? Err(id.unwrapErr()) : Ok(id.unwrap())
}
